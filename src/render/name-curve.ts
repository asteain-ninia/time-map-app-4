// 土地の中心線に沿って、名前を 1 行で曲げて置く曲線を探す純粋な計算。

import type { PlanePoint } from './name-land-field';
import { distanceAt, isOnLand, trimEnds, type LandField } from './name-land-field';

/** 字の中心から土地の境まで、最低限あける距離（字の大きさに対する比）。 */
export const GLYPH_CLEARANCE = 0.6;

const DEGREE = Math.PI / 180;
/** 曲線を分ける数。 */
const SAMPLES = 72;
/** 中心線に当てはめる多項式の次数。大きいほど、よく曲がる。 */
const FIT_DEGREES = [1, 2, 3, 4, 5, 6];
/** 中心線を直線で近似してから、弦の長さのこの割合だけふくらませた弧も試す。 */
const ARC_BULGES = [-0.3, -0.2, -0.1, 0.1, 0.2, 0.3];
/** 曲線を横へずらす量（土地のいちばん太い所の半分に対する比）。 */
const SIDE_SHIFTS = [0, -0.25, 0.25];
/** 文字の間隔（文字サイズに対する比）。急なカーブでは、間隔が広いほど文字が重ならない。 */
const GLYPH_GAPS = [0, 0.13, 0.26, 0.39, 0.52, 0.65];
const MAX_GLYPH_GAP = 0.8;
/** 広げられる空きのうち、実際に使う割合。 */
const GAP_USE = 0.75;
/** 曲がりの半径の下限（字の大きさに対する比）。 */
const MIN_BEND_RADIUS = 1.7;
/** 隣り合う文字の枠が重ならないように見込む、文字の枠の幅（文字サイズに対する比）。 */
const GLYPH_BOX = 0.92;
/** 1 字ずつの傾きの上限。 */
const MAX_GLYPH_TILT = 95 * DEGREE;
/** 名前全体の傾きの平均の上限。 */
export const MAX_MEAN_TILT = 60 * DEGREE;
/** 1 か所だけ急に曲がるのを避けるため、隣の字との傾きの差が平均を超えてもよい上限（ラジアン）。 */
const MAX_KINK = 0.35;
/** これより向きの変化が小さい曲線は、曲げたとみなさない。 */
const MIN_BEND = 20 * DEGREE;

export interface CurvedLine {
  readonly font: number;
  readonly glyphs: readonly { readonly x: number; readonly y: number; readonly angle: number }[];
}

/** 曲線と、その上の各点までの長さ・向き・境までの距離・曲がり。 */
interface Track {
  readonly points: readonly PlanePoint[];
  readonly length: Float64Array;
  readonly heading: Float64Array;
  readonly clearance: Float64Array;
  readonly curvature: Float64Array;
  /** 境までの距離の、曲線の上での最大値。 */
  readonly widest: number;
}

/** 曲線の上に置いた名前。`middle` は名前のまん中の位置（曲線の長さ）。 */
interface Seat {
  readonly track: Track;
  middle: number;
  readonly font: number;
  gap: number;
}

/** 曲線の選び方。 */
export type CurveGoal =
  /** 字がいちばん大きくなる曲線。`above` より大きいものだけ。 */
  | { readonly kind: 'largest'; readonly above: number }
  /** 字の大きさが `atLeast` 以上の曲線の中で、中心線に最もよく沿うもの。 */
  | { readonly kind: 'alongCenter'; readonly atLeast: number }
  /** 島の並びに沿う曲線。字の過半が土地に掛かるものだけ。 */
  | { readonly kind: 'acrossIslands' };

/** 連立方程式を、軸を選びながら解く。 */
function solveLinear(matrix: readonly (readonly number[])[], right: readonly number[]): number[] {
  const rows = matrix.map((row, i) => [...row, right[i]!]);
  const n = rows.length;
  for (let i = 0; i < n; i += 1) {
    let pivot = i;
    for (let r = i + 1; r < n; r += 1) if (Math.abs(rows[r]![i]!) > Math.abs(rows[pivot]![i]!)) pivot = r;
    [rows[i], rows[pivot]] = [rows[pivot]!, rows[i]!];
    for (let r = i + 1; r < n; r += 1) {
      const factor = rows[r]![i]! / rows[i]![i]!;
      for (let c = i; c <= n; c += 1) rows[r]![c]! -= factor * rows[i]![c]!;
    }
  }
  const out = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    let value = rows[i]![n]!;
    for (let c = i + 1; c < n; c += 1) value -= rows[i]![c]! * out[c]!;
    out[i] = value / rows[i]![i]!;
  }
  return out;
}

/** チェビシェフ多項式の 0〜count-1 次の値。高い次数でも、当てはめの計算が不安定にならない。 */
function chebyshev(t: number, count: number): number[] {
  const out = [1, t];
  for (let i = 2; i < count; i += 1) out.push(2 * t * out[i - 1]! - out[i - 2]!);
  return out.slice(0, count);
}

/** 中心線を、`degree` 次の多項式で滑らかにした曲線。境界から遠い点ほど重みを大きくする。 */
function smoothPath(field: LandField, path: readonly PlanePoint[], degree: number): PlanePoint[] {
  const along = [0];
  for (let i = 1; i < path.length; i += 1) {
    along.push(along[i - 1]! + Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.y - path[i - 1]!.y));
  }
  const total = along.at(-1)!;
  const count = Math.min(degree + 1, path.length - 1);
  const matrix = Array.from({ length: count }, () => new Array<number>(count).fill(0));
  const rightX = new Array<number>(count).fill(0);
  const rightY = new Array<number>(count).fill(0);
  for (const [i, p] of path.entries()) {
    const basis = chebyshev((2 * along[i]!) / total - 1, count);
    const weight = 0.1 + distanceAt(field, p.x, p.y) / field.max;
    for (let r = 0; r < count; r += 1) {
      rightX[r]! += weight * basis[r]! * p.x;
      rightY[r]! += weight * basis[r]! * p.y;
      for (let c = 0; c < count; c += 1) matrix[r]![c]! += weight * basis[r]! * basis[c]!;
    }
  }
  const cx = solveLinear(matrix, rightX);
  const cy = solveLinear(matrix, rightY);
  return Array.from({ length: SAMPLES + 1 }, (_, i) => {
    let x = 0;
    let y = 0;
    for (const [k, b] of chebyshev((2 * i) / SAMPLES - 1, count).entries()) {
      x += b * cx[k]!;
      y += b * cy[k]!;
    }
    return { x, y };
  });
}

/** 左から右へ読む向きにそろえる。ほぼ縦の曲線は、上から下へ読む。 */
function readingOrder(points: readonly PlanePoint[]): readonly PlanePoint[] {
  const dx = points.at(-1)!.x - points[0]!.x;
  const dy = points.at(-1)!.y - points[0]!.y;
  const steep = Math.abs(dx) <= 0.12 * Math.abs(dy);
  return (steep ? dy < 0 : dx < 0) ? [...points].reverse() : points;
}

/** 1 本の中心線から作る、試す曲線の全部。 */
function* candidateLines(field: LandField, path: readonly PlanePoint[]): Generator<readonly PlanePoint[]> {
  const shapes: PlanePoint[][] = [];
  for (const degree of FIT_DEGREES) {
    const line = smoothPath(field, path, degree);
    shapes.push(line);
    if (degree !== 1) continue;
    const vx = line.at(-1)!.x - line[0]!.x;
    const vy = line.at(-1)!.y - line[0]!.y;
    for (const bulge of ARC_BULGES) {
      shapes.push(
        line.map((p, i) => {
          const u = (2 * i) / SAMPLES - 1;
          const lift = bulge * (0.5 - u * u);
          return { x: p.x - vy * lift, y: p.y + vx * lift };
        }),
      );
    }
  }
  for (const line of shapes) {
    const vx = line.at(-1)!.x - line[0]!.x;
    const vy = line.at(-1)!.y - line[0]!.y;
    const chord = Math.hypot(vx, vy) || 1;
    for (const shift of SIDE_SHIFTS) {
      const side = (shift * field.max) / chord;
      yield readingOrder(line.map((p) => ({ x: p.x - vy * side, y: p.y + vx * side })));
    }
  }
}

function measureTrack(field: LandField, points: readonly PlanePoint[]): Track {
  const length = new Float64Array(SAMPLES + 1);
  const heading = new Float64Array(SAMPLES + 1);
  const clearance = new Float64Array(SAMPLES + 1);
  const curvature = new Float64Array(SAMPLES + 1);
  let widest = 0;
  for (const [i, p] of points.entries()) {
    const before = points[Math.max(0, i - 1)]!;
    const after = points[Math.min(SAMPLES, i + 1)]!;
    let angle = Math.atan2(after.y - before.y, after.x - before.x);
    if (i > 0) {
      length[i] = length[i - 1]! + Math.hypot(p.x - before.x, p.y - before.y);
      angle -= Math.round((angle - heading[i - 1]!) / (2 * Math.PI)) * 2 * Math.PI;
    }
    heading[i] = angle;
    clearance[i] = distanceAt(field, p.x, p.y);
    widest = Math.max(widest, clearance[i]!);
  }
  for (let i = 1; i < SAMPLES; i += 1) {
    curvature[i] = Math.abs(heading[i + 1]! - heading[i - 1]!) / (length[i + 1]! - length[i - 1]! || 1);
  }
  curvature[0] = curvature[1]!;
  curvature[SAMPLES] = curvature[SAMPLES - 1]!;
  return { points, length, heading, clearance, curvature, widest };
}

/** 曲線の長さ `at` を含む区間の、始まりの番号。 */
function sampleAt(length: Float64Array, at: number): number {
  let low = 0;
  let high = SAMPLES;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (length[middle]! <= at) low = middle;
    else high = middle;
  }
  return low;
}

/** 字の幅の列を、曲線に並べる。 */
class CurveText {
  private readonly width: number;
  constructor(private readonly widths: readonly number[]) {
    this.width = widths.reduce((a, b) => a + b, 0);
  }

  /** 空きも含めた名前の長さ（字の大きさに対する比）。 */
  span(gap: number): number {
    return this.width + gap * (this.widths.length - 1);
  }

  /** 最初の字の中心から最後の字の中心までの、曲線の番号の範囲。曲線からはみ出すなら null。 */
  private range(track: Track, middle: number, font: number, gap: number): { from: number; to: number } | null {
    const half = (this.span(gap) * font) / 2;
    if (middle - half < 0 || middle + half > track.length[SAMPLES]!) return null;
    return {
      from: sampleAt(track.length, middle - half + font / 2),
      to: Math.min(SAMPLES, sampleAt(track.length, middle + half - font / 2) + 1),
    };
  }

  fits(track: Track, middle: number, font: number, gap: number): boolean {
    const range = this.range(track, middle, font, gap);
    if (range === null) return false;
    const bendLimit = Math.min(1 / MIN_BEND_RADIUS, 2 * (1 - GLYPH_BOX / (1 + gap)));
    let turn = 0;
    let sharpest = 0;
    for (let i = range.from; i <= range.to; i += 1) {
      if (track.clearance[i]! < GLYPH_CLEARANCE * font) return false;
      if (track.curvature[i]! * font > bendLimit || Math.abs(track.heading[i]!) > MAX_GLYPH_TILT) return false;
      sharpest = Math.max(sharpest, track.curvature[i]!);
      if (i > range.from) turn += Math.abs(track.heading[i]! - track.heading[i - 1]!);
    }
    return sharpest * font * (1 + gap) - turn / (this.widths.length - 1) < MAX_KINK;
  }

  /** この曲線で、`floor` より大きい字を置ける、いちばん大きい置き方。 */
  largest(track: Track, floor: number, accepts: (seat: Seat) => boolean): Seat | null {
    let best: Seat | null = null;
    let above = floor;
    const total = track.length[SAMPLES]!;
    for (const gap of GLYPH_GAPS) {
      for (let i = 6; i <= SAMPLES - 6; i += 2) {
        const middle = track.length[i]!;
        let high = Math.min(track.clearance[i]! / GLYPH_CLEARANCE, (2 * Math.min(middle, total - middle)) / this.span(gap));
        let low = above * 1.002;
        if (low === 0) low = high / 50;
        if (high <= low || !this.fits(track, middle, low, gap)) continue;
        if (this.fits(track, middle, high, gap)) low = high;
        else {
          for (let k = 0; k < 7; k += 1) {
            const font = (low + high) / 2;
            if (this.fits(track, middle, font, gap)) low = font;
            else high = font;
          }
        }
        const seat: Seat = { track, middle, font: low, gap };
        if (!accepts(seat)) continue;
        best = seat;
        above = low;
      }
    }
    return best;
  }

  /** 名前の向きの変化と平均の傾き（ラジアン）、曲線の番号の範囲。 */
  shape(seat: Seat): { turn: number; tilt: number; from: number; to: number } {
    const { from, to } = this.range(seat.track, seat.middle, seat.font, seat.gap) ?? { from: 0, to: SAMPLES };
    let low = Infinity;
    let high = -Infinity;
    let sum = 0;
    for (let i = from; i <= to; i += 1) {
      const angle = seat.track.heading[i]!;
      low = Math.min(low, angle);
      high = Math.max(high, angle);
      sum += angle;
    }
    return { turn: high - low, tilt: sum / (to - from + 1), from, to };
  }

  /** 字の大きさはそのままで、曲線の中央へ寄せてから、字の間隔を広げる。 */
  settle(seat: Seat): void {
    const center = seat.track.length[SAMPLES]! / 2;
    for (const at of seat.track.length) {
      if (Math.abs(at - center) < Math.abs(seat.middle - center) && this.fits(seat.track, at, seat.font, seat.gap)) {
        seat.middle = at;
      }
    }
    let widest = seat.gap;
    for (let gap = seat.gap + 0.05; gap <= MAX_GLYPH_GAP; gap += 0.05) {
      if (!this.fits(seat.track, seat.middle, seat.font, gap)) break;
      widest = gap;
    }
    const gap = seat.gap + GAP_USE * (widest - seat.gap);
    if (this.fits(seat.track, seat.middle, seat.font, gap)) seat.gap = gap;
  }

  glyphs(seat: Seat): CurvedLine['glyphs'] {
    const { track, middle, font, gap } = seat;
    let at = middle - (this.span(gap) * font) / 2;
    return this.widths.map((width) => {
      const center = at + (width * font) / 2;
      at += (width + gap) * font;
      const i = sampleAt(track.length, center);
      const p = track.points[i]!;
      const q = track.points[i + 1]!;
      const ratio = (center - track.length[i]!) / (track.length[i + 1]! - track.length[i]! || 1);
      return {
        x: p.x + ratio * (q.x - p.x),
        y: p.y + ratio * (q.y - p.y),
        angle: track.heading[i]! + ratio * (track.heading[i + 1]! - track.heading[i]!),
      };
    });
  }
}

/** 名前の範囲の曲線が、中心線からどれだけ離れているか（土地のいちばん太い所の半分に対する比）。 */
function driftFromCenter(field: LandField, track: Track, from: number, to: number, path: readonly PlanePoint[]): number {
  let sum = 0;
  for (let i = from; i <= to; i += 1) {
    const p = track.points[i]!;
    let nearest = Infinity;
    for (const q of path) nearest = Math.min(nearest, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
    sum += Math.sqrt(nearest);
  }
  return sum / ((to - from + 1) * field.max);
}

/** 字の中心か四隅の近くが土地に掛かる字が、過半を占めるか。 */
function mostlyOnLand(field: LandField, line: CurvedLine): boolean {
  const reach = 0.35 * line.font;
  const corners = [[0, 0], [-reach, -reach], [reach, -reach], [reach, reach], [-reach, reach]] as const;
  const touching = line.glyphs.filter((g) => corners.some(([dx, dy]) => isOnLand(field, g.x + dx, g.y + dy)));
  return touching.length > line.glyphs.length / 2;
}

/**
 * 中心線の近くの曲線を試し、`goal` に合う 1 本に名前を置く。曲線を 1 本試すごとに区切りを入れる。
 * 名前全体の傾きが急すぎる曲線は選ばない。2 字以下の名前は曲げない。
 */
export function* findCurvedLine(
  field: LandField,
  paths: readonly (readonly PlanePoint[])[],
  widths: readonly number[],
  goal: CurveGoal,
): Generator<void, CurvedLine | null> {
  if (widths.length <= 2) return null;
  const text = new CurveText(widths);
  let best: Seat | null = null;
  let bestScore = -Infinity;
  for (const whole of paths) {
    const path = trimEnds(field, whole);
    for (const points of candidateLines(field, path)) {
      const track = measureTrack(field, points);
      const floor = goal.kind === 'largest' ? Math.max(goal.above, best?.font ?? 0) : goal.kind === 'alongCenter' ? goal.atLeast : 0;
      if (track.widest / GLYPH_CLEARANCE <= floor) continue;
      const seat = text.largest(track, floor, (s) =>
        goal.kind !== 'acrossIslands' || mostlyOnLand(field, { font: s.font, glyphs: text.glyphs(s) }));
      yield;
      if (seat === null) continue;
      const { turn, tilt, from, to } = text.shape(seat);
      let score: number;
      if (goal.kind === 'acrossIslands') {
        // 島の並びは縦に長いことが多いので、傾きは制限しない。曲がった並びを少し優先する。
        score = seat.font * (1 + 0.35 * Math.min(1, turn / 1.4));
      } else if (Math.abs(tilt) > MAX_MEAN_TILT) {
        continue;
      } else if (goal.kind === 'largest') {
        score = seat.font;
      } else {
        if (turn < MIN_BEND) continue;
        score = 0.5 * (seat.font / goal.atLeast - 1) - driftFromCenter(field, track, from, to, path);
      }
      if (score <= bestScore) continue;
      best = seat;
      bestScore = score;
    }
  }
  if (best === null) return null;
  text.settle(best);
  return { font: best.font, glyphs: text.glyphs(best) };
}
