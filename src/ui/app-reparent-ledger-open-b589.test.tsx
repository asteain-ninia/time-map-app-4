// B589: 所属変更を確定したら、地物一覧で移した先の上位領域の行と、その祖先の行を開く。
// 取り消し・やり直し・年の移動では、一覧の開閉を変更しない。実際の App で、画面と同じ入口から確かめる。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { withParentId, type Feature } from '../domain/feature';
import type { DomainProject } from '../domain/persistence/index';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type History = DomainProject['histories'][number];
const X = leafTile('x', 0, 0, 10, 10);
const C = leafTile('c', 40, 0, 10, 10);
const D = leafTile('d', 60, 0, 10, 10);
const E = leafTile('e', 80, 0, 10, 10);

const leaf = (tile: ReturnType<typeof leafTile>, name: string, parent?: string): History =>
  history(String(tile.feature.id), [
    {
      year: 1000,
      features: [withName(withParentId(tile.feature, parent === undefined ? undefined : fid(parent)), name)],
      vertices: tile.vertices,
    },
  ]);
const group = (id: string, name: string, children: readonly string[], parent?: string): History =>
  history(id, [
    { year: 1000, features: [withName(aggregate(id, children, parent), name)] satisfies Feature[], vertices: [] },
  ]);

/** 連邦 q ＞ 国 p ＞ 州 c、国 r ＞ 州 d・e、どこにも属さない x。一覧の行はどれも閉じている。 */
const WORLD: readonly History[] = [
  leaf(X, '甲'),
  leaf(C, '丙', 'p'),
  leaf(D, '丁', 'r'),
  leaf(E, '戊', 'r'),
  group('p', '国', ['c'], 'q'),
  group('q', '連邦', ['p']),
  group('r', '別の国', ['d', 'e']),
];

async function mount(): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...WORLD],
  });
  await app.moveTo(1200);
  await app.click('mode-view');
  return app;
}

/** 一覧でチェックを付けた地物を、所属のツールで `parent` の下へ移す。 */
async function moveMarked(app: AppBench, marks: readonly string[], parent: string, openFirst: readonly string[]): Promise<void> {
  for (const id of marks) await app.click(`ledger-mark-${id}`);
  // 確定してもツールは構えたままなので、2 回目は押し直さない（押すとツールを終了する）。
  if (screen.getByTestId('tool-edit.reparent').getAttribute('aria-pressed') !== 'true') {
    await app.click('tool-edit.reparent');
  }
  await app.click('reparent-confirm');
  for (const id of openFirst) await app.click(`reparent-parent-existing-pick-expand-${id}`);
  await app.click(`reparent-parent-existing-pick-item-${parent}`);
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog'), app.text('reparent-options-message')).toBe(false));
}

/** 重なりの解決で、`loser` でない方を残して［適用］する。 */
async function resolveAgainst(app: AppBench, loser: string): Promise<void> {
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('statusbar-result')).toBe(true));
  const inputs = [...document.querySelectorAll<HTMLInputElement>('[data-testid="conflict-dialog"] input[data-testid^="policy-"]')];
  for (const name of new Set(inputs.map((input) => input.name))) {
    const kept = inputs.find((input) => input.name === name && !input.dataset['testid']!.endsWith(`-${loser}`));
    act(() => {
      fireEvent.click(kept!);
    });
  }
  await app.flush();
  await app.click('conflict-apply');
  await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
}

/** 一覧の行が開いているか（行が出ていなければ null）。 */
function opened(id: string): boolean | null {
  const row = screen.queryByTestId(`ledger-row-${id}`);
  if (row === null) return null;
  return row.getAttribute('aria-expanded') === 'true';
}
const shown = (id: string): boolean => screen.queryByTestId(`ledger-row-${id}`) !== null;

describe('B589: 所属変更の後、地物一覧で移した先の上位領域の行を開く', () => {
  it('チェックを付けて移すと、移した先の行と、閉じていた祖先の行が開き、移した地物の行が表示される', async () => {
    const app = await mount();
    expect(opened('q')).toBe(false);
    expect(shown('p')).toBe(false);

    await moveMarked(app, ['x'], 'p', ['q']);

    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('x')).toBe(true);
    // 関係のない行は開かない。
    expect(opened('r')).toBe(false);
  });

  it('同じ地物を続けて別の上位領域へ移しても、2 回目に移した先の行が開く', async () => {
    const app = await mount();
    await moveMarked(app, ['x'], 'r', []);
    expect(opened('r')).toBe(true);
    expect(shown('x')).toBe(true);

    await moveMarked(app, ['x'], 'p', ['q']);

    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('x')).toBe(true);
  });

  it('自分で閉じた行へ移したときも、その行を開く', async () => {
    const app = await mount();
    await app.click('ledger-expand-r');
    await app.click('ledger-expand-r');
    expect(opened('r')).toBe(false);

    await moveMarked(app, ['x'], 'r', []);

    expect(opened('r')).toBe(true);
    expect(shown('x')).toBe(true);
  });

  it('重なりの解決を通った確定でも、移した先の行が開く', async () => {
    // b は面 p の東の端に重なっている（開くときの修復で「そのまま残す」）。x を p の下へ移すと、p の土地が直轄領に
    // なって b と重なり、重なりの解決を通る。x は閉じた g の下にあり、選択して一度 g を開いて表示してある。
    const p = leafTile('p', 0, 0, 40, 40);
    const x = leafTile('x', -10, 0, 10, 40, undefined, [p]);
    const b = leafTile('b', 30, 10, 5, 5);
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
      ...buildEmptyProject(),
      histories: [leaf(p, '面'), leaf(x, '甲', 'g'), group('g', '元の国', ['x']), leaf(b, '乙')],
    });
    if (app.has('repair-dialog')) await app.click('repair-apply');
    await app.moveTo(1200);
    await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('x')));
    await app.flush();
    expect(opened('g')).toBe(true);
    expect(shown('x')).toBe(true);

    await app.click('ledger-mark-x');
    await app.click('tool-edit.reparent');
    await app.click('reparent-confirm');
    await app.click('reparent-parent-existing-pick-item-p');
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    await app.click('reparent-options-confirm');
    await resolveAgainst(app, 'b');

    expect(opened('p')).toBe(true);
    expect(shown('x')).toBe(true);
  });

  it('選択している地物の上位領域の行は、三角を 1 回押すと閉じる', async () => {
    const app = await mount();
    await app.click('ledger-expand-r');
    await app.click('feature-list-item-d');
    expect(String(app.store.getState().activeFeature)).toBe('d');

    await app.click('ledger-expand-r');

    expect(opened('r')).toBe(false);
  });

  it('閉じた上位領域の下の地物を選択したときは、今までどおり祖先の行を開く', async () => {
    const app = await mount();
    expect(shown('c')).toBe(false);

    act(() => app.store.getState().setActiveFeature(fid('c')));
    await app.flush();

    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('c')).toBe(true);
  });

  it('絞り込みで表示した地物を選択してから絞り込みを消すと、祖先の行を開いて選択した行を表示する', async () => {
    const app = await mount();
    act(() => {
      fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '丙' } });
    });
    await app.flush();
    expect(shown('c')).toBe(true);
    await app.click('feature-list-item-c');
    expect(String(app.store.getState().activeFeature)).toBe('c');

    act(() => {
      fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '' } });
    });
    await app.flush();

    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('c')).toBe(true);
  });

  it('［一覧］の並びで選択してから［階層］の並びへ戻すと、祖先の行を開いて選択した行を表示する', async () => {
    const app = await mount();
    await app.click('list-shape-flat');
    await app.click('feature-list-item-c');
    expect(String(app.store.getState().activeFeature)).toBe('c');

    await app.click('list-shape-tree');

    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('c')).toBe(true);
  });

  it('取り消し・やり直し・年の移動では、一覧の開閉を変更しない', async () => {
    const app = await mount();
    await moveMarked(app, ['x'], 'r', []);
    // 移した後に、利用者が自分で行を閉じる。
    await app.click('ledger-expand-r');
    expect(opened('r')).toBe(false);
    const ledgerBefore = app.store.getState().ledger;

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(opened('r')).toBe(false);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(opened('r')).toBe(false);
    await app.moveTo(1300);
    expect(opened('r')).toBe(false);
    await app.moveTo(1200);
    expect(opened('r')).toBe(false);

    const ledgerAfter = app.store.getState().ledger;
    expect([...ledgerAfter.expanded]).toEqual([...ledgerBefore.expanded]);
    expect([...ledgerAfter.collapsed]).toEqual([...ledgerBefore.collapsed]);
    expect([...ledgerAfter.revealed]).toEqual([...ledgerBefore.revealed]);
  });

  it('取り消しで元の上位領域の下へ戻っても、利用者が閉じた行を開き直さない', async () => {
    const app = await mount();
    await app.click('ledger-expand-r');
    await moveMarked(app, ['d'], 'p', ['q']);
    expect(opened('q')).toBe(true);
    expect(opened('p')).toBe(true);
    expect(shown('d')).toBe(true);
    // 移した後に、元の上位領域と、移した先の祖先を利用者が閉じる。
    await app.click('ledger-expand-r');
    await app.click('ledger-expand-q');
    expect(opened('r')).toBe(false);
    expect(opened('q')).toBe(false);

    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(opened('r')).toBe(false);
    expect(opened('q')).toBe(false);
    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    expect(opened('r')).toBe(false);
    expect(opened('q')).toBe(false);
    await app.moveTo(900);
    await app.moveTo(1200);
    expect(opened('r')).toBe(false);
    expect(opened('q')).toBe(false);
  });
});
