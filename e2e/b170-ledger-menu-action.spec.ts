import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { MENU_ITEM_KIND } from '../src/domain/context-menu/items';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { enterEditMode, launchApp, loadProject } from './helpers';

async function chooseWithKeyboard(page: Page, kind: string): Promise<void> {
  const menu = page.getByTestId('context-menu');
  const item = menu.locator(`[data-item-kind="${kind}"]`);
  await expect(item).toBeEnabled();
  for (let i = 0; i <= await menu.locator('[data-item-kind]').count(); i += 1) {
    if (await item.evaluate((element) => element === document.activeElement)) {
      await page.keyboard.press('Enter');
      return;
    }
    await page.keyboard.press('ArrowDown');
  }
  throw new Error(`No keyboard focus for ${kind}`);
}

for (const trigger of ['Shift+F10', 'ContextMenu', 'mouse'] as const) {
  test(`B170: ${trigger} で一覧の行から種別の編集と個別非表示に届く`, async () => {
    const { app, page } = await launchApp();
    try {
      const a = leafTile('syn-0000', 0, 0, 10, 10);
      const b = leafTile('syn-0001', 20, 0, 10, 10);
      const path = test.info().outputPath('project.gimoza');
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, buildTmap({ manifest: serialize({
        ...buildEmptyProject(),
        histories: [
          history('syn-0000', [{ year: 0, features: [a.feature], vertices: a.vertices }]),
          history('syn-0001', [{ year: 0, features: [b.feature], vertices: b.vertices }]),
        ],
      }), baseMapImage: new Uint8Array() }));
      expect(await loadProject(page, path)).toBe('loaded');
      await enterEditMode(page);
      const row = page.getByTestId('feature-list-item-syn-0000');
      const ledger = page.getByTestId('ledger-scroller');
      const selected = page.getByTestId('app-active-feature');
      const menu = page.getByTestId('context-menu');
      await row.click();
      await expect(selected).toHaveText('syn-0000');
      const open = async () => {
        if (trigger === 'mouse') {
          await row.click({ button: 'right' });
        } else {
          await ledger.focus();
          await page.keyboard.press(trigger);
        }
        await expect(menu).toBeVisible();
      };
      const choose = async (kind: string) => {
        if (trigger === 'mouse') await menu.locator(`[data-item-kind="${kind}"]`).click();
        else await chooseWithKeyboard(page, kind);
        await expect(menu).toHaveCount(0);
      };
      await open();
      await choose(MENU_ITEM_KIND.EditProperties);
      const kind = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.kindLabelLabel);
      await expect(kind).toBeEditable();
      await kind.fill('州');
      await page.getByTestId('save-button').click();
      await expect(kind).toHaveValue('州');
      await page.getByTestId('sidebar-tab-list').click();
      await expect(page.getByTestId('ledger-kind-syn-0000')).toHaveText('州');
      await open();
      await choose(MENU_ITEM_KIND.HideFeature);
      await expect(page.getByTestId('ledger-eye-syn-0000')).toHaveText('🚫', { timeout: 3000 });
      await expect(selected).toHaveText('syn-0000');
    } finally {
      await app.close();
    }
  });
}
