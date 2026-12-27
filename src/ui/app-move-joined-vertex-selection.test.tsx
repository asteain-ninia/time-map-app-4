// 選んだ頂点を、吸着せずに隣の角とちょうど同じ位置へドラッグして、隣の頂点に替わった後の選択（要件定義書 §4.7 の原則 9）。
// 画面の操作で、そのまま確定したときと、重なりを解決してから確定したときを確かめる。
//
//   npx vitest run src/ui/app-move-joined-vertex-selection.test.tsx

import { act, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND } from '../domain/feature';
import type { DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { getVertex } from '../domain/vertex';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt, verticesAt } from './live-lookup';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const tile = (id: string, w: number, s: number, width: number, height: number) => {
  const { feature, vertices } = leafTile(id, w, s, width, height);
  return history(id, [{ year: 1000, features: [withName(feature, id)], vertices }]);
};
const cornerAt = (app: AppBench, id: string, lon: number, lat: number): string | undefined => {
  const [root, at] = [app.store.getState().domain, timePointYear(1100)];
  const f = featureByIdAt(root, at, fid(id));
  if (f?.kind !== FEATURE_KIND.Leaf) return undefined;
  const store = verticesAt(root, at);
  return f.shape.rings[0]!.vertexIds.find((v) => {
    const c = getVertex(store, v)!.coordinate;
    return c.lon === lon && c.lat === lat;
  });
};
const selected = (app: AppBench): string[] => [...app.store.getState().selection.vertexIds].map(String);

it.each([['そのまま確定する', false], ['重なりを解決して確定する', true]] as const)('%sと、隣の頂点に替わった頂点を選んだままで、取り消し・やり直しの後も選んだまま', async (_, overlaps) => {
  // a の角 (20,20) を、n の角 (28,20) へ動かす。b があれば、動かした a の東の辺が b に重なる。
  const histories = [tile('a', 0, 0, 20, 20), tile('n', 28, 20, 10, 10), ...(overlaps ? [tile('b', 23, 10, 10, 5)] : [])];
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, { ...buildEmptyProject(), histories });
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('feature-list-item-a');
  await app.click('tool-edit.vertex');
  act(() => app.store.getState().setSnapSettings({ enabled: false }));
  await app.flush();
  const before = cornerAt(app, 'a', 20, 20)!;
  // 押してその場で離すと、頂点を選ぶ。
  await app.drag([20, 20], [20, 20]);
  expect(selected(app)).toEqual([before]);
  await app.drag([20, 20], [28, 20]);
  if (overlaps) {
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('statusbar-result')).toBe(true));
    for (const choice of document.querySelectorAll('[data-testid^="policy-"][data-testid$="-a"]')) {
      act(() => fireEvent.click(choice));
      await app.flush();
    }
    await app.click('conflict-apply');
  }
  await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
  const corner = cornerAt(app, 'n', 28, 20);
  expect(corner).toBeDefined();
  expect(cornerAt(app, 'a', 28, 20)).toBe(corner);
  expect(selected(app)).toEqual([corner]);
  await app.key('z', { ctrlKey: true });
  expect(cornerAt(app, 'a', 20, 20)).toBe(before);
  expect(selected(app)).toEqual([before]);
  await app.key('y', { ctrlKey: true });
  expect(cornerAt(app, 'a', 28, 20)).toBe(corner);
  expect(selected(app)).toEqual([corner]);
});
