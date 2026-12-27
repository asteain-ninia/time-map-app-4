// ［穴・飛び地］の削除で、世界を一周する海岸線の外側の海をクリックし、海を削除する（FR-24、技術方針 §6.27）。App の
// 画面から、確認・重なりの解決・元に戻す・やり直す・保存して開き直すまで通し、削除した海だけが国の土地に加わることを
// 確認する。
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import { asFeatureId } from '../domain/ids';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { worldAreaDeg2 } from '../domain/world-ring/world-ring';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { hist, project } from './fixtures-vanish-shape';
import { box, circle, face, landAt, N, oneYear, S, type Face, type RingSpec } from './fixtures-world-circling';
import { featureByIdAt, featuresAt } from './live-lookup';
import { ANCHOR_EDIT_STRINGS } from './property/anchor-edit-strings';
import { PROPERTY_STRINGS } from './property/messages';
import { RING_EDIT_STRINGS, RING_REJECT_MESSAGES } from './ring-edit/strings';
import { COMMAND_LABEL_TEXT } from './shell/command-result-strings';
import { APP_STRINGS } from './shell/strings';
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
vi.setConfig({ testTimeout: 60_000 });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Point = readonly [number, number];
const WORLD = 360 * 180;
const WHOLE: RingSpec = { at: [], side: N };
const domainOf = (app: AppBench): DomainProject => app.store.getState().domain;

async function open(root: DomainProject, year = 1000): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}
/** 面 `id` の輪の「種類・一周の側・頂点の数」。 */
function ringsOf(app: AppBench, id = 'A', year = 1000): string | null {
  const f = featureByIdAt(domainOf(app), timePointYear(year), asFeatureId(id));
  return f?.kind !== FEATURE_KIND.Leaf ? null : f.shape.rings
    .map((r) => `${r.kind === 'hole' ? '穴' : '土地'}${r.circlingSide ?? ''}${String(r.vertexIds.length)}`).join(' ');
}
const areaOf = (app: AppBench, id = 'A', year = 1000): number => worldAreaDeg2(landAt(domainOf(app), id, year)!);

/** 面の土地 `target` を選択してから、`at` をクリックする。 */
async function pressRing(app: AppBench, target: Point, at: Point): Promise<void> {
  await app.click('tool-edit.ring');
  await app.click('ring-edit-submode');
  for (const [lon, lat] of [target, at]) await app.tap('ring-edit-input-layer', lon, lat);
}
async function deleteSea(app: AppBench, target: Point, at: Point): Promise<void> {
  await pressRing(app, target, at);
  expect(screen.getByTestId('ring-delete-impact').textContent).toContain(PROPERTY_STRINGS.seaDeleteTitle);
  await app.click('ring-delete-impact-confirm');
}
async function keep(app: AppBench, id: string): Promise<void> {
  for (const choice of within(screen.getByTestId('conflict-dialog')).getAllByTestId(new RegExp(`^policy-.*-${id}$`))) {
    await app.click(choice.dataset.testid!);
  }
  await app.click('conflict-apply');
  await vi.waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
}
async function expectKept(app: AppBench, start: DomainProject): Promise<void> {
  const checked = checkConsistency(domainOf(app), getCalendar('gregorian'));
  expect(checked.inconsistencies).toEqual([]);
  expect(checked.notices ?? []).toEqual([]);
  const after = serialize(domainOf(app));
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(domainOf(app))).toEqual(serialize(start));
  await app.key('y', { ctrlKey: true, code: 'KeyY' });
  expect(serialize(domainOf(app))).toEqual(after);
  await app.click('tool-edit.select');
  await app.open(domainOf(app));
  await app.click('unsaved-discard');
  expect(app.has('repair-dialog')).toBe(false);
  expect(serialize(domainOf(app))).toEqual(after);
}

describe('海の側をクリックすると、海を削除する', () => {
  it.each([
    ['北の海だけがある国', face('A', circle(60, S)), [0, 0], [10, 80], '土地north0', 0],
    ['北半球だけの国', face('A', circle(20, N)), [0, 50], [10, -40], '土地north0', 0],
    ['北と南に海がある国の、海岸線が外周の海', face('A', circle(60, S), [circle(-60, S)]), [0, 0], [10, 80], '土地north3', 360 * 30],
    ['北と南に海がある国の、海岸線が穴の海', face('A', circle(60, S), [circle(-60, S)]), [0, 0], [10, -80], '土地south3', 360 * 30],
    ['北と南に土地がある国の、間の海', face('A', circle(40, N), [], [circle(-40, S)]), [0, 60], [10, 0], '土地north0', 0],
    ['湖もある国', face('A', circle(20, N), [box(0, 40, 40, 60)]), [100, 50], [10, -40], '土地north0 穴4', 800],
    ['海の中に飛び地がある国', face('A', circle(20, N), [], [box(0, -60, 60, -20)]), [100, 50], [100, -40], '土地north0', 0],
  ] as const)('%s', async (_, land, target, at, rings, sea) => {
    const app = await open(project([oneYear(land)]));
    const start = domainOf(app);
    await pressRing(app, target, at);
    await app.click('ring-delete-impact-cancel');
    expect(domainOf(app)).toBe(start);
    await app.tap('ring-edit-input-layer', at[0], at[1]);
    await app.click('ring-delete-impact-confirm');
    expect(app.text('statusbar-result')).toContain(COMMAND_LABEL_TEXT.ringDelete);
    expect(ringsOf(app)).toBe(rings);
    expect(areaOf(app)).toBeCloseTo(WORLD - sea, 6);
    await expectKept(app, start);
  });

  it('海を 1 つずつ削除し、最後の 1 つを削除すると、世界の全部の国に戻る', async () => {
    const app = await open(project([oneYear(face('A', circle(60, S), [circle(-60, S), box(0, 0, 40, 20)]))]));
    await deleteSea(app, [100, 0], [10, 80]);
    expect(ringsOf(app)).toBe('土地north3 穴4');
    await app.click('tool-edit.select');
    await pressRing(app, [100, 0], [20, 10]);
    await app.click('ring-delete-impact-confirm');
    expect(ringsOf(app)).toBe('土地north3');
    await app.click('tool-edit.select');
    const start = domainOf(app);
    await deleteSea(app, [100, 0], [10, -80]);
    expect(ringsOf(app)).toBe('土地north0');
    await expectKept(app, start);
  });
});

describe('今までと同じ所', () => {
  it('土地の側をクリックすると、確認の後、その年から国が無くなる', async () => {
    const app = await open(project([oneYear(face('A', circle(20, N)))]));
    const start = domainOf(app);
    await pressRing(app, [0, 50], [10, 40]);
    expect(app.text('ring-delete-impact')).toContain(PROPERTY_STRINGS.ringDeleteLineLastTerritory('この年'));
    await app.click('ring-delete-impact-confirm');
    expect(ringsOf(app)).toBeNull();
    await expectKept(app, start);
  });

  it.each([
    ['普通の国の外側', face('A', box(0, 0, 40, 40)), [20, 20], [100, 0], RING_EDIT_STRINGS.guideDeleteRing],
    ['一周の海岸線の上', face('A', { at: [[0, 20], [90, 20], [180, 20], [-90, 20]], side: N }), [0, 50], [90, 20], RING_EDIT_STRINGS.guideDeleteRingOrSea],
  ] as const)('%sをクリックしても、何も削除しない', async (_, land, target, at, guide) => {
    const app = await open(project([oneYear(land)]));
    const start = domainOf(app);
    await pressRing(app, target, at);
    expect(app.text('ring-edit-guide')).toBe(guide);
    expect(app.text('ring-edit-message')).toBe(RING_REJECT_MESSAGES['target-not-found']);
    expect(app.has('ring-delete-impact')).toBe(false);
    expect(domainOf(app)).toBe(start);
  });
});

describe('海の側にほかの国がある', () => {
  const withB = (b: Face): DomainProject => project([oneYear(face('A', circle(20, N))), oneYear(b)]);

  it('残す国を聞く。やめると変えず、ほかの国を残すと、その国の土地だけが残る', async () => {
    const app = await open(withB(face('B', box(0, -40, 40, -20))));
    const start = domainOf(app);
    const neighbour = landAt(start, 'B');
    await deleteSea(app, [0, 50], [100, -40]);
    await app.click('conflict-cancel');
    expect(domainOf(app)).toBe(start);
    await app.click('tool-edit.select');
    await deleteSea(app, [0, 50], [100, -40]);
    await keep(app, 'B');
    expect(ringsOf(app)).toBe('土地north0 穴4');
    expect(landAt(domainOf(app), 'B')).toEqual(neighbour);
    expect(areaOf(app)).toBeCloseTo(WORLD - 800, 6);
    await expectKept(app, start);
  });

  it('海を削除する国を残すと、ほかの国が無くなる', async () => {
    const app = await open(withB(face('B', box(0, -40, 40, -20))));
    const start = domainOf(app);
    await deleteSea(app, [0, 50], [100, -40]);
    await keep(app, 'A');
    expect([ringsOf(app), ringsOf(app, 'B')]).toEqual(['土地north0', null]);
    await expectKept(app, start);
  });

  it('海の側の全部がほかの国なら、その国を残すと何も変わらない', async () => {
    const app = await open(withB(face('B', circle(20, S))));
    const start = domainOf(app);
    await deleteSea(app, [0, 50], [100, -40]);
    await keep(app, 'B');
    expect([areaOf(app), areaOf(app, 'B')].map(Math.round)).toEqual([360 * 70, 360 * 110]);
    expect(landAt(domainOf(app), 'A')).toEqual(landAt(start, 'A'));
    if (domainOf(app) !== start) await expectKept(app, start);
  });

  it('海岸線の一部を共有するほかの国を残すと、共有する頂点を使った穴になる', async () => {
    const app = await open(withB(face('B', box(0, -20, 120, 20))));
    const start = domainOf(app);
    const neighbour = featureByIdAt(start, timePointYear(1000), asFeatureId('B'))!;
    await deleteSea(app, [0, 50], [-100, -40]);
    await keep(app, 'B');
    expect(ringsOf(app)).toBe('土地north0 穴4');
    expect(areaOf(app)).toBeCloseTo(WORLD - 120 * 40, 6);
    const [land, kept] = ['A', 'B'].map((id) => featureByIdAt(domainOf(app), timePointYear(1000), asFeatureId(id))!);
    expect(kept).toEqual(neighbour);
    expect(new Set(referencedVertexIds(land!))).toEqual(new Set(referencedVertexIds(neighbour)));
    await expectKept(app, start);
  });
});

describe('より新しい年の歴史の錨', () => {
  const NOTICE = APP_STRINGS.ringEditNotInNewer('1000年', '1500年', 1, ANCHOR_EDIT_STRINGS.openButton);
  const years = (older: Face, newer: Face): DomainProject => project([hist('A', [
    { year: 1000, end: 1500, features: [older.feature], vertices: older.vertices },
    { year: 1500, features: [newer.feature], vertices: newer.vertices },
  ])]);
  const CAP = face('A', circle(20, N));

  it.each([
    ['同じ海が残っていれば、そう知らせる', CAP, true],
    ['海が無ければ、知らせない', face('A', WHOLE), false],
  ] as const)('変えない。%s', async (_, newer, told) => {
    const app = await open(years(CAP, newer));
    const start = domainOf(app);
    await deleteSea(app, [0, 50], [10, -40]);
    expect(ringsOf(app)).toBe('土地north0');
    expect(domainOf(app).histories[0]!.series.entries[1]).toEqual(start.histories[0]!.series.entries[1]);
    expect(app.text('statusbar-result').includes(NOTICE)).toBe(told);
    await expectKept(app, start);
  });
});

describe('下位領域を持つ国', () => {
  const land = (outer: RingSpec) => {
    const { feature, vertices } = face('K', outer);
    return { features: [withName({ ...feature, color: withAutoColorEnabled(feature.color, false) }, '国')], vertices };
  };
  async function openNation(state: readonly Point[], newer: RingSpec | null = null): Promise<AppBench> {
    const app = await open(project([hist('K', newer === null
      ? [{ year: 1000, ...land(circle(20, N)) }]
      : [{ year: 1000, end: 1500, ...land(circle(20, N)) }, { year: 1500, ...land(newer) }])]));
    await app.click('tool-add.area');
    for (const [lon, lat] of state) await app.tap('add-input-layer', lon, lat);
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '州' } }); });
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'K' } }); });
    await app.click('add-save');
    await app.flush();
    return app;
  }
  const leavesAt = (app: AppBench, year = 1000) => featuresAt(domainOf(app), timePointYear(year)).flatMap((f) =>
    f.kind === FEATURE_KIND.Leaf ? [{ id: String(f.id), direct: f.directDomain === true }] : []);
  const idOf = (app: AppBench, direct: boolean): string => leavesAt(app).find((f) => f.direct === direct)!.id;
  const INLAND = box(20, 40, 60, 60).at;
  const COAST = box(20, 20, 60, 60).at;

  it.each([['内陸', INLAND, 800], ['海岸', COAST, 1600]] as const)('直轄領から海を削除すると、%sの下位領域を除く全部が直轄領になる', async (where, state, area) => {
    const app = await openNation(state);
    const start = domainOf(app);
    const province = idOf(app, false);
    await deleteSea(app, [150, 50], [100, -40]);
    if (where === '海岸') await keep(app, province);
    expect(app.has('conflict-dialog')).toBe(false);
    expect(areaOf(app, idOf(app, true))).toBeCloseTo(WORLD - area, 6);
    expect(landAt(domainOf(app), province)).toEqual(landAt(start, province));
    await expectKept(app, start);
  });

  it.each([[circle(20, N), true], [circle(25, N), true], [WHOLE, false]] as const)('1500 年の直轄領に海が残っていれば知らせる（%#）', async (newer, told) => {
    const app = await openNation(INLAND, newer);
    await deleteSea(app, [150, 50], [100, -40]);
    const [message, prefix] = [app.text('statusbar-result'), APP_STRINGS.ringEditNotInNewer('1000年', '1500年', 1, ANCHOR_EDIT_STRINGS.openButton)];
    expect(message.includes(prefix)).toBe(told);
    if (!told) expect(message).not.toContain('［');
  });

  it('1500 年の海をほかの下位領域が埋めていれば、直轄領に同じ海岸線が残っていても知らせない', async () => {
    const app = await openNation(INLAND, circle(20, N));
    await app.click('tool-edit.select');
    await app.moveTo(1500);
    await app.click('tool-add.area');
    await app.tap('add-input-layer', circle(20, N).at[0]![0], 20);
    await app.click('add-circle-world');
    await app.click('add-flip-circling-side');
    await app.click('add-complete');
    act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: '南の州' } }); });
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'K' } }); });
    await app.click('add-save');
    await app.flush();
    expect(leavesAt(app, 1500)).toHaveLength(3);
    await app.click('tool-edit.select');
    await app.moveTo(1000);
    expect(leavesAt(app)).toHaveLength(2);
    const direct = idOf(app, true);
    expect(ringsOf(app, direct, 1500)).toBe(ringsOf(app, direct));
    await deleteSea(app, [150, 50], [100, -40]);
    expect(areaOf(app, direct)).toBeCloseTo(WORLD - 800, 6);
    expect(app.text('statusbar-result')).not.toContain(APP_STRINGS.ringEditNotInNewer('1000年', '1500年', 1, ANCHOR_EDIT_STRINGS.openButton));
  });
});
