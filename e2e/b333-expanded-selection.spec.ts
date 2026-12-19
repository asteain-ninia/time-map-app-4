import { expect, test, type Page } from '@playwright/test';

import {
  SYNTHETIC_NEST_PARENT_ID, SYNTHETIC_NEST_PARENT_NAME, syntheticNestChildName,
} from '../src/ui/e2e/synthetic-project';
import { APP_STRINGS } from '../src/ui/shell/strings';

import { jumpToYear, launchApp, loadSyntheticNested, openDepthOptions } from './helpers';

async function fills(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => (window as unknown as {
    __E2E__: { getDrawnFeatureFills: () => Record<string, string> };
  }).__E2E__.getDrawnFeatureFills());
}

test('B333: status distinguishes an expanded outline from a folded fill', async () => {
  const { app, page } = await launchApp();
  try {
    await loadSyntheticNested(page, 2, [1000]);
    await jumpToYear(page, 1000);
    await page.getByTestId('sidebar-tab-list').click();
    const status = page.getByTestId('statusbar-result');
    const active = page.getByTestId('app-active-feature');
    const parent = page.getByTestId(`feature-list-item-${SYNTHETIC_NEST_PARENT_ID}`);
    const filter = page.getByTestId('unified-list-filter');
    const childId = 'syn-nest-child-0';
    const child = page.getByTestId(`feature-list-item-${childId}`);
    const invisibleFill = 'rgba(0, 0, 0, 0)';

    // 深さ 0 の普通の親には特別な描画の知らせは出ない。
    const dismiss = page.getByTestId('statusbar-result-dismiss');
    if (await dismiss.isVisible()) await dismiss.click();
    await parent.click();
    await expect(active).toHaveText(SYNTHETIC_NEST_PARENT_ID);
    await expect.poll(async () => (await fills(page))[SYNTHETIC_NEST_PARENT_ID]).toBeDefined();
    expect((await fills(page))[SYNTHETIC_NEST_PARENT_ID]).not.toBe(invisibleFill);
    await expect(dismiss).toHaveCount(0);

    // 同じ深さで畳まれている子を選ぶと、従来どおり選んだ子を塗る。
    await filter.fill(syntheticNestChildName(0));
    await child.click();
    await expect(active).toHaveText(childId);
    await expect(status).toContainText(APP_STRINGS.forcedDraw(syntheticNestChildName(0), 1));
    await expect.poll(async () => (await fills(page))[childId]).toBeDefined();
    expect((await fills(page))[childId]).not.toBe(invisibleFill);
    await filter.clear();

    // 深さ 1 のときは子の塗りが生きており、選んだ親は枠線しか足されない。
    await openDepthOptions(page);
    await page.getByTestId('global-depth-slider').fill('1');
    await expect(page.getByTestId('global-depth-readout')).toContainText('1');
    await page.keyboard.press('Escape');
    await parent.click();
    await expect(active).toHaveText(SYNTHETIC_NEST_PARENT_ID);
    await expect.poll(async () => (await fills(page))[SYNTHETIC_NEST_PARENT_ID]).toBe(invisibleFill);
    expect((await fills(page))[childId]).toBeDefined();
    expect((await fills(page))[childId]).not.toBe(invisibleFill);
    expect.soft(await status.textContent()).toContain('枠線だけ');

    // 背景を押して選択を外せば、足した枠線だけが消え、子は残る。
    const map = (await page.getByTestId('map-input-layer').boundingBox())!;
    await page.mouse.click(map.x + 18, map.y + 18);
    await expect(active).toHaveText('');
    await expect.poll(async () => (await fills(page))[SYNTHETIC_NEST_PARENT_ID]).toBeUndefined();
    expect((await fills(page))[childId]).toBeDefined();

    // 同じ深さでも子がすべて表示条件で隠れていれば、親は従来どおり塗る。
    for (const i of [0, 1]) {
      await filter.fill(syntheticNestChildName(i));
      await page.getByTestId(`ledger-eye-syn-nest-child-${i}`).click();
    }
    await filter.clear();
    await parent.click();
    await expect(active).toHaveText(SYNTHETIC_NEST_PARENT_ID);
    await expect(status).toContainText(APP_STRINGS.forcedDraw(SYNTHETIC_NEST_PARENT_NAME, 0));
    await expect.poll(async () => (await fills(page))[SYNTHETIC_NEST_PARENT_ID]).toBeDefined();
    expect((await fills(page))[SYNTHETIC_NEST_PARENT_ID]).not.toBe(invisibleFill);
    expect((await fills(page))[childId]).toBeUndefined();
  } finally {
    await app.close();
  }
});
