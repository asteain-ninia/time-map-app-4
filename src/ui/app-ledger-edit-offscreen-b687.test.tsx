// B687: 地物一覧で名前・種別を編集している行は、画面の外へ出ても入力欄を残す。画面の外の行・通史の一覧・
// 閉じた上位領域の下で F2 を押したときも、入力欄が出る。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { asFeatureId } from '../domain/ids';
import type { DomainProject, FeatureHistory } from '../domain/persistence';
import { LEDGER_ROW_HEIGHT } from './discovery/ledger';
import { LEDGER_MODE } from './discovery/ledger-state';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { COMMAND_ID } from './shell/commands';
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
  captured.stores.length = 0;
});

const COUNT = 40;
const rowId = (i: number): string => `f${String(i).padStart(2, '0')}`;
const FIRST = rowId(0);
const LAST = rowId(COUNT - 1);

async function mount(histories: readonly FeatureHistory[]): Promise<AppBench> {
  Element.prototype.scrollIntoView = () => {};
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: [...histories],
  });
  await app.moveTo(1100);
  await app.click('mode-view');
  return app;
}

function manyRows(): FeatureHistory[] {
  return Array.from({ length: COUNT }, (_, i) => {
    const tile = leafTile(rowId(i), -160 + (i % 20) * 8, Math.floor(i / 20) * 8, 6, 6);
    return history(rowId(i), [
      { year: 1000, features: [withName(tile.feature, `地物${String(i)}`)], vertices: tile.vertices },
    ]);
  });
}

async function scrollTo(app: AppBench, index: number): Promise<void> {
  const scroller = screen.getByTestId('ledger-scroller');
  scroller.scrollTop = index * LEDGER_ROW_HEIGHT;
  act(() => { fireEvent.scroll(scroller); });
  await app.flush();
}

const input = (testid: string): HTMLInputElement => screen.getByTestId<HTMLInputElement>(testid);
const nameOf = (app: AppBench, id: string): string | undefined =>
  app.store.getState().domain.histories.find((h) => String(h.featureId) === id)
    ?.series.entries.at(-1)?.anchor.snapshot.features.find((f) => String(f.id) === id)?.attributes.name;

/** 一覧の先頭からの、行の位置（px）。画面の外の行は、窓の中の位置に足して置く。 */
function rowTop(id: string): number {
  const row = screen.getByTestId(`ledger-row-${id}`);
  const offset = Number(/translateY\((-?[\d.]+)px\)/.exec(row.parentElement!.style.transform)![1]);
  return row.style.position === 'absolute' ? offset + Number.parseFloat(row.style.top) : Number.NaN;
}

describe('B687: 編集中の行を画面の外へ送っても、入力が残る', () => {
  it.each([
    { field: '名前', open: `feature-list-item-${FIRST}`, event: 'dblClick', box: `ledger-name-input-${FIRST}` },
    { field: '種別', open: `ledger-kind-${FIRST}`, event: 'click', box: `ledger-kind-input-${FIRST}` },
  ] as const)('$field: 送っても同じ入力欄のまま。戻しても入力した文字が残る', async ({ open, event, box }) => {
    const app = await mount(manyRows());
    act(() => { fireEvent[event](screen.getByTestId(open)); });
    await app.flush();
    const before = input(box);
    act(() => { fireEvent.change(before, { target: { value: '入力中' } }); });

    await scrollTo(app, 30);
    expect(app.has(`ledger-row-${rowId(1)}`)).toBe(false);
    expect(app.has(`ledger-row-${rowId(30)}`)).toBe(true);
    // 作り直さない（作り直すと、入力した文字・カーソル・日本語の変換が失われる）。
    expect(input(box)).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(before.value).toBe('入力中');
    expect(rowTop(FIRST)).toBe(0);

    await scrollTo(app, 0);
    expect(input(box)).toBe(before);
    expect(before.value).toBe('入力中');
    expect(screen.getByTestId(`ledger-row-${FIRST}`).style.position).toBe('');
  });

  it('編集中にメニューから同じ名前の変更を選んでも、入力した文字を失わない', async () => {
    const app = await mount(manyRows());
    act(() => app.store.getState().setActiveFeature(asFeatureId(FIRST)));
    await app.flush();
    await app.key('F2', { code: 'F2' });
    const box = input(`ledger-name-input-${FIRST}`);
    act(() => { fireEvent.change(box, { target: { value: '入力中' } }); });
    await scrollTo(app, 30);
    await app.click('menu-tools');
    act(() => {
      fireEvent.click(screen.getByTestId('menu-items-tools').querySelector(`[data-command="${COMMAND_ID.ListRename}"]`)!);
    });
    await app.flush();
    expect(input(`ledger-name-input-${FIRST}`)).toBe(box);
    expect(box.value).toBe('入力中');
    expect(document.activeElement).toBe(box);
    act(() => { fireEvent.change(box, { target: { value: '入力中2' } }); });
    act(() => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await app.flush();
    expect(nameOf(app, FIRST)).toBe('入力中2');
  });

  it('画面の外に居るまま Enter で確定でき、確定した行は消える', async () => {
    const app = await mount(manyRows());
    act(() => { fireEvent.doubleClick(screen.getByTestId(`feature-list-item-${FIRST}`)); });
    await app.flush();
    const box = input(`ledger-name-input-${FIRST}`);
    act(() => { fireEvent.change(box, { target: { value: '新しい名前' } }); });
    await scrollTo(app, 30);
    act(() => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await app.flush();
    expect(nameOf(app, FIRST)).toBe('新しい名前');
    expect(app.has(`ledger-row-${FIRST}`)).toBe(false);
  });
});

describe('B687: F2 を押したら、必ず入力欄が出る', () => {
  async function expectRenameWorks(app: AppBench, id: string): Promise<void> {
    await app.key('F2', { code: 'F2' });
    const box = input(`ledger-name-input-${id}`);
    expect(document.activeElement).toBe(box);
    act(() => { fireEvent.change(box, { target: { value: '改名' } }); });
    act(() => { fireEvent.keyDown(box, { key: 'Enter' }); });
    await app.flush();
    expect(nameOf(app, id)).toBe('改名');
  }

  it('選択中の行が、画面の上の外・下の外に居る', async () => {
    const app = await mount(manyRows());
    act(() => app.store.getState().setActiveFeature(asFeatureId(FIRST)));
    await app.flush();
    await scrollTo(app, 30);
    expect(app.has(`ledger-row-${FIRST}`)).toBe(false);
    await app.key('F2', { code: 'F2' });
    expect(rowTop(FIRST)).toBe(0);
    await app.key('Escape');

    act(() => app.store.getState().setActiveFeature(asFeatureId(LAST)));
    await app.flush();
    await scrollTo(app, 0);
    expect(app.has(`ledger-row-${LAST}`)).toBe(false);
    await app.key('F2', { code: 'F2' });
    expect(rowTop(LAST)).toBe((COUNT - 1) * LEDGER_ROW_HEIGHT);
    await app.key('Escape');
    await expectRenameWorks(app, LAST);
  });

  it.each(['list', 'map'] as const)('通史の一覧では、現在時刻の一覧へ切り替える（焦点: %s）', async (from) => {
    const app = await mount(manyRows());
    act(() => app.store.getState().setActiveFeature(asFeatureId(FIRST)));
    await app.click('list-mode-history');
    act(() => {
      if (from === 'list') screen.getByTestId('ledger-scroller').focus();
      else (document.activeElement as HTMLElement | null)?.blur();
    });
    await expectRenameWorks(app, FIRST);
    expect(app.store.getState().ledger.mode).toBe(LEDGER_MODE.Current);
  });

  /** 国 p の下に州 c が居て、c を選択している（p は開いている）。 */
  async function mountChild(): Promise<AppBench> {
    const c = leafTile('c', 0, 0, 10, 10, 'p');
    const app = await mount([
      history('p', [{ year: 1000, features: [withName(aggregate('p', ['c']), '国')], vertices: [] }]),
      history('c', [{ year: 1000, features: [withName(c.feature, '州')], vertices: c.vertices }]),
    ]);
    act(() => app.store.getState().setActiveFeature(asFeatureId('c')));
    await app.flush();
    expect(app.has('ledger-row-c')).toBe(true);
    return app;
  }

  it('編集中の行が一覧から無くなったら、知らせを出して入力を破棄する', async () => {
    const app = await mountChild();
    await app.key('F2', { code: 'F2' });
    act(() => { fireEvent.change(input('ledger-name-input-c'), { target: { value: '入力中' } }); });
    act(() => app.store.getState().toggleLedgerExpanded(asFeatureId('p'), true));
    await app.flush();
    expect(app.has('ledger-name-input-c')).toBe(false);
    expect(document.body.textContent).toContain(LEDGER_STRINGS.editDiscardedContextChanged);
    act(() => app.store.getState().toggleLedgerExpanded(asFeatureId('p'), false));
    await app.flush();
    expect(app.has('ledger-row-c')).toBe(true);
    expect(app.has('ledger-name-input-c')).toBe(false);
    expect(nameOf(app, 'c')).toBe('州');
  });

  it('閉じた上位領域の下に居るときは、上位領域を開く', async () => {
    const app = await mountChild();
    await app.click('ledger-expand-p');
    expect(app.has('ledger-row-c')).toBe(false);
    await expectRenameWorks(app, 'c');
  });
});
