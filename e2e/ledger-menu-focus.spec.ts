// B477: 一覧の行のメニューから開いた削除の確認を閉じたら、フォーカスが一覧へ戻って ↓ で
// 続けられる。一覧にフォーカスがある状態から地図を右クリックして開いたときは一覧へ戻さず、地図の
// 単一キーが効く。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { MENU_ITEM_KIND } from '../src/domain/context-menu/items';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { enterEditMode, launchApp, liveCamera, loadProject, worldToClient } from './helpers';

test('B477: 行のメニュー → 全部の年から削除の後は一覧へ、地図の右クリックの後は地図へ戻る', async () => {
  const { app, page } = await launchApp();
  try {
    const tiles = [0, 1, 2].map((i) => leafTile(`syn-000${String(i)}`, i * 20, 0, 10, 10));
    const path = test.info().outputPath('project.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({ manifest: serialize({
      ...buildEmptyProject(),
      histories: tiles.map((tile) =>
        history(String(tile.feature.id), [{ year: 0, features: [tile.feature], vertices: tile.vertices }])),
    }), baseMapImage: new Uint8Array() }));
    expect(await loadProject(page, path)).toBe('loaded');
    await enterEditMode(page);
    const ledger = page.getByTestId('ledger-scroller');
    const selected = page.getByTestId('app-active-feature');
    const impact = page.getByTestId('delete-impact');
    const menuDelete = page.getByTestId('context-menu').locator(`[data-item-kind="${MENU_ITEM_KIND.Delete}"]`);

    await page.getByTestId('feature-list-item-syn-0000').click();
    await ledger.focus();
    for (const answer of ['cancel', 'confirm']) {
      await page.keyboard.press('Shift+F10');
      await menuDelete.focus();
      await page.keyboard.press('Enter');
      await expect(impact).toBeVisible();
      await page.getByTestId(`delete-impact-${answer}`).click();
      await expect(impact).toHaveCount(0);
      await expect(ledger).toBeFocused();
    }
    await expect(page.getByTestId('feature-list-item-syn-0000')).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(selected).toHaveText('syn-0001');
    await page.keyboard.press('ArrowDown');
    await expect(selected).toHaveText('syn-0002');
    await expect(ledger).toBeFocused();

    // 一覧にフォーカスが残ったまま、地図の syn-0001 の上を右クリックする（選ぶと視点が寄るので、移動が
    // 終わるのを待つ）。
    await page.keyboard.press('ArrowUp');
    await expect(selected).toHaveText('syn-0001');
    await expect.poll(async () => (await liveCamera(page)).centerLon).toBeCloseTo(25, 3);
    await expect(ledger).toBeFocused();
    const at = await worldToClient(page, { lon: 25, lat: 5 });
    await page.mouse.click(at.x, at.y, { button: 'right' });
    await menuDelete.click();
    await expect(impact).toBeVisible();
    await page.getByTestId('delete-impact-cancel').click();
    await expect(impact).toHaveCount(0);
    await expect(selected).toHaveText('syn-0001');
    await expect(page.locator('body')).toBeFocused();
    await page.keyboard.press('n');
    await expect(page.getByTestId('tool-edit.vertex')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await app.close();
  }
});
