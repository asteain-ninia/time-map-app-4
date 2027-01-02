// 世界を一周する輪を持つ面（技術方針 §6.27）の確定: 正しい輪は通し、壊れた輪と、計算できない重なり・直轄領は断る。
// 計算できる重なりの解決は `world-circling-overlap.test.tsx`。
// 画面と同じ束ねで確定する。
//
//   npx vitest run src/ui/world-circling-gate.test.tsx

import { describe, expect, it, vi } from 'vitest';

import { createBasicAttributes } from '../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { createLeafFeature, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../domain/ring';
import type { Vertex } from '../domain/vertex';

import { createLiveAddBinding, createLiveEditBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { VanishApp, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import * as liveLookup from './live-lookup';
import { featuresAt } from './live-lookup';
import { editRejectionMessage, longEdgeViolationsIntroduced, RING_BREAK, RING_HIERARCHY_GATE_KIND } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { worldCirclingViolationsIntroduced } from './world-circling-gate';

type Points = readonly (readonly [string, number, number])[];
const circlingLeaf = (id: string, points: Points, side: PoleSide = 'north', opts: Parameters<typeof leafOf>[2] = {}): LeafFeature =>
  withLeafShape(leafOf(id, points.map(([v]) => v), opts),
    createShape([createTerritoryRing(asRingId(`r-${id}`), points.map(([v]) => asVertexId(v)), undefined, side)]));
const CAP: Points = [['a0', 0, 60], ['a1', 120, 60], ['a2', -120, 60]];
const boxOf = (p: string, west: number, south: number, east: number, north: number): Points =>
  [[`${p}0`, west, south], [`${p}1`, east, south], [`${p}2`, east, north], [`${p}3`, west, north]];
const plain = (id: string, points: Points, opts: Parameters<typeof leafOf>[2] = {}): LeafFeature =>
  leafOf(id, points.map(([v]) => v), opts);
const one = (feature: LeafFeature, points: Points, year = 1000): FeatureHistory =>
  hist(String(feature.id), [{ year, features: [feature], vertices: verts(points) }]);

let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
  nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
});
const outcome = (result: ProcessResult<DomainRoot>): string =>
  result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : result.status;
const add = (root: DomainRoot, feature: LeafFeature, points: Points): string =>
  outcome(createLiveAddBinding(access(root)).startProcess(createEditProposal(feature.id, Y(1000), {
    feature, vertices: verts(points), sharedCandidateIds: new Map(),
  })));
const edit = (root: DomainRoot, feature: LeafFeature, vertices: Vertex[], year = 1000): string =>
  outcome(createLiveEditBinding(access(root), UI_COMMAND_LABEL.Edit).startProcess(
    createEditProposal(feature.id, Y(year), { feature, vertices }),
  ));

const cap = circlingLeaf('A', CAP);

describe('一周の輪の形', () => {
  it('正しい一周の輪は、点の数によらず追加と移動が確定する', () => {
    expect(add(project([]), cap, CAP)).toBe(PROCESS_STATUS.Committed);
    const point: Points = [['p0', 30, 60]];
    expect(add(project([]), circlingLeaf('P', point), point)).toBe(PROCESS_STATUS.Committed);
    for (const lon of [100, -160]) {
      expect(edit(project([one(circlingLeaf('P', point), point)]), circlingLeaf('P', point), verts([['p0', lon, 50]])))
        .toBe(PROCESS_STATUS.Committed);
    }
    const moved: Points = [['a0', 0, 65], ['a1', 120, 60], ['a2', -120, 60]];
    expect(edit(project([one(cap, CAP)]), cap, verts(moved))).toBe(PROCESS_STATUS.Committed);
  });

  it('頂点を東西へ動かす・辺へ足す・輪の全部を回す編集を、長い辺と読まない', () => {
    const root = project([one(cap, CAP)]);
    const east = (lon: number, by: number): number => ((lon + by + 540) % 360) - 180;
    const tryShape = (points: Points): string => edit(root, circlingLeaf('A', points), verts(points));
    CAP.forEach((_, i) => {
      for (const by of [-59, 59]) {
        expect(tryShape(CAP.map((p, j) => (j === i ? [p[0], east(p[1], by), 58] : p)))).toBe(PROCESS_STATUS.Committed);
      }
    });
    for (const by of [30, 170]) expect(tryShape(CAP.map(([id, lon, lat]) => [id, east(lon, by), lat]))).toBe(PROCESS_STATUS.Committed);
    ([[60, 1], [180, 2], [-60, 3]] as const).forEach(([lon, at]) => {
      expect(tryShape([...CAP.slice(0, at), ['n', lon, 62], ...CAP.slice(at)])).toBe(PROCESS_STATUS.Committed);
    });
  });

  it('確定した一周の輪は、保存の前の確認と開き直しで何も言われない', () => {
    const under: Points = [['a0', 0, 60], ['b1', 0, 40], ['b2', 120, 40], ['a1', 120, 60]];
    const inN = { parent: 'N' };
    for (const root of [
      project([one(cap, CAP), one(plain('B', under), under)]),
      project([hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
        one(circlingLeaf('A', CAP, 'north', inN), CAP), one(plain('B', under, inN), under)]),
    ]) {
      expect(issues(root)).toEqual([]);
      expect(preSave(root)).toEqual([]);
      expect(preSave(reopen(root))).toEqual([]);
    }
  });

  it('自分と交わる輪・一周しない輪は断る', () => {
    const crossed: Points = [['a0', 0, 60], ['a1', 60, 50], ['a2', 30, 50], ['a3', 50, 60], ['a4', 120, 60], ['a5', -120, 60]];
    expect(add(project([]), circlingLeaf('A', crossed), crossed)).toContain('輪郭が自分自身と交わる');
    const box = boxOf('a', 0, 0, 10, 10);
    expect(add(project([]), circlingLeaf('A', box), box)).toContain('世界を一周する輪郭が、世界を一周しなくなる');
    // 3 点の円の 1 点を動かして一周しなくすると、途中で辺が 180 度を超えるので、長い辺の文言で
    // 拒否する。
    const folded: Points = [['a0', 0, 60], ['a1', 120, 60], ['a2', 60, 50]];
    expect(edit(project([one(cap, CAP)]), cap, verts(folded))).toContain('経度の差が 180 度以上の辺ができる');
  });

  it('普通の輪の地物が、後の年に一周の輪になる記録を、長い辺と読まない', () => {
    const box = boxOf('b', 0, 60, 10, 70);
    const born = project([hist('A', [
      { year: 1000, end: 1500, features: [plain('A', box)], vertices: verts(box) },
      { year: 1500, features: [cap], vertices: verts(CAP) },
    ])]);
    expect(longEdgeViolationsIntroduced(project([]), born)).toEqual([]);
  });

  it('もとから一周しない輪は、名前の変更も頂点の移動も断らない', () => {
    const box = boxOf('a', 0, 0, 10, 10);
    const broken = circlingLeaf('A', box);
    const renamed = createLeafFeature(broken.id, createBasicAttributes('新しい名', 0, 9999), broken.color, broken.shape);
    expect(edit(project([one(broken, box)]), renamed, verts(box))).toBe(PROCESS_STATUS.Committed);
    expect(edit(project([one(broken, box)]), broken, verts(boxOf('a', 0, 0, 12, 10)))).toBe(PROCESS_STATUS.Committed);
  });
});

describe('一周の輪を持つ面との重なり', () => {
  const ASKED = PROCESS_STATUS.ConflictsPending;
  const root = project([one(cap, CAP)]);

  it('追加した面が重なれば残す面を聞き、離れているか接するだけなら確定する', () => {
    const inside = boxOf('b', 10, 50, 20, 70);
    expect(add(root, plain('B', inside), inside)).toBe(ASKED);
    for (const box of [boxOf('b', 10, 40, 20, 50), boxOf('b', 10, 50, 20, 60)]) {
      expect(add(root, plain('B', box), box)).toBe(PROCESS_STATUS.Committed);
    }
  });

  it('両方の極に触れる幅 200 度の面も、重なれば残す面を聞く', () => {
    const both: Points = [
      ['b0', -100, -90], ['b1', 0, -90], ['b2', 100, -90], ['e', 100, 0], ['b3', 100, 90], ['b4', 0, 90], ['b5', -100, 90], ['w', -100, 0],
    ];
    expect(add(root, plain('B', both), both)).toBe(ASKED);
    const open = both.filter(([id]) => id !== 'e' && id !== 'w');
    expect(add(root, plain('B', open), open)).toContain('極へ向かう経線が決まらない');
  });

  it('極の点を 1 つだけ描いた面は、両隣の経線に挟まれた土地で重なりを見る', () => {
    const slanted: Points = [['b0', 100, 90], ['b1', 10, 80], ['b2', -10, 80]];
    const beside: Points = [['b0', -100, 90], ['b1', 55, 80], ['b2', 65, 80]];
    // 経度 60 度・北緯 84 度の頂点は、極の点を (100, 90) に描いた三角の中にあるが、経度 -10〜10 度の土地の外にある。
    const near: Points = [['a0', -120, 89.9999999], ['a1', -20, 89.9999999], ['a2', 20, 89.9999999], ['a3', 60, 84], ['a4', 120, 89.9999999]];
    expect(add(project([one(circlingLeaf('A', near), near)]), plain('B', slanted), slanted)).toBe(PROCESS_STATUS.Committed);
    expect(add(project([one(circlingLeaf('A', near), near)]), plain('B', beside), beside)).toBe(ASKED);
    const south: Points = [['a0', 0, -60], ['a1', 120, -60], ['a2', -120, -60]];
    expect(add(project([one(circlingLeaf('A', south, 'south'), south)]), plain('B', slanted), slanted)).toBe(PROCESS_STATUS.Committed);
    const straight: Points = [['b0', 55, 80], ['b1', 65, 80], ['b2', 65, 90], ['b3', 55, 90]];
    expect(add(project([one(circlingLeaf('A', near), near)]), plain('B', straight), straight)).toBe(ASKED);
  });

  it('追加した一周の面が普通の面と重なれば残す面を聞き、離れていれば確定する', () => {
    for (const [name, box, expected] of [
      ['重なる', boxOf('b', 10, 50, 20, 70), ASKED],
      ['離れる', boxOf('b', 10, 20, 20, 50), PROCESS_STATUS.Committed],
    ] as const) {
      expect(add(project([one(plain('B', box), box)]), cap, CAP), name).toContain(expected);
    }
  });

  it('2 点の一周の面と、普通の面と頂点を共有して接する一周の面を追加できる', () => {
    const two: Points = [['t0', -90, 60], ['t1', 60, 65]];
    expect(add(project([]), circlingLeaf('T', two), two)).toBe(PROCESS_STATUS.Committed);
    const under = boxOf('b', 0, 40, 20, 60);
    const shared: Points = [['b3', 0, 60], ['b2', 20, 60], ['s1', 120, 60], ['s2', -120, 60]];
    expect(add(project([one(plain('B', under), under)]), circlingLeaf('S', shared), shared)).toBe(PROCESS_STATUS.Committed);
  });

  it('共有した頂点がより新しい年に動いている一周の面も、その年に重ならなければ追加できる', () => {
    const under = boxOf('b', 0, 40, 20, 60);
    const later: Points = under.map(([id, lon, lat]) => (id === 'b2' ? [id, 20, 55] : [id, lon, lat]));
    const root = project([hist('B', [
      { year: 1000, end: 1500, features: [plain('B', under)], vertices: verts(under) },
      { year: 1500, features: [plain('B', later)], vertices: verts(later) },
    ])]);
    const shared: Points = [['b3', 0, 60], ['b2', 20, 60], ['s1', 120, 60], ['s2', -120, 60]];
    expect(add(root, circlingLeaf('S', shared), shared)).toBe(PROCESS_STATUS.Committed);
  });

  it('描いた年には離れていても、後の年に重なれば残す面を聞く', () => {
    const wide: Points = [['w0', 0, 40], ['w1', 120, 40], ['w2', -120, 40]];
    const later = project([hist('A', [
      { year: 1000, end: 1500, features: [cap], vertices: verts(CAP) },
      { year: 1500, features: [circlingLeaf('A', wide)], vertices: verts(wide) },
    ])]);
    const box = boxOf('b', 10, 42, 20, 50);
    expect(add(later, plain('B', box), box)).toBe(ASKED);
  });

  it('もとから重なっていても、重なりを増やさない編集は確定する', () => {
    const inside = boxOf('b', 10, 50, 20, 70);
    const both = project([one(cap, CAP), one(plain('B', inside), inside)]);
    const reshape = (points: Points): string =>
      outcome(createLiveShapeEditBinding(access(both), UI_COMMAND_LABEL.RingDelete).startProcess(
        createEditProposal(asFeatureId('B'), Y(1000), { feature: plain('B', inside), vertices: verts(points) }),
      ));
    expect(reshape(boxOf('b', 10, 50, 20, 65))).toBe(PROCESS_STATUS.Committed);
    expect(reshape(boxOf('b', 10, 50, 20, 75))).toBe(ASKED);
  });

  it('存続期間を伸ばして重なる年ができれば、残す面を聞く', () => {
    const inside = boxOf('b', 10, 50, 20, 70);
    const app = new VanishApp(project([hist('A', [{ year: 1000, end: 1200, features: [cap], vertices: verts(CAP) }]), one(plain('B', inside), inside, 1500)]));
    expect(app.changeStart('B', 1500, 1100)).toContain(ASKED);
    expect(app.changeStart('B', 1500, 1300)).toBe('committed');
  });

  it('一周の輪を持つ面が無い記録では、年ごとの地物を引かない', () => {
    const lookup = vi.spyOn(liveLookup, 'existingFeaturesAt');
    const inside = boxOf('b', 10, 50, 20, 70);
    const before = project([one(plain('B', inside), inside)]);
    const moved = boxOf('b', 10, 50, 20, 75);
    expect(worldCirclingViolationsIntroduced(before, project([one(plain('B', moved), moved)]))).toEqual([]);
    expect(lookup).not.toHaveBeenCalled();
    worldCirclingViolationsIntroduced(before, project([one(plain('B', moved), moved), one(cap, CAP)]));
    expect(lookup).toHaveBeenCalled();
    lookup.mockRestore();
  });
});

describe('一周の輪を持つ面が関わる直轄領', () => {
  const LAND = '直轄領を計算できない';

  /** 北極の点と南極の点が隣り合い、どの経線に沿うかが決まらない面。読み込んだ記録にだけある。 */
  const POLE_TO_POLE: Points = [['b0', 10, -90], ['b1', 20, -90], ['b2', 20, 90], ['b3', 10, 90]];

  it('下位領域を極の点 1 つで描いても、直轄領を作って確定する', () => {
    const tip: Points = [['b0', 10, 70], ['b1', 20, 70], ['b2', 15, 90]];
    expect(add(project([one(cap, CAP)]), plain('B', tip, { parent: 'A' }), tip)).toBe(PROCESS_STATUS.Committed);
  });

  it('返す土地を計算できないときは、下位領域の開始を後ろへ動かすのを断る', () => {
    const domain = circlingLeaf('D', CAP, 'north', { parent: 'A', directDomain: true });
    const holed = withLeafShape(domain, createShape([
      ...domain.shape.rings,
      createHoleRing(asRingId('r-hole'), POLE_TO_POLE.map(([v]) => asVertexId(v)), asRingId('r-D')),
    ]));
    const app = new VanishApp(project([
      hist('A', [
        { year: 900, end: 1000, features: [cap], vertices: verts(CAP) },
        { year: 1000, features: [aggOf('A')], vertices: [] },
      ]),
      one(holed, [...CAP, ...POLE_TO_POLE]),
      one(plain('B', POLE_TO_POLE, { parent: 'A' }), POLE_TO_POLE),
    ]));
    expect(app.changeStart('B', 1000, 1200)).toContain(LAND);
  });

  it('上位領域が前に 1 枚の面だったことが無ければ、返す土地が無いので、開始を後ろへ動かせる', () => {
    const inside = boxOf('b', 10, 50, 20, 60);
    const domain = circlingLeaf('D', CAP, 'north', { parent: 'N', directDomain: true });
    const app = new VanishApp(project([
      hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]),
      one(domain, CAP),
      one(plain('B', inside, { parent: 'N' }), inside),
    ]));
    expect(app.changeStart('B', 1000, 1200)).toBe('committed');
  });
});

describe('移動を断る文の、次にできること', () => {
  const message = (breaks: string): string =>
    editRejectionMessage({
      status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: '',
      detail: [{ kind: RING_HIERARCHY_GATE_KIND, breaks, featureName: 'A', atLabel: '1000年' }],
    });

  it('壊れ方に合うことだけを言い、「交わらない位置まで」とは言わない', () => {
    expect(message(RING_BREAK.NotCircling))
      .toBe('世界を一周する輪郭が、世界を一周しなくなるため、変更を確定しませんでした（「A」の1000年の形）。世界を一周する形のまま移動してください。');
    // 動かしても計算できるようになるとは限らないので、移動先は示さない。
    expect(message(RING_BREAK.CirclingOverlap))
      .toBe('世界を一周する輪郭を持つ面情報との重なりを計算できないため、変更を確定しませんでした（「A」の1000年の形）。');
    expect(message(RING_BREAK.CirclingDirectDomain))
      .toBe('世界を一周する輪郭を持つ面情報が関わり、直轄領を計算できないため、変更を確定しませんでした（「A」の1000年の形）。');
  });

});

describe('一周の輪の頂点の削除', () => {
  it('隣の普通の面から境の途中の頂点を消すと、一周の輪からも消え、一周しなくなるなら断る', () => {
    const across = (between: Points): VanishApp => {
      const under: Points = [['a0', 0, 60], ['b1', 0, 40], ['b2', 120, 40], ['a1', 120, 60], ['m', 60, 60]];
      return new VanishApp(project([one(circlingLeaf('A', between), between), one(plain('B', under), under)]));
    };
    const kept = across([['a0', 0, 60], ['m', 60, 60], ['a1', 120, 60], ['a2', -120, 60]]);
    expect(kept.deleteVertices('B', 1000, ['m']).status).toBe('committed');
    const ring = (featuresAt(kept.root, Y(1000)).find((f) => f.id === cap.id) as LeafFeature).shape.rings[0]!;
    expect([ring.vertexIds, ring.circlingSide]).toEqual([['a0', 'a1', 'a2'], 'north']);

    const under: Points = [['a0', 0, 60], ['b1', 60, 40], ['a2', -120, 60], ['m', 120, 60]];
    const three: Points = [['a0', 0, 60], ['m', 120, 60], ['a2', -120, 60]];
    const lost = new VanishApp(project([one(circlingLeaf('A', three), three), one(plain('B', under), under)]));
    expect(lost.deleteVertices('B', 1000, ['m']).status).toContain('rejected');
  });
});
