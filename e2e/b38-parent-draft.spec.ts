import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';

import { manifestSchema } from '../src/domain/persistence/schema';
import { RAIL_STRINGS } from '../src/ui/timeline/rail-strings';

import { armAddAreaTool, commitOneFace, jumpControls, jumpToYear, launchApp, placeVertices, requestYear, squareCorners } from './helpers';
import { createScratchDirs } from './scratch-dirs';

const scratch = createScratchDirs('gimoza-b38-');
test.afterEach(scratch.removeAll);

for (const route of ['slider', 'direct', 'calendar'] as const) {
  test(`B38: ${route} で親がいない時点へ移る前に、選んだ上位領域を守る`, async () => {
    const target = join(scratch.make(), 'b38.gimoza');
    const { app, page } = await launchApp({ extraEnv: { E2E_SAVE_AS_PATH: target } });
    try {
      await jumpToYear(page, 1500);
      const { faceId, cx, cy } = await commitOneFace(page);
      await armAddAreaTool(page);
      // 親の外に描く。自動で入った既定値ではなく、親なしから選び直した値を確かめる。
      await placeVertices(page, squareCorners(cx + 235, cy, 35));
      await page.getByTestId('add-complete').click();
      const parent = page.getByTestId('add-parent');
      await expect(parent).toBeVisible();
      await expect(parent).toHaveValue('');
      await parent.selectOption(faceId);
      const name = page.getByTestId('add-name');
      await name.fill('Selected-parent draft');
      const current = page.getByTestId('timeline-current');
      const confirm = page.getByTestId('add-draft-discard-confirm');
      const request = async (p: Page) => {
        if (route === 'slider') {
          await p.getByRole('slider', { name: RAIL_STRINGS.sliderLabel }).press('ArrowLeft');
        } else if (route === 'direct') {
          await requestYear(p, 1499);
        } else {
          const pane = p.getByTestId('rail-ymd-panel');
          if (!(await pane.isVisible())) await p.getByTestId('rail-ymd-button').click();
          const title = RAIL_STRINGS.jumpFieldTitle;
          const unset = pane.getByRole('button', { name: RAIL_STRINGS.jumpFieldMonthUnsetLabel(title) });
          if ((await unset.getAttribute('aria-pressed')) === 'true') await unset.click();
          await pane.getByRole('spinbutton', { name: RAIL_STRINGS.jumpFieldMonthLabel(title) }).fill('12');
          await jumpControls(p).year.fill('1499');
          await p.keyboard.press('Escape');
          await jumpControls(p).go.click();
        }
      };
      const retained = async () => {
        await expect(current).toHaveText('1500年');
        await expect(parent).toHaveValue(faceId);
        await expect(name).toHaveValue('Selected-parent draft');
      };
      await retained();
      await request(page);
      await expect(confirm).toBeVisible();
      await retained();
      await page.getByTestId('add-draft-discard-no').click();
      await expect(confirm).toBeHidden();
      await retained();

      if (route === 'direct') {
        // 選択欄だけでなく、実際に記録する所属も変わらないことを確かめる。
        await page.getByTestId('add-save').click();
        await expect(name).toHaveCount(0);
        await page.keyboard.press('Control+s');
        await expect(page.getByTestId('statusbar-result')).toContainText('保存しました');
        const payload = unzipSync(new Uint8Array(readFileSync(target)))['manifest.json']!;
        const manifest = manifestSchema.parse(JSON.parse(strFromU8(payload)));
        const child = manifest.histories.flatMap((h) =>
          h.entries.flatMap((e) => e.anchor.snapshot.features)
        ).find((f) => f.attributes.name === 'Selected-parent draft');
        expect(child).toMatchObject({ parentId: faceId });
        return;
      }

      await request(page);
      await expect(confirm).toBeVisible();
      await retained();
      await page.getByTestId('add-draft-discard-yes').click();
      await expect(current).toHaveText(route === 'calendar' ? '1499年12月' : '1499年');
      await expect(parent).toHaveCount(0);
      await expect(name).toHaveCount(0);
      await expect(page.getByTestId('add-vertex-count')).toHaveText('0');
    } finally {
      await app.close();
    }
  });
}
