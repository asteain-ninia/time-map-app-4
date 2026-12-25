// B177: 連続の確定・取り消し・保存開き直しと、同じ番号の別の記録を実機で確かめる。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createColorInfo } from '../src/domain/attributes';
import { DEFAULT_BASE_COLORS } from '../src/domain/coloring';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence/index';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS, STYLE_STRINGS } from '../src/ui/property/messages';
import { enterEditMode, jumpToYear, launchApp, loadProject, openPropertySection } from './helpers';

const first=DEFAULT_BASE_COLORS[0]!,second=DEFAULT_BASE_COLORS[1]!;
function writeWorld(adjacent:boolean):string {
  const a=leafTile('A',0,0,10,10);
  const b=leafTile('B',adjacent?10:30,0,10,10,undefined,adjacent?[a]:[]);
  const c=leafTile('C',60,0,10,10);
  const histories=[a,b,c].map((tile,i)=>history(tile.feature.id,[{
    year:1000,features:[{...tile.feature,color:createColorInfo(true,i===1?second:first,'#405060','#708090')}],
    vertices:tile.vertices,
  }]));
  const path=test.info().outputPath(adjacent?'adjacent.gimoza':'apart.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories}),baseMapImage:new Uint8Array()}));
  return path;
}

async function select(page:Page,id:string):Promise<void>{
  await page.getByTestId('sidebar-tab-list').click();
  await page.getByTestId(`feature-list-item-${id}`).click();
  await expect(page.getByTestId('app-active-feature')).toHaveText(id);
  await page.getByTestId('sidebar-tab-properties').click();
}
function fillPicker(page:Page){
  return page.getByTestId('style-section').getByLabel(STYLE_STRINGS.fillColorLabel,{exact:true});
}
async function readStyle(page:Page,id:string):Promise<void>{
  await select(page,id);
  await openPropertySection(page,'style-section');
}
async function pinB(page:Page):Promise<void>{
  await readStyle(page,'B');
  const section=page.getByTestId('style-section');
  await expect(section.getByLabel(STYLE_STRINGS.autoColorLabel)).toBeChecked();
  await expect(fillPicker(page)).toHaveValue(second);
  await section.getByLabel(STYLE_STRINGS.autoColorLabel).uncheck();
  await fillPicker(page).fill(first);
  await page.getByTestId('save-button').click();
  await expect(page.getByTestId('save-button')).toBeDisabled();
  await expect(fillPicker(page)).toHaveValue(first);
}
async function key(page:Page,chord:string):Promise<void>{
  await page.getByTestId('statusbar-result').click();
  await expect(page.getByTestId('app-focus-owner')).toHaveText('map');
  await page.keyboard.press(chord);
}

test('B177: 隣の手動色を確定する連続操作・Undo/Redo・同じIDの別地図で正しい色を保つ',async()=>{
  const adjacent=writeWorld(true),apart=writeWorld(false);
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,adjacent)).toBe('loaded');
    await jumpToYear(page,1000);
    await enterEditMode(page);
    // 最初の確定で覚えを作り、同じ面の次の改名でも使う。
    await select(page,'C');
    const name=page.getByTestId('basic-info').getByLabel(PROPERTY_STRINGS.nameLabel);
    for(const value of ['改名1','改名2']){
      await name.fill(value);
      await page.getByTestId('save-button').click();
      await expect(page.getByTestId('save-button')).toBeDisabled();
      await expect(name).toHaveValue(value);
    }
    await readStyle(page,'A');
    await expect(fillPicker(page)).toHaveValue(first);
    await pinB(page);
    await readStyle(page,'A');
    await expect(fillPicker(page)).not.toHaveValue(first);
    const changed=await fillPicker(page).inputValue();
    await key(page,'Control+z');
    await expect(page.getByTestId('app-can-redo')).toHaveText('1');
    await readStyle(page,'A');
    await expect(fillPicker(page)).toHaveValue(first);
    await key(page,'Control+y');
    await expect(page.getByTestId('app-can-redo')).toHaveText('0');
    // 再実行が保存時の B の選択を戻す場合も、A 自身の色を読む。
    await readStyle(page,'A');
    await expect(fillPicker(page)).toHaveValue(changed);

    await key(page,'Control+s');
    await page.getByTestId('overwrite-confirm').click();
    await expect(page.getByTestId('app-identity-dirty')).toHaveCount(0);
    expect(await loadProject(page,adjacent)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page,1000);
    await enterEditMode(page);
    await readStyle(page,'A');
    await expect(fillPicker(page)).toHaveValue(changed);

    // 同じ A/B/C の別ファイルでは辺が無い。旧グラフに寄りかかると A の色まで変えてしまう。
    expect(await loadProject(page,apart)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    await jumpToYear(page,1000);
    await enterEditMode(page);
    await pinB(page);
    await readStyle(page,'A');
    await expect(fillPicker(page)).toHaveValue(first);
  }finally{await app.close();}
});
