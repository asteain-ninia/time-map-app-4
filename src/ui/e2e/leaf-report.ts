// 末端地物の中身を、表示とは別に E2E から読む。一覧の件数や文だけを見ていると、分割で面が欠けたり
// 重なったり、元の id や歴史が替わったりしても気づけない。
//
// 面積は、右サイドバーと同じ赤道長と扁平率で測る。登録は `useAppE2eHarness.ts` が行う。

import type { ColorInfo } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { FEATURE_KIND, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { alignMultiPolygon, LONGITUDE_PERIOD, referenceLonForMultiPolygon } from '../../domain/geo/seam';
import { pointInPolygon, POINT_LOCATION, type GeoMultiPolygon } from '../../domain/geometry/index';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import type { DomainProject } from '../../domain/persistence/serialize';
import { commonPartsAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import type { Shape } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import type { VertexStore } from '../../domain/vertex';
import { resolveWorldArea } from '../../domain/world-ring/recorded-shape';
import { isCalculable, worldAreaOfPlanar, worldOverlap } from '../../domain/world-ring/world-land';
import { locateInWorldArea, worldAreaKm2, type WorldArea } from '../../domain/world-ring/world-ring';

import { projectSettingsOfRoot } from '../file-ops/ui-settings-bridge';
import { featuresAt, verticesAt } from '../live-lookup';

/** どの末端地物を報告するか。id と名前のどちらに一致しても対象にする（両方空なら何も含めない）。 */
export interface LeafReportQuery {
  readonly ids?: readonly string[];
  readonly names?: readonly string[];
  /** 「この点はどの地物の内側か」を答えてほしい点（経度・緯度）。 */
  readonly probes?: readonly { readonly lon: number; readonly lat: number }[];
}

export interface LeafReportEntry {
  readonly id: string;
  readonly name: string;
  readonly kindLabel: string | null;
  readonly color: ColorInfo;
  /** 自分の歴史の錨の各区間の開始年（歴史の錨の列を持たない＝集約地物の系列に入っているなら null）。 */
  readonly anchorStartYears: readonly number[] | null;
  /** 面積（km²。外周 − 穴、プロジェクトの測地設定）。形が引けなければ null。 */
  readonly areaKm2: number | null;
  readonly polygonCount: number;
  readonly ringCount: number;
}

export interface LeafReport {
  readonly entries: readonly LeafReportEntry[];
  /** 報告した地物の面積の合計（km²）。 */
  readonly totalAreaKm2: number;
  /** 報告した地物のどの 2 つの共通部分よりも大きくない面積（km²）。重なりが無ければ 0。 */
  readonly maxPairOverlapKm2: number;
  /** `probes` の各点を内側に持つ地物の id（どれにも入らなければ null）。 */
  readonly probeOwners: readonly (string | null)[];
}

/**
 * 点が面の内側にあるか。経度 180 の頂点は -180 で保存されているので、輪をつながった経度に直し、
 * 点は 1 周ずらした所でも調べる。
 */
function insideAny(mp: GeoMultiPolygon, lon: number, lat: number): boolean {
  return mp.some((poly) => {
    const aligned = alignMultiPolygon([poly])[0]!;
    return [-LONGITUDE_PERIOD, 0, LONGITUDE_PERIOD].some(
      (turn) =>
        pointInPolygon(createCoordinate(lon + turn, lat), aligned) === POINT_LOCATION.Inside,
    );
  });
}

/**
 * 計測用の形状。世界を一周する輪を持つ面は平面の多角形に直せないので、計算用の面として保持する
 * （読めないまま返すと、面積や重なりを見る検査が何も検証せずに通ってしまう）。
 */
type Measured =
  | { readonly planar: GeoMultiPolygon; readonly world?: undefined }
  | { readonly planar?: undefined; readonly world: WorldArea };

function measuredShape(shape: Shape, store: VertexStore): Measured | undefined {
  const planar = resolveLeafShape(shape, store);
  if (planar !== undefined) return { planar };
  const world = resolveWorldArea(shape, store);
  return world !== undefined && isCalculable(world) ? { world } : undefined;
}

/** 2 つの形の共通部分。計算できなければ undefined。 */
function commonParts(a: Measured, b: Measured): readonly GeoMultiPolygon[] | undefined {
  if (a.planar !== undefined && b.planar !== undefined) {
    // 2 つの面の経度をそろえてから重ねる。幅の広い面は、日付変更線の反対側でも重なるので、
    // ±360 ずらしたものとも比べる。
    const ref = referenceLonForMultiPolygon(a.planar);
    return commonPartsAcrossSeam(alignMultiPolygon(a.planar, ref), alignMultiPolygon(b.planar, ref));
  }
  const overlap = worldOverlap(a.world ?? worldAreaOfPlanar(a.planar), b.world ?? worldAreaOfPlanar(b.planar));
  return overlap === undefined ? undefined : [overlap];
}

/** 指定の時刻で、問い合わせに当たる末端地物を読む。読むだけで何も変えない。 */
export function leafReport(
  project: DomainProject,
  time: TimePoint,
  query: LeafReportQuery,
): LeafReport {
  const ids = new Set(query.ids ?? []);
  const names = new Set(query.names ?? []);
  const store = verticesAt(project, time);
  // 右サイドバーの面積や、測るツールと同じ値で測る。
  const { equatorLengthKm, flattening } = projectSettingsOfRoot(project);
  const geo = createGeoParams(equatorLengthKm, flattening);
  const leaves = featuresAt(project, time).filter(
    (f): f is LeafFeature =>
      f.kind === FEATURE_KIND.Leaf && (ids.has(String(f.id)) || names.has(f.attributes.name)),
  );
  const shapes = leaves.map((f) => measuredShape(f.shape, store));

  const entries: LeafReportEntry[] = leaves.map((f, i) => {
    const measured = shapes[i];
    const history = project.histories.find((h) => h.featureId === f.id);
    return {
      id: String(f.id),
      name: f.attributes.name,
      kindLabel: f.kindLabel ?? null,
      color: f.color,
      anchorStartYears:
        history === undefined ? null : history.series.entries.map((e) => e.start.year),
      areaKm2:
        measured === undefined
          ? null
          : measured.planar !== undefined
            ? multiPolygonAreaKm2(measured.planar, geo)
            : worldAreaKm2(measured.world, geo),
      polygonCount: (measured?.planar ?? measured?.world)?.length ?? 0,
      ringCount: f.shape.rings.length,
    };
  });

  let maxPairOverlapKm2 = 0;
  for (let i = 0; i < shapes.length; i += 1) {
    for (let j = i + 1; j < shapes.length; j += 1) {
      const a = shapes[i];
      const b = shapes[j];
      if (a === undefined || b === undefined) continue;
      const parts = commonParts(a, b);
      if (parts === undefined) continue;
      const overlap = parts.reduce((sum, part) => sum + multiPolygonAreaKm2(part, geo), 0);
      maxPairOverlapKm2 = Math.max(maxPairOverlapKm2, overlap);
    }
  }

  const probeOwners = (query.probes ?? []).map((p) => {
    const k = shapes.findIndex(
      (m) =>
        m !== undefined &&
        (m.planar !== undefined
          ? insideAny(m.planar, p.lon, p.lat)
          : locateInWorldArea(createCoordinate(p.lon, p.lat), m.world) === POINT_LOCATION.Inside),
    );
    return k < 0 ? null : entries[k]!.id;
  });

  return {
    entries,
    totalAreaKm2: entries.reduce((sum, e) => sum + (e.areaKm2 ?? 0), 0),
    maxPairOverlapKm2,
    probeOwners,
  };
}
