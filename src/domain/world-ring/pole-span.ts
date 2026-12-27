// 北極と南極の両方に 1 度ずつ触れる輪郭（北極から南極まで届く線 2 本で囲む土地）の、土地の側（技術方針 §6.27）。
//
// 点の並びだけでは、2 本の線のどちらの間が土地かが決まらない。記録された輪は、極の線に並ぶ点の進む向きで側を表す
// （`pole-corner.ts`）。ここは、その向きを選んで極の点を書き直す。2 本の線の頂点は変えない。
//   - 作図では、地図の平面の上の面積が狭いほうを土地にする。利用者が選んだ側があれば、その側にする。
//   - 側は、線を引いた向きの左右で持つ。頂点を足しても、選んだ土地は反対側へ移らない。
//   - 2 つの側が同じ面積の形は、狭いほうが決まらない。
//
// 純粋（I/O・時計・乱数なし）。

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { foldedCoordinate, LONGITUDE_PERIOD } from '../geo/seam';
import { longEdgeSplitPoints, placedShortWay } from '../geo/long-edge';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { QUANTIZE_SCALE, quantizeScalar } from '../geometry/quantize';
import { advanceAlong, alignedCorners, isPole, POLE_LAT, poleChainsOf } from './pole-corner';

/** 並びの向きに進むとき、土地がどちらの手にあるか。 */
export const SPAN_SIDE = { Left: 'left', Right: 'right' } as const;
export type SpanSide = (typeof SPAN_SIDE)[keyof typeof SPAN_SIDE];
export const oppositeSpanSide = (side: SpanSide): SpanSide => (side === SPAN_SIDE.Left ? SPAN_SIDE.Right : SPAN_SIDE.Left);

/** 地図の全部の面積（度の 2 乗）。 */
const WORLD_DEG2 = LONGITUDE_PERIOD * 2 * POLE_LAT;
/** 面積が同じとみなす差（度の 2 乗）。目盛り 1 つの幅で極から極まで届く土地より狭い。 */
const SAME_DEG2 = 1e-6;

interface Placed {
  readonly coordinate: WorldCoordinate;
}

/** 極の線 2 つを進む経度（度。東が正）と、そのときの土地の面積（度の 2 乗。並びの向きの左が土地なら正）。 */
interface Sweeps {
  readonly runs: readonly (readonly number[])[];
  readonly first: number;
  readonly second: number;
  readonly deg2: number;
}

/** 両方の極に 1 度ずつ触れる輪の、極の線の進み方の 1 つ。`sweep` を渡せば、1 つ目の極の線をその経度だけ進む。 */
function sweepsOf(points: readonly WorldCoordinate[], sweep?: number): Sweeps | null {
  const lats = new Set(points.filter(isPole).map((p) => p.lat));
  if (lats.size !== 2) return null;
  const cut = poleChainsOf(points);
  if ('problem' in cut || cut.runs.length !== 2) return null;
  const [one, two] = cut.chains.map((chain) => chain.map((i) => points[i]!));
  const coast = (advanceAlong(one!) + advanceAlong(two!)) / QUANTIZE_SCALE;
  if (Number.isNaN(coast)) return null;
  const continuous = (chain: readonly WorldCoordinate[], from: number): WorldCoordinate[] => {
    const out = [createCoordinate(from, chain[0]!.lat)];
    for (const point of chain.slice(1)) out.push(placedShortWay(out.at(-1), point));
    return out;
  };
  const west = continuous(one!, one![0]!.lon);
  const from = west.at(-1)!.lon;
  const first = sweep ?? two![0]!.lon - from;
  const second = -(coast + first);
  const east = continuous(two!, from + first);
  const [poleOne, poleTwo] = cut.runs.map((run) => points[run[0]!]!.lat);
  const ring = [
    ...west, createCoordinate(from, poleOne!), createCoordinate(from + first, poleOne!),
    ...east, createCoordinate(east.at(-1)!.lon, poleTwo!), createCoordinate(west[0]!.lon, poleTwo!),
  ];
  return { runs: cut.runs, first, second, deg2: planarRingSignedAreaX2(ring) / 2 };
}

/** 土地を `side` の側に取る進み方。極の線をどちらの極でも 1 周ずつ逆へずらすと、土地の広さが地図 1 枚分変わる。 */
function turnedTo(points: readonly WorldCoordinate[], sweeps: Sweeps, side: SpanSide): Sweeps | null {
  const left = ((sweeps.deg2 % WORLD_DEG2) + WORLD_DEG2) % WORLD_DEG2;
  // どちらの側にも土地が無い（2 本の線が重なる）形は、側を選べない。
  if (left < SAME_DEG2 || WORLD_DEG2 - left < SAME_DEG2) return null;
  const turns = Math.round(((side === SPAN_SIDE.Left ? left : left - WORLD_DEG2) - sweeps.deg2) / WORLD_DEG2);
  if (turns === 0) return sweeps;
  // 南極の線を東へ、または北極の線を西へ 1 周進めると、左の土地が地図 1 枚分増える。
  const toEast = points[sweeps.runs[0]![0]!]!.lat < 0 ? 1 : -1;
  return {
    ...sweeps,
    first: sweeps.first + turns * toEast * LONGITUDE_PERIOD,
    second: sweeps.second - turns * toEast * LONGITUDE_PERIOD,
    deg2: sweeps.deg2 + turns * WORLD_DEG2,
  };
}

const sideOf = (deg2: number): SpanSide => (deg2 > 0 ? SPAN_SIDE.Left : SPAN_SIDE.Right);
const isNarrow = (deg2: number): boolean => Math.abs(deg2) < WORLD_DEG2 / 2;

/**
 * 極の点を、`sweeps` の向きを表す点へ置き替える。両隣の経線の上の極の点は、確定の手続き（`align-pole-corners.ts`）が、隣の
 * 面情報と共有する番号を選んで足すので、ここでは間の点だけを置く。
 */
function withSweeps<P extends Placed>(vertices: readonly P[], sweeps: Sweeps, added: (coordinate: WorldCoordinate) => P): P[] {
  const between = new Map<number, WorldCoordinate[]>();
  const inRun = new Set(sweeps.runs.flat());
  const n = vertices.length;
  sweeps.runs.forEach((run, j) => {
    const from = vertices[(run[0]! + n - 1) % n]!.coordinate.lon;
    const sweep = j === 0 ? sweeps.first : sweeps.second;
    const pole = vertices[run[0]!]!.coordinate.lat;
    // 1 周に 1 目盛り足りない線も、丸めた後に半周の辺が残らないように割る。
    // 短い線にも、極に触れたことを示す点を 1 つ置く。
    const split = longEdgeSplitPoints(createCoordinate(from, pole), createCoordinate(from + sweep, pole));
    between.set(run[0]!, split.length > 0 ? split : [createCoordinate(quantizeScalar(from + sweep / 2), pole)]);
  });
  let previous: WorldCoordinate | undefined;
  const placed = (point: WorldCoordinate): WorldCoordinate => (previous = placedShortWay(previous, point));
  return vertices.flatMap((vertex, i) =>
    inRun.has(i)
      ? (between.get(i) ?? []).map((point) => added(placed(point)))
      : [{ ...vertex, coordinate: placed(vertex.coordinate) }]);
}

/** 作図中の、両方の極に 1 度ずつ触れる面の読み方。 */
export interface PoleSpanDraft<P> {
  /** 記録する点。連続の経度で並べる。 */
  readonly vertices: readonly P[];
  readonly side: SpanSide;
  /** 土地が狭いほうか。 */
  readonly narrow: boolean;
}

/** 狭いほうが決まらない。 */
export const SAME_WIDTH = 'same-width';

/**
 * 作図中の点の並びが、両方の極に 1 度ずつ触れる面なら、土地の側を選んだ形。`side` が null なら狭いほうにする。両側の広さが
 * 同じなら {@link SAME_WIDTH}、当てはまらない並びなら null。
 */
export function readPoleSpanDraft<P extends Placed>(
  vertices: readonly P[],
  side: SpanSide | null,
  added: (coordinate: WorldCoordinate) => P,
): PoleSpanDraft<P> | typeof SAME_WIDTH | null {
  const points = vertices.map((v) => v.coordinate);
  const drawn = sweepsOf(points);
  const left = drawn && turnedTo(points, drawn, SPAN_SIDE.Left);
  const right = drawn && turnedTo(points, drawn, SPAN_SIDE.Right);
  if (!left || !right) return null;
  if (Math.abs(left.deg2 + right.deg2) < SAME_DEG2) return SAME_WIDTH;
  const chosen = side === null ? (isNarrow(left.deg2) ? left : right) : side === SPAN_SIDE.Left ? left : right;
  return { vertices: withSweeps(vertices, chosen, added), side: sideOf(chosen.deg2), narrow: isNarrow(chosen.deg2) };
}

/** 記録された輪の、両方の極に 1 度ずつ触れる土地の側。`narrow` は、狭いほうが土地か（両側が同じ広さなら null）。 */
export interface RecordedPoleSpan {
  readonly narrow: boolean | null;
  /** 土地を反対側にした輪の点。数は元の並びの番号、座標は新しく置く極の点。 */
  readonly flipped: readonly (number | WorldCoordinate)[];
}

/** 記録された輪が、両方の極に 1 度ずつ触れるなら、その土地の側と、反対側にした輪。当てはまらなければ null。 */
export function recordedPoleSpan(stored: readonly WorldCoordinate[]): RecordedPoleSpan | null {
  if (new Set(stored.filter(isPole).map((p) => p.lat)).size !== 2) return null;
  const aligned = alignedCorners(stored);
  const cut = aligned && poleChainsOf(aligned);
  if (!aligned || !cut || 'problem' in cut || cut.runs.length !== 2) return null;
  const n = aligned.length;
  const run = cut.runs[0]!;
  const before = aligned[(run[0]! + n - 1) % n]!;
  const after = aligned[(run.at(-1)! + 1) % n]!;
  const recorded = sweepsOf(aligned, advanceAlong([before, ...run.map((i) => aligned[i]!), after]) / QUANTIZE_SCALE);
  if (recorded === null) return null;
  const opposite = turnedTo(aligned, recorded, oppositeSpanSide(sideOf(recorded.deg2)));
  if (opposite === null || Math.abs(recorded.deg2) >= WORLD_DEG2) return null;
  const indexed = aligned.map((coordinate) => ({ coordinate, index: stored.indexOf(coordinate) }));
  return {
    narrow: Math.abs(recorded.deg2 + opposite.deg2) < SAME_DEG2 ? null : isNarrow(recorded.deg2),
    flipped: withSweeps<{ readonly coordinate: WorldCoordinate; readonly index: number }>(
      indexed, opposite, (coordinate) => ({ coordinate, index: -1 }),
    ).map(({ coordinate, index }) => (index < 0 ? foldedCoordinate(coordinate) : index)),
  };
}
