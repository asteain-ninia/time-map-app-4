import {describe,expect,it} from 'vitest';
import {detectUnsharedSeamInconsistencies, type FeatureHistory} from './index';
import {aggregate as aggOf, anchorOf, fid as F} from '../deletion/fixtures';
import {createLeafFeature, type Feature} from '../feature';
import {createBasicAttributes,createColorInfo} from '../attributes';
import {createShape,createTerritoryRing} from '../ring';
import {asRingId,asVertexId} from '../ids';
import {createVertex, type Vertex} from '../vertex';
import {createAnchorEntry} from '../anchor-series';
import {timePointYear as Y} from '../time/time-point';
import {CAL as calendar} from './fixtures';
const leafOf=(id:string,ids:readonly string[],opts:{parent?:string;directDomain?:boolean}={})=>createLeafFeature(F(id),createBasicAttributes(id,0,9999),createColorInfo(false,'#111111','#222222','#333333'),createShape([createTerritoryRing(asRingId('r-'+id),ids.map(asVertexId))]),{...(opts.parent===undefined?{}:{parentId:F(opts.parent)}),...(opts.directDomain?{directDomain:true}:{})});
const verts=(points:readonly Point[])=>points.map(([id,lon,lat])=>createVertex(asVertexId(id),{lon,lat}));
const hist=(id:string,records:readonly {year:number;features:readonly Feature[];vertices:readonly Vertex[];end?:number}[]):FeatureHistory=>({featureId:F(id),series:{entries:records.map(({year,features,vertices,end})=>createAnchorEntry(anchorOf(id+'-'+year,features,vertices),Y(year),end===undefined?null:Y(end)))}});

import {existingSliceAt} from '../hierarchy/existence';
type Point = readonly [string,number,number];
const rectangle=(id:string,x:number,y:number,w:number,h:number):Point[]=>[[id+'0',x,y],[id+'1',x+w,y],[id+'2',x+w,y+h],[id+'3',x,y+h]];
const entry=(id:string,year:number,points:readonly Point[],opts:Parameters<typeof leafOf>[2]={},end?:number)=>({year,features:[leafOf(id,points.map(p=>p[0]),opts)],vertices:verts(points),...(end===undefined?{}:{end})});
const dd=rectangle('d',0,0,10,10), away:Point[]=[['n0',14,5],['n1',20,2],['n2',20,8]], touching:Point[]=[['n0',10,5],['n1',20,2],['n2',20,8]];
const corner:Point[]=[['n0',10,0],['n1',20,-2],['n2',20,2]];
const parent=(from:number,end?:number):FeatureHistory=>hist('P',[{year:from,features:[aggOf('P')],vertices:[],...(end===undefined?{}:{end})}]);
const result=(h:readonly FeatureHistory[])=>detectUnsharedSeamInconsistencies(h,calendar);
describe('B324: notices only for dates both owners exist',()=>{
 it.each([{points:touching},{points:corner}])('250年だけ不在の直轄領に接する境を知らせない',({points})=>{
  const histories=[hist('D',[entry('D',200,dd,{parent:'P',directDomain:true})]),parent(300),hist('N',[entry('N',200,away),entry('N',250,points),entry('N',300,away)])];
  expect(existingSliceAt(histories,Y(250),calendar).features.map(f=>f.id)).not.toContain(F('D'));
  expect(result(histories)).toEqual([]);
 });
 it.each([{points:touching},{points:corner}])('同じ錨が続くとき300年こそ最初の境になる',({points})=>{
  const histories=[hist('D',[entry('D',200,dd,{parent:'P',directDomain:true})]),parent(300),hist('N',[entry('N',200,away),entry('N',250,points)])];
  expect(result(histories).map(i=>i.atTime)).toEqual([Y(300)]);
 });
 it('解散した上位領域の直轄領は通常面として存在し、残る境を知らせる',()=>{
  const histories=[hist('D',[entry('D',200,dd,{parent:'P',directDomain:true})]),parent(200,300),hist('N',[entry('N',200,away),entry('N',350,touching)])];
  expect(existingSliceAt(histories,Y(350),calendar).features.map(f=>f.id)).toContain(F('D'));
  expect(result(histories).map(i=>i.atTime)).toEqual([Y(350)]);
 });
 it('親が末端地物である年の直轄領は地図では読まれない',()=>{
  const histories=[hist('D',[entry('D',200,dd,{parent:'P',directDomain:true})]),hist('P',[entry('P',200,rectangle('p',-30,-30,5,5)),{year:300,features:[aggOf('P')],vertices:[]}]),hist('N',[entry('N',200,touching)])];
  expect(result(histories).map(i=>i.atTime)).toEqual([Y(300)]);
 });
});

import {distinctAnchorTimes} from './consistency';
import {detectUnsharedSeams, UNSHARED_SEAM_DETAIL} from './consistency-seams';
import {firstOwnerHistories} from '../hierarchy/existence';
import {randomSeamHistories} from './fixtures-unshared-seams';
import {FEATURE_KIND, withoutDirectDomainMark} from '../feature';
import {compare} from '../time/normalized';
/** 各年の地図が実際に読む断面から、境検査専用の単年材料を独立に作る。 */
function oracle(histories: readonly FeatureHistory[]) {
  const collected=new Map<string,ReturnType<typeof detectUnsharedSeams>[number]>();
  for(const time of distinctAnchorTimes(histories,calendar)){
    const slice=existingSliceAt(histories,time,calendar);
    const plain=slice.entries.map((e,i)=>({
      featureId:e.ownerId,
      series:{entries:[createAnchorEntry(anchorOf('oracle-'+i,e.features.map(f=>f.kind===FEATURE_KIND.Leaf?withoutDirectDomainMark(f):f),[...e.vertices.byId.values()]),time)]},
    }));
    for(const finding of detectUnsharedSeams(plain,[time],calendar)){
      const key=JSON.stringify([finding.detail,finding.featureIds]);
      if(!collected.has(key))collected.set(key,finding);
    }
  }
  return [...collected.values()].sort((a,b)=>compare(a.atTime,b.atTime,calendar)||
    Number(a.detail===UNSHARED_SEAM_DETAIL.TJunction)-Number(b.detail===UNSHARED_SEAM_DETAIL.TJunction)||
    String(a.featureIds[0]).localeCompare(String(b.featureIds[0]))||String(a.featureIds[1]).localeCompare(String(b.featureIds[1])));
}
it('B324: 600乱数材料、実在する断面だけの年別検査と完全一致',()=>{
  let count=0;
  for(let seed=1;seed<=600;seed++){
    const bare=firstOwnerHistories(randomSeamHistories(seed,seed%50===0));
    const histories: FeatureHistory[]=bare.map((h,i)=>({...h,series:{entries:h.series.entries.map((e,j)=>({...e,anchor:{...e.anchor,snapshot:{...e.anchor.snapshot,features:e.anchor.snapshot.features.map(f=>f.kind===FEATURE_KIND.Leaf&&(i+j+seed)%3!==0?{...f,parentId:F('P'+(i%2)),directDomain:true as const}:f)}}}))}}));
    for(let i=0;i<2;i++){
      const start=(seed+i)%6;
      const p=hist('P'+i,[{year:start,features:[aggOf('P'+i)],vertices:[],end:start+2},entry('P'+i,start+3,rectangle('p'+i,-40+i*5,-40,2,2),{},start+4),{year:start+6,features:[aggOf('P'+i)],vertices:[]}]);
      histories.push(p);
    }
    const expected=oracle(histories);
    count+=expected.length;
    expect(detectUnsharedSeams(histories,distinctAnchorTimes(histories,calendar),calendar),'seed '+seed).toEqual(expected);
  }
  expect(count).toBeGreaterThan(1500);
  console.log('B324 expected findings',count);
});
