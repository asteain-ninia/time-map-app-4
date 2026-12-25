// 輪の入れ子の検査の答えを、別の方法で求めた正解と突き合わせる。
//
// 正解は集合演算の面積で決める: 2 つの輪が重なる ⇔ 共通部分の面積が正。子が親に収まる ⇔ 子から親を
// 引いた残りの面積が 0。輪の入れ子の検査は点の内外と辺の関係だけで判定するので、作り方が違う。
//
// 形は固定した種の乱数で、小さい整数の格子の上に作る（面積が丸めで揺れない）。相手の輪の頂点・辺の上の
// 格子の点・内外の点を混ぜるので、接するだけの形、頂点が全部相手の縁の上にある形（B613）、凹みをまたぐ
// 形（B614）が出る。同じ形を、日付変更線をまたぐ位置・保存の経度が輪ごとに 1 周ずれた形・経度の幅が
// 180 度を超える形（B615）へ写しても、答えは変わらない。
//
// 端数の斜めの座標は使わない。相手の辺の途中に乗る頂点（同じ頂点を共有しない接し方）が、倍精度では辺から
// わずかに外れ、接するだけの形が交差や内側と読まれることがあるためである。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from './coordinate';
import { planarRingSignedAreaX2 } from './geo/planar-area';
import {
  difference,
  intersection,
  isOk,
  multiPolygonFromRing,
  type GeoMultiPolygon,
  type GeoRing,
} from './geometry/index';
import { asRingId, asVertexId } from './ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from './ring';
import { RING_VIOLATION, validateGeometry, type RingViolationKind } from './ring-hierarchy';
import { createVertex, createVertexStore, type Vertex } from './vertex';

type Point = readonly [number, number];

interface RingSpec {
  readonly id: string;
  readonly points: readonly Point[];
  readonly parent?: string;
  readonly hole?: boolean;
}

interface Case {
  readonly rings: readonly RingSpec[];
  /** 見ている違反の種類。 */
  readonly kinds: readonly RingViolationKind[];
  /** 正解（違反なら true）。`cyclic` は、経度 1 周（格子の {@link TURN}）先の写しも数えるか。 */
  readonly truth: (cyclic: boolean) => boolean | undefined;
}

// --- 固定した種の乱数 ---------------------------------------------------------

function mulberry32(seed: number): () => number {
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
const GRID = 12;
/** 幅の広い写しでは経度を 24 倍するので、経度 360 度が格子の 15 に当たる。 */
const TURN = 15;

function makeGenerator(seed: number) {
  const rnd = mulberry32(seed);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(items: readonly T[]): T => {
    const item = items[Math.floor(rnd() * items.length)];
    if (item === undefined) throw new Error('空の一覧から選べない');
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

const at = (ring: readonly Point[], i: number): Point => {
  const p = ring[((i % ring.length) + ring.length) % ring.length];
  if (p === undefined) throw new Error('空の輪');
  return p;
};

function doubledArea(ring: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i += 1) sum += at(ring, i)[0] * at(ring, i + 1)[1] - at(ring, i + 1)[0] * at(ring, i)[1];
  return sum;
}

/** 単純な輪か: 面積があり、隣り合わない辺が触れず、隣り合う辺が折り返さない。 */
function isSimple(ring: readonly Point[]): boolean {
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

function latticePointsOn(ring: readonly Point[]): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = at(ring, i);
    const b = at(ring, i + 1);
    const steps = gcd(b[0] - a[0], b[1] - a[1]);
    for (let k = 0; k < steps; k += 1) out.push([a[0] + ((b[0] - a[0]) / steps) * k, a[1] + ((b[1] - a[1]) / steps) * k]);
  }
  return out;
}

// --- 正解（集合演算の面積） ----------------------------------------------------

const geoRing = (ring: readonly Point[]): GeoRing => ring.map(([x, y]) => createCoordinate(x, y));

function areaOf(mp: GeoMultiPolygon): number {
  let sum = 0;
  for (const polygon of mp) {
    polygon.forEach((ring, i) => {
      sum += ((i === 0 ? 1 : -1) * Math.abs(planarRingSignedAreaX2(ring))) / 2;
    });
  }
  return sum;
}

const shiftX = (ring: readonly Point[], dx: number): Point[] => ring.map(([x, y]): Point => [x + dx, y]);
const turnsFor = (cyclic: boolean): readonly number[] => (cyclic ? [0, -TURN, TURN] : [0]);
const AREA_EPSILON = 1e-9;

/** 2 つの輪の内側が重なるか。集合演算が結果を返さなければ undefined。 */
function overlaps(a: readonly Point[], b: readonly Point[], cyclic: boolean): boolean | undefined {
  let any = false;
  for (const dx of turnsFor(cyclic)) {
    const result = intersection(multiPolygonFromRing(geoRing(a)), multiPolygonFromRing(geoRing(shiftX(b, dx))));
    if (!isOk(result)) return undefined;
    if (areaOf(result.result) > AREA_EPSILON) any = true;
  }
  return any;
}

/** `inner` が `outer` からはみ出すか（どの周に置いてもはみ出すなら true）。 */
function sticksOut(inner: readonly Point[], outer: readonly Point[], cyclic: boolean): boolean | undefined {
  let every = true;
  for (const dx of turnsFor(cyclic)) {
    const result = difference(multiPolygonFromRing(geoRing(shiftX(inner, dx))), multiPolygonFromRing(geoRing(outer)));
    if (!isOk(result)) return undefined;
    if (areaOf(result.result) <= AREA_EPSILON) every = false;
  }
  return every;
}

// --- 同じ形の写し（重なり・包含は変わらない） -----------------------------------

interface Placement {
  readonly name: string;
  /** 経度 1 周先の写しも正解に数えるか（幅の広い写し）。 */
  readonly cyclic: boolean;
  readonly place: (rings: readonly RingSpec[]) => RingSpec[];
}

const foldLon = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
const mapPoints = (rings: readonly RingSpec[], f: (p: Point, index: number) => Point): RingSpec[] =>
  rings.map((ring, index) => ({ ...ring, points: ring.points.map((p) => f(p, index)) }));
const turnOf = (index: number): number => [0, 360, -360][index % 3] ?? 0;

/** 辺を、経度の差が `maxStep` 以下になるように等分する（24 倍・6 倍した整数は 2 と 3 で割り切れる）。 */
function subdivide(ring: readonly Point[], maxStep: number): Point[] {
  const out: Point[] = [];
  for (let i = 0; i < ring.length; i += 1) {
    const a = at(ring, i);
    const b = at(ring, i + 1);
    const parts = Math.max(1, Math.ceil(Math.abs(b[0] - a[0]) / maxStep));
    for (let k = 0; k < parts; k += 1) out.push([a[0] + ((b[0] - a[0]) * k) / parts, a[1] + ((b[1] - a[1]) * k) / parts]);
  }
  return out;
}

/** 経度を 24 倍（幅は最大 288 度）、緯度を 6 倍にして、辺を 100 度以下に刻む。 */
const widen = (offset: number, unfolded: boolean) => (rings: readonly RingSpec[]): RingSpec[] =>
  rings.map((ring, index) => ({
    ...ring,
    points: subdivide(ring.points.map(([x, y]): Point => [x * 24, y * 6 - 36]), 100).map(
      ([lon, lat]): Point => [unfolded ? lon + offset + turnOf(index) : foldLon(lon + offset), lat],
    ),
  }));

const PLACEMENTS: readonly Placement[] = [
  { name: 'そのまま', cyclic: false, place: (rings) => [...rings] },
  { name: '日付変更線をまたぐ', cyclic: false, place: (rings) => mapPoints(rings, ([x, y]) => [foldLon(x + 174), y]) },
  { name: '保存の経度が輪ごとに 1 周ずれている', cyclic: false, place: (rings) => mapPoints(rings, ([x, y], i) => [x + 100 + turnOf(i), y]) },
  { name: '幅 288 度', cyclic: true, place: widen(0, false) },
  { name: '幅 288 度で日付変更線をまたぐ', cyclic: true, place: widen(100, false) },
  { name: '幅 288 度で保存の経度が輪ごとに 1 周ずれている', cyclic: true, place: widen(-250, true) },
];

// --- 形の組 ------------------------------------------------------------------

const FRAME: readonly Point[] = [[-1, -1], [13, -1], [13, 13], [-1, 13]];
const insideFrame = (ring: readonly Point[]): boolean => ring.every(([x, y]) => x > -1 && x < 13 && y > -1 && y < 13);
const span = (ring: readonly Point[]): number => Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]));

type Generator = ReturnType<typeof makeGenerator>;

const FAMILIES: readonly { readonly name: string; readonly make: (g: Generator) => Case }[] = [
  {
    name: '飛び地どうし',
    make: (g) => {
      const a = g.freeRing();
      const b = g.rnd() < 0.8 ? g.derivedRing(a) : g.freeRing();
      return {
        rings: [{ id: 'A', points: a }, { id: 'B', points: b }],
        kinds: [RING_VIOLATION.EnclavesOverlap],
        truth: (cyclic) => overlaps(a, b, cyclic),
      };
    },
  },
  {
    name: '飛び地どうし（経度を広く振る）',
    make: (g) => {
      const a = g.freeRing();
      const b = g.farRing();
      return {
        rings: [{ id: 'A', points: a }, { id: 'B', points: b }],
        kinds: [RING_VIOLATION.EnclavesOverlap],
        truth: (cyclic) => overlaps(a, b, cyclic),
      };
    },
  },
  {
    name: '領土と穴',
    make: (g) => {
      const a = g.freeRing();
      const h = g.derivedRing(a);
      return {
        rings: [{ id: 'A', points: a }, { id: 'H', points: h, parent: 'A', hole: true }],
        kinds: [RING_VIOLATION.HoleCrossesParent, RING_VIOLATION.HoleNotContained],
        truth: (cyclic) => sticksOut(h, a, cyclic),
      };
    },
  },
  {
    name: '穴と、穴の中の飛び地',
    make: (g) => {
      const h = g.freeRing();
      const t = g.derivedRing(h);
      return {
        rings: [{ id: 'P', points: FRAME }, { id: 'H', points: h, parent: 'P', hole: true }, { id: 'T', points: t, parent: 'H' }],
        kinds: [RING_VIOLATION.NestedTerritoryCrossesParent, RING_VIOLATION.NestedTerritoryNotContained],
        truth: (cyclic) => sticksOut(t, h, cyclic),
      };
    },
  },
  {
    name: '同じ親の穴どうし',
    make: (g) => {
      for (;;) {
        const a = g.freeRing();
        const b = g.rnd() < 0.8 ? g.derivedRing(a) : g.freeRing();
        if (!insideFrame(a) || !insideFrame(b)) continue;
        return {
          rings: [
            { id: 'P', points: FRAME },
            { id: 'A', points: a, parent: 'P', hole: true },
            { id: 'B', points: b, parent: 'P', hole: true },
          ],
          kinds: [RING_VIOLATION.SiblingsOverlap],
          truth: (cyclic) => overlaps(a, b, cyclic),
        };
      }
    },
  },
];

function build(specs: readonly RingSpec[]) {
  const vertices: Vertex[] = [];
  const rings: Ring[] = specs.map((spec) => {
    const ids = spec.points.map(([lon, lat], i) => {
      const id = asVertexId(`${spec.id}-${i}`);
      vertices.push(createVertex(id, createCoordinate(lon, lat)));
      return id;
    });
    if (spec.hole === true) {
      if (spec.parent === undefined) throw new Error('穴には親が要る');
      return createHoleRing(asRingId(spec.id), ids, asRingId(spec.parent));
    }
    return createTerritoryRing(asRingId(spec.id), ids, spec.parent === undefined ? undefined : asRingId(spec.parent));
  });
  return { shape: createShape(rings), store: createVertexStore(vertices) };
}

describe('輪の入れ子の検査 == 集合演算の面積で決めた正解（固定した種の乱数の形）', () => {
  const CASES_PER_FAMILY = 150;

  it.each(FAMILIES.map((family, index) => [family.name, family, index] as const))(
    '%s',
    (_name, family, index) => {
      const generator = makeGenerator(20261225 + index);
      const mismatches: string[] = [];
      let compared = 0;
      let flagged = 0;
      for (let i = 0; i < CASES_PER_FAMILY; i += 1) {
        const made = family.make(generator);
        for (const placement of PLACEMENTS) {
          // 幅が 1 周に近い輪は自分と重なるので、幅の広い写しには使わない。
          if (placement.cyclic && made.rings.some((ring) => span(ring.points) > 14)) continue;
          const truth = made.truth(placement.cyclic);
          if (truth === undefined) continue;
          const { shape, store } = build(placement.place(made.rings));
          const result = validateGeometry(shape, store);
          expect(validateGeometry(shape, store, { exhaustive: true })).toEqual(result);
          const reported = result.violations.some((v) => made.kinds.includes(v.kind));
          compared += 1;
          if (truth) flagged += 1;
          if (reported !== truth) {
            mismatches.push(`${placement.name}: 検査=${reported ? '違反' : '有効'} 正解=${truth ? '違反' : '有効'} ${JSON.stringify(made.rings)}`);
          }
        }
      }
      expect(mismatches).toEqual([]);
      // 乱数の形が片寄っていないこと（どちらの答えも十分に出ている）。
      expect(compared).toBeGreaterThan(CASES_PER_FAMILY * 4);
      expect(flagged).toBeGreaterThan(20);
      expect(compared - flagged).toBeGreaterThan(20);
    },
  );
});
