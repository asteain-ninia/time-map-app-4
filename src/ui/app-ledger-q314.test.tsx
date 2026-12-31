import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aggregate, history, leafTile } from '../domain/deletion/fixtures';
import { serialize } from '../domain/persistence';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

async function setup(): Promise<AppBench> {
  const a = leafTile('a', 0, 0, 10, 10, 'p');
  const b = leafTile('b', 20, 0, 10, 10, 'p');
  const c = leafTile('c', 40, 0, 10, 10);
  const features = (t: typeof a, name: string, kindLabel: string, detailDocument: string) =>
    [{ ...withName(t.feature, name), kindLabel, detailDocument }];
  const app = await mountApp(latestStore, {
    ...buildEmptyProject(),
    histories: [
      history('p', [{ year: 900, features: [withName(aggregate('p'), '親')], vertices: [] }]),
      history('a', [
        { year: 1000, features: features(a, '青国', '港', '航海\n  ＡＢＣ 123'), vertices: a.vertices },
        { year: 1400, features: features(a, '青国', '港', '新しい記録'), vertices: a.vertices },
      ]),
      history('b', [{ year: 1000, features: features(b, '赤国', '航海', '航海 ABC'), vertices: b.vertices }]),
      history('c', [1000, 1700].map((year) => ({ year, features: features(c, '島', '国', '別の記録'), vertices: c.vertices }))),
    ],
  });
  await app.moveTo(1100);
  await app.click('mode-view'); await app.click('sidebar-tab-list'); await app.click('list-shape-flat');
  return app;
}
async function filter(app: AppBench, value: string) {
  act(() => fireEvent.change(screen.getByTestId('unified-list-filter'), { target: { value } }));
  await app.flush();
}
const matched = (app: AppBench, id: string): boolean => app.has('ledger-row-' + id);
const memoReason = (app: AppBench, id: string): boolean => app.has('ledger-memo-match-' + id);

describe('第314: 地物一覧の作業メモと対象の内訳', () => {
  it('作業メモだけの一致には理由を添え、種別でも一致する行には添えない', async () => {
    const app = await setup();
    const before = serialize(app.store.getState().domain);
    await filter(app, '航海');
    expect(matched(app, 'a')).toBe(true); expect(matched(app, 'b')).toBe(true);
    expect(memoReason(app, 'a')).toBe(true); expect(memoReason(app, 'b')).toBe(false);
    expect(app.text('unified-list-count')).toContain('2');
    await filter(app, '航海 abc');
    expect(memoReason(app, 'a')).toBe(true); expect(memoReason(app, 'b')).toBe(true);
    await app.moveTo(1500);
    expect(matched(app, 'a')).toBe(false); expect(matched(app, 'b')).toBe(true);
    expect(serialize(app.store.getState().domain)).toEqual(before);
  });

  it('名前と種別をまたぐ語は今までどおり、年月・錨数だけでは現在時刻の地物を拾わない', async () => {
    const app = await setup();
    await filter(app, '青国 港');
    expect(matched(app, 'a')).toBe(true); expect(memoReason(app, 'a')).toBe(false);
    await filter(app, '1000');
    expect(screen.queryAllByTestId(/^ledger-row-/)).toHaveLength(0);
    await filter(app, '2');
    expect(memoReason(app, 'a')).toBe(true);
    expect(matched(app, 'b')).toBe(false);
    expect(matched(app, 'c')).toBe(false); // 錨 2 本の島はメモに数字がない。
    await filter(app, '1400');
    expect(screen.queryAllByTestId(/^ledger-row-/)).toHaveLength(0);
  });

  it('通史はその錨のメモと従来の年検索を使う', async () => {
    const app = await setup();
    await app.click('list-mode-history');
    const rows = () => screen.queryAllByTestId(/^event-list-item-/);
    await filter(app, '1400');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('1400');
    await filter(app, '新しい記録');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.textContent).toContain('1400');
    expect(rows()[0]?.textContent).toContain('作業メモ');
    await filter(app, '航海 abc');
    expect(rows()).toHaveLength(2);
    expect(rows().every((row) => row.textContent?.includes('1000'))).toBe(true);
  });

  it('絞り込みで見えなくなったチェックだけを内訳として言い、解除すると元の件数表示に戻る', async () => {
    const app = await setup();
    await app.click('ledger-mark-c'); await app.click('ledger-mark-a');
    expect(app.text('ledger-marked-count')).toBe('対象 2 件');
    await filter(app, '航海');
    expect(app.has('ledger-row-c')).toBe(false);
    expect(app.text('ledger-marked-count')).toBe('対象 2 件（うち絞り込みで隠れているもの 1 件）');
    await filter(app, '');
    expect(app.text('ledger-marked-count')).toBe('対象 2 件');
    expect(screen.getByTestId('ledger-mark-c')).toBeChecked();
  });

  it('一致しない選択中のチェック行が表示されたままなら、隠れているとは数えない', async () => {
    const app = await setup();
    await app.click('ledger-mark-c'); await app.click('feature-list-item-c');
    await filter(app, '航海');
    expect(app.has('ledger-outside-filter-c')).toBe(true);
    expect(app.text('ledger-marked-count')).toBe('対象 1 件');
    await app.click('feature-list-item-b');
    expect(app.has('ledger-row-c')).toBe(false);
    expect(app.text('ledger-marked-count')).toBe('対象 1 件（うち絞り込みで隠れているもの 1 件）');
    await app.click('list-mode-history');
    expect(app.text('ledger-marked-count')).toBe('対象 1 件');
  });
});
