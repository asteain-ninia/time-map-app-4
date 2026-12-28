import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import {
  committedVertices, enterEditMode, expectCoveredByDraftConfirm, jumpToYear, launchApp, loadProject, projectStats,
  worldToClient,
} from './helpers';

for (const mode of ['one-point', 'no-drawing', 'unheld-knife', 'unheld-select'] as const) {
  test(`B430: 右側の確認の間は分断線を描き足せず、答えると削除が進む ${mode}`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const other = leafTile('a', 28, -10, 20, 20);
    const path = test.info().outputPath('delete-growing-draft.gimoza');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, buildTmap({
      manifest: serialize({
        ...buildEmptyProject(),
        histories: [
          history('b', [{ year: 1000, features: [face.feature], vertices: face.vertices }]),
          history('a', [{ year: 1000, features: [other.feature], vertices: other.vertices }]),
        ],
      }),
      baseMapImage: new Uint8Array(),
    }));
    const { app, page } = await launchApp();
    try {
      expect(await loadProject(page,path)).toBe('loaded');
      await jumpToYear(page, 1150);
      await enterEditMode(page);
      const unheld = mode.startsWith('unheld-');
      await page.getByTestId(unheld ? 'tool-edit.select' : 'tool-edit.knife').click();
      const click = async (lon: number, lat: number) => {
        const p = await worldToClient(page, { lon, lat });
        await page.mouse.click(p.x,p.y);
      };
      await click(0, 0);
      const count = page.getByTestId('knife-point-count');
      if (unheld) {
        if (mode !== 'unheld-select') {
          await page.getByTestId('tool-edit.knife').click();
          await expect(page.getByTestId('knife-input-layer')).toBeVisible();
          // 選択していた面が対象になるので、対象だけを外す（選択は残る。B590）。
          await page.getByTestId('knife-clear').click();
        }
        await expect(page.getByTestId('knife-confirm-cut')).toHaveCount(0);
      } else if (mode !== 'no-drawing') {
        await click(-14, -10);
        await expect(count).toHaveText('1');
      } else {
        await expect(page.getByTestId('knife-confirm-cut')).toBeDisabled();
      }
      const selected = page.getByTestId('app-active-feature');
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name = page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('未確定の素性');
      const before = await projectStats(page);
      const vertices = await committedVertices(page, 'b');
      const undo = page.getByTestId('app-can-undo');
      await expect(undo).toHaveText('0');
      await page.getByTestId('menu-edit').click();
      await page.getByTestId('menu-items-edit').locator('[data-command="edit.delete"]').click();
      await page.getByTestId('delete-impact-confirm').click();
      await expect(page.getByTestId('draft-discard-confirm')).toBeVisible();
      await expect(page.getByTestId('knife-draft-discard-confirm')).toHaveCount(0);
      // 確認ダイアログは画面を覆うため、応答するまで分断線を描き足すことも、一覧の別の行を
      // クリックすることもできない。
      await expectCoveredByDraftConfirm(page, mode === 'unheld-select' ? 'map-input-layer' : 'knife-input-layer');
      await expectCoveredByDraftConfirm(page, 'feature-list-item-a');
      await expect(selected).toHaveText('b');
      expect(await projectStats(page)).toEqual(before);
      await page.getByTestId('draft-discard-confirm-confirm').click();
      await expect(page.getByTestId('draft-discard-confirm')).toHaveCount(0);
      await expect.poll(() => committedVertices(page, 'b')).toEqual(new Map());
      await expect(undo).toHaveText('1');
      if (mode === 'unheld-knife') {
        await page.getByTestId('statusbar').click();
        await page.keyboard.press('Control+z');
        await expect.poll(() => committedVertices(page, 'b')).toEqual(vertices);
        await expect(undo).toHaveText('0');
      }
    } finally {
      await app.close();
    }
  });
}
