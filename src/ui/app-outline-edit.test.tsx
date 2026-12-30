// 右サイドバーの「輪郭」の行（FR-07）。［一周の輪郭に変換］と［反対側にする］を App の画面から押し、確定・ほかの
// 歴史の錨・隣の面・元に戻す・不整合の検査まで確認する。
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid } from '../domain/deletion/fixtures';
import { FEATURE_KIND, withLeafShape } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE, type Ring } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { ADD_STRINGS } from './add/strings';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { aggOf, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
import { OUTLINE_STRINGS } from './property/outline-strings';
import { OUTLINE_BUTTON, OUTLINE_EDIT } from './property/outline-text';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 南極の面 A の、地図の端まで下ろした形。海岸線は w・m・n・e で、残りは地図の端と極の行。 */
const FRAME = [
  ['w', -180, -60], ['m', -60, -65], ['n', 60, -55], ['e', 180, -60],
  ['e1', 180, -75], ['e2', 180, -90], ['p1', 60, -90], ['p2', -60, -90], ['w2', -180, -90], ['w1', -180, -75],
] as const;
/** 隣の面 B は、海岸線の n と、右の端の e を共有する。 */
const NEIGHBOUR = ['n', 'e', 'b'] as const;
const SPAN = (years: readonly number[]) => years.map((year, i) => ({
  year, ...(years[i + 1] === undefined ? {} : { end: years[i + 1]! }),
}));

function antarctic(years: readonly number[] = [1000], ownPoints: typeof FRAME = FRAME): DomainProject {
  const a = leafOf('A', FRAME.map(([id]) => id));
  const b = leafOf('B', [...NEIGHBOUR]);
  return project([
    hist('A', SPAN(years).map((span) => ({ ...span, features: [a], vertices: verts(ownPoints) }))),
    hist('B', [{ year: 1000, features: [b], vertices: verts([['n', 60, -55], ['e', 180, -60], ['b', 120, -20]]) }]),
  ]);
}

function cap(others: Parameters<typeof project>[0] = []): DomainProject {
  const ring = createTerritoryRing(asRingId('T'), ['a0', 'a1', 'a2'].map(asVertexId), undefined, POLE_SIDE.North);
  const feature = withLeafShape(leafOf('A', ['a0', 'a1', 'a2']), createShape([ring]));
  return project([
    hist('A', [{ year: 1000, features: [feature], vertices: verts([['a0', -120, 30], ['a1', 0, 30], ['a2', 120, 30]]) }]),
    ...others,
  ]);
}

async function open(root: DomainProject, year = 1000, id = 'A'): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view'); // 開いた直後は閲覧のみなので、編集モードにする。
  act(() => app.store.getState().setActiveFeature(fid(id)));
  await app.flush();
  return app;
}
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;
const saved = (root: DomainProject): string => JSON.stringify(serialize(root));
const entriesOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id))!.series.entries;
const ringsAt = (root: DomainProject, year: number): readonly Ring[] => {
  const feature = featureByIdAt(root, timePointYear(year), fid('A'));
  return feature?.kind === FEATURE_KIND.Leaf ? feature.shape.rings : [];
};
function expectClean(root: DomainProject): void {
  const checked = checkConsistency(root, getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
}

describe('［一周の輪郭に変換］', () => {
  it('地図の端と極の行を外し、隣の面と共有する頂点を残す。隣の面と、元に戻した後の記録は変わらない', async () => {
    const start = antarctic();
    const app = await open(start);
    expect(app.text('outline-value')).toBe(OUTLINE_STRINGS.mapFrame);
    const neighbour = entriesOf(domainOf(app), 'B');
    const before = saved(domainOf(app));
    await app.click('outline-convert');

    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.converted('1000年'));
    const after = domainOf(app);
    expect(ringsAt(after, 1000)).toEqual([
      expect.objectContaining({ kind: 'territory', vertexIds: ['m', 'n', 'e'], circlingSide: POLE_SIDE.South }),
    ]);
    expect([...entriesOf(after, 'A')[0]!.anchor.snapshot.vertices.byId.keys()].sort()).toEqual(['e', 'm', 'n']);
    expect(entriesOf(after, 'B')).toBe(neighbour);
    expect(app.text('outline-value')).toBe(ADD_STRINGS.circlingState(POLE_SIDE.South));
    expect(app.has('outline-convert')).toBe(false);
    expectClean(after);

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(saved(domainOf(app))).toBe(before);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(saved(domainOf(app))).toBe(saved(after));
  });

  it('ほかの歴史の錨は変えず、変わっていないことを言う', async () => {
    const app = await open(antarctic([500, 1000, 1500, 2000]));
    const before = entriesOf(domainOf(app), 'A');
    await app.click('outline-convert');
    const after = entriesOf(domainOf(app), 'A');
    expect(after).toHaveLength(4);
    for (const i of [0, 2, 3]) expect(after[i]).toBe(before[i]);
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.notInNewer('1500年', 2, OUTLINE_STRINGS.convert));
    expectClean(domainOf(app));
  });

  it('より新しい歴史の錨の形がもう変換できない形なら、変わっていないとは言わない', async () => {
    const frame = leafOf('A', FRAME.map(([id]) => id));
    const inland = leafOf('A', ['t0', 't1', 't2']);
    const app = await open(project([
      hist('A', [
        { year: 1000, end: 1500, features: [frame], vertices: verts(FRAME) },
        { year: 1500, features: [inland], vertices: verts([['t0', -60, -40], ['t1', 60, -40], ['t2', 0, -20]]) },
      ]),
      hist('B', [{ year: 1000, features: [leafOf('B', [...NEIGHBOUR])], vertices: verts([['n', 60, -55], ['e', 180, -60], ['b', 120, -20]]) }]),
    ]));
    const newer = entriesOf(domainOf(app), 'A')[1];
    await app.click('outline-convert');
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
    expect(entriesOf(domainOf(app), 'A')[1]).toBe(newer);
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.converted('1000年'));
    expect(app.text('statusbar-result')).not.toContain('変わっていません');
    expectClean(domainOf(app));
  });

  it('歴史の錨の途中の年では、その年から先だけを変換する', async () => {
    const app = await open(antarctic([1000, 1500]), 1200);
    const before = entriesOf(domainOf(app), 'A');
    await app.click('outline-convert');
    const after = entriesOf(domainOf(app), 'A');
    expect(after.map((e) => e.start.year)).toEqual([1000, 1200, 1500]);
    expect(after[0]!.anchor).toBe(before[0]!.anchor);
    expect(after[2]).toBe(before[1]);
    expect([1100, 1300, 1600].map((year) => ringsAt(domainOf(app), year)[0]!.circlingSide)).toEqual([undefined, POLE_SIDE.South, undefined]);
    expectClean(domainOf(app));
  });

  it('普通の穴を持つ面も、穴を残して変換する', async () => {
    const root = antarctic();
    const [a, b] = root.histories;
    const entry = a!.series.entries[0]!;
    const leaf = entry.anchor.snapshot.features[0]!;
    if (leaf.kind !== FEATURE_KIND.Leaf) throw new Error('面でない');
    const hole = createHoleRing(asRingId('H'), ['h0', 'h1', 'h2'].map(asVertexId), leaf.shape.rings[0]!.id);
    const app = await open(project([
      hist('A', [{
        year: 1000, features: [withLeafShape(leaf, createShape([...leaf.shape.rings, hole]))],
        vertices: verts([...FRAME, ['h0', 0, -75], ['h1', 10, -75], ['h2', 5, -80]]),
      }]),
      b!,
    ]));
    await app.click('outline-convert');
    expect(ringsAt(domainOf(app), 1000).map((r) => [r.vertexIds.length, r.circlingSide])).toEqual([[3, POLE_SIDE.South], [3, undefined]]);
    expect(app.has('outline-flip')).toBe(false);
    expectClean(domainOf(app));
  });

  it('変換した形を、より新しい歴史の錨へ［ほかの錨から項目を写す］で写せる', async () => {
    const app = await open(antarctic([1000, 1500]));
    await app.click('outline-convert');
    await app.moveTo(1500);
    act(() => app.store.getState().setActiveFeature(fid('A')));
    await app.flush();
    await app.click(`anchor-edit-open-${String(entriesOf(domainOf(app), 'A')[1]!.anchor.id)}`);
    await app.click('anchor-edit-shape-older');
    await app.click('anchor-edit-confirm');
    expect(app.text('statusbar-result')).toContain('写しました');
    expect(ringsAt(domainOf(app), 1500)).toEqual(ringsAt(domainOf(app), 1000));
    expectClean(domainOf(app));
  });

  it('右サイドバーに未確定の変更があれば、破棄してよいかを確認してから変換する', async () => {
    const app = await open(antarctic());
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '入力中' } });
    });
    await app.flush();
    const before = domainOf(app);
    await app.click('outline-convert');
    expect(domainOf(app)).toBe(before);
    await app.click('draft-discard-confirm-confirm');
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
  });

  it('閲覧のみでは押せない', async () => {
    const app = await open(antarctic());
    await app.click('mode-view');
    expect(screen.getByTestId<HTMLButtonElement>('outline-convert').disabled).toBe(true);
  });

  it('普通の面には「輪郭」の行を出さない', async () => {
    const app = await open(antarctic(), 1000, 'B');
    expect(app.has('area-row')).toBe(true);
    expect(app.has('outline-row')).toBe(false);
  });
});

it('直轄領だけが残った国の輪郭も、一周の輪郭に変換できる', async () => {
  const domain = leafOf('D', FRAME.map(([id]) => id), { parent: 'A', directDomain: true });
  const app = await open(project([
    hist('A', [{ year: 1000, features: [aggOf('A')], vertices: [] }]),
    hist('D', [{ year: 1000, features: [domain], vertices: verts(FRAME) }]),
  ]));
  expect(app.text('outline-value')).toBe(OUTLINE_STRINGS.mapFrame);
  await app.click('outline-convert');
  expect(ringsAt(domainOf(app), 1000)).toEqual([expect.objectContaining({ circlingSide: POLE_SIDE.South })]);
  expect(app.text('outline-value')).toBe(ADD_STRINGS.circlingState(POLE_SIDE.South));
  expectClean(domainOf(app));
});

describe('［反対側にする］', () => {
  it('土地の側を入れ替え、元に戻せる', async () => {
    const app = await open(cap());
    expect(app.text('outline-value')).toBe(ADD_STRINGS.circlingState(POLE_SIDE.North));
    const before = saved(domainOf(app));
    await app.click('outline-flip');
    expect(ringsAt(domainOf(app), 1000)).toEqual([
      expect.objectContaining({ vertexIds: ['a0', 'a1', 'a2'], circlingSide: POLE_SIDE.South }),
    ]);
    expect(app.text('outline-value')).toBe(ADD_STRINGS.circlingState(POLE_SIDE.South));
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.flipped('1000年', '南極側'));
    expectClean(domainOf(app));
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(saved(domainOf(app))).toBe(before);
  });

  it('より新しい歴史の錨がもう反対側の土地なら、変わっていないとは言わない', async () => {
    const capAt = (side: typeof POLE_SIDE.North | typeof POLE_SIDE.South) => withLeafShape(
      leafOf('A', ['a0', 'a1', 'a2']),
      createShape([createTerritoryRing(asRingId('T'), ['a0', 'a1', 'a2'].map(asVertexId), undefined, side)]),
    );
    const points = verts([['a0', -120, 30], ['a1', 0, 30], ['a2', 120, 30]]);
    const app = await open(project([
      hist('A', [
        { year: 1000, end: 1500, features: [capAt(POLE_SIDE.North)], vertices: points },
        { year: 1500, features: [capAt(POLE_SIDE.South)], vertices: points },
      ]),
    ]));
    const newer = entriesOf(domainOf(app), 'A')[1];
    await app.click('outline-flip');
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
    expect(entriesOf(domainOf(app), 'A')[1]).toBe(newer);
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.flipped('1000年', '南極側'));
    expect(app.text('statusbar-result')).not.toContain('変わっていません');
    expectClean(domainOf(app));
  });

  it('直轄領だけが残った国でも入れ替え、直轄領のより新しい歴史の錨は変わっていないと言う', async () => {
    const corners = ['a0', 'a1', 'a2'];
    const ring = createTerritoryRing(asRingId('T'), corners.map(asVertexId), undefined, POLE_SIDE.North);
    const domain = [withLeafShape(leafOf('D', corners, { parent: 'A', directDomain: true }), createShape([ring]))];
    const points = verts([['a0', -120, 30], ['a1', 0, 30], ['a2', 120, 30]]);
    const app = await open(project([
      hist('A', [{ year: 1000, features: [aggOf('A')], vertices: [] }]),
      hist('D', [{ year: 1000, end: 1500, features: domain, vertices: points }, { year: 1500, features: domain, vertices: points }]),
    ]));
    expect(app.text('outline-value')).toBe(ADD_STRINGS.circlingState(POLE_SIDE.North));
    const newer = entriesOf(domainOf(app), 'D')[1];
    await app.click('outline-flip');
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
    expect(entriesOf(domainOf(app), 'D')[1]).toBe(newer);
    expect(app.text('statusbar-result')).toContain('変わっていません');
    expectClean(domainOf(app));
  });

  it.each([
    ['国だけが新しい歴史の錨を持つ年', aggOf('A'), undefined],
    ['国が 1 枚の面へ戻る年', undefined, 1500],
    ['国の記録だけが終わる年', null, undefined],
  ] as const)('直轄領だけが残った国の入れ替えは、%sから変わっていないと言う', async (_name, later, domainEnd) => {
    const corners = ['a0', 'a1', 'a2'];
    const ring = createTerritoryRing(asRingId('T'), corners.map(asVertexId), undefined, POLE_SIDE.North);
    const area = (f: ReturnType<typeof leafOf>) => withLeafShape(f, createShape([ring]));
    const points = verts([['a0', -120, 30], ['a1', 0, 30], ['a2', 120, 30]]);
    const app = await open(project([
      hist('A', [
        { year: 1000, end: 1500, features: [aggOf('A')], vertices: [] },
        ...(later === null ? [] : [{ year: 1500, features: [later ?? area(leafOf('A', corners))], vertices: later === undefined ? points : [] }]),
      ]),
      hist('D', [{ year: 1000, ...(domainEnd === undefined ? {} : { end: domainEnd }), features: [area(leafOf('D', corners, { parent: 'A', directDomain: true }))], vertices: points }]),
    ]));
    await app.click('outline-flip');
    expect(ringsAt(domainOf(app), 1000)[0]!.circlingSide).toBe(POLE_SIDE.South);
    const shown = featureByIdAt(domainOf(app), timePointYear(1500), fid(later === null ? 'D' : 'A'));
    expect(shown?.kind === FEATURE_KIND.Leaf && shown.shape.rings[0]!.circlingSide).toBe(POLE_SIDE.North);
    expect(app.text('statusbar-result')).toContain(OUTLINE_STRINGS.notInNewer('1500年', 1, OUTLINE_BUTTON[OUTLINE_EDIT.Flip]));
    expectClean(domainOf(app));
  });

  it('反対側にほかの面があれば、残す面を聞く。やめると変えず、残す面を選ぶと重なりを除いて入れ替える', async () => {
    const other = hist('B', [{ year: 1000, features: [leafOf('B', ['b0', 'b1', 'b2'])], vertices: verts([['b0', 0, 0], ['b1', 20, 0], ['b2', 10, -20]]) }]);
    const app = await open(cap([other]));
    const before = domainOf(app);
    await app.click('outline-flip');
    await app.click('conflict-cancel');
    expect(domainOf(app)).toBe(before);

    await app.click('outline-flip');
    await app.click(within(screen.getByTestId('conflict-dialog')).getAllByTestId(/^policy-.*-B$/)[0]!.dataset.testid!);
    await app.click('conflict-apply');
    await vi.waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    expect(ringsAt(domainOf(app), 1000).map((r) => [r.kind, r.circlingSide])).toEqual([['territory', POLE_SIDE.South], ['hole', undefined]]);
    const neighbour = featureByIdAt(domainOf(app), timePointYear(1000), fid('B'));
    expect(neighbour?.kind === FEATURE_KIND.Leaf && neighbour.shape.rings.map((r) => r.vertexIds)).toEqual([['b0', 'b1', 'b2']]);
    expectClean(domainOf(app));
  });
});
