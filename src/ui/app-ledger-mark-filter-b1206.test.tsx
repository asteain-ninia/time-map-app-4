// B1206: 絞り込みの結果と文脈として表示する行を区別する（B162/B1120）。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { serialize, type DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { LEDGER_STRINGS } from './discovery/strings';
import type { SessionStore } from './state/store';
const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (load) => {
  const actual = await load<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const s = actual.createSessionStore(options); captured.stores.push(s); return s;
  }};
});
const oldScroll = Element.prototype.scrollIntoView;
beforeEach(() => { Element.prototype.scrollIntoView = () => {}; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; Element.prototype.scrollIntoView = oldScroll; });
const marks = (app: AppBench) => [...app.store.getState().ledger.marked].map(String).sort();
async function setup(): Promise<AppBench> {
  const entries = ['a', 'b', 'c', 'x'].map((id, i) => {
    const t = leafTile(id, -60 + i * 30, 0, 14, 14, id === 'x' ? undefined : 'P');
    const named = (name: string, kindLabel: string) => ({ features: [{ ...withName(t.feature, name), kindLabel }], vertices: t.vertices });
    return history(id, [{ year: 1000, ...named(i < 2 ? ['青共和国','赤共和国'][i]! : i === 2 ? '緑王国' : '離れた島', i < 2 ? '港' : '島') },
      ...(id === 'b' ? [{ year: 1400, ...named('赤連邦', '都') }] : [])]);
  });
  const root = { ...buildEmptyProject(), histories: [
    history('P', [{ year: 900, features: [{ ...withName(aggregate('P'), '連合親'), kindLabel: '国' }], vertices: [] }]), ...entries,
  ] };
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root);
  await app.moveTo(1100); await app.click('mode-view'); await app.click('sidebar-tab-list'); await app.click('list-shape-tree');
  return app;
}
async function filter(app: AppBench, value: string) {
  const el = screen.getByTestId('unified-list-filter');
  act(() => fireEvent.change(el, { target: { value } }));
  await app.flush();
}
function checked(id: string, value: boolean) {
  const e = screen.getByTestId('ledger-mark-' + id);
  if (value) expect(e).toBeChecked(); else expect(e).not.toBeChecked();
}
describe('B1206: 一致した地物だけに一括チェックを付け外しする', () => {
  it('自動で開いた親は、全部／一部／なしのチェックと件数の対象にしない', async () => {
    const app = await setup();
    await app.click('ledger-mark-x'); // 絞り込みで隠れる明示チェック
    await filter(app, '共和国');
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(2, 5));
    expect(app.has('ledger-row-P')).toBe(true);
    expect(app.has('ledger-row-c')).toBe(false);
    const before = serialize(app.store.getState().domain);
    checked('P', false); checked('a', false); checked('b', false);
    await app.click('ledger-mark-a'); checked('a', true); checked('b', false);
    await app.click('ledger-marks-all');
    expect(marks(app)).toEqual(['a', 'b', 'x']); checked('a', true); checked('b', true); checked('P', false);
    expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCount(3));
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.markAllVisibleDone(2));
    await app.click('ledger-marks-none');
    expect(marks(app)).toEqual(['x']); checked('a', false); checked('b', false); checked('P', false);
    expect(app.text('ledger-marked-count')).toBe(LEDGER_STRINGS.markedCount(1));
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.markAllVisibleCleared(2));
    expect(serialize(app.store.getState().domain)).toEqual(before); expect(app.text('app-can-undo')).toBe('0');
  });
  it('手で開いた不一致の子と親の明示チェックを一括解除が外さない', async () => {
    const app = await setup();
    await app.click('ledger-expand-P'); await app.click('ledger-mark-P'); await app.click('ledger-mark-c');
    await filter(app, '港'); // 名前ではなく種別で一致
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(2, 5));
    expect(app.has('ledger-row-c')).toBe(true);
    checked('P', true); checked('c', true);
    await app.click('ledger-marks-all'); expect(marks(app)).toEqual(['P','a','b','c']);
    checked('a', true); checked('b', true);
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.markAllVisibleDone(2));
    await app.click('ledger-marks-none'); expect(marks(app)).toEqual(['P','c']); checked('P', true); checked('c', true);
    expect(app.text('statusbar-result')).toContain(LEDGER_STRINGS.markAllVisibleCleared(2));
  });
  it('手で開いた不一致の子を一括追加しない', async () => {
    const app = await setup();
    await app.click('ledger-expand-P'); await app.click('ledger-mark-x'); await filter(app, '共和国');
    expect(app.has('ledger-row-c')).toBe(true);
    await app.click('ledger-marks-all');
    expect(marks(app)).toEqual(['a','b','x']); checked('P', false); checked('c', false);
  });
  it('絞り込み後に結果への道を畳んでも、結果件数と一括対象は同じ', async () => {
    const app = await setup(); await app.click('ledger-mark-x'); await filter(app, '共和国');
    await app.click('ledger-expand-P');
    expect(app.has('ledger-row-a')).toBe(false); expect(app.has('ledger-row-b')).toBe(false);
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(2, 5));
    await app.click('ledger-marks-all'); expect(marks(app)).toEqual(['a','b','x']); checked('P', false);
    await app.click('ledger-expand-P'); checked('a', true); checked('b', true);
    await app.click('ledger-expand-P'); await app.click('ledger-marks-none'); expect(marks(app)).toEqual(['x']);
    await app.click('ledger-expand-P'); checked('a', false); checked('b', false);
  });
});
describe('B1206: 既存の対象チェックの範囲は変えない', () => {
  it('絞り込みなしの畳んだ階層では、表示される親と島だけ', async () => {
    const app = await setup(); await app.click('ledger-mark-x');
    expect(app.has('ledger-row-a')).toBe(false);
    await app.click('ledger-marks-all'); expect(marks(app)).toEqual(['P','x']);
    await app.click('ledger-marks-none'); expect(marks(app)).toEqual([]);
  });
  it('一覧と通史の往復、年替えでも過去の明示チェックだけを保つ', async () => {
    const app = await setup(); await app.click('list-shape-flat'); await app.click('ledger-mark-c');
    await filter(app, '共和国'); await app.click('ledger-marks-all'); expect(marks(app)).toEqual(['a','b','c']);
    await app.click('list-mode-history');
    expect(app.has('ledger-marks-all')).toBe(false); expect(app.has('ledger-marks-none')).toBe(false);
    expect(marks(app)).toEqual(['a','b','c']);
    await app.click('list-mode-current'); await app.moveTo(1500);
    expect(app.text('unified-list-count')).toBe(LEDGER_STRINGS.countFiltered(1,5));
    await app.click('ledger-marks-none'); expect(marks(app)).toEqual(['b','c']);
    await app.click('ledger-marks-all'); expect(marks(app)).toEqual(['a','b','c']);
    await filter(app, '該当なし'); expect(screen.getByTestId('ledger-marks-all')).toBeDisabled();
    expect(screen.getByTestId('ledger-marks-none')).toBeDisabled();
  });
});
