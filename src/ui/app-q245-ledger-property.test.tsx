// 第245: 実際の画面部品から操作して、候補の再現と対照を調べる。
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { MENU_ITEM_KIND, MENU_ITEM_LABEL, type MenuItemKind } from '../domain/context-menu/items';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { withKindLabel, withParentId } from '../domain/feature';
import { serialize, type DomainProject } from '../domain/persistence';
import { timePointYear } from '../domain/time/time-point';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { featureByIdAt } from './live-lookup';
import { PROPERTY_STRINGS } from './property/messages';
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
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});
vi.setConfig({ testTimeout: 30_000 });

const root = (app: AppBench): DomainProject => app.store.getState().domain;
const at1000 = (app: AppBench, id: string) => featureByIdAt(root(app), timePointYear(1000), fid(id));
const tile = (id: string, x: number, name = id) => {
  const t = leafTile(id, x, 0, 10, 10);
  return history(id, [{ year: 1000, features: [withKindLabel(withName(t.feature, name), '州')], vertices: t.vertices }]);
};

async function mount(histories: DomainProject['histories'], year = 1000): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, { ...buildEmptyProject(), histories });
  await app.moveTo(year);
  await app.click('mode-view');
  return app;
}

async function chooseMenu(app: AppBench, kind: MenuItemKind): Promise<void> {
  const label = MENU_ITEM_LABEL[kind];
  const item = screen.getAllByTestId('context-menu-item').find((el) => el.textContent === label);
  if (item === undefined) throw new Error(`メニューに ${label} が無い`);
  expect(item).not.toBeDisabled();
  act(() => fireEvent.click(item));
  await app.flush();
}

async function menuOn(app: AppBench, id: string, kind: MenuItemKind): Promise<void> {
  act(() => fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`)));
  await app.flush();
  await chooseMenu(app, kind);
}

it.each([[1, false], [2, false], [2, true]] as const)(
  'B1119: %i 件のチェック・再武装 %s でも右クリックの C だけの所属を変える', async (count, rearm) => {
  const app = await mount([tile('a', 0), tile('b', 20), tile('c', 40), tile('d', 60)]);
  await app.click('ledger-mark-a');
  if (count === 2) await app.click('ledger-mark-b');
  if (rearm) await app.click('tool-edit.reparent');
  await menuOn(app, 'c', MENU_ITEM_KIND.ChangeAffiliation);
  expect.soft(app.text('reparent-target')).toBe('c');
  await app.click('reparent-confirm');
  await app.click('reparent-parent-existing-pick-item-d');
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
  await app.flush();
  const actual = ['a', 'b', 'c'].map((id) => [id, at1000(app, id)?.parentId ?? null]);
  expect(actual).toEqual([['a', null], ['b', null], ['c', 'd']]);
  expect([...app.store.getState().ledger.marked].sort()).toEqual(count === 2 ? ['a', 'b'] : ['a']);
});

it('B1119: 地図の右クリックもチェックした集合とは別に C を対象にする', async () => {
  const app = await mount([tile('a', 0), tile('b', 20), tile('c', 40), tile('d', 60)]);
  await app.click('ledger-mark-a');
  await app.click('ledger-mark-b');
  await app.rightClick('map-input-layer', 45, 5);
  await chooseMenu(app, MENU_ITEM_KIND.ChangeAffiliation);
  expect(app.text('reparent-target')).toBe('c');
  await app.click('ledger-mark-a'); // 印を変えても単体対象は上書きされない。
  expect(app.text('reparent-target')).toBe('c');
  await app.click('reparent-clear');
  expect(app.text('reparent-target')).toBe('');
  expect([...app.store.getState().ledger.marked]).toEqual(['b']);
});

it('B1120: 絞り込みが0件なら選択中の行が残ってもまとめてチェックするボタンは押せない', async () => {
  const app = await mount([tile('a', 0, '王国'), tile('b', 20, '帝国')]);
  await app.click('feature-list-item-a');
  await app.click('ledger-mark-a');
  const search = screen.getByTestId('unified-list-filter');
  act(() => fireEvent.change(search, { target: { value: '該当なし' } }));
  await app.flush();
  expect(app.has('ledger-row-a')).toBe(true);
  expect(app.has('ledger-row-b')).toBe(false);
  expect(screen.getByTestId('ledger-marks-all')).toBeDisabled();
  expect(screen.getByTestId('ledger-marks-none')).toBeDisabled();
  expect(screen.getByTestId('ledger-marks-clear')).toBeEnabled();
  act(() => fireEvent.change(search, { target: { value: '帝国' } }));
  await app.flush();
  expect(screen.getByTestId('ledger-marks-all')).toBeEnabled();
  await app.click('ledger-marks-all');
  expect([...app.store.getState().ledger.marked].sort()).toEqual(['a', 'b']);
  await app.click('ledger-marks-none');
  expect([...app.store.getState().ledger.marked]).toEqual(['a']);
});

it('B1121: 通史の非表示件数は現在の年ではなく、並んでいる行で数える', async () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const app = await mount([history('a', [1000, 1200, 1400].map((year) => ({ year, features: [withName(a.feature, '王国')], vertices: a.vertices })))]);
  await app.click('ledger-eye-a');
  await app.click('list-mode-history');
  const want = LEDGER_STRINGS.footer(3, 3) + LEDGER_STRINGS.hiddenCount(3);
  for (const year of [1000, 900]) {
    await app.moveTo(year);
    expect(screen.getByTestId('event-list-item-anchor-a-0')).toBeDisabled();
    expect(screen.getByTestId('event-list-item-anchor-a-1')).toBeDisabled();
    expect(screen.getByTestId('event-list-item-anchor-a-2')).toBeDisabled();
    expect.soft(app.has('ledger-footer') ? app.text('ledger-footer') : null).toBe(want);
  }
  act(() => fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value: '1200年' } }));
  await app.flush();
  expect(app.text('ledger-footer')).toBe(LEDGER_STRINGS.footer(1, 3) + LEDGER_STRINGS.hiddenCount(1));
});

it.each([
  [PROPERTY_STRINGS.kindLabelLabel, '州 '],
  [PROPERTY_STRINGS.referenceNameLabel, ' '],
])('B1123: %s の空白だけの変更は保存できないので、別の地物に移るのを妨げない', async (label, value) => {
  const app = await mount([tile('a', 0, '国A'), tile('b', 20, '国B')]);
  await app.click('feature-list-item-a');
  act(() => fireEvent.change(screen.getByLabelText(label), { target: { value } }));
  await app.flush();
  expect(app.has('save-no-change-note')).toBe(true);
  expect(screen.getByTestId('save-button')).toBeDisabled();
  const before = serialize(root(app));
  await app.click('feature-list-item-b');
  expect.soft(app.has('draft-discard-confirm')).toBe(false);
  expect.soft(app.store.getState().activeFeature).toBe(fid('b'));
  expect(serialize(root(app))).toEqual(before);
});

it('B1123: 空白だけの入力は一覧のその場編集を妨げず、保存された名前を取り消しで戻せる', async () => {
  const app = await mount([tile('a', 0, '国A'), tile('b', 20, '国B')]);
  await app.click('feature-list-item-a');
  act(() => fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.referenceNameLabel), { target: { value: '　' } }));
  await app.flush();
  act(() => fireEvent.doubleClick(screen.getByTestId('feature-list-item-a')));
  await app.flush();
  const input = screen.getByTestId('ledger-name-input-a');
  act(() => {
    fireEvent.change(input, { target: { value: '改名' } });
    fireEvent.keyDown(input, { key: 'Enter' });
  });
  await app.flush();
  expect(at1000(app, 'a')?.attributes.name).toBe('改名');
  expect(app.has('draft-discard-confirm')).toBe(false);
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(at1000(app, 'a')?.attributes.name).toBe('国A');
});

async function absentDraft(): Promise<AppBench> {
  const b = leafTile('b', 0, 0, 10, 10);
  const app = await mount([
    history('a', [{ year: 1000, features: [withName(aggregate('a'), '国A')], vertices: [] }]),
    history('b', [
      { year: 1000, features: [withName(b.feature, '国B')], vertices: b.vertices },
      { year: 1200, features: [withName(withParentId(b.feature, fid('a')), '国B')], vertices: b.vertices },
    ]),
  ], 1200);
  await app.click('feature-list-item-a');
  await app.moveTo(1000);
  expect(app.has('property-absent')).toBe(true);
  const start = 'anchor-interval-start-anchor-a-0-year';
  const el = screen.queryByTestId(start);
  if (el === null) await app.click('anchor-section-summary');
  act(() => fireEvent.change(screen.getByTestId(start), { target: { value: '900' } }));
  await app.flush();
  expect(screen.getByTestId(start)).toHaveValue(900);
  return app;
}

it('B1122: 不在年で存続期間を入力した国を、子の全期間削除で消す前に確認する', async () => {
  const app = await absentDraft();
  const start = 'anchor-interval-start-anchor-a-0-year';
  const before = root(app);
  await menuOn(app, 'b', MENU_ITEM_KIND.Delete);
  await app.click('delete-impact-confirm');
  expect(root(app)).toBe(before);
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeEnabled();
  await app.click('draft-discard-confirm-cancel');
  expect(root(app)).toBe(before);
  expect(screen.getByTestId(start)).toHaveValue(900);

  // 明示的に破棄と答えた場合だけ両者を削除する。
  await menuOn(app, 'b', MENU_ITEM_KIND.Delete);
  await app.click('delete-impact-confirm');
  expect(root(app)).toBe(before);
  await app.click('draft-discard-confirm-confirm');
  expect(root(app).histories).toHaveLength(0);
  expect(app.has('draft-discard-confirm')).toBe(false);
});

it('B1122: 事後確認の防御。不在年の入力先の記録がなくなったら戻る手を無効にする', async () => {
  const app = await absentDraft();
  const command = createDeleteFeatureCommandForRoot(root(app), fid('b'))!;
  const deleted = command.execute(root(app));
  // 確定前のガードを通らない根の入れ替えを模して、PropertyPanel の最後の防御を独立に確認する。
  act(() => app.store.getState().applyCommandResult(deleted.state, deleted.result));
  await app.flush();
  expect(root(app).histories).toHaveLength(0);
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(screen.getByTestId('draft-discard-confirm-cancel')).toBeDisabled();
  expect(app.text('draft-discard-confirm-cancel-blocked')).toBe(PROPERTY_STRINGS.draftDiscardKeepRecordGone);
});

it('B1119 の対照: チェック付きの一括所属変更は既存の集合を移して印を消す', async () => {
  const app = await mount([tile('a', 0), tile('b', 20), tile('c', 40), tile('d', 60)]);
  await app.click('ledger-mark-a');
  await app.click('ledger-mark-b');
  await menuOn(app, 'c', MENU_ITEM_KIND.ReparentMarked);
  expect(app.text('reparent-target')).toBe('a');
  await app.click('reparent-confirm');
  await app.click('reparent-parent-existing-pick-item-d');
  await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
  await app.click('reparent-options-confirm');
  await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
  expect(['a', 'b', 'c'].map((id) => at1000(app, id)?.parentId ?? null)).toEqual(['d', 'd', null]);
  expect(app.store.getState().ledger.marked.size).toBe(0);
});

it('B1123 の対照: 空白だけでない入力は破棄確認が出る', async () => {
  const app = await mount([tile('a', 0), tile('b', 20)]);
  await app.click('feature-list-item-a');
  act(() => fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: ' 国 ' } }));
  await app.flush();
  expect(screen.getByTestId('save-button')).toBeEnabled();
  await app.click('feature-list-item-b');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('draft-discard-confirm-cancel');
  expect(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel)).toHaveValue(' 国 ');
});
