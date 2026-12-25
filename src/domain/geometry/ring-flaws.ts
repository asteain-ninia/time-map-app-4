// 輪そのものの傷の判定。確定と読み込みで同じ座標・同じ述語を使う。
import type { WorldCoordinate } from '../coordinate';
import { unwrapRingClosed } from '../geo/seam';
import type { VertexId } from '../ids';
import { getVertex, type VertexStore } from '../vertex';
import { quantizeRing } from './quantize';
import { ringHasNoArea, ringSelfCrossingCount, ringSelfIntersects, ringZeroLengthEdgeCount } from './predicates';

export const RING_FLAW_DETAIL = {
  ZeroLengthEdge: 'zero-length-edge',
  NoArea: 'no-area',
  SelfCross: 'self-cross',
} as const;
export type RingFlawDetail = (typeof RING_FLAW_DETAIL)[keyof typeof RING_FLAW_DETAIL];

/** 輪 1 本の形の傷の数。 */
export interface RingFlaws {
  readonly zeroLength: number;
  /** 頂点が全部一直線に並んでいるか（0 か 1。面積が無い輪）。 */
  readonly collinear: number;
  readonly crossings: number;
}

export const NO_FLAWS: RingFlaws = { zeroLength: 0, collinear: 0, crossings: 0 };

/**
 * 輪の座標（`store` から引く）。引けない頂点があれば undefined（壊れた参照は読み込みの検査の仕事）。
 */
export function ringCoordinates(
  vertexIds: readonly VertexId[],
  store: VertexStore,
): WorldCoordinate[] | undefined {
  const out: WorldCoordinate[] = [];
  for (const id of vertexIds) {
    const vertex = getVertex(store, id);
    if (vertex === undefined) return undefined;
    out.push(vertex.coordinate);
  }
  return out;
}

/**
 * 輪の傷を数える。保存の座標は経度 180 度で畳まれているので、**連続の座標へ戻してから** 測る（§5.107。
 * 畳んだまま測ると、継ぎ目にかかる輪は元から交差していることになり、新しい交差が隠れる）。長さ 0 の辺は
 * 量子化で消えるので先に数える。
 *
 * 一直線かどうか（B409）は、目盛りの上で一直線の点が倍精度の値ではわずかに外れるため、自己交差の
 * 数え方では拾えない。座標の整え方と判定は `ringHasNoArea` の 1 本に任せる（面の追加と同じ決まり）。
 */
export function ringFlaws(coordinates: readonly WorldCoordinate[]): RingFlaws {
  return inspectRingFlaws(coordinates, false);
}

/** 読み込みでは最初の傷の種類だけを言う。数百万の交差を全部数えなくてよい。 */
export function firstRingFlaw(coordinates: readonly WorldCoordinate[]): RingFlawDetail | undefined {
  return grownFlaw(inspectRingFlaws(coordinates, true), NO_FLAWS);
}

function inspectRingFlaws(coordinates: readonly WorldCoordinate[], stopAtFirst: boolean): RingFlaws {
  const continuous = unwrapRingClosed(coordinates);
  const zeroLength = ringZeroLengthEdgeCount(continuous);
  if (stopAtFirst && zeroLength > 0) return { zeroLength, collinear: 0, crossings: 0 };
  const collinear = ringHasNoArea(coordinates, continuous) ? 1 : 0;
  if (stopAtFirst && collinear > 0) return { zeroLength, collinear, crossings: 0 };
  const measured = quantizeRing(continuous);
  // どちらも predicates.ts の scanSelfCrossings を通る。確定では全組の数が要るが、
  // 読み込みの知らせでは実在する最初の組を見つければ答えは決まる。
  const crossings = stopAtFirst
    ? (ringSelfIntersects(measured) ? 1 : 0)
    : ringSelfCrossingCount(measured);
  return { zeroLength, collinear, crossings };
}

/**
 * `flaws` に、`prior` より増えた傷があるか。増えた傷の種類を返す。言う順番は長さ 0 の辺、
 * 一直線（面積が無い）、自己交差である。全部同じ点の輪は一直線でもあるが長さ 0 の辺を先に言い、
 * 倍精度でもちょうど一直線の輪は自己交差ではなく面積が無いと言う（何を直せばよいか分かる案内にする）。
 */
export function grownFlaw(flaws: RingFlaws, prior: RingFlaws): RingFlawDetail | undefined {
  if (flaws.zeroLength > prior.zeroLength) return RING_FLAW_DETAIL.ZeroLengthEdge;
  if (flaws.collinear > prior.collinear) return RING_FLAW_DETAIL.NoArea;
  if (flaws.crossings > prior.crossings) return RING_FLAW_DETAIL.SelfCross;
  return undefined;
}
