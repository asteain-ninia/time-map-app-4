// B1158: 年を移してから地物や歴史の錨を選ぶ操作は、移す前に、選択後の状態で右サイドバーの入力が
// 失われるかを確認する。年だけなら失わない移動（同じ年の別の月）でも、先に年を動かさない。
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject, FeatureHistory } from '../domain/persistence';
import { timePointYear, timePointYearMonth, type TimePoint } from '../domain/time/time-point';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, moveToTime, withName, type AppBench } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const JUNE = timePointYearMonth(1150, 6);

/** a は 1150 年 1 月と 1150 年 9 月に歴史の錨が変わる。b は 1150 年（年だけ）に変わる。 */
function world(): DomainProject {
  const a = leafTile('a', 0, 0, 40, 40);
  const b = leafTile('b', 60, 0, 40, 40);
  const records = (owner: string, tile: typeof a, rows: readonly (readonly [TimePoint, string])[]): FeatureHistory => ({
    featureId: fid(owner),
    series: {
      entries: rows.map(([start, name], i) => ({
        anchor: anchorOf(`anchor-${owner}-${String(i)}`, [withName(tile.feature, name)], tile.vertices), start, end: null, secondary: false,
      })),
    },
  });
  return {
    ...buildEmptyProject(),
    histories: [
      records('a', a, [[timePointYear(1000), 'エー'], [timePointYearMonth(1150, 1), 'エー一月'], [timePointYearMonth(1150, 9), 'エー九月']]),
      records('b', b, [[timePointYear(1000), 'ビー'], [timePointYear(1150), 'ビー新']]),
    ],
  };
}

async function start(): Promise<AppBench> {
  const app = await mountApp(latestStore, world());
  await moveToTime(app, JUNE);
  await app.click('mode-view');
  return app;
}
const input = () => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
async function draft(app: AppBench): Promise<void> {
  act(() => { fireEvent.change(input(), { target: { value: '入力途中' } }); });
  await app.flush();
}
async function pressHistoryRowOfB(app: AppBench): Promise<void> {
  if (!app.has('event-list-item-anchor-b-1')) await app.click('list-mode-history');
  await app.click('event-list-item-anchor-b-1');
}

describe('B1158: 年を移した後に選ぶものまで含めて、移す前に 1 回だけ確認する', () => {
  it('通史の行: 同じ年の別の月にある別の地物の行を押しても、答えるまで年も頂点だけの選択も動かない', async () => {
    const app = await start();
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 0, 0);
    const before = app.store.getState();
    expect(before.selection.vertexOwner).toBe(fid('a'));
    expect(before.selection.vertexIds.size).toBe(1);
    expect(before.selection.activeFeature).toBeNull();
    await draft(app);

    await pressHistoryRowOfB(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime).toEqual(JUNE);
    expect(app.store.getState().selection).toEqual(before.selection);
    await app.click('draft-discard-confirm-cancel');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime).toEqual(JUNE);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(input()).toHaveValue('入力途中');

    await pressHistoryRowOfB(app);
    await app.click('draft-discard-confirm-confirm');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime.year).toBe(1150);
    expect(app.store.getState().currentTime.granularity).toBe('year');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    expect(app.store.getState().selection.vertexIds.size).toBe(0);
    expect(input()).toHaveValue('ビー新');
  });

  it('通史の行: 取りやめると、面の追加で配置した頂点も残る', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 120, 15);
    expect(app.text('add-vertex-count')).toBe('1');
    await draft(app);
    const before = app.store.getState();

    await pressHistoryRowOfB(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.text('add-vertex-count')).toBe('1');
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(JUNE);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.text('add-vertex-count')).toBe('1');
    expect(input()).toHaveValue('入力途中');
  });

  it('歴史の錨の行: 効いている歴史の錨の行を選び直すだけでも、答えるまで年も行の選択も動かない', async () => {
    const OCTOBER = timePointYearMonth(1150, 10);
    const app = await start();
    await app.click('feature-list-item-a');
    // 1 月からの歴史の錨の行を選んでから、9 月からの歴史の錨が効く 10 月へ移る。行の選択は残る。
    await app.click('anchor-row-anchor-a-1');
    await moveToTime(app, OCTOBER);
    expect(screen.getByTestId('anchor-row-anchor-a-1')).toHaveAttribute('aria-selected', 'true');
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 120, 15);
    await draft(app);

    await app.click('anchor-row-anchor-a-2');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime).toEqual(OCTOBER);
    expect(app.text('add-vertex-count')).toBe('1');
    await app.click('draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime).toEqual(OCTOBER);
    expect(screen.getByTestId('anchor-row-anchor-a-1')).toHaveAttribute('aria-selected', 'true');
    expect(app.text('add-vertex-count')).toBe('1');
    expect(input()).toHaveValue('入力途中');

    await app.click('anchor-row-anchor-a-2');
    await app.click('draft-discard-confirm-confirm');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime).toEqual(timePointYearMonth(1150, 9));
    expect(screen.getByTestId('anchor-row-anchor-a-2')).toHaveAttribute('aria-selected', 'true');
    expect(input()).toHaveValue('エー九月');
  });
});
