// 小さい整数の格子の上に作る乱数の輪と、2 つの多角形の土地の重なりの正解（検査で使う）。
//
// 正解は、輪の関係の述語も集合演算も使わずに求める: 横の帯に切り、帯の真ん中の横線が 2 つの多角形を通る区間を
// 比べる。帯の境目は全部の頂点と全部の辺の交点の高さなので、1 つの帯の中では区間の並びが変わらない。
// 集合演算（`geometry/boolean-ops.ts`）は出口で輪の関係の検査を通すので、その検査の正解には使えない。

export type Point = readonly [number, number];

// --- 固定した種の乱数 ---------------------------------------------------------

/** 0 以上 1 未満の数を返す。 */
export function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 格子の幅。輪は [0, GRID] の整数の点で作る。 */
export const GRID = 12;
export function makeGenerator(seed: number) {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(rnd() * items.length)];
    if (item === undefined) throw new Error('cannot pick from an empty list');
    return item;
  };

  const TEMPLATES: readonly (readonly Point[])[] = [
    [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]], // L 字
    [[0, 0], [12, 0], [12, 10], [8, 10], [8, 4], [4, 4], [4, 10], [0, 10]], // U 字
    [[0, 0], [10, 0], [10, 10], [0, 10]], // 四角
    [[0, 6], [6, 0], [12, 6], [6, 12]], // ひし形
    [[0, 0], [12, 0], [6, 3], [12, 12], [0, 12], [3, 6]], // 凹みが 2 つ
  ];

  const variant = (ring: readonly Point[]): Point[] => {
    let out = [...ring];
    if (rnd() < 0.5) out = out.reverse();
    if (rnd() < 0.5) {
      const start = int(0, out.length - 1);
      out = [...out.slice(start), ...out.slice(0, start)];
    }
    return out;
  };

  const freeRing = (): Point[] => {
    for (;;) {
      let ring: Point[];
      if (int(0, 3) === 0) ring = [...pick(TEMPLATES)];
      else {
        const points: Point[] = [];
        const count = int(3, 8);
        for (let i = 0; i < count; i += 1) points.push([int(0, GRID), int(0, GRID)]);
        ring = sortAround(points);
      }
      if (isSimple(ring)) return variant(ring);
    }
  };

  /** `base` の縁の上の格子の点・頂点・内外の点を混ぜた輪。 */
  const derivedRing = (base: readonly Point[]): Point[] => {
    const boundary = latticePointsOn(base);
    for (let tries = 0; tries < 200; tries += 1) {
      const mode = int(0, 9);
      let ring: Point[];
      if (mode === 0) ring = [...base];
      else if (mode === 1) {
        const dx = int(-6, 6);
        const dy = int(-6, 6);
        ring = base.map(([x, y]): Point => [x + dx, y + dy]);
      } else if (mode === 2) {
        // 連続する頂点を弦で閉じる。
        const start = int(0, base.length - 1);
        const length = int(3, base.length);
        ring = [];
        for (let i = 0; i < length; i += 1) ring.push(pick([base[(start + i) % base.length] ?? pick(base)]));
      } else if (mode === 3) {
        // 縁の上の点だけ。
        ring = [];
        const count = int(3, 6);
        for (let i = 0; i < count; i += 1) ring.push(pick(boundary));
        ring = sortAround(ring);
      } else if (mode === 4) {
        // 縦か横の線で折り返す（辺を共有して反対側に並ぶ形が出る）。
        const axis = int(0, GRID);
        ring = rnd() < 0.5
          ? base.map(([x, y]): Point => [2 * axis - x, y])
          : base.map(([x, y]): Point => [x, 2 * axis - y]);
      } else {
        ring = [];
        const count = int(3, 7);
        for (let i = 0; i < count; i += 1) {
          const w = rnd();
          ring.push(w < 0.45 ? pick(boundary) : w < 0.6 ? pick(base) : [int(-2, GRID + 2), int(-2, GRID + 2)]);
        }
        if (rnd() < 0.8) ring = sortAround(ring);
      }
      if (isSimple(ring)) return variant(ring);
    }
    return freeRing();
  };

  /** 相手の中央から、経度で半周より遠い位置まで置く輪（幅の広い写しで、1 周ずれた組になる）。 */
  const farRing = (): Point[] => {
    for (;;) {
      const far = rnd() < 0.6;
      const west = far ? (rnd() < 0.5 ? int(-7, -4) : int(8, 11)) : int(-7, 13);
      const width = far ? int(6, 8) : int(2, 8);
      const points: Point[] = [];
      const count = int(3, 6);
      for (let i = 0; i < count; i += 1) points.push([int(west, west + width), int(0, GRID)]);
      const ring = sortAround(points);
      if (isSimple(ring)) return ring;
    }
  };

  return { rnd, int, freeRing, derivedRing, farRing };
}

// --- 整数の格子の上の、厳密な補助 -----------------------------------------------

function orient(a: Point, b: Point, c: Point): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

function onSegment(a: Point, b: Point, p: Point): boolean {
  return (
    orient(a, b, p) === 0 &&
    Math.min(a[0], b[0]) <= p[0] && p[0] <= Math.max(a[0], b[0]) &&
    Math.min(a[1], b[1]) <= p[1] && p[1] <= Math.max(a[1], b[1])
  );
}

function segmentsMeet(a: Point, b: Point, c: Point, d: Point): boolean {
  const d1 = orient(c, d, a);
  const d2 = orient(c, d, b);
  const d3 = orient(a, b, c);
  const d4 = orient(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  return onSegment(c, d, a) || onSegment(c, d, b) || onSegment(a, b, c) || onSegment(a, b, d);
}

export const at = (ring: readonly Point[], i: number): Point => {
  const p = ring[((i % ring.length) + ring.length) % ring.length];
  if (p === undefined) throw new Error('empty ring');
  return p;
};

function doubledArea(ring: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) sum += at(ring, i)[0] * at(ring, i + 1)[1] - at(ring, i + 1)[0] * at(ring, i)[1];
  return sum;
}

/** 単純な輪か: 面積があり、隣り合わない辺が触れず、隣り合う辺が折り返さない。 */
export function isSimple(ring: readonly Point[]): boolean {
  const n = ring.length;
  if (n < 3 || doubledArea(ring) === 0) return false;
  for (let i = 0; i < n; i += 1) {
    const a = at(ring, i);
    const b = at(ring, i + 1);
    const c = at(ring, i + 2);
    if (a[0] === b[0] && a[1] === b[1]) return false;
    if (orient(a, b, c) === 0 && (c[0] - b[0]) * (a[0] - b[0]) + (c[1] - b[1]) * (a[1] - b[1]) > 0) return false;
    for (let j = i + 2; j < n; j += 1) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsMeet(a, b, at(ring, j), at(ring, j + 1))) return false;
    }
  }
  return true;
}

function sortAround(points: readonly Point[]): Point[] {
  const cx = points.reduce((sum, p) => sum + p[0], 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p[1], 0) / points.length;
  return [...points].sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x;
}

export function latticePointsOn(ring: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = at(ring, i);
    const b = at(ring, i + 1);
    const steps = gcd(b[0] - a[0], b[1] - a[1]);
    for (let k = 0; k < steps; k += 1) out.push([a[0] + ((b[0] - a[0]) / steps) * k, a[1] + ((b[1] - a[1]) / steps) * k]);
  }
  return out;
}

// --- 正解（横の帯で比べる） ----------------------------------------------------

/** 外周と穴の輪。 */
export type LatticePolygon = readonly (readonly Point[])[];

export interface LandRelation {
  /** 両方の土地である所があるか。 */
  readonly shared: boolean;
  /** `a` だけの土地があるか。 */
  readonly onlyA: boolean;
  /** `b` だけの土地があるか。 */
  readonly onlyB: boolean;
}

/** これより狭い区間は計算の丸め誤差とみなす。格子の点を結ぶ辺が作る区間は、狭くても 1e-5 ほどある。 */
const WIDTH_EPSILON = 1e-9;

/** 2 つの多角形（格子の上。穴を持ってよい）の土地の関係。 */
export function landRelation(a: LatticePolygon, b: LatticePolygon): LandRelation {
  const edgesOf = (polygon: LatticePolygon) =>
    polygon.flatMap((ring) => ring.map((p, i) => [p, at(ring, i + 1)] as const));
  const edgesA = edgesOf(a);
  const edgesB = edgesOf(b);
  const levels = new Set([...a, ...b].flatMap((ring) => ring.map(([, y]) => y)));
  for (const [p, q] of edgesA) {
    for (const [r, s] of edgesB) {
      const den = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
      if (den === 0) continue;
      const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / den;
      if (t > 0 && t < 1) levels.add(p[1] + t * (q[1] - p[1]));
    }
  }
  const sorted = [...levels].sort((x, y) => x - y);
  const crossingsAt = (edges: ReturnType<typeof edgesOf>, y: number): number[] =>
    edges
      .filter(([p, q]) => p[1] > y !== q[1] > y)
      .map(([p, q]) => p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]))
      .sort((x1, x2) => x1 - x2);
  const covers = (crossings: readonly number[], x: number): boolean => crossings.filter((c) => c < x).length % 2 === 1;

  let shared = false;
  let onlyA = false;
  let onlyB = false;
  for (let k = 0; k + 1 < sorted.length; k += 1) {
    const south = sorted[k] ?? 0;
    const north = sorted[k + 1] ?? 0;
    if (north - south < WIDTH_EPSILON) continue;
    const y = (south + north) / 2;
    const inA = crossingsAt(edgesA, y);
    const inB = crossingsAt(edgesB, y);
    const cuts = [...inA, ...inB].sort((x1, x2) => x1 - x2);
    for (let i = 0; i + 1 < cuts.length; i += 1) {
      const west = cuts[i] ?? 0;
      const east = cuts[i + 1] ?? 0;
      if (east - west < WIDTH_EPSILON) continue;
      const x = (west + east) / 2;
      const a1 = covers(inA, x);
      const b1 = covers(inB, x);
      shared ||= a1 && b1;
      onlyA ||= a1 && !b1;
      onlyB ||= b1 && !a1;
    }
  }
  return { shared, onlyA, onlyB };
}

// --- 保存の格子への写し ---------------------------------------------------------

/** 保存の格子の 1 度あたりの目盛りの数（`geometry/quantize.ts` の `QUANTIZE_SCALE`）。 */
const CELLS_PER_DEGREE = 1e7;

/**
 * 格子の点を、保存の格子に載った端数の座標（度）へ写す。係数はどれも目盛りの整数なので、一直線・内外・重なりは
 * 写しても変わらない。倍精度の度の値では、一直線の点がわずかに外れる。
 */
export const GRID_SKEWS: readonly { readonly name: string; readonly place: (p: Point) => Point }[] = (
  [
    ['fractional-skew', [3_333_333, 1_234_567, 10_000_001], [1_777_777, -2_345_679, 100_000_003]],
    ['large-fractional-skew', [39_999_999, 7_000_003, -1_300_000_007], [-5_000_011, 29_999_999, 50_000_021]],
    ['near-dateline-skew', [2_718_281, -1_414_213, 1_760_000_003], [1_618_033, 3_141_592, -707_000_001]],
    ['few-cells-wide', [3, 1, 1_234_567_891], [1, -2, -456_789_123]],
  ] as const
).map(([name, [a, b, c], [d, e, f]]) => ({
  name,
  place: ([x, y]) => [(a * x + b * y + c) / CELLS_PER_DEGREE, (d * x + e * y + f) / CELLS_PER_DEGREE],
}));
