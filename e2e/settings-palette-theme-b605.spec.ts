// B605: ファイルに保存された未登録テーマを実際の選択欄で読み、他の欄を変えて保存し直す。
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect,test,type Page } from '@playwright/test';
import { isParsed,manifestToProject,parseManifest,serialize } from '../src/domain/persistence';
import { buildTmap,readTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { enterEditMode,launchApp,loadProject } from './helpers';

async function openSettings(page:Page) {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
}

test('B605: 読み取りのみと編集の両方で非defaultテーマを表示し、別欄を保存しても値を保つ',async()=>{
  const p=buildEmptyProject();
  const project={...p,uiSettings:{...p.uiSettings!,project:{...p.uiSettings!.project,defaultPaletteTheme:'ocean',customPalette:['#112244','#334466']}}};
  const path=test.info().outputPath('ocean.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize(project),baseMapImage:new Uint8Array()}));
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    const theme=page.getByLabel(PROJECT_FIELD_STRINGS.defaultPaletteTheme);
    await expect(theme).toHaveValue('ocean');
    await expect(theme).toBeDisabled();
    await page.getByTestId('settings-cancel').click();
    await enterEditMode(page);
    await openSettings(page);
    await expect(theme).toBeEnabled();
    await theme.selectOption('default');
    await expect(theme.locator('option[value="ocean"]')).toHaveCount(1);
    await theme.selectOption('ocean');
    await page.getByLabel(PROJECT_FIELD_STRINGS.projectName).fill('別の欄の変更');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
    await expect(page.getByTestId('app-identity-dirty')).toHaveCount(1);
    await page.getByTestId('statusbar').click();
    await page.keyboard.press('Control+s');
    await expect.poll(async()=>{
      const overwrite=page.getByTestId('overwrite-confirm');
      if(await overwrite.isVisible()) await overwrite.click();
      return await page.getByTestId('statusbar-result').textContent();
    }).toContain('保存しました');
    await expect(page.getByTestId('app-identity-dirty')).toHaveCount(0);
    const zip=readTmap(readFileSync(path));
    if(!zip.ok) throw new Error(zip.message);
    const parsed=parseManifest(zip.contents.manifest);
    if(!isParsed(parsed))throw new Error('保存したファイルが読めない');
    expect(manifestToProject(parsed.manifest).uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    await expect(theme).toHaveValue('ocean');
  }finally{await app.close();}
});
