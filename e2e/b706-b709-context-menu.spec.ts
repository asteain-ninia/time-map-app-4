// 右クリックメニューの空白・集約・非表示・道具の案内（B706〜B709）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

import { CONTEXT_MENU_ITEM_MESSAGES as LABEL } from '../src/domain/context-menu/item-messages';
import { aggregate, history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { ADD_STRINGS } from '../src/ui/add/strings';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { jumpToYear, launchApp, leaveViewMode, loadProject, worldToClient } from './helpers';

function writeMaterial(grouped: boolean): string {
  const a=leafTile('a',0,0,16,16,grouped?'P':undefined);
  const b=leafTile('b',35,0,16,16,grouped?'Q':undefined);
  const path=test.info().outputPath('context-menu.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize({
    ...buildEmptyProject(), histories:[
      ...(grouped?[
        history('P',[{year:1000,features:[aggregate('P')],vertices:[]}]),
        history('Q',[{year:1000,features:[aggregate('Q')],vertices:[]}]),
      ]:[]),
      history('a',[{year:1000,features:[a.feature],vertices:a.vertices}]),
      history('b',[{year:1000,features:[b.feature],vertices:b.vertices}]),
    ],
  }),baseMapImage:new Uint8Array()}));
  return path;
}
async function right(page:Page,lon:number,lat:number) {
  const p=await worldToClient(page,{lon,lat});
  await page.mouse.click(p.x,p.y,{button:'right'});
  await expect(page.getByTestId('context-menu')).toBeVisible();
}
test('B706・B708: 空白に別の選択地物のメニューは出ない。非表示の行では理由が出る',async()=>{
  const {app,page}=await launchApp();
  try {
    expect(await loadProject(page,writeMaterial(false))).toBe('loaded');
    await jumpToYear(page,1100);
    await right(page,41,5);
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await page.keyboard.press('Escape');
    await right(page,90,25);
    await expect(page.getByTestId('context-menu').locator('[data-item-kind]')).toHaveCount(0);
    await expect(page.getByTestId('app-active-feature')).toHaveText('b');
    await page.keyboard.press('Escape');
    await leaveViewMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('ledger-row-a').click({button:'right'});
    await page.getByTestId('context-menu').locator('[data-item-kind=hideFeature]').click();
    await page.getByTestId('feature-list-item-b').click();
    await page.getByTestId('ledger-row-a').click({button:'right'});
    const hide=page.getByTestId('context-menu').locator('[data-item-kind=hideFeature]');
    await expect(hide).toBeDisabled();
    await expect(hide).toHaveAttribute('title',LABEL.disabledFeatureAlreadyHidden);
    await page.keyboard.press('Escape');
    await page.getByTestId('ledger-eye-a').click();
    await page.getByTestId('ledger-row-a').click({button:'right'});
    await expect(hide).toBeEnabled();
  } finally { await app.close(); }
});
test('B707: 集約地物2件に印を付け、地図の上から結合を構える',async()=>{
  const {app,page}=await launchApp();
  try {
    expect(await loadProject(page,writeMaterial(true))).toBe('loaded');
    await jumpToYear(page,1100);
    await leaveViewMode(page);
    await page.getByTestId('sidebar-tab-list').click();
    await page.getByTestId('ledger-mark-P').check();
    await page.getByTestId('ledger-mark-Q').check();
    await right(page,5,5);
    await expect(page.getByTestId('app-active-feature')).toHaveText('P');
    await expect(page.getByTestId('context-menu').locator('[data-item-kind=split]')).toHaveCount(0);
    await page.getByTestId('context-menu').locator('[data-item-kind=merge]').click();
    await expect(page.getByTestId('merge-target-count')).toHaveText('2');
    await page.getByTestId('merge-confirm').click();
    await expect(page.getByTestId('merge-options-dialog')).toBeVisible();
  } finally { await app.close(); }
});
test('B709: 1点の作図では、右クリックの確定項目にも点数不足の案内が出る',async()=>{
  const {app,page}=await launchApp();
  try {
    expect(await loadProject(page,writeMaterial(false))).toBe('loaded');
    await jumpToYear(page,1100);
    await leaveViewMode(page);
    await page.getByTestId('tool-add.area').click();
    const first=await worldToClient(page,{lon:55,lat:35});
    await page.mouse.click(first.x,first.y);
    await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
    await right(page,80,35);
    const complete=page.getByTestId('context-menu').locator('[data-tool-commit=complete]');
    await expect(complete).toBeDisabled();
    await expect(complete).toHaveAttribute('title',ADD_STRINGS.nextStepFaceMore(2));
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('add-vertex-count')).toHaveText('1');
  } finally { await app.close(); }
});
