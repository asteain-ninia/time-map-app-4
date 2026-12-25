// 輪の入れ子の検査の答えを、別の方法で求めた正解と突き合わせる。
//
// 正解は土地の重なりで決める（`lattice-rings.arbitraries.ts` の `landRelation`）: 2 つの輪が重なる ⇔ 両方の土地で
// ある所がある。子が親に収まる ⇔ 子だけの土地が無い。輪の入れ子の検査は点の内外と辺の関係だけで判定するので、
// 作り方が違う。
//
// 形は固定した種の乱数で、小さい整数の格子の上に作る（面積が丸めで揺れない）。相手の輪の頂点・辺の上の
// 格子の点・内外の点を混ぜるので、接するだけの形、頂点が全部相手の縁の上にある形（B613）、凹みをまたぐ
// 形（B614）が出る。同じ形を、日付変更線をまたぐ位置・保存の経度が輪ごとに 1 周ずれた形・経度の幅が
// 180 度を超える形（B615）へ写しても、答えは変わらない。
//
// 保存の格子に載った端数の斜めの座標へも写す。相手の辺の途中に乗る頂点は、倍精度の度の値では辺からわずかに外れる
// （B637）。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from './coordinate';
import { asRingId, asVertexId } from './ids';
import { at, GRID_SKEWS, landRelation, makeGenerator, type Point } from './lattice-rings.arbitraries';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from './ring';
import { RING_VIOLATION, validateGeometry, type RingViolationKind } from './ring-hierarchy';
import { createVertex, createVertexStore, type Vertex } from './vertex';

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
  readonly truth: (cyclic: boolean) => boolean;
}

// --- 正解 --------------------------------------------------------------------

/** 幅の広い写しでは経度を 24 倍するので、経度 360 度が格子の 15 に当たる。 */
const TURN = 15;

const shiftX = (ring: readonly Point[], dx: number): Point[] => ring.map(([x, y]): Point => [x + dx, y]);
const turnsFor = (cyclic: boolean): readonly number[] => (cyclic ? [0, -TURN, TURN] : [0]);

/** 2 つの輪の内側が重なるか。 */
const overlaps = (a: readonly Point[], b: readonly Point[], cyclic: boolean): boolean =>
  turnsFor(cyclic).some((dx) => landRelation([a], [shiftX(b, dx)]).shared);

/** `inner` が `outer` からはみ出すか（どの周に置いてもはみ出すなら true）。 */
const sticksOut = (inner: readonly Point[], outer: readonly Point[], cyclic: boolean): boolean =>
  turnsFor(cyclic).every((dx) => landRelation([shiftX(inner, dx)], [outer]).onlyA);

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
  ...GRID_SKEWS.map(({ name, place }) => ({
    name,
    cyclic: false,
    place: (rings: readonly RingSpec[]) => mapPoints(rings, (p) => place(p)),
  })),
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

describe('輪の入れ子の検査 == 土地の重なりで決めた正解（固定した種の乱数の形）', () => {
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
