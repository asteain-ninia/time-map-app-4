// 輪そのものの傷の判定。確定と読み込みで同じ座標・同じ述語を使う。
import type { WorldCoordinate } from '../coordinate';
import { LONGITUDE_PERIOD, unwrapRingClosed } from '../geo/seam';
import type { VertexId } from '../ids';
import { getVertex, type VertexStore } from '../vertex';
import { QUANTIZE_SCALE, quantizeRing } from './quantize';
import { ringHasNoArea, ringSelfCrossingCount, ringSelfIntersects, ringZeroLengthEdgeCount } from './predicates';
import { landsOverlap, shiftCellRing, toCellRing } from './ring-relation';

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

/** 輪の座標。引けない頂点があれば undefined。 */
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
 * 輪の傷を数える。保存した座標は経度が折り返しているので、連続した値に直してから数える。
 * 直さないと、日付変更線をまたぐ輪がもとから交わっていることになり、新しい交差に気付けない。長さ
 * 0 の辺は、丸めると消えるので先に数える。
 *
 * 一直線かは `ringHasNoArea` で調べる。幅が 360 度を超える輪は、1 周ずらした自分と重なるかも
 * 調べる（{@link ringOverlapsOwnWorldTurn}）。
 */
export function ringFlaws(coordinates: readonly WorldCoordinate[]): RingFlaws {
  return inspectRingFlaws(coordinates, false);
}

/** 読み込みでは最初の不具合の種類だけを返す。数百万の交差を全部数えなくてよい。 */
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
  // 確定では全部の数が要り、読み込みでは 1 つ見つかれば足りる。
  const crossings = stopAtFirst
    ? (ringSelfIntersects(measured, coordinates) ? 1 : 0)
    : ringSelfCrossingCount(measured, coordinates);
  if (zeroLength === 0 && collinear === 0 && crossings === 0 && ringOverlapsOwnWorldTurn(measured)) {
    return { zeroLength, collinear, crossings: 1 };
  }
  return { zeroLength, collinear, crossings };
}

/**
 * 輪が、世界を 1 周ずらした自分と重なるか。幅が 360 度を超えると、東の端が自分の西の端に
 * 入ることがある。平らな輪としては交わらないので、辺の交差では見つからない。接するだけなら
 * 重ならない。
 *
 * 自分と交わらず、面積のある輪を渡すこと。
 */
export function ringOverlapsOwnWorldTurn(continuous: readonly WorldCoordinate[]): boolean {
  if (continuous.length < 3) return false;
  const ring = toCellRing(continuous);
  if (ring.box === undefined) return false;
  const turn = LONGITUDE_PERIOD * QUANTIZE_SCALE;
  const width = ring.box.east - ring.box.west;
  for (let shift = turn; shift < width; shift += turn) {
    if (landsOverlap([ring], [shiftCellRing(ring, shift)])) return true;
  }
  return false;
}

/**
 * `prior` より増えた不具合の種類。長さ 0 の辺・一直線・自己交差の順に調べる。一直線の輪は
 * 自己交差にもなるので、先に調べる。
 */
export function grownFlaw(flaws: RingFlaws, prior: RingFlaws): RingFlawDetail | undefined {
  if (flaws.zeroLength > prior.zeroLength) return RING_FLAW_DETAIL.ZeroLengthEdge;
  if (flaws.collinear > prior.collinear) return RING_FLAW_DETAIL.NoArea;
  if (flaws.crossings > prior.crossings) return RING_FLAW_DETAIL.SelfCross;
  return undefined;
}
