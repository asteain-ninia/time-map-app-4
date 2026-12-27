// 右サイドバーの「選んだ地物」の欄を実際のサイズで確認する。スクロール領域が 1 つで、入力中の欄と［保存］が見える
// （B585）。別の地物を選ぶと先頭へ戻る（B593）。横幅に余裕があれば、時間軸とステータスバーの文を切り詰めない
// （B597）。

import { expect, test, type Page } from '@playwright/test';

import {
  addInputLayerBox,
  armAddAreaTool,
  clickClearOfStickyBars,
  commitSquareFace,
  enterEditMode,
  jumpToYear,
  launchApp,
  openPropertySection,
} from './helpers';

const SIZES = [
  { width: 1366, height: 768 },
  { width: 1280, height: 800 },
  { width: 800, height: 600 },
] as const;

/** 0 年に 2 つの面を描き、どちらの歴史の錨も無い 1450 年へ移る。1 つ目を選んでいる。 */
async function twoFacesAt1450(page: Page): Promise<readonly [string, string]> {
  await page.setViewportSize({ width: 1366, height: 768 });
  await armAddAreaTool(page);
  const b = await addInputLayerBox(page);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const first = await commitSquareFace(page, cx - 120, cy, 60, { name: 'アルド王国' });
  const second = await commitSquareFace(page, cx + 120, cy, 60, { name: 'ベルン王国' });
  await enterEditMode(page);
  await jumpToYear(page, 1450);
  await page.getByTestId(`feature-list-item-${first}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(first);
  return [first, second];
}

/** 欄の中で、いま中身があふれてスクロールできる所の位置（入力欄そのものは除く）。 */
async function scrollTops(page: Page): Promise<readonly number[]> {
  return page.getByTestId('sidebar-panel-properties').evaluate((panel) =>
    [...panel.querySelectorAll('*')]
      .filter(
        (e) =>
          !e.matches('textarea') &&
          /auto|scroll/.test(getComputedStyle(e).overflowY) &&
          e.scrollHeight > e.clientHeight,
      )
      .map((e) => e.scrollTop),
  );
}

/** 焦点のある欄と［保存］が、上下の端まで隠れずに出ているか。 */
async function visibleParts(page: Page): Promise<{ readonly field: boolean; readonly save: boolean }> {
  return page.evaluate(() => {
    const shown = (e: Element | null): boolean => {
      if (e === null) return false;
      const r = e.getBoundingClientRect();
      const x = r.left + r.width / 2;
      return document.elementFromPoint(x, r.top + 3) === e && document.elementFromPoint(x, r.bottom - 3) === e;
    };
    return {
      field: document.activeElement instanceof HTMLInputElement && shown(document.activeElement),
      save: shown(document.querySelector('[data-testid="save-button"]')),
    };
  });
}

/** その要素の文字を描くのに、実際に使われた書体。 */
async function fontsOf(page: Page, selector: string): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
  await cdp.detach();
  return fonts.map((f) => `${f.familyName}（${String(f.glyphCount)} 字）`).join('・');
}

test('B585: 終了年を入力して案内が増えても、入力中の欄と［保存］が見え、スクロールする所は 1 つ', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await twoFacesAt1450(page);
    await openPropertySection(page, 'anchor-section');
    const panel = page.getByTestId('sidebar-panel-properties');
    await clickClearOfStickyBars(panel.locator('[data-testid^="anchor-interval-summary-"]').first());
    await clickClearOfStickyBars(
      panel.locator('[data-testid^="anchor-interval-end-"][data-testid$="-specify"]').first(),
    );
    const year = panel.locator('[data-testid^="anchor-interval-end-"][data-testid$="-year"]').first();
    await year.click();
    await page.keyboard.type('1600');
    await expect(year).toHaveValue('1600');
    await expect(page.getByTestId('save-button')).toBeEnabled();

    for (const size of SIZES) {
      await page.setViewportSize(size);
      const label = `${String(size.width)}x${String(size.height)}`;
      await expect.poll(() => visibleParts(page), { message: label }).toEqual({ field: true, save: true });
      await expect.poll(async () => (await scrollTops(page)).length, { message: label }).toBe(1);
    }
  } finally {
    await app.close();
  }
});

test('B585: 1920×1080 では、名前から存続期間の行までがスクロールせずに見える。仕切りを動かした後は、その高さを保つ', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await twoFacesAt1450(page);
    await page.setViewportSize({ width: 1920, height: 1080 });
    // 欄からはみ出した高さ（px）。書体で行の高さが変わるので、失敗したときに何 px 足りないかと書体が
    // 分かるようにする。
    const hidden = (): Promise<number> =>
      page.evaluate(() => {
        const rect = (id: string): DOMRect => document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
        const body = rect('property-panel-body');
        const over = Math.max(body.top - rect('basic-info').top, rect('existence-row').bottom - body.bottom - 1, 0);
        return Math.round(over * 10) / 10;
      });
    console.log(`B585: 存続期間の値の書体は ${await fontsOf(page, '[data-testid="existence-value"]')}`);
    await expect.poll(hidden, { message: '名前から存続期間の行までのうち、欄の外へ出た高さ（px）' }).toBe(0);
    // メイリオの無い PC では游ゴシックになり、行が高くなる。その書体でも入る。
    const yuGothic = await page.addStyleTag({ content: '* { font-family: "Segoe UI", "Yu Gothic" !important; }' });
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect.poll(hidden, { message: '游ゴシックで、欄の外へ出た高さ（px）' }).toBe(0);
    await yuGothic.evaluate((e) => (e as HTMLElement).remove());

    expect((await page.getByTestId('ledger-scroller').boundingBox())!.height, '地物一覧に 9 行ほど残る').toBeGreaterThan(28 * 8);

    const list = page.getByTestId('sidebar-panel-list');
    const height = (): Promise<number> => list.evaluate((el) => Math.round(el.getBoundingClientRect().height));
    await page.getByTestId('sidebar-splitter').press('End');
    const chosen = await height();
    expect(chosen).toBeGreaterThan(400);
    await page.getByTestId('sidebar-tab-properties').click();
    expect(await height()).toBe(chosen);
  } finally {
    await app.close();
  }
});

test('B593: 下までスクロールしていても、別の地物を選ぶと先頭へ戻る', async () => {
  const { app, page } = await launchApp();
  try {
    const [first, second] = await twoFacesAt1450(page);
    for (const [size, from, to] of [
      [SIZES[0], first, second],
      [SIZES[2], second, first],
    ] as const) {
      await page.setViewportSize(size);
      await expect(page.getByTestId('app-active-feature')).toHaveText(from);
      // ウィンドウの大きさを変えた直後は、スクロール領域が次のフレームで切り替わるので、動くまで
      // 再試行する。
      await expect(async () => {
        await page.getByTestId('sidebar-panel-properties').evaluate((panel) => {
          for (const e of panel.querySelectorAll('*')) {
            if (/auto|scroll/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight;
          }
        });
        // 切り替わりを挟んでもスクロール位置が残ることを確かめる。
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        expect(Math.max(...(await scrollTops(page)))).toBeGreaterThan(0);
      }).toPass({ timeout: 10_000 });
      await page.getByTestId(`feature-list-item-${to}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(to);
      await expect.poll(async () => Math.max(...(await scrollTops(page)))).toBe(0);
    }
  } finally {
    await app.close();
  }
});

test('B597: 横に空きがあれば、時間軸の行き先の文とステータスバーの「元に戻せます」を切らない', async () => {
  const { app, page } = await launchApp();
  try {
    await twoFacesAt1450(page);
    const rail = page.getByTestId('rail-edit-time-note');
    const undo = page.getByTestId('statusbar-undo').locator('span');
    await expect(rail).toContainText('歴史の錨を新しく作成します');
    await expect(undo).toContainText('元に戻せます: ベルン王国');
    for (const text of [rail, undo]) {
      expect(await text.evaluate((e) => e.scrollWidth > e.clientWidth), (await text.textContent()) ?? '').toBe(false);
    }
  } finally {
    await app.close();
  }
});
