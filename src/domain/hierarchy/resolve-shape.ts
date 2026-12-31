// 地物の形を求める。末端地物は記録された輪から、集約地物は直接の下位領域を合わせて求める。
// 描画・当たり判定・検査は、すべてこの形を使う。

import type { Feature, LeafFeature } from '../feature';
import { FEATURE_KIND } from '../feature';
import {
  alignMultiPolygon,
  commonLonFrame,
  placeInLonFrame,
  referenceLonForPair,
} from '../geo/index';
import { subdivideLongEdges } from '../geo/long-edge';
import { settledUnion, BOOLEAN_OP_STATUS, type BooleanOpResult } from '../geometry/boolean-ops';
import { EMPTY_MULTI_POLYGON, type GeoMultiPolygon, type GeoRing } from '../geometry/types';
import type { FeatureId } from '../ids';
import { RING_KIND, shapeCirclesWorld, type Ring, type Shape } from '../ring';
import { getVertex, type VertexStore } from '../vertex';
import { directChildIds, type Forest } from './forest';

/** 形を求めた結果。求められなければ理由を返す。 */
export type ShapeResolution =
  | { readonly status: 'ok'; readonly area: GeoMultiPolygon }
  | { readonly status: 'failed'; readonly reason: ShapeResolutionFailure };

export const SHAPE_RESOLUTION_FAILURE = {
  /** 輪の頂点が見つからない。 */
  MissingVertex: 'missing-vertex',
  /** 下位領域が見つからない。 */
  MissingChild: 'missing-child',
  /** 合わせる計算ができなかった。 */
  UnionRejected: 'union-rejected',
  /** 世界を一周する輪を持つ。平らな多角形では書けない（技術方針 §6.27）。 */
  WorldCircling: 'world-circling',
} as const;

export type ShapeResolutionFailureKind =
  (typeof SHAPE_RESOLUTION_FAILURE)[keyof typeof SHAPE_RESOLUTION_FAILURE];

export interface ShapeResolutionFailure {
  readonly kind: ShapeResolutionFailureKind;
  readonly featureId: FeatureId;
}

function ok(area: GeoMultiPolygon): ShapeResolution {
  return { status: 'ok', area };
}

function failed(reason: ShapeResolutionFailure): ShapeResolution {
  return { status: 'failed', reason };
}

/**
 * 輪の頂点を座標に直す。頂点が 1 つでも見つからないか、世界を一周する輪なら undefined。一周する輪は
 * `world-ring/recorded-shape.ts` の `resolveWorldArea` が処理する。
 */
function resolveRingCoords(ring: Ring, store: VertexStore): GeoRing | undefined {
  if (ring.circlingSide !== undefined) return undefined;
  const coords: GeoRing[number][] = [];
  for (const vid of ring.vertexIds) {
    const vertex = getVertex(store, vid);
    if (vertex === undefined) return undefined;
    coords.push(vertex.coordinate);
  }
  return coords;
}

/**
 * 末端地物の輪を、多角形に直す。領土の輪ごとに 1 つの断片にし、直下の穴を付ける。
 * 穴の中の飛び地は、別の断片になる。頂点が見つからないか、世界を一周する輪があれば undefined。
 */
export function resolveLeafShape(shape: Shape, store: VertexStore): GeoMultiPolygon | undefined {
  const pieces = leafShapePieces(shape);
  if (pieces === undefined) return undefined;
  return resolveShapePieces(pieces, store);
}

/**
 * {@link leafShapePieces} の結果を座標に直す。輪の組み分けと座標の両方が要るとき、組み分けを
 * 2 回せずに済む。
 */
export function resolveShapePieces(
  pieces: readonly (readonly Ring[])[],
  store: VertexStore,
): GeoMultiPolygon | undefined {
  const out: GeoRing[][] = [];
  for (const piece of pieces) {
    const rings: GeoRing[] = [];
    for (const ring of piece) {
      const coords = resolveRingCoords(ring, store);
      if (coords === undefined) return undefined;
      rings.push(coords);
    }
    out.push(rings);
  }
  return out;
}

/**
 * 輪を、領土の輪と直下の穴の組に分ける。並びは {@link resolveLeafShape} の断片と同じである。
 * どの辺がどの頂点のものかを知るのに使う（座標だけでは、同じ位置の別の頂点と区別できない）。
 *
 * 親の領土が無い穴があれば undefined を返す。その穴を落とすと、中まで塗られた形になる。
 */
export function leafShapePieces(shape: Shape): readonly (readonly Ring[])[] | undefined {
  const holesByParent = new Map<string, Ring[]>();
  const territories: Ring[] = [];
  const territoryIds = new Set<string>();
  for (const ring of shape.rings) {
    if (ring.kind === RING_KIND.Territory) territoryIds.add(ring.id);
  }
  for (const ring of shape.rings) {
    if (ring.kind === RING_KIND.Territory) {
      territories.push(ring);
    } else {
      const key = ring.parentRingId;
      if (!territoryIds.has(key)) return undefined;
      const bucket = holesByParent.get(key);
      if (bucket === undefined) holesByParent.set(key, [ring]);
      else bucket.push(ring);
    }
  }

  const pieces: Ring[][] = [];
  for (const territory of territories) {
    const piece: Ring[] = [territory];
    const holes = holesByParent.get(territory.id) ?? [];
    for (const hole of holes) piece.push(hole);
    pieces.push(piece);
  }
  return pieces;
}

/** 2 つの面を足した 1 回分の、入力と結果。 */
interface UnionStep {
  readonly a: GeoMultiPolygon;
  readonly b: GeoMultiPolygon;
  readonly result: GeoMultiPolygon;
}

/** 1 つの地物の形を作ったときの和の全部。`steps[段][その段の何組目か]`。 */
interface UnionTree {
  /** 経度を一周する集まりだったか。真偽で足し方が違うので、違えば使い回さない。 */
  readonly wraps: boolean;
  readonly steps: UnionStep[][];
}

/**
 * 下位領域を合わせる途中の結果を覚えておくもの。{@link resolveFeatureArea} に渡すと、
 * 変わった下位領域を含む組だけを足し直す。
 *
 * 同じ段の同じ組の入力が、点の順序まで同じときだけ使い回す。求められなかった結果は覚えない。
 * 地物ごとに直近の 1 回分だけを持ち、居なくなった地物の分は、持ち主が消す。履歴に持たせると、
 * 古い途中結果が履歴の数だけ残る。
 */
export type AreaUnionMemo = Map<FeatureId, UnionTree>;

/** 片・輪・点の順序まで含めて、2 つの面の座標がすべて同じか。 */
export function sameArea(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((piece, i) => {
      const otherPiece = b[i]!;
      return (
        piece.length === otherPiece.length &&
        piece.every((ring, r) => sameRing(ring, otherPiece[r]!))
      );
    })
  );
}

function sameRing(a: GeoRing, b: GeoRing): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const p = a[i]!;
    const q = b[i]!;
    if (p !== q && !(Object.is(p.lon, q.lon) && Object.is(p.lat, q.lat))) return false;
  }
  return true;
}

/**
 * 面をすべて合わせる。2 つずつ組にする。1 つずつ足すと、足すたびに大きくなった形の全体を
 * 計算するので、下位領域の多い国で重い（63 州で 2.3 秒かかった）。
 *
 * 先に、全部を同じ経度の範囲にそろえる。組ごとにそろえると、日付変更線をまたぐ広い国で、
 * つながった土地が 1 周ずれて分かれることがある。世界を一周する集まりだけは 1 つの範囲に
 * 収まらないので、組ごとにそろえる。
 *
 * `memo` を渡すと、前と入力が同じ組は足し直さない（{@link AreaUnionMemo}）。
 */
export function unionAreasPairwise(
  areas: readonly GeoMultiPolygon[],
  featureId: FeatureId,
  memo: AreaUnionMemo | undefined,
): ShapeResolution {
  const previous = memo?.get(featureId);
  memo?.delete(featureId);
  const operands: GeoMultiPolygon[] = areas.filter((a) => a.length > 0);
  if (operands.length === 0) return ok(EMPTY_MULTI_POLYGON);
  if (operands.length === 1) return ok(operands[0]!);
  const frame = commonLonFrame(operands);
  const placed = frame.wraps ? operands : placeInLonFrame(operands, frame);
  const reusable = previous?.wraps === frame.wraps ? previous.steps : undefined;
  const steps: UnionStep[][] = [];
  memo?.set(featureId, { wraps: frame.wraps, steps });
  let rejected: ShapeResolutionFailure | undefined;
  const merged = mergePairwise(placed, (a, b, level, pair) => {
    const prior = reusable?.[level]?.[pair];
    if (prior !== undefined && sameArea(prior.a, a) && sameArea(prior.b, b)) {
      (steps[level] ??= []).push(prior);
      return prior.result;
    }
    const result = frame.wraps ? unionPairAcrossSeam(a, b) : unionInFrame(a, b);
    if (result.status === BOOLEAN_OP_STATUS.Rejected) {
      rejected = {
        kind: SHAPE_RESOLUTION_FAILURE.UnionRejected,
        featureId,
      };
      return undefined;
    }
    if (memo !== undefined) (steps[level] ??= []).push({ a, b, result: result.result });
    return result.result;
  });
  if (rejected !== undefined) return failed(rejected);
  return ok(merged ?? EMPTY_MULTI_POLYGON);
}

/**
 * 同じ経度の範囲にそろえた 2 つの面を合わせる。長い辺を刻むのは {@link unionPairAcrossSeam} と
 * 同じ理由である。
 */
function unionInFrame(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const result = settledUnion(a, b);
  if (result.status === BOOLEAN_OP_STATUS.Rejected) return result;
  return { status: BOOLEAN_OP_STATUS.Ok, result: subdivideLongEdges(result.result) };
}

/**
 * 2 つの面を、同じ周へそろえてから合わせる（基準は `a`、`a` が空なら `b`）。日付変更線をまたいで
 * 隣り合う面は、そのままでは約 360 度離れている。
 *
 * 世界を一周する土地では、切り口の辺が結果の両端に残る。描くときは
 * `world-ring/feature-world-area.ts` の `resolveDrawnArea` が消す。
 */
export function unionPairAcrossSeam(a: GeoMultiPolygon, b: GeoMultiPolygon): BooleanOpResult {
  const ref = referenceLonForPair(a, b);
  const result = settledUnion(alignMultiPolygon(a, ref), alignMultiPolygon(b, ref));
  if (result.status === BOOLEAN_OP_STATUS.Rejected) return result;
  // 長い辺を細分する。集合演算は一直線上の点を消すので、広い面では経度 180 度以上の辺ができ、
  // 次にそろえるときや描くときに別の形になる。
  return { status: BOOLEAN_OP_STATUS.Ok, result: subdivideLongEdges(result.result) };
}

/**
 * 並びを 2 つずつ組にして、`merge` で 1 つにまとめる。余った 1 つは次の段へ送る。`merge` が
 * undefined を返したら止める。並びが空なら undefined、1 つならそのまま返す。`merge` には、
 * 何段目の何組目か（0 から）も渡す。
 */
export function mergePairwise<T>(
  items: readonly T[],
  merge: (a: T, b: T, depth: number, pair: number) => T | undefined,
): T | undefined {
  let level: readonly T[] = items;
  for (let depth = 0; level.length > 1; depth += 1) {
    const next: T[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const a = level[i]!;
      if (i + 1 >= level.length) {
        next.push(a);
        continue;
      }
      const merged = merge(a, level[i + 1]!, depth, i / 2);
      if (merged === undefined) return undefined;
      next.push(merged);
    }
    level = next;
  }
  return level[0];
}

/**
 * 地物の形を求める。末端地物は自分の輪、集約地物は直接の下位領域を合わせたもの。下位領域を持つ
 * 末端地物は、自分の輪と下位領域を合わせる。自分の輪を捨てると、下位領域を足したときに土地が
 * 消える。
 *
 * 所属が輪になっていても必ず終わる。`memo` を渡すと、前と同じ組を使い回す
 * （{@link AreaUnionMemo}）。
 */
export function resolveFeatureArea(
  forest: Forest,
  store: VertexStore,
  featureId: FeatureId,
  memo?: AreaUnionMemo,
): ShapeResolution {
  // 再帰にすると、階層が深いときにスタックがあふれる。
  const visited = new Set<FeatureId>();

  interface Frame {
    readonly featureId: FeatureId;
    readonly childIds: readonly FeatureId[];
    childIndex: number;
    /** この地物で合わせる面。自分の輪が先で、下位領域が続く。 */
    readonly parts: GeoMultiPolygon[];
  }

  const feature0 = forest.byId.get(featureId);
  if (feature0 === undefined) {
    return failed({ kind: SHAPE_RESOLUTION_FAILURE.MissingChild, featureId });
  }
  visited.add(featureId);
  const root0Children = directChildIds(forest, featureId);
  if (root0Children.length === 0) {
    return resolveOwnLeafArea(feature0, store);
  }

  const root0Own = resolveOwnLeafArea(feature0, store);
  if (root0Own.status === 'failed') return root0Own;

  const stack: Frame[] = [
    { featureId, childIds: root0Children, childIndex: 0, parts: [root0Own.area] },
  ];
  let completedArea: GeoMultiPolygon | undefined;

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;

    if (completedArea !== undefined) {
      frame.parts.push(completedArea);
      completedArea = undefined;
    }

    if (frame.childIndex >= frame.childIds.length) {
      stack.pop();
      const merged = unionAreasPairwise(frame.parts, frame.featureId, memo);
      if (merged.status === 'failed') return merged;
      completedArea = merged.area;
      continue;
    }

    const childId = frame.childIds[frame.childIndex]!;
    frame.childIndex += 1;

    if (visited.has(childId)) {
      completedArea = EMPTY_MULTI_POLYGON;
      continue;
    }
    const childFeature = forest.byId.get(childId);
    if (childFeature === undefined) {
      return failed({ kind: SHAPE_RESOLUTION_FAILURE.MissingChild, featureId: childId });
    }
    visited.add(childId);

    const grandChildren = directChildIds(forest, childId);
    if (grandChildren.length > 0) {
      const childOwn = resolveOwnLeafArea(childFeature, store);
      if (childOwn.status === 'failed') return childOwn;
      stack.push({
        featureId: childId,
        childIds: grandChildren,
        childIndex: 0,
        parts: [childOwn.area],
      });
      continue;
    }
    const leafRes = resolveOwnLeafArea(childFeature, store);
    if (leafRes.status === 'failed') return leafRes;
    completedArea = leafRes.area;
  }

  return ok(completedArea ?? EMPTY_MULTI_POLYGON);
}

/** 地物の自分の輪だけの形。下位領域は見ない。 */
export function resolveOwnLeafArea(feature: Feature, store: VertexStore): ShapeResolution {
  if (feature.kind === FEATURE_KIND.Leaf) {
    const area = resolveLeafShape((feature as LeafFeature).shape, store);
    if (area === undefined) {
      const kind = shapeCirclesWorld(feature.shape)
        ? SHAPE_RESOLUTION_FAILURE.WorldCircling
        : SHAPE_RESOLUTION_FAILURE.MissingVertex;
      return failed({ kind, featureId: feature.id });
    }
    return ok(area);
  }
  return ok(EMPTY_MULTI_POLYGON);
}
