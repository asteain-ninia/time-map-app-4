// 地物一覧のチェックは「まとめて変更する相手」である。画面に出ている相手と、実際に変更される相手を一致させる。
// 別のファイル・通史の一覧・同じ年のまま存在しなくなった地物で、食い違わないことを App 全体で確かめる。

import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
import { timePointYear } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';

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

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const store = (): StoreApi<SessionStore<DomainProject>> =>
  captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>;
const marks = (): string[] => [...store().getState().ledger.marked].sort();

function tile(id: string, lon: number, name: string, start = 1000): FeatureHistory {
  const t = leafTile(id, lon, 0, 20, 20);
  return history(id, [
    {
      year: start,
      features: [withName(t.feature, name)],
      vertices: t.vertices,
    },
  ]);
}

const project = (...histories: FeatureHistory[]): DomainProject => ({
  ...buildEmptyProject(),
  histories,
});

async function mountAt1100(root: DomainProject): Promise<AppBench> {
  const app = await mountApp(store, root);
  goTo(1100);
  await app.flush();
  await app.click('mode-view'); // 開いた直後は表示だけなので、編集できる状態にする。
  await app.flush();
  return app;
}

function goTo(year: number): void {
  store().getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
}

describe('地物一覧のチェックの範囲', () => {
  it.each([
    ['list-mode-current', 'ledger-marks-none'],
    ['list-mode-current', 'ledger-marks-clear'],
    ['list-mode-history', 'ledger-marks-clear'],
  ])('B1108: %s の %s を Enter で押してチェックがなくなっても一覧で続けられる', async (mode, button) => {
    const app = await mountAt1100(project(tile('a', 0, '港'), tile('b', 50, '港')));
    const user = userEvent.setup();
    await app.click('feature-list-item-a');
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click(mode);
    expect(marks()).toEqual(['a', 'b']);
    const list = screen.getByTestId('ledger-scroller');
    list.focus();
    await user.tab({ shift: true });
    if (button === 'ledger-marks-none') await user.tab({ shift: true });
    expect(screen.getByTestId(button)).toHaveFocus();
    await user.keyboard('{Enter}');
    await app.flush();
    expect(marks()).toEqual([]);
    expect(app.has('ledger-marks')).toBe(false);
    expect(app.text('app-active-feature')).toBe('a');
    expect(list).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    if (mode === 'list-mode-history') {
      expect(screen.getByTestId('event-list-item-anchor-a-0')).toHaveFocus();
    } else {
      expect(app.text('app-active-feature')).toBe('b');
    }
  });

  it('別のファイルを開くと、同じ ID の地物があってもチェックは残らない', async () => {
    const app = await mountAt1100(project(tile('a', 0, 'A'), tile('b', 50, 'B')));
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    expect(marks()).toEqual(['a', 'b']);

    // 開いた直後の年（0 年）に地物が存在するファイル。
    await app.open(project(tile('a', 0, '別世界', -10), tile('c', 50, 'C', -10)));

    expect(app.text('feature-list-item-a')).toContain('別世界');
    expect(marks()).toEqual([]);
    expect(app.has('ledger-marked-count')).toBe(false);
  });

  it('通史の一覧では、表示中のすべてへのチェックと解除を出さない', async () => {
    const app = await mountAt1100(project(tile('a', 0, 'A'), tile('b', 50, 'B')));
    await app.click('ledger-mark-a');
    expect(app.has('ledger-marks-all')).toBe(true);

    await app.click('list-mode-history');
    expect(app.has('ledger-marks-all')).toBe(false);
    expect(app.has('ledger-marks-none')).toBe(false);
    // 件数と［チェックをすべて外す］は、どちらの一覧でも同じ相手を指すので残す。
    expect(app.has('ledger-marked-count')).toBe(true);
    await app.click('ledger-marks-clear');
    expect(marks()).toEqual([]);
  });

  it('この年で終了した地物は、チェックの件数に残らない', async () => {
    const app = await mountAt1100(project(tile('a', 0, 'A'), tile('b', 50, 'B')));
    await app.click('feature-list-item-b');
    await app.click('ledger-mark-a');
    await app.click('ledger-mark-b');
    await app.click('end-here');
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    await waitFor(() => expect(app.has('ledger-row-b')).toBe(false));

    expect(marks()).toEqual(['a']);
  });

  it('終了の取り消しとやり直しで地物が消えて戻っても、外れたチェックは戻らない', async () => {
    const app = await mountAt1100(project(tile('a', 0, 'A'), tile('b', 50, 'B')));
    await app.click('feature-list-item-b');
    await app.click('end-here');
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    await waitFor(() => expect(app.has('ledger-row-b')).toBe(false));
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await waitFor(() => expect(app.has('ledger-row-b')).toBe(true));
    await app.click('ledger-mark-b');
    expect(marks()).toEqual(['b']);

    await app.key('y', { ctrlKey: true, code: 'KeyY' });
    await waitFor(() => expect(app.has('ledger-row-b')).toBe(false));
    expect(marks()).toEqual([]);
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    await waitFor(() => expect(screen.getByTestId('ledger-mark-b')).toBeTruthy());
    expect((screen.getByTestId('ledger-mark-b') as HTMLInputElement).checked).toBe(false);
  });
});
