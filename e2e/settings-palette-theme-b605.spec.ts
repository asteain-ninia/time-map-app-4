// B892: 未登録テーマを含む保存ファイルを開き、欄は出さず、別欄を変えて保存し直しても記録を保つ。
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect,test,type Page } from '@playwright/test';
import { createColorInfo } from '../src/domain/attributes';
import { fid, history, leafTile } from '../src/domain/deletion/fixtures';
import { withColor } from '../src/domain/feature';
import { isParsed,manifestToProject,parseManifest,serialize } from '../src/domain/persistence';
import { timePointYear } from '../src/domain/time/time-point';
import { buildTmap,readTmap } from '../src/shell/io/tmap';
import { featureByIdAt } from '../src/ui/live-lookup';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { STYLE_STRINGS } from '../src/ui/property/messages';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { enterEditMode,jumpToYear,launchApp,loadProject,openPropertySection } from './helpers';

async function openSettings(page:Page) {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
}

test('B892: 読み取りのみと編集のどちらもテーマの欄を出さず、別欄の保存・再開で値を保つ',async()=>{
  const p=buildEmptyProject();
  const area=leafTile('A',0,0,10,10);
  const feature=withColor(area.feature,createColorInfo(false,'#245678','#123456','#b20a3a','legacy-feature',.37,.83));
  const project={...p,histories:[history('A',[{year:1000,features:[feature],vertices:area.vertices}])],uiSettings:{...p.uiSettings!,project:{...p.uiSettings.project,defaultPaletteTheme:'ocean',customPalette:['#112244','#334466']}}};
  const path=test.info().outputPath('ocean.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize(project),baseMapImage:new Uint8Array()}));
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    const selectors=page.getByTestId('settings-project').locator('select');
    await expect(selectors).toHaveCount(1);
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeDisabled();
    await page.getByTestId('settings-cancel').click();
    await enterEditMode(page);
    await openSettings(page);
    await expect(selectors).toHaveCount(1);
    await expect(page.getByLabel(PROJECT_FIELD_STRINGS.gridSpacingDeg)).toBeEnabled();
    await page.getByLabel(PROJECT_FIELD_STRINGS.projectName).fill('別の欄の変更');
    await page.getByTestId('settings-save').click();
    await expect(page.getByTestId('settings-dialog')).toHaveCount(0);
    await jumpToYear(page,1200);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('feature-list-item-A').click();
    await expect(page.getByTestId('app-active-feature')).toHaveText('A');
    await page.getByTestId('sidebar-tab-properties').click();
    await openPropertySection(page,'style-section');
    await expect(page.getByTestId('style-section').locator('select')).toHaveCount(0);
    await page.getByLabel(STYLE_STRINGS.fillColorLabel,{exact:true}).fill('#18a54b');
    await page.getByTestId('save-button').click();
    await expect(page.getByTestId('save-button')).toBeDisabled();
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
    const restored=manifestToProject(parsed.manifest);
    expect(restored.uiSettings.project.defaultPaletteTheme).toBe('ocean');
    expect(restored.uiSettings.project.customPalette).toEqual(['#112244','#334466']);
    expect(featureByIdAt(restored,timePointYear(1200),fid('A'))!.color).toMatchObject({paletteTheme:'legacy-feature',fillColor:'#18a54b',fillOpacity:.37,selectedOpacity:.83});
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    await expect(selectors).toHaveCount(1);
  }finally{await app.close();}
});
