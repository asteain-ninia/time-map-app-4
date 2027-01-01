// 頂点の移動を、画面と同じ手順（押す・動かす・離す）で確かめる。
//
//   npx vitest run src/ui/vertex-drag.test.tsx

import { describe, expect, it } from 'vitest';

import { createEditRig, shapesAt, type EditRig } from './fixtures-edit-rig';
import { face, oneYear, type LonLat } from './fixtures-world-circling';
import { Y, hist, issues, leafOf, reopen, verts } from './fixtures-vanish-shape';
import { buildActiveFeatureHandlePrimitives } from './map/active-feature-handles';
import { asFeatureId } from '../domain/ids';
import { quantizeScalar } from '../domain/geometry/quantize';
import { serialize } from '../domain/persistence/serialize';
import { TOOL_ID } from './shell/tools';

/** 東の辺が斜めの面 A と、その東の辺に頂点が 1 つ載っている三角の面 B。共有する頂点は無い。 */
const A: readonly LonLat[] = [[0, 0], [10, 0], [12, 10], [0, 10]];
const B: readonly LonLat[] = [[11, 5], [20, 2], [20, 8]];
const HANDLE_PX = 3;
/** A の外で、A を囲む四角の中にある点。A との重なりを調べる範囲に入る。 */
const AWAY: LonLat = [11.6, 2];

const rigOf = (holes: readonly LonLat[] = []): EditRig => {
  const rig = createEditRig(
    [oneYear(face('A', { at: A }, holes.length === 0 ? [] : [{ at: holes }])), oneYear(face('B', { at: B }))],
    { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 },
  );
  return rig;
};
const px = (n: number): number => n / 20;
const has = (rig: EditRig, id: string, [lon, lat]: LonLat): boolean =>
  shapesAt(rig.root, Y(1000)).get(id)!.flat().some((v) => Math.hypot(v.lon - lon, v.lat - lat) < 1e-6);

describe('隣の境に載った頂点をつかみ直す（B871）', () => {
  // ハンドルは頂点から数 px の範囲で押せるので、押した点は隣の面の側にもなる。
  it.each([['隣の面の側', -HANDLE_PX], ['頂点ちょうど', 0], ['自分の側', HANDLE_PX]])('%sを押しても、隣から離れる向きに動く', (_, dx) => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    expect(rig.drag([11 + px(dx), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
  });

  it.each([[-2, 0], [-2, 2], [2, -2], [0, 0], [2, 2]])('隣の面の角に載った頂点は、ずれ (%s, %s) px の所を押しても、面から離れる向きに動く', (dx, dy) => {
    const ring = [['b0', 10, 10], ['b1', 14, 14], ['b2', 12, 15]] as const;
    for (const to of [[13, 5], [16, 9]] as const) {
      const rig = createEditRig([
        oneYear(face('A', { at: [[0, 0], [10, 0], [10, 10], [0, 10]] })),
        hist('B', [{ year: 1000, features: [leafOf('B', ring.map(([id]) => id))], vertices: verts(ring) }]),
      ], { centerLon: 10, centerLat: 10, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
      expect(rig.drag([10 + px(dx), 10 + px(dy)], to)).toBe('committed');
      expect(has(rig, 'B', to)).toBe(true);
    }
  });

  it('一緒に動かす頂点があっても同じ', () => {
    const rig = rigOf();
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    rig.selectVertices('B', ['v11/5', 'v20/2']);
    expect(rig.drag([11 - px(HANDLE_PX), 5], AWAY)).toBe('committed');
    expect(has(rig, 'B', AWAY)).toBe(true);
    expect(has(rig, 'B', [20.6, -1])).toBe(true);
  });

  it('外周に載った穴の頂点は、外周の外の側を押しても、内側へ動く', () => {
    const rig = rigOf([[0, 5], [4, 7], [4, 3]]);
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([-px(HANDLE_PX), 5], [2, 5])).toBe('committed');
    expect(has(rig, 'A', [2, 5])).toBe(true);
  });
});

describe('凹んだ角や壁に当たっても、動ける所まで滑る（B870）', () => {
  /** 上に開いたコの字の面。内側の角は (2,2) と (12,2)。 */
  const CUP: readonly LonLat[] = [[0, 0], [14, 0], [14, 10], [12, 10], [12, 2], [2, 2], [2, 10], [0, 10]];
  /** `from` に自分だけの頂点を持つ三角の面 B。CUP の角と同じ位置でも、共有しない。 */
  const own = (from: LonLat) => {
    const ring = [['b0', ...from], ['b1', 9, 6], ['b2', 6, 9]] as const;
    return hist('B', [{ year: 1000, features: [leafOf('B', ring.map(([id]) => id))], vertices: verts(ring) }]);
  };
  it.each<readonly [string, LonLat, LonLat, LonLat]>([
    ['角から、下の辺に沿って', [2, 2], [6, 1.5], [6, 2]],
    ['角から、左の辺に沿って', [2, 2], [1.5, 6], [2, 6]],
    ['角から、向かいの壁まで', [2, 2], [13, 1.5], [12, 2]],
    ['離れた所から、向かいの壁まで', [4, 4], [13, 1], [12, 2]],
  ])('%s', (_, from, to, expected) => {
    for (const steps of [1, 8]) {
      const rig = createEditRig([oneYear(face('A', { at: CUP })), own(from)], { centerLon: 7, centerLat: 5, zoom: 40, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
      rig.drag(from, to, steps);
      expect(rig.dragged!.preview.lon).toBeCloseTo(expected[0], 6);
      expect(rig.dragged!.preview.lat).toBeCloseTo(expected[1], 6);
    }
  });

  it('外周と穴が共有する頂点を、穴の中の面へ引くと、始点へ戻らず、その面の縁で止まる', () => {
    const rig = createEditRig([
      oneYear(face('A', { at: [[0, 0], [10, 0], [10, 10], [0, 10], [0, 5]] }, [{ at: [[0, 5], [8, 2], [8, 8]] }])),
      oneYear(face('C', { at: [[3, 4.5], [5, 4.5], [5, 5.5], [3, 5.5]] })),
    ], { centerLon: 4, centerLat: 5, zoom: 40, snapDistancePx: 0 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    rig.drag([0, 5], [4, 5.2]);
    expect(rig.dragged!.preview.lon).toBeCloseTo(3, 6);
    expect(rig.dragged!.preview.lat).toBeCloseTo(5.2, 6);
  });
});

describe('始点と終点の間にある面を、頂点が飛び越えない（B939）', () => {
  const PLACES: readonly (readonly [string, (p: LonLat) => LonLat, number, number])[] = [
    ['中緯度', ([x, y]) => [x, y], 10, 10],
    ['日付変更線', ([x, y]) => [x + 170 > 180 ? x - 190 : x + 170, y], 180, 10],
    ['北極の近く', ([x, y]) => [x, y + 69], 10, 79],
    ['南極の近く', ([x, y]) => [x, -y - 69], 10, -79],
  ];
  const WALL: readonly LonLat[] = [[9, 5], [11, 5], [11, 20], [9, 20]];
  describe.each(PLACES)('%s', (_, place, centerLon, centerLat) => {
    // 引く点は、画面の経度（継ぎ目で折り返さない）で渡す。
    const at = (x: number, y: number): LonLat => [centerLon - 10 + x, place([0, y])[1]];
    const rig = (moving: readonly LonLat[]): EditRig => createEditRig(
      [oneYear(face('B', { at: moving.map(place) })), oneYear(face('A', { at: WALL.map(place) }))],
      { centerLon, centerLat, zoom: 22, snapDistancePx: 0 },
    );
    const stopped = (r: EditRig): readonly number[] => [r.dragged!.preview.lon - centerLon + 10, r.dragged!.preview.lat];

    it.each([[18, 1], [18, 8], [40, 1]])('頂点を %s まで %s 回で引くと、間の面の手前で止まる', (to, steps) => {
      const r = rig([[2, 10], [9.5, 1], [10.5, 1]]);
      r.use(Y(1000), TOOL_ID.EditVertex, 'B');
      r.drag(at(2, 10), at(to, 10), steps);
      expect(stopped(r)).toEqual([9, at(0, 10)[1]]);
    });

    it.each([1, 8])('辺から引き出した頂点も、間の面の手前で止まる（%s 回）', (steps) => {
      const r = rig([[1, 8], [2, 8], [2, 12], [1, 12]]);
      r.use(Y(1000), TOOL_ID.EditVertex, 'B');
      r.drag(at(2, 10), at(18, 10), steps);
      expect(r.dragged!.target.tool).toBe('edge-add');
      expect(stopped(r)).toEqual([9, at(0, 10)[1]]);
    });

    it.each([1, 8])('一緒に動く頂点が間の面に当たると、全部がそこで止まる（%s 回）', (steps) => {
      const r = rig([[2, 1], [3, 1], [2, 10]]);
      const ids = shapesAt(r.root, Y(1000)).get('B')![0]!.map((v) => String(v.id));
      r.use(Y(1000), TOOL_ID.EditVertex, 'B');
      r.selectVertices('B', ids);
      r.drag(at(2, 1), at(18, 1), steps);
      expect(stopped(r)[0]).toBeCloseTo(9, 6);
    });
  });
});

describe('凹んだ外周の切れ込みへ、穴の頂点を引く（B870）', () => {
  it.each([['幅のある切れ込み', 1], ['目盛り 2 個ぶんの切れ込み', 0.0000002]])('%s: 向こう側へ抜けず、手前の縁に沿って滑る', (_, width) => {
    const outer: readonly LonLat[] = [[0, 0], [20, 0], [20, 20], [10 + width, 20], [10 + width, 4], [10, 4], [10, 20], [0, 20]];
    for (const steps of [1, 8]) {
      const rig = createEditRig([oneYear(face('A', { at: outer }, [{ at: [[2, 8], [6, 8], [6, 12], [2, 12]] }]))], { centerLon: 10, centerLat: 10, zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
      expect(rig.drag([6, 12], [15, 14], steps)).toBe('committed');
      expect(has(rig, 'A', [10, 14])).toBe(true);
    }
  });
});

describe('一緒に動く頂点が、面や親の切れ込みを通り抜けない（B872）', () => {
  /** 頂点をどれも共有しない三角の面 B を、全部の頂点を選んで `from` から `to` へ引く。 */
  const dragAll = (from: LonLat, to: LonLat, steps: number): EditRig => {
    const ring = [['b0', 5, 10], ['b1', 4, 5], ['b2', 6, 5]] as const;
    const rig = createEditRig([
      oneYear(face('A', { at: [[5, 10], [7, 8], [9, 10], [7, 12]] })),
      hist('B', [{ year: 1000, features: [leafOf('B', ring.map(([id]) => id))], vertices: verts(ring) }]),
    ], { centerLon: 7, centerLat: 8, zoom: 40, snapDistancePx: 0 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    rig.selectVertices('B', ring.map(([id]) => id));
    rig.drag(from, to, steps);
    return rig;
  };
  it.each([[8, 1], [8, 8], [9, 1], [9, 8]])('面の角に載った頂点は、反対の角や、その先へ出ない（x=%s まで %s 回）', (to, steps) => {
    const rig = dragAll([4, 5], [to, 5], steps);
    expect(has(rig, 'B', [5, 10])).toBe(true);
    expect(has(rig, 'B', [4, 5])).toBe(true);
  });
  it('面から離れる向きには、全部が動く', () => {
    const rig = dragAll([4, 5], [2, 5], 8);
    expect(has(rig, 'B', [3, 10])).toBe(true);
    expect(has(rig, 'B', [2, 5])).toBe(true);
  });

  it.each([1, 8])('外周の切れ込みの縁に載った穴の頂点は、向こうの縁へ出ない（%s 回）', (steps) => {
    const outer: readonly LonLat[] = [[0, 0], [20, 0], [20, 20], [10.2, 20], [10.2, 12], [11, 10], [10, 8], [9, 10], [9.8, 12], [9.8, 20], [0, 20]];
    const make = (): EditRig => {
      const rig = createEditRig([oneYear(face('P', { at: outer }, [{ at: [[9.5, 9], [8, 5], [10, 5]] }]))], { centerLon: 10, centerLat: 8, zoom: 40, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'P');
      rig.selectVertices('P', shapesAt(rig.root, Y(1000)).get('P')![1]!.map((v) => v.id));
      return rig;
    };
    const across = make();
    across.drag([8, 5], [9, 5], steps);
    expect(has(across, 'P', [9.5, 9])).toBe(true);
    const away = make();
    expect(away.drag([8, 5], [7, 5], steps)).toBe('committed');
    expect(has(away, 'P', [8.5, 9])).toBe(true);
  });
});

describe('180 度を超えて、穴の全部の頂点を一緒に引く（B984）', () => {
  const P: readonly LonLat[] = [[0, 0], [100, 0], [200, 0], [300, 0], [300, 30], [200, 30], [100, 30], [0, 30]];
  const holeAt = (x: number, y: number): readonly LonLat[] => [[x, y], [x + 2, y + 2], [x + 5, y]];
  /** 幅 300 度の面 P の穴を `from` から `to` へ引く。`west` は、地図全体を西へずらす経度。 */
  const dragHole = (from: LonLat, to: LonLat, { steps = 1, west = 0 } = {}) => {
    const moved = (points: readonly LonLat[]): LonLat[] => points.map(([x, y]) => [x - west, y]);
    const rig = createEditRig([oneYear(face('P', { at: moved(P) }, [{ at: moved(holeAt(...from)) }]))],
      { centerLon: 150 - west, centerLat: 15, zoom: 1, snapDistancePx: 0 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'P');
    rig.selectVertices('P', shapesAt(rig.root, Y(1000)).get('P')![1]!.map((v) => v.id));
    const outcome = rig.drag([from[0] - west, from[1]], [to[0] - west, to[1]], steps);
    const lon = (x: number): number => ((((x - west) + 180) % 360) + 360) % 360 - 180;
    const at = shapesAt(rig.root, Y(1000)).get('P')!.flat();
    return { outcome, reached: holeAt(...to).every(([x, y]) => at.some((v) => Math.hypot(v.lon - lon(x), v.lat - y) < 5e-8)) };
  };
  it.each([179, 180, 181, 200, 250].flatMap((d) => [[d, 1], [d, 8]]))('東へも西へも、%s 度先まで動いて確定する（%s 回）', (d, steps) => {
    for (const west of [0, 100, 720]) {
      expect(dragHole([10, 10], [10 + d, 10], { steps, west })).toEqual({ outcome: 'committed', reached: true });
      expect(dragHole([280, 10], [280 - d, 10], { steps, west })).toEqual({ outcome: 'committed', reached: true });
    }
  });
  it('親の外までは出ない', () => {
    expect(dragHole([10, 10], [297, 10]).reached).toBe(false);
  });
});

describe('斜めの辺の上に確定した頂点を、その中心を押して引き直す（B938）', () => {
  const H: readonly LonLat[] = [[8.2, 9.6], [11.6, 3.8], [9.4, 4.2]];
  const to: LonLat = [13.6, 10.8];
  const inParent = () => [oneYear(face('B', { at: [[14, -18], [38, 14], [22, 26], [10, 10], [-6, 22], [-18, 6]] }, [{ at: H }]))];
  const besideFace = () => [oneYear(face('A', { at: [[10, 10], [22, 26], [6, 38], [-6, 22]] })), oneYear(face('B', { at: H }))];
  const rigFor = (world: () => ReturnType<typeof inParent>): EditRig => {
    const rig = createEditRig(world(), { centerLon: 11, centerLat: 9, zoom: 20, snapDistancePx: 0 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
    return rig;
  };
  describe.each([['親の凹んだ角', inParent], ['隣の面の角', besideFace]] as const)('%s', (_, world) => {
    it.each([1, 8])('止まった所から同じ目標へ引き直すと、目標まで動く（%s 回）', (steps) => {
      const rig = rigFor(world);
      rig.drag(H[0]!, to, steps);
      const at = rig.dragged!.preview;
      expect(has(rig, 'B', to)).toBe(false);
      if (!has(rig, 'B', to)) expect(rig.drag([at.lon, at.lat], to, steps)).toBe('committed');
      expect(has(rig, 'B', to)).toBe(true);
    });

    it('一緒に動く頂点が斜めの辺の上にあっても、離れる向きには全部が動く', () => {
      const rig = rigFor(world);
      rig.drag(H[0]!, to, 1);
      const ids = shapesAt(rig.root, Y(1000)).get('B')!.at(-1)!.map((v) => v.id);
      rig.selectVertices('B', ids);
      expect(rig.drag(H[1]!, [H[1]![0] + 1.92, H[1]![1] - 1.44])).toBe('committed');
      expect(has(rig, 'B', [H[1]![0] + 1.92, H[1]![1] - 1.44])).toBe(true);
    });
  });

  // 引いた線が、角 (10,10) か (0,0) をちょうど通る。1 回目は角か辺で止まり、次の引きで届く。
  it.each<readonly [string, readonly LonLat[] | null, readonly LonLat[], LonLat]>([
    ['親の凹んだ角', null, [[8.66, 8.88], [11.6, 3.8], [9.4, 4.2]], [12.68, 12.24]],
    ['隣の面の下の角', [[0, 0], [12, 16], [-4, 28], [-16, 12]], [[-2.68, -0.24], [1.6, -6.2], [-0.6, -5.8]], [2.68, 0.24]],
    ['隣の面の横の角', [[0, 0], [16, -12], [28, 4], [12, 16]], [[0, 2.5], [-6.2, -1.6], [-5.8, 0.6]], [0, -2.5]],
  ])('%sをかすめて止まった頂点も、同じ目標へ引き直すと届く', (_, beside, ring, goal) => {
    for (const steps of [1, 8]) {
      const world = beside === null
        ? [oneYear(face('B', { at: [[14, -18], [38, 14], [22, 26], [10, 10], [-6, 22], [-18, 6]] }, [{ at: ring }]))]
        : [oneYear(face('A', { at: beside })), oneYear(face('B', { at: ring }))];
      const rig = createEditRig(world, { centerLon: ring[0]![0], centerLat: ring[0]![1], zoom: 20, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
      rig.drag(ring[0]!, goal, steps);
      const { lon, lat } = rig.dragged!.preview;
      rig.drag([lon, lat], goal, steps);
      expect(has(rig, 'B', goal)).toBe(true);
    }
  });
});

describe('目盛り 1〜2 個ぶんの細い斜めの面へ、頂点を引く（B870）', () => {
  it.each([
    ['幅が約 1.5 目盛り', [[-1, 4], [1, -4], [1, -3.9999994], [-1, 4.0000006]], [[-0.0018229, 0.0113458], [-0.0068229, 0.0713458], [0.0031771, 0.0313458]], [-0.010566, 0.0338307], 4],
    ['幅が 1 目盛り未満', [[-1, 3], [1, -3], [1, -2.9999998], [-1, 3.0000002]], [[0.0000475, 0.0074454], [-0.0049525, 0.0624454], [0.0050475, 0.0324454]], [-0.0033349, 0.0055859], 3],
  ] as const)('%sでも、反対側へ突き抜けない', (_, strip, moved, to, slope) => {
    for (const steps of [1, 8]) {
      const rig = createEditRig([oneYear(face('A', { at: strip })), oneYear(face('B', { at: moved }))], { zoom: 10000, snapDistancePx: 0 });
      rig.use(Y(1000), TOOL_ID.EditVertex, 'B');
      rig.drag(moved[0], to, steps);
      // A の手前の辺は、傾き -slope で、切片は A の最後の角から決まる。頂点は、いつもその上か手前にある。
      const cells = ([lon, lat]: LonLat): number => Math.round(lat * 1e7) + slope * Math.round(lon * 1e7);
      const wall = cells(strip[3]);
      expect(cells([rig.dragged!.preview.lon, rig.dragged!.preview.lat])).toBeGreaterThanOrEqual(wall);
      for (const v of shapesAt(rig.root, Y(1000)).get('B')![0]!) expect(cells([v.lon, v.lat])).toBeGreaterThanOrEqual(wall);
      expect(rig.dragged!.preview.lon, '止まらずに、境に沿って滑る').toBeLessThan(moved[0][0] - 0.001);
    }
  });
});

describe('共有頂点を、隣の面が持つ別の頂点の所へ引く（B483）', () => {
  it('同じ輪に同じ頂点を 2 度並べず、吸着しないで確定する', () => {
    // s は 2 つの面が共有する。t は東の面だけが持つ。
    const rig = createEditRig([
      hist('W', [{ year: 1000, features: [leafOf('W', ['a', 's', 'b'])], vertices: verts([['a', 0, 0], ['s', 10, 0], ['b', 5, 10]]) }]),
      hist('E', [{ year: 1000, features: [leafOf('E', ['s', 't', 'c'])], vertices: verts([['s', 10, 0], ['t', 14, 1], ['c', 14, 10]]) }]),
    ], { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 15 });
    rig.use(Y(1000), TOOL_ID.EditVertex, 'W');
    expect(rig.drag([10, 0], [13.7, 1])).toBe('committed');
    expect(rig.dragged!.snap).toBeNull();
    const idsOf = (id: string): string[] => shapesAt(rig.root, Y(1000)).get(id)![0]!.map((v) => v.id);
    expect(new Set(idsOf('E')).size).toBe(3);
    expect(idsOf('E')).toContain('t');
    expect(idsOf('W')).not.toContain('t');
    expect(idsOf('W').filter((v) => idsOf('E').includes(v))).toHaveLength(1);
  });
});

/** 種から 0 以上 1 未満の数を順に出す。 */
function randomOf(seed: number): () => number {
  let s = (seed * 7919 + 13) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('でたらめに頂点を引く', () => {
  const DISPLAY = { globalDepth: 0, focus: { originId: null, depth: 0, emphasize: false } } as const;
  const text = (rig: EditRig): string => JSON.stringify(serialize(rig.root));
  const cycle = (points: readonly { readonly lon: number; readonly lat: number }[]): string => {
    const keys = points.map((p) => `${String(p.lon)},${String(p.lat)}`);
    return keys.map((_, i) => [...keys.slice(i), ...keys.slice(0, i)].join(' ')).sort()[0]!;
  };

  it('見えていた形で確定し、古い年は変わらず、取り消しで戻り、押した所で固まらない', () => {
    let committed = 0, stuck = 0;
    for (let seed = 0; seed < 60; seed += 1) {
      const random = randomOf(seed);
      const at = (i: number, j: number) =>
        [`g${String(i)}${String(j)}`, quantizeScalar(i * 4 + random() * 1.6), quantizeScalar(j * 4 + random() * 1.6)] as const;
      const grid = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => at(i, j)));
      const faces = [0, 1, 2].flatMap((i) => [0, 1, 2].filter(() => random() < 0.75).map((j) => {
        const ring = [grid[i]![j]!, grid[i + 1]![j]!, grid[i + 1]![j + 1]!, grid[i]![j + 1]!];
        return hist(`F${String(i)}${String(j)}`, [{ year: 1000, features: [leafOf(`F${String(i)}${String(j)}`, ring.map(([id]) => id))], vertices: verts(ring) }]);
      }));
      const rig = createEditRig(faces, { centerLon: 6, centerLat: 6, zoom: 30, snapDistancePx: seed % 2 === 0 ? 0 : 15 });
      for (let n = 0; n < 5; n += 1) {
        const year = random() < 0.5 ? 1000 : 1100;
        const shapes = [...shapesAt(rig.root, Y(year))];
        const [id, rings] = shapes[Math.floor(random() * shapes.length)]!;
        const v = rings[0]![Math.floor(random() * rings[0]!.length)]!;
        // 頂点の印から数 px ずれた所を押す。
        const from = [v.lon + (random() - 0.5) * 0.2, v.lat + (random() - 0.5) * 0.2] as const;
        const to = [from[0] + (random() - 0.5) * 6, from[1] + (random() - 0.5) * 6] as const;
        if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.4) continue;
        const before = rig.root, was = text(rig), old = JSON.stringify([...shapesAt(before, Y(1000))]);
        const active = random() < 0.3 ? null : id;
        rig.use(Y(year), TOOL_ID.EditVertex, active);
        const outcome = rig.drag(from, to);
        const session = rig.dragged!;
        const where = `種 ${String(seed)} の ${String(n + 1)} 手目 ${String(session.target.featureId)}`;
        if (session.preview.lon === session.start.lon && session.preview.lat === session.start.lat) stuck += 1;
        if (outcome !== 'committed') {
          expect(rig.root, where).toBe(before);
          continue;
        }
        committed += 1;
        const seen = buildActiveFeatureHandlePrimitives(before, Y(year), active === null ? null : asFeatureId(active), DISPLAY, session)
          .flatMap((p) => (p.kind === 'line' ? [cycle(p.points.slice(0, -1))] : []));
        expect(seen, where).toEqual([cycle(shapesAt(rig.root, Y(year)).get(String(session.target.featureId))![0]!)]);
        if (year > 1000) expect(JSON.stringify([...shapesAt(rig.root, Y(1000))]), where).toBe(old);
        expect(issues(rig.root), where).toEqual([]);
        expect(JSON.stringify(serialize(reopen(rig.root))), where).toBe(text(rig));
        const command = rig.commands[rig.commands.length - 1]!;
        expect(JSON.stringify(serialize(command.undo(rig.root).state)), where).toBe(was);
      }
    }
    expect(stuck).toBe(0);
    expect(committed).toBeGreaterThan(100);
  });
});
