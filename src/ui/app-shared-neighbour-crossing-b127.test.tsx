// B127: 隣と共有する頂点を引いて、隣の輪郭が自分と交わっても、重なりの解決を開く。解決の後の形に交差が残れば断り、
// 残らなければ確定する。App を丸ごと描いて画面の操作から確かめる（実機は `e2e/inc8e-drag-conflict.spec.ts`）。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { serialize, type DomainProject } from '../domain/persistence/index';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';
import { RING_BREAK_PHRASE_TEXT } from './strings';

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

// 画面を丸ごと描くので、PC が混んでいると 1 件が既定の 5 秒を超える。
vi.setConfig({ testTimeout: 30_000 });
afterEach(cleanup);

const A = leafTile('a', -20, -10, 20, 20);
const B = leafTile('b', 0, -10, 20, 20, undefined, [A]);

/** a と b が共有する角 (0,10) を、a を選んで `to` まで引く。 */
async function pullSharedCorner(to: readonly [number, number]): Promise<AppBench> {
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [A, B].map(({ feature, vertices }) => history(String(feature.id), [
      { year: 1000, features: [{ ...feature, color: withAutoColorEnabled(feature.color, false) }], vertices },
    ])),
  };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);
  await app.moveTo(1000);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  await app.click('tool-edit.vertex');
  await app.drag([0, 10], to);
  return app;
}
const rootOf = (app: AppBench): DomainProject => app.store.getState().domain;
async function keep(app: AppBench, id: string): Promise<void> {
  const radio = document.querySelector<HTMLInputElement>(`[data-testid="conflict-dialog"] input[data-testid^="policy-"][data-testid$="-${id}"]`)!;
  act(() => { fireEvent.click(radio); });
  await app.flush();
  await app.click('conflict-apply');
}

it('b の上を回して右の外へ引くと、重なりの解決が開く。b を残すと断り、b を削ると確定し、取り消し 1 回で戻る', async () => {
  const app = await pullSharedCorner([28, 13]);
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('statusbar-result')).toBe(true));
  const before = rootOf(app);

  await keep(app, 'b');
  await waitFor(() => expect(app.has('conflict-rejection')).toBe(true));
  expect(app.text('conflict-rejection')).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
  expect(rootOf(app)).toBe(before);
  expect(app.text('app-can-undo')).toBe('0');

  await app.click('conflict-retry');
  await keep(app, 'a');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
  expect(serialize(rootOf(app))).not.toEqual(serialize(before));
  expect(screen.getByTestId('app-can-undo').textContent).toBe('1');
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(serialize(rootOf(app))).toEqual(serialize(before));
});

it('b の中を通って右の外へ引くと、b の動かない右の辺で止まり、輪郭が交わる形は確定しない（FR-28・FR-32）', async () => {
  const app = await pullSharedCorner([44, 0]);
  expect(app.has('conflict-dialog')).toBe(false);
  expect(app.text('statusbar-result')).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
  expect(app.text('app-can-undo')).toBe('0');
});
