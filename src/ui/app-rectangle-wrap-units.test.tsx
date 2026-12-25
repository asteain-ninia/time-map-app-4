import { cleanup, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async load => {
  const actual = await load<typeof import('./state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});

it.each([
  { lon: -180, start: -170, finish: -1770, shortFinish: -190 },
  { lon: 176, start: 170, finish: 1770, shortFinish: 190 },
])('捕捉した$lon度側の矩形ドラッグで画面内にある4頂点を保つ', async ({ lon, start, finish, shortFinish }) => {
  const tile = leafTile('face', lon, 0, 4, 4);
  const empty = buildEmptyProject();
  const project: DomainProject = {
    ...empty,
    histories: [history('face', [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])],
    uiSettings: { ...empty.uiSettings!, project: { ...empty.uiSettings!.project, zoomMin: 2, zoomMax: 2 } },
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('tool-edit.vertex');
  const layer = screen.getByTestId('map-input-layer');
  expect(Number(layer.dataset.zoom)).toBe(2);
  expect(Number(layer.dataset.panX)).toBe(0);
  const expected = tile.vertices.map(v => String(v.id)).sort();
  const selected = () => [...app.store.getState().selection.vertexIds].map(String).sort();
  // まず画面内の通常の矩形で、同じ入口が実際に四隅を選べることを確かめる。
  await app.drag([start, -10], [shortFinish, 10]);
  expect(selected()).toEqual(expected);
  expect(app.store.getState().selection.vertexOwner).toBe('face');
  // ポインター捕捉中に画面外へ出た同じ座標列を送る。jsdom ではOSの捕捉そのものは再現しない。
  // 800px幅、2px/度、開始x=60/740→終了x=-3140/3940。元版は選択を全て消してしまう。
  await app.tap('map-input-layer', start, -10);
  expect(selected()).toEqual([]);
  const before = app.store.getState().camera;
  await app.drag([start, -10], [finish, 10]);
  expect(selected()).toEqual(expected);
  expect(app.store.getState().selection.vertexOwner).toBe('face');
  expect(app.store.getState().camera).toEqual(before);
});
