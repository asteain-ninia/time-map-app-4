import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { toSearchableText } from './discovery/sanitize';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
vi.mock('./discovery/sanitize', async (load) => {
  const actual = await load<typeof import('./discovery/sanitize')>();
  return { ...actual, toSearchableText: vi.fn(actual.toSearchableText) };
});
const normalize = vi.mocked(toSearchableText);
afterEach(() => { cleanup(); normalize.mockClear(); vi.restoreAllMocks(); });

const early = '航海\u200b\n  ＡＢＣ 123';
const late = '移住\n新しい記録';
const other = '海岸\t地形資料';

async function setup(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 20, 0, 10, 10);
  const features = (t: typeof a, name: string, kindLabel: string, detailDocument: string) =>
    [{ ...withName(t.feature, name), kindLabel, detailDocument }];
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(), histories: [
      history('a', [
        { year: 1000, features: features(a, '青国', '港', early), vertices: a.vertices },
        { year: 1400, features: features(a, '青国', '港', late), vertices: a.vertices },
      ]),
      history('b', [{ year: 1000, features: features(b, '赤国', '国', other), vertices: b.vertices }]),
    ],
  });
  await app.moveTo(1100);
  await app.click('mode-view'); await app.click('sidebar-tab-list'); await app.click('list-shape-flat');
  normalize.mockClear();
  return app;
}

async function filter(app: AppBench, value: string): Promise<void> {
  act(() => fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value } }));
  await app.flush();
}
function timesFor(raw: string): number {
  return normalize.mock.calls.filter(([input]) => input === raw).length;
}

describe('第314: 絞り込みでは同じ材料の作業メモを繰り返し整えない', () => {
  it('現在時刻の一覧: 入力を変えてもメモの整えは1回、年替えで新しいメモを読む', async () => {
    const app = await setup();
    const before = serialize(app.store.getState().domain);
    for (const query of ['航', '航海', '航海 a', '航海 abc']) {
      await filter(app, query);
      expect(app.has('ledger-row-a')).toBe(true);
      expect(app.has('ledger-memo-match-a')).toBe(true);
      expect(app.has('ledger-row-b')).toBe(false);
    }
    expect(timesFor(early)).toBe(1);
    expect(timesFor(other)).toBe(1);
    await filter(app, '青\u200b国 港');
    expect(app.has('ledger-row-a')).toBe(true);
    expect(app.has('ledger-memo-match-a')).toBe(false);
    await filter(app, '航海 abc');
    await app.moveTo(1500);
    expect(app.has('ledger-row-a')).toBe(false);
    await filter(app, '移住');
    expect(app.has('ledger-memo-match-a')).toBe(true);
    expect(timesFor(late)).toBe(1);
    expect(serialize(app.store.getState().domain)).toEqual(before);
  });

  it('通史: 各錨のメモを使い回し、年付き見出しの一致をメモだけの一致と区別する', async () => {
    const app = await setup();
    await app.click('list-mode-history');
    const rows = () => screen.queryAllByTestId(/^event-list-item-/);
    await filter(app, '移');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('1400');
    expect(rows()[0]?.textContent).toContain('作業メモ');
    expect(timesFor(late)).toBe(1); // いまの年の一覧には無い、1400年の錨の材料だけ。
    const afterFirst = timesFor(early);
    expect(afterFirst).toBeGreaterThan(0);
    for (const query of ['移住', '新しい記録', '航海', '航海 abc']) {
      await filter(app, query);
      expect(rows()).toHaveLength(1);
      expect(rows()[0]?.textContent).toContain('作業メモ');
    }
    expect(timesFor(late)).toBe(1);
    expect(timesFor(early)).toBe(afterFirst);
    await filter(app, '14\u200b00');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('1400');
    expect(rows()[0]?.textContent).not.toContain('作業メモ');
  });
});
