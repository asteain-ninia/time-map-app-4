// B733: 錨の削除は存続期間の保存ではない。実際の App の確定と履歴の文を固定する。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { checkConsistency, serialize, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { COMMAND_ID } from './shell/commands';
import { MENU_ITEM_LABELS } from './shell/strings';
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
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const calendar = getCalendar('gregorian');
const DELETE_DONE = '歴史の錨の削除を実行しました';
const DELETE_LABEL = '歴史の錨の削除';

function world(kind: 'plain' | 'conflict' | 'cascade'): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, kind === 'cascade' ? 'p' : undefined);
  const narrow = leafTile('a', 0, 0, 4, 10);
  const b = leafTile('b', 5, 0, 10, 10);
  const later = kind === 'plain' ? a : narrow;
  return {
    ...buildEmptyProject(),
    histories: [
      ...(kind === 'cascade' ? [history('p', [
        { year: 1000, end: 1500, features: [withName(aggregate('p'), '国ピー')], vertices: [] },
      ])] : []),
      history('a', [
        { year: 1000, ...(kind === 'cascade' ? { end: 1500 } : {}), features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: kind === 'cascade' ? 2000 : 1500, features: [withName(later.feature, 'エー改')], vertices: later.vertices },
      ]),
      ...(kind === 'conflict' ? [history('b', [
        { year: 1500, features: [withName(b.feature, 'ビー')], vertices: b.vertices },
      ])] : []),
    ],
  };
}

async function editing(root: DomainProject, year: number): Promise<AppBench> {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(year);
  await app.click('mode-view');
  act(() => app.store.getState().setActiveFeature(fid('a')));
  await app.flush();
  return app;
}

async function beginDelete(app: AppBench, index: number): Promise<void> {
  await app.click(`anchor-interval-summary-anchor-a-${index}`);
  await app.click(`anchor-interval-delete-anchor-a-${index}`);
  expect(app.has('anchor-delete-impact')).toBe(true);
}

const frame = (): string => screen.getByTestId('statusbar-undo').getAttribute('title') ?? '';
async function historyAction(app: AppBench, command: typeof COMMAND_ID.EditUndo | typeof COMMAND_ID.EditRedo): Promise<void> {
  await app.click('menu-edit');
  const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
  expect(item).toBeDefined();
  act(() => { fireEvent.click(item!); });
  await app.flush();
}

async function checkHistory(app: AppBench, before: DomainProject, label: string): Promise<void> {
  const after = app.store.getState().domain;
  expect(after).not.toBe(before);
  expect(app.text('app-can-undo')).toBe('1');
  expect.soft(frame()).toContain(label);
  await historyAction(app, COMMAND_ID.EditUndo);
  expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
  expect.soft(app.text('statusbar-result')).toContain(label);
  await historyAction(app, COMMAND_ID.EditRedo);
  expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
  expect.soft(app.text('statusbar-result')).toContain(label);
}

describe('B733: 錨の削除をその操作名で言う', () => {
  it.each([0, 1])('通常の削除（錨 %s）、取り消しとやり直し', async (index) => {
    const app = await editing(world('plain'), index === 0 ? 1100 : 1600);
    const before = app.store.getState().domain;
    await beginDelete(app, index);
    await app.click('anchor-delete-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    await beginDelete(app, index);
    await app.click('anchor-delete-impact-confirm');
    expect.soft(app.text('statusbar-result')).toContain(DELETE_DONE);
    expect.soft(app.text('statusbar-result')).not.toContain('存続期間の変更');
    expect(app.store.getState().domain.histories[0]?.series.entries).toHaveLength(1);
    await checkHistory(app, before, DELETE_LABEL);
  });

  it('上位領域も同時に消える場合は削除の文と影響の文を両方残す', async () => {
    const app = await editing(world('cascade'), 1100);
    const before = app.store.getState().domain;
    await beginDelete(app, 0);
    expect(app.text('anchor-delete-impact-cascaded')).toContain('国ピー');
    await app.click('anchor-delete-impact-confirm');
    expect.soft(app.text('statusbar-result')).toContain(`${DELETE_DONE}。`);
    expect.soft(app.text('statusbar-result')).toContain('国ピー');
    expect.soft(app.text('statusbar-result')).toContain('記録も同時に削除しました');
    expect.soft(app.text('statusbar-result')).not.toContain('存続期間を変更しました');
    expect(app.store.getState().domain.histories.map((h) => h.featureId)).toEqual([fid('a')]);
    await checkHistory(app, before, DELETE_LABEL);
  });

  it.each(['a', 'b'])('重なりを解く（%s を優先）: 削除と解消の文を両方残す', async (owner) => {
    const app = await editing(world('conflict'), 1600);
    const before = app.store.getState().domain;
    await beginDelete(app, 1);
    await app.click('anchor-delete-impact-confirm');
    expect(app.has('conflict-dialog')).toBe(true);
    await app.click('conflict-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    await beginDelete(app, 1);
    await app.click('anchor-delete-impact-confirm');
    act(() => { fireEvent.click(document.querySelector(`[data-testid^="policy-"][data-testid$="-${owner}"]`)!); });
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog'), app.text('conflict-dialog')).toBe(false));
    const text = app.text('statusbar-result');
    expect.soft(text).toContain(`${DELETE_DONE}。`);
    expect.soft(text).toContain('重なりを解消しました');
    expect.soft(text).not.toContain('存続期間の変更');
    expect(text.split(DELETE_DONE)).toHaveLength(2);
    // 解決を通ると V13 に従って取り消し枠は最後に行った「重なりの解消」を言う。
    await checkHistory(app, before, '重なりの解消');
  });

  it('この年で終了する成功文・履歴は従来のまま', async () => {
    const app = await editing(world('plain'), 1600);
    const before = app.store.getState().domain;
    await app.click('end-here');
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    expect(app.text('statusbar-result')).toContain('エー改');
    expect(app.text('statusbar-result')).toContain('1600年');
    expect(app.text('statusbar-result')).not.toContain(DELETE_LABEL);
    await checkHistory(app, before, '存続期間の変更');
  });

  it('存続期間の保存は従来の操作名のまま', async () => {
    const app = await editing(world('plain'), 1600);
    const before = app.store.getState().domain;
    act(() => fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-a-1-year'), { target: { value: '1400' } }));
    await app.click('save-button');
    expect(app.text('statusbar-result')).toContain('存続期間の変更を実行しました');
    await checkHistory(app, before, '存続期間の変更');
  });
});
