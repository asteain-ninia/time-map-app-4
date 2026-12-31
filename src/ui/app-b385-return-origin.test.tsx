import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { fid, history, leafTile } from '../domain/deletion/fixtures';
import type { DomainProject } from '../domain/persistence';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { buildEmptyProject } from './file-ops/save-context';
import { mountApp, withName, type AppBench, openLedgerRowMenu } from './fixtures-app-bench';
import { latestStore } from './fixtures-store-capture';
import { PROPERTY_STRINGS } from './property/messages';
import { TIME_CHANGE_SOURCE } from './state/store';
import { timePointYear } from '../domain/time/time-point';
import { RAIL_STRINGS } from './timeline/rail-strings';

vi.mock('./state/store', async (load) =>
  (await import('./fixtures-store-capture')).captureStores(await load()),
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function world(aEnds = false): DomainProject {
  const a = leafTile('a', 0, 0, 40, 40);
  const b = leafTile('b', 60, 0, 40, 40);
  const c = leafTile('c', -60, 0, 30, 30);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, ...(aEnds ? { end: 1200 } : {}), features: [withName(a.feature, 'エー')], vertices: a.vertices },
        ...(aEnds ? [] : [{ year: 1200, features: [withName(a.feature, 'エー新')], vertices: a.vertices }]),
      ]),
      history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
      history('c', [{ year: 1000, end: 1200, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
    ],
  };
}

async function start(aEnds = false): Promise<AppBench> {
  const app = await mountApp(latestStore, world(aEnds));
  await app.moveTo(1150);
  await app.click('mode-view');
  return app;
}

const input = () => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
async function draft(app: AppBench): Promise<void> {
  act(() => { fireEvent.change(input(), { target: { value: '入力途中' } }); });
  await app.flush();
}
async function jump(app: AppBench, year: number): Promise<void> {
  const field = screen.getByLabelText(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true });
  act(() => { field.focus(); fireEvent.change(field, { target: { value: String(year) } }); });
  await app.click('rail-jump');
}
async function keep(app: AppBench): Promise<void> {
  await waitFor(() => expect(app.has('draft-discard-confirm')).toBe(true));
  await app.click('draft-discard-confirm-cancel');
  await waitFor(() => expect(app.has('draft-discard-confirm')).toBe(false));
  expect(input()).toHaveValue('入力途中');
}
const targetText = (app: AppBench) => app.text('option-bar-target');

describe('B385: ［元の場所に戻る］で操作の直前へ戻る', () => {
  it.each([1, 2])('年の移動で面の描画途中 %i 点を残す', async (n) => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    for (const [x, y] of ([[120, 15], [140, 15]] as const).slice(0, n)) await app.tap('add-input-layer', x, y);
    expect(app.text('add-vertex-count')).toBe(String(n));
    await draft(app);
    const before = app.store.getState();
    await jump(app, 1300);
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.text('add-vertex-count')).toBe(String(n));
    await keep(app);
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.store.getState().activeTool).toEqual(before.activeTool);
    expect(app.text('add-vertex-count')).toBe(String(n));
    expect(app.store.getState().domain).toBe(before.domain);
    await jump(app, 1300);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(input()).toHaveValue('エー新');
  });

  it('一覧の印は移動先で存在しなくなっても、戻ると元の印に戻る', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('ledger-mark-b');
    await app.click('ledger-mark-c');
    await draft(app);
    const before = app.store.getState();
    expect([...before.ledger.marked].sort()).toEqual(['b', 'c']);
    await jump(app, 1300);
    await keep(app);
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.store.getState().ledger.marked).toEqual(before.ledger.marked);
    expect(app.store.getState().selection).toEqual(before.selection);
    await jump(app, 1300);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect([...app.store.getState().ledger.marked]).toEqual(['b']);
  });

  it('一覧のチェックだけを押しても、別の地物の入力を捨てない', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await draft(app);
    await app.click('ledger-mark-b');
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(input()).toHaveValue('入力途中');
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    expect(app.store.getState().ledger.marked.has(fid('b'))).toBe(true);
  });

  it('別の地物の頂点を選んだ入口では、元の頂点だけの選択へ戻る', async () => {
    const app = await start();
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 0, 0);
    const before = app.store.getState().selection;
    expect(before.vertexOwner).toBe(fid('a'));
    expect(before.vertexIds.size).toBe(1);
    expect(before.activeFeature).toBeNull();
    await draft(app);
    await app.tap('map-input-layer', 60, 0);
    expect(app.store.getState().selection).toEqual(before);
    await keep(app);
    expect(app.store.getState().selection).toEqual(before);
    await app.tap('map-input-layer', 60, 0);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().selection.vertexOwner).toBe(fid('b'));
    expect(app.store.getState().selection.vertexIds.size).toBe(1);
    expect(app.store.getState().selection.activeFeature).toBeNull();
    expect(input()).toHaveValue('ビー');
  });

  it.each([
    ['分割', 'tool-edit.knife', 'knife-input-layer'],
    ['穴あけ', 'tool-edit.drill', 'drill-input-layer'],
    ['穴・飛び地', 'tool-edit.ring', 'ring-edit-input-layer'],
  ] as const)('%s: 点を置く前の対象が移動先で存在しなくても戻る', async (_name, tool, layer) => {
    const app = await start(true);
    await app.click(tool);
    await app.tap(layer, 15, 15);
    expect(targetText(app)).toContain('エー');
    await draft(app);
    const before = app.store.getState();
    const target = targetText(app);
    await jump(app, 1300);
    await keep(app);
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.store.getState().activeTool).toEqual(before.activeTool);
    expect(targetText(app)).toBe(target);
    await jump(app, 1300);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(targetText(app)).toContain('この年には存在しません');
  });

  it.each([
    ['分割1点', 'knife', [[20, -8]], false],
    ['分割2点', 'knife', [[20, -8], [20, 48]], true],
    ['穴あけ2点', 'drill', [[8, 8], [25, 8]], false],
    ['穴あけ3点', 'drill', [[8, 8], [25, 8], [25, 25]], true],
    ['穴・飛び地2点', 'ring-edit', [[8, 8], [25, 8]], false],
    ['穴・飛び地3点', 'ring-edit', [[8, 8], [25, 8], [25, 25]], true],
  ] as const)('%s: 点列の破棄を最後の承認まで待つ', async (_name, kind, points, asks) => {
    const app = await start();
    const tool = kind === 'ring-edit' ? 'ring' : kind;
    const layer = `${kind}-input-layer`;
    const count = kind === 'knife' ? 'knife-point-count' : `${kind}-vertex-count`;
    const board = `${kind}-draft-discard`;
    await app.click(`tool-edit.${tool}`);
    await app.tap(layer, 15, 15);
    for (const [x, y] of points) await app.tap(layer, x, y);
    expect(app.text(count)).toBe(String(points.length));
    await draft(app);
    const before = app.store.getState();
    const target = targetText(app);
    const tryMove = async () => {
      await jump(app, 1300);
      expect(app.has(`${board}-confirm`)).toBe(asks);
      if (asks) {
        expect(app.has('draft-discard-confirm')).toBe(false);
        await app.click(`${board}-yes`);
      }
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(app.text(count)).toBe(String(points.length));
      expect(app.store.getState().currentTime).toEqual(before.currentTime);
    };
    await tryMove();
    await keep(app);
    expect(app.text(count)).toBe(String(points.length));
    expect(targetText(app)).toBe(target);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.store.getState().domain).toBe(before.domain);
    await tryMove();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(app.text(count)).toBe('0');
    expect(input()).toHaveValue('エー新');
  });

  it('3点の面は道具が先、右欄の取りやめでも描画を残し、双方承認なら移動する', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    for (const [x, y] of [[120, 10], [145, 10], [135, 30]] as const) await app.tap('add-input-layer', x, y);
    expect(app.text('add-vertex-count')).toBe('3');
    await draft(app);
    await jump(app, 1300);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('add-draft-discard-no');
    expect(app.store.getState().currentTime.year).toBe(1150);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(input()).toHaveValue('入力途中');
    await jump(app, 1300);
    await app.click('add-draft-discard-yes');
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.store.getState().currentTime.year).toBe(1150);
    await app.moveTo(1400);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.store.getState().currentTime.year).toBe(1150);
    await keep(app);
    expect(app.text('add-vertex-count')).toBe('3');
    await jump(app, 1300);
    await app.click('add-draft-discard-yes');
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1300);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(input()).toHaveValue('エー新');
  });

  it.each([
    ['先へ引き続けて破棄', false, true],
    ['元の年へ引き戻して破棄', true, true],
    ['先へ引き続けて取りやめ', false, false],
    ['元の年へ引き戻して取りやめ', true, false],
  ] as const)('つまみ: %s', async (_name, back, discard) => {
    const app = await start();
    await app.click('feature-list-item-a');
    await draft(app);
    const slider = screen.getByLabelText(RAIL_STRINGS.sliderLabel) as HTMLInputElement;
    const origin = slider.value;
    act(() => { fireEvent.pointerDown(slider); });
    for (const fraction of ['0.135', '0.215', '0.275', back ? origin : '0.315']) {
      act(() => { fireEvent.change(slider, { target: { value: fraction } }); });
      await app.flush();
      expect(app.store.getState().currentTime.year).toBe(1150);
      expect(app.has('draft-discard-confirm')).toBe(true);
    }
    // Chromium は pointerup の後にも、つまみの現在値で確定の change を出す。
    act(() => { fireEvent.pointerUp(window); });
    const released = slider.value;
    expect(released).toBe(back ? origin : '0.315');
    act(() => {
      fireEvent.mouseUp(slider);
      fireEvent.change(slider, { target: { value: released } });
    });
    // 確定の change の後は、確認中の年の位置へ表示が戻る。
    await waitFor(() => expect(slider.value).toBe(origin));
    await app.click(discard ? 'draft-discard-confirm-confirm' : 'draft-discard-confirm-cancel');
    expect(app.store.getState().currentTime.year).toBe(discard && !back ? 3150 : 1150);
    expect(input()).toHaveValue(!discard ? '入力途中' : back ? 'エー' : 'エー新');
    expect(app.has('draft-discard-confirm')).toBe(false);
  });

  it.each(['検索', '通史'] as const)('%sの同年の別地物を選ぶのを止めたら、頂点だけの選択を保つ', async (route) => {
    const app = await start();
    await app.moveTo(1000);
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 0, 0);
    const before = app.store.getState().selection;
    expect(before.vertexOwner).toBe(fid('a'));
    expect(before.activeFeature).toBeNull();
    expect(before.vertexIds.size).toBe(1);
    await draft(app);
    const select = async () => {
      if (route === '検索') {
        await app.key('p', { ctrlKey: true, code: 'KeyP' });
        act(() => { fireEvent.change(screen.getByTestId('jump-palette-input'), { target: { value: 'ビー' } }); });
        await app.flush();
        await app.click('jump-palette-item-b');
      } else {
        if (!app.has('event-list-item-anchor-b-0')) await app.click('list-mode-history');
        await app.click('event-list-item-anchor-b-0');
      }
    };
    await select();
    expect(app.store.getState().selection).toEqual(before);
    await keep(app);
    expect(app.store.getState().selection).toEqual(before);
    await select();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    expect(app.store.getState().selection.vertexIds.size).toBe(0);
    expect(input()).toHaveValue('ビー');
  });

  it('年の移動の続きも最後の1件に替え、先に承認された道具の破棄は最後に1回だけ行う', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    for (const [x, y] of [[120, 10], [145, 10], [135, 30]] as const) await app.tap('add-input-layer', x, y);
    await draft(app);
    const seen: number[] = [];
    const move = (year: number) => {
      act(() => app.store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump, () => {
        seen.push(year);
      }));
    };
    move(1300);
    await app.flush();
    await app.click('add-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    move(1400);
    await app.flush();
    expect(app.text('add-vertex-count')).toBe('3');
    expect(seen).toEqual([]);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1400);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(seen).toEqual([1400]);
    expect(input()).toHaveValue('エー新');
  });

  it('確認中の別の時刻への要求を進めず、取りやめた後は新しい操作を受ける', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await draft(app);
    await jump(app, 1300);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.moveTo(1400);
    expect(app.store.getState().currentTime.year).toBe(1150);
    await keep(app);
    expect(app.store.getState().currentTime.year).toBe(1150);
    await jump(app, 1500);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime.year).toBe(1500);
  });

  it('同じ地物の別の頂点を選ぶだけなら入力を残し、聞かない', async () => {
    const app = await start();
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer', 0, 0);
    await draft(app);
    const before = app.store.getState().selection;
    await app.tap('map-input-layer', 40, 0);
    expect(app.store.getState().selection.vertexOwner).toBe(fid('a'));
    expect(app.store.getState().selection.vertexIds).not.toEqual(before.vertexIds);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(input()).toHaveValue('入力途中');
  });

  it('読み込みが始まったら承認済みの年の変更を実行せず点も入力も保つ', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 125, 10);
    await draft(app);
    const before = app.store.getState();
    await jump(app, 1300);
    expect(app.has('draft-discard-confirm')).toBe(true);
    act(() => app.store.getState().setDocumentLoadActive(true));
    await app.flush();
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.text('add-vertex-count')).toBe('1');
    expect(input()).toHaveValue('入力途中');
  });

  it('B118: プロパティ編集で別の地物を選び直しても輪郭の対象は保つ', async () => {
    const app = await start();
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', 15, 15);
    const target = targetText(app);
    expect(target).toContain('エー');
    await draft(app);
    await openLedgerRowMenu(app, 'b');
    const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    expect(item).toBeDefined();
    act(() => { if (item !== undefined) fireEvent.click(item); });
    await app.flush();
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-confirm-confirm');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    expect(input()).toHaveValue('ビー');
    expect(targetText(app)).toBe(target);
  });

  it('行右クリックの所属変更を止めると選択も印も道具も残る', async () => {
    const app = await start();
    await app.click('feature-list-item-a');
    await app.click('ledger-mark-c');
    await app.click('tool-edit.knife');
    expect(targetText(app)).toContain('エー');
    await draft(app);
    const before = app.store.getState();
    const target = targetText(app);
    await openLedgerRowMenu(app, 'b');
    const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation);
    expect(item).toBeDefined();
    act(() => { if (item !== undefined) fireEvent.click(item); });
    await app.flush();
    await keep(app);
    expect(app.store.getState().selection).toEqual(before.selection);
    expect(app.store.getState().ledger.marked).toEqual(before.ledger.marked);
    expect(app.store.getState().activeTool).toBe(before.activeTool);
    expect(targetText(app)).toBe(target);
  });
});
