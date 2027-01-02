// ふつうの輪が極に触れる所の、読み方と書き方（技術方針 §6.27）。
//
// 極まで届く国境は、最後の点の経線に沿ってまっすぐ極へ向かう。極は 1 つの点なので、緯度がちょうど
// ±90 度の頂点の経度は、国境の場所として読まない。
//   - 記録では、両隣の頂点の経線の上に極の点を置き、その間を 180 度未満の間隔の極の点でつなぐ
//     （「そろった並び」）。平らな多角形としてそのまま読める。
//   - 片方の極に 1 度だけ触れる輪は、極の点の経度によらず土地が決まる。
//   - 両方の極に触れる輪と、同じ極に 2 度以上触れる輪は、極の線をどちらへ進むかで土地が違う。
//     記録した極の点を、順に短いほうでつないだ向きに進む。それで閉じなければ、
//     両隣を短いほうでつなぐ。どちらでも閉じなければ読めない。
//   - 北極の点と南極の点が隣り合う辺は、どの経線に沿うか決まらないので読めない。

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

/** 極の線の途中の点か。両隣も同じ極の点なら真。国境の端の極の点は、片方の隣が極でないので偽。 */
export const isPoleLineFill = (before: WorldCoordinate, at: WorldCoordinate, after: WorldCoordinate): boolean =>
  isPoleLineEdge(before, at) && isPoleLineEdge(at, after);

/** 経度を `turns` 周ずらす。目盛りの上の値は、ずらしても目盛りの上に残す。 */
export function shiftTurns(points: readonly WorldCoordinate[], turns: number): WorldCoordinate[] {
  return points.map((p) => createCoordinate(quantizeScalar(p.lon + turns * LONGITUDE_PERIOD), p.lat));
}

/** 辺 `a`→`b` の両端。片方が極なら、もう片方の経線に合わせる。両方が極なら undefined。 */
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

/** 短いほうで進む経度（目盛り。東が正）。ちょうど半周なら、どちら回りか決まらないので NaN。 */
function shortWay(from: WorldCoordinate, to: WorldCoordinate): number {
  const step = (toCell(to.lon) - toCell(from.lon)) % TURN_CELLS;
  if (Math.abs(step) === HALF_TURN_CELLS) return NaN;
  return step - TURN_CELLS * Math.round(step / TURN_CELLS);
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** 並びを短いほうで順に進んだ合計（目盛り。東が正）。ちょうど半周の辺があれば NaN。 */
export const advanceAlong = (path: readonly WorldCoordinate[]): number =>
  sum(path.slice(1).map((to, i) => shortWay(path[i]!, to)));

/** 極の点の並びが、`sweep` の向きにだけ進むか。行き過ぎて戻る並びは、合計だけでは分からない。 */
const goesOneWay = (path: readonly WorldCoordinate[], sweep: number): boolean =>
  path.slice(1).every((to, i) => {
    const step = shortWay(path[i]!, to);
    return step === 0 || Math.sign(step) === Math.sign(sweep);
  });

const sameMeridian = (a: WorldCoordinate, b: WorldCoordinate): boolean =>
  (toCell(a.lon) - toCell(b.lon)) % TURN_CELLS === 0;

/** そろった並びの 1 点。数値なら元の並びの番号、座標なら新しく置く極の点。 */
export type AlignedPoint = number | WorldCoordinate;

/** 極に触れる所 1 つ。`run` は極の点の番号、`before` と `after` は両隣の頂点の番号。 */
interface Corner {
  readonly run: readonly number[];
  readonly before: number;
  readonly after: number;
}

/** 極に触れる所を、両隣の経線の上の極の点に開く。`sweep` は、極の線を進む経度（目盛り）。 */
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
 * 輪を、そろった並びにする。返す並びは、極の点の次の頂点から始まる。すでにそろっているか、極に
 * 触れていなければ `'aligned'` を返す。読み取れなければ undefined。
 */
export function alignedOrder(points: readonly WorldCoordinate[]): readonly AlignedPoint[] | 'aligned' | undefined {
  const reading = readCorners(points);
  return 'order' in reading ? reading.order : undefined;
}

/** {@link alignedOrder} が読めない理由。読めるなら null。 */
export function poleCornerProblem(points: readonly WorldCoordinate[]): PoleCornerProblem | null {
  const reading = readCorners(points);
  return 'problem' in reading ? reading.problem : null;
}

/** 輪を極の点で切った列。`chains[j]` の次に `runs[j]` の極の点が来る。値は元の並びの番号。 */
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

/** 輪の点を、そろった並びにする。もうそろっていれば同じものを返す。読めなければ undefined。 */
export function alignedCorners(points: readonly WorldCoordinate[]): readonly WorldCoordinate[] | undefined {
  const order = alignedOrder(points);
  if (order === 'aligned') return points;
  return order?.map((point) => (typeof point === 'number' ? points[point]! : point));
}

/**
 * 連続した経度の輪（描いている間や動かしている間の形）を、そろった並びにする。
 * 極に触れない・もうそろっている・読めない輪は、同じものを返す。
 */
export function continuousCorners<P extends readonly WorldCoordinate[]>(points: P): P | WorldCoordinate[] {
  const order = alignedOrder(points);
  if (order === undefined || order === 'aligned') return points;
  let previous: WorldCoordinate | undefined;
  return order.map((point) => (previous = placedShortWay(previous, typeof point === 'number' ? points[point]! : point)));
}

/**
 * ふつうの輪を連続した経度に直す。極に触れる所は {@link alignedCorners} で読む。
 * 読めない輪・3 点未満の輪・ちょうど半周の辺がある輪・世界を一周する輪は undefined。
 */
export function developedCorners(stored: readonly WorldCoordinate[]): GeoRing | undefined {
  const points = alignedCorners(stored.map(quantizeCoordinate));
  if (points === undefined || points.length < 3) return undefined;
  const ring = unwrapRingClosed(points).map(quantizeCoordinate);
  return hasLongEdge(ring, true) ? undefined : ring;
}
