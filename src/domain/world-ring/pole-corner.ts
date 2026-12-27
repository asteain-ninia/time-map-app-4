// 普通の輪郭が極に触れる角の、読み方と書き方。決まりはこのモジュールの中だけにある（技術方針 §6.27）。
//
// 極まで届く国境線は、最後の点の経線に沿ってまっすぐ極へ向かう。極は 1 つの点で、経度を持たない。緯度がちょうど ±90 度の
// 頂点は、国境の場所としては読まない。
//   - 記録では、極に触れる角を、両隣の頂点の経線の上の極の点に開く。間は経度 180 度未満の間隔の極の点でつなぐ。
//     この並び（「そろった並び」）は、平らな地図の多角形としてそのまま読める。
//   - 片方の極に 1 度だけ触れる輪は、触れない極が外側にあるので、極の点の経度によらず土地が決まる。
//   - 両方の極に触れる輪と、同じ極に 2 度以上触れる輪は、極の線を東西どちらへ進むかで土地が違う。記録された極の点を順に
//     短いほうでつないだ向きに進む。それで輪が閉じなければ、両隣を短いほうでつなぐ。どちらでも閉じない輪は読めない。
//   - 北極の点と南極の点が隣り合う辺は、どの経線に沿うかが決まらないので読めない。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { foldedCoordinate, LONGITUDE_PERIOD, unwrapRingClosed } from '../geo/seam';
import { hasLongEdge, longEdgeSplitPoints, placedShortWay } from '../geo/long-edge';
import { quantizeCoordinate, QUANTIZE_SCALE, quantizeScalar, toCell } from '../geometry/quantize';
import type { GeoRing } from '../geometry/types';

export const POLE_LAT = 90;
const TURN_CELLS = LONGITUDE_PERIOD * QUANTIZE_SCALE;
const HALF_TURN_CELLS = TURN_CELLS / 2;

export const isPole = (point: WorldCoordinate): boolean => Math.abs(point.lat) === POLE_LAT;

/** 辺 `a`→`b` が極の線に沿うか。極は 1 つの点なので、極の線は国境ではない。 */
export const isPoleLineEdge = (a: WorldCoordinate, b: WorldCoordinate): boolean => isPole(a) && a.lat === b.lat;

/**
 * 極の線の途中の点かどうかを返す（輪の両隣 `before`・`after` も同じ極の点）。180 度未満の間隔でつなぐ点は、極の線が
 * 長いほうの形にだけできる。国境の端の極の点は、片方の隣が極でないため含まれない。
 */
export const isPoleLineFill = (before: WorldCoordinate, at: WorldCoordinate, after: WorldCoordinate): boolean =>
  isPoleLineEdge(before, at) && isPoleLineEdge(at, after);

/** 経度を `turns` 周ずらす。目盛りの上の値は、ずらしても目盛りの上に残す。 */
export function shiftTurns(points: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  return points.map((p) => createCoordinate(quantizeScalar(p.lon + turns * LONGITUDE_PERIOD), p.lat));
}

/** 辺 `a`→`b` の両端。片方が極なら、もう片方の経線に沿わせる。両方が極の辺は経度が決まらないので undefined。 */
export function alongMeridian(
  a: WorldCoordinate,
  b: WorldCoordinate,
): readonly [WorldCoordinate, WorldCoordinate] | undefined {
  if (isPole(a) && isPole(b)) return undefined;
  return [
    isPole(a) ? createCoordinate(b.lon, a.lat) : a,
    isPole(b) ? createCoordinate(a.lon, b.lat) : b,
  ];
}

/** 経度を短いほうで進む量（目盛りの整数。東が正）。ちょうど半周はどちら回りか決まらないので NaN。 */
function shortWay(from: WorldCoordinate, to: WorldCoordinate): number {
  const step = (toCell(to.lon) - toCell(from.lon)) % TURN_CELLS;
  if (Math.abs(step) === HALF_TURN_CELLS) return NaN;
  return step - TURN_CELLS * Math.round(step / TURN_CELLS);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** 並びの上を順に短いほうで進んだ合計（目盛りの整数。東が正）。ちょうど半周の辺があれば NaN。 */
export const advanceAlong = (path: readonly WorldCoordinate[]): number =>
  sum(path.slice(1).map((to, i) => shortWay(path[i]!, to)));

/** 極の点の並びが、`sweep` の向きにだけ進むかどうか。行き先を越えて戻る並びは、進んだ合計だけでは見分けられない。 */
const goesOneWay = (path: readonly WorldCoordinate[], sweep: number): boolean =>
  path.slice(1).every((to, i) => {
    const step = shortWay(path[i]!, to);
    return step === 0 || Math.sign(step) === Math.sign(sweep);
  });

const sameMeridian = (a: WorldCoordinate, b: WorldCoordinate): boolean =>
  (toCell(a.lon) - toCell(b.lon)) % TURN_CELLS === 0;

/** そろった並びの 1 点。数は元の並びの番号（その頂点をそのまま使う）、座標は新しく置く極の点。 */
export type AlignedPoint = number | WorldCoordinate;

/** 極に触れる角 1 つ。`run` は元の並びの極の点の番号、`before` と `after` は両隣の頂点の番号。 */
interface Corner {
  readonly run: readonly number[];
  readonly before: number;
  readonly after: number;
}

/** 極に触れる角 1 つを、両隣の経線の上の極の点に開く。`sweep` は極の線を進む経度（目盛りの整数）。 */
function openedCorner(points: readonly WorldCoordinate[], { run, before, after }: Corner, sweep: number): AlignedPoint[] {
  const pole = points[run[0]!]!.lat;
  const [from, to] = [points[before]!, points[after]!];
  const unused = [...run];
  const pointOn = (neighbour: WorldCoordinate): AlignedPoint => {
    const at = unused.findIndex((i) => sameMeridian(points[i]!, neighbour));
    return at < 0 ? createCoordinate(quantizeScalar(neighbour.lon), pole) : unused.splice(at, 1)[0]!;
  };
  const first = pointOn(from);
  if (sweep === 0) return [first];
  const start = createCoordinate(quantizeScalar(from.lon), pole);
  const end = createCoordinate((toCell(from.lon) + sweep) / QUANTIZE_SCALE, pole);
  const between = Math.abs(sweep) < HALF_TURN_CELLS ? [] : longEdgeSplitPoints(start, end).map(foldedCoordinate);
  return [first, ...between, pointOn(to)];
}

/** 極に触れる輪を読めない理由。 */
export const POLE_CORNER_PROBLEM = {
  /** 北極の点と南極の点が隣り合い、どの経線に沿うかが決まらない。 */
  PolesAdjacent: 'poles-adjacent',
  /** 極を 1 つの点と数えると、点が 3 つに足りない。 */
  NoArea: 'no-area',
  /** 極でない点の間に、どちら回りか決まらないちょうど半周の辺がある。 */
  LongEdge: 'long-edge',
  /** 極の線をどうつないでも、輪が世界を一周して閉じない。 */
  Unclosed: 'poles-unclosed',
} as const;
export type PoleCornerProblem = (typeof POLE_CORNER_PROBLEM)[keyof typeof POLE_CORNER_PROBLEM];

type CornerReading =
  | { readonly order: readonly AlignedPoint[] | 'aligned' }
  | { readonly problem: PoleCornerProblem };
const unreadable = (problem: PoleCornerProblem): CornerReading => ({ problem });

/**
 * 輪を、極に触れる角がそろった並びにする。返す並びは、極の点の次の頂点から始まる。すでにそろっている角は、極の
 * 点をそのまま使う。全部の角がそろっていれば（極に触れない輪も）`'aligned'`、上の決まりで読めない輪は undefined。
 */
export function alignedOrder(points: readonly WorldCoordinate[]): readonly AlignedPoint[] | 'aligned' | undefined {
  const reading = readCorners(points);
  return 'order' in reading ? reading.order : undefined;
}

/** {@link alignedOrder} が輪を読めない理由。読めるなら null。 */
export function poleCornerProblem(points: readonly WorldCoordinate[]): PoleCornerProblem | null {
  const reading = readCorners(points);
  return 'problem' in reading ? reading.problem : null;
}

/** 輪を極の点で切った列。`chains[j]` の次に `runs[j]` の極の点が並ぶ。値は元の並びの番号。 */
export interface PoleChains {
  readonly chains: readonly (readonly number[])[];
  readonly runs: readonly (readonly number[])[];
}

/** 極の点を持つ輪を、極の点で切る。最初の列は、極の点の次の頂点から始まる。 */
export function poleChainsOf(points: readonly WorldCoordinate[]): PoleChains | { readonly problem: PoleCornerProblem } {
  const n = points.length;
  const start = points.findIndex((p, i) => !isPole(p) && isPole(points[(i + n - 1) % n]!));
  if (start < 0) {
    return { problem: new Set(points.map((p) => p.lat)).size > 1 ? POLE_CORNER_PROBLEM.PolesAdjacent : POLE_CORNER_PROBLEM.NoArea };
  }
  const chains: number[][] = [];
  const runs: number[][] = [];
  for (let k = 0; k < n; k += 1) {
    const i = (start + k) % n;
    const previous = points[(i + n - 1) % n]!;
    if (isPole(points[i]!)) {
      if (!isPole(previous)) runs.push([]);
      else if (previous.lat !== points[i]!.lat) return { problem: POLE_CORNER_PROBLEM.PolesAdjacent };
      runs[runs.length - 1]!.push(i);
    } else {
      if (isPole(previous)) chains.push([]);
      chains[chains.length - 1]!.push(i);
    }
  }
  return { chains, runs };
}

function readCorners(points: readonly WorldCoordinate[]): CornerReading {
  if (!points.some(isPole)) return { order: 'aligned' };
  const cut = poleChainsOf(points);
  if ('problem' in cut) return unreadable(cut.problem);
  const { chains, runs } = cut;
  if (sum(chains.map((chain) => chain.length)) + runs.length < 3) return unreadable(POLE_CORNER_PROBLEM.NoArea);
  const at = (indexes: readonly number[]): WorldCoordinate[] => indexes.map((i) => points[i]!);
  const coast = sum(chains.map((chain) => advanceAlong(at(chain))));
  if (Number.isNaN(coast)) return unreadable(POLE_CORNER_PROBLEM.LongEdge);
  const corners = runs.map((run, j): Corner => {
    const chain = chains[j]!;
    return { run, before: chain[chain.length - 1]!, after: chains[(j + 1) % chains.length]![0]! };
  });
  const recorded = corners.map(({ run, before, after }) => advanceAlong(at([before, ...run, after])));
  const direct = corners.map(({ before, after }) => shortWay(points[before]!, points[after]!));
  const sweeps = corners.length === 1 ? [-coast] : [recorded, direct].find((way) => coast + sum(way) === 0);
  if (sweeps === undefined) return unreadable(POLE_CORNER_PROBLEM.Unclosed);
  const opened = corners.map((corner, j) => {
    const { run, before, after } = corner;
    const upright =
      sameMeridian(points[before]!, points[run[0]!]!) && sameMeridian(points[run[run.length - 1]!]!, points[after]!);
    const straight = upright && recorded[j] === sweeps[j] && goesOneWay(at(run), sweeps[j]!);
    return straight ? run : openedCorner(points, corner, sweeps[j]!);
  });
  if (opened.every((run, j) => run === runs[j])) return { order: 'aligned' };
  return { order: chains.flatMap((chain, j) => [...chain, ...opened[j]!]) };
}

/** 輪の点を、極に触れる角がそろった並びにする。すでにそろっていれば同じ参照を返す。読めない輪は undefined。 */
export function alignedCorners(points: readonly WorldCoordinate[]): readonly WorldCoordinate[] | undefined {
  const order = alignedOrder(points);
  if (order === 'aligned') return points;
  return order?.map((point) => (typeof point === 'number' ? points[point]! : point));
}

/**
 * 連続した経度で書かれた輪（作図中・移動中の形）を、極に触れる角がそろった連続の輪にする。極に触れない輪、
 * すでにそろっている輪、読めない輪は、同じ参照を返す。
 */
export function continuousCorners<P extends readonly WorldCoordinate[]>(points: P): P | WorldCoordinate[] {
  const order = alignedOrder(points);
  if (order === undefined || order === 'aligned') return points;
  let previous: WorldCoordinate | undefined;
  return order.map((point) => (previous = placedShortWay(previous, typeof point === 'number' ? points[point]! : point)));
}

/**
 * 普通の輪郭を連続した経度に直す。極に触れる角は {@link alignedCorners} の並びで読む。読めない角を持つ輪、3 点未満の
 * 輪、ちょうど半周の辺を持つ輪、短いほうでつなぐと世界を一周する輪は undefined。
 */
export function developedCorners(stored: readonly WorldCoordinate[]): GeoRing | undefined {
  const points = alignedCorners(stored.map(quantizeCoordinate));
  if (points === undefined || points.length < 3) return undefined;
  const ring = unwrapRingClosed(points).map(quantizeCoordinate);
  return hasLongEdge(ring, true) ? undefined : ring;
}
