// 「頂点」ツールで隣の面情報に関わる操作を、画面の配線を通して確かめる（FR-80・FR-28）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { FakeContext2D } from '../render/fake-canvas';
import { buildEmptyProject } from './file-ops/save-context';
import { clientOf, mountApp } from './fixtures-app-bench';
import { SLIDE_HIGHLIGHT_STYLE } from './map/slide-highlight';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (load) => {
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

type Tile = ReturnType<typeof leafTile>;

async function start(tiles: readonly Tile[]) {
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: tiles.map((t) => history(String(t.feature.id), [{ year: 1000, features: [t.feature], vertices: t.vertices }])),
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1100);
  await app.click('mode-view');
  return app;
}

it.each(['a', 'b'])('境を共有する 2 つの面情報のうち %s を選んで囲むと、共有の頂点がその面情報のものとして選ばれる', async (id) => {
  const a = leafTile('a', 0, 0, 40, 40);
  const app = await start([a, leafTile('b', 40, 0, 40, 40, undefined, [a])]);
  await app.click(`feature-list-item-${id}`);
  await app.click('tool-edit.vertex');
  await app.drag([30, -12], [50, 52]);
  const { selection } = app.store.getState();
  expect(selection.vertexOwner).toBe(id);
  expect([...selection.vertexIds].sort()).toEqual(['v-a-1', 'v-a-2']);
});

it('隣の面情報の内部へ頂点を引くと、止めている辺が赤い線で出て、離すと消える', async () => {
  const app = await start([leafTile('a', 0, 0, 30, 30), leafTile('b', 50, -20, 30, 70)]);
  await app.click('feature-list-item-a');
  await app.click('tool-edit.vertex');
  /** canvas ごとの、最後に消してから描いた線の色。古い内容の描き直しが後から来ても、いま出ている線だけを見られる。 */
  const strokesOf = new Map<FakeContext2D, string[]>();
  let drawn = 0;
  vi.spyOn(FakeContext2D.prototype, 'clearRect').mockImplementation(function clear(this: FakeContext2D) {
    strokesOf.set(this, []);
  });
  vi.spyOn(FakeContext2D.prototype, 'stroke').mockImplementation(function record(this: FakeContext2D) {
    drawn += 1;
    strokesOf.set(this, [...(strokesOf.get(this) ?? []), this.strokeStyle]);
  });
  const redLines = (): number =>
    [...strokesOf.values()].flat().filter((color) => color === SLIDE_HIGHLIGHT_STYLE.stroke).length;
  const layer = screen.getByTestId('map-input-layer');
  /** 描き直しは次の描画フレームまでまとめられるので、`check` が通るまで待つ。GitHub の PC では既定の 1 秒で足りないことがある。 */
  const until = (check: () => void): Promise<void> => act(async () => { await vi.waitFor(check, 10_000); });
  const press = { button: 0, buttons: 1, pointerId: 1 };
  act(() => { fireEvent.pointerDown(layer, { ...press, ...clientOf(30, 30) }); });
  const before = drawn;
  act(() => { fireEvent.pointerMove(layer, { ...press, ...clientOf(40, 20) }); });
  await until(() => { expect(drawn).toBeGreaterThan(before); });
  expect(redLines()).toBe(0);
  act(() => { fireEvent.pointerMove(layer, { ...press, ...clientOf(65, 15) }); });
  await until(() => { expect(redLines()).toBeGreaterThan(0); });
  act(() => { fireEvent.pointerUp(layer, { button: 0, pointerId: 1, ...clientOf(65, 15) }); });
  await until(() => { expect(redLines()).toBe(0); });
});
