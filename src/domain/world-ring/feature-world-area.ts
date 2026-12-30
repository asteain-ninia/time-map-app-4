// 世界を一周する輪のある地物の、地図に描く面。
//
// 一周の輪は平らな多角形にできないので、`hierarchy/resolve-shape.ts` の `resolveFeatureArea` は
// `world-circling` で断る。描画・当たり判定・範囲には {@link resolveDrawnArea}、面積には
// {@link resolveMeasuredArea} を使う。集約地物は、下位の形を全部足す。

import { FEATURE_KIND } from '../feature';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { commonLonFrame, foldedCoordinate, ringLonExtentCenter, unwrapRingClosed } from '../geo/seam';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import type { GeoMultiPolygon } from '../geometry/types';
import { descendantIds, directChildIds, type Forest } from '../hierarchy/forest';
import {
  mergePairwise,
  resolveFeatureArea,
  resolveLeafShape,
  SHAPE_RESOLUTION_FAILURE,
  unionAreasPairwise,
  type AreaUnionMemo,
  type ShapeResolutionFailure,
} from '../hierarchy/resolve-shape';
import type { FeatureId, VertexId } from '../ids';
import { shapeCirclesWorld, type Shape } from '../ring';
import { getVertex, sameVertexBody, type Vertex, type VertexStore } from '../vertex';
import { resolveWorldArea } from './recorded-shape';
import { joinDisplaySeams, joinWorldDisplaySeams } from './join-display-seams';
import { combineWorldAreas, normalizedWorldArea } from './world-area-ops';
import { isReadableRing, ordinaryRing, WHOLE_WORLD_RING, WORLD_RING_KIND, type WorldArea } from './world-ring';

const isReadable = (area: WorldArea): boolean =>
  area.every(({ outer, holes }) => isReadableRing(outer) && holes.every(isReadableRing));

const isCircling = (area: WorldArea): boolean =>
  area.some(({ outer, holes }) => [outer, ...holes].some(({ kind }) => kind === WORLD_RING_KIND.Circling));

const planarOf = (area: WorldArea): GeoMultiPolygon =>
  area.map(({ outer, holes }) => [outer.points, ...holes.map(({ points }) => points)]);

const worldOf = (area: GeoMultiPolygon): WorldArea =>
  area.map(([outer, ...holes]) => ({ outer: ordinaryRing(outer!), holes: holes.map(ordinaryRing) }));

/** 経度を一周する集まりを分ける数。どの組も一周せずに済み、普通の集合演算で足せる。 */
const SECTORS = 3;

function sectorOf(area: WorldArea): number {
  const first = area[0]!.outer.points;
  const { lon } = foldedCoordinate({ lon: ringLonExtentCenter(unwrapRingClosed(first)), lat: 0 });
  return Math.min(SECTORS - 1, Math.max(0, Math.floor(((lon + 180) / 360) * SECTORS)));
}

/**
 * 普通の輪だけの面を、先に普通の集合演算で合わせておく。{@link combineWorldAreas} は重いので、渡す
 * 面を減らす。全体で世界を一周するときは、経度で分けた組ごとに合わせる。
 */
function joinedPlanar(areas: readonly WorldArea[], featureId: FeatureId, memo: AreaUnionMemo | undefined): readonly WorldArea[] {
  const join = (group: readonly WorldArea[], groupMemo: AreaUnionMemo | undefined): readonly WorldArea[] | undefined => {
    const planar = group.map(planarOf);
    if (group.length < 2) return group;
    if (commonLonFrame(planar).wraps) return undefined;
    const joined = unionAreasPairwise(planar, featureId, groupMemo);
    const area = joined.status === 'ok' ? worldOf(joined.area) : undefined;
    // 極に触れる面どうしを足すと、読めない並びになることがある（./pole-corner）。そのときは足さずに
    // 渡す。
    return area !== undefined && isReadable(area) ? [area] : group;
  };
  const whole = join(areas, memo);
  if (whole !== undefined) return whole;
  const sectors = Array.from({ length: SECTORS }, (): WorldArea[] => []);
  for (const area of areas) sectors[sectorOf(area)]!.push(area);
  return sectors.flatMap((group) => join(group, undefined) ?? group);
}

/**
 * 普通の集合演算で合わせた `area` の外周が、地図の四角と同じなら、外周を世界全体に替える。四角の
 * 辺は地図の端で、土地の境ではない。違えば undefined。
 */
export function wholeWorldOfFrame(area: GeoMultiPolygon): WorldArea | undefined {
  const frame = area.findIndex(([outer]) => Math.abs(Math.abs(planarRingSignedAreaX2(outer!)) - MAP_AREA_X2) < 1e-6);
  return frame < 0
    ? undefined
    : worldOf(area).map((piece, i) => (i === frame ? { ...piece, outer: WHOLE_WORLD_RING } : piece));
}

/** 地図の四角（経度 360 度・緯度 180 度）の、平面の広さの 2 倍。 */
const MAP_AREA_X2 = 2 * 360 * 180;

/** `ids` の地物と、その下の全部の地物の形を並べる。足しはしない。読めない輪があれば undefined。 */
export function leafWorldAreas(
  forest: Forest,
  store: VertexStore,
  ids: readonly FeatureId[],
): readonly WorldArea[] | undefined {
  const out: WorldArea[] = [];
  for (const id of ids.flatMap((top) => [top, ...descendantIds(forest, top)])) {
    const feature = forest.byId.get(id);
    if (feature === undefined) return undefined;
    if (feature.kind !== FEATURE_KIND.Leaf) continue;
    const area = resolveWorldArea(feature.shape, store);
    if (area === undefined || !isReadable(area)) return undefined;
    if (area.length > 0) out.push(area);
  }
  return out;
}

/**
 * 世界を一周する輪のある地物の面。自身の形と、その下の全部の形を合わせる。読み取れないか、
 * 合わせられなければ undefined。
 */
export function resolveFeatureWorldArea(
  forest: Forest,
  store: VertexStore,
  featureId: FeatureId,
  memo?: AreaUnionMemo,
): WorldArea | undefined {
  const areas = leafWorldAreas(forest, store, [featureId]);
  if (areas === undefined) return undefined;
  const circling = areas.filter(isCircling);
  const planar = areas.filter((area) => !isCircling(area));
  return mergePairwise([...circling, ...joinedPlanar(planar, featureId, memo)], (a, b) => {
    const sum = combineWorldAreas(BOOLEAN_OP.Union, a, b);
    return sum.ok ? sum.area : undefined;
  });
}

/** 地図に描く土地。平らな多角形なら `planar`、世界を一周する輪があれば `world`。 */
export type DrawnArea =
  | { readonly kind: 'planar'; readonly area: GeoMultiPolygon }
  | { readonly kind: 'world'; readonly area: WorldArea }
  | { readonly kind: 'failed'; readonly reason: ShapeResolutionFailure };

type ReadableDrawnArea = Exclude<DrawnArea, { kind: 'failed' }>;

/**
 * 描画する形をキャッシュする。頂点の表が作り直されても、形と、使用するすべての頂点が同じであれば
 * 再利用する。形だけで判定すると、頂点を移動した後に古い形が残ってしまう。
 */
interface LeafDrawnEntry {
  readonly ids: readonly VertexId[];
  readonly refs: readonly (Vertex | undefined)[];
  readonly drawn: ReadableDrawnArea | undefined;
  readonly vertexCount: number;
}

// 覚えておく数の上限。歴史の錨が形を長く持つので、弱い参照だけでは増え続ける。
const DRAWN_LEAF_KEEP = 6000;
const DRAWN_VERTEX_KEEP = 1_000_000;

function drawnVertexCount(drawn: ReadableDrawnArea | undefined): number {
  if (drawn === undefined) return 0;
  return drawn.kind === 'planar'
    ? drawn.area.reduce((n, piece) => n + piece.reduce((sum, ring) => sum + ring.length, 0), 0)
    : drawn.area.reduce((n, { outer, holes }) => n + outer.points.length + holes.reduce((sum, hole) => sum + hole.points.length, 0), 0);
}

/** 末端の表示用の形を、件数と元・結果の輪の頂点数の合計の両方で制限して覚える。 */
export class DrawnLeafCache {
  private readonly entries = new Map<Shape, LeafDrawnEntry>();
  private vertexCount = 0;

  constructor(
    private readonly maxEntries = DRAWN_LEAF_KEEP,
    private readonly maxVertices = DRAWN_VERTEX_KEEP,
  ) {}

  resolve(shape: Shape, store: VertexStore): ReadableDrawnArea | undefined {
    const known = this.entries.get(shape);
    if (known !== undefined && known.ids.every((id, i) => sameVertexBody(getVertex(store, id), known.refs[i]))) {
      // 使用順の最後へ送る。
      this.entries.delete(shape);
      this.entries.set(shape, known);
      return known.drawn;
    }
    if (known !== undefined) this.drop(shape, known);
    const ids = known?.ids ?? [...new Set(shape.rings.flatMap((ring) => ring.vertexIds))];
    const refs = ids.map((id) => getVertex(store, id));
    let drawn: ReadableDrawnArea | undefined;
    if (shapeCirclesWorld(shape)) {
      const world = resolveWorldArea(shape, store);
      if (world !== undefined && world.length > 0 && isReadable(world)) drawn = { kind: 'world', area: worldWithSeams(world) };
    } else {
      const planar = resolveLeafShape(shape, store);
      if (planar !== undefined) drawn = drawnPlanarWithSeams(planar);
    }
    const vertexCount = shape.rings.reduce((n, ring) => n + ring.vertexIds.length, 0) + drawnVertexCount(drawn);
    // 単独で枠を超える形は、答えを返すが覚えない。ほかの面の記憶を追い出さない。
    if (vertexCount > this.maxVertices || this.maxEntries <= 0) return drawn;
    this.entries.set(shape, { ids, refs, drawn, vertexCount });
    this.vertexCount += vertexCount;
    for (const [oldShape, old] of this.entries) {
      if (this.entries.size <= this.maxEntries && this.vertexCount <= this.maxVertices) break;
      this.drop(oldShape, old);
    }
    return drawn;
  }

  private drop(shape: Shape, entry: LeafDrawnEntry): void {
    this.entries.delete(shape);
    this.vertexCount -= entry.vertexCount;
  }
}
const drawnLeaves = new DrawnLeafCache();

/** 末端の記録の形を表示用に変換する。描画・当たり判定・ツールの強調表示は、継ぎ目について同じ結果を使う。 */
export function resolveDrawnLeafArea(shape: Shape, store: VertexStore): ReadableDrawnArea | undefined {
  return drawnLeaves.resolve(shape, store);
}

/**
 * 面情報のうち、地図に描画する領域。世界を一周する場合は `world`、しない場合は日付変更線で
 * 分断された領域をつないだものを返す。末端の形は {@link resolveDrawnLeafArea} と同じ。
 */
export function resolveDrawnArea(forest: Forest, store: VertexStore, featureId: FeatureId, memo?: AreaUnionMemo): DrawnArea {
  const feature = forest.byId.get(featureId);
  if (feature?.kind === FEATURE_KIND.Leaf && directChildIds(forest, featureId).length === 0) {
    const drawn = resolveDrawnLeafArea(feature.shape, store);
    if (drawn !== undefined) return drawn;
    return { kind: 'failed', reason: {
      kind: shapeCirclesWorld(feature.shape) ? SHAPE_RESOLUTION_FAILURE.WorldCircling : SHAPE_RESOLUTION_FAILURE.MissingVertex,
      featureId,
    } };
  }
  return resolveArea(forest, store, featureId, memo, true);
}

/** 面積を測るための形。日付変更線ではつながず、記録したままの輪を返す。 */
export function resolveMeasuredArea(forest: Forest, store: VertexStore, featureId: FeatureId, memo?: AreaUnionMemo): DrawnArea {
  return resolveArea(forest, store, featureId, memo, false);
}

function resolveArea(
  forest: Forest, store: VertexStore, featureId: FeatureId, memo: AreaUnionMemo | undefined, join: boolean,
): DrawnArea {
  const planar = resolveFeatureArea(forest, store, featureId, memo);
  let world: WorldArea | undefined;
  if (planar.status === 'failed') {
    if (planar.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling) world = resolveFeatureWorldArea(forest, store, featureId, memo);
    return world === undefined ? { kind: 'failed', reason: planar.reason } : { kind: 'world', area: join ? worldWithSeams(world) : world };
  }
  if (forest.byId.get(featureId)?.kind === FEATURE_KIND.Aggregate) world = circlingSum(forest, store, featureId, planar.area);
  if (world !== undefined) return { kind: 'world', area: world };
  return join ? drawnPlanarWithSeams(planar.area) : { kind: 'planar', area: planar.area };
}

/** 集約の和や記録の一周する面も、不変の形を再利用できるときはつなぎ直さない。 */
const drawnPlanars = new WeakMap<GeoMultiPolygon, ReadableDrawnArea>();
const drawnWorlds = new WeakMap<WorldArea, WorldArea>();
function worldWithSeams(area: WorldArea): WorldArea {
  const known = drawnWorlds.get(area);
  if (known !== undefined) return known;
  const drawn = joinWorldDisplaySeams(area) ?? area;
  drawnWorlds.set(area, drawn);
  return drawn;
}

/** ふつうの輪の、描く形。日付変更線で切れた土地をつなぐ。ツールの対象の強調にも使う。 */
export function drawnPlanarWithSeams(area: GeoMultiPolygon): ReadableDrawnArea {
  const known = drawnPlanars.get(area);
  if (known !== undefined) return known;
  const joined = joinDisplaySeams(area);
  const drawn: ReadableDrawnArea = joined === undefined ? { kind: 'planar', area }
    : isCircling(joined) ? { kind: 'world', area: joined } : { kind: 'planar', area: planarOf(joined) };
  drawnPlanars.set(area, drawn);
  return drawn;
}

/**
 * 地物 `featureId` の下位領域の和 `area` が世界を一周するなら、一周の輪に直した面。しなければ
 * undefined。描画と、下位領域の和を 1 枚の面として記録するとき（`affiliation/aggregate-leaf-period.ts`）
 * に使う。
 *
 * 平らな和では、一周する土地が州の境か地図の端で切れ、切り口が残る。切り口は輪郭ではない。
 * 経度の範囲が一周を覆わなければ、足し直さない。
 */
export function circlingSum(forest: Forest, store: VertexStore, featureId: FeatureId, area: GeoMultiPolygon): WorldArea | undefined {
  if (!commonLonFrame([area]).wraps) return undefined;
  const whole = wholeWorldOfFrame(area);
  if (whole !== undefined) return whole;
  const joined = normalizedWorldArea(worldOf(area));
  // 両方の極に触れる和は、読めない並びになることがある。そのときは、下位領域から足し直す。
  const sum = joined.ok ? joined.area : resolveFeatureWorldArea(forest, store, featureId);
  return sum !== undefined && isCircling(sum) ? sum : undefined;
}
