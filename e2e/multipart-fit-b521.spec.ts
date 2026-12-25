// B521: 合成した離れた2面を実機で結合し、一覧と全体表示のカメラを照合する。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { LONGITUDE_SHIFT_TEXT } from '../src/ui/map/strings';
import { shortestLonDeltaDeg } from '../src/domain/geo/longitude';
import { enterEditMode, jumpToYear, launchApp, leafReport, liveCamera, loadProject, worldToClient } from './helpers';

async function clickWorld(page: Page, lon: number, lat: number): Promise<void> {
  const cam=await liveCamera(page);
  const p=await worldToClient(page,{lon:cam.centerLon+shortestLonDeltaDeg(cam.centerLon,lon),lat});
  await page.mouse.click(p.x,p.y);
}
async function expectFit(page: Page, center: number): Promise<void> {
  await expect.poll(async()=>Math.abs(shortestLonDeltaDeg(center,(await liveCamera(page)).centerLon))).toBeLessThan(0.01);
  await expect.poll(async()=>Math.abs((await liveCamera(page)).centerLat)).toBeLessThan(0.01);
  // 実際のビューポート寸法から20%の余白のついた20×40度の面のズームを独立に求める。
  await expect.poll(async()=>{
    const b=(await page.getByTestId('map-input-layer').boundingBox())!;
    const expected=Math.min(b.width/28,b.height/56);
    return Math.abs((await liveCamera(page)).zoom-expected);
  }).toBeLessThan(0.06);
}
for(const shift of [0,170])test(`B521: 離れた外周を持つ結合後の地物へ寄る（西へ${String(shift)}度）`,async()=>{
  const a=leafTile('a',170-shift,-20,8,40);
  const b=leafTile('b',shift===0?-178:12,-20,8,40);
  const path=test.info().outputPath('islands.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories:[a,b].map(t=>history(String(t.feature.id),[{year:1000,features:[t.feature],vertices:t.vertices}]))}),baseMapImage:new Uint8Array()}));
  const {app,page}=await launchApp();
  try {
    expect(await loadProject(page,path)).toBe('loaded');
    await jumpToYear(page,1200);
    await enterEditMode(page);
    await page.getByTestId('map-fit-all').click();
    await expectFit(page,180-shift);
    const before=await leafReport(page,{ids:['a','b']});
    expect(before.entries).toHaveLength(2);
    await page.getByTestId('tool-edit.merge').click();
    await clickWorld(page,174-shift,0);
    await expect(page.getByTestId('merge-target-count')).toHaveText('1');
    await clickWorld(page,186-shift,0);
    await expect(page.getByTestId('merge-target-count')).toHaveText('2');
    await page.getByTestId('merge-confirm').click();
    await page.getByTestId('merge-parent-none').click();
    await page.getByTestId('merge-options-confirm').click();
    await expect(page.getByTestId('merge-options-dialog')).toHaveCount(0);
    await page.getByTestId('sidebar-tab-list').click();
    await expect.poll(async()=> (await leafReport(page,{names:before.entries.map(e=>e.name)})).entries.length).toBe(1);
    const after=await leafReport(page,{names:before.entries.map(e=>e.name)});
    expect(after.entries[0]!.polygonCount).toBe(2);
    expect(after.totalAreaKm2).toBeCloseTo(before.totalAreaKm2,3);
    await page.getByRole('button',{name:LONGITUDE_SHIFT_TEXT.presetPrimeMeridian,exact:true}).click();
    await page.getByTestId(`feature-list-item-${after.entries[0]!.id}`).click();
    await expectFit(page,180-shift);
    await page.getByTestId('map-fit-all').click();
    await expectFit(page,180-shift);
    await page.getByTestId('sidebar-tab-properties').click();
    await expect(page.getByTestId('area-value')).toBeVisible();
    const area=Number.parseFloat((await page.getByTestId('area-value').textContent()??'').replaceAll(',',''));
    expect(area).toBeCloseTo(after.totalAreaKm2,1);
  }finally{await app.close();}
});
