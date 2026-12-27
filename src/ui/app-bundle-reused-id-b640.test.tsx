// B640: 作業リストに入っている地物を全部の年から削除した後に、別の国に新しい直轄領ができても、その直轄領は
// 作業リストの一員にならない。採番は同じ記録から同じ番号を出すので、削除した番号を避けないと、同じ番号がまた付く。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence/index';
import { deterministicMint } from '../domain/promotion/materialize-over-time';
import type { SaveRequest } from '../shell/ipc/contract';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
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

let written: SaveRequest[] = [];

beforeEach(() => {
  written = [];
  // 作業リストの行への移動が呼ぶ（jsdom には無い）。
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const b = leafTile('B', 60, 40, 10, 10);
const B_HISTORY = history('B', [{ year: 1000, features: [withName(b.feature, 'B国')], vertices: b.vertices }]);
const c = leafTile('C', -60, 40, 10, 10);
const C_HISTORY = history('C', [{ year: 1000, features: [withName(c.feature, 'C州')], vertices: c.vertices }]);
/** B国と C州だけの記録で、次の直轄領に付く番号。 */
const NEXT_ID = deterministicMint({ histories: [B_HISTORY, C_HISTORY] })('f');

/** 作業リストに入っている旧領（番号は {@link NEXT_ID}）と、離れた所の B国・C州。 */
async function open(): Promise<AppBench> {
  const old = leafTile(NEXT_ID, 0, 0, 10, 10);
  const project: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history(NEXT_ID, [{ year: 1000, features: [withName(old.feature, '旧領')], vertices: old.vertices }]),
      B_HISTORY,
      C_HISTORY,
    ],
    bundles: [
      {
        presetId: null,
        label: '^旧領$',
        kind: 'expression',
        expression: '^旧領$',
        cursor: 0,
        createdAt: '2026-12-25T00:00:00.000Z',
        members: [{ featureId: NEXT_ID, baselineName: '旧領', baselineKindLabel: '' }],
      },
    ],
  };
  const save = async (request: SaveRequest): Promise<{ ok: true; path: string }> => {
    written.push(request);
    return { ok: true, path: '/tmp/bench.gimoza' };
  };
  const app = await mountApp(
    () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
    project,
    (bench) => Object.assign(bench.api, { save, saveAs: save }),
  );
  await app.moveTo(1200);
  await app.click('mode-view');
  expect(app.has('bundle-clear')).toBe(true);
  return app;
}

async function deleteOldLand(app: AppBench): Promise<void> {
  act(() => app.store.getState().setActiveFeature(app.store.getState().domain.histories[0]!.featureId));
  await app.flush();
  await app.key('Delete', { code: 'Delete' });
  await app.click('delete-impact-confirm');
  expect(ids(app)).toEqual(['B', 'C']);
}

/** B国の下に面を足す。B国の元の土地は、新しい直轄領になる。 */
async function addUnderB(app: AppBench): Promise<void> {
  await app.click('tool-add.area');
  for (const [x, y] of [[-40, -40], [-20, -40], [-20, -20]] as const) await app.tap('add-input-layer', x, y);
  await app.click('add-complete');
  fireEvent.change(screen.getByTestId('add-name'), { target: { value: '新しい州' } });
  act(() => {
    fireEvent.change(screen.getByTestId('add-parent'), { target: { value: 'B' } });
  });
  await app.click('add-save');
  // 保存は進行表示を出すため1コマ遅らせて走る（useDeferredCommit）。
  // 検査台の flush（マイクロタスクと setTimeout 0）だけでは、負荷が高いときに
  // 保存がまだ走っておらず、記録が B・C の2件のまま判定に進むことがある
  // （GitHub Actions の単体で実際に起きた）。新しい州と B国の直轄領が
  // できるまで待つ。
  await waitFor(() => expect(ids(app)).toHaveLength(4));
}

/** C州を B国の下へ移す。B国の元の土地は、新しい直轄領になる。 */
async function moveUnderB(app: AppBench): Promise<void> {
  await app.click('tool-edit.reparent');
  await app.tap('reparent-input-layer', -55, 45);
  await app.click('reparent-confirm');
  await app.click('reparent-parent-existing');
  await app.click('reparent-parent-existing-pick-item-B');
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
}

const ids = (app: AppBench): string[] => app.store.getState().domain.histories.map((h) => String(h.featureId));

/** B国の直轄領ができていて、作業リストにある番号も「済」の印も付いていない。 */
function expectNewLandOutsideBundle(app: AppBench, records = 4): void {
  expect(ids(app)).toHaveLength(records);
  expect(ids(app)).not.toContain(NEXT_ID);
  expect(app.has('bundle-clear')).toBe(true);
  expect(document.querySelectorAll('[data-testid^="ledger-done-"]')).toHaveLength(0);
}

const undo = (app: AppBench): Promise<void> => app.key('z', { ctrlKey: true, code: 'KeyZ' });
const redo = (app: AppBench): Promise<void> => app.key('y', { ctrlKey: true, code: 'KeyY' });

describe('B640: 削除した地物の番号を、新しい直轄領に付けない', () => {
  it('削除した直後', async () => {
    const app = await open();
    await deleteOldLand(app);
    await addUnderB(app);
    expectNewLandOutsideBundle(app);
  });

  it('所属変更で直轄領ができるとき', async () => {
    const app = await open();
    await deleteOldLand(app);
    await moveUnderB(app);
    expectNewLandOutsideBundle(app, 3);
  });

  it('削除して保存し、続けて編集するとき', async () => {
    const app = await open();
    await deleteOldLand(app);
    await app.key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' });
    expect(written).toHaveLength(1);
    await addUnderB(app);
    expectNewLandOutsideBundle(app);
  });

  it('削除を取り消してやり直した後', async () => {
    const app = await open();
    await deleteOldLand(app);
    await undo(app);
    expect(ids(app)).toContain(NEXT_ID);
    await redo(app);
    expect(ids(app)).toEqual(['B', 'C']);
    await addUnderB(app);
    expectNewLandOutsideBundle(app);
  });

  it('削除して保存し、開き直した後', async () => {
    const app = await open();
    await deleteOldLand(app);
    await app.key('s', { ctrlKey: true, shiftKey: true, code: 'KeyS' });
    const file = written.at(-1)!;
    // 無くなった番号の覚えは保存しない。作業リストが持つ番号から作り直す。
    expect(file.manifest).not.toHaveProperty('retiredFeatureIds');
    app.api.next = async () => ({ ...file, ok: true, path: '/tmp/bench.gimoza' });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await app.moveTo(1200);
    await app.click('mode-view');
    await addUnderB(app);
    expectNewLandOutsideBundle(app);
  });
});
