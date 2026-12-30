// B892: テーマ欄を外し、カスタムの基準色を実ファイルで保存・再読込して確かめる（旧 B605 の検査）。
import { mkdirSync,readFileSync,writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect,test,type Page } from '@playwright/test';
import { isParsed,manifestToProject,parseManifest,serialize } from '../src/domain/persistence';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { STYLE_STRINGS } from '../src/ui/property/messages';
import { buildTmap,readTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROJECT_FIELD_STRINGS } from '../src/ui/settings/strings';
import { enterEditMode, jumpToYear, launchApp, loadProject, openPropertySection } from './helpers';

async function openSettings(page:Page) {
  await page.getByTestId('menu-tools').click();
  await page.getByTestId('menu-items-tools').locator('[data-command="tools.settings"]').click();
  await expect(page.getByTestId('settings-dialog')).toBeVisible();
}

test('B892: テーマ欄を外し、閲覧・編集・保存・再読込で基準色を保つ',async()=>{
  const p=buildEmptyProject();
  const project={...p,uiSettings:{...p.uiSettings!,project:{...p.uiSettings.project,customPalette:['#112244','#334466']}}};
  const path=test.info().outputPath('ocean.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize(project),baseMapImage:new Uint8Array()}));
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    const projectSelects=page.getByTestId('settings-project').locator('select');
    const colors=page.getByTestId('settings-custom-palette').locator('input[type=color]');
    await expect(projectSelects).toHaveCount(1);
    await expect(colors.nth(0)).toHaveValue('#112244');
    await expect(colors.nth(1)).toHaveValue('#334466');
    await expect(colors.nth(0)).toBeDisabled();
    await expect(page.getByTestId('settings-palette-add')).toBeDisabled();
    await page.getByTestId('settings-cancel').click();
    await enterEditMode(page);
    await openSettings(page);
    await expect(projectSelects).toHaveCount(1);
    await expect(colors.nth(0)).toBeEnabled();
    await page.getByTestId('settings-palette-remove-0').click();
    await page.getByTestId('settings-palette-add').click();
    await expect(colors.nth(0)).toHaveValue('#334466');
    await expect(colors.nth(1)).toHaveValue('#000000');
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
    expect(manifestToProject(parsed.manifest).uiSettings.project.customPalette).toEqual(['#334466','#000000']);
    expect(parsed.manifest.ui?.project).not.toHaveProperty('defaultPaletteTheme');
    expect(await loadProject(page,path)).toBe('loaded');
    await openSettings(page);
    await expect(projectSelects).toHaveCount(1);
    await expect(colors.nth(0)).toHaveValue('#334466');
    await expect(colors.nth(1)).toHaveValue('#000000');
  }finally{await app.close();}
});

test('B892: 面と集約地物も使用パレットを出さず、色編集の欄を残す', async () => {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 20, 0, 10, 10, 'P');
  const q = leafTile('Q', -20, -20, 10, 10);
  const root = { ...buildEmptyProject(), histories: [
    history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('Q', [{ year: 1000, features: [q.feature], vertices: q.vertices }]),
  ] };
  const path = test.info().outputPath('style.gimoza');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, buildTmap({ manifest: serialize(root), baseMapImage: new Uint8Array() }));
  const { app, page } = await launchApp();
  try {
    expect(await loadProject(page, path)).toBe('loaded');
    await jumpToYear(page, 1200);
    await enterEditMode(page);
    for (const id of ['Q', 'P']) {
      await page.getByTestId('sidebar-tab-list').click();
      await page.getByTestId('feature-list-item-' + id).click();
      await expect(page.getByTestId('app-active-feature')).toHaveText(id);
      await page.getByTestId('sidebar-tab-properties').click();
      await openPropertySection(page, 'style-section');
      const section = page.getByTestId('style-section');
      await expect(section.locator('select')).toHaveCount(0);
      const auto = section.getByLabel(STYLE_STRINGS.autoColorLabel);
      await expect(auto).toBeEnabled();
      const fill = section.getByLabel(STYLE_STRINGS.fillColorLabel, { exact: true });
      await expect(fill).toBeVisible();
      await expect(section.getByLabel(STYLE_STRINGS.selectedColorLabel, { exact: true })).toBeVisible();
      await expect(section.getByLabel(STYLE_STRINGS.fillColorLabel + STYLE_STRINGS.opacityLabel)).toBeVisible();
    }
  } finally { await app.close(); }
});
