import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { committedVertices, enterEditMode, jumpToYear, launchApp, loadProject, projectStats, worldToClient } from './helpers';

for (const size of [2, 1]) {
  test(`B422: 選択解除を取りやめたら右の入力と分断線の ${size} 点を残す`, async () => {
    const face = leafTile('b', -20, -20, 40, 40);
    const path = test.info().outputPath('deselect.gimoza');
    mkdirSync(dirname(path), {recursive:true});
    writeFileSync(path,buildTmap({
      manifest: serialize({...buildEmptyProject(), histories:[history('b',[{year:1000,features:[face.feature],vertices:face.vertices}])]}),
      baseMapImage:new Uint8Array(),
    }));
    const {app,page} = await launchApp();
    try {
      expect(await loadProject(page,path)).toBe('loaded');
      await jumpToYear(page,1150);
      await enterEditMode(page);
      await page.getByTestId('tool-edit.knife').click();
      const click = async (lon:number,lat:number) => {
        const p = await worldToClient(page,{lon,lat});
        await page.mouse.click(p.x,p.y);
      };
      await click(0,0);
      await click(-14,-10);
      if (size===2) await click(14,10);
      const count=page.getByTestId('knife-point-count');
      await expect(count).toHaveText(String(size));
      const selected=page.getByTestId('app-active-feature');
      await expect(selected).toHaveText('b');
      await page.getByTestId('sidebar-tab-properties').click();
      const name=page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
      await name.fill('未確定の素性');
      const before=await projectStats(page);
      const vertices=await committedVertices(page,'b');
      const deselect = async () => {
        await page.getByTestId('menu-edit').click();
        await page.getByTestId('menu-items-edit').locator('[data-command="edit.deselect"]').click();
      };
      await deselect();
      const draft=page.getByTestId('draft-discard-confirm');
      await expect(draft).toBeVisible();
      await page.getByTestId('draft-discard-confirm-cancel').click();
      await expect(draft).toHaveCount(0);
      await expect(page.getByTestId('knife-draft-discard-confirm')).toHaveCount(0);
      await expect(selected).toHaveText('b');
      await expect(count).toHaveText(String(size));
      await expect(name).toHaveValue('未確定の素性');
      expect(await projectStats(page)).toEqual(before);
      expect(await committedVertices(page,'b')).toEqual(vertices);
      await expect(page.getByTestId('timeline-current')).toHaveText('1150年');
      await deselect();
      await expect(draft).toBeVisible();
      await page.getByTestId('draft-discard-confirm-confirm').click();
      await expect(draft).toHaveCount(0);
      await expect(selected).toHaveText('');
      expect(await projectStats(page)).toEqual(before);
      expect(await committedVertices(page,'b')).toEqual(vertices);
    } finally { await app.close(); }
  });
}
