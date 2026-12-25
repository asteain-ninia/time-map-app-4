// B522: 修復の一行を実機で選び直す。下見のCanvasを、独立に計算した局所カメラの位置で読む。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createCoordinate } from '../src/domain/coordinate';
import { history, leafTile } from '../src/domain/deletion/fixtures';
import { wrapLonDeg } from '../src/domain/geo/longitude';
import { serialize } from '../src/domain/persistence';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { PREVIEW_COLORS } from '../src/ui/conflict/preview';
import { jumpToYear, launchApp, leafReport, loadProject } from './helpers';

const color=(hex:string)=>[1,3,5].map(i=>Number.parseInt(hex.slice(i,i+2),16));
async function pixels(page:Page):Promise<number[][]>{
  return page.locator('.conflict-preview__canvas').evaluate((el)=>{
    const canvas=el as HTMLCanvasElement;
    const ctx=canvas.getContext('2d')!;
    const width=canvas.width,height=canvas.height;
    // A:165〜190×0〜30、B:182〜202×−5〜35。中心183.5/15、余白15%。
    const zoom=Math.min(width/(37*1.3),height/(40*1.3));
    return [[170,10],[198,10],[186,10]].map(([lon,lat])=>{
      const x=Math.round(width/2+(lon!-183.5)*zoom),y=Math.round(height/2-(lat!-15)*zoom);
      return Array.from(ctx.getImageData(x,y,1,1).data).slice(0,3);
    });
  });
}
for(const keepB of [false,true])test(`B522: 日付変更線の重なりを下見で見てから適用（B優先=${String(keepB)}）`,async()=>{
 const a=leafTile('a',165,0,25,30),b=leafTile('b',-178,-5,20,40);
 const path=test.info().outputPath('overlap.gimoza');
 mkdirSync(dirname(path),{recursive:true});
 writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories:[a,b].map(t=>history(String(t.feature.id),[{year:1000,features:[t.feature],vertices:t.vertices.map(v=>({...v,coordinate:createCoordinate(wrapLonDeg(v.coordinate.lon),v.coordinate.lat)}))}]))}),baseMapImage:new Uint8Array()}));
 const {app,page}=await launchApp();
 try {
  const loading=loadProject(page,path).catch((e:unknown)=>String(e));
  await expect(page.getByTestId('repair-dialog')).toBeVisible();
  await page.getByTestId('repair-option-0-choose-subtraction').click();
  await page.getByTestId('repair-apply').click();
  const dialog=page.getByTestId('conflict-dialog');
  await expect(dialog).toBeVisible();
  const guide=page.getByTestId('conflict-guide-close');
  if(await guide.isVisible())await guide.click();
  const rows=page.getByTestId('conflict-rows').locator('li');
  await expect(rows).toHaveCount(1);
  const row=rows.first();
  const keepA=row.getByRole('radio',{name:/leaf-a/}),keepNew=row.getByRole('radio',{name:/leaf-b/});
  for(const [isB,radio] of [[!keepB,keepB?keepA:keepNew],[keepB,keepB?keepNew:keepA]] as const){
   await radio.click();await expect(radio).toBeChecked();
   await expect.poll(()=>pixels(page)).toEqual([color(isB?PREVIEW_COLORS.remaining:PREVIEW_COLORS.priority),color(isB?PREVIEW_COLORS.priority:PREVIEW_COLORS.remaining),color(PREVIEW_COLORS.overlap)]);
  }
  await page.getByTestId('conflict-apply').click();
  expect(await loading).toBe('loaded');
  await expect(dialog).toHaveCount(0);await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
  await jumpToYear(page,1200);
  const report=await leafReport(page,{ids:['a','b']});
  expect(report.entries).toHaveLength(2);expect(report.maxPairOverlapKm2).toBeCloseTo(0,3);
  const probes=await leafReport(page,{ids:['a','b'],probes:[{lon:170,lat:10},{lon:-162,lat:10},{lon:-174,lat:10}]});
  expect(probes.probeOwners).toEqual(['a','b',keepB?'b':'a']);
 }finally{await app.close();}
});
