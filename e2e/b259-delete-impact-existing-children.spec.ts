// B259: 実行によって作られた記録を実ファイルで開き、確認の件数・名前を実機の入口から見る。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { caseOne, caseTwo } from '../src/ui/fixtures-delete-impact-b259';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

for (const scenario of [
  { name: '終了後に所属錨を動かした州', root: () => caseOne(1500).result, id: 'P', year: 1100, line: null },
  { name: '下位を失って連合の下に存在しなくなった国', root: () => caseTwo().result, id: 'U', year: 1500,
    line: PROPERTY_STRINGS.impactPromoted(1, '州r') },
]) {
  test(`B259: ${scenario.name}は全年削除の確認に数えない`, async () => {
    const path = test.info().outputPath('existing-child.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({ manifest: serialize(scenario.root()), baseMapImage: new Uint8Array() }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await enterEditMode(page);
      await jumpToYear(page, scenario.year);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId(`feature-list-item-${scenario.id}`).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(scenario.id);
      const before = await projectStats(page);
      await page.getByTestId('statusbar').click();
      await page.keyboard.press('Delete');
      await expect(page.getByTestId('delete-impact')).toBeVisible();
      const referenced = page.getByTestId('delete-impact-referenced');
      if (scenario.line === null) await expect(referenced).toHaveCount(0);
      else {
        await expect(referenced).toContainText(scenario.line);
        await expect(referenced).not.toContainText('国Q');
      }
      expect(await projectStats(page)).toEqual(before);
      await page.getByTestId('delete-impact-cancel').click();
      await expect(page.getByTestId('delete-impact')).toHaveCount(0);
      expect(await projectStats(page)).toEqual(before);
      await expect(page.getByTestId('app-active-feature')).toHaveText(scenario.id);
    } finally {
      await app.close();
    }
  });
}
