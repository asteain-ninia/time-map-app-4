// U24 受け入れ基準6 / 7 — edge slide（FR-28 / FR-89、教訓5.38）。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  constrainSetSlide,
  constrainSlide,
  type BoundaryEdge,
  type CandidateTerminal,
  type ParentContainment,
} from './slide';
import { coord } from './fixtures';
import { pointInCells, pointInPolygon, POINT_LOCATION } from '../geometry/predicates';
import { QUANTIZE_SCALE, quantizeCoordinate, toCellCoordinates } from '../geometry/quantize';
import type { GeoPolygon } from '../geometry/types';
import { coordinatesEqual, type WorldCoordinate } from '../coordinate';

/**
 * 目盛りの整数で厳密な内側かを見る。度で見ると、斜めの辺にちょうど乗った点も内側と判定することがある。
 */
const strictlyInsideInCells = (p: WorldCoordinate, polygon: GeoPolygon): boolean =>
  pointInCells(toCellCoordinates([p])[0]!, polygon.map(toCellCoordinates)) === POINT_LOCATION.Inside;

const SQUARE: GeoPolygon = [[coord(0, 0), coord(4, 0), coord(4, 4), coord(0, 4)]];

const SQUARE_EDGES: BoundaryEdge[] = [
  { featureId: 'T', edgeKey: 'r:0', a: coord(0, 0), b: coord(4, 0) },
  { featureId: 'T', edgeKey: 'r:1', a: coord(4, 0), b: coord(4, 4) },
  { featureId: 'T', edgeKey: 'r:2', a: coord(4, 4), b: coord(0, 4) },
  { featureId: 'T', edgeKey: 'r:3', a: coord(0, 4), b: coord(0, 0) },
];

const SQUARE_CAND: CandidateTerminal = { featureId: 'T', polygon: SQUARE };

describe('constrainSlide — no collision (受け入れ基準8 軽量 passthrough)', () => {
  it('passes the target through unchanged when nothing is contacted', () => {
    const r = constrainSlide({
      start: coord(-5, 2),
      target: coord(-3, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(false);
    expect(r.boundaries).toHaveLength(0);
    expect(r.position).toEqual({ lon: -3, lat: 2 });
  });
});

describe('constrainSlide — detection by segment crossing, not target inclusion (受け入れ基準7)', () => {
  it('detects a crossing when the START→TARGET segment crosses an edge', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(2, 2), // target is INSIDE the square
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    expect(r.position.lon).toBeLessThanOrEqual(0.0001);
  });

  it('尖り飛び越し: a fast move whose target lands back OUTSIDE still cannot pass through', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(6, 2), // both endpoints outside, segment passes through interior
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.position.lon).toBeLessThan(4);
  });
});

// 菱形の角は軸上にあり、水平な引きは左右の角 (0,2)・(4,2) をちょうど通る。辺はすべて斜めなので、
// 角では 2 辺に共有頂点でだけ触れる（Endpoint で Proper にならない）。
const DIAMOND: GeoPolygon = [[coord(2, 0), coord(4, 2), coord(2, 4), coord(0, 2)]];
const DIAMOND_EDGES: BoundaryEdge[] = [
  { featureId: 'D', edgeKey: 'r:0', a: coord(2, 0), b: coord(4, 2) },
  { featureId: 'D', edgeKey: 'r:1', a: coord(4, 2), b: coord(2, 4) },
  { featureId: 'D', edgeKey: 'r:2', a: coord(2, 4), b: coord(0, 2) },
  { featureId: 'D', edgeKey: 'r:3', a: coord(0, 2), b: coord(2, 0) },
];
const DIAMOND_CAND: CandidateTerminal = { featureId: 'D', polygon: DIAMOND };

describe('constrainSlide — 尖り飛び越し through a convex VERTEX (受け入れ基準6 / FR-28)', () => {
  it('tunnel-through: a sweep whose target lands back OUTSIDE cannot pass through a tip', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(5, 2),
      edges: DIAMOND_EDGES,
      candidates: [DIAMOND_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    expect(r.position.lon).toBeLessThan(5);
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  it('target-inside: a sweep toward an interior point through a tip is constrained', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(2, 2), // centre of the diamond (interior), path enters via left tip
      edges: DIAMOND_EDGES,
      candidates: [DIAMOND_CAND],
    });
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  // 斜めの辺では、辺に沿う滑りが辺の直線へ投影され、共有する凸の頂点の先で内側へ戻ることがある。
  // 軸に平行な辺では出ない形で、この 3 件は 40000 回の引きの再現である。
  it.each([
    { start: coord(1.8745, -0.9784), target: coord(2.1761, 2.7848) },
    { start: coord(-1.0746, 6.5471), target: coord(2.272, -0.2547) },
    { start: coord(4.8237, -0.0648), target: coord(-1.407, 6.2188) },
  ])('oblique entry never leaves the vertex strictly inside (start=$start)', ({ start, target }) => {
    expect(strictlyInsideInCells(start, DIAMOND)).toBe(false);
    const r = constrainSlide({ start, target, edges: DIAMOND_EDGES, candidates: [DIAMOND_CAND] });
    expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
  });

  it('property: a randomized oblique move from outside is never left strictly inside', () => {
    fc.assert(
      fc.property(
        // 菱形の外から始めるため、広い範囲から引いて内側に落ちた始点は除く
        // （菱形は |lon-2|+|lat-2| <= 2）。
        fc.record({
          sx: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(!strictlyInsideInCells(start, DIAMOND));
          const target = coord(tx, ty);
          const r = constrainSlide({
            start,
            target,
            edges: DIAMOND_EDGES,
            candidates: [DIAMOND_CAND],
          });
          // The committed final position must never be strictly inside (FR-28 / FR-89).
          expect(strictlyInsideInCells(r.position, DIAMOND)).toBe(false);
        },
      ),
      { numRuns: 5000 },
    );
  });
});

describe('constrainSlide — tangential response (受け入れ基準6)', () => {
  it('drops the normal component and keeps tangential motion along the edge', () => {
    const r = constrainSlide({
      start: coord(-0.001, 1),
      target: coord(2, 3), // +2 lon (normal, into square), +2 lat (tangential, up)
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.position.lon).toBeLessThanOrEqual(0.01);
    expect(r.position.lat).toBeGreaterThan(1);
  });
});

describe('constrainSlide — existing contact t=0 (受け入れ基準7, 教訓5.38)', () => {
  it('does NOT re-stop a move that starts already touching; allows tangential motion', () => {
    const r = constrainSlide({
      start: coord(0, 1),
      target: coord(1, 3), // +1 lon (into square, normal) +2 lat (along edge)
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    // 既存の接触は止め直さず、滑っている境界を報せる（教訓5.38）。
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    expect(r.position.lat).toBeGreaterThan(1);
    expect(r.position.lon).toBeLessThanOrEqual(0.01);
  });
});

// 逆向きの収まり: 穴・飛び地の頂点は親の外周を越えない（受け入れ基準6 第4項 / FR-89）。
// 親は、穴が開いた領地／飛び地が入っている穴である。

const PARENT_POLY: GeoPolygon = [[coord(0, 0), coord(10, 0), coord(10, 10), coord(0, 10)]];
const PARENT_EDGES: BoundaryEdge[] = [
  { featureId: 'SELF', edgeKey: 'p:0', a: coord(0, 0), b: coord(10, 0) },
  { featureId: 'SELF', edgeKey: 'p:1', a: coord(10, 0), b: coord(10, 10) },
  { featureId: 'SELF', edgeKey: 'p:2', a: coord(10, 10), b: coord(0, 10) },
  { featureId: 'SELF', edgeKey: 'p:3', a: coord(0, 10), b: coord(0, 0) },
];
const PARENT_CONTAINMENT: ParentContainment = {
  featureId: 'SELF',
  polygon: PARENT_POLY,
  edges: PARENT_EDGES,
};

describe('constrainSlide — 穴/飛び地頂点は親外周を横切らない (受け入れ基準6 第4項 / FR-89, U07述語)', () => {
  it('passthrough: a move that stays inside the parent is unconstrained', () => {
    const r = constrainSlide({
      start: coord(5, 5),
      target: coord(6, 7),
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(false);
    expect(r.position).toEqual({ lon: 6, lat: 7 });
  });

  it('constrains a move that would EXIT the parent outer boundary (right edge)', () => {
    const r = constrainSlide({
      start: coord(8, 5),
      target: coord(13, 5),
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    // 境界の上は、内側でも外でもなく収まっている扱い。
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
    expect(pointInPolygonOutside(r.position)).toBe(false);
  });

  it('in→in: a straight path that stays inside the parent is accepted', () => {
    // 始点も目的地も中、直線も親の中だけを通るので、目的地がそのまま採用される。
    const r = constrainSlide({
      start: coord(9, 1),
      target: coord(9, 9),
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(false);
    expect(r.position).toEqual({ lon: 9, lat: 9 });
  });

  it('尖り飛び越し inverse: 凹んだ親では始点も目的地も中でも途中だけ外へ出る引きが外で止まらない', () => {
    // L 字の親。右上（lon > 4 かつ lat > 4）が欠けで、親の外。
    const lPoly: GeoPolygon = [
      [coord(0, 0), coord(10, 0), coord(10, 4), coord(4, 4), coord(4, 10), coord(0, 10)],
    ];
    const ring = lPoly[0]!;
    const lContainment: ParentContainment = {
      featureId: 'SELF',
      polygon: lPoly,
      edges: ring.map((a, i) => ({
        featureId: 'SELF',
        edgeKey: `p:${i}`,
        a,
        b: ring[(i + 1) % ring.length]!,
      })),
    };
    const start = coord(8, 2);
    const target = coord(2, 8);
    // 始点・目的地は中、直線の中点 (5, 5) は欠けの中（親の外）。
    expect(strictlyInsideInCells(start, lPoly)).toBe(true);
    expect(strictlyInsideInCells(target, lPoly)).toBe(true);
    expect(
      pointInCells(toCellCoordinates([coord(5, 5)])[0]!, lPoly.map(toCellCoordinates)),
    ).toBe(POINT_LOCATION.Outside);
    const r = constrainSlide({
      start,
      target,
      edges: [],
      candidates: [],
      containment: lContainment,
    });
    // 終点が親の外にならず、途中で当たって止まったこと（collided）を見る。
    expect(r.collided).toBe(true);
    expect(
      pointInCells(toCellCoordinates([r.position])[0]!, lPoly.map(toCellCoordinates)),
    ).not.toBe(POINT_LOCATION.Outside);
  });

  it('tangential slide along the parent boundary when pushed straight out', () => {
    const r = constrainSlide({
      start: coord(9.999, 3),
      target: coord(12, 6), // +lon exits (dropped), +lat tangential (kept)
      edges: [],
      candidates: [],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.collided).toBe(true);
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
    expect(r.position.lat).toBeGreaterThan(3);
    expect(r.position.lon).toBeLessThanOrEqual(10.0001);
  });

  it('property: a hole vertex starting inside the parent is never left outside it', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.5, max: 9.5, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.5, max: 9.5, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: [],
            candidates: [],
            containment: PARENT_CONTAINMENT,
          });
          // The committed position must never be strictly outside the parent (FR-89).
          expect(pointInPolygonOutside(r.position)).toBe(false);
        },
      ),
      { numRuns: 5000 },
    );
  });
});

function pointInPolygonOutside(p: { lon: number; lat: number }): boolean {
  // Strictly outside the parent square [0,10]^2 (boundary counts as contained).
  return p.lon < -0.0001 || p.lon > 10.0001 || p.lat < -0.0001 || p.lat > 10.0001;
}

// 親の中に別の末端地物がある場合（受け入れ基準6 / FR-28 / FR-89）。収まりの処理を別の末端地物の
// 処理の後に実行すると、頂点をその中へ配置してしまうことがある。OTHER は親の中の lon[7,10] ×
// lat[4,7]。
const OTHER_POLY: GeoPolygon = [[coord(7, 4), coord(10, 4), coord(10, 7), coord(7, 7)]];
const OTHER_EDGES: BoundaryEdge[] = [
  { featureId: 'OTHER', edgeKey: 'o:0', a: coord(7, 4), b: coord(10, 4) },
  { featureId: 'OTHER', edgeKey: 'o:1', a: coord(10, 4), b: coord(10, 7) },
  { featureId: 'OTHER', edgeKey: 'o:2', a: coord(10, 7), b: coord(7, 7) },
  { featureId: 'OTHER', edgeKey: 'o:3', a: coord(7, 7), b: coord(7, 4) },
];
const OTHER_CAND: CandidateTerminal = { featureId: 'OTHER', polygon: OTHER_POLY };

describe('constrainSlide — containment must not seat the vertex inside another terminal (U24 blocker / FR-28 / FR-89)', () => {
  it('exact fuzz CEX: denormal target on the parent boundary does not teleport into OTHER', () => {
    // 記録された反例。目的地の経度は非正規化数 (-5e-324) で、親の外と判定されるのに辺をきちんと
    // 横切らない。かすめた場合の代替処理が始点にいちばん近い辺（右辺）に沿って滑らせると、頂点が
    // OTHER の中へ移る。
    const r = constrainSlide({
      start: coord(9.773494169154299, 0.2265058308457011),
      target: coord(-5e-324, 6.17847495),
      edges: OTHER_EDGES,
      candidates: [OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
    expect(pointInPolygonOutside(r.position)).toBe(false);
  });

  it('property: a contained vertex is never relocated strictly inside another terminal', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -5, max: 15, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, OTHER_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: OTHER_EDGES,
            candidates: [OTHER_CAND],
            containment: PARENT_CONTAINMENT,
          });
          // 両方を見る（受け入れ基準6 第4項 + 末端地物同士が重ならない）。
          expect(pointInPolygonOutside(r.position)).toBe(false);
          expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
        },
      ),
      { numRuns: 20000 },
    );
  });
});

// 収まりの処理は最後に走るので、その最後の代わりも両方の条件を満たすこと
// （受け入れ基準6 第4項 + 末端地物同士が重ならない / FR-28 / FR-89）。
//
// 収まりの処理へ渡る `preContainmentPos` は別の末端地物の条件を満たすが、親の外に
// あることがある。親の外へ戻す代わりだけ条件を確かめ直し、別の末端地物の中へ入った
// ときの代わりを確かめ直さないと、親の外の `preContainmentPos` がそのまま確定する。
// 確定するのは [収まりの結果, preContainmentPos, 始点] のうち両方を満たす最初のもの。
//
// 目的地を親の遠く外まで引くのは、`preContainmentPos` が実際に親の外になる形を
// 作るため。図形は軸に平行な OTHER のままにして、代わりの順序だけを見る。
describe('constrainSlide — containment FINAL fallback commits a position safe on BOTH invariants (bughunt2 ordering asymmetry / FR-28 / FR-89)', () => {
  it('a contained vertex dragged far out past the parent boundary, alongside an inside terminal, stays inside the parent', () => {
    // 目的地は親の右辺の遠く外で OTHER の緯度の範囲にあるので、別の末端地物の処理の
    // 結果は親の外になる。収まりの処理はそれを確定させずに引き戻すこと。
    const r = constrainSlide({
      start: coord(9.5, 1), // inside the parent, BELOW the OTHER terminal (lat<4)
      target: coord(40, 5.5), // far outside the parent (lon ≫ 10), at OTHER's lat band
      edges: OTHER_EDGES,
      candidates: [OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(pointInPolygonOutside(r.position)).toBe(false);
    expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
  });

  it('property: with targets reaching far outside the parent, the commit is NEVER outside the parent NOR inside the other terminal', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          // 目的地は親の両側の遠く外まで引く。代替処理の元位置（preContainmentPos）自体が親の
          // 外になる形を繰り返し作るため。
          tx: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, OTHER_POLY));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: OTHER_EDGES,
            candidates: [OTHER_CAND],
            containment: PARENT_CONTAINMENT,
          });
          expect(pointInPolygonOutside(r.position)).toBe(false);
          expect(strictlyInsideInCells(r.position, OTHER_POLY)).toBe(false);
        },
      ),
      { numRuns: 30000 },
    );
  });
});

// 代わりが始点へ戻す（動かない）ときは、滑っていないと報せる（受け入れ基準6・7 /
// 教訓5.18）。収まりの処理が、後で捨てる滑りの `collided`/`boundaries` を残すと、
// 動いていない頂点が乗っていない辺を光らせてしまう。始点へ戻す枝では
// 「collided/boundaries があるなら始点から動いている」を守る。
//
// OTHER は親の右辺 (lon=10) をまたぐ lon[9,11] × lat[4,7]。右辺を上へ滑ると OTHER に
// 入り、`preContainmentPos` は親の外にあるので、どちらも採れず始点へ戻る。
const STRADDLE_OTHER_POLY: GeoPolygon = [[coord(9, 4), coord(11, 4), coord(11, 7), coord(9, 7)]];
const STRADDLE_OTHER_EDGES: BoundaryEdge[] = [
  { featureId: 'OTHER', edgeKey: 'so:0', a: coord(9, 4), b: coord(11, 4) },
  { featureId: 'OTHER', edgeKey: 'so:1', a: coord(11, 4), b: coord(11, 7) },
  { featureId: 'OTHER', edgeKey: 'so:2', a: coord(11, 7), b: coord(9, 7) },
  { featureId: 'OTHER', edgeKey: 'so:3', a: coord(9, 7), b: coord(9, 4) },
];
const STRADDLE_OTHER_CAND: CandidateTerminal = { featureId: 'OTHER', polygon: STRADDLE_OTHER_POLY };

describe('constrainSlide — a fallback that pins the vertex at start reports NO slide (bughunt2 boundary/collided consistency / 教訓5.18)', () => {
  it('exact CEX: rollback to start commits collided=false and empty boundaries (not a phantom highlight)', () => {
    // 始点は親の右の辺の上で、OTHER の下の辺の延長上（下の辺と同じ緯度）。右上へ引くと、OTHER の下の辺に沿って親の外へ滑る。
    // 親の側では右の辺を上へ滑ると OTHER に入るので、どちらも採れず始点に戻る。
    const start = coord(10, 4);
    const r = constrainSlide({
      start,
      target: coord(12, 5),
      edges: STRADDLE_OTHER_EDGES,
      candidates: [STRADDLE_OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.position).toEqual({ lon: 10, lat: 4 });
    expect(r.boundaries).toEqual([]);
    expect(r.collided).toBe(false);
  });

  it('途中に障害物が無いまま親の角へ向かう引きは、角まで届く（計算の端数で始点へ戻さない。B870）', () => {
    const r = constrainSlide({
      start: coord(0.2, 0.2),
      target: coord(40, 40),
      edges: STRADDLE_OTHER_EDGES,
      candidates: [STRADDLE_OTHER_CAND],
      containment: PARENT_CONTAINMENT,
    });
    expect(r.position).toEqual({ lon: 10, lat: 10 });
  });

  it('property: whenever the commit equals the unchanged start, collided=false and boundaries is empty', () => {
    const checkIfPinned = (start: WorldCoordinate, target: WorldCoordinate): boolean => {
      const r = constrainSlide({
        start, target, edges: STRADDLE_OTHER_EDGES,
        candidates: [STRADDLE_OTHER_CAND], containment: PARENT_CONTAINMENT,
      });
      if (!coordinatesEqual(r.position, quantizeCoordinate(start))) return false;
      expect(r.collided).toBe(false);
      expect(r.boundaries).toEqual([]);
      return true;
    };
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: 0.2, max: 9.8, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -30, max: 40, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(strictlyInsideInCells(start, PARENT_POLY));
          fc.pre(!strictlyInsideInCells(start, STRADDLE_OTHER_POLY));
          checkIfPinned(start, coord(tx, ty));
        },
      ),
      { numRuns: 30000 },
    );
    // 自由な引き方では一度も戻らないことがある。OTHER の左辺の外 1/4 目盛りから直角に
    // 押す引き方も試す。丸めた始点に留まり、上の確認を通ったことまで各回で確かめる。
    for (let tenth = 41; tenth <= 69; tenth += 1) {
      const y = tenth / 10;
      expect(checkIfPinned(coord(9 - 0.25 / QUANTIZE_SCALE, y), coord(9.5, y))).toBe(true);
    }
  });
});

// 複数の候補（受け入れ基準6 / FR-28）。隣り合う 2 つの正方形は lon=4 の境界を共有し、A の右辺を滑る
// 頂点が B の中で確定してはならない。
const SQUARE_B: GeoPolygon = [[coord(4, 0), coord(8, 0), coord(8, 4), coord(4, 4)]];
const SQUARE_B_EDGES: BoundaryEdge[] = [
  { featureId: 'B', edgeKey: 'b:0', a: coord(4, 0), b: coord(8, 0) },
  { featureId: 'B', edgeKey: 'b:1', a: coord(8, 0), b: coord(8, 4) },
  { featureId: 'B', edgeKey: 'b:2', a: coord(8, 4), b: coord(4, 4) },
  { featureId: 'B', edgeKey: 'b:3', a: coord(4, 4), b: coord(4, 0) },
];
const SQUARE_B_CAND: CandidateTerminal = { featureId: 'B', polygon: SQUARE_B };

describe('constrainSlide — multi-candidate (受け入れ基準6 / FR-28)', () => {
  it('a slide along candidate A is never committed strictly inside candidate B', () => {
    fc.assert(
      fc.property(
        fc.record({
          sx: fc.double({ min: -3, max: 11, noNaN: true, noDefaultInfinity: true }),
          sy: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
          tx: fc.double({ min: -3, max: 11, noNaN: true, noDefaultInfinity: true }),
          ty: fc.double({ min: -3, max: 7, noNaN: true, noDefaultInfinity: true }),
        }),
        ({ sx, sy, tx, ty }) => {
          const start = coord(sx, sy);
          fc.pre(!strictlyInsideInCells(start, SQUARE));
          fc.pre(!strictlyInsideInCells(start, SQUARE_B));
          const r = constrainSlide({
            start,
            target: coord(tx, ty),
            edges: [...SQUARE_EDGES, ...SQUARE_B_EDGES],
            candidates: [SQUARE_CAND, SQUARE_B_CAND],
          });
          expect(strictlyInsideInCells(r.position, SQUARE)).toBe(false);
          expect(strictlyInsideInCells(r.position, SQUARE_B)).toBe(false);
        },
      ),
      { numRuns: 20000 },
    );
  });
});

// 短い境界の辺: EPS の単位の取り違え（受け入れ基準6 / FR-28）。退化の判定は二乗した大きさ
// （`dot(v,v)`）と比べるので、閾値は長さの許容誤差 EPS の二乗 (=1e-18) でなければならない。EPS
// そのもの (=1e-9) と比べると、sqrt(1e-9)=3.16e-5 度（約 3.5 m）より短い辺や移動が退化とみなされ、
// 辺に沿う成分が {0,0} になって小さい末端地物を通り抜ける。座標は 1e-7 の格子に丸められるので、1e-5
// 度の辺は実在する境界である。
const TINY = 1e-5; // 10× above the quantize grid (1e-7), 3× below sqrt(EPS) (3.16e-5)
const TINY_SQUARE: GeoPolygon = [
  [coord(0, 0), coord(TINY, 0), coord(TINY, TINY), coord(0, TINY)],
];
const TINY_SQUARE_EDGES: BoundaryEdge[] = [
  { featureId: 'TS', edgeKey: 't:0', a: coord(0, 0), b: coord(TINY, 0) },
  { featureId: 'TS', edgeKey: 't:1', a: coord(TINY, 0), b: coord(TINY, TINY) },
  { featureId: 'TS', edgeKey: 't:2', a: coord(TINY, TINY), b: coord(0, TINY) },
  { featureId: 'TS', edgeKey: 't:3', a: coord(0, TINY), b: coord(0, 0) },
];
const TINY_SQUARE_CAND: CandidateTerminal = { featureId: 'TS', polygon: TINY_SQUARE };

describe('constrainSlide — short boundary edges still constrain (EPS² unit regression / FR-28)', () => {
  it('a penetrating move across a ~1e-5 deg edge is redirected, not passed through', () => {
    // 辺の長さの二乗は TINY² = 1e-10 で、EPS (1e-9) と比べると退化とみなされ、辺に沿う
    // 成分が {0,0} になる。すると滑りとして拘束されず、最後の確認で始点へ戻る。
    const mid = TINY / 2;
    const r = constrainSlide({
      start: coord(-TINY, mid),
      target: coord(mid, mid),
      edges: TINY_SQUARE_EDGES,
      candidates: [TINY_SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(r.boundaries.length).toBeGreaterThan(0);
    expect(strictlyInsideInCells(r.position, TINY_SQUARE)).toBe(false);
  });

  it('a diagonal move into a short edge keeps a NON-ZERO tangential slide', () => {
    // 左辺へ斜めに押す。辺に沿う成分まで落とすと頂点は上へ滑らないので、緯度が増えることも
    // 確認する。
    const r = constrainSlide({
      start: coord(-TINY * 0.001, TINY * 0.25),
      target: coord(TINY * 0.5, TINY * 0.75), // +lon into square, +lat along left edge
      edges: TINY_SQUARE_EDGES,
      candidates: [TINY_SQUARE_CAND],
    });
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, TINY_SQUARE)).toBe(false);
    expect(r.position.lat).toBeGreaterThan(TINY * 0.25);
  });
});

describe('constrainSlide — boundary identity for highlight (受け入れ基準6)', () => {
  it('outputs the contacted boundary edge id so the render layer can highlight', () => {
    const r = constrainSlide({
      start: coord(-1, 2),
      target: coord(1, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.boundaries[0]).toMatchObject({ featureId: 'T' });
    expect(typeof r.boundaries[0]!.edgeKey).toBe('string');
  });
});

describe('constrainSlide — 始点が候補の境界のほんの内側のとき（バグ狩り 2026-11-08 の 2 回目 1-7）', () => {
  // 隣と共有する辺に頂点を足す引き。押した点は丸めで隣の面のわずかに内側と判定される。
  // 目的地が外なら、離れる向きの引きは消えない。
  const JUST_INSIDE = coord(0.0000001, 2);

  it('隣から離れる向きなら、そのまま動ける', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(-3, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position).toEqual({ lon: -3, lat: 2 });
    expect(r.collided).toBe(false);
  });

  it('隣の中へ向かう引きは、今までどおり境界に沿う成分だけが残る', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(3, 3),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeLessThan(0.001); // 隣の中（経度 0 より東）へは入らない
  });

  it('離れる向きに見えても、その面を突き抜けて向こう側へ出る引きは止める', () => {
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(6, 2),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('反対側の辺の上（境界）や頂点を目的地にしても、隣を突き抜けない（GPT の審査 1）', () => {
    for (const t of [coord(4, 2), coord(4, 4)]) {
      const r = constrainSlide({ start: JUST_INSIDE, target: t, edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
      expect(r.position.lon).toBeLessThan(0.001);
    }
  });

  it('出発した側の辺の上の目的地は通す（隣から離れる側の境界に沿って動く）', () => {
    const r = constrainSlide({ start: JUST_INSIDE, target: coord(0, 3), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position).toEqual({ lon: 0, lat: 3 });
  });

  it('薄い隣（幅が丸めと同じ）では、反対側の辺を乗っている辺として外さない（GPT の審査 2）', () => {
    const THIN: GeoPolygon = [[coord(0, 0), coord(0.0000002, 0), coord(0.0000002, 4), coord(0, 4)]];
    const thinEdges: BoundaryEdge[] = [
      { featureId: 'T', edgeKey: 'r:0', a: coord(0, 0), b: coord(0.0000002, 0) },
      { featureId: 'T', edgeKey: 'r:1', a: coord(0.0000002, 0), b: coord(0.0000002, 4) },
      { featureId: 'T', edgeKey: 'r:2', a: coord(0.0000002, 4), b: coord(0, 4) },
      { featureId: 'T', edgeKey: 'r:3', a: coord(0, 4), b: coord(0, 0) },
    ];
    const r = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(0.01, 2),
      edges: thinEdges,
      candidates: [{ featureId: 'T', polygon: THIN }],
    });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('既存の頂点のドラッグ（角のすぐ内側から外へ）は、これまでどおり自由には動かさない', () => {
    const r = constrainSlide({
      start: coord(0.0000001, 0.0000001),
      target: coord(-3, -3),
      edges: SQUARE_EDGES,
      candidates: [SQUARE_CAND],
    });
    expect(r.position).not.toEqual({ lon: -3, lat: -3 });
  });

  it('離れる向きでも、ほかの面の辺をまたぐなら止める', () => {
    const OTHER_EDGE: BoundaryEdge = { featureId: 'U', edgeKey: 'r:0', a: coord(-2, -5), b: coord(-2, 5) };
    const r = constrainSlide({
      start: JUST_INSIDE,
      target: coord(-3, 2),
      edges: [...SQUARE_EDGES, OTHER_EDGE],
      candidates: [SQUARE_CAND],
    });
    expect(r.position.lon).toBeGreaterThan(-2);
  });
});

/** 線分 a→b を細かく分けて、どの点も候補の厳密な内側にないことを確認する（下書きが隣を横切って見えないこと）。 */
function legStaysOutside(a: { lon: number; lat: number }, b: { lon: number; lat: number }, polygons: readonly GeoPolygon[]): boolean {
  for (let i = 0; i <= 64; i += 1) {
    const k = i / 64;
    const p = { lon: a.lon + (b.lon - a.lon) * k, lat: a.lat + (b.lat - a.lat) * k };
    if (polygons.some((poly) => strictlyInsideInCells(p, poly))) return false;
  }
  return true;
}

describe('constrainSlide — 始点が隣の境界の上で、線分が隣の中を通る形（B163）', () => {
  // 交差の検出は始点での接触（t≈0）を除外するので、境界上から内側へ向かう線分の入口は見つからない。
  // 出口が別の辺なら出口を入口と誤認してそこまで進み、出口も境界上や頂点なら素通りしていた。
  it('左辺の上から反対側の辺の上へ: 面を横切らない（素通りしていた形）', () => {
    const r = constrainSlide({ start: coord(0, 2), target: coord(4, 2), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
    expect(legStaysOutside(coord(0, 2), r.position, [SQUARE])).toBe(true);
  });

  it('左辺の上から面の向こう側へ: 出口の辺まで進まない', () => {
    const r = constrainSlide({ start: coord(0, 2), target: coord(6, 2), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
  });

  it('左辺の上から斜めに上辺を抜ける引き: 面の中へ入らず、左辺に沿う成分だけが残る', () => {
    const r = constrainSlide({ start: coord(0, 1), target: coord(1, 7), edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
    expect(r.position.lon).toBeLessThan(0.001);
    expect(legStaysOutside(coord(0, 1), r.position, [SQUARE])).toBe(true);
  });

  it('辺に沿う滑りの途中にある別の面 U は横切らない（終点だけを見ていた形）', () => {
    const U: GeoPolygon = [[coord(-1, 5), coord(1, 5), coord(1, 7), coord(-1, 7)]];
    const uEdges: BoundaryEdge[] = [
      { featureId: 'U', edgeKey: 'u:0', a: coord(-1, 5), b: coord(1, 5) },
      { featureId: 'U', edgeKey: 'u:1', a: coord(1, 5), b: coord(1, 7) },
      { featureId: 'U', edgeKey: 'u:2', a: coord(1, 7), b: coord(-1, 7) },
      { featureId: 'U', edgeKey: 'u:3', a: coord(-1, 7), b: coord(-1, 5) },
    ];
    const cands = [SQUARE_CAND, { featureId: 'U', polygon: U }];
    // 丸めで T のほんの内側に読まれた始点（既存の接触の枝）から、T の左辺に沿って上へ滑る。
    const fromInside = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(1, 8),
      edges: [...SQUARE_EDGES, ...uEdges],
      candidates: cands,
    });
    expect(fromInside.position.lat).toBeLessThanOrEqual(5);
    expect(legStaysOutside(coord(0.0000001, 2), fromInside.position, [U])).toBe(true);
    const fromBoundary = constrainSlide({
      start: coord(0, 2),
      target: coord(1, 8),
      edges: [...SQUARE_EDGES, ...uEdges],
      candidates: cands,
    });
    expect(fromBoundary.position.lat).toBeLessThanOrEqual(5);
    expect(legStaysOutside(coord(0, 2), fromBoundary.position, [SQUARE, U])).toBe(true);
  });

  it('同じ地物の別の片（飛び地）も、辺に沿う滑りの途中で横切らない（GPT の審査 1）', () => {
    // 片 A = T の本体 [0,4]²、片 B = 同じ地物 T の飛び地 [-1,1]×[8,9]。候補は片ごとに別の物。
    const B: GeoPolygon = [[coord(-1, 8), coord(1, 8), coord(1, 9), coord(-1, 9)]];
    const bEdges: BoundaryEdge[] = [
      { featureId: 'T', edgeKey: 'b:0', a: coord(-1, 8), b: coord(1, 8) },
      { featureId: 'T', edgeKey: 'b:1', a: coord(1, 8), b: coord(1, 9) },
      { featureId: 'T', edgeKey: 'b:2', a: coord(1, 9), b: coord(-1, 9) },
      { featureId: 'T', edgeKey: 'b:3', a: coord(-1, 9), b: coord(-1, 8) },
    ];
    const r = constrainSlide({
      start: coord(0.0000001, 2),
      target: coord(1, 12),
      edges: [...SQUARE_EDGES, ...bEdges],
      candidates: [SQUARE_CAND, { featureId: 'T', polygon: B }],
    });
    expect(r.position.lat).toBeLessThanOrEqual(8);
    expect(legStaysOutside(coord(0.0000001, 2), r.position, [B])).toBe(true);
  });

  it('性質: 始点が T の周の上なら、始点から結果までの線分は T の中を通らない', () => {
    // T の周上の点（辺の番号と、辺上の割合）。拘束処理は始点を丸めて判定するので、丸める前の
    // 始点から線分を刻むと、拘束処理が扱っていない点を参照することになる。
    const onPerimeter = fc
      .tuple(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 0, max: 1000 }))
      .map(([i, k]) => {
        const e = SQUARE_EDGES[i]!;
        return coord(e.a.lon + ((e.b.lon - e.a.lon) * k) / 1000, e.a.lat + ((e.b.lat - e.a.lat) * k) / 1000);
      });
    const anyTarget = fc.record({
      lon: fc.double({ min: -6, max: 10, noNaN: true }),
      lat: fc.double({ min: -6, max: 10, noNaN: true }),
    });
    fc.assert(
      fc.property(onPerimeter, anyTarget, (start, target) => {
        const r = constrainSlide({ start, target, edges: SQUARE_EDGES, candidates: [SQUARE_CAND] });
        expect(strictlyInsideInCells(r.position, SQUARE)).toBe(false);
        expect(legStaysOutside(start, r.position, [SQUARE])).toBe(true);
      }),
      { numRuns: 300, seed: fcSeed(163) },
    );
  });

  it('始点から格子 1 つの距離にある頂点を通る入口は、長い引きでも始点でのふれあいとして外さない', () => {
    // 始点での接触を線分の長さに対する比で除外すると、180 度引く 1 コマでは格子 1 つ強の距離までの
    // 頂点が除外され、三角形を通り抜けて出口の辺で止まる。
    const tri: GeoPolygon = [[coord(1e-7, 0), coord(2e-7, -1e-7), coord(2e-7, 1e-7)]];
    const ring = tri[0]!;
    const triEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'V',
      edgeKey: `v:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const start = coord(0, 0);
    const r = constrainSlide({ start, target: coord(180, 0), edges: triEdges, candidates: [{ featureId: 'V', polygon: tri }] });
    // 入口の頂点 (1e-7,0) で止まり、それに隣接する辺に沿って外側を滑る。
    expect(r.collided).toBe(true);
    expect(['v:0', 'v:2']).toContain(r.boundaries[0]?.edgeKey);
    expect(r.position).not.toEqual({ lon: 2e-7, lat: 0 });
    expect(strictlyInsideInCells(r.position, tri)).toBe(false);
  });

  it('目的地から格子 1 つ手前にある頂点を通る入口も、目的地でのふれあいとして外さない（鏡像）', () => {
    // 目的地 (180,0) は三角形の向こうの辺の上で、その格子 1 つ手前に先の頂点がある。比で判定すると
    // 先の頂点が目的地での接触として除外され、最後の格子 1 つ分だけ三角形の中を通る。先の頂点の
    // 両脇の辺は縦に長くして、滑りが丸めで目的地へ戻らない形にする。
    const tri: GeoPolygon = [[coord(180 - 1e-7, 0), coord(180, -1e-6), coord(180, 1e-6)]];
    const ring = tri[0]!;
    const triEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'V',
      edgeKey: `v:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({ start: coord(0, 0), target: coord(180, 0), edges: triEdges, candidates: [{ featureId: 'V', polygon: tri }] });
    expect(r.collided).toBe(true);
    expect(['v:0', 'v:2']).toContain(r.boundaries[0]?.edgeKey);
    expect(r.position).toEqual({ lon: 180 - 1e-7, lat: 0 });
  });

  it('2 周目の始点が凹んだ角から格子 1 つ以内に来る短い引き: 止まる位置は角（GPT の審査の候補 1）', () => {
    // 座標は格子 h の倍数。最初の接触位置は左の辺の上 (-0.28h, 0) で、次の水平移動は
    // 凹んだ角 V=(0,0) を始点から格子 1 つ以内で通る。短い引きでは角で止まる。
    const h = 1e-7;
    const pts: readonly [number, number][] = [[-2, 0], [0, 0], [-1, -10], [0, -1], [1, 9], [-2, 9]];
    const poly: GeoPolygon = [pts.map(([x, y]) => coord(x * h, y * h))];
    const ring = poly[0]!;
    const polyEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'C',
      edgeKey: `c:${i}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({
      start: coord(-1 * h, -5 * h),
      target: coord(91 * h, 639 * h),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(r.position).toEqual({ lon: 0, lat: 0 });
    expect(strictlyInsideInCells(r.position, poly)).toBe(false);
  });

  it('2 周目の始点が角から格子の半分以内に来る短い引き: 角を外して辺に沿って面の内側を先の頂点まで進まない（GPT の審査の候補 2）', () => {
    // 座標は格子 h の倍数。最初の接触後の始点は角 V=(0,0) から約 0.28h の位置にある。端とみなす
    // 距離を格子の半分にすると V が除外され、辺 V→(129,1) のすぐ内側を格子 129 個分通ってしまう。
    // 短い引きでは端とみなす距離を比率のまま小さく保つ。穴は、最初の滑りの先を面の外にするために
    // 置いてある。
    const h = 1e-7;
    const rings: readonly (readonly [number, number])[][] = [
      [[-128, -1], [0, 0], [129, 1], [169, 2], [600, 0], [-128, 100]],
      [[300, 2], [400, 6], [400, 5]],
    ];
    const poly: GeoPolygon = rings.map((ring) => ring.map(([x, y]) => coord(x * h, y * h)));
    const polyEdges: BoundaryEdge[] = poly.flatMap((ring, ri) =>
      ring.map((a, i) => ({ featureId: 'C', edgeKey: `${String(ri)}:${String(i)}`, a, b: ring[(i + 1) % ring.length]! })),
    );
    const r = constrainSlide({
      start: coord(-1 * h, -5 * h),
      target: coord(299 * h, 2095 * h),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(r.position).toEqual({ lon: 315 * h, lat: h });
    for (let k = 0; k <= 315; k += 1) {
      expect(strictlyInsideInCells(coord(k * h, (k / 315) * h), poly)).toBe(false);
    }
  });
});

describe('constrainSlide — ほぼ平行な辺に沿って滑る引き（交点の分母が 0 に丸まる形）', () => {
  it('凹んだ角から辺 (2,1.3)→(0,4) に沿って滑っても例外にならず、面の内側へ入らない', () => {
    // 2 周目の線分が辺 (2,1.3)→(0,4) とほぼ平行のまま交わる。
    const ring = [coord(0, 0), coord(4, 0), coord(4, 4), coord(2, 1.3), coord(0, 4)];
    const poly: GeoPolygon = [ring];
    const polyEdges: BoundaryEdge[] = ring.map((a, i) => ({
      featureId: 'C',
      edgeKey: `0:${String(i)}`,
      a,
      b: ring[(i + 1) % ring.length]!,
    }));
    const r = constrainSlide({
      start: coord(2.0000007, 1.300001),
      target: coord(0, 3.2996327500000002),
      edges: polyEdges,
      candidates: [{ featureId: 'C', polygon: poly }],
    });
    expect(Number.isFinite(r.position.lon)).toBe(true);
    expect(Number.isFinite(r.position.lat)).toBe(true);
    expect(r.collided).toBe(true);
    expect(strictlyInsideInCells(r.position, poly)).toBe(false);
    // 始点へ戻るのではなく、辺 (2,1.3)→(0,4) に沿って、目的地をその辺へ下ろした点まで進む。
    expect(r.boundaries.map((b) => b.edgeKey)).toContain('0:3');
    expect(r.position).toEqual({ lon: 0.3349852, lat: 3.54777 });
  });
});

describe('constrainSlide — 斜めの辺に沿って滑る（FR-28 / FR-89、B870）', () => {
  // 軸に平行でない四角。辺の上の点は座標の目盛りに乗らないので、丸めるとおよそ半分が内側へ落ちる。
  const V = [coord(1.5192272, 7.8207137), coord(6.0160277, 8.3640957), coord(5.1200805, 11.9136434), coord(1.1459237, 12.774761)];
  const edges: BoundaryEdge[] = V.map((a, i) => ({ featureId: 'T', edgeKey: `r:${String(i)}`, a, b: V[(i + 1) % V.length]! }));
  const cases = [...Array(400).keys()].map((n) => {
    const at = (k: number): number => ((n + 1) * k) % 1;
    return { u: at(0.618034), v: at(0.414214), w: at(0.732051), z: at(0.236068) };
  });
  // 左の辺の直線の上で、引いた先にいちばん近い点。
  const along = (p: { lon: number; lat: number }): { lon: number; lat: number } => {
    const a = V[3]!, b = V[0]!;
    const x = b.lon - a.lon, y = b.lat - a.lat;
    const t = ((p.lon - a.lon) * x + (p.lat - a.lat) * y) / (x * x + y * y);
    return { lon: a.lon + t * x, lat: a.lat + t * y };
  };
  const gap = (p: { lon: number; lat: number }, q: { lon: number; lat: number }): number => Math.hypot(p.lon - q.lon, p.lat - q.lat);

  it('外から隣の中へ引くと、毎回、引いた先に近い辺の上まで滑る', () => {
    const stopped = cases.filter(({ u, v, w, z }) => {
      const target = coord(1.6 + w * 2, 9.5 + z * 1.5);
      const r = constrainSlide({ start: coord(-1 - u, 9 + v * 2.5), target, edges, candidates: [{ featureId: 'T', polygon: [V] }] });
      expect(strictlyInsideInCells(r.position, [V])).toBe(false);
      return gap(r.position, along(target)) > 3e-7;
    });
    expect(stopped).toEqual([]);
  });

  it('穴や飛び地の頂点を親の外へ引いても、毎回、親の辺の上まで滑る', () => {
    const containment: ParentContainment = { featureId: 'T', polygon: [V], edges };
    const stopped = cases.filter(({ u, v, w, z }) => {
      const target = coord(-1 - w, 9.5 + z * 1.5);
      const r = constrainSlide({ start: coord(2.5 + u, 9.5 + v), target, edges: [], candidates: [], containment });
      expect(pointInPolygon(r.position, [V])).not.toBe(POINT_LOCATION.Outside);
      return gap(r.position, along(target)) > 3e-7;
    });
    expect(stopped).toEqual([]);
  });
});

describe('長くて細い斜めの面を突き抜けない（B870）', () => {
  // 幅 0.3〜3 目盛りの帯へ、片側から引く。どちら側かは製品の関数を使わず、目盛りの整数の外積で
  // 判定する。
  type Cell = readonly [number, number];
  const CELLS = 1e7;
  const at = ([x, y]: Cell) => coord(x / CELLS, y / CELLS);
  const cellOf = (p: { lon: number; lat: number }): Cell => [Math.round(p.lon * CELLS), Math.round(p.lat * CELLS)];
  const cross = (a: Cell, b: Cell, p: Cell): bigint =>
    (BigInt(b[0]) - BigInt(a[0])) * (BigInt(p[1]) - BigInt(a[1])) - (BigInt(b[1]) - BigInt(a[1])) * (BigInt(p[0]) - BigInt(a[0]));

  it.each([
    ['中緯度', 0, 0],
    ['日付変更線', 180, 10],
    ['北極の近く', 20, 88],
    ['南極の近く', 20, -88],
  ])('%s: 他の面・親の穴・一緒に動く頂点のどれでも、反対側へ出ない', (_, lon, lat) => {
    let seed = 0x136542;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const o: Cell = [lon * CELLS, lat * CELLS];
    let tried = 0, slid = 0;
    const through: string[] = [];
    while (tried < 400) {
      const angle = random() * Math.PI, u = [Math.cos(angle), Math.sin(angle)] as const;
      const d: Cell = [Math.round(u[0] * 1.4e7), Math.round(u[1] * 1.4e7)];
      const w: Cell = [Math.round((random() - 0.5) * 8), Math.round((random() - 0.5) * 8)];
      const width = Math.abs(d[0] * w[1] - d[1] * w[0]) / Math.hypot(...d);
      if (width < 0.3 || width > 3) continue;
      const nearA: Cell = [o[0] - d[0], o[1] - d[1]], nearB: Cell = [o[0] + d[0], o[1] + d[1]];
      const farA: Cell = [nearA[0] + w[0], nearA[1] + w[1]], farB: Cell = [nearB[0] + w[0], nearB[1] + w[1]];
      const inward = cross(nearA, nearB, farA) > 0n ? 1n : -1n;
      const n = [u[1] * Number(inward), -u[0] * Number(inward)] as const; // 帯から手前へ離れる向き
      const point = (along: number, off: number): Cell =>
        [Math.round(o[0] + u[0] * along + n[0] * off), Math.round(o[1] + u[1] * along + n[1] * off)];
      const reach = random() < 0.5 ? 300 : 300000;
      const start = point((random() - 0.5) * reach, 1 + random() * reach * 0.3);
      const target = point((random() - 0.5) * reach * 4, -8 - random() * reach);
      if (cross(nearA, nearB, start) * inward >= 0n) continue;
      tried += 1;
      const strip = [nearA, nearB, farB, farA].map(at);
      const box = ([[-4e7, -4e7], [4e7, -4e7], [4e7, 1.9e7], [-4e7, 1.9e7]] as const).map(([x, y]) => at([o[0] + x, Math.max(-9e8, o[1] + y)]));
      const walls = (id: string, ring: typeof strip): BoundaryEdge[] =>
        ring.map((a, i) => ({ featureId: id, edgeKey: `${id}:${String(i)}`, a, b: ring[(i + 1) % ring.length]! }));
      const other = { edges: walls('A', strip), candidates: [{ featureId: 'A', polygon: [strip] }] };
      const hole = {
        edges: [], candidates: [],
        containment: { featureId: 'P', polygon: [box, strip], edges: [...walls('O', box), ...walls('A', strip)] },
      };
      const parents = { ...hole, containment: { ...hole.containment, additional: [] } };
      const shifted = (to: Cell): Cell => {
        const r = constrainSetSlide({
          start: coord(0, 0), primaryFrom: coord(0, 0), target: at([to[0] - start[0], to[1] - start[1]]), edges: [], candidates: [],
          companions: [{ vertexId: 'v', from: at(start), ...other }],
        });
        return cellOf({ lon: at(start).lon + r.delta.dLon, lat: at(start).lat + r.delta.dLat });
      };
      const beyond = (p: Cell): boolean => cross(farA, farB, p) * inward >= 0n;
      for (const [name, blocked] of [['他の面', other], ['親の穴', hole], ['親が複数', parents]] as const) {
        let from = start;
        for (let i = 1; i <= 8; i += 1) {
          const to: Cell = [Math.round(start[0] + ((target[0] - start[0]) * i) / 8), Math.round(start[1] + ((target[1] - start[1]) * i) / 8)];
          const fixed = cellOf(constrainSlide({ start: at(start), target: at(to), ...blocked }).position);
          from = cellOf(constrainSlide({ start: at(from), target: at(to), ...blocked }).position);
          if (beyond(fixed) || beyond(from)) through.push(`${name} ${String(tried)}`);
          if (i === 8 && Math.abs((fixed[0] - to[0]) * u[0] + (fixed[1] - to[1]) * u[1]) <= 3) slid += 1;
        }
      }
      if (beyond(shifted(target))) through.push(`一緒に動く頂点 ${String(tried)}`);
    }
    expect(through).toEqual([]);
    expect(slid).toBe(tried * 3);
  });
});

describe('斜めの辺にちょうど載った点から引く（B938・B872）', () => {
  type Cell = readonly [number, number];
  const at = ([x, y]: Cell): WorldCoordinate => ({ lon: x / 1e7, lat: y / 1e7 });
  const cellOf = (p: WorldCoordinate): Cell => [Math.round(p.lon * 1e7), Math.round(p.lat * 1e7)];
  const wallsOf = (id: string, ring: readonly Cell[]): BoundaryEdge[] =>
    ring.map((a, i) => ({ featureId: id, edgeKey: `${id}:${String(i)}`, a: at(a), b: at(ring[(i + 1) % ring.length]!) }));
  const obstacles = (ring: readonly Cell[]) => {
    const [x, y] = ring[0]!, far = 9e7;
    const box: Cell[] = [[x - far, y - far], [x + far, y - far], [x + far, y + far], [x - far, y + far]];
    const hole = { featureId: 'P', polygon: [box.map(at), ring.map(at)], edges: [...wallsOf('O', box), ...wallsOf('A', ring)] };
    return [
      ['隣の面', { edges: wallsOf('A', ring), candidates: [{ featureId: 'A', polygon: [ring.map(at)] }] }],
      ['親の穴', { edges: [], candidates: [], containment: hole }],
    ] as const;
  };
  const ends = (from: Cell, to: Cell, around: ReturnType<typeof obstacles>[number][1]): readonly Cell[] => {
    const set = constrainSetSlide({
      start: coord(0, 0), primaryFrom: coord(0, 0), target: at([to[0] - from[0], to[1] - from[1]]), edges: [], candidates: [],
      companions: [{ vertexId: 'v', from: at(from), ...around }],
    });
    return [
      cellOf(constrainSlide({ start: at(from), target: at(to), ...around }).position),
      cellOf({ lon: at(from).lon + set.delta.dLon, lat: at(from).lat + set.delta.dLat }),
    ];
  };

  // 輪・始点・面の中を通る先・面から離れる先。始点はどれも、輪の斜めの辺にちょうど載る。
  it.each<readonly [readonly Cell[], Cell, Cell, Cell]>([
    [[[58871489, 113246721], [64871489, 131246721], [52871489, 131246721]], [56871489, 119246721], [62871489, 125246721], [50871489, 115246721]],
    [[[13304545, 195730346], [43304545, 180730346], [43304545, 185730346]], [31304545, 189730346], [22304545, 186730346], [33304545, 197730346]],
    [[[200000000, 800000000], [199999972, 800000035], [200000007, 799999986]], [200000005, 799999990], [199999992, 800000007], [200000030, 799999990]],
  ])('%j の %j から', (ring, from, across, away) => {
    for (const [name, around] of obstacles(ring)) {
      const crossed = ends(from, across, around);
      for (const end of crossed) expect([name, end]).not.toEqual([name, across]);
      expect([name, crossed[1]]).toEqual([name, from]);
      expect([name, ...ends(from, away, around)]).toEqual([name, away, away]);
    }
  });
});
