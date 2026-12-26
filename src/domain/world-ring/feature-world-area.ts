// 世界を一周する輪を持つ地物の、地図に描く面。
//
// 一周の輪は平らな多角形では書けないので、`hierarchy/resolve-shape.ts` の `resolveFeatureArea` は `world-circling` で
// 断る。描画と当たり判定は、断られた地物だけをここで計算し直す。集約地物は、下にある形の全部の和になる。

import { FEATURE_KIND } from '../feature';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { commonLonFrame, foldedCoordinate, ringLonExtentCenter, unwrapRingClosed } from '../geo/seam';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import type { GeoMultiPolygon } from '../geometry/types';
import { descendantIds, type Forest } from '../hierarchy/forest';
import { mergePairwise, unionAreasPairwise, type AreaUnionMemo } from '../hierarchy/resolve-shape';
import type { FeatureId } from '../ids';
import type { VertexStore } from '../vertex';
import { resolveWorldArea } from './recorded-shape';
import { combineWorldAreas } from './world-area-ops';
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
 * 普通の輪だけの面の並びを、できるだけ普通の集合演算で足しておく。一周分を展開する計算（{@link combineWorldAreas}）は
 * 重いので、そちらへ渡す面を減らす。並びの全体が経度を一周するときは、経度で分けた組ごとに足す。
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
 * 普通の下位領域を普通の集合演算で足した面 `area` の外周が、地図の四角と同じ広さなら、その外周を世界の全部に替えた面。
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

/** `ids` の地物と、その下の全部の地物の形。1 つずつ計算の面に直し、足さずに並べる。読めない輪があれば undefined。 */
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
