// B324: 通知のみの境界は公開の整合性検査から取得できるが、修復・保存の検査には含めない。
import { expect, it } from 'vitest';
import { history, leafTile } from '../deletion/fixtures';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';
import { checkConsistency, checkRepairConsistency, detectUnsharedSeamInconsistencies, INCONSISTENCY, UNSHARED_SEAM_DETAIL, type DomainProject } from './index';
import { createBasicAttributes, createColorInfo } from "../attributes";
import { createLeafFeature } from "../feature";
import { asFeatureId, asRingId, asVertexId } from "../ids";
import { createShape, createTerritoryRing } from "../ring";
import { createVertex } from "../vertex";
import { timePointYear } from '../time/time-point';
import { checkBeforeSave } from "./pre-save";

const tile = (id: string,x:number,y:number,w:number,h:number) => leafTile(id,x,y,w,h);
const rootOf = (...histories: DomainProject['histories']):DomainProject => ({histories,settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS});
const entry = (id:string, f:ReturnType<typeof tile>,year=0,end?:number) => history(id,[{year,...(end === undefined ? {} : {end}),features:[f.feature],vertices:f.vertices}]);

it('同じ座標別ID・T字・日付変更線を年と地物の組で知らせ、整合性の修復可否を変えない',()=>{
  const a=tile('A',0,0,10,10),b=tile('B',10,0,10,10);
  const t=tile('T',20,2,5,6);
  const w=tile('W',170,70,10,15),e=tile('E',-180,75,10,10);
  const p=rootOf(entry('A',a),entry('B',b),entry('T',t,100),entry('W',w),entry('E',e));
  const before=JSON.stringify(p);
  const result=checkConsistency(p,CAL);
  expect(result.ok).toBe(true);
  expect(result.inconsistencies).toEqual([]);
  expect(checkRepairConsistency(p,CAL)).toEqual({ok:true,inconsistencies:[]});
  expect(result.notices?.map(row=>[row.kind,row.detail,row.featureIds,row.atTime])).toEqual([
    [INCONSISTENCY.UnsharedSeam,UNSHARED_SEAM_DETAIL.SameCoordinate,['A','B'],timePointYear(0)],
    [INCONSISTENCY.UnsharedSeam,UNSHARED_SEAM_DETAIL.SameCoordinate,['E','W'],timePointYear(0)],
    [INCONSISTENCY.UnsharedSeam,UNSHARED_SEAM_DETAIL.TJunction,['E','W'],timePointYear(0)],
    [INCONSISTENCY.UnsharedSeam,UNSHARED_SEAM_DETAIL.TJunction,['B','T'],timePointYear(100)],
  ]);
  expect(JSON.stringify(p)).toBe(before);
  expect(checkBeforeSave(p,CAL)).toEqual([]);
});

it('年が重ならない境界と、共有頂点でつながる境界は知らせない',()=>{
  const a=tile('A',0,0,10,10),b=tile('B',10,0,10,10);
  const c=leafTile('C',10,0,10,10,undefined,[a]);
  for (const p of [rootOf(entry('A',a,0,100),entry('B',b,100)),rootOf(entry('A',a),entry('C',c))]){
    const result=checkConsistency(p,CAL);
    expect(result.ok).toBe(true);
    expect(result.inconsistencies).toEqual([]);
    expect(result.notices??[]).toEqual([]);
  }
});

// スキーマは昔の世界を外れる有限緯度も読める。升目の面積で割り当てると
// 新たな読み込みの検査が止まるので、世界の大きさに依存しない迂回路を守る。
it('極端に長い辺を升目へ展開せず、途中にある実在のT字を見つける',()=>{
  const a=tile('A',0,-10000000,10,20000000),b=tile('B',10,0,1,1);
  const p=rootOf(entry('A',a),entry('B',b));
  const rows=detectUnsharedSeamInconsistencies(p.histories,CAL);
  expect(rows.map(r=>[r.detail,r.featureIds])).toEqual([
    [UNSHARED_SEAM_DETAIL.TJunction,['A','B']],
  ]);
  expect(checkConsistency(p,CAL).notices).toEqual(rows);
});

it('大きな斜めの辺が経度±180をまたぐ場合も、途中の点を見逃さない',()=>{
  const vertices=[[170,-70],[-160,70],[-160,-70]].map(([lon,lat],i)=>
    createVertex(asVertexId(`n-${i}`),{lon:lon!,lat:lat!}));
  const big=createLeafFeature(asFeatureId('N'),createBasicAttributes('北',0,1),
    createColorInfo(true,'#102030','#405060','#708090'),
    createShape([createTerritoryRing(asRingId('n-ring'),vertices.map(v=>v.id))]));
  const small=tile('S',-175,0,1,1);
  const p=rootOf(history('N',[{year:0,features:[big],vertices}]),entry('S',small));
  expect(detectUnsharedSeamInconsistencies(p.histories,CAL).some(r=>
    r.detail===UNSHARED_SEAM_DETAIL.TJunction && r.featureIds.join(',')==='N,S')).toBe(true);
});
