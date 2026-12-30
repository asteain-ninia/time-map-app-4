// 国が終わった後に残った直轄領の角を、離れた面の角へ吸着してから、より古い年に分割する。後から角を共有する面を
// 描いても、描いた面との重なりを確認されず、分割でできた片は吸着先に追従する。直轄領でないふつうの面と同じ形になる
// （B996）。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { createColorInfo } from '../domain/attributes';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featuresAt, verticesAt } from './live-lookup';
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

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
vi.setConfig({ testTimeout: 60_000 });

/** 色は手動。自動配色だと、面を描いた年に D の色の歴史の錨ができ、片がその年で終わる（FR-44）。 */
const named = (f: Feature, name: string): Feature => ({ ...withName(f, name), color: createColorInfo(false, '#102030', '#405060', '#708090') });

/** H と D が隣り合い、離れて Z がある。`domain` なら、H と D は国 P（1000〜1700 年、1900 年に戻る）の州と直轄領。 */
function world(domain: boolean): DomainProject {
  const parent = domain ? 'P' : undefined;
  const h = leafTile('H', 0, 0, 30, 30, parent);
  const d = leafTile('D', 30, 0, 30, 30, parent, [h]);
  const z = leafTile('Z', 66, 30, 9, 12);
  const own = named(d.feature, domain ? 'P 直轄領' : 'D');
  const country = [named(aggregate('P'), 'P')];
  return {
    ...buildEmptyProject(),
    histories: [
      ...(domain ? [history('P', [{ year: 1000, end: 1700, features: country, vertices: [] }, { year: 1900, features: country, vertices: [] }])] : []),
      history('H', [{ year: 1000, features: [named(h.feature, 'H')], vertices: h.vertices }]),
      history('D', [{ year: 1000, features: [domain && own.kind === 'leaf' ? { ...own, directDomain: true } : own], vertices: d.vertices }]),
      history('Z', [{ year: 1000, features: [named(z.feature, 'Z')], vertices: z.vertices }]),
    ],
  };
}

const root = (app: AppBench): DomainProject => app.store.getState().domain;
async function open(app: AppBench, year: number, tool: string): Promise<void> {
  await app.click('tool-edit.select');
  await app.moveTo(year);
  act(() => { app.store.getState().setActiveFeature(null); });
  await app.flush();
  await app.click(tool);
}
async function saveAs(app: AppBench, name: string): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId('add-name'), { target: { value: name } }); });
  await app.flush();
  await app.click('add-save');
}
/** 1800 年に、D の角 (60,30) を Z の角へ吸着する。 */
async function snap(app: AppBench): Promise<void> {
  await open(app, 1800, 'tool-edit.vertex');
  act(() => { app.store.getState().setActiveFeature(featuresAt(root(app), Y(1800)).find((f) => String(f.id) === 'D')!.id); });
  await app.flush();
  await app.drag([60, 30], [66, 30]);
  expect(root(app).snapMarks ?? []).not.toHaveLength(0);
}
/** D を経度 51 で分割し、東の側を新しい地物「片」にする。 */
async function splitOnMap(app: AppBench, year: number): Promise<void> {
  await open(app, year, 'tool-edit.knife');
  for (const [lon, lat] of [[45, 15], [51, 45], [51, -10]] as const) await app.tap('knife-input-layer', lon, lat);
  await app.click('knife-confirm-cut');
  await waitFor(() => { expect(app.has('knife-confirm-inheritor')).toBe(true); });
  await app.click('knife-confirm-inheritor');
  await saveAs(app, '片');
}

async function cut(app: AppBench, year: number): Promise<void> {
  await splitOnMap(app, year);
  // 1800 年からの D の記録は分割する前の形なので、片との重なりを確認する（ふつうの面でも同じ）。片を
  // 残す。
  expect(app.has('conflict-dialog')).toBe(true);
  const choice = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')]
    .find((input) => input.closest('label')?.textContent?.includes('片'))!;
  act(() => { fireEvent.click(choice); });
  await app.flush();
  await app.click('conflict-apply');
  expect(app.has('conflict-dialog')).toBe(false);
}
/** 1750 年に、片と角を共有する面 K を描く。 */
async function drawK(app: AppBench): Promise<void> {
  await open(app, 1750, 'tool-add.area');
  for (const [lon, lat] of [[60, 0], [72, 0], [72, 24], [60, 30]] as const) await app.tap('add-input-layer', lon, lat);
  await app.click('add-complete');
  if (app.has('add-parent')) {
    act(() => { fireEvent.change(screen.getByTestId('add-parent'), { target: { value: '' } }); });
    await app.flush();
  }
  await saveAs(app, 'K');
}
/** その年の地物ごとの角（座標だけ）。国が続く間の「P 直轄領」と、ふつうの面の「D」は同じ名前で書く。 */
function corners(r: DomainProject, year: number): string[] {
  const store = verticesAt(r, Y(year));
  return featuresAt(r, Y(year)).flatMap((f) => (f.kind !== 'leaf' ? [] : [
    `${f.attributes.name.replace('P 直轄領', 'D')} ${f.shape.rings.map((ring) => ring.vertexIds.map((id) => {
      const { lon, lat } = getVertex(store, id)!.coordinate;
      return `(${String(lon)},${String(lat)})`;
    }).sort().join(' ')).join(' | ')}`,
  ])).sort();
}

it('最後の州が終了したら地図で国の頂点を動かし、国を分割できる（B252・B259）', async () => {
  const base = world(true);
  const h = leafTile('H', 0, 0, 30, 30, 'P');
  const before = {
    ...base,
    histories: [
      history('P', [{ year: 1000, features: [named(aggregate('P'), 'P')], vertices: [] }]),
      history('H', [{ year: 1000, end: 1300, features: [named(h.feature, 'H')], vertices: h.vertices }]),
      ...base.histories.slice(2),
    ],
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, before);
  await app.click('mode-view');
  await open(app, 1400, 'tool-edit.vertex');
  const country = featuresAt(root(app), Y(1400)).find(f => f.attributes.name === 'P')!;
  act(() => { app.store.getState().setActiveFeature(country.id); });
  await app.flush();
  await app.drag([60, 30], [56, 20]);
  expect(corners(root(app), 1400).find(x => x.startsWith('P '))).toContain('(56,20)');
  expect(corners(root(app), 1200)).toEqual(corners(before, 1200));
  await splitOnMap(app, 1500);
  expect(corners(root(app), 1500).filter(x => /^(P|片) /.test(x))).toHaveLength(2);
  // 同じ辺の上に切り口が加わる（FR-95）。古い年の四隅は動かない。
  expect(corners(root(app), 1200).find(x => x.startsWith('D '))).toBe('D (30,0) (30,30) (51,0) (60,0) (60,30)');
  expect(checkConsistency(root(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
});

it.each([1750, 1200])('1800 年に吸着した後、%i 年に分割し、角を共有する面を後から描いても、描いた面との重なりを聞かれない', async (year) => {
  const seen: string[][][] = [];
  for (const domain of [true, false]) {
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(domain));
    await app.click('mode-view');
    act(() => { app.store.getState().setGlobalDepth(3); });
    await app.flush();
    await snap(app);
    await cut(app, year);
    await drawK(app);
    expect(app.has('conflict-dialog')).toBe(false);
    const done = root(app);
    expect(corners(done, 1750).filter((x) => /^(K|片) /.test(x))).toHaveLength(2);
    expect(checkConsistency(done, getCalendar('gregorian')).inconsistencies).toEqual([]);
    // 片の角も K の角も、吸着先の (66,30) へ動く。
    for (const name of ['片', 'K']) expect(corners(done, 1850).find((x) => x.startsWith(`${name} `))).toContain('(66,30)');
    seen.push([1750, 1800, 1850].map((y) => corners(done, y)));
    cleanup();
  }
  expect(seen[0]).toEqual(seen[1]);
});

it('吸着した直轄領を 1750 年に分割し、片の角を動かしても、国が戻る 1900 年からの直轄領の角は変わらない', async () => {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, world(true));
  await app.click('mode-view');
  act(() => { app.store.getState().setGlobalDepth(3); });
  await app.flush();
  const before = corners(root(app), 1900);
  await snap(app);
  await cut(app, 1750);
  await open(app, 1750, 'tool-edit.vertex');
  act(() => { app.store.getState().setActiveFeature(featuresAt(root(app), Y(1750)).find((f) => f.attributes.name === '片')!.id); });
  await app.flush();
  await app.drag([60, 30], [56, 20]);
  expect(corners(root(app), 1750).find((x) => x.startsWith('片 '))).toContain('(56,20)');
  expect(corners(root(app), 1900)).toEqual(before);
  expect(checkConsistency(root(app), getCalendar('gregorian')).inconsistencies).toEqual([]);
});
