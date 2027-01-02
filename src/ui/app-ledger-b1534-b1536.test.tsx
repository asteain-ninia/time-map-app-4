// B1534〜B1536: 地物一覧の Space・平らな表示の開閉・絞り込みの語と閉じた親。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup(): Promise<AppBench> {
  const child = leafTile('c', 0, 0, 10, 10, 'P');
  const other = leafTile('x', 40, 0, 10, 10);
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      history('P', [{ year: 900, features: [withName(aggregate('P'), '親国')], vertices: [] }]),
      history('c', [{ year: 1000, features: [withName(child.feature, '子州')], vertices: child.vertices }]),
      history('x', [{ year: 1000, features: [withName(other.feature, '別国')], vertices: other.vertices }]),
    ],
  });
  await app.moveTo(1100);
  await app.click('mode-view');
  await app.click('sidebar-tab-list');
  await app.click('list-shape-tree');
  return app;
}

const focusList = () => act(() => { screen.getByTestId('ledger-scroller').focus(); });
const playButton = () => screen.getByTestId('timeline-playback').querySelector('button')!;
async function filter(app: AppBench, value: string): Promise<void> {
  act(() => { fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value } }); });
  await app.flush();
}

describe('B1534〜B1536: 地物一覧', () => {
  it('B1534: 一覧で Space を押すと印だけが切り替わり、時間軸の再生は動かない', async () => {
    const app = await setup();
    await app.click('feature-list-item-P');
    focusList();
    expect(playButton()).toHaveAttribute('aria-pressed', 'false');
    await app.key(' ');
    expect([...app.store.getState().ledger.marked].map(String)).toEqual(['P']);
    expect(playButton()).toHaveAttribute('aria-pressed', 'false');
  });

  it('B1535: 平らな表示では開閉のボタンも aria-expanded も出ず、左右の矢印キーで開閉が変わらない', async () => {
    const app = await setup();
    await app.click('list-shape-flat');
    expect(app.has('ledger-expand-P')).toBe(false);
    expect(screen.getByTestId('ledger-row-P')).not.toHaveAttribute('aria-expanded');
    await app.click('feature-list-item-P');
    focusList();
    await app.key('ArrowRight');
    expect(app.store.getState().ledger.expanded.size).toBe(0);
    expect(app.store.getState().ledger.collapsed.size).toBe(0);
    await app.key('ArrowLeft');
    expect(app.store.getState().ledger.expanded.size).toBe(0);
    expect(app.store.getState().ledger.collapsed.size).toBe(0);
  });

  it('B1536: 絞り込みの語が変わると閉じた親の印が外れ、一致した子が出る。同じ語のまま閉じた親は閉じたまま', async () => {
    const app = await setup();
    // 一度開いて閉じる。
    await app.click('ledger-expand-P');
    expect(app.has('ledger-row-c')).toBe(true);
    await app.click('ledger-expand-P');
    expect(app.has('ledger-row-c')).toBe(false);
    // 語を変えて子に一致させると、自動で開いて子が出る。
    await filter(app, '子州');
    expect(app.has('ledger-row-c')).toBe(true);
    // 同じ語のまま閉じたら、閉じたままになる。
    await app.click('ledger-expand-P');
    expect(app.has('ledger-row-c')).toBe(false);
    await filter(app, '子州');
    expect(app.has('ledger-row-c')).toBe(false);
  });
});
