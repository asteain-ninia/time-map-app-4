// B1205: 選択の道具で実ポインターの Ctrl+クリックを一覧の対象チェックへつなぐ。
import { mkdirSync,writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect,test } from '@playwright/test';
import { history,leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode,jumpToYear,launchApp,loadProject,worldToClient } from './helpers';

function fixture():string {
  const path=test.info().outputPath('three-faces.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  const histories=['a','b','c'].map((id,i)=>{
    const t=leafTile(id,-40+i*30,0,14,14);
    return history(id,[{year:1000,features:[{...t.feature,attributes:{...t.feature.attributes,name:id.toUpperCase()}}],vertices:t.vertices}]);
  });
  writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories}),baseMapImage:new Uint8Array()}));
  return path;
}

test('B1205: 地図のCtrl+クリックが右欄を変えず対象チェックだけを加除する',async()=>{
  const {app,page}=await launchApp();
  try {
    expect(await loadProject(page,fixture())).toBe('loaded');
    await enterEditMode(page);
    await jumpToYear(page,1100);
    await page.getByTestId('feature-list-item-c').click();
    await page.getByTestId('map-fit-all').click();
    await page.getByTestId('feature-list-item-a').click({modifiers:['Control']});
    await expect(page.getByTestId('ledger-mark-a')).toBeChecked();
    await expect(page.getByTestId('app-active-feature')).toHaveText('c');
    const b=await worldToClient(page,{lon:-3,lat:7});
    await page.keyboard.down('Control');
    await page.mouse.click(b.x,b.y);
    await page.keyboard.up('Control');
    await expect(page.getByTestId('ledger-mark-b')).toBeChecked();
    await expect(page.getByTestId('app-active-feature')).toHaveText('c');
    await expect(page.getByTestId('basic-info').getByRole('textbox', { name: PROPERTY_STRINGS.nameLabel, exact: true })).toHaveValue('C');
    await page.keyboard.down('Control');
    await page.mouse.click(b.x,b.y);
    await page.keyboard.up('Control');
    await expect(page.getByTestId('ledger-mark-b')).not.toBeChecked();
    await expect(page.getByTestId('ledger-mark-a')).toBeChecked();
    await expect(page.getByTestId('app-active-feature')).toHaveText('c');
    await page.mouse.click(b.x,b.y);
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await expect(page.getByTestId('ledger-mark-a')).toBeChecked();
    await expect(page.getByTestId('app-can-undo')).toHaveText('0');
  } finally {
    await app.close();
  }
});
