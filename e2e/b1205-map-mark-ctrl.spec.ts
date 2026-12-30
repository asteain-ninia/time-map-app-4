// B1205: 選択の道具で実ポインターの Ctrl+クリックを一覧の対象チェックへつなぐ。
import { expect,test } from '@playwright/test';
import { history,leafTile } from '../src/domain/deletion/fixtures';
import { PROPERTY_STRINGS } from '../src/ui/property/messages';
import { enterEditMode,jumpToYear,launchApp,loadProject,worldToClient } from './helpers';
import { writeProjectFile } from './fixtures/project-file';

function fixture():string {
  const histories=['a','b','c'].map((id,i)=>{
    const t=leafTile(id,-40+i*30,0,14,14);
    return history(id,[{year:1000,features:[{...t.feature,attributes:{...t.feature.attributes,name:id.toUpperCase()}}],vertices:t.vertices}]);
  });
  return writeProjectFile('three-faces.gimoza', { histories });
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
