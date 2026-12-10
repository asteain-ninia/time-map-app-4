// 見本の定義と元データから、アプリのプロジェクト（DomainProject）を組み立てる。純粋（ファイルを読まない）。
//
// 組み立てはアプリ自身の関数で行う。保存形式の写しを手で書かない（保存形式は互換を保証していない）。
// - 面の形: 集合演算（`geometry` の union）、落ちた一直線上の点の挿し直し（`restoreDroppedPoints`）、長い辺の刻み
//   （`subdivideLongEdges`）、形から面を組む関数（`buildDirectDomainShape`。輪の入れ子と頂点の使い回しを持つ）。
// - 隣り合う面の境: 先に組んだ面の頂点を `buildDirectDomainShape` に渡し、座標の鍵（`vertexCoordKey`）が同じ点は
//   同じ頂点 id を引かせる（共有頂点）。座標が同じでも id が違うと、アプリは隣の境として扱わない。
// - 歴史の錨: 地物ごとに自分の歴史を持たせる（B58 の揃った形。錨には持ち主の地物だけが載る）。末端・点・線は
//   錨 1 つ。集約地物は、下位領域の始まり・終わりの年ごとに錨を分け、各錨の下位領域の一覧をその年に居る
//   下位領域にする。
// - 色: 面は自動配色の計画（`computeColorPlan`）でパレットの色にする（パレットに無い色だと、後の年で何かを
//   消したときに塗り直されて錨が増える。現状.md の B178）。自動配色は同じ上位領域の下の隣だけを塗り分けるので、
//   定義の `colorIndex` でパレットの何番目かを名指しできる（係争地の両側を塗り分けるため）。線情報と点情報は
//   全部決まった色（`LINE_POINT_FILL_COLOR` と `LINE_POINT_SELECTED_COLOR`。下絵のどの色からも浮く色）で、
//   定義では名指ししない。
// - プロジェクトの土台: 新規作成と同じ `buildEmptyProject`。下絵はベースマップの差し替えと同じ参照
//   （`assets/basemap.img`）にする。プリセットの参照のままだと出界図が映る。
// - 測地の値: 見本は地球の地図なので、赤道長と扁平率を名指しして書く（`EARTH_EQUATOR_LENGTH_KM`・
//   `EARTH_FLATTENING`。新規作成の既定を継がない）。置き場は画面の設定と同じ 1 か所（保存ファイルの
//   `ui.project`）。
//
// 断る形（例外を投げる）: 自分と交わる輪・長さ 0 の辺（アプリの読み込みの検査は見ない。B323）、1 本の輪が同じ
// 頂点を 2 回引く形、集合演算が断った形。隣との境の食い違い（T 字の継ぎ目など）は topology.ts が見る。

import { createAnchor, createAnchorSnapshot } from '../../src/domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../src/domain/anchor-series';
import { createBasicAttributes, createColorInfo, DECORATIVE_OPEN_END_YEAR, type ColorInfo } from '../../src/domain/attributes';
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
  withDetailDocument,
  withKindLabel,
  withParentId,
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
import { getCalendar } from '../../src/domain/time/calendar';
import { timePointYear } from '../../src/domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../src/domain/vertex';
import { vertexCoordKey } from '../../src/domain/vertex-weld';
import { REPLACED_BASEMAP_SOURCE } from '../../src/ui/file-ops/basemap-replace';
import { buildEmptyProject } from '../../src/ui/file-ops/save-context';

import type { SampleDefinition, SampleFeature, SamplePart } from './definition';
import { linesOf, pointOf, polygonsOf, selectFeatures, type GeoJsonCollection, type LonLatPolygon, type LonLatRing } from './geojson';

/**
 * 全周する輪（南極大陸のように、1 本の輪が経度 -180 と +180 の両方に頂点を持つ形）で、+180 の頂点を西へ
 * ずらす幅（度）。ずらさないと、畳んだ座標で -180 の頂点と同じ点になり、1 本の輪が同じ頂点を 2 回引く。
 * 地図の上で 1 m ほどの隙間になる。
 */
export const FULL_WRAP_NUDGE_DEG = 1e-5;

/**
 * 見本の測地の値（地球）。アプリは面積・長さをこの値の楕円体の上で測る（扁平率 0 なので球）。見本の
 * 定義や筋書きに書いた面積・長さは、この値で出た数。
 */
export const EARTH_EQUATOR_LENGTH_KM = 40075;
export const EARTH_FLATTENING = 0;

/** 面の線の色（追加の道具の既定と同じ。`src/ui/add/AddPropertyForm.tsx`）。 */
const BORDER_COLOR = '#0d47a1';
/** 集約地物の色（所属変更で新しい上位領域を作るときの既定と同じ。`src/domain/affiliation/proposal.ts`）。 */
const AGGREGATE_COLOR: ColorInfo = createColorInfo(true, '#cccccc', '#ffaa00', '#666666');

/**
 * 線情報と点情報の色（マゼンタ）。アプリは線と点を、塗りの色（選んでいる間は選択中の色）1 色で描き、
 * 文字も同じ色で書く。下絵（`manual/basemap/style.json` の海と第一〜第五分高面）のどの色からも浮く色にする。
 * 面のパレットの色は使わない（1 色目の #4e79a7 は海の #556fb5 とほとんど同じで、線と点が消える）。
 * 選んでいる間の色（シアン。描画の予備の選択色と同じ）は、アプリの規則（`deriveSelectedColor`）で導かずに
 * 決める。導くと #ff5cff になり、選ぶ前と見分けにくい（CIEDE2000 で 6.4）。
 * 下絵の 6 色との差と、選ぶ前と選んでいる間の差（どれも CIEDE2000 で 25 以上）は line-point-color.test.ts が
 * 確かめる。
 */
export const LINE_POINT_FILL_COLOR = '#ff00ff';
export const LINE_POINT_SELECTED_COLOR = '#00e5ff';
const LINE_POINT_COLOR: ColorInfo = createColorInfo(true, LINE_POINT_FILL_COLOR, LINE_POINT_SELECTED_COLOR, BORDER_COLOR);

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

/** 連続する同じ点を落とす（目盛りに揃えると隣り合う 2 点が重なることがある）。輪を閉じる辺も見る。 */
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
 * 面の元を、連続の枠の多角形の集まりにする。±180 度で切れた面（同じ地物の中に、経度 +180 に触れる多角形と
 * -180 に触れる多角形がある）は、-180 側を +360 ずらして和を取り、継ぎ直す。
 */
function areaGeometry(feature: Extract<SampleFeature, { kind: 'area' }>, collections: Collections, log: BuildLog): GeoMultiPolygon {
  const label = `${feature.id}（${feature.name}）`;
  // 1 つの元が地物を 2 つ以上選んだとき（where の値の配列）は、地物ごとに和を取る（隣り合う州の境や、州の穴に
  // 入った州を消すため）。omit は元が選んだ多角形の全部に当てる。
  const groups: LonLatPolygon[][] = feature.parts.flatMap((part) => {
    const perFeature = selectFeatures(collectionOf(collections, part), part).map((f) => polygonsOf(f, label));
    const kept = new Set(omitPolygons(perFeature.flat(), part, label));
    return perFeature.map((polys) => polys.filter((p) => kept.has(p))).filter((polys) => polys.length > 0);
  });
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
    // 集合演算は一直線上の途中の点を消す。消えた点を隣も引いていると T 字の継ぎ目になるので、元の点を挿し直す。
    const keep = pieces.flatMap((p) => p.flatMap((poly) => poly.flatMap((ring) => ring)));
    mp = restoreDroppedPoints(acc, keep);
    if (stitch) log.stitched.push(feature.id);
    if (pieces.length > 1) log.unioned.push(feature.id);
  }

  // 全周する輪: +180 の頂点を西へずらす。
  let nudged = false;
  mp = mp.map((poly) =>
    poly.map((ring) => {
      const lons = ring.map((c) => c.lon);
      if (!(Math.min(...lons) <= -180 && Math.max(...lons) >= 180)) return ring;
      nudged = true;
      return ring.map((c) => (c.lon >= 180 ? createCoordinate(quantizeScalar(c.lon - FULL_WRAP_NUDGE_DEG), c.lat) : c));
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

/** 元の `omit` に書いた点を内側に含む多角形を除く。どの多角形にも入らない点があれば断る（書き誤り）。 */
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
 * 線の部品を端どうしでつなぎ、1 本の道にする。端の座標がちょうど一致する所だけをつなぐ（許容値は持たない）。
 * 1 本の道にならない形（離れた部品が残る・3 つ以上の部品が 1 点で会う・輪になる）は断る。
 * 道は、部品の並びで先に出る端から始まる。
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

/** 線の経路を刻み、目盛りに揃える。辺は `stepDeg` 以下、かつ経度差 180 度未満にする。 */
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

/** 集約地物の存続期間を、下位領域の顔ぶれが同じ区間に分けたもの。`to` が無い区間は集約地物の終わりまで続く。 */
interface AggregateSpan {
  readonly from: number;
  readonly to: number | undefined;
  readonly children: FeatureId[];
}

/**
 * 集約地物の存続期間を、下位領域が始まる年・終わる年で区切る。どの区間にも下位領域が 1 つ以上要る
 * （下位領域の無い集約地物は、アプリが食い違いと言う）。
 */
function aggregateSpans(def: SampleDefinition, f: SampleFeature): AggregateSpan[] {
  const label = `${f.id}（${f.name}）`;
  const children = def.features.filter((c) => c.parent === f.id);
  const end = f.to ?? Number.POSITIVE_INFINITY;
  const cuts = new Set<number>([f.from]);
  for (const c of children) {
    if (c.from > f.from && c.from < end) cuts.add(c.from);
    if (c.to !== undefined && c.to > f.from && c.to < end) cuts.add(c.to);
  }
  const starts = [...cuts].sort((a, b) => a - b);
  return starts.map((from, i) => {
    const next = starts[i + 1];
    const alive = children.filter((c) => c.from <= from && (c.to === undefined || c.to > from)).map((c) => asFeatureId(c.id));
    if (alive.length === 0) throw new SampleBuildError(`${label}: ${from} 年からの区間に下位領域が無い（集約地物の始まりは、いちばん早い下位領域の年に揃える）`);
    return { from, to: next, children: alive };
  });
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

  const attrs = (f: SampleFeature) => createBasicAttributes(f.name, f.from, f.to ?? DECORATIVE_OPEN_END_YEAR);
  // 面の仮の色（下で自動配色の計画か `colorIndex` の色に置き換える）。
  const areaPlaceholder = createColorInfo(true, colorAtIndex(DEFAULT_PALETTE, 0), deriveSelectedColor(colorAtIndex(DEFAULT_PALETTE, 0)), BORDER_COLOR);

  for (const f of def.features) {
    const id = asFeatureId(f.id);
    const label = `${f.id}（${f.name}）`;
    let feature: Feature;
    let vertices: Vertex[] = [];
    switch (f.kind) {
      case 'aggregate': {
        const children = def.features.filter((c) => c.parent === f.id).map((c) => asFeatureId(c.id));
        if (children.length === 0) throw new SampleBuildError(`${label}: 下位領域の無い集約地物は作らない`);
        feature = createAggregateFeature(id, attrs(f), AGGREGATE_COLOR, children);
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
        vertices = [...shape.vertices];
        areaVertices.push(...vertices);
        feature = createLeafFeature(id, attrs(f), areaPlaceholder, shape.shape);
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
    if (f.parent !== undefined) feature = withParentId(feature, asFeatureId(f.parent));
    if (f.kindLabel !== undefined) feature = withKindLabel(feature, f.kindLabel);
    if (f.memo !== undefined) feature = withDetailDocument(feature, f.memo);
    built.set(f.id, { feature, vertices });
  }

  // 面の色: 自動配色の計画でパレットの色にする（隣り合う同じ階層の面は違う色）。
  const allFeatures = [...built.values()].map((b) => b.feature);
  const leafIds = new Set<FeatureId>(allFeatures.filter((x) => x.kind === FEATURE_KIND.Leaf).map((x) => x.id));
  const plan = computeColorPlan(buildAdjacencyFromLeaves(allFeatures, createVertexStore(areaVertices)), DEFAULT_PALETTE, leafIds);

  const histories: FeatureHistory[] = def.features.map((f) => {
    const b = built.get(f.id)!;
    let feature = b.feature;
    const p = plan.get(feature.id);
    if (f.kind === 'area' && f.colorIndex !== undefined) {
      const fill = colorAtIndex(DEFAULT_PALETTE, f.colorIndex);
      feature = { ...feature, color: createColorInfo(true, fill, deriveSelectedColor(fill), BORDER_COLOR) };
    } else if (p !== undefined) {
      feature = { ...feature, color: createColorInfo(true, p.fillColor, p.selectedColor, BORDER_COLOR) };
    }
    const end = f.to === undefined ? null : timePointYear(f.to);
    if (feature.kind === FEATURE_KIND.Aggregate) {
      // 集約地物は、下位領域の顔ぶれが変わる年ごとに錨を分ける（錨に載る下位領域の一覧が、その年に居る
      // 下位領域と一致しないと、読み込みの検査が親子の食い違いを言う）。
      const aggregate = feature;
      const entries = aggregateSpans(def, f).map((span) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${f.id}-${span.from}`), createAnchorSnapshot([{ ...aggregate, childIds: span.children }], createVertexStore([]))),
          timePointYear(span.from),
          span.to === undefined ? end : timePointYear(span.to),
        ),
      );
      return { featureId: feature.id, series: normalizeSeries(entries, calendar) };
    }
    const anchor = createAnchor(asAnchorId(`a-${f.id}-${f.from}`), createAnchorSnapshot([feature], createVertexStore(b.vertices)));
    const entry = createAnchorEntry(anchor, timePointYear(f.from), end);
    return { featureId: feature.id, series: normalizeSeries([entry], calendar) };
  });

  const base = buildEmptyProject();
  const ui = base.uiSettings;
  if (ui === undefined) throw new SampleBuildError('新規作成の土台に画面の設定が無い');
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
