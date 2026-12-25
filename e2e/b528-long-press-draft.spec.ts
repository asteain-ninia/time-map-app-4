import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, projectStats } from './helpers';

for (const answer of ['cancel', 'confirm'] as const) {
  test(`B528: 年送りを長押ししても入力破棄の確認中は最初の移動先から進まない (${answer})`, async () => {
    const face = leafTile('a', -20, -20, 40, 40);
    const path = test.info().outputPath('long-press-draft.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [history('a', [{ year: 1000, features: [face.feature], vertices: face.vertices }])],
      }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page, path)).toBe('loaded');
      await jumpToYear(page, 1100);
      await enterEditMode(page);
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-a').click();
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      const originalName = await name.inputValue();
      await name.fill('編集中の名');
      const before = await projectStats(page);
      const current = page.getByTestId('timeline-current');
      const button = page.getByTestId('timeline-step').getByRole('button').last();
      const box = await button.boundingBox();
      expect(box).not.toBeNull();
      if (box === null) throw new Error('年送りボタンの寸法がありません');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      try {
        await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
        await expect(current).toHaveText('1101年');
        // 最初の移動で1101年になって確認が出る。繰り返しの開始350ms、間隔120msを複数回過ぎても進まない。
        await page.waitForTimeout(1000);
        await expect(current).toHaveText('1101年');
        await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
      } finally {
        await page.mouse.up();
      }
      await page.getByTestId(`draft-discard-confirm-${answer}`).click();
      // 確認の裏で保留先も送り続けていないこと。
      await expect(current).toHaveText(answer === 'cancel' ? '1100年' : '1101年');
      await expect(name).toHaveValue(answer === 'cancel' ? '編集中の名' : originalName);
      await expect(page.getByTestId('app-active-feature')).toHaveText('a');
      expect(await projectStats(page)).toEqual(before);
    } finally {
      await app.close();
    }
  });
}
