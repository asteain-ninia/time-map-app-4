// 平らな多角形にも、世界を一周する輪を含む面にも使える土地の計算。
//
// 入力が全部平らな多角形なら、`subtract-across-seam.ts` で計算する。1 つでも一周の輪を持てば、
// ほかも同じ形式に直して `world-ring/world-land.ts` で計算する。

import type { RingEnds } from '../vertex-weld';
import type { WorldCoordinate } from '../coordinate';
import { finishProcessSteps } from '../finish-steps';
import { FEATURE_KIND } from '../feature';
import { referenceLonForMultiPolygon } from '../geo/seam';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { EMPTY_MULTI_POLYGON, isMultiPolygonEmpty, type GeoMultiPolygon } from '../geometry/types';
import type { Forest } from '../hierarchy/forest';
import { resolveFeatureArea, resolveLeafShape, SHAPE_RESOLUTION_FAILURE } from '../hierarchy/resolve-shape';
import type { FeatureId } from '../ids';
import { shapeCirclesWorld, type Shape } from '../ring';
import type { Vertex, VertexStore } from '../vertex';
import { leafWorldAreas } from '../world-ring/feature-world-area';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { combineWorldAreas, normalizedWorldArea } from '../world-ring/world-area-ops';
import {
  isCalculable,
  joinableAreaOfPlanar,
  sameWorldLand,
  shapeKeepsWorldLandSteps,
  subtractWorldLandSteps,
  withoutPassingPoints,
  withoutPlacedPoints,
  worldCommonDeg2,
  worldLandDeg2,
  worldLandWithinRoundingOf,
  worldOverlap,
  worldPerimeter,
} from '../world-ring/world-land';
import { worldAreaDeg2, type WorldArea } from '../world-ring/world-ring';
import {
  buildDirectDomainShape,
  buildWorldDomainShape,
  type BuiltDirectDomainShape,
  type DirectDomainIdPorts,
} from './direct-domain';
import type { PriorRing } from './ring-identity';
import {
  areasMatchWithinRounding,
  commonPartsInFrameOf,
  landWithinRoundingOf,
  mergeAcrossSeam,
  netLonLatArea,
  sameLandAcrossSeam,
  shapeKeepsArea,
  subtractAcrossSeam,
  uniteAcrossSeam,
} from './subtract-across-seam';

/**
 * 面 1 つ、または計算途中の土地。`area` は、平らな多角形では点を打ち直す前の面積で、
 * 組み立てた形の検算に使う。
 */
export type Land =
  | { readonly kind: 'planar'; readonly shape: GeoMultiPolygon; readonly area?: number }
  | { readonly kind: 'world'; readonly shape: WorldArea };

export type LandResult =
  | { readonly kind: 'ok'; readonly land: Land }
  | { readonly kind: 'empty' }
  | { readonly kind: 'rejected' };

const REJECTED = { kind: 'rejected' } as const;
const EMPTY = { kind: 'empty' } as const;
export const EMPTY_LAND: Land = { kind: 'planar', shape: EMPTY_MULTI_POLYGON };
export const isEmptyLand = (land: Land): boolean =>
  land.kind === 'planar' ? isMultiPolygonEmpty(land.shape) : land.shape.length === 0;

const worldOf = (land: Land): WorldArea =>
  land.kind === 'world' ? land.shape : joinableAreaOfPlanar(land.shape);

/** `lands` の計算の結果から、{@link worldOf} が置いた点を除いた土地。 */
function landWithoutPlacedPoints(area: WorldArea, lands: readonly Land[]): LandResult {
  const planar = lands.flatMap((land) => (land.kind === 'planar' ? [land.shape] : []));
  const own = lands.flatMap((land) => (land.kind === 'world' ? land.shape : [])).flatMap(({ outer, holes }) => [outer, ...holes].flatMap(({ points }) => points));
  const shape = withoutPlacedPoints(area, planar, own);
  return shape === undefined ? REJECTED : { kind: 'ok', land: { kind: 'world', shape } };
}

/** 記録の形の土地。頂点が引けないか、一周の輪が読めなければ undefined。 */
export function landOfShape(shape: Shape, store: VertexStore): Land | undefined {
  if (!shapeCirclesWorld(shape)) {
    const planar = resolveLeafShape(shape, store);
    return planar === undefined ? undefined : { kind: 'planar', shape: planar };
  }
  const world = resolveWorldArea(shape, store);
  return world === undefined || !isCalculable(world) ? undefined : { kind: 'world', shape: world };
}

/** 土地の、つながった片ごとの、外周が囲む所（穴の中も含む）。 */
export const landPieces = (land: Land): readonly Land[] =>
  land.kind === 'planar'
    ? land.shape.flatMap(([outer]) => (outer === undefined ? [] : [{ kind: 'planar' as const, shape: [[outer]] }]))
    : land.shape.map(({ outer }) => ({ kind: 'world' as const, shape: [{ outer, holes: [] }] }));

/** 2 つの土地が重なるか。集合演算が断ったら重なると答える。 */
export function landsShareLand(a: Land, b: Land): boolean {
  if (a.kind === 'planar' && b.kind === 'planar') {
    const commons = commonPartsInFrameOf(a.shape, b.shape);
    return commons === undefined || commons.some((common) => !isMultiPolygonEmpty(common));
  }
  return worldOverlap(worldOf(a), worldOf(b))?.length !== 0;
}

/**
 * 土地の広さ（地図の平面の上の度の 2 乗。重なりは 1 度だけ数える）と、輪の長さの合計（度）。
 * 計算できなければ undefined。
 *
 * 平らな多角形の計算と、一周の輪を含む計算は、極に触れる角の読み方が違う。2 つの読み方で広さが
 * 合わない面は、広さを決められないので undefined を返す。
 */
export function measureLand(land: Land): { readonly deg2: number; readonly perimeter: number } | undefined {
  const area = worldOf(land);
  const deg2 = worldLandDeg2(area);
  if (deg2 === undefined) return undefined;
  const perimeter = worldPerimeter(area);
  if (land.kind === 'planar' && !areasMatchWithinRounding(deg2, netLonLatArea(land.shape), 2 * perimeter)) return undefined;
  return { deg2, perimeter };
}

/**
 * `lands` を合わせる。平らな多角形は `like` に合わせた経度で足す。一周の輪があれば、
 * 足さずに並べる。
 */
export function uniteLands(lands: readonly Land[], like: Land): Land | undefined {
  const planar = lands.flatMap((land) => (land.kind === 'planar' ? [land.shape] : []));
  if (like.kind === 'world' || planar.length < lands.length) return { kind: 'world', shape: lands.flatMap(worldOf) };
  const shape = uniteAcrossSeam(planar, referenceLonForMultiPolygon(like.shape));
  return shape === undefined ? undefined : { kind: 'planar', shape };
}

/**
 * `subject` から `clip` を引く。`keepPoints` は {@link subtractAcrossSeam} に渡す。
 * 一周の輪を含む計算では使わない。
 */
export const subtractLand = (subject: Land, clip: Land, keepPoints: readonly WorldCoordinate[]): LandResult =>
  finishProcessSteps(subtractLandSteps(subject, clip, keepPoints));

/** {@link subtractLand} を、一周の輪を含むときに集合演算 1 回ごとに区切って進める。 */
export function* subtractLandSteps(
  subject: Land,
  clip: Land,
  keepPoints: readonly WorldCoordinate[],
): Generator<void, LandResult, void> {
  if (subject.kind === 'planar' && clip.kind === 'planar') {
    const cut = subtractAcrossSeam(subject.shape, clip.shape, keepPoints);
    if (cut.kind !== 'ok') return cut.kind === 'empty' ? EMPTY : REJECTED;
    return { kind: 'ok', land: { kind: 'planar', shape: cut.shape, area: cut.area } };
  }
  const cut = yield* subtractWorldLandSteps(worldOf(subject), worldOf(clip));
  return cut.kind === 'ok' ? landWithoutPlacedPoints(cut.area, [subject, clip]) : cut;
}

/**
 * `base` に、`addition` のうち `within` の中にある所を足す（{@link mergeAcrossSeam} と同じ
 * 決まり）。
 */
export function mergeLand(
  base: Land,
  addition: Land,
  within: Land | undefined,
  keepPoints: readonly WorldCoordinate[],
): LandResult {
  if (base.kind === 'planar' && addition.kind === 'planar' && within?.kind !== 'world') {
    const merged = mergeAcrossSeam(base.shape, addition.shape, within?.shape, keepPoints);
    return merged.kind === 'ok' ? { kind: 'ok', land: { kind: 'planar', shape: merged.shape, area: merged.area } } : REJECTED;
  }
  const [own, extra, limit] = [worldOf(base), worldOf(addition), within === undefined ? undefined : worldOf(within)];
  if (![own, extra, limit ?? []].every(isCalculable)) return REJECTED;
  const added = limit === undefined ? normalizedWorldArea(extra) : combineWorldAreas(BOOLEAN_OP.Intersection, extra, limit);
  if (!added.ok) return REJECTED;
  const merged = combineWorldAreas(BOOLEAN_OP.Union, own, added.area);
  const overlap = worldCommonDeg2(own, added.area);
  if (!merged.ok || overlap === undefined) return REJECTED;
  const expected = worldAreaDeg2(own) + worldAreaDeg2(added.area) - overlap;
  const margin = worldPerimeter(own) + worldPerimeter(added.area);
  return areasMatchWithinRounding(worldAreaDeg2(merged.area), expected, margin)
    ? landWithoutPlacedPoints(withoutPassingPoints(merged.area, keepPoints), [base, addition, ...(within === undefined ? [] : [within])])
    : REJECTED;
}

/** 2 つの土地が、座標の丸めの違いを除いて同じか。 */
export const sameLand = (a: Land, b: Land): boolean =>
  a.kind === 'planar' && b.kind === 'planar' ? sameLandAcrossSeam(a.shape, b.shape) : sameWorldLand(worldOf(a), worldOf(b));

/** 計算した土地から、記録の形を組み立てる。 */
export const buildLandShape = (
  land: Land,
  ids: DirectDomainIdPorts,
  reuseVertices: readonly Vertex[],
  prior: readonly PriorRing[] = [],
  ends?: RingEnds,
): BuiltDirectDomainShape | undefined =>
  land.kind === 'planar'
    ? buildDirectDomainShape(land.shape, ids, reuseVertices, prior, ends)
    : buildWorldDomainShape(land.shape, ids, reuseVertices, prior, ends);

/** `subject` の土地が、座標の丸めでできる細い片を除いて `clip` の中にあるか。 */
export const landWithin = (subject: Land, clip: Land): boolean =>
  subject.kind === 'planar' && clip.kind === 'planar'
    ? landWithinRoundingOf(subject.shape, clip.shape)
    : worldLandWithinRoundingOf(worldOf(subject), worldOf(clip));

/** 組み立てた形を読み直した土地が、計算の結果 `land` と合うか。 */
export const shapeKeepsLand = (built: BuiltDirectDomainShape, land: Land): boolean =>
  finishProcessSteps(shapeKeepsLandSteps(built, land));

/** {@link shapeKeepsLand} を、一周の輪を含むときに集合演算 1 回ごとに区切って進める。 */
export function* shapeKeepsLandSteps(built: BuiltDirectDomainShape, land: Land): Generator<void, boolean, void> {
  return land.kind === 'planar' && !shapeCirclesWorld(built.shape)
    ? shapeKeepsArea(built.shape, built.vertices, land.area ?? netLonLatArea(land.shape))
    : yield* shapeKeepsWorldLandSteps(built.shape, built.vertices, worldOf(land));
}

/** 地物と、その下の全部の地物のどれかが、世界を一周する輪を持つか。 */
export function anyLeafCircles(forest: Forest, ids: readonly FeatureId[]): boolean {
  const stack = [...ids];
  const seen = new Set<FeatureId>();
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const feature = forest.byId.get(id);
    if (feature?.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape)) return true;
    stack.push(...(forest.childrenOf.get(id) ?? []));
  }
  return false;
}

/**
 * 地物の土地（自身の形と、配下のすべての地物の形）。比べるためのもので、足し合わせた輪郭とは
 * 限らない。
 */
export interface FeatureLand {
  /** 平らな多角形で書けるときの土地。 */
  readonly planar: GeoMultiPolygon | undefined;
  /** 種類と極の側を保った、1 つずつの形の並び。 */
  readonly world: () => WorldArea | undefined;
}

/** 地物 `id` の土地。形を解けなければ undefined。 */
export function landOfFeature(forest: Forest, store: VertexStore, id: FeatureId): FeatureLand | undefined {
  const world = (): WorldArea | undefined => leafWorldAreas(forest, store, [id])?.flat();
  const resolved = resolveFeatureArea(forest, store, id);
  if (resolved.status === 'ok') return { planar: resolved.area, world };
  if (resolved.reason.kind !== SHAPE_RESOLUTION_FAILURE.WorldCircling) return undefined;
  return world() === undefined ? undefined : { planar: undefined, world };
}

/** 2 つの土地が、座標の丸め誤差の違いを除いて同じか。両方を平らな多角形で表せるなら、そちらで比べる。 */
export function sameFeatureLand(a: FeatureLand, b: FeatureLand): boolean {
  if (a.planar !== undefined && b.planar !== undefined) {
    return landWithinRoundingOf(a.planar, b.planar) && landWithinRoundingOf(b.planar, a.planar);
  }
  const [worldA, worldB] = [a.world(), b.world()];
  return worldA !== undefined && worldB !== undefined && sameWorldLand(worldA, worldB);
}
