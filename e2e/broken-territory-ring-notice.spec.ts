// B323: 本物のZIP読み込みから状態行。修復されない輪を保存済みの座標のまま開く。
import { mkdirSync,writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect,test } from '@playwright/test';
import { createBasicAttributes,createColorInfo } from '../src/domain/attributes';
import { history,leafTile } from '../src/domain/deletion/fixtures';
import { createLeafFeature } from '../src/domain/feature';
import { asFeatureId,asRingId,asVertexId } from '../src/domain/ids';
import { serialize } from '../src/domain/persistence';
import { createShape,createTerritoryRing } from '../src/domain/ring';
import { createVertex } from '../src/domain/vertex';
import { buildTmap } from '../src/shell/io/tmap';
import { buildEmptyProject } from '../src/ui/file-ops/save-context';
import { INCONSISTENCY_LABEL_TEXT,REPAIR_STRINGS } from '../src/ui/file-ops/strings';
import { committedVertices,jumpToYear,launchApp,loadProject } from './helpers';

function fixture(name:string,broken:boolean,repair=false) {
  const vertices=(broken?[[0,0],[20,0],[20,2],[20,19],[20,18],[20,20],[0,20]]:[[0,0],[20,0],[20,20],[0,20]])
    .map(([lon,lat],i)=>createVertex(asVertexId('v-'+String(i)),{lon:lon!,lat:lat!}));
  const feature=createLeafFeature(asFeatureId('A'),createBasicAttributes('領土-A',0,1),
    createColorInfo(true,'#102030','#405060','#708090'),createShape([createTerritoryRing(asRingId('r'),vertices.map(v=>v.id))]));
  const histories=[history('A',[{year:1000,features:[feature],vertices}])];
  if(repair){
    const d=leafTile('D',60,0,10,10);
    histories.push(history('D',[{year:1000,features:[d.feature],vertices:d.vertices.slice(1)}]));
  }
  const path=test.info().outputPath(name+'.gimoza');
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,buildTmap({manifest:serialize({...buildEmptyProject(),histories}),baseMapImage:new Uint8Array()}));
  return {path,vertices};
}

test('折り返した輪は修復確認を出さず1回知らせ、頂点はそのまま。正常なファイルでは消える',async()=>{
  const given=fixture('notice',true),clean=fixture('clean',false);
  const {app,page}=await launchApp();
  try{
    expect(await loadProject(page,given.path)).toBe('loaded');
    await expect(page.getByTestId('repair-dialog')).toHaveCount(0);
    const status=page.getByTestId('statusbar-result');
    await expect(status).toContainText(REPAIR_STRINGS.brokenTerritoryRings(1));
    expect((await status.textContent())?.split(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing)).toHaveLength(2);
    await jumpToYear(page,1200);
    expect(await committedVertices(page,'A')).toEqual(new Map(given.vertices.map(v=>[String(v.id),v.coordinate])));
    expect(await loadProject(page,clean.path)).toBe('loaded');
    await expect(status).not.toContainText(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing);
  }finally{await app.close();}
});

test('別の修復が要る場合は、その行だけを出し、修復の後に輪を知らせる',async()=>{
  const given=fixture('mixed',true,true);
  const {app,page}=await launchApp();
  try{
    const loading=loadProject(page,given.path);
    const repair=page.getByTestId('repair-dialog');
    await expect(repair).toBeVisible();
    await expect(repair).not.toContainText(INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing);
    await page.getByTestId('repair-apply').click();
    expect(await loading).toBe('loaded');
    await expect(repair).toHaveCount(0);
    await expect(page.getByTestId('statusbar-result')).toContainText(REPAIR_STRINGS.brokenTerritoryRings(1));
  }finally{await app.close();}
});
