// 輪の頂点が相手の輪の縁の上にある形の検査。頂点の内外と辺の交わりだけでは、縁の上の頂点どうしを結ぶ辺が
// 相手の外や内側を通ることを見分けられない（B613・B614）。接するだけの形は今までどおり認める。

import { describe, expect, it } from 'vitest';

import { createCoordinate } from './coordinate';
import { asRingId, asVertexId } from './ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from './ring';
import { RING_VIOLATION, validateGeometry } from './ring-hierarchy';
import { createVertex, createVertexStore, type Vertex } from './vertex';

type Point = readonly [number, number];

interface RingSpec {
  readonly id: string;
  readonly points: readonly Point[];
  /** 親の輪の id。無ければ最上位の領土。 */
  readonly parent?: string;
  /** 穴なら true。 */
  readonly hole?: boolean;
}

/** 輪ごとに別の頂点を作って形を組む（教訓 5.39: 生成関数で作る）。 */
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
    return createTerritoryRing(
      asRingId(spec.id),
      ids,
      spec.parent === undefined ? undefined : asRingId(spec.parent),
    );
  });
  return { shape: createShape(rings), store: createVertexStore(vertices) };
}

function kindsOf(specs: readonly RingSpec[]): string[] {
  const { shape, store } = build(specs);
  const fast = validateGeometry(shape, store);
  // 絞り込みを外した経路も同じ答えになる。
  expect(validateGeometry(shape, store, { exhaustive: true })).toEqual(fast);
  return fast.violations.map((v) => v.kind);
}

/** L 字（右上が欠けている）。凹んだ角は (4,4)。 */
const L_SHAPE: readonly Point[] = [[0, 0], [10, 0], [10, 4], [4, 4], [4, 10], [0, 10]];
const BIG_SQUARE: readonly Point[] = [[-5, -5], [15, -5], [15, 15], [-5, 15]];

/** 整数の形を、端数のある斜めの座標へ写す（目盛りの上。倍精度では一直線からわずかに外れる）。 */
const SKEWS: readonly ((p: Point) => Point)[] = [
  ([x, y]) => [x, y],
  ([x, y]) => [(3 * x + y) / 10, (x - 2 * y) / 10 + 10],
  ([x, y]) => [x * 0.37 + 1.13, y * 0.19 + 0.07],
  ([x, y]) => [(7 * x - 3 * y) * 0.013 + 20.2, (2 * x + 5 * y) * 0.011 - 3.3],
];
const skewed = (points: readonly Point[], skew: (p: Point) => Point): Point[] =>
  points.map((p) => {
    const [x, y] = skew(p);
    return [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6];
  });

describe('子の輪の辺が、親の縁の上の頂点どうしを結んで親の外を通る（B614）', () => {
  it('L 字の領土の凹みをまたぐ穴は、領土の中に収まっていない', () => {
    // 穴の頂点は内側に 1 つ、外周の辺の上に 2 つ。辺 (8,4)→(4,8) は凹みを通る（中点 (6,6) は領土の外）。
    const kinds = kindsOf([
      { id: 't', points: L_SHAPE },
      { id: 'h', points: [[2, 2], [8, 4], [4, 8]], parent: 't', hole: true },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.HoleNotContained]);
  });

  it('L 字の穴の凹みをまたぐ、穴の中の飛び地も、穴の中に収まっていない', () => {
    const kinds = kindsOf([
      { id: 't', points: BIG_SQUARE },
      { id: 'h', points: L_SHAPE, parent: 't', hole: true },
      { id: 'e', points: [[2, 2], [8, 4], [4, 8]], parent: 'h' },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.NestedTerritoryNotContained]);
  });

  it('頂点が全部、親の縁の上にあって、辺が凹みの外を通る穴も収まっていない', () => {
    const kinds = kindsOf([
      { id: 't', points: L_SHAPE },
      { id: 'h', points: [[0, 0], [10, 4], [4, 10]], parent: 't', hole: true },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.HoleNotContained]);
  });

  it.each(SKEWS.map((skew, i) => [i, skew] as const))(
    '親の縁に接するだけの穴は、今までどおり収まっている（座標の写し方 %i）',
    (_i, skew) => {
      const parent = skewed(L_SHAPE, skew);
      const hole = (points: readonly Point[]) =>
        kindsOf([
          { id: 't', points: parent },
          { id: 'h', points: skewed(points, skew), parent: 't', hole: true },
        ]);
      // 親と辺を 1 本共有する（両端が親の頂点）。
      expect(hole([[0, 0], [10, 0], [3, 3]])).toEqual([]);
      // 親の辺を 2 本共有する（親の角を含む）。
      expect(hole([[0, 10], [0, 0], [10, 0], [3, 3]])).toEqual([]);
      // 親の頂点 1 つに触れる。
      expect(hole([[0, 0], [3, 1], [1, 3]])).toEqual([]);
      // 凹んだ角を頂点にして、凹みの 2 辺を共有する。
      expect(hole([[4, 4], [4, 10], [0, 10], [0, 0], [10, 0], [10, 4]])).toEqual([]);
      // 親と同じ形。
      expect(hole(L_SHAPE)).toEqual([]);
    },
  );

  // 相手の辺の途中に乗る頂点は、端数の斜めの座標では度の値が辺からわずかに外れる（B637）。
  it.each(SKEWS.map((skew, i) => [i, skew] as const))(
    '親の辺の途中に頂点が乗って接するだけの穴も収まっている（座標の写し方 %i）',
    (_i, skew) => {
      const hole = (points: readonly Point[]) =>
        kindsOf([
          { id: 't', points: skewed(L_SHAPE, skew) },
          { id: 'h', points: skewed(points, skew), parent: 't', hole: true },
        ]);
      // 穴の辺 (2,0)→(7,0) は親の辺 (0,0)→(10,0) の一部。
      expect(hole([[2, 0], [7, 0], [3, 3]])).toEqual([]);
      // 親の辺の途中に頂点 1 つで触れる。
      expect(hole([[3, 0], [4, 2], [2, 3]])).toEqual([]);
      // 親の辺の途中の 2 点 (6,4)・(4,6) を、凹んだ角 (4,4) 経由で結ぶ（凹みの縁をなぞる）。
      expect(hole([[6, 4], [4, 4], [4, 6], [2, 2]])).toEqual([]);
      // 辺 (2,6)→(6,2) は凹んだ角 (4,4) を通る。その両側は領土の内側。
      expect(hole([[2, 6], [6, 2], [1, 1]])).toEqual([]);
      // 凹みをまたぐ穴は、端数の座標でも収まっていない。
      expect(hole([[2, 2], [8, 4], [4, 8]])).toEqual([RING_VIOLATION.HoleNotContained]);
    },
  );
});

describe('頂点が全部、相手の縁の上にある輪が、相手の内側に重なる（B613）', () => {
  const SQUARE: readonly Point[] = [[0, 0], [10, 0], [10, 10], [0, 10]];

  it('四角い領土の辺の上に頂点を置いた飛び地は、領土に重なっている', () => {
    // E2 の頂点は T1 の辺の上、T1 の頂点は E2 の外、同じ直線に乗る辺も無い。E2 は丸ごと T1 の中にある。
    const kinds = kindsOf([
      { id: 't1', points: SQUARE },
      { id: 'e2', points: [[5, 0], [10, 5], [0, 5]] },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });

  it('輪の並びの順が逆でも重なりと読む', () => {
    const kinds = kindsOf([
      { id: 'e2', points: [[5, 0], [10, 5], [0, 5]] },
      { id: 't1', points: SQUARE },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });

  it('同じ親の穴どうしでも、縁の上の頂点だけで内側に重なる穴を重なりと読む', () => {
    const kinds = kindsOf([
      { id: 't', points: BIG_SQUARE },
      { id: 'h1', points: SQUARE, parent: 't', hole: true },
      { id: 'h2', points: [[5, 0], [10, 5], [5, 10], [0, 5]], parent: 't', hole: true },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.SiblingsOverlap]);
  });

  it('凹んだ領土の辺の上に頂点を置いた飛び地も、領土に重なっている', () => {
    // 頂点は L 字の下・右・左の辺の上。L 字の頂点はどれも三角形の外。
    const kinds = kindsOf([
      { id: 't1', points: L_SHAPE },
      { id: 'e2', points: [[2, 0], [10, 2], [0, 3]] },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });

  it.each(SKEWS.map((skew, i) => [i, skew] as const))(
    '頂点を共有して接するだけの飛び地は、今までどおり重なりと読まない（座標の写し方 %i）',
    (_i, skew) => {
      const pair = (a: readonly Point[], b: readonly Point[]) =>
        kindsOf([
          { id: 'a', points: skewed(a, skew) },
          { id: 'b', points: skewed(b, skew) },
        ]);
      // 辺を 1 本共有して反対側にある。
      expect(pair(SQUARE, [[10, 0], [20, 0], [20, 10], [10, 10]])).toEqual([]);
      // 斜めの辺を 1 本共有して反対側にある。
      expect(pair([[0, 0], [10, 0], [0, 10]], [[10, 0], [10, 10], [0, 10]])).toEqual([]);
      // 角 1 つで接する。
      expect(pair(SQUARE, [[10, 10], [20, 10], [20, 20], [10, 20]])).toEqual([]);
      // L 字の凹みを埋める四角（凹みの 2 辺を共有する）。
      expect(pair(L_SHAPE, [[4, 4], [10, 4], [10, 10], [4, 10]])).toEqual([]);
      // L 字の凹みの中の三角形（凹みの 2 辺の端と凹んだ角を頂点にする）。
      expect(pair(L_SHAPE, [[4, 4], [10, 4], [4, 10]])).toEqual([]);
      // 頂点を 2 つ共有するが、あいだの辺は相手の外を通る（L 字の凹みをまたぐ弦と、その外側）。
      expect(pair(L_SHAPE, [[10, 4], [12, 12], [4, 10]])).toEqual([]);
    },
  );

  it.each(SKEWS.map((skew, i) => [i, skew] as const))(
    '相手の辺の途中に頂点が乗って接するだけの飛び地は、重なりと読まない（座標の写し方 %i。B637）',
    (_i, skew) => {
      const beside = (points: readonly Point[]) =>
        kindsOf([
          { id: 'a', points: skewed(SQUARE, skew) },
          { id: 'b', points: skewed(points, skew) },
        ]);
      // 相手の辺の一部だけを共有する。
      expect(beside([[10, 2], [15, 5], [10, 8]])).toEqual([]);
      // 相手の辺の途中に、頂点 1 つで触れる。
      expect(beside([[10, 5], [15, 2], [15, 8]])).toEqual([]);
      // 辺の途中で相手の角に触れる。
      expect(beside([[5, 15], [15, 5], [15, 15]])).toEqual([]);
      // 互いの辺の途中に頂点が乗る（ずれて並ぶ 2 つの四角）。
      expect(beside([[10, 5], [20, 5], [20, 15], [10, 15]])).toEqual([]);
      // 辺の上の頂点だけで内側に重なる飛び地は、端数の座標でも重なっている。
      expect(beside([[5, 0], [10, 5], [0, 5]])).toEqual([RING_VIOLATION.EnclavesOverlap]);
    },
  );
});

describe('グリッドに合わせて配置した頂点が、斜めの辺の途中に乗る（B637）', () => {
  // 0.1 度刻みの点だけで作る。どの頂点も、領土の辺 (0,0)→(0.3,0.9)・(0.3,0.9)→(0.9,0) の途中にちょうど乗る。
  const TRIANGLE: readonly Point[] = [[0, 0], [0.9, 0], [0.3, 0.9]];

  it('領土の辺の途中に頂点を置いた穴と飛び地は、確定できる', () => {
    for (const [x, y] of [[0.1, 0.3], [0.2, 0.6], [0.5, 0.6], [0.7, 0.3]] as const) {
      const hole = [[x, y], [0.4, 0.1], [0.4, 0.2]] as const;
      expect(kindsOf([{ id: 't', points: TRIANGLE }, { id: 'h', points: hole, parent: 't', hole: true }])).toEqual([]);
      const outward = x < 0.4 ? -1 : 1;
      const enclave = [[x, y], [x + outward, y], [x + outward, y + 0.1]] as const;
      expect(kindsOf([{ id: 't', points: TRIANGLE }, { id: 'e', points: enclave }])).toEqual([]);
    }
  });
});

describe('経度の幅が 180 度を超える輪に重なる飛び地を、1 周ずれた位置でも見つける（B615）', () => {
  // 経度 0〜250 度に広がる L 字（どの辺も 125 度以下）。緯度 5〜20 度まで伸びるのは西の端の 0〜50 度だけ。
  // 保存の座標は [-180, 180) に畳んであるので、125 の次の頂点は -110（= 250）。
  const WIDE_L: readonly Point[] = [
    [0, 0], [125, 0], [-110, 0], [-110, 5], [125, 5], [50, 5], [50, 20], [0, 20],
  ];
  /** 経度 west〜east、緯度 10〜18 度の帯（辺は 70 度以下になるように途中に頂点を置く）。 */
  const band = (west: number, east: number): Point[] => {
    const mid = (west + east) / 2;
    return [[west, 10], [mid, 10], [east, 10], [east, 18], [mid, 18], [west, 18]];
  };

  it('西へ伸びる飛び地が L 字の西の端に重なる（経度の範囲の中央は 185 度離れている）', () => {
    // 飛び地は経度 -130〜10。L 字の 0〜10 度 × 緯度 10〜18 度に重なる。近いほうの周へ寄せた位置
    // （230〜370 度）では、L 字は緯度 0〜5 度にしか無いので重ならない。
    const kinds = kindsOf([
      { id: 'e1', points: WIDE_L },
      { id: 'e2', points: band(-130, 10) },
    ]);
    expect(kinds).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });

  it('輪の並びの順が逆でも、保存の経度が 1 周ずれていても、重なりと読む', () => {
    expect(
      kindsOf([
        { id: 'e2', points: band(-130, 10) },
        { id: 'e1', points: WIDE_L },
      ]),
    ).toEqual([RING_VIOLATION.EnclavesOverlap]);
    expect(
      kindsOf([
        { id: 'e1', points: WIDE_L },
        { id: 'e2', points: band(230, 370) },
      ]),
    ).toEqual([RING_VIOLATION.EnclavesOverlap]);
    expect(
      kindsOf([
        { id: 'e1', points: WIDE_L.map(([lon, lat]): Point => [lon - 360, lat]) },
        { id: 'e2', points: band(-130, 10) },
      ]),
    ).toEqual([RING_VIOLATION.EnclavesOverlap]);
  });

  it('どの周でも重ならない飛び地は、今までどおり重なりと読まない', () => {
    // 経度 -130〜-10: L 字の西（0 度）に届かない。1 周先（230〜350 度）でも L 字の緯度 0〜5 度と離れている。
    expect(
      kindsOf([
        { id: 'e1', points: WIDE_L },
        { id: 'e2', points: band(-130, -10) },
      ]),
    ).toEqual([]);
  });

  it('1 周ずれた位置で辺を共有して接するだけの飛び地は、重なりと読まない', () => {
    // 経度 -130〜0: L 字の西の辺（経度 0、緯度 0〜20）の一部に外から接する。
    expect(
      kindsOf([
        { id: 'e1', points: WIDE_L },
        { id: 'e2', points: band(-130, 0) },
      ]),
    ).toEqual([]);
  });
});
