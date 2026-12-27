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
 *
 * 幅が 360 度を超える輪は、世界を 1 周ずらした自分の写しとも比べ、土地が重なれば自己交差に 1 つ数える
 * （{@link ringOverlapsOwnWorldTurn}。B664）。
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
  // B643: 格子外の保存座標では、丸めた輪を従来どおり度で比べる（B409）。
  const crossings = stopAtFirst
    ? (ringSelfIntersects(measured, coordinates) ? 1 : 0)
    : ringSelfCrossingCount(measured, coordinates);
  if (zeroLength === 0 && collinear === 0 && crossings === 0 && ringOverlapsOwnWorldTurn(measured)) {
    return { zeroLength, collinear, crossings: 1 };
  }
  return { zeroLength, collinear, crossings };
}

/**
 * 連続の経度に直した輪が、世界を 1 周以上ずらした自分の写しと土地を重ねるか（B664）。
 *
 * 経度は 360 度で元へ戻るので、幅が 360 度を超える輪は、東の端が自分の西の端の土地へ入ることがある。平らな輪としては
 * どの辺も交わらないので、辺どうしの交差の数え方では拾えない。幅が 360 度以下の輪は写しに届かないので、比べない。
 * 写しと辺や角で接するだけの形（両端が経度 -180 と +180 ちょうどの面）と、緯度をずらして 1 周以上する形は重ならない。
 *
 * 土地の重なりの決まりは `ring-relation.ts` の 1 本に任せる。その前提どおり、辺が交わらず面積のある輪を渡すこと
 * （確定の関門と読み込みの知らせは {@link ringFlaws} が、面の追加は一直線と自己交差の判定の後で呼ぶ）。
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
 * `flaws` に `prior` より増えた不備があるか判定し、増えた不備の種類を返す。判定する順番は、長さ 0 の
 * 辺、一直線（面積が無い）、自己交差である。すべての点が同じ位置にある輪は一直線でもあるが、長さ 0 の
 * 辺を先に返す。倍精度浮動小数点でもちょうど一直線になる輪は、自己交差ではなく面積が無いと返す（何を
 * 直せばよいか分かる案内にするため）。
 */
export function grownFlaw(flaws: RingFlaws, prior: RingFlaws): RingFlawDetail | undefined {
  if (flaws.zeroLength > prior.zeroLength) return RING_FLAW_DETAIL.ZeroLengthEdge;
  if (flaws.collinear > prior.collinear) return RING_FLAW_DETAIL.NoArea;
  if (flaws.crossings > prior.crossings) return RING_FLAW_DETAIL.SelfCross;
  return undefined;
}
