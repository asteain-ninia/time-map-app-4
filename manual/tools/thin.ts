// 見本の録画で手で打つ点の列を、Douglas-Peucker で間引く（見本 09 の分断線と穴あけ、見本 11 のバチカンの境）。
//
// 残す点は元の列の点だけ（境の上の点が境の上に残る）。距離は、列の緯度の平均で経度を縮めた平らな座標の
// メートルで測る（数十 km までの列なら、地球の上の距離との差は無視できる）。許す幅を 1 m から少しずつ広げ、
// 点の数が上限以下で、隣どうしの点の間が下限以上になった最初の幅で止める。

/** 経度・緯度（度）。 */
export type LonLat = readonly [number, number];

/** 地球の平均の半径（m）。 */
const EARTH_RADIUS_M = 6_371_008.8;

export interface ThinOptions {
  /** 残す点の数の上限（輪なら閉じる点を数えない）。 */
  readonly maxPoints: number;
  /** 隣どうしの点の間の下限（m）。画面で点が重ならないようにする。書かなければ 0。 */
  readonly minSpacingM?: number;
}

export interface Thinned {
  readonly points: LonLat[];
  /** 元の列での添え字（残した点がどれか）。 */
  readonly indices: number[];
  /** 止めた許す幅（m）。 */
  readonly toleranceM: number;
  /** 元の点から間引いた列までの距離の最大（m）。境のずれの最大。 */
  readonly maxDeviationM: number;
}

/** 平らな座標（m）へ写す関数。経度は `refLat` の緯度で縮める。 */
function projector(refLat: number): (p: LonLat) => [number, number] {
  const k = (Math.PI / 180) * EARTH_RADIUS_M;
  const c = Math.cos((refLat * Math.PI) / 180);
  return (p) => [p[0] * k * c, p[1] * k];
}

function meanLat(points: readonly LonLat[]): number {
  return points.reduce((s, p) => s + p[1], 0) / points.length;
}

function segmentDistance(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** 開いた列 `xy[from..to]` の Douglas-Peucker。残す添え字を `keep` に足す（両端は呼び出し側が足す）。 */
function douglasPeucker(xy: readonly [number, number][], from: number, to: number, tol: number, keep: Set<number>): void {
  let worst = -1;
  let worstAt = -1;
  for (let i = from + 1; i < to; i += 1) {
    const d = segmentDistance(xy[i]!, xy[from]!, xy[to]!);
    if (d > worst) {
      worst = d;
      worstAt = i;
    }
  }
  if (worstAt < 0 || worst <= tol) return;
  keep.add(worstAt);
  douglasPeucker(xy, from, worstAt, tol, keep);
  douglasPeucker(xy, worstAt, to, tol, keep);
}

/** 元の点から、間引いた列（`closed` なら輪）までの距離の最大（m）。 */
export function maxDeviationM(original: readonly LonLat[], thinned: readonly LonLat[], closed: boolean): number {
  const proj = projector(meanLat(original));
  const t = thinned.map(proj);
  const edges = closed ? t.length : t.length - 1;
  let max = 0;
  for (const p of original.map(proj)) {
    let best = Infinity;
    for (let i = 0; i < edges; i += 1) best = Math.min(best, segmentDistance(p, t[i]!, t[(i + 1) % t.length]!));
    max = Math.max(max, best);
  }
  return max;
}

function minSpacing(xy: readonly [number, number][], indices: readonly number[], closed: boolean): number {
  let min = Infinity;
  const n = closed ? indices.length : indices.length - 1;
  for (let i = 0; i < n; i += 1) {
    const a = xy[indices[i]!]!;
    const b = xy[indices[(i + 1) % indices.length]!]!;
    min = Math.min(min, Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return min;
}

function thin(points: readonly LonLat[], closed: boolean, options: ThinOptions): Thinned {
  const proj = projector(meanLat(points));
  const xy = points.map(proj);
  // 輪は、0 番の点と、そこからいちばん遠い点で 2 本の開いた列に分けて間引く。
  let far = 0;
  if (closed) {
    const fromFirst = xy.map((p) => Math.hypot(p[0] - xy[0]![0], p[1] - xy[0]![1]));
    far = fromFirst.indexOf(Math.max(...fromFirst));
  }
  const ring = closed ? [...xy, xy[0]!] : xy;
  const last = ring.length - 1;
  for (let tol = 1; tol < 1e7; tol *= 1.1) {
    const keep = new Set<number>([0, last]);
    if (closed) {
      keep.add(far);
      douglasPeucker(ring, 0, far, tol, keep);
      douglasPeucker(ring, far, last, tol, keep);
      keep.delete(last);
    } else {
      douglasPeucker(ring, 0, last, tol, keep);
    }
    let indices = [...keep].sort((a, b) => a - b);
    // 輪を間引くと、細く入り込んだ所（バチカンのサン・ピエトロ広場の入り口など）で辺が
    // 交わることがある。交わる 2 辺のそれぞれで、元の点列のうちいちばん遠い点を戻して、交わりが
    // 無くなるまで繰り返す。
    if (closed) {
      const untangled = untangle(ring, indices);
      if (untangled === null) continue;
      indices = untangled;
    }
    if (indices.length > options.maxPoints) continue;
    if (minSpacing(xy, indices, closed) < (options.minSpacingM ?? 0)) continue;
    const kept = indices.map((i) => points[i]!);
    return { points: kept, indices, toleranceM: tol, maxDeviationM: maxDeviationM(points, kept, closed) };
  }
  throw new Error('間引けなかった（点の数の上限か、点の間の下限が厳しすぎる）');
}

/**
 * 間引いた輪（`indices` は閉じる前の添え字）の辺の交差を、元の点を戻して解消する。解消できなければ
 * null。`ring` は閉じる点を末尾に繰り返した元の輪。
 */
function untangle(ring: readonly [number, number][], indices: readonly number[]): number[] | null {
  const keep = new Set(indices);
  const last = ring.length - 1;
  for (let round = 0; round < ring.length; round += 1) {
    const sorted = [...keep].sort((a, b) => a - b);
    const crossing = firstSelfCrossing(sorted.map((i) => ring[i]!));
    if (crossing === null) return sorted;
    let added = false;
    for (const edge of crossing) {
      const from = sorted[edge]!;
      const to = edge + 1 < sorted.length ? sorted[edge + 1]! : last;
      let worst = -1;
      let worstAt = -1;
      for (let i = from + 1; i < to; i += 1) {
        const d = segmentDistance(ring[i]!, ring[from]!, ring[to]!);
        if (d > worst) {
          worst = d;
          worstAt = i;
        }
      }
      if (worstAt >= 0) {
        keep.add(worstAt);
        added = true;
      }
    }
    if (!added) return null;
  }
  return null;
}

/** 開いた列（分断線など）を間引く。両端の点は必ず残す。 */
export function thinPath(points: readonly LonLat[], options: ThinOptions): Thinned {
  if (points.length < 2) throw new Error('列には 2 点以上が要る');
  return thin(points, false, options);
}

/** 閉じた輪（閉じる点を繰り返さない）を間引く。 */
export function thinRing(points: readonly LonLat[], options: ThinOptions): Thinned {
  if (points.length < 3) throw new Error('輪には 3 点以上が要る');
  return thin(points, true, options);
}

/** 2 本の線分が、端の点を除いて交わるか（触れるだけも交わりとする）。 */
export function segmentsCross(a: LonLat, b: LonLat, c: LonLat, d: LonLat): boolean {
  const cross = (o: LonLat, p: LonLat, q: LonLat): number => (p[0] - o[0]) * (q[1] - o[1]) - (p[1] - o[1]) * (q[0] - o[0]);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** 輪の、交わる 2 辺（隣り合わない辺）の添え字。辺 i は点 i から点 i+1（最後の辺は 0 番へ戻る）。無ければ null。 */
function firstSelfCrossing(ring: readonly LonLat[]): [number, number] | null {
  const n = ring.length;
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!)) return [i, j];
    }
  }
  return null;
}

/** 輪が自分と交わるか（隣り合わない辺どうしの交わり）。 */
export function ringSelfCrosses(ring: readonly LonLat[]): boolean {
  return firstSelfCrossing(ring) !== null;
}
