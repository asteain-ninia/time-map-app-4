// B328: 実キャンバスの画素。日付変更線で土地がつながる時は内側に線がなく、別の地物なら境がある。
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { createBasicAttributes, createColorInfo } from '../src/domain/attributes';
import { history } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape, createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { KNIFE_STRINGS } from '../src/ui/knife/strings';
import { LONGITUDE_SHIFT_TEXT } from '../src/ui/map/strings';
import { launchApp,jumpToYear,loadProject,worldToClient,enterEditMode,armToolUnselected } from './helpers';

type LonLat = readonly [number, number];
const box = (w:number,s:number,e:number,n:number):readonly LonLat[] => [[w,s],[e,s],[e,n],[w,n]];
function fixture(same:boolean):string {
 const land=(id:string,rings:readonly (readonly LonLat[])[])=>{
  const vertices=rings.flatMap((ring,r)=>ring.map(([lon,lat],i)=>createVertex(asVertexId(`${id}-${r}-${i}`),{lon,lat})));
  const feature=createLeafFeature(asFeatureId(id),createBasicAttributes(id,1000,9999),
   createColorInfo(false,'#336699','#884488','#ff0000'),
   createShape(rings.map((ring,r)=>createTerritoryRing(asRingId(`${id}-${r}`),ring.map((_,i)=>asVertexId(`${id}-${r}-${i}`))))));
  return history(id,[{year:1000,features:[feature],vertices}]);
 };
 const west=box(150,-30,180,30),east=box(-180,-30,-150,30);
 const histories=same?[land('A',[west,east])]:[land('A',[west]),land('B',[east])];
 const path=test.info().outputPath('seam.gimoza');mkdirSync(dirname(path),{recursive:true});
 writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories}),baseMapImage:new Uint8Array()}));
 return path;
}

// 中央の経線から 3px 以内に境の赤が混ざっていないか。色の差は赤成分の差で確認するので、アンチエイリアスも拾う。
async function bothPainted(page:Page):Promise<boolean>{
 const center=await worldToClient(page,{lon:180,lat:12});
 return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate((el,p)=>{
  const c=el as HTMLCanvasElement,r=c.getBoundingClientRect(),ctx=c.getContext('2d')!;
  const x=Math.floor((p.x-r.left)*c.width/r.width),y=Math.floor((p.y-r.top)*c.height/r.height);
  return [-8,8].every(dx=>Array.from(ctx.getImageData(x+dx,y,1,1).data).slice(0,3).join(',')==='51,102,153');
 },center);
}
async function redBoundary(page:Page):Promise<boolean>{
 const center=await worldToClient(page,{lon:180,lat:12});
 return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate((el,point)=>{
  const canvas=el as HTMLCanvasElement,rect=canvas.getBoundingClientRect(),ctx=canvas.getContext('2d')!;
  const x=Math.floor((point.x-rect.left)*canvas.width/rect.width),y=Math.floor((point.y-rect.top)*canvas.height/rect.height);
  const data=ctx.getImageData(x-2,y,5,1).data;
  return [0,4,8,12,16].some(i=>data[i]!>data[i+1]!+55&&data[i]!>data[i+2]!+45);
 },center);
}
for(const same of [true,false])test(`B328: 日付変更線の両側が${same?'同じ':'別の'}国の輪郭と当たり判定`,async()=>{
 const file=fixture(same),{app,page}=await launchApp();
 try {
  expect(await loadProject(page,file)).toBe('loaded');await jumpToYear(page,1000);
  await page.getByRole('button',{name:LONGITUDE_SHIFT_TEXT.presetPacific,exact:true}).click();
  const grid=page.getByTestId('grid-toggle');
  if(await grid.getAttribute('aria-pressed')==='true')await grid.click();
  await expect.poll(()=>bothPainted(page)).toBe(true);
  await expect.poll(()=>redBoundary(page)).toBe(!same);
  const click=async(lon:number)=>{const at=await worldToClient(page,{lon,lat:12});await page.mouse.click(at.x,at.y);};
  if(same){
   await click(180);await expect(page.getByTestId('app-active-feature')).toHaveText('A');
   // 選択色で描き直した画素も、中央は左右と同じ塗りである。
   await expect.poll(async()=>{
    const center=await worldToClient(page,{lon:180,lat:12});
    return page.getByTestId('map-canvas-mount').locator('canvas').first().evaluate((el,p)=>{
     const c=el as HTMLCanvasElement,r=c.getBoundingClientRect(),ctx=c.getContext('2d')!;
     const x=Math.floor((p.x-r.left)*c.width/r.width),y=Math.floor((p.y-r.top)*c.height/r.height);
     const colors=[-5,0,5].map(dx=>[...ctx.getImageData(x+dx,y,1,1).data].join(','));
     return new Set(colors).size;
    },center);
   }).toBe(1);
  }else{
   await click(165);await expect(page.getByTestId('app-active-feature')).toHaveText('A');
   await click(195);await expect(page.getByTestId('app-active-feature')).toHaveText('B');
  }
  await page.getByTestId('map-canvas-mount').locator('canvas').first().screenshot({path:test.info().outputPath('seam.png')});
 } finally {await app.close();}
});

// 表示を一片につないでも、二片の記録を切る処理の案内は消えない。
test('B328: 同じ国の継ぎ目をまたぐ分割は記録の二片の案内を残す', async () => {
 const file=fixture(true), {app,page}=await launchApp();
 try {
  expect(await loadProject(page,file)).toBe('loaded');
  await jumpToYear(page,1000);
  await page.getByRole('button',{name:LONGITUDE_SHIFT_TEXT.presetPacific,exact:true}).click();
  const grid=page.getByTestId('grid-toggle');
  if(await grid.getAttribute('aria-pressed')==='true')await grid.click();
  await expect.poll(()=>bothPainted(page)).toBe(true);
  await expect.poll(()=>redBoundary(page)).toBe(false);
  await enterEditMode(page);
  await armToolUnselected(page,'edit.knife');
  const click=async(lon:number,lat:number)=>{const p=await worldToClient(page,{lon,lat});await page.mouse.click(p.x,p.y);};
  await click(165,-10);
  await expect(page.getByTestId('app-active-feature')).toHaveText('A');
  await expect(page.getByTestId('option-bar-next-step')).toContainText(KNIFE_STRINGS.twoPiecesShort(KNIFE_STRINGS.twoPiecesReasonExclave));
  await click(143,10); await click(217,10);
  await expect(page.getByTestId('knife-cut-count')).toHaveText('2');
  await page.getByTestId('knife-confirm-cut').click();
  await expect(page.getByTestId('knife-inheritor-dialog')).toBeVisible();
  await expect(page.getByTestId('knife-two-pieces-note')).toHaveText(KNIFE_STRINGS.twoPiecesNote(KNIFE_STRINGS.twoPiecesReasonExclave));
  await expect(page.locator('[data-testid^="knife-choose-"]')).toHaveCount(2);
  await page.screenshot({path:test.info().outputPath('seam-knife-note.png')});
 } finally { await app.close(); }
});
