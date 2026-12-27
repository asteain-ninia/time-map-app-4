// 確定の関門: この操作で新しく経度の差が 180 度以上になる辺を作らない（B625・B626。技術方針 §6.8）。
// 保存形式は隣り合う頂点を短いほうで結ぶので、180 度以上の辺は保存や表示で反対回りの辺になる。

import { describe, expect, it } from 'vitest';
import { createLiveAddBinding } from './consistency-binding';
import { createEditRig, lineOf, shapesAt, type EditRig } from './fixtures-edit-rig';
import { F, Y, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { TOOL_ID } from './shell/tools';
import { applyToEnd } from '../test-support/apply-to-end';
import type { AddSnapshot } from '../domain/add/index';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';

const LONG = '経度の差が 180 度以上の辺ができる';

/** 年 `year` の地物 `id` の輪（線は列）を「番号(経度,緯度)」で。 */
function ringText(rig: EditRig, year: number, id: string): string {
  return (shapesAt(rig.root, Y(year)).get(id) ?? [])
    .map((r) => r.map((v) => `${v.id}(${String(v.lon)},${String(v.lat)})`).join(' '))
    .join(' | ');
}

describe('頂点の削除で、残った辺が 180 度以上になる形は確定しない（B625）', () => {
  it('面情報: 両隣の経度の差が 210 度の頂点は削除できない', () => {
    const v = [['a0', -100, 0], ['a1', 0, -20], ['a2', 110, 0], ['a3', 40, 50], ['a4', -40, 50]] as const;
    const rig = createEditRig([hist('A', [{ year: 0, features: [leafOf('A', v.map((x) => x[0]))], vertices: verts(v) }])]);
    const before = rig.root;
    const outcome = rig.deleteVertices('A', Y(100), ['a1']);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Aの名」の100年の形');
    expect(outcome).toContain('頂点は削除されていません');
    expect(rig.root).toBe(before);
  });

  it('線情報: 両隣の経度の差が 210 度の頂点は削除できない', () => {
    const v = [['l0', -100, 10], ['l1', 0, -20], ['l2', 110, 10]] as const;
    const rig = createEditRig([hist('L', [{ year: 0, features: [lineOf('L', v.map((x) => x[0]))], vertices: verts(v) }])]);
    const before = rig.root;
    const outcome = rig.deleteVertices('L', Y(100), ['l1']);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Lの名」');
    expect(rig.root).toBe(before);
  });

  /** A と B が境 s0-s1-s2 を共有する。s1 は境の途中の一直線上の頂点。境の幅は `east + 80` 度。 */
  const pair = (east: number): FeatureHistory[] => {
    const s = [['s0', -80, 0], ['s1', 0, 0], ['s2', east, 0]] as const;
    return [
      hist('A', [{ year: 0, features: [leafOf('A', ['s0', 's1', 's2', 'a1', 'a0'])], vertices: verts([...s, ['a1', 60, -50], ['a0', -50, -50]]) }]),
      hist('B', [{ year: 0, features: [leafOf('B', ['s0', 'b0', 'b1', 's2', 's1'])], vertices: verts([...s, ['b0', -50, 50], ['b1', 60, 50]]) }]),
    ];
  };

  it.each([90, 99])('隣と共有する一直線上の頂点: 残る辺が 180 度未満（東の端 %i 度）なら、両方の面情報から削除する', (east) => {
    const rig = createEditRig(pair(east));
    expect(rig.deleteVertices('A', Y(100), ['s1'])).toBe('committed');
    expect(ringText(rig, 100, 'A')).not.toContain('s1');
    expect(ringText(rig, 100, 'B')).not.toContain('s1');
  });

  it.each([105, 130])('隣と共有する一直線上の頂点: 残る辺が 180 度を超える（東の端 %i 度）なら削除できず、共有はそのまま', (east) => {
    const rig = createEditRig(pair(east));
    const before = rig.root;
    const outcome = rig.deleteVertices('A', Y(100), ['s1']);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('この頂点を削除すると');
    expect(rig.root).toBe(before);
    expect(ringText(rig, 100, 'A')).toContain('s1');
    expect(ringText(rig, 100, 'B')).toContain('s1');
  });

  it('隣と共有する一直線上の頂点: 残る辺がちょうど 180 度でも削除できない', () => {
    const rig = createEditRig(pair(100));
    const before = rig.root;
    expect(rig.deleteVertices('A', Y(100), ['s1'])).toContain('rejected:');
    expect(rig.root).toBe(before);
  });

  it('日付変更線をまたぐ面情報の頂点は、今までどおり削除できる', () => {
    const v = [['a0', 170, 0], ['a1', -175, -5], ['a2', -170, 0], ['a3', -170, 20], ['a4', 170, 20]] as const;
    const rig = createEditRig([hist('A', [{ year: 0, features: [leafOf('A', v.map((x) => x[0]))], vertices: verts(v) }])]);
    expect(rig.deleteVertices('A', Y(100), ['a1'])).toBe('committed');
    expect(ringText(rig, 100, 'A')).toBe('a0(170,0) a2(-170,0) a3(-170,20) a4(170,20)');
  });
});

describe('頂点や面を動かして、掴んでいない隣の辺が 180 度以上になる形は確定しない（B626）', () => {
  /** A と B が辺 s0-s1 を共有する。B は幅 170 度。 */
  const wide = (): FeatureHistory[] => [
    hist('A', [{ year: 0, features: [leafOf('A', ['a0', 's0', 's1', 'a3'])], vertices: verts([['a0', -20, 0], ['s0', 0, 0], ['s1', 0, 10], ['a3', -20, 10]]) }]),
    hist('B', [{ year: 0, features: [leafOf('B', ['s0', 'b1', 'b2', 's1'])], vertices: verts([['s0', 0, 0], ['b1', 170, 0], ['b2', 170, 10], ['s1', 0, 10]]) }]),
  ];

  it('頂点の移動: 隣の面情報の辺が 185 度になるなら確定せず、その地物の名前を表示する', () => {
    const rig = createEditRig(wide());
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([0, 0], [-15, -12]);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Bの名」の100年の形');
    expect(rig.root).toBe(before);
  });

  it('頂点の移動: 隣の面情報の辺が 179 度までなら確定する', () => {
    const rig = createEditRig(wide());
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([0, 0], [-9, -12])).toBe('committed');
    expect(ringText(rig, 100, 'B')).toContain('(-9,-12)');
    expect(issues(rig.root)).toEqual([]);
  });

  it('面の移動: 隣の面情報の辺が 200 度になるなら確定せず、重なりの解決の画面も表示しない', () => {
    const rig = createEditRig(wide());
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditMove, 'A');
    const outcome = rig.drag([-10, 5], [-40, 5]);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Bの名」の100年の形');
    expect(rig.root).toBe(before);
  });

  it('掴んだ地物の辺が長くなる移動は、今までどおり離したときに断る', () => {
    const rig = createEditRig(wide());
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'B');
    expect(rig.drag([0, 0], [-15, -12])).toBe('refused:long-drag');
    expect(rig.root).toBe(before);
  });

  it('線情報どうしの共有頂点: 隣の線情報の辺が 185 度になるなら確定しない', () => {
    const rig = createEditRig([
      hist('L', [{ year: 0, features: [lineOf('L', ['l0', 's'])], vertices: verts([['l0', -20, 10], ['s', 0, 0]]) }]),
      hist('M', [{ year: 0, features: [lineOf('M', ['s', 'm1'])], vertices: verts([['s', 0, 0], ['m1', 170, 10]]) }]),
    ]);
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'L');
    const outcome = rig.drag([0, 0], [-15, -12]);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Mの名」の100年の形');
    expect(rig.root).toBe(before);
  });

  it('より新しい年の歴史の錨の形だけが 180 度以上になるなら確定せず、その年を表示する', () => {
    // A は 0 年は幅 60 度、500 年から幅 170 度。100 年に a0 を西へ 15 度動かすと、500 年の辺 a0-e1 が 185 度になる。
    const v0 = [['a0', 0, 0], ['a1', 60, 0], ['a2', 60, 20], ['a3', 0, 20]] as const;
    const v5 = [['a0', 0, 0], ['e1', 170, 0], ['e2', 170, 20], ['a3', 0, 20]] as const;
    const rig = createEditRig([
      hist('A', [
        { year: 0, features: [leafOf('A', v0.map((x) => x[0]))], vertices: verts(v0) },
        { year: 500, features: [leafOf('A', v5.map((x) => x[0]))], vertices: verts(v5) },
      ]),
    ]);
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([0, 0], [-15, -12]);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Aの名」の500年の形');
    expect(rig.root).toBe(before);
  });

  it('吸着した先の頂点がより新しい年に遠くにあり、その年の辺が 185 度になるなら確定しない', () => {
    // A の a1 を B の b0 に吸着する。B は 500 年から西へ離れた所にあり、吸着した頂点は 500 年から b0 と一緒にそこへ動く。
    const a = [['a0', 0, 0], ['a1', 20, 0], ['a2', 20, 20], ['a3', 0, 20]] as const;
    const b0 = [['b0', 25, 0], ['b1', 60, 0], ['b2', 60, 20]] as const;
    const b5 = [['b0', -165, 0], ['b1', -100, 0], ['b2', -100, 20]] as const;
    const rig = createEditRig(
      [
        hist('A', [{ year: 0, features: [leafOf('A', a.map((x) => x[0]))], vertices: verts(a) }]),
        hist('B', [
          { year: 0, features: [leafOf('B', b0.map((x) => x[0]))], vertices: verts(b0) },
          { year: 500, features: [leafOf('B', b5.map((x) => x[0]))], vertices: verts(b5) },
        ]),
      ],
      { zoom: 6 },
    );
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([20, 0], [24.8, 0.1]);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Aの名」の500年の形');
    expect(rig.root).toBe(before);
  });

  it('吸着した先の頂点がより新しい年に遠くにあっても、その年の辺が 180 度未満なら確定する', () => {
    // 500 年の A は a0(0)・b0(-165)・a2(10) の三角形で、辺は 165 度と 175 度。
    const a = [['a0', 0, 0], ['a1', 20, 0], ['a2', 10, 20]] as const;
    const b0 = [['b0', 25, 0], ['b1', 30, -30], ['b2', 40, -30]] as const;
    const b5 = [['b0', -165, 0], ['b1', -170, -30], ['b2', -160, -30]] as const;
    const rig = createEditRig(
      [
        hist('A', [{ year: 0, features: [leafOf('A', a.map((x) => x[0]))], vertices: verts(a) }]),
        hist('B', [
          { year: 0, features: [leafOf('B', b0.map((x) => x[0]))], vertices: verts(b0) },
          { year: 500, features: [leafOf('B', b5.map((x) => x[0]))], vertices: verts(b5) },
        ]),
      ],
      { zoom: 6 },
    );
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([20, 0], [24.8, 0.1])).toBe('committed');
    expect(ringText(rig, 500, 'A')).toBe('a0(0,0) b0(-165,0) a2(10,20)');
    expect(issues(rig.root)).toEqual([]);
  });

  it('辺からの頂点の追加: 追加した頂点から隣の頂点までが 185 度になるなら確定しない', () => {
    const v = [['a0', 0, 0], ['a1', 100, 0], ['a2', 100, 40], ['a3', 0, 40]] as const;
    const rig = createEditRig([hist('A', [{ year: 0, features: [leafOf('A', v.map((x) => x[0]))], vertices: verts(v) }])]);
    const before = rig.root;
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    const outcome = rig.drag([50, 0], [-85, -10]);
    expect(outcome).toContain(LONG);
    expect(rig.root).toBe(before);
  });

  it('もとからちょうど 180 度の辺を持つ隣の面情報でも、その辺に関係ない頂点は動かせる', () => {
    const rig = createEditRig([
      hist('A', [{ year: 0, features: [leafOf('A', ['a0', 's0', 's1', 'a3'])], vertices: verts([['a0', -20, 0], ['s0', 0, 0], ['s1', 0, 10], ['a3', -20, 10]]) }]),
      hist('B', [{ year: 0, features: [leafOf('B', ['s0', 'b1', 'b2', 'b3', 's1'])], vertices: verts([['s0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['s1', 0, 10]]) }]),
    ]);
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([0, 10], [2, 12])).toBe('committed');
  });

  it('掴んだ面情報がもとからちょうど 180 度の辺を持っていても、その辺に関係ない頂点は動かせる。その辺の端を動かして長いままなら断る', () => {
    const v = [['b0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['b4', 0, 10]] as const;
    const rig = createEditRig([hist('B', [{ year: 0, features: [leafOf('B', v.map((x) => x[0]))], vertices: verts(v) }])]);
    rig.use(Y(100), TOOL_ID.EditVertex, 'B');
    expect(rig.drag([0, 10], [2, 12])).toBe('committed');
    expect(rig.drag([-10, -30], [-12, -32])).toBe('refused:long-drag');
    expect(rig.drag([-10, -30], [-8, -32])).toBe('committed');
  });

  it('もとからちょうど 180 度の辺を持つ面情報を、面ごと動かせる。その辺の両端を一緒に動かすこともできる', () => {
    const v = [['b0', 0, 0], ['b1', -10, -30], ['b2', 170, -30], ['b3', 100, 10], ['b4', 0, 10]] as const;
    const rig = createEditRig([hist('B', [{ year: 0, features: [leafOf('B', v.map((x) => x[0]))], vertices: verts(v) }])]);
    rig.use(Y(100), TOOL_ID.EditMove, 'B');
    expect(rig.drag([40, -10], [43, -8])).toBe('committed');
    expect(ringText(rig, 100, 'B')).toContain('(-7,-28)');
    rig.use(Y(100), TOOL_ID.EditVertex, 'B');
    const ids = (shapesAt(rig.root, Y(100)).get('B') ?? [])[0]!.map((p) => p.id);
    rig.selectVertices('B', [ids[1]!, ids[2]!]);
    expect(rig.drag([-7, -28], [-9, -31])).toBe('committed');
    expect(ringText(rig, 100, 'B')).toContain('(-9,-31)');
    expect(ringText(rig, 100, 'B')).toContain('(171,-31)');
  });

  it('日付変更線をまたぐ隣の面情報と共有する頂点は、今までどおり動かせる', () => {
    const rig = createEditRig(
      [
        hist('A', [{ year: 0, features: [leafOf('A', ['a0', 's0', 's1', 'a3'])], vertices: verts([['a0', 160, 0], ['s0', 175, 0], ['s1', 175, 10], ['a3', 160, 10]]) }]),
        hist('B', [{ year: 0, features: [leafOf('B', ['s0', 'b1', 'b2', 's1'])], vertices: verts([['s0', 175, 0], ['b1', -20, 0], ['b2', -20, 10], ['s1', 175, 10]]) }]),
      ],
      { centerLon: 180 },
    );
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    expect(rig.drag([175, 0], [183, -6])).toBe('committed');
    expect(ringText(rig, 100, 'B')).toContain('(-177,-6)');
    expect(issues(rig.root)).toEqual([]);
  });
});

describe('共有頂点を別の地物の頂点へ吸着させて、掴んでいない隣の両側の辺が 180 度以上になる形は確定しない（B650）', () => {
  type P = readonly [string, number, number];
  const leafHist = (id: string, shapes: ReadonlyArray<readonly [year: number, points: readonly P[]]>): FeatureHistory =>
    hist(id, shapes.map(([year, points]) => ({ year, features: [leafOf(id, points.map((p) => p[0]))], vertices: verts(points) })));
  /** N の西の 2 頂点の経度が `west` 度の三角形。d（0 度）を G と共有する。 */
  const n = (west: number): readonly P[] => [['x', west, 0], ['d', 0, 10], ['y', west, 20]];
  const G: readonly P[] = [['d', 0, 10], ['g1', 60, 0], ['g2', 60, 20]];
  const T: readonly P[] = [['t', 90, 10], ['t1', 85, 40], ['t2', 95, 40]];
  /** G の d を、T の t（90 度）のすぐ横で離して吸着させる。 */
  const snapOntoT = (rig: EditRig): string => {
    rig.use(Y(100), TOOL_ID.EditVertex, 'G');
    return rig.drag([0, 10], [89.8, 10.1]);
  };

  it('隣の面情報の両側の辺が 190 度になるなら確定せず、その地物の名前を表示する', () => {
    const rig = createEditRig([leafHist('N', [[0, n(-100)]]), leafHist('G', [[0, G]]), leafHist('T', [[0, T]])], { zoom: 6, centerLon: 45 });
    const before = rig.root;
    const outcome = snapOntoT(rig);
    expect(outcome).toContain('rejected:');
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Nの名」の100年の形');
    expect(rig.root).toBe(before);
  });

  it('吸着しない所で離したときと同じ文で断る', () => {
    const histories = [leafHist('N', [[0, n(-100)]]), leafHist('G', [[0, G]]), leafHist('T', [[0, T]])];
    const snapped = createEditRig(histories, { zoom: 6, centerLon: 45 });
    const apart = createEditRig(histories, { zoom: 6, centerLon: 45 });
    apart.use(Y(100), TOOL_ID.EditVertex, 'G');
    const plain = apart.drag([0, 10], [90, -15]);
    expect(plain).toContain(LONG);
    expect(snapOntoT(snapped)).toBe(plain);
  });

  it('どの地物も 500 年に同じ形の歴史の錨を持つときも確定しない', () => {
    const rig = createEditRig(
      [leafHist('N', [[0, n(-100)], [500, n(-100)]]), leafHist('G', [[0, G], [500, G]]), leafHist('T', [[0, T], [500, T]])],
      { zoom: 6, centerLon: 45 },
    );
    const before = rig.root;
    const outcome = snapOntoT(rig);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Nの名」');
    expect(rig.root).toBe(before);
  });

  it('500 年の歴史の錨の形だけが両側とも 190 度になるなら確定せず、その年を表示する', () => {
    // N は 0 年は西の端が西経 80 度（吸着の後の辺は 170 度）、500 年からは西経 100 度（190 度）。G と T は 500 年も同じ形。
    const thinG: readonly P[] = [['d', 0, 10], ['g1', 60, -40], ['g2', 70, -40]];
    const rig = createEditRig(
      [leafHist('N', [[0, n(-80)], [500, n(-100)]]), leafHist('G', [[0, thinG], [500, thinG]]), leafHist('T', [[0, T], [500, T]])],
      { zoom: 6, centerLon: 45 },
    );
    const before = rig.root;
    const outcome = snapOntoT(rig);
    expect(outcome).toContain(LONG);
    expect(outcome).toContain('「Nの名」の500年の形');
    expect(rig.root).toBe(before);
  });

  it('隣の面情報の両側の辺が 175 度までなら確定し、隣も吸着先の頂点を共有する', () => {
    // G は南へ細く伸びる形にして、吸着の後の N と重ならないようにする。
    const thinG: readonly P[] = [['d', 0, 10], ['g1', 60, -40], ['g2', 70, -40]];
    const rig = createEditRig([leafHist('N', [[0, n(-85)]]), leafHist('G', [[0, thinG]]), leafHist('T', [[0, T]])], { zoom: 6, centerLon: 45 });
    expect(snapOntoT(rig)).toBe('committed');
    expect(ringText(rig, 100, 'N')).toBe('x(-85,0) t(90,10) y(-85,20)');
    expect(ringText(rig, 100, 'G')).toBe('t(90,10) g1(60,-40) g2(70,-40)');
    expect(issues(rig.root)).toEqual([]);
  });
});

describe('極を囲んで世界を一周する輪の頂点を動かせる', () => {
  type P = readonly [string, number, number];
  const polar = (points: readonly P[]): EditRig => {
    const rig = createEditRig(
      [hist('R', [{ year: 0, features: [leafOf('R', points.map((p) => p[0]))], vertices: verts(points) }])],
      { zoom: 3, centerLat: 60 },
    );
    rig.use(Y(100), TOOL_ID.EditVertex, 'R');
    return rig;
  };
  const R3: readonly P[] = [['p0', -120, 70], ['p1', 0, 70], ['p2', 120, 70]];
  const R5: readonly P[] = [['p0', -150, 70], ['p1', -60, 70], ['p2', 0, 75], ['p3', 60, 70], ['p4', 150, 70]];

  it.each(R3)('3 頂点の輪（-120・0・120 度）の %s を 5 度動かせる', (_id, lon, lat) => {
    const rig = polar(R3);
    expect(rig.drag([lon, lat], [lon + 5, lat + 2])).toBe('committed');
    expect(ringText(rig, 100, 'R')).toContain(`(${String(lon + 5)},${String(lat + 2)})`);
  });

  it.each(R5)('5 頂点の輪（-150・-60・0・60・150 度）の %s を 5 度動かせる', (_id, lon, lat) => {
    const rig = polar(R5);
    expect(rig.drag([lon, lat], [lon + 5, lat + 2])).toBe('committed');
    expect(ringText(rig, 100, 'R')).toContain(`(${String(lon + 5)},${String(lat + 2)})`);
  });

  it('動かした頂点から隣までが 180 度以上になる移動は、離したときに断る', () => {
    // p1（0 度）を東へ 70 度動かすと、p0（-120 度）から 190 度になる。
    const rig = polar(R3);
    const before = rig.root;
    expect(rig.drag([0, 70], [70, 72])).toBe('refused:long-drag');
    expect(rig.root).toBe(before);
  });

  it('輪を閉じる辺が 180 度以上になる移動も、離したときに断る', () => {
    // p0（-120 度）を東へ 65 度動かすと、p2（120 度）から東回りに 185 度になる。
    const rig = polar(R3);
    const before = rig.root;
    expect(rig.drag([-120, 70], [-55, 72])).toBe('refused:long-drag');
    expect(rig.root).toBe(before);
  });
});

describe('追加で吸着した頂点が、より新しい年に吸着先と一緒に遠くへ動く形は確定しない', () => {
  /** B は 0 年は東経 25 度から東、500 年からは西経 165 度の辺り。`a2` は追加する三角形 A の 3 つ目の頂点の経度。 */
  const addTriangle = (a2: number) => {
    const b0 = [['b0', 25, 0], ['b1', 30, -30], ['b2', 40, -30]] as const;
    const b5 = [['b0', -165, 0], ['b1', -170, -30], ['b2', -160, -30]] as const;
    const root = project([
      hist('B', [
        { year: 0, features: [leafOf('B', b0.map((x) => x[0]))], vertices: verts(b0) },
        { year: 500, features: [leafOf('B', b5.map((x) => x[0]))], vertices: verts(b5) },
      ]),
    ]);
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    // A の 2 つ目の頂点は、B の b0 に吸着して共有する。
    const a = [['a0', 0, 0], ['b0', 25, 0], ['a2', a2, 20]] as const;
    const snapshot: AddSnapshot = {
      feature: leafOf('A', a.map((x) => x[0])),
      vertices: verts(a),
      sharedCandidateIds: new Map([[asVertexId('b0'), F('B')]]),
    };
    return binding.startProcess(createEditProposal(F('A'), Y(100), snapshot));
  };

  it('500 年の辺 b0-a2 が 185 度になる三角形は確定せず、その年を表示する', () => {
    const result = addTriangle(20);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain(LONG);
    expect(result.message).toContain('この形を確定しませんでした');
    expect(result.message).toContain('「Aの名」の500年の形');
  });

  it('500 年の辺が 175 度までの三角形は確定する', () => {
    expect(addTriangle(10).status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('複数の頂点を半周を超えてドラッグしても、ドラッグした向きと反対へは移動しない（B659）', () => {
  // 四角 A の西の辺の 2 頂点（a0・a3）か、東の辺の 2 頂点（a1・a2）を選んでドラッグする。W は A の西、E は A の東にある。
  const A = [['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]] as const;
  const W = [['w0', -30, -10], ['w1', -20, -10], ['w2', -20, 20], ['w3', -30, 20]] as const;
  const E = [['e0', 30, -10], ['e1', 40, -10], ['e2', 40, 20], ['e3', 30, 20]] as const;
  const withNeighbour = (side: 'west' | 'east' | 'none', selected: readonly string[]): EditRig => {
    const one = (id: string, v: ReadonlyArray<readonly [string, number, number]>): FeatureHistory =>
      hist(id, [{ year: 0, features: [leafOf(id, v.map((x) => x[0]))], vertices: verts(v) }]);
    const rig = createEditRig(
      [one('A', A), ...(side === 'west' ? [one('W', W)] : []), ...(side === 'east' ? [one('E', E)] : [])],
      { zoom: 1 },
    );
    rig.use(Y(100), TOOL_ID.EditVertex, 'A');
    rig.selectVertices('A', selected);
    return rig;
  };

  it.each(['none', 'west'] as const)('東へ 200 度のドラッグは、離したときに確定しない（隣: %s）', (side) => {
    const rig = withNeighbour(side, ['a0', 'a3']);
    const before = rig.root;
    expect(rig.drag([0, 0], [200, 1], 8)).toBe('refused:long-drag');
    expect(rig.root).toBe(before);
  });

  it.each(['none', 'east'] as const)('西へ 200 度のドラッグは、離したときに確定しない（隣: %s）', (side) => {
    const rig = withNeighbour(side, ['a1', 'a2']);
    const before = rig.root;
    expect(rig.drag([10, 0], [-190, 1], 8)).toBe('refused:long-drag');
    expect(rig.root).toBe(before);
  });

  it.each(['none', 'west'] as const)('東へ 185 度のドラッグは、東へ 185 度移動して確定する（隣: %s）', (side) => {
    // 移動した後の辺 a0-a1 は 175 度。
    const rig = withNeighbour(side, ['a0', 'a3']);
    expect(rig.drag([0, 0], [185, 1], 8)).toBe('committed');
    expect(ringText(rig, 100, 'A')).toContain('(-175,1)');
    expect(ringText(rig, 100, 'A')).toContain('(-175,11)');
  });

  it.each([179, 181, 200])('東へ %i 度のドラッグは、東の隣の手前で止まって確定する', (dLon) => {
    const rig = withNeighbour('east', ['a0', 'a3']);
    expect(rig.drag([0, 0], [dLon, 0], 8)).toBe('committed');
    const ring = (shapesAt(rig.root, Y(100)).get('A') ?? [])[0]!;
    expect(ring.map((v) => v.lon)).toEqual([30, 10, 10, 30]);
  });
});

describe('重なりの解決で削った面情報が、残した地物のより新しい年の移動に追従して 180 度以上の辺を持つ形は確定しない（B626）', () => {
  type Corner = readonly [string, number, number];
  const X = [['x0', -80, 0], ['x1', 80, 0], ['x2', 80, 10], ['x3', -80, 10]] as const;
  /** 0 年と 2000 年に形を持つ K がある所へ、1000 年に X を追加し、K を残して X を削る。 */
  const addAndTrim = (at0: readonly Corner[], at2000: readonly Corner[]) => {
    const entry = (year: number, v: readonly Corner[]) => ({ year, features: [leafOf('K', v.map((c) => c[0]))], vertices: verts(v) });
    const root = project([hist('K', [entry(0, at0), entry(2000, at2000)])]);
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
      nextRingId: () => asRingId(`nr${String((n += 1))}`),
    });
    const snapshot: AddSnapshot = { feature: leafOf('X', X.map((v) => v[0])), vertices: verts(X), sharedCandidateIds: new Map() };
    const proposal = createEditProposal(F('X'), Y(1000), snapshot);
    const pending = binding.startProcess(proposal);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`重なりが見つからない: ${pending.status}`);
    return applyToEnd(binding, proposal)(
      pending.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: F('K'), adjustFeatureId: F('X') })),
    );
  };
  const expectRefused = (result: ReturnType<typeof addAndTrim>): void => {
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.message).toContain(LONG);
    expect(result.message).toContain('この選択では確定しませんでした');
    expect(result.message).toContain('「Xの名」の2000年の形');
  };
  const K: readonly Corner[] = [['k0', 70, 0], ['k1', 90, 0], ['k2', 90, 10], ['k3', 70, 10]];
  /** K の南西の角だけが東へ移る。北西の角が残るので、2000 年にも X と重なる。 */
  const oneCorner = (to: number): readonly Corner[] => [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', 70, 10]];

  it.each([90, 99])('2000 年の辺が 180 度未満（角の移動先 %i 度）なら確定し、角に追従する', (to) => {
    const result = addAndTrim(K, oneCorner(to));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const ring = shapesAt(result.state, Y(2000)).get('X')![0]!;
    expect(ring.map((v) => [v.lon, v.lat])).toEqual([[-80, 0], [to, 0], [70, 10], [-80, 10]]);
    expect(issues(result.state)).toEqual([]);
  });

  // 140 度では、反対回りに読んだ土地が 2000 年の K と重なり、同じ解決がその年も削る。できた輪だけを見ると、世界の反対側の
  // 正しい輪に見える。
  it.each([100, 105, 120, 140])('2000 年の辺が 180 度以上（角の移動先 %i 度）なら確定せず、その年を表示する', (to) => {
    expectRefused(addAndTrim(K, oneCorner(to)));
  });

  it.each([105, 120, 140])('2000 年に両側の辺が 180 度以上になる（2 つの角の移動先 %i 度）なら確定しない', (to) => {
    const west: Corner = ['k4', 70, 5];
    expectRefused(addAndTrim([...K, west], [['k0', to, 0], ['k1', to + 10, 0], ['k2', to + 10, 10], ['k3', to, 10], west]));
  });

  it('2000 年に K が X から離れるなら、X は元の形に戻って確定する', () => {
    const result = addAndTrim(K, K.map(([id, lon, lat]) => [id, lon + 70, lat] as const));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(shapesAt(result.state, Y(2000)).get('X')![0]!.map((v) => v.lon)).toEqual([-80, 80, 80, -80]);
  });
});
