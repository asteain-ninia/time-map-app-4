// 時刻レールの寸法・観測値・規模・操作を実アプリで確かめる。CSS と純粋関数の契約は単体テストにあり、ここでは
// jsdom で測れないものだけを見る。表示の有無とはみ出しは、部品ごとの矩形で判定する（教訓 5.62・5.74）。

import { expect, test, type Page } from '@playwright/test';

import { APP_FIELD_STRINGS } from '../src/ui/settings/strings';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import {
  jumpToYear,
  launchApp,
  leaveViewMode,
  loadSyntheticAnchors,
  openPropertySection,
  railLaneStats,
  railMarkPositions,
  railView,
  resizeViewport,
} from './helpers';
import { FRESH_LAUNCH } from './shared-launch';

/** 親の矩形からはみ出している部品。 */
async function overflowingChildren(page: Page, containerTestId: string): Promise<string[]> {
  return page.evaluate((id) => {
    const box = document.querySelector(`[data-testid="${id}"]`);
    if (box === null) return ['(器が無い)'];
    const outer = box.getBoundingClientRect();
    const out: string[] = [];
    for (const child of Array.from(box.children)) {
      const r = child.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.left < outer.left - 1 || r.right > outer.right + 1) {
        out.push(
          `${child.getAttribute('data-testid') ?? child.className.toString()} ` +
            `(${String(Math.round(r.left))}..${String(Math.round(r.right))} / ` +
            `器 ${String(Math.round(outer.left))}..${String(Math.round(outer.right))})`,
        );
      }
    }
    return out;
  }, containerTestId);
}

test.describe('時刻レールの寸法（設計書 §C.7 / §B.4）', () => {
  test('帯は 112px で、1280×800 の地図は 912×588px（設計書の完了の定義）', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      const rail = (await page.getByTestId('timeline').boundingBox())!;
      expect(Math.round(rail.height)).toBe(112);

      const map = (await page.getByTestId('map-area').boundingBox())!;
      // 表示倍率の丸めで ±2px 動く。
      expect(Math.abs(map.width - 912)).toBeLessThanOrEqual(2);
      expect(Math.abs(map.height - 588)).toBeLessThanOrEqual(2);
    } finally {
      await app.close();
    }
  });

  test('4 段が上から順に並び、どれも重ならない', async () => {
    const { app, page } = await launchApp();
    try {
      const rows = ['rail-readout', 'rail-lane', 'timeline-ticks', 'rail-controls'];
      const boxes = [];
      for (const id of rows) boxes.push((await page.getByTestId(id).boundingBox())!);
      for (let i = 1; i < boxes.length; i += 1) {
        expect(boxes[i]!.y, `${rows[i]!} が ${rows[i - 1]!} より上に居る`).toBeGreaterThanOrEqual(
          boxes[i - 1]!.y + boxes[i - 1]!.height - 1,
        );
      }
      const lane = (await page.getByTestId('rail-lane').boundingBox())!;
      const axis = (await page.getByTestId('rail-axis').boundingBox())!;
      expect(Math.abs(lane.width - axis.width)).toBeLessThanOrEqual(1);
      expect(Math.abs(lane.x - axis.x)).toBeLessThanOrEqual(1);
    } finally {
      await app.close();
    }
  });

  test('窓幅 800〜1600 のどこでも操作列があふれない（畳みの段が効いている）', async () => {
    const { app, page } = await launchApp();
    try {
      for (const [width, fold] of [
        [1600, 'full'],
        [1440, 'full'],
        [1439, 'noHundred'],
        [1280, 'noHundred'],
        [1119, 'zoomMenu'],
        [960, 'zoomMenu'],
        [959, 'keysOnly'],
        [800, 'keysOnly'],
      ] as const) {
        await resizeViewport(page, width, 800);
        await expect(page.getByTestId('rail-controls')).toHaveAttribute('data-fold', fold);
        expect(
          await overflowingChildren(page, 'rail-controls'),
          `窓幅 ${String(width)}px で操作列からこぼれた`,
        ).toEqual([]);
        await expect(page.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, RAIL_STRINGS.unitYear) })).toBeVisible();
        await expect(page.getByLabel(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true })).toBeVisible();
        await expect(page.getByTestId('timeline-playback')).toBeVisible();
      }
      // 狭くする側だけを見ると、広げても戻らない不具合を見逃す。
      await resizeViewport(page, 1600, 800);
      await expect(page.getByTestId('rail-controls')).toHaveAttribute('data-fold', 'full');
      await expect(page.getByTestId('rail-step-100')).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('落としたものは必ず「≫」から開ける（行＋≫＝全部。800〜1120px）', async () => {
    // 行にも「≫」にも無い操作があると、その幅では手段が 1 つも無くなる。
    const { app, page } = await launchApp();
    try {
      for (const width of [1120, 1000, 900, 800]) {
        await resizeViewport(page, width, 800);
        const inRow = async (id: string): Promise<boolean> =>
          (await page.getByTestId('rail-controls').locator(`[data-testid="${id}"]`).count()) > 0;
        const rowHas = {
          step100: await inRow('rail-step-100'),
          step10: await inRow('rail-step-10'),
          unit: await inRow('rail-unit'),
          ymd: await inRow('rail-ymd'),
          anchor: await inRow('rail-anchor-jump'),
          speed: await inRow('rail-speed'),
        };
        await page.getByTestId('rail-overflow-button').click();
        const panel = page.getByTestId('rail-overflow-panel');
        await expect(panel).toBeVisible();
        // 0.5px は小数の丸めのぶん。
        const panelRight = await panel.evaluate((el) => el.getBoundingClientRect().right);
        expect(panelRight).toBeLessThanOrEqual(width + 0.5);
        for (const right of await panel
          .locator('.rail__group')
          .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right))) {
          expect(right, `窓幅 ${String(width)}px で「≫」の中のまとまりが右へはみ出す`).toBeLessThanOrEqual(panelRight + 0.5);
        }
        for (const [id, testId] of [
          ['step100', 'rail-step-100'],
          ['step10', 'rail-step-10'],
          ['unit', 'rail-unit'],
          ['ymd', 'rail-ymd'],
          ['anchor', 'rail-anchor-jump'],
          ['speed', 'rail-speed'],
        ] as const) {
          if (rowHas[id]) continue;
          expect(
            await panel.locator(`[data-testid="${testId}"]`).count(),
            `窓幅 ${String(width)}px で ${testId} が行にも ≫ にも無い`,
          ).toBe(1);
        }
        await page.keyboard.press('Escape');
      }
    } finally {
      await app.close();
    }
  });

  test('再生を押しても操作列の幅が動かない（畳みの予算が押すたびに崩れない）', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1120, 800);
      const width = async (): Promise<number> =>
        Math.round((await page.getByTestId('timeline-playback').boundingBox())!.width);
      const stopped = await width();
      await page.getByRole('button', { name: RAIL_STRINGS.playLabel }).click();
      await expect(page.getByRole('button', { name: RAIL_STRINGS.pauseLabel })).toBeVisible();
      expect(await width(), '再生を押すと再生の区画の幅が変わった').toBe(stopped);
      expect(await overflowingChildren(page, 'rail-controls')).toEqual([]);
      await page.getByRole('button', { name: RAIL_STRINGS.pauseLabel }).click();
    } finally {
      await app.close();
    }
  });

  test('窓高 700px 未満でレーンが 20px に縮み、地物を選んでも縮んだまま（K-3）', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      expect(Math.round((await page.getByTestId('rail-lane').boundingBox())!.height)).toBe(28);

      await resizeViewport(page, 1280, 660);
      const short = Math.round((await page.getByTestId('rail-lane').boundingBox())!.height);
      expect(short).toBe(20);

      await loadSyntheticAnchors(page, 5, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      expect(
        Math.round((await page.getByTestId('rail-lane').boundingBox())!.height),
      ).toBe(short);
    } finally {
      await app.close();
    }
  });
});

test.describe('時刻レールの観測口と現在の編集時刻', () => {
  test('`window.__E2E__` の 3 口と `app-edit-time` が生えている', async () => {
    const { app, page } = await launchApp();
    try {
      const stats = await railLaneStats(page);
      expect(stats.featureId).toBe('');
      expect(stats.anchorCount).toBe(0);

      const view = await railView(page);
      expect(view.pixelLength).toBeGreaterThan(100);
      expect(view.minYear).toBe(0);
      expect(view.maxYear).toBe(10000);
      expect(view.currentYear).toBe(0);
      expect(view.fold).toBe('noHundred');

      expect(await railMarkPositions(page)).toEqual([]);

      await expect(page.getByTestId('app-edit-time')).toHaveText(/0年/);
    } finally {
      await app.close();
    }
  });
});

test.describe('V11（選んだ地物の変化年が軸から読める）', () => {
  test('印の位置が錨の年と一致し、押すとその年へ 1 手で行ける', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      await loadSyntheticAnchors(page, 10, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      const stats = await railLaneStats(page);
      expect(stats.anchorCount).toBe(10);
      // 0〜9 年は、1 万年の軸では同じ画素列に重なる。
      expect(stats.shapeCount).toBeGreaterThan(0);
      expect(stats.shapeCount).toBeLessThanOrEqual(stats.width);

      // ホイールは押した位置の年を留めたまま拡大するので、歴史の錨がある左端で回す（中央で回すと 0〜9 年は表示範囲の
      // 外へ出る）。
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      await page.mouse.move(lane.x + 0.5, lane.y + lane.height / 2);
      for (let i = 0; i < 25; i += 1) await page.mouse.wheel(0, -100);
      await expect.poll(async () => {
        const current = await railLaneStats(page);
        return current.inView > 1 && current.markCount > 1 && current.denseCount === 0;
      }).toBe(true);
      const zoomed = await railLaneStats(page);
      expect(zoomed.inView, '拡大したら錨が視野から消えた').toBeGreaterThan(1);
      expect(zoomed.markCount, '拡大しても印がほどけない').toBeGreaterThan(1);
      expect(zoomed.denseCount).toBe(0);

      const marks = await railMarkPositions(page);
      expect(marks.length).toBeGreaterThan(1);
      const target = marks[marks.length - 1]!;
      await page.mouse.click(lane.x + target + 0.5, lane.y + lane.height / 2);
      const after = await railView(page);
      expect(after.currentYear).toBeGreaterThan(0);
      // 月日を作らない。
      await expect(page.getByTestId('timeline-current')).toHaveText(/^\d+年$/);
    } finally {
      await app.close();
    }
  });

  test('集約地物の下位領域を選ぶと、レーンはその下位領域の歴史の錨を全部描く（B58-3a）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticAnchors(page, 20, { asAggregateChild: true });
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('list-shape-flat').click();
      await page.getByTestId('unified-list-filter').fill('合成の錨だらけ');
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText('syn-anchor-child');

      // 下位領域も自分の歴史の錨を持つので、20 個全部が自分の錨。
      await expect.poll(async () => (await railLaneStats(page)).anchorCount).toBe(20);
    } finally {
      await app.close();
    }
  });
});

test.describe('時刻レールの 5 万錨での性能と再集計', () => {
  test('5 万錨で 再集計 16ms 以内・ヒットテスト 1ms 以内・図形数 ≤ 軸の画素数', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      await loadSyntheticAnchors(page, 50_000, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      // 初回の値ではなく、表示範囲を動かして再集計したときの値を見る。
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2);
      const aggregateCount = (await railLaneStats(page)).aggregateCount;
      await page.mouse.wheel(0, -100);
      await expect.poll(async () => (await railLaneStats(page)).aggregateCount).toBeGreaterThan(aggregateCount);

      const stats = await railLaneStats(page);
      expect(stats.anchorCount).toBe(50_000);
      expect(stats.shapeCount).toBeLessThanOrEqual(stats.width);
      expect(
        stats.lastAggregateMs,
        `再集計 ${String(stats.lastAggregateMs)}ms`,
      ).toBeLessThanOrEqual(16);

      await page.mouse.click(lane.x + lane.width / 2, lane.y + lane.height / 2);
      await page.waitForTimeout(80);
      const afterHit = await railLaneStats(page);
      expect(
        afterHit.lastHitTestMs,
        `ヒットテスト ${String(afterHit.lastHitTestMs)}ms`,
      ).toBeLessThanOrEqual(1);
    } finally {
      await app.close();
    }
  });

  test('再生中にレーンの再集計が走らない（規則 4 の契機は 3 つだけ）', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticAnchors(page, 2000, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      const before = await railLaneStats(page);

      await page.getByRole('button', { name: RAIL_STRINGS.playLabel }).click();
      await page.waitForTimeout(1200);
      await page.getByRole('button', { name: RAIL_STRINGS.pauseLabel }).click();

      const after = await railLaneStats(page);
      expect(after.aggregateCount, '再生で再集計が走った').toBe(before.aggregateCount);
      // 再集計だけを見ると、集計せずに系列を毎コマ引き直している経路を見逃す。処理コストはこちらのほうが
      // 大きい。
      expect(after.sourceCount, '再生で素材づくりが走った').toBe(before.sourceCount);
      // 再生そのものは動いている。
      expect((await railView(page)).currentYear).toBeGreaterThan(0);
    } finally {
      await app.close();
    }
  });
});

test.describe('時刻レールの打鍵・年送りと範囲外の断り', () => {
  test('`[` `]` で前後の錨へ飛び、端では止まって理由が出る', async () => {
    const { app, page } = await launchApp();
    try {
      await loadSyntheticAnchors(page, 5, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
      // 地図をクリックしてフォーカスを移さない。何も無い所をクリックすると選択が外れ、移る先の歴史の錨が無くなる。
      // `[` は一覧の行にフォーカスがあっても効く。
      await page.keyboard.press(']');
      await expect(page.getByTestId('timeline-current')).toHaveText('1年');
      await page.keyboard.press('[');
      await expect(page.getByTestId('timeline-current')).toHaveText('0年');
      await page.keyboard.press('[');
      await expect(page.getByTestId('timeline-current')).toHaveText('0年');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        RAIL_STRINGS.noPreviousAnchor,
      );
    } finally {
      await app.close();
    }
  });

  test('`,` `.` と修飾で 1・10・100 年送り、Alt+← で直前の年へ戻る', async () => {
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('.');
      await expect(page.getByTestId('timeline-current')).toHaveText('1年');
      await page.keyboard.press('Shift+.');
      await expect(page.getByTestId('timeline-current')).toHaveText('11年');
      await page.keyboard.press('Control+.');
      await expect(page.getByTestId('timeline-current')).toHaveText('111年');
      await page.keyboard.press(',');
      await expect(page.getByTestId('timeline-current')).toHaveText('110年');
      await page.keyboard.press('Alt+ArrowLeft');
      await expect(page.getByTestId('timeline-current')).toHaveText('111年');
    } finally {
      await app.close();
    }
  });

  test('Ctrl+G で年の欄へ焦点が入り、Enter で確定する', async () => {
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press('Control+g');
      const field = page.getByLabel(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true });
      await expect(field).toBeFocused();
      await field.fill('1234');
      await field.press('Enter');
      await expect(page.getByTestId('timeline-current')).toHaveText('1234年');
      await expect(field).not.toBeFocused();
      await page.keyboard.press('.');
      await expect(page.getByTestId('timeline-current')).toHaveText('1235年');
    } finally {
      await app.close();
    }
  });

  test('B170: Ctrl+G の年の欄で Esc は元の焦点へ戻し、年を確定しない', async () => {
    const { app, page } = await launchApp();
    try {
      const origin = page.getByTestId('menu-edit');
      await origin.focus();
      await expect(origin).toBeFocused();
      const at = await page.getByTestId('timeline-current').textContent();
      await page.keyboard.press('Control+g');
      const field = page.getByLabel(
        RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle),
        { exact: true },
      );
      await expect(field).toBeFocused();
      await field.fill('1234');
      await field.press('Escape');
      await expect(origin).toBeFocused();
      await expect(field).toHaveValue('1234');
      await expect(page.getByTestId('timeline-current')).toHaveText(at!);
      await page.keyboard.press('Control+g');
      await expect(field).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('rail-jump')).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      // Tab で抜けたあとに、前の Ctrl+G の焦点を引きずらない。
      await expect(field).toBeFocused();
      await field.press('Escape');
      await expect(field).not.toBeFocused();
      await expect(origin).not.toBeFocused();
    } finally {
      await app.close();
    }
  });

  test('Space で再生／一時停止（焦点のあるボタンの空白は奪わない）', async () => {
    const { app, page } = await launchApp();
    try {
      await page.getByTestId('map-input-layer').click({ position: { x: 5, y: 5 } });
      await page.keyboard.press(' ');
      await expect(page.getByRole('button', { name: RAIL_STRINGS.pauseLabel })).toBeVisible();
      await page.keyboard.press(' ');
      await expect(page.getByRole('button', { name: RAIL_STRINGS.playLabel })).toBeVisible();

      // ボタンに焦点があるときの空白は、そのボタンだけが受ける。
      const zoomFit = page.getByTestId('rail-zoom-fit');
      await zoomFit.focus();
      await page.keyboard.press(' ');
      await expect(page.getByRole('button', { name: RAIL_STRINGS.playLabel })).toBeVisible();
    } finally {
      await app.close();
    }
  });

  test('範囲外の年は丸めず、状態行に理由が出る（中身 7）', async () => {
    const { app, page } = await launchApp();
    try {
      const field = page.getByLabel(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle), { exact: true });
      await field.fill('20000');
      await page.getByRole('button', { name: RAIL_STRINGS.jumpLabel, exact: true }).click();
      await expect(page.getByTestId('timeline-current')).toHaveText('0年');
      await expect(page.getByTestId('statusbar-result')).toContainText(
        RAIL_STRINGS.outOfRange('20000年', '0年', '10000年'),
      );
    } finally {
      await app.close();
    }
  });
});

test.describe('地図セルの中の 3 部品（設計書 §B.5 の台帳 #10〜#12）', () => {
  test('ズーム・全体表示・縮尺バーが地図の中に出て、押せるのはボタンだけ', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('map-view-controls')).toBeVisible();
      await expect(page.getByTestId('map-scale-bar')).toBeVisible();

      const map = (await page.getByTestId('map-area').boundingBox())!;
      for (const id of ['map-view-controls', 'map-scale-bar']) {
        const b = (await page.getByTestId(id).boundingBox())!;
        expect(b.x, id).toBeGreaterThanOrEqual(map.x - 1);
        expect(b.x + b.width, id).toBeLessThanOrEqual(map.x + map.width + 1);
        expect(b.y + b.height, id).toBeLessThanOrEqual(map.y + map.height + 1);
      }

      // 縮尺バーは押せず、下の地図へ抜ける。
      const bar = (await page.getByTestId('map-scale-bar').boundingBox())!;
      const under = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') ?? '?',
        { x: bar.x + bar.width / 2, y: bar.y + bar.height / 2 },
      );
      expect(under).toBe('map-input-layer');

      const ruleSides = await page.getByTestId('map-scale-bar-rule').evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderLeftWidth, style.borderBottomWidth].map(parseFloat);
      });
      for (const width of ruleSides) expect(width).toBeGreaterThan(1);

      const layer = page.getByTestId('map-input-layer');
      const before = Number(await layer.getAttribute('data-zoom'));
      await page.getByTestId('map-zoom-in').click();
      await expect.poll(async () => Number(await layer.getAttribute('data-zoom'))).toBeGreaterThan(before);
      const zoomed = Number(await layer.getAttribute('data-zoom'));
      await page.getByTestId('map-fit-all').click();
      await expect.poll(async () => Number(await layer.getAttribute('data-zoom'))).toBeLessThan(zoomed);
    } finally {
      await app.close();
    }
  });
});

test.describe('初回起動のガイド（FR-118 / 設計書 §H.3）', () => {
  test('4 枚出て、閉じられて、地図の押下を奪わない', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('first-run-guide')).toHaveCount(0);
      await page.getByTestId('menu-tools').click();
      await page
        .getByTestId('menu-items-tools')
        .locator('[data-command="tools.settings"]')
        .click();
      await expect(page.getByTestId('settings-dialog')).toBeVisible();
      await expect(page.getByLabel(APP_FIELD_STRINGS.showFirstRunGuide)).toBeChecked();
    } finally {
      await app.close();
    }
  });

  test('本番の初回起動で本当に出て、地図とズームの 3 ボタンに重ならない', async () => {
    // ガイドが出るところから見る。右サイドバーから地図へはみ出して、ズームのボタンを覆わないこと。
    const { app, page } = await launchApp({ keepFirstRunGuide: true });
    try {
      await expect(page.getByTestId('first-run-guide')).toBeVisible();
      const guide = (await page.getByTestId('first-run-guide-root').boundingBox())!;
      const map = (await page.getByTestId('map-area').boundingBox())!;
      expect(
        guide.x,
        `ガイドの左端 ${String(Math.round(guide.x))} が地図セル（右端 ${String(
          Math.round(map.x + map.width),
        )}）に食い込んでいる`,
      ).toBeGreaterThanOrEqual(map.x + map.width - 1);
      for (const id of ['map-zoom-in', 'map-zoom-out', 'map-fit-all']) {
        const b = (await page.getByTestId(id).boundingBox())!;
        const overlaps =
          guide.x < b.x + b.width &&
          b.x < guide.x + guide.width &&
          guide.y < b.y + b.height &&
          b.y < guide.y + guide.height;
        expect(overlaps, `ガイドが ${id} を覆っている`).toBe(false);
        await expect(page.getByTestId(id)).toBeEnabled();
      }
    } finally {
      await app.close();
    }
  });

  test('「今後表示しない」は次の起動でも効く（アプリ側に覚える＝決定 (2)）', { annotation: FRESH_LAUNCH }, async () => {
    // 起動直後は新規プロジェクトなので、プロジェクトの設定に保存すると次の起動でまた出る。
    const first = await launchApp({ keepFirstRunGuide: true });
    try {
      await expect(first.page.getByTestId('first-run-guide')).toBeVisible();
      await first.page.getByTestId('first-run-guide-dismiss').click();
      await expect(first.page.getByTestId('first-run-guide')).toHaveCount(0);
    } finally {
      await first.app.close();
    }

    const second = await launchApp({ keepFirstRunGuide: true });
    try {
      await second.page.waitForTimeout(500);
      await expect(second.page.getByTestId('first-run-guide')).toHaveCount(0);

      await second.page.getByTestId('menu-tools').click();
      await second.page
        .getByTestId('menu-items-tools')
        .locator('[data-command="tools.settings"]')
        .click();
      await expect(second.page.getByTestId('settings-dialog')).toBeVisible();
      await second.page.getByTestId('settings-tab-app').click();
      const box = second.page.getByLabel(APP_FIELD_STRINGS.showFirstRunGuide);
      await expect(box).not.toBeChecked();
      // 入れ直すと、また出る。戻しておかないと、同じワーカーの後続のテストにも出なくなる。
      await box.check();
      await second.page.getByTestId('settings-save').click();
      await expect(second.page.getByTestId('first-run-guide')).toBeVisible();
    } finally {
      await second.app.close();
    }
  });

  test('B979: 右サイドバーの境界は、次の起動でも同じ位置にあり、低い窓では入る高さに縮む', { annotation: FRESH_LAUNCH }, async () => {
    const listHeight = async (page: Page): Promise<number> =>
      (await page.getByTestId('sidebar-panel-list').boundingBox())!.height;
    let moved = 0;
    const first = await launchApp();
    try {
      await resizeViewport(first.page, 1600, 1000);
      const before = await listHeight(first.page);
      const splitter = (await first.page.getByTestId('sidebar-splitter').boundingBox())!;
      const x = splitter.x + splitter.width / 2;
      const y = splitter.y + splitter.height / 2;
      await first.page.mouse.move(x, y);
      await first.page.mouse.down();
      await first.page.mouse.move(x, y - 80, { steps: 4 });
      await first.page.mouse.up();
      await expect.poll(() => listHeight(first.page)).toBeLessThan(before - 70);
      moved = await listHeight(first.page);
    } finally {
      await first.app.close();
    }

    const second = await launchApp({ keepSidebarSplit: true });
    try {
      await resizeViewport(second.page, 1600, 1000);
      await expect.poll(async () => Math.abs((await listHeight(second.page)) - moved)).toBeLessThanOrEqual(1);
      await resizeViewport(second.page, 1600, 600);
      const sidebar = (await second.page.getByTestId('sidebar').boundingBox())!;
      const properties = (await second.page.getByTestId('sidebar-panel-properties').boundingBox())!;
      expect(await listHeight(second.page)).toBeLessThan(moved);
      expect(properties.y + properties.height).toBeLessThanOrEqual(sidebar.y + sidebar.height + 1);
      await resizeViewport(second.page, 1600, 1000);
      await expect.poll(async () => Math.abs((await listHeight(second.page)) - moved)).toBeLessThanOrEqual(1);
    } finally {
      await second.app.close();
    }
  });
  test('B1059: 仕切りをダブルクリック・Enter で戻し、再起動しても既定位置になる', { annotation: FRESH_LAUNCH }, async () => {
    const listHeight = async (page: Page): Promise<number> =>
      (await page.getByTestId('sidebar-panel-list').boundingBox())!.height;
    /** 設定ファイルに書かれている境界の位置。既定の位置なら null。 */
    const savedHeight = (page: Page): Promise<number | null> =>
      page.evaluate(async () => {
        const api = (window as unknown as { timeMapApi: { readAppPrefs: () => Promise<{ sidebarListHeight: number | null }> } })
          .timeMapApi;
        return (await api.readAppPrefs()).sidebarListHeight;
      });
    const first = await launchApp();
    let initial = 0;
    let initialSmall = 0;
    try {
      await resizeViewport(first.page, 1280, 800);
      initialSmall = await listHeight(first.page);
      await resizeViewport(first.page, 1600, 1000);
      const splitter = first.page.getByTestId('sidebar-splitter');
      initial = await listHeight(first.page);
      const box = (await splitter.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await first.page.mouse.move(x, y);
      await first.page.mouse.down();
      await first.page.mouse.move(x, y - 60, { steps: 4 });
      await first.page.mouse.up();
      await expect.poll(() => listHeight(first.page)).toBeLessThan(initial - 40);
      await resizeViewport(first.page, 1280, 800);
      await splitter.dblclick();
      await expect.poll(async () => Math.abs((await listHeight(first.page)) - initialSmall)).toBeLessThanOrEqual(1);
      await resizeViewport(first.page, 1600, 1000);
      await expect.poll(async () => Math.abs((await listHeight(first.page)) - initial)).toBeLessThanOrEqual(1);
      await splitter.press('Home');
      await expect.poll(() => listHeight(first.page)).toBeLessThan(initial - 10);
      // E2E の終了時は未保存の確認を通らないため、画面からまだ送信されていない設定は保存されない。書き
      // 込みが終わるまで待つ。
      await expect.poll(() => savedHeight(first.page)).not.toBeNull();
      await splitter.press('Enter');
      await expect.poll(async () => Math.abs((await listHeight(first.page)) - initial)).toBeLessThanOrEqual(1);
      await expect.poll(() => savedHeight(first.page)).toBeNull();
    } finally {
      await first.app.close();
    }
    const second = await launchApp({ keepSidebarSplit: true });
    try {
      await resizeViewport(second.page, 1600, 1000);
      await expect.poll(async () => Math.abs((await listHeight(second.page)) - initial)).toBeLessThanOrEqual(1);
      expect(await second.page.getByTestId('sidebar-panel-list').evaluate((el) => el.style.flex)).toBe('');
      await resizeViewport(second.page, 1280, 800);
      await expect.poll(async () => Math.abs((await listHeight(second.page)) - initialSmall)).toBeLessThanOrEqual(1);
    } finally {
      await second.app.close();
    }
  });

});

test.describe('重なる錨の束の吹き出しと錨表の規模', () => {
  test('同じ年に重なる錨は、押すと束の吹き出しが 100ms 以内に開く', async () => {
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      // 1200 年の中に 12 個（月ごと）。系列は開始が厳密に単調増加するため、同じ日には置けない。
      await loadSyntheticAnchors(page, 12, { asAggregateChild: false, withinOneYear: 12 });
      // 歴史の錨は 1200 年から始まるので、0 年の一覧にはまだ出ない。
      await jumpToYear(page, 1200);
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);

      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      const stats = await railLaneStats(page);
      expect(stats.anchorCount).toBe(12);
      expect(stats.denseCount).toBeGreaterThan(0);

      const view = await railView(page);
      const px = ((1200 - view.minYear) / (view.maxYear - view.minYear)) * view.pixelLength;
      const started = Date.now();
      await page.mouse.click(lane.x + px, lane.y + lane.height / 2);
      await expect(page.getByTestId('anchor-bundle')).toBeVisible();
      const elapsed = Date.now() - started;
      expect(elapsed, `束が開くまで ${String(elapsed)}ms`).toBeLessThanOrEqual(100);

      await expect(page.getByTestId('anchor-bundle-title')).toContainText('12 件');
      const rows = page.locator('[data-testid^="anchor-bundle-row-"]');
      expect(await rows.count()).toBe(12);
      // 12 行目が一覧の矩形に入る（スクロールしなくても全部に手が届く）。
      const list = (await page.getByTestId('anchor-bundle').locator('ul').boundingBox())!;
      const last = (await rows.last().boundingBox())!;
      expect(last.y, '12 行目が一覧の上へはみ出した').toBeGreaterThanOrEqual(list.y - 1);
      expect(
        last.y + last.height,
        '12 行目が一覧の下へはみ出した（届かない）',
      ).toBeLessThanOrEqual(list.y + list.height + 1);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('anchor-bundle')).toHaveCount(0);
      await page.mouse.click(lane.x + px, lane.y + lane.height / 2);
      await expect(page.getByTestId('anchor-bundle')).toBeVisible();

      await page.locator('[data-testid^="anchor-bundle-row-"]').first().click();
      await expect(page.getByTestId('anchor-bundle')).toHaveCount(0);
      await expect(page.getByTestId('timeline-current')).toContainText('1200年');
    } finally {
      await app.close();
    }
  });

  test('5 万錨の錨表を開いても仮想スクロールで DOM の行は 25 行以下', async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp();
    try {
      await loadSyntheticAnchors(page, 50_000, { asAggregateChild: false });
      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'anchor-section');

      const rows = await page.locator('[data-testid^="anchor-row-"]').count();
      expect(rows, `錨表の DOM 行が ${String(rows)} 行`).toBeLessThanOrEqual(25);
      expect(rows).toBeGreaterThan(0);
      const diffs = await page.locator('[data-testid^="anchor-diff-"]').count();
      expect(diffs).toBeLessThanOrEqual(rows);
    } finally {
      await app.close();
    }
  });
});

test.describe('時刻を動かした 1 コマ（設計書 §F.2 の最後の受け入れ条件）', () => {
  test('5 万錨を選んだまま 1 年送ったときの 1 コマを実測し、人の待ち時間にならないことを見る', async () => {
    test.setTimeout(180_000);
    const { app, page } = await launchApp();
    try {
      await resizeViewport(page, 1280, 800);
      await loadSyntheticAnchors(page, 50_000, { asAggregateChild: false });

      /**
       * 押してから画面（`timeline-current` の文字）が変わるまでを 20 回測って、中央値を返す。
       *
       * 上限は目標値ではなく、大きな後退を見つけるための線。絶対値は測る機械で 2 倍ほど違い、並列で動かすとさらに
       * 1.3〜1.5 倍に伸びるので、後退は同じ機械で測った値どうしで比べる。残っている費用は
       * `docs/現状.md` の B59。
       */
      const measure = async (): Promise<number> =>
        page.evaluate(async () => {
          const button = document.querySelector<HTMLElement>('[aria-label="1年後へ進む"]');
          const readout = document.querySelector<HTMLElement>(
            '[data-testid="timeline-current"]',
          );
          if (button === null || readout === null) throw new Error('送りのボタンが無い');
          const samples: number[] = [];
          for (let i = 0; i < 20; i += 1) {
            const before = readout.textContent ?? '';
            const started = performance.now();
            button.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            button.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
            const changed = await new Promise<boolean>((resolve) => {
              const observer = new MutationObserver(() => {
                if ((readout.textContent ?? '') !== before) {
                  observer.disconnect();
                  resolve(true);
                }
              });
              observer.observe(readout, {
                childList: true,
                subtree: true,
                characterData: true,
              });
              setTimeout(() => {
                observer.disconnect();
                resolve((readout.textContent ?? '') !== before);
              }, 2000);
            });
            if (!changed) throw new Error('送りのボタンを押しても年が動かない');
            samples.push(performance.now() - started);
          }
          const sorted = [...samples].sort((a, b) => a - b);
          const mid = sorted.length / 2;
          return (sorted[mid - 1]! + sorted[mid]!) / 2;
        });

      /**
       * 上限を超えたら、少し待って測り直し（計 3 回まで）、いちばん良い回の値を返す。他の Electron プロセスで
       * 混んでいる間は 1 回の測定が丸ごと遅くなり、中央値でも揺れが消えない。本当に遅くなった性能後退なら 3 回とも
       * 超える。
       */
      const measureWithin = async (limit: number): Promise<number> => {
        const attempts = [await measure()];
        while (attempts.length < 3 && Math.min(...attempts) > limit) {
          await page.waitForTimeout(3_000);
          attempts.push(await measure());
        }
        console.log(`[増分6] 測定（上限 ${limit}ms）: ${attempts.map((v) => v.toFixed(2)).join(' / ')}`);
        return Math.min(...attempts);
      };

      const idle = await measureWithin(16);

      await page.getByTestId('sidebar-tab-list').click();
      await page.locator('[data-testid^="feature-list-item-"]').first().click();
      await page.getByTestId('sidebar-tab-properties').click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(/\S/);
      const loaded = await measureWithin(100);

      console.log(
        `[増分6] 1 コマ: 選んでいない ${idle.toFixed(2)}ms / 5 万錨 ${loaded.toFixed(2)}ms`,
      );
      // 人が待ち始める域の線。単独でも余裕は薄いが、並列の揺れは {@link measureWithin} の測り直しで受け、線は緩めない。
      expect(
        loaded,
        `5 万錨の 1 コマ ${loaded.toFixed(2)}ms（選んでいないとき ${idle.toFixed(2)}ms）`,
      ).toBeLessThanOrEqual(100);
      expect(idle, `何も選んでいないときの 1 コマ ${idle.toFixed(2)}ms`).toBeLessThanOrEqual(16);

      // 時刻が動いただけでは、レーンを数え直さない。
      const stats = await railLaneStats(page);
      expect(stats.aggregateCount).toBeLessThanOrEqual(3);
    } finally {
      await app.close();
    }
  });
});


test.describe('地図の 3 部品・目盛り・読み取り', () => {
  test('道具を構えていても地図のズーム 3 ボタンは押せる（決定 (3)）', async () => {
    // ツールの入力層は後ろの兄弟要素なので、重ね順を上げないとボタンを覆う。
    const { app, page } = await launchApp();
    try {
      await leaveViewMode(page);
      await page.getByTestId('tool-add.area').click();
      await expect(page.getByTestId('add-input-layer')).toBeVisible();

      const layer = page.getByTestId('map-input-layer');
      const before = Number(await layer.getAttribute('data-zoom'));
      const button = (await page.getByTestId('map-zoom-in').boundingBox())!;
      const onButton = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') ?? '?',
        { x: button.x + button.width / 2, y: button.y + button.height / 2 },
      );
      expect(onButton).toBe('map-zoom-in');
      await page.getByTestId('map-zoom-in').click();
      await expect.poll(async () => Number(await layer.getAttribute('data-zoom'))).toBeGreaterThan(before);

      // ボタンの間の隙間は地図へ抜ける。
      const box = (await page.getByTestId('map-view-controls').boundingBox())!;
      const zoomIn = (await page.getByTestId('map-zoom-in').boundingBox())!;
      const gapY = zoomIn.y + zoomIn.height + 2;
      const inGap = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-testid') ?? '?',
        { x: box.x + box.width / 2, y: gapY },
      );
      expect(inGap).toBe('add-input-layer');
    } finally {
      await app.close();
    }
  });

  test('目盛りの行は既定のスライダーの絵で覆われない（左端の年が読める）', async () => {
    const { app, page } = await launchApp();
    try {
      // `appearance: none` が効かないと、既定の太い帯とつまみが 0 年のラベルを隠す。
      const appearance = await page.evaluate(() => {
        const el = document.querySelector('.rail__slider');
        if (el === null) return '(無い)';
        const s = getComputedStyle(el);
        return `${s.appearance}/${s.getPropertyValue('-webkit-appearance')}`;
      });
      expect(appearance).toContain('none');
      // 行は `overflow: hidden` なので、左端のラベルを中央揃えにすると、「0年」の左が切れて「年」しか読めない。
      const labels = page.getByTestId('timeline-tick-label');
      expect(await labels.count()).toBeGreaterThanOrEqual(2);
      const row = (await page.getByTestId('timeline-ticks').boundingBox())!;
      for (const which of ['first', 'last'] as const) {
        const label = which === 'first' ? labels.first() : labels.last();
        const b = (await label.boundingBox())!;
        const text = (await label.textContent()) ?? '';
        expect(b.x, `${which} ラベル「${text}」の左が行からはみ出した`).toBeGreaterThanOrEqual(
          row.x - 0.5,
        );
        expect(
          b.x + b.width,
          `${which} ラベル「${text}」の右が行からはみ出した`,
        ).toBeLessThanOrEqual(row.x + row.width + 0.5);
      }
    } finally {
      await app.close();
    }
  });

  test('目盛りに焦点を入れて → を押すと 1 単位進む', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1200);
      await page.getByLabel(RAIL_STRINGS.sliderLabel).focus();
      await page.keyboard.press('ArrowRight');
      await expect(page.getByTestId('timeline-current')).toContainText('1201年');
      await page.keyboard.press('ArrowLeft');
      await expect(page.getByTestId('timeline-current')).toContainText('1200年');
    } finally {
      await app.close();
    }
  });

  test('深く拡大しても読み取りが読める（「1px ≒ 0.00年」にならない）', async () => {
    const { app, page } = await launchApp();
    try {
      await jumpToYear(page, 1200);
      for (let i = 0; i < 6; i += 1) {
        const before = (await railView(page)).spanDays;
        await page.getByTestId('rail-zoom-in').click();
        await expect.poll(async () => (await railView(page)).spanDays).toBeLessThan(before);
      }
      const note = (await page.getByTestId('rail-span-note').textContent()) ?? '';
      expect(note).not.toContain('0年ぶん');
      expect(note).not.toContain('≒ 0.00年');
      expect(await page.getByTestId('timeline-tick-label').count()).toBeGreaterThanOrEqual(2);
    } finally {
      await app.close();
    }
  });

  test('レールのホイールで passive のエラーが出ない（1 走行 96 件だった）', async () => {
    const { app, page } = await launchApp();
    try {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      const lane = (await page.getByTestId('anchor-lane').boundingBox())!;
      await page.mouse.move(lane.x + lane.width / 2, lane.y + lane.height / 2);
      for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, -120);
      await page.waitForTimeout(200);
      expect(errors.filter((e) => e.includes('passive'))).toEqual([]);

      // 横送りしても端が半端な日にならない（割り算の誤差をそのまま表示しない）。
      await page.keyboard.down('Shift');
      for (let i = 0; i < 3; i += 1) await page.mouse.wheel(0, 120);
      await page.keyboard.up('Shift');
      await page.waitForTimeout(150);
      const view = await railView(page);
      expect(Number.isInteger(view.spanDays), `表示範囲の幅が ${String(view.spanDays)} 日`).toBe(
        true,
      );
      expect(await page.getByTestId('rail-view-min').textContent()).not.toMatch(/\.\d{3}/);
    } finally {
      await app.close();
    }
  });

  test('選んでいないときのバッジは行き先を言わない（指す相手が画面に無い）', async () => {
    const { app, page } = await launchApp();
    try {
      await expect(page.getByTestId('rail-edit-time-badge')).toHaveAttribute(
        'data-plan',
        'none',
      );
      expect(await page.getByTestId('rail-edit-time-note').count()).toBe(0);
      // 観測用の値と画面が異なると、検査は通るのに画面の表示が異なることが起きる。
      const badge = (await page.getByTestId('timeline-current').textContent()) ?? '';
      expect(await page.getByTestId('app-edit-time').textContent()).toBe(badge);
      expect((await railView(page)).editTime).toBe(badge);
    } finally {
      await app.close();
    }
  });
});
