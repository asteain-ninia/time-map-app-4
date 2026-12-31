// 見本の定義と元データから、アプリのプロジェクト（DomainProject）を組み立てる。ファイルは読まない。
//
// 保存形式の互換は保証していないので、形を手で書かず、アプリの関数で組み立てる。
//
// - 面の形: 集合演算の後、消えた一直線上の点を戻し（`restoreDroppedPoints`）、長い辺を分け
//   （`subdivideLongEdges`）、`buildDirectDomainShape` で面にする。
// - 隣との境: 先に作った面の頂点を渡し、座標が同じ点は同じ頂点の id にする。id が違うと、
//   アプリは境を共有しているとみなさない。
// - 歴史の錨: 地物ごとに 1 つ持たせる。下位領域は `parentId` だけで決まる。
// - 色: 面は自動配色（`computeColorPlan`）のパレットの色にする。パレットに無い色だと、後の年に塗り
//   直されて歴史の錨が増える。上位領域の違う隣を塗り分けたいときは、定義の `colorIndex` で選ぶ。
//   集約地物は灰色が既定で、同じく選べる。線情報と点情報は決まった色にする。
// - 土台: 新規作成と同じ `buildEmptyProject`。下絵は `assets/basemap.img` を参照する。プリセットの
//   参照のままだと出界図が出る。
// - 赤道長と扁平率: 地球の値を書く。
//
// 自分と交わる輪、長さ 0 の辺、同じ頂点を 2 回通る輪、集合演算の失敗は、例外にする。
// 隣との境の食い違いは topology.ts が調べる。

import { createAnchor, createAnchorSnapshot } from '../../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf, DECORATIVE_OPEN_END_YEAR, DEFAULT_NEW_FEATURE_FILL_OPACITY, withFillOpacity, type ColorInfo } from '../../src/domain/attributes';
import { FULL_WORLD_META } from '../../src/domain/basemap/preset';
import { buildAdjacencyFromLeaves } from '../../src/domain/coloring/adjacency-from-features';
import { computeColorPlan } from '../../src/domain/coloring/auto-color';
import { deriveSelectedColor } from '../../src/domain/coloring/color-math';
import { colorAtIndex, DEFAULT_PALETTE } from '../../src/domain/coloring/palette';
import { createCoordinate, type WorldCoordinate } from '../../src/domain/coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  FEATURE_KIND,
  isAreaFeature,
  withDetailDocument,
  withKindLabel,
  type Feature,
} from '../../src/domain/feature';
import { LONG_EDGE_FILL_STEP_DEG, longEdgeStartIndexes, restoreDroppedPoints, subdivideLongEdges } from '../../src/domain/geo/long-edge';
import { storedCoordinate } from '../../src/domain/geo/seam';
import {
  BOOLEAN_OP_STATUS,
  POINT_LOCATION,
  pointInPolygon,
  quantizeMultiPolygon,
  quantizeScalar,
  ringHasZeroLengthEdge,
  ringSelfIntersects,
  union,
  type GeoMultiPolygon,
  type GeoPolygon,
} from '../../src/domain/geometry/index';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../../src/domain/ids';
import type { DomainProject, FeatureHistory } from '../../src/domain/persistence/index';
import { buildDirectDomainShape } from '../../src/domain/promotion/direct-domain';
import { getCalendar, type Calendar } from '../../src/domain/time/calendar';
import { isWithin } from '../../src/domain/time/normalized';
import { createVertex, createVertexStore, type Vertex } from '../../src/domain/vertex';
import { vertexCoordKey } from '../../src/domain/vertex-weld';
import { convertedToCircling } from '../../src/domain/world-ring/circling-shape';
import { REPLACED_BASEMAP_SOURCE } from '../../src/ui/file-ops/basemap-replace';
import { buildEmptyProject } from '../../src/ui/file-ops/save-context';
import { formatTimePoint } from '../../src/ui/timeline/time-display';

import { parentIdOf, type SampleDefinition, type SampleFeature, type SamplePart } from './definition';
import { linesOf, pointOf, polygonsOf, selectFeatures, type GeoJsonCollection, type LonLatPolygon, type LonLatRing } from './geojson';

/**
 * 全周する輪（経度 -180 と +180 の両方に頂点を持つ。南極大陸など）で、+180 の頂点を西へずらす
 * 幅（度）。ずらさないと -180 の頂点と同じ点になり、1 本の輪が同じ頂点を 2 回通る。隙間は地図の
 * 上で 1 m ほど。
 */
export const FULL_WRAP_NUDGE_DEG = 1e-5;
/**
 * 全周する輪で、極からこの角度（度）の内にある頂点を極に置く。Natural Earth の 50m は、
 * 南極点を南緯 89.998926 度と書いている。
 */
export const POLE_REACH_DEG = 0.01;

/**
 * 見本の赤道長（地球）。見本の定義やシナリオに書いた面積と長さは、この値で計算したもの。扁平率は
 * 0（球）。
 */
export const EARTH_EQUATOR_LENGTH_KM = 40075;
export const EARTH_FLATTENING = 0;

/** 面の線の色。追加のツールの既定（`src/ui/add/AddPropertyForm.tsx`）と同じ。 */
const BORDER_COLOR = '#0d47a1';
/**
 * 面の色。塗りの不透明度は、画面で追加・分割した面と同じにする。違うと、録画の途中で作った面だけ
 * 見え方が変わる。
 */
const areaColor = (fill: string, selected = deriveSelectedColor(fill)): ColorInfo =>
  withFillOpacity(createColorInfo(true, fill, selected, BORDER_COLOR), DEFAULT_NEW_FEATURE_FILL_OPACITY);
/**
 * 集約地物の既定の色。所属変更で新しい上位領域を作るとき
 * （`src/domain/affiliation/proposal.ts`）と同じ。
 */
const AGGREGATE_COLOR: ColorInfo = createColorInfo(true, '#cccccc', '#ffaa00', '#666666');

/**
 * 線情報と点情報の色（マゼンタ）。塗りの色 1 色で、文字も同じ色で描かれる。
 * 下絵（`manual/basemap/style.json`）のどの色とも見分けやすい色にする。パレットの 1 色目
 * #4e79a7 は海の #556fb5 に近く、線と点が消える。
 *
 * 選択中の色（シアン）は直接決める。`deriveSelectedColor` で求めると #ff5cff になり、
 * 選んでいないときと見分けにくい。色の差は line-point-color.test.ts が確かめる。
 */
export const LINE_POINT_FILL_COLOR = '#ff00ff';
export const LINE_POINT_SELECTED_COLOR = '#00e5ff';
const LINE_POINT_COLOR = pointLineColorOf(createColorInfo(true, LINE_POINT_FILL_COLOR, LINE_POINT_SELECTED_COLOR, BORDER_COLOR));

/** 組み立ての途中で起きたこと（断るほどではないが、報告に出すもの）。 */
export interface BuildLog {
  /** ±180 度で切れていた面を継ぎ直した地物。 */
  readonly stitched: string[];
  /** 全周する輪の +180 の頂点をずらした地物。 */
  readonly nudged: string[];
  /** 2 つ以上の元の和を取った地物。 */
  readonly unioned: string[];
}

export interface BuildResult {
  readonly project: DomainProject;
  readonly log: BuildLog;
}

/** 組み立てを断った理由。 */
export class SampleBuildError extends Error {}

type Collections = Readonly<Record<string, GeoJsonCollection>>;

const toCoord = ([lon, lat]: readonly [number, number]): WorldCoordinate => createCoordinate(lon, lat);

function polygonLons(p: LonLatPolygon): number[] {
  return p.flatMap((r) => r.map((c) => c[0]));
}

/** 続く同じ点を除く。目盛りにそろえると、隣り合う 2 点が重なることがある。輪を閉じる辺も調べる。 */
function dropRepeats(mp: GeoMultiPolygon): GeoMultiPolygon {
  return mp.map((poly) =>
    poly.map((ring) => {
      const out: WorldCoordinate[] = [];
      for (const c of ring) {
        const prev = out[out.length - 1];
        if (prev !== undefined && prev.lon === c.lon && prev.lat === c.lat) continue;
        out.push(c);
      }
      while (out.length > 1 && out[0]!.lon === out[out.length - 1]!.lon && out[0]!.lat === out[out.length - 1]!.lat) out.pop();
      return out;
    }),
  );
}

/**
 * 面の元を、経度の続いた多角形の集まりにする。±180 度で切れた面は、-180 側を +360 ずらして和を
 * 取り、つなぐ。
 */
function areaGeometry(feature: Extract<SampleFeature, { kind: 'area' }>, collections: Collections, log: BuildLog): GeoMultiPolygon {
  const label = `${feature.id}（${feature.name}）`;
  // 1 つの元が地物を 2 つ以上選んだとき（where の値の配列）は、和を取って間の境を消す。omit は、
  // 選んだ多角形の全部に当てる。
  const fromParts: LonLatPolygon[][] = (feature.parts ?? []).flatMap((part) => {
    const perFeature = selectFeatures(collectionOf(collections, part), part).map((f) => polygonsOf(f, label));
    const kept = new Set(omitPolygons(perFeature.flat(), part, label));
    return perFeature.map((polys) => polys.filter((p) => kept.has(p))).filter((polys) => polys.length > 0);
  });
  const groups = feature.outline === undefined ? fromParts : [[[feature.outline]]];
  const all = groups.flat();
  const touchesPlus = all.some((p) => polygonLons(p).includes(180) && !polygonLons(p).includes(-180));
  const touchesMinus = all.some((p) => polygonLons(p).includes(-180) && !polygonLons(p).includes(180));
  const stitch = touchesPlus && touchesMinus;
  const shift = (p: LonLatPolygon): GeoPolygon =>
    p.map((r) => r.map(([lon, lat]) => createCoordinate(lon + 360, lat)));
  const toGeo = (p: LonLatPolygon): GeoPolygon =>
    stitch && polygonLons(p).includes(-180) && !polygonLons(p).includes(180) ? shift(p) : p.map((r) => r.map(toCoord));

  const pieces: GeoMultiPolygon[] = groups.map((g) => dropRepeats(quantizeMultiPolygon(g.map(toGeo))));
  let mp: GeoMultiPolygon;
  if (pieces.length === 1 && !stitch) {
    mp = pieces[0]!;
  } else {
    let acc: GeoMultiPolygon = [];
    for (const piece of pieces) {
      const r = union(acc, piece);
      if (r.status !== BOOLEAN_OP_STATUS.Ok) {
        throw new SampleBuildError(`${label}: 和を取れない（集合演算が断った: ${JSON.stringify(r.violations).slice(0, 300)}）`);
      }
      acc = r.result;
    }
    // 集合演算は、一直線上の途中の点を消す。隣がその点を使っていると、頂点が辺の途中に乗る
    // 形になるので戻す。
    const keep = pieces.flatMap((p) => p.flatMap((poly) => poly.flatMap((ring) => ring)));
    mp = restoreDroppedPoints(acc, keep);
    if (stitch) log.stitched.push(feature.id);
    if (pieces.length > 1) log.unioned.push(feature.id);
  }

  // 全周する輪: +180 の頂点を西へずらし、極のすぐ手前の頂点を極に置く。
  let nudged = false;
  mp = mp.map((poly) =>
    poly.map((ring) => {
      const lons = ring.map((c) => c.lon);
      if (!(Math.min(...lons) <= -180 && Math.max(...lons) >= 180)) return ring;
      nudged = true;
      return ring.map((c) =>
        createCoordinate(
          c.lon >= 180 ? quantizeScalar(c.lon - FULL_WRAP_NUDGE_DEG) : c.lon,
          90 - Math.abs(c.lat) < POLE_REACH_DEG ? Math.sign(c.lat) * 90 : c.lat,
        ),
      );
    }),
  );
  if (nudged) log.nudged.push(feature.id);

  mp = dropRepeats(subdivideLongEdges(mp));
  for (const poly of mp) {
    for (const ring of poly) {
      if (ring.length < 3) throw new SampleBuildError(`${label}: 頂点が 3 つに満たない輪がある`);
      if (ringHasZeroLengthEdge(ring)) throw new SampleBuildError(`${label}: 長さ 0 の辺がある輪を入れない`);
      if (ringSelfIntersects(ring)) throw new SampleBuildError(`${label}: 自分と交わる輪を入れない（アプリの読み込みの検査は見ない。B323）`);
    }
  }
  return mp;
}

/** `omit` の点を内側に含む多角形を除く。どの多角形にも入らない点は書き誤りなので、例外にする。 */
function omitPolygons(polygons: LonLatPolygon[], part: SamplePart, label: string): LonLatPolygon[] {
  if (part.omit === undefined) return polygons;
  const geo = (p: LonLatPolygon): GeoPolygon => p.map((r) => r.map(toCoord));
  const hits = (p: LonLatPolygon, at: readonly [number, number]) =>
    pointInPolygon(toCoord(at), geo(p)) === POINT_LOCATION.Inside;
  for (const at of part.omit) {
    if (!polygons.some((p) => hits(p, at))) {
      throw new SampleBuildError(`${label}: omit の点 ${JSON.stringify(at)} を含む多角形が無い`);
    }
  }
  return polygons.filter((p) => !part.omit!.some((at) => hits(p, at)));
}

function collectionOf(collections: Collections, part: SamplePart): GeoJsonCollection {
  const c = collections[part.source];
  if (c === undefined) throw new SampleBuildError(`元 ${part.source} が渡されていない`);
  return c;
}

/**
 * 線の部品を端どうしでつなぎ、1 本の線にする。つなぐのは、端の座標がちょうど同じ所だけ。
 * 離れた部品が残る・3 つ以上が 1 点で交わる・輪になるときは、例外にする。線は、部品の並びで先に
 * 出る端から始まる。
 */
export function chainLineParts(parts: readonly LonLatRing[], label: string): (readonly [number, number])[] {
  const key = (c: readonly [number, number]): string => `${c[0]},${c[1]}`;
  const pieces = parts
    .map((p) => p.filter((c, i) => i === 0 || c[0] !== p[i - 1]![0] || c[1] !== p[i - 1]![1]))
    .filter((p) => p.length >= 2);
  if (pieces.length === 0) throw new SampleBuildError(`${label}: 線の部品が無い`);
  // 端の座標 → その端を持つ部品（部品の番号と、先頭か末尾か）
  const ends = new Map<string, { piece: number; atStart: boolean }[]>();
  pieces.forEach((p, i) => {
    for (const [c, atStart] of [[p[0]!, true], [p[p.length - 1]!, false]] as const) {
      const k = key(c);
      const l = ends.get(k);
      if (l === undefined) ends.set(k, [{ piece: i, atStart }]);
      else l.push({ piece: i, atStart });
    }
  });
  for (const [k, l] of ends) {
    if (l.length > 2) throw new SampleBuildError(`${label}: ${l.length} つの部品が点 ${k} で会う（枝分かれする線は 1 本の道にできない）`);
  }
  const loose = [...ends.entries()].filter(([, l]) => l.length === 1);
  if (loose.length === 0) throw new SampleBuildError(`${label}: 部品が輪になる（同じ点を 2 回通る線は作れない。FR-32）`);
  if (loose.length > 2) throw new SampleBuildError(`${label}: 部品がつながらない（端が ${loose.length} つある）`);

  const used = new Set<number>();
  const out: (readonly [number, number])[] = [];
  let at = loose[0]![0];
  for (;;) {
    const next = ends.get(at)!.find((e) => !used.has(e.piece));
    if (next === undefined) break;
    used.add(next.piece);
    const p = next.atStart ? pieces[next.piece]! : [...pieces[next.piece]!].reverse();
    out.push(...(out.length === 0 ? p : p.slice(1)));
    at = key(p[p.length - 1]!);
  }
  if (used.size !== pieces.length) throw new SampleBuildError(`${label}: 部品がつながらない（${pieces.length - used.size} 個が離れている）`);
  return out;
}

/**
 * 線の経路を分け、目盛りにそろえる。辺は `stepDeg` 以下で、経度の差が
 * 180 度未満になるようにする。
 */
function linePath(feature: Extract<SampleFeature, { kind: 'line' }>, collections: Collections): WorldCoordinate[] {
  const label = `${feature.id}（${feature.name}）`;
  const step = Math.min(feature.stepDeg ?? Number.POSITIVE_INFINITY, LONG_EDGE_FILL_STEP_DEG);
  const out: WorldCoordinate[] = [];
  const raw =
    feature.parts !== undefined
      ? chainLineParts(
          feature.parts.flatMap((part) => selectFeatures(collectionOf(collections, part), part).flatMap((f) => linesOf(f, label))),
          label,
        )
      : (feature.path ?? []);
  const pts = raw.map(toCoord);
  pts.forEach((a, i) => {
    out.push(a);
    const b = pts[i + 1];
    if (b === undefined) return;
    const span = Math.max(Math.abs(b.lon - a.lon), Math.abs(b.lat - a.lat));
    const parts = Math.ceil(span / step);
    for (let k = 1; k < parts; k += 1) {
      const t = k / parts;
      out.push(createCoordinate(a.lon + (b.lon - a.lon) * t, a.lat + (b.lat - a.lat) * t));
    }
  });
  const q = out.map((c) => createCoordinate(quantizeScalar(c.lon), quantizeScalar(c.lat)));
  const dedup = q.filter((c, i) => i === 0 || c.lon !== q[i - 1]!.lon || c.lat !== q[i - 1]!.lat);
  if (longEdgeStartIndexes(dedup, false).length > 0) {
    throw new SampleBuildError(`${feature.id}: 経度差 180 度以上の辺が残る`);
  }
  return dedup;
}

/**
 * 集約地物の始まりに、下位領域が 1 つ以上あることを確かめる。より新しい年に下位領域が
 * 無くなるのは、存在しない年と読まれるだけなので、例外にしない。
 */
function assertAggregateStartsWithChild(def: SampleDefinition, f: SampleFeature, calendar: Calendar): void {
  if (def.features.some((c) => parentIdOf(c) === f.id && isWithin(f.from, c.from, c.to ?? null, calendar))) return;
  throw new SampleBuildError(`${f.id}（${f.name}）: 始まりの ${formatTimePoint(f.from)}に下位領域が無い（集約地物の始まりは、いちばん早い下位領域の始まりに揃える）`);
}

/** 見本の定義と元データ（別名 → GeoJSON）から、プロジェクトを組み立てる。 */
export function buildSampleProject(def: SampleDefinition, collections: Collections): BuildResult {
  const calendar = getCalendar('gregorian');
  const log: BuildLog = { stitched: [], nudged: [], unioned: [] };
  let vertexSeq = 0;
  let ringSeq = 0;
  const ids = {
    nextVertexId: (): VertexId => asVertexId(`v-${(vertexSeq++).toString(36)}`),
    nextRingId: () => asRingId(`r-${(ringSeq++).toString(36)}`),
  };

  const areaVertices: Vertex[] = []; // 先に組んだ面の頂点（隣の面が同じ座標で同じ id を引く）
  const lineVertexByKey = new Map<string, Vertex>(); // 線どうしの共有頂点
  const built = new Map<string, { feature: Feature; vertices: Vertex[] }>();

  const attrs = (f: SampleFeature) => createBasicAttributes(f.name, f.from.year, f.to?.year ?? DECORATIVE_OPEN_END_YEAR);
  // 面の仮の色（下で自動配色の計画か `colorIndex` の色に置き換える）。
  const areaPlaceholder = areaColor(colorAtIndex(DEFAULT_PALETTE, 0));

  for (const f of def.features) {
    const id = asFeatureId(f.id);
    const label = `${f.id}（${f.name}）`;
    const parentId = parentIdOf(f);
    const optional = parentId === undefined ? {} : { parentId: asFeatureId(parentId) };
    let feature: Feature;
    let vertices: Vertex[] = [];
    switch (f.kind) {
      case 'aggregate': {
        const children = def.features.filter((c) => parentIdOf(c) === f.id).map((c) => asFeatureId(c.id));
        if (children.length === 0) throw new SampleBuildError(`${label}: 下位領域の無い集約地物は作らない`);
        feature = createAggregateFeature(id, attrs(f), AGGREGATE_COLOR, optional);
        break;
      }
      case 'area': {
        const mp = areaGeometry(f, collections, log);
        const shape = buildDirectDomainShape(mp, ids, areaVertices);
        if (shape === undefined) throw new SampleBuildError(`${label}: 形が空`);
        for (const ring of shape.shape.rings) {
          if (new Set(ring.vertexIds).size !== ring.vertexIds.length) {
            throw new SampleBuildError(`${label}: 1 本の輪が同じ頂点を 2 回引く（同じ座標を 2 回通る輪。FR-32）`);
          }
        }
        const coordinateById = new Map(shape.vertices.map((v) => [v.id, v.coordinate] as const));
        // 地図の端と極まで下ろした輪（元データの南極大陸）は、画面の［一周の輪郭に変換］と同じ
        // 関数で、海岸線だけにする。
        const leafShape = convertedToCircling(shape.shape, (v) => coordinateById.get(v)) ?? shape.shape;
        const cited = new Set(leafShape.rings.flatMap((r) => r.vertexIds));
        vertices = shape.vertices.filter((v) => cited.has(v.id));
        areaVertices.push(...vertices);
        feature = createLeafFeature(id, attrs(f), areaPlaceholder, leafShape, optional);
        break;
      }
      case 'point': {
        let lonLat: readonly [number, number];
        if (Array.isArray(f.at)) {
          lonLat = f.at as readonly [number, number];
        } else {
          const part = f.at as SamplePart;
          const hits = selectFeatures(collectionOf(collections, part), part);
          if (hits.length !== 1) throw new SampleBuildError(`${label}: 元の点が 1 つに絞れない（${hits.length} 件）`);
          lonLat = pointOf(hits[0]!, label);
        }
        const v = createVertex(ids.nextVertexId(), storedCoordinate(toCoord(lonLat)));
        vertices = [v];
        feature = createPointFeature(id, attrs(f), LINE_POINT_COLOR, v.id);
        break;
      }
      case 'line': {
        const path = linePath(f, collections);
        const seen = new Set<VertexId>();
        const vids: VertexId[] = [];
        for (const c of path) {
          const key = vertexCoordKey(c);
          let v = lineVertexByKey.get(key);
          if (v === undefined) {
            v = createVertex(ids.nextVertexId(), storedCoordinate(c));
            lineVertexByKey.set(key, v);
          }
          if (seen.has(v.id)) throw new SampleBuildError(`${label}: 線が同じ点を 2 回通る（FR-32）`);
          seen.add(v.id);
          vids.push(v.id);
          vertices.push(v);
        }
        feature = createLineFeature(id, attrs(f), LINE_POINT_COLOR, vids);
        break;
      }
    }
    if (f.kindLabel !== undefined) feature = withKindLabel(feature, f.kindLabel);
    if (f.memo !== undefined) feature = withDetailDocument(feature, f.memo);
    built.set(f.id, { feature, vertices });
  }

  // 面の色: 自動配色の計画でパレットの色にする（隣り合う同じ階層の面は違う色）。
  const allFeatures = [...built.values()].map((b) => b.feature);
  const leafIds = new Set<FeatureId>(allFeatures.filter((x) => x.kind === FEATURE_KIND.Leaf).map((x) => x.id));
  const plan = computeColorPlan(buildAdjacencyFromLeaves(allFeatures), DEFAULT_PALETTE, leafIds);

  const histories: FeatureHistory[] = def.features.map((f) => {
    const b = built.get(f.id)!;
    let feature = b.feature;
    const p = plan.get(feature.id);
    if ((f.kind === 'area' || f.kind === 'aggregate') && isAreaFeature(feature) && f.colorIndex !== undefined) {
      feature = { ...feature, color: areaColor(colorAtIndex(DEFAULT_PALETTE, f.colorIndex)) };
    } else if (p !== undefined && isAreaFeature(feature)) {
      feature = { ...feature, color: areaColor(p.fillColor, p.selectedColor) };
    }
    if (feature.kind === FEATURE_KIND.Aggregate) assertAggregateStartsWithChild(def, f, calendar);
    const anchor = createAnchor(asAnchorId(`a-${f.id}-${f.from.year}`), createAnchorSnapshot([feature], createVertexStore(b.vertices)));
    const entry = createAnchorEntry(anchor, f.from, f.to ?? null);
    return { featureId: feature.id, series: normalizeSeries([entry], calendar) };
  });

  const base = buildEmptyProject();
  const ui = base.uiSettings;
  const project: DomainProject = {
    ...base,
    histories,
    baseMap: { source: REPLACED_BASEMAP_SOURCE, meta: FULL_WORLD_META },
    uiSettings: {
      ...ui,
      project: {
        ...ui.project,
        projectName: def.projectName,
        equatorLengthKm: EARTH_EQUATOR_LENGTH_KM,
        flattening: EARTH_FLATTENING,
        timelineMinYear: def.timeline.min,
        timelineMaxYear: def.timeline.max,
        ...(def.zoomMax === undefined ? {} : { zoomMax: def.zoomMax }),
      },
    },
  };
  return { project, log };
}
