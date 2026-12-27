// 重なりの解決で削った角を、残した面が同じ頂点で引くこと。App の保存・重なりの板・結合・頂点の移動を通して確かめる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { referencedVertexIds } from '../domain/feature';
import { asFeatureId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });
vi.setConfig({ testTimeout: 30_000 });

type Point = readonly [number, number];
const root = (app: AppBench) => app.store.getState().domain;

function tile(id: string, points: readonly Point[]) {
  const ids = points.map((_, i) => `${id}${String(i)}`);
  return {
    features: [withName(leafOf(id, ids), id)],
    vertices: verts(points.map(([lon, lat], i) => [ids[i]!, lon, lat] as const)),
  };
}

const open = (histories: DomainProject['histories']) =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, { ...buildEmptyProject(), histories });

/** 開いている重なりの板で、全部の行で `keep` を残して確定する。 */
async function keepAll(app: AppBench, keep: string): Promise<void> {
  const before = root(app);
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
  for (let i = 0; i < 8 && app.has('conflict-dialog'); i += 1) {
    const choices = [...screen.getByTestId('conflict-dialog').querySelectorAll('input[type=radio][data-testid^="policy-"]')]
      .filter((el) => el.getAttribute('data-testid')!.endsWith(`-${keep}`));
    for (const el of choices) act(() => { fireEvent.click(el); });
    await app.flush();
    expect(screen.getByTestId('conflict-apply')).not.toBeDisabled();
    await app.click('conflict-apply');
    await waitFor(() => {
      if (!app.has('conflict-dialog')) return;
      expect(screen.getByTestId('conflict-apply')).toHaveAttribute('aria-busy', 'false');
      expect(app.has('conflict-rejection'), app.text('conflict-rejection')).toBe(false);
      expect(document.querySelector('[data-testid^="conflict-row-"][data-state="unresolved"]')).not.toBeNull();
    });
  }
  expect(root(app)).not.toBe(before);
  expect(app.has('conflict-dialog')).toBe(false);
}

/** 1150 年に終わる面 `B` の終わりを外して保存し、出た重なりを B を残して解決する。 */
async function extendB(app: AppBench): Promise<void> {
  await app.moveTo(1100);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(asFeatureId('B')));
  await app.flush();
  act(() => { fireEvent.click(document.querySelector('[data-testid^="anchor-interval-end-"][data-testid$="-clear"]')!); });
  await app.flush();
  await app.click('save-button');
  await keepAll(app, 'B');
}

/** その年の A と B が、どちらも引いている頂点の場所。 */
function shared(app: AppBench, year: number): string[] {
  const [a, b] = ['A', 'B'].map((id) => {
    const feature = featureByIdAt(root(app), timePointYear(year), asFeatureId(id));
    return feature === undefined ? [] : [...referencedVertexIds(feature)];
  });
  const store = verticesAt(root(app), timePointYear(year));
  return a!.filter((id) => b!.includes(id)).map((id) => {
    const { lon, lat } = store.byId.get(id)!.coordinate;
    return `${String(lon)},${String(lat)}`;
  });
}

it('細い三角形の先で、どちらの辺にも乗る角を三角形も引き、その年の 2 つの面を結合できる', async () => {
  const a: readonly Point[] = [
    [109.3322534, 10.5288226], [108.2307491, 11.6387813], [105.4349329, 9.0658407], [106.973772, 7.8588699], [108.374174, 9.0876807],
  ];
  const later = a.map((p, i): Point => (i === 3 ? [107.173772, 7.9588699] : p));
  const app = await open([
    hist('A', [{ year: 1150, ...tile('A', a) }, { year: 1300, ...tile('A', later) }]),
    hist('B', [{ year: 1000, end: 1150, ...tile('B', [[106.9737713, 7.8588703], [106.4791563, 12.7768306], [106.4791569, 12.776828]]) }]),
  ]);
  await extendB(app);
  expect(shared(app, 1150)).toContain('106.9737713,7.8588705');

  await app.moveTo(1150);
  await app.click('ledger-mark-A');
  await app.click('ledger-mark-B');
  await app.click('tool-edit.merge');
  await app.click('merge-confirm');
  await app.click('merge-parent-none');
  await app.click('merge-property-new');
  act(() => { fireEvent.change(screen.getByTestId('merge-property-new-name'), { target: { value: '合成' } }); });
  await app.flush();
  await app.click('merge-options-confirm');
  await waitFor(() => expect(root(app).origins).toHaveLength(1));
});

it('より新しい年にだけ位置の違う角も、その年の歴史の錨ができた後に残した面へ入り、動かすと両方の面が付いてくる', async () => {
  const a: readonly Point[] = [
    [-51.4424338, 4.6704614], [-51.1756797, 2.1827191], [-45.1109231, 2.6027826], [-45.8271059, 5.6488589], [-48.8049675, 5.5133583],
  ];
  const later = a.map((p, i): Point => (i === 3 ? [-45.8271061, 5.6488586] : p));
  const app = await open([
    hist('A', [{ year: 1150, ...tile('A', a) }, { year: 1300, ...tile('A', later) }]),
    hist('B', [{ year: 1000, end: 1150, ...tile('B', [[-52.6235472, 1.0091621], [-50.1247988, -0.9898995], [-45.8271058, 5.6488591]]) }]),
  ]);
  await extendB(app);
  expect(shared(app, 1300)).toContain('-45.8271061,5.6488586');

  await app.moveTo(1300);
  await app.click('tool-edit.select');
  act(() => {
    app.store.getState().setActiveFeature(asFeatureId('A'));
    app.store.getState().updateAppSetting('snapDistancePx', 0);
  });
  await app.flush();
  await app.click('tool-edit.vertex');
  await app.drag([-45.8271061, 5.6488586], [-42.8271061, 8.6488586]);
  for (const year of [1300, 1400]) expect(shared(app, year)).toContain('-42.8271061,8.6488586');
});
