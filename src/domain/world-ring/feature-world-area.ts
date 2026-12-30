// 世界を一周する輪を持つ地物の、地図に描く面。
//
// 一周の輪は平らな多角形では書けないので、`hierarchy/resolve-shape.ts` の `resolveFeatureArea` は `world-circling` で
// 断る。描画・当たり判定・範囲・面積は {@link resolveDrawnArea} を通り、断られた地物だけをここで計算し直す。集約地物は、
// 下にある形の全部の和になる。

import { FEATURE_KIND } from '../feature';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { commonLonFrame, foldedCoordinate, ringLonExtentCenter, unwrapRingClosed } from '../geo/seam';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import type { GeoMultiPolygon } from '../geometry/types';
import { descendantIds, type Forest } from '../hierarchy/forest';
import {
  mergePairwise,
  resolveFeatureArea,
  SHAPE_RESOLUTION_FAILURE,
  unionAreasPairwise,
  type AreaUnionMemo,
  type ShapeResolutionFailure,
} from '../hierarchy/resolve-shape';
import type { FeatureId } from '../ids';
import type { VertexStore } from '../vertex';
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
 * 普通の輪だけの面の並びを、できるだけ通常の集合演算で合成しておく。一周分を展開する計算（{@link combineWorldAreas}）
 * は重いので、そちらへ渡す面を減らす。並びの全体が経度を一周するときは、経度で分けた組ごとに合成する。
 */
function joinedPlanar(areas: readonly WorldArea[], featureId: FeatureId, memo: AreaUnionMemo | undefined): readonly WorldArea[] {
  const join = (group: readonly WorldArea[], groupMemo: AreaUnionMemo | undefined): readonly WorldArea[] | undefined => {
    const planar = group.map(planarOf);
    if (group.length < 2) return group;
    if (commonLonFrame(planar).wraps) return undefined;
    const joined = unionAreasPairwise(planar, featureId, groupMemo);
    const area = joined.status === 'ok' ? worldOf(joined.area) : undefined;
    // 極に触れる面どうしの和は、極の読み方（./pole-corner）で読めない並びになることがある。そのときは足さずに渡す。
    return area !== undefined && isReadable(area) ? [area] : group;
  };
  const whole = join(areas, memo);
  if (whole !== undefined) return whole;
  const sectors = Array.from({ length: SECTORS }, (): WorldArea[] => []);
  for (const area of areas) sectors[sectorOf(area)]!.push(area);
  return sectors.flatMap((group) => join(group, undefined) ?? group);
}

/**
 * 普通の下位領域を普通の集合演算で足した面 `area` の外周が、地図の四角と同じ広さなら、その外周を世界全体に替えた面。
 * 四角の辺は、地図の左右の端と極の線で、土地の境ではない。そうでなければ undefined。
 */
export function wholeWorldOfFrame(area: GeoMultiPolygon): WorldArea | undefined {
  const frame = area.findIndex(([outer]) => Math.abs(Math.abs(planarRingSignedAreaX2(outer!)) - MAP_AREA_X2) < 1e-6);
  return frame < 0
    ? undefined
    : worldOf(area).map((piece, i) => (i === frame ? { ...piece, outer: WHOLE_WORLD_RING } : piece));
}

/** 地図の四角（経度 360 度・緯度 180 度）の、平面の広さの 2 倍。 */
const MAP_AREA_X2 = 2 * 360 * 180;

/**
 * `ids` の地物と、その下のすべての地物の形。1 つずつ計算用の面に直し、足さずに並べる。読めない輪があれば undefined。
 */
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
 * 世界を一周する輪を持つ地物の面。地物自身の形と、その下の全部の地物の形を足す。輪が読めないか、和を計算
 * できないときは undefined。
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

/** 地図に描く土地。平らな多角形で書けるときは `planar`、世界を一周する輪があるときは `world`。 */
export type DrawnArea =
  | { readonly kind: 'planar'; readonly area: GeoMultiPolygon }
  | { readonly kind: 'world'; readonly area: WorldArea }
  | { readonly kind: 'failed'; readonly reason: ShapeResolutionFailure };

/**
 * 面情報の、地図に描く土地。描画・当たり判定・名前の位置・範囲・面積は、どの形を使うかをこの 1 本で決める。
 *
 * 平面の和 `resolveFeatureArea` が一周の輪を理由に断った地物と、普通の輪の下位領域だけで世界を一周する集約地物
 * （{@link circlingSum}）は `world` になる。ほかは、平面の和をそのまま返す。
 */
export function resolveDrawnArea(forest: Forest, store: VertexStore, featureId: FeatureId, memo?: AreaUnionMemo): DrawnArea {
  const planar = resolveFeatureArea(forest, store, featureId, memo);
  let world: WorldArea | undefined;
  if (planar.status === 'failed') {
    if (planar.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling) world = resolveFeatureWorldArea(forest, store, featureId, memo);
    return world === undefined ? { kind: 'failed', reason: planar.reason } : { kind: 'world', area: joinWorldDisplaySeams(world) ?? world };
  }
  if (forest.byId.get(featureId)?.kind === FEATURE_KIND.Aggregate) world = circlingSum(forest, store, featureId, planar.area);
  if (world !== undefined) return { kind: 'world', area: world };
  // B328: 末端地物でも、日付変更線で切っただけの面の両側を描画上でつなぐ。国の実際の境は残す。
  return drawnPlanarWithSeams(planar.area);
}

/** 普通の輪の表示用の形。同じ土地の日付変更線をつなぐ。末端の道具の対象・強調表示もこの答えを使う。 */
export function drawnPlanarWithSeams(area: GeoMultiPolygon): Exclude<DrawnArea, { kind: 'failed' }> {
  const joined = joinDisplaySeams(area);
  if (joined !== undefined) return isCircling(joined) ? { kind: 'world', area: joined } : { kind: 'planar', area: planarOf(joined) };
  return { kind: 'planar', area };
}

/**
 * 集約地物の平面の和 `area` が世界を一周するなら、一周の輪郭に直した面。しなければ undefined。
 *
 * 平面の和は、世界を一周する土地を州の境か地図の端で切った 1 枚の多角形になり、切り口が東西の両端に残る。切り口は
 * 外側の輪郭ではない。片の経度の範囲が一周を覆わなければ一周しないので、和の計算はやり直さない。
 */
function circlingSum(forest: Forest, store: VertexStore, featureId: FeatureId, area: GeoMultiPolygon): WorldArea | undefined {
  if (!commonLonFrame([area]).wraps) return undefined;
  const whole = wholeWorldOfFrame(area);
  if (whole !== undefined) return whole;
  const joined = normalizedWorldArea(worldOf(area));
  // 両方の極に触れる和は、極の角が読めない並びになることがある。そのときは、下位領域から足し直す。
  const sum = joined.ok ? joined.area : resolveFeatureWorldArea(forest, store, featureId);
  return sum !== undefined && isCircling(sum) ? sum : undefined;
}
