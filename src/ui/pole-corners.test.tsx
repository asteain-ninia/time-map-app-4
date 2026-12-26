// 極まで届く国境線は、最後の点からまっすぐ極へ向かう（技術方針 §6.27）。画面と同じ束ねで確定し、記録された極の点が両隣の
// 頂点の経線の上にあること、隣り合う面情報と同じ頂点を引くこと、触っていない歴史の錨が変わらないことを確かめる。
//
//   npx vitest run src/ui/pole-corners.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { alignPoleCorners } from '../domain/editing/align-pole-corners';
import { FEATURE_KIND, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getVertex } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';

import { createLiveAddBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { VanishApp, Y, aggOf, calendar, hist, issues, leafOf, preSave, project, reopen, verts, type EntrySpec } from './fixtures-vanish-shape';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Points = readonly (readonly [string, number, number])[];
const plain = (id: string, points: Points, opts: Parameters<typeof leafOf>[2] = {}): LeafFeature =>
  leafOf(id, points.map(([v]) => v), opts);
const year = (at: number, id: string, points: Points, opts: Parameters<typeof leafOf>[2] = {}, end?: number): EntrySpec =>
  ({ year: at, features: [plain(id, points, opts)], vertices: verts(points), ...(end === undefined ? {} : { end }) });
const one = (id: string, points: Points, opts: Parameters<typeof leafOf>[2] = {}) => hist(id, [year(1000, id, points, opts)]);

let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
  nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
});
const outcome = (result: ProcessResult<DomainRoot>): string =>
  result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : result.status;
const committed = (result: ProcessResult<DomainRoot>): DomainRoot => {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(outcome(result));
  return result.state;
};
const adding = (root: DomainRoot, points: Points, id = 'A', opts: Parameters<typeof leafOf>[2] = {}): ProcessResult<DomainRoot> =>
  createLiveAddBinding(access(root)).startProcess(createEditProposal(asFeatureId(id), Y(1000), {
    feature: plain(id, points, opts), vertices: verts(points), sharedCandidateIds: new Map(),
  }));
const moving = (root: DomainRoot, id: string, bodies: Points, at = 1000): ProcessResult<DomainRoot> =>
  createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.VertexMove).startProcess(createEditProposal(asFeatureId(id), Y(at), {
    feature: featureByIdAt(root, Y(at), asFeatureId(id)) as LeafFeature, vertices: verts(bodies),
  }));

const leaf = (root: DomainRoot, id: string, at = 1000): LeafFeature => {
  const found = featureByIdAt(root, Y(at), asFeatureId(id));
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error(`${id} が面でない`);
  return found;
};
/** 外周の座標。経度・緯度がいちばん小さい点から、記録された向きに並べる。 */
const ringOf = (root: DomainRoot, id: string, at = 1000, nth = 0): (readonly [number, number])[] => {
  const store = verticesAt(root, Y(at));
  const points = leaf(root, id, at).shape.rings[nth]!.vertexIds.map((v): readonly [number, number] => {
    const { lon, lat } = getVertex(store, v)!.coordinate;
    return [lon, lat];
  });
  const first = points.reduce((best, p, i) => {
    const q = points[best]!;
    return p[0] < q[0] || (p[0] === q[0] && p[1] < q[1]) ? i : best;
  }, 0);
  return [...points.slice(first), ...points.slice(0, first)];
};
/** 座標 (lon, lat) にある、その面情報の頂点の番号。 */
const idAt = (root: DomainRoot, id: string, lon: number, lat: number, at = 1000): string | undefined => {
  const store = verticesAt(root, Y(at));
  return leaf(root, id, at).shape.rings.flatMap((r) => r.vertexIds).find((v) => {
    const c = getVertex(store, v)!.coordinate;
    return c.lon === lon && c.lat === lat;
  });
};
const deg2 = (root: DomainRoot, id: string, at = 1000): number =>
  worldAreaDeg2(resolveWorldArea(leaf(root, id, at).shape, verticesAt(root, Y(at)))!);
const sound = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(preSave(reopen(root))).toEqual([]);
};

/** 読み込みの 1 段（全部の記録をそろえる）。 */
const openedFrom = (root: DomainRoot): DomainRoot => alignPoleCorners({ ...root, histories: [] }, root, calendar);

const STRAIGHT = [[0, 60], [40, 60], [40, 90], [0, 90]];
/** 経度 0〜30 度と 30〜70 度の、極まで届く 2 つの面。境は m と p を共有する。 */
const WEST: Points = [['w', 0, 60], ['m', 30, 60], ['p', 30, 90], ['q', 0, 90]];
const EAST: Points = [['m', 30, 60], ['e', 70, 60], ['r', 70, 90], ['p', 30, 90]];

describe('追加', () => {
  it('極の点の経度によらず、両隣の真上へ開いた同じ形を記録する', () => {
    for (const lon of [10, 170, 0, 40, -120]) {
      const root = committed(adding(project([]), [['a', 0, 60], ['b', 40, 60], ['c', lon, 90]]));
      expect(ringOf(root, 'A'), String(lon)).toEqual(STRAIGHT);
      sound(root);
    }
    expect(ringOf(committed(adding(project([]), [['a', 0, 60], ['b', 40, 60], ['c', 60, 90], ['d', -20, 90]])), 'A')).toEqual(STRAIGHT);
  });

  it('南極でも同じで、もうそろっている面はそのまま記録する', () => {
    expect(ringOf(committed(adding(project([]), [['a', 0, -60], ['c', 9, -90], ['b', 40, -60]])), 'A'))
      .toEqual([[0, -90], [40, -90], [40, -60], [0, -60]]);
    const root = committed(adding(project([]), WEST, 'W'));
    expect(leaf(root, 'W').shape).toEqual(plain('W', WEST).shape);
  });

  it('隣の面の極の点と同じ場所になれば、隣の頂点を共有する', () => {
    const root = committed(adding(project([one('W', WEST)]), [['m', 30, 60], ['e', 70, 60], ['x', 50, 90]], 'E'));
    expect(idAt(root, 'E', 30, 90)).toBe('p');
    sound(root);
  });

  it('下位領域を足すと、直轄領もそろった形から作る', () => {
    const country: Points = [['a', -40, 40], ['b', 80, 40], ['c', 80, 90], ['d', -40, 90]];
    const root = committed(adding(project([one('N', country)]), [['s', 0, 60], ['t', 40, 60], ['u', 10, 90]], 'S', { parent: 'N' }));
    const domain = featuresAt(root, Y(1000)).find((f) => f.kind === FEATURE_KIND.Leaf && f.directDomain === true)!;
    expect(deg2(root, String(domain.id))).toBeCloseTo(120 * 50 - 40 * 30, 6);
    expect(ringOf(root, 'S')).toEqual(STRAIGHT);
    sound(root);
  });

  it('北極の点と南極の点が隣り合う面は断り、間に点があれば確定する', () => {
    expect(outcome(adding(project([]), [['a', 0, 90], ['b', 40, 90], ['c', 40, -90], ['d', 0, -90]])))
      .toContain('極へ向かう経線が決まらない');
    const root = committed(adding(project([]), [['a', 10, 90], ['l', 10, 0], ['c', 10, -90], ['d', 50, -90], ['r', 50, 0], ['b', 50, 90]]));
    expect(deg2(root, 'A')).toBe(40 * 180);
  });

  it('両方の極に触れる幅 200 度の面を確定できる', () => {
    const root = committed(adding(project([]), [
      ['a', -100, 90], ['b', -100, 0], ['c', -100, -90], ['d', 0, -90], ['e', 100, -90], ['f', 100, 0], ['g', 100, 90], ['h', 0, 90],
    ]));
    expect(deg2(root, 'A')).toBe(200 * 180);
  });
});

describe('頂点の移動', () => {
  it('隣の頂点を動かすと極の点がその経度へ移り、境を共有する面と同じ頂点を引く', () => {
    const before = project([one('W', WEST), one('E', EAST)]);
    const root = committed(moving(before, 'W', [['w', 0, 60], ['m', 45, 55], ['p', 30, 90], ['q', 0, 90]]));
    expect(ringOf(root, 'W')).toEqual([[0, 60], [45, 55], [45, 90], [0, 90]]);
    expect(ringOf(root, 'E')).toEqual([[45, 55], [70, 60], [70, 90], [45, 90]]);
    expect(idAt(root, 'W', 45, 90)).toBe(idAt(root, 'E', 45, 90));
    sound(root);
  });

  it('2 つの面に挟まれた境を反対側まで動かしても、180 度以上の辺を作らない', () => {
    const wide: Points = [['w', 0, 60], ['m', 100, 60], ['p', 100, 90], ['q', 0, 90]];
    const root = committed(moving(project([one('W', wide)]), 'W', [['w', -70, 60], ['m', 100, 60], ['p', 100, 90], ['q', 0, 90]]));
    expect(deg2(root, 'W')).toBe(170 * 30);
    sound(root);
  });

  it('極の点だけを横へ動かしても国境は変わらないので、記録せずに理由を言う', () => {
    const before = project([one('W', WEST), one('E', EAST)]);
    expect(outcome(moving(before, 'W', [['w', 0, 60], ['m', 30, 60], ['p', 50, 90], ['q', 0, 90]])))
      .toBe('北極・南極の頂点の位置は隣の頂点の経度で決まるため、変更を確定しませんでした（「Wの名」の1000年の形）。形を変えるには、隣の頂点を移動または削除してください。');
  });

  it('3 つの面が極で接する形は、読み込みで境ごとの極の点に分かれ、境の移動では両側の面だけがそろう', () => {
    const around = [one('A', [['x', 0, 60], ['y', 120, 60], ['p', 0, 90]]), one('B', [['y', 120, 60], ['z', -120, 60], ['p', 0, 90]]),
      one('C', [['z', -120, 60], ['x', 0, 60], ['p', 0, 90]])];
    const opened = openedFrom(project(around));
    expect([ringOf(opened, 'A').length, ringOf(opened, 'B').length, ringOf(opened, 'C').length]).toEqual([4, 4, 4]);
    for (const [a, b, lon] of [['A', 'B', 120], ['B', 'C', -120], ['C', 'A', 0]] as const) {
      expect(idAt(opened, a, lon, 90)).toBe(idAt(opened, b, lon, 90));
    }
    sound(opened);
    const root = committed(moving(opened, 'A', [['y', 100, 50]]));
    expect(root.histories[2]).toBe(opened.histories[2]);
    expect(ringOf(root, 'A')).toEqual([[0, 60], [100, 50], [100, 90], [0, 90]]);
    expect(idAt(root, 'A', 100, 90)).toBe(idAt(root, 'B', 100, 90));
    expect(deg2(root, 'A') + deg2(root, 'B')).toBeCloseTo((100 * 70) / 2 + (140 * 70) / 2, 6);
    sound(root);
  });

  it('形の変わらない、より新しい歴史の錨は書き換えない', () => {
    const later: Points = [['w', 0, 60], ['m', 50, 60], ['p2', 50, 90], ['q', 0, 90]];
    const before = project([hist('W', [year(1000, 'W', WEST, {}, 1500), year(1500, 'W', later)])]);
    const root = committed(moving(before, 'W', [['w', 0, 60], ['m', 40, 60], ['p', 30, 90], ['q', 0, 90]]));
    expect(ringOf(root, 'W')).toEqual(STRAIGHT);
    expect(root.histories[0]!.series.entries[1]).toBe(before.histories[0]!.series.entries[1]);
  });
});

describe('操作の順番', () => {
  it('隣の面を足してから後の年の境を動かしても、動かしてから足しても、同じ形で同じ頂点を共有する', () => {
    const start = project([one('W', WEST)]);
    const drag = (root: DomainRoot): DomainRoot => committed(moving(root, 'W', [['m', 45, 60]], 1500));
    const added = (root: DomainRoot): DomainRoot => committed(adding(root, EAST, 'E'));
    for (const root of [drag(added(start)), added(drag(start))]) {
      expect(ringOf(root, 'E', 1000)).toEqual([[30, 60], [70, 60], [70, 90], [30, 90]]);
      expect(ringOf(root, 'W', 1500)).toEqual([[0, 60], [45, 60], [45, 90], [0, 90]]);
      expect(ringOf(root, 'E', 1500)).toEqual([[45, 60], [70, 60], [70, 90], [45, 90]]);
      expect(idAt(root, 'E', 45, 90, 1500)).toBe(idAt(root, 'W', 45, 90, 1500));
      sound(root);
    }
  });
});

describe('頂点の削除', () => {
  it('極の点だけの削除は形が変わらないので断り、隣の頂点の削除では極の点が次の隣の真上へ移る', () => {
    const five: Points = [['w', 0, 60], ['m', 30, 50], ['n', 40, 70], ['p', 40, 90], ['q', 0, 90]];
    const app = new VanishApp(project([one('W', five)]));
    const alone = createVertexDeleteBinding(access(app.root)).startProcess(createEditProposal(asFeatureId('W'), Y(1000), {
      feature: plain('W', five.filter(([id]) => id !== 'p')), vertices: [],
    }));
    expect(outcome(alone)).toContain('北極・南極の頂点の位置は隣の頂点の経度で決まる');
    expect(app.deleteVertices('W', 1000, ['n']).status).toBe('committed');
    expect(ringOf(app.root, 'W')).toEqual([[0, 60], [30, 50], [30, 90], [0, 90]]);
    sound(app.root);
  });

  it('極に触れない頂点が 1 つだけになる削除は、面積が無いので断る', () => {
    const root = project([one('W', WEST)]);
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.VertexDelete).startProcess(createEditProposal(asFeatureId('W'), Y(1000), {
      feature: plain('W', WEST.filter(([id]) => id !== 'w')), vertices: [],
    }));
    expect(outcome(result)).toContain('輪郭の面積がない');
  });
});

describe('穴', () => {
  it('極に触れる穴も、外周と同じ決まりでそろえる', () => {
    const outer: Points = [['a', -40, 40], ['b', 80, 40], ['c', 80, 90], ['d', -40, 90]];
    const hole: Points = [['h', 0, 60], ['i', 40, 60], ['j', 10, 90]];
    const before = project([one('N', outer)]);
    const next = withLeafShape(plain('N', outer), createShape([
      createTerritoryRing(asRingId('r-N'), outer.map(([v]) => asVertexId(v))),
      createHoleRing(asRingId('h-N'), hole.map(([v]) => asVertexId(v)), asRingId('r-N')),
    ]));
    const result = createLiveShapeEditBinding(access(before), UI_COMMAND_LABEL.RingDelete).startProcess(
      createEditProposal(asFeatureId('N'), Y(1000), { feature: next, vertices: verts([...outer, ...hole]) }),
    );
    expect(ringOf(committed(result), 'N', 1000, 1)).toEqual(STRAIGHT);
  });
});

describe('読み込み', () => {
  it('そろっている記録は同じ参照のまま返し、そろえた記録をもう 1 度通しても変わらない', () => {
    const straight = project([one('W', WEST), one('E', EAST)]);
    expect(openedFrom(straight)).toBe(straight);
    const slanted = project([one('A', [['a', 0, 60], ['b', 40, 60], ['c', 10, 90]])]);
    const opened = openedFrom(slanted);
    expect(ringOf(opened, 'A')).toEqual(STRAIGHT);
    expect(openedFrom(opened)).toBe(opened);
  });

  it('読めない輪は書き換えない', () => {
    const unreadable = project([one('A', [['a', 0, 90], ['b', 40, 90], ['c', 40, -90], ['d', 0, -90]])]);
    expect(openedFrom(unreadable)).toBe(unreadable);
    // もとから読めない面は、ほかの所の編集を断る理由にしない。
    const app = project([...unreadable.histories, one('B', [['x', 60, 0], ['y', 70, 0], ['z', 60, 10]])]);
    expect(outcome(moving(app, 'B', [['x', 60, 0], ['y', 72, 0], ['z', 60, 10]]))).toBe('committed');
    // 形を変えずに、存在していなかった年へ伸ばす編集も同じ。
    expect(new VanishApp(app).changeStart('A', 1000, 900)).toBe('committed');
  });
});

describe('極の線の上を行って戻る並び', () => {
  const BACK: Points = [['a', 0, 60], ['b', 0, 90], ['c', 170, 90], ['d', -170, 90], ['e', 40, 90], ['f', 40, 60]];

  it('行き先を越えて戻る極の点は、まっすぐ並べ直して記録する', () => {
    const root = committed(adding(project([]), BACK));
    expect(ringOf(root, 'A').sort()).toEqual([...STRAIGHT].sort());
    expect([idAt(root, 'A', 0, 90), idAt(root, 'A', 40, 90)]).toEqual(['b', 'e']);
    sound(root);
    const south = committed(adding(project([]), BACK.map(([id, lon, lat]) => [id, lon, -lat] as const)));
    expect(deg2(south, 'A')).toBe(40 * 30);
  });

  it('読み込みではそろえ、ほかの面の編集では書き換えない', () => {
    const before = project([one('A', BACK), one('B', [['x', 0, 0], ['y', 10, 0], ['z', 0, 10]])]);
    const opened = openedFrom(before);
    expect(ringOf(opened, 'A').sort()).toEqual([...STRAIGHT].sort());
    expect(opened.histories[1]).toBe(before.histories[1]);
    expect(openedFrom(opened)).toBe(opened);
    expect(committed(moving(before, 'B', [['x', 0, 0], ['y', 12, 0], ['z', 0, 10]])).histories[0]).toBe(before.histories[0]);
  });

  it('途中の点が一方向に並ぶ記録は、幅によらず同じ参照のまま返す', () => {
    for (const width of [40, 150, 200, 300, 360]) {
      const lons = Array.from({ length: Math.ceil(width / 50) + 1 }, (_, i) => Math.min(i * 50, width) - 180);
      const points: Points = [
        ...lons.map((lon, i) => [`s${String(i)}`, lon, 60] as const),
        ...[...lons].reverse().map((lon, i) => [`p${String(i)}`, lon, 90] as const),
      ];
      const straight = project([one('A', points)]);
      expect(openedFrom(straight), String(width)).toBe(straight);
    }
  });
});

describe('そろっていない記録', () => {
  const SLANTED: Points = [['a', 0, 60], ['b', 40, 60], ['c', 10, 90]];

  it('ほかの面の編集では書き換えない', () => {
    const before = project([one('A', SLANTED), one('B', [['x', 0, 0], ['y', 10, 0], ['z', 0, 10]])]);
    const root = committed(moving(before, 'B', [['x', 0, 0], ['y', 12, 0], ['z', 0, 10]]));
    expect(root.histories[0]).toBe(before.histories[0]);
  });

  it('上位領域の下位領域どうしでも、隣の頂点の移動でそろう', () => {
    const inN = { parent: 'N' };
    const before = project([hist('N', [{ year: 1000, features: [aggOf('N')], vertices: [] }]), one('W', WEST, inN), one('E', EAST, inN)]);
    const root = committed(moving(before, 'E', [['m', 10, 60], ['e', 70, 60], ['r', 70, 90], ['p', 30, 90]]));
    expect(ringOf(root, 'W')).toEqual([[0, 60], [10, 60], [10, 90], [0, 90]]);
    sound(root);
  });
});
