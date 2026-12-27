// B477: 一覧の行のメニュー（Shift+F10）から開いた確認の画面を閉じたら、フォーカスが一覧へ戻り、↑↓ で操作を
// 続けられる。地図の右クリックから開いたときは一覧へ戻さず、地図の単一キーが今までどおり効く。実際の App で
// 確認する。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';
import { MENU_ITEM_KIND, type MenuItemKind } from '../domain/context-menu/items';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, type AppBench } from './fixtures-app-bench';
import type { SessionStore } from './state/store';

const harness = vi.hoisted(() => ({ stores: [] as unknown[], onForecast: (): void => {} }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store: unknown = actual.createSessionStore(options);
    harness.stores.push(store);
    return store;
  } };
});

vi.mock('./delete-forecast', async (importActual) => {
  const actual = await importActual<typeof import('./delete-forecast')>();
  return { ...actual, forecastDeleteForRoot: (...args: Parameters<typeof actual.forecastDeleteForRoot>) => {
    harness.onForecast();
    return actual.forecastDeleteForRoot(...args);
  } };
});

afterEach(() => {
  cleanup();
  harness.onForecast = () => {};
  vi.restoreAllMocks();
});

async function mount(): Promise<AppBench> {
  const tiles = [leafTile('a', 0, 0, 10, 10), leafTile('b', 20, 0, 10, 10), leafTile('c', 40, 0, 10, 10)];
  const app = await mountApp(() => harness.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, {
    ...buildEmptyProject(),
    histories: tiles.map((tile) =>
      history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])),
  });
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

const ledger = (): HTMLElement => screen.getByTestId('ledger-scroller');
const active = (app: AppBench): string | null => app.store.getState().activeFeature as string | null;

async function choose(app: AppBench, kind: MenuItemKind): Promise<void> {
  const item = screen.getByTestId('context-menu').querySelector<HTMLButtonElement>(`[data-item-kind="${kind}"]`);
  expect(item).toBeEnabled();
  act(() => { item!.focus(); fireEvent.click(item!); });
  await app.flush();
  expect(app.has('context-menu')).toBe(false);
}

/** 一覧の a の行に居る状態で Shift+F10 を押し、項目を選ぶ。 */
async function chooseFromLedger(app: AppBench, kind: MenuItemKind): Promise<void> {
  act(() => {
    app.store.getState().setActiveFeature(fid('a'));
    ledger().focus();
  });
  await app.flush();
  await app.key('F10', { shiftKey: true });
  expect(screen.getByTestId('context-menu')).toHaveFocus();
  await choose(app, kind);
}

/** 地図の a の上で右クリックし、項目を選ぶ。地図を押すとフォーカスはどこにも無くなる（ブラウザの動き）。 */
async function chooseFromMap(app: AppBench, kind: MenuItemKind): Promise<void> {
  act(() => { (document.activeElement as HTMLElement | null)?.blur(); });
  await app.rightClick('map-input-layer', 5, 5);
  await choose(app, kind);
}

const CLOSERS = [
  ['確定', (app: AppBench) => app.click('delete-impact-confirm')],
  ['キャンセル', (app: AppBench) => app.click('delete-impact-cancel')],
  ['Esc', (app: AppBench) => app.key('Escape')],
] as const;

describe('B477: メニューから開いた確認の画面を閉じた後の焦点', () => {
  it.each(CLOSERS)('一覧の Shift+F10 → 全部の年から削除・%s: 一覧へ戻り、↓ で続けられる', async (_label, close) => {
    const app = await mount();
    await chooseFromLedger(app, MENU_ITEM_KIND.Delete);
    expect(app.has('delete-impact')).toBe(true);
    await close(app);
    expect(app.has('delete-impact')).toBe(false);
    expect(ledger()).toHaveFocus();
    const before = active(app);
    await app.key('ArrowDown');
    expect(active(app)).not.toBe(before);
    expect(active(app)).not.toBeNull();
    await app.key('ArrowDown');
    expect(active(app)).toBe('c');
    expect(ledger()).toHaveFocus();
  });

  it('消える数の数え上げに 1 秒を超えてかかっても、閉じると一覧へ戻る', async () => {
    const app = await mount();
    const forecast = vi.fn(() => {
      const late = Date.now() + 5000;
      vi.spyOn(Date, 'now').mockImplementation(() => late);
    });
    harness.onForecast = forecast;
    await chooseFromLedger(app, MENU_ITEM_KIND.Delete);
    expect(forecast).toHaveBeenCalled();
    await app.click('delete-impact-cancel');
    expect(ledger()).toHaveFocus();
  });

  it('一覧の Shift+F10 → 印の地物の種別をまとめて変える: 閉じると一覧へ戻る', async () => {
    const app = await mount();
    act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
    await chooseFromLedger(app, MENU_ITEM_KIND.BulkKindLabel);
    expect(app.has('bulk-kind-dialog')).toBe(true);
    await app.click('bulk-kind-cancel');
    expect(ledger()).toHaveFocus();
  });

  it.each(CLOSERS)('地図の右クリック → 全部の年から削除・%s: 一覧へは移らず、単一キーが効く', async (_label, close) => {
    const app = await mount();
    // 直前に一覧から開いた確認の戻り先が残っていても、地図から開いた確認には使わない。
    await chooseFromLedger(app, MENU_ITEM_KIND.Delete);
    await app.click('delete-impact-cancel');
    await chooseFromMap(app, MENU_ITEM_KIND.Delete);
    expect(app.has('delete-impact')).toBe(true);
    await close(app);
    expect(app.has('delete-impact')).toBe(false);
    expect(document.body).toHaveFocus();
    await app.key('n');
    expect(app.store.getState().activeTool).toBe('edit.vertex');
  });
});
