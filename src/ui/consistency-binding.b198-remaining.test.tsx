import { describe, expect, it } from 'vitest';
import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult, type Conflict } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { checkConsistency, detectUnsharedSeamInconsistencies, type FeatureHistory } from '../domain/persistence/index';
import { createShape, createHoleRing, createTerritoryRing, type Ring } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { alignMultiPolygon } from '../domain/geo/index';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import { type DomainRoot } from './consistency-context';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { insertCollinearVertex } from '../domain/editing/shape-neutral-vertex';
import { breaksRingHierarchy } from '../domain/editing/edge-insert-guards';
import { applyToEnd } from '../test-support/apply-to-end';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const CAL=getCalendar('gregorian'), T=timePointYear(1000);
const color=createColorInfo(true,'#111111','#222222','#333333');
const K=asFeatureId('K'),X=asFeatureId('X');
const v=(id:string,lon:number,lat:number)=>createVertex(asVertexId(id),{lon,lat});
type Point=readonly [string,number,number];
function face(id:string, points:readonly Point[], hole?:readonly Point[], island?:readonly Point[]){
 const vertex=(p:Point)=>v(...p);const outer=asRingId(`${id}-outer`);
 const rings:Ring[]=[createTerritoryRing(outer,points.map(p=>asVertexId(p[0])))];
 const bodies=points.map(vertex);
 if(hole){rings.push(createHoleRing(asRingId(`${id}-hole`),hole.map(p=>asVertexId(p[0])),outer));bodies.push(...hole.map(vertex));}
 if(island){rings.push(createTerritoryRing(asRingId(`${id}-island`),island.map(p=>asVertexId(p[0]))));bodies.push(...island.map(vertex));}
 return {feature:createLeafFeature(asFeatureId(id),createBasicAttributes(id,0,0),color,createShape(rings)),vertices:bodies};
}
type Face=ReturnType<typeof face>;
function rootOf(faces:readonly Face[]):DomainRoot{
 const histories:FeatureHistory[]=faces.map(({feature,vertices})=>({featureId:feature.id,series:{entries:[createAnchorEntry(createAnchor(asAnchorId(`a-${String(feature.id)}`),createAnchorSnapshot([feature],createVertexStore(vertices))),T,null)]}}));
 return {histories,settings:{calendarId:'gregorian',gridSpacingDeg:10,snapDistancePx:50,autoColorDefault:true},baseMap:{source:'s',meta:{lonWest:-180,lonEast:180,latNorth:90,latSouth:-90}}, uiSettings: DEFAULT_UI_SETTINGS};
}
let n=0;
function access(root:DomainRoot){return {getRoot:()=>root,nextVertexId:()=>asVertexId(`mint-${String(n++)}`),nextRingId:()=>asRingId(`ring-${String(n++)}`)};}
function featureAt(root:DomainRoot,id:FeatureId,year=1000):LeafFeature{
 const f=featuresAt(root,timePointYear(year)).find(f=>f.id===id);if(f?.kind!=='leaf')throw Error('面が無い');return f;
}
function cited(root:DomainRoot,id:FeatureId,year=1000){return referencedVertexIds(featureAt(root,id,year));}
function findCorner(root:DomainRoot,id:FeatureId,lon:number,lat:number,year=1000):VertexId|undefined{
 const store=verticesAt(root,timePointYear(year));return cited(root,id,year).find(id=>{const p=getVertex(store,id)?.coordinate;return p!==undefined&&Math.abs(p.lon-lon)<1e-8&&Math.abs(p.lat-lat)<1e-8;});
}
function policies(conflicts:readonly Conflict[]){return conflicts.map(c=>({conflictId:c.id,priorityFeatureId:K,adjustFeatureId:X}));}
function finish(first:ProcessResult<DomainRoot>,resolve:(p:ReturnType<typeof policies>)=>ProcessResult<DomainRoot>):DomainRoot{
 expect(first.status).toBe(PROCESS_STATUS.ConflictsPending);
 if(first.status!==PROCESS_STATUS.ConflictsPending)throw Error(JSON.stringify(first));
 const next=resolve(policies(first.conflicts));if(next.status!==PROCESS_STATUS.Committed)throw Error(JSON.stringify(next));return next.state;
}
function move(root:DomainRoot,id:FeatureId,vertex:Vertex):DomainRoot{
 const binding=createLiveShapeEditBinding(access(root),UI_COMMAND_LABEL.FeatureMove);
 const proposal=createEditProposal(id,T,buildSnapshot({feature:featureAt(root,id),vertices:[vertex]}));
 const first=binding.startProcess(proposal);
 if(first.status===PROCESS_STATUS.Committed)return first.state;
 return finish(first,applyToEnd(binding, proposal));
}
function add(root:DomainRoot,x:Face,year=1000):DomainRoot{
 const binding=createLiveAddBinding(access(root));const proposal=createEditProposal(x.feature.id,timePointYear(year),{...x,sharedCandidateIds:new Map()});
 const first=binding.startProcess(proposal);
 if(first.status===PROCESS_STATUS.Committed)return first.state;
 return finish(first,applyToEnd(binding, proposal));
}
const square=()=>face('K',[['k0',0,0],['k1',20,0],['k2',20,20],['k3',0,20]]);

describe('B198 残り（ウ）・（エ）',()=>{
 it('（ウ）削る前からある角でも、削りで生じた共通の境の端になれば共有する',()=>{
  const x=face('X',[['x0',20,5],['x1',25,15],['x2',30,15]]);
  const before=add(rootOf([square()]),x);
  expect(checkConsistency(before,CAL).ok).toBe(true);
  const after=move(before,X,v('x1',15,15));
  expect(checkConsistency(after,CAL).ok).toBe(true);
  const upper=findCorner(after,X,20,15);
  expect(upper).toBeDefined();
  expect(cited(after,K)).toContain(upper);
  expect(cited(after,K)).toContain(asVertexId('x0'));
  const moved=move(after,X,v('x0',25,5));
  expect(findCorner(moved,K,25,5)).toBe(asVertexId('x0'));
  expect(checkConsistency(moved,CAL).ok).toBe(true);
 });
 it('（エ）斜めの境に揃う2つの角をともに入れれば、穴・飛び地の関係を壊さない',()=>{
  const k=face('K',[['k0',0,0],['k1',60,20],['k2',60,-30]],[['h0',10,0],['h1',15,5],['h2',15,0]],[['i0',45,20],['i1',45,15],['i2',50,20]]);
  const root=rootOf([k]);
  expect(checkConsistency(root,CAL).ok).toBe(true);
  const x=face('X',[['x0',20,0],['x1',40,0],['x2',40,20],['x3',20,20]]);
  const after=add(root,x);
  const a=findCorner(after,X,20,6.6666667),b=findCorner(after,X,40,13.3333333);
  expect(a).toBeDefined();expect(b).toBeDefined();
  expect(checkConsistency(after,CAL).ok).toBe(true);
  expect(cited(after,K)).toContain(a);
  expect(cited(after,K)).toContain(b);
 });
});

it('（ウ）同じ面の離れた飛び地が前から触れている角や辺は新しく共有しない',()=>{
 const x=face('X',[['x0',20,5],['x1',25,15],['x2',30,15]],undefined,[['i0',20,17],['i1',24,17],['i2',24,19],['i3',20,19]]);
 // 飛び地の角が K の辺の途中に乗り、共有していない記録から始める（面情報の追加で描けば、描いた年から共有する）。
 const before=rootOf([square(),x]);
 const after=move(before,X,v('x1',15,15));
 expect(cited(after,K)).toContain(asVertexId('x0'));
 expect(cited(after,K)).not.toContain(asVertexId('i0'));
 expect(cited(after,K)).not.toContain(asVertexId('i3'));
 expect(checkConsistency(after,CAL).ok).toBe(true);
 const moved=move(after,X,v('i0',22,17));
 expect(cited(moved,K)).not.toContain(asVertexId('i0'));
 const land=resolveLeafShape(featureAt(moved,K).shape,verticesAt(moved,T))!;
 expect(netLonLatArea(alignMultiPolygon(land))).toBe(400);
});

it('（エ）同期した2角だけが成り立つことを既存の検査で確かめる',()=>{
 const k=face('K',[['k0',0,0],['k1',60,20],['k2',60,-30]],[['h0',10,0],['h1',15,5],['h2',15,0]],[['i0',45,20],['i1',45,15],['i2',50,20]]);
 const x=face('X',[['cut-a',20,6.6666667],['cut-b',40,13.3333333],['x2',40,20],['x3',20,20]]);
 const root=rootOf([k,x]);
 const edge={a:new Set([asVertexId('k0')]),b:new Set([asVertexId('k1')])};
 const a=x.vertices[0]!,b=x.vertices[1]!;
 const trial=(vertices:Vertex[])=>insertCollinearVertex(root.histories,edge,vertices,T,CAL,(f)=>f.kind==='leaf').histories;
 expect(breaksRingHierarchy(root.histories,trial([a]),CAL)).toBe(true);
 expect(breaksRingHierarchy(root.histories,trial([b]),CAL)).toBe(true);
 const both=trial([a,b]);
 expect(breaksRingHierarchy(root.histories,both,CAL)).toBe(false);
 expect(checkConsistency({...root,histories:both},CAL).ok).toBe(true);
});

it('（ウ）経度180度の両側でも、削りで出来た境の元の角を共有する',()=>{
 const k=face('K',[['k0',170,0],['k1',-170,0],['k2',-170,20],['k3',170,20]]);
 const x=face('X',[['x0',-170,5],['x1',-165,15],['x2',-160,15]]);
 const root=add(rootOf([k]),x);
 const after=move(root,X,v('x1',-175,15));
 expect(cited(after,K)).toContain(asVertexId('x0'));
 expect(cited(after,K)).toContain(findCorner(after,X,-170,15));
 expect(checkConsistency(after,CAL).ok).toBe(true);
 expect(detectUnsharedSeamInconsistencies(after.histories,CAL)).toEqual([]);
});

it('後の年の錨を削ってできた角も、優先した面の辺の途中に乗るなら共有する（範囲3・止める指摘3）',()=>{
 // S(K) は 1000 年から [50..78]x[8..20]、2000 年の歴史の錨で右下の角だけ (78,8)->(82,8)。1500 年に
 // N(X) [64..80]x[7..18] を追加し K を優先すると、2000 年の N にできた角 (80,8) が K の下辺の途中に
 // 乗る。新しい共通の境がより古い年の境の延長になる形でも共有する。
 const s1000=face('K',[['k0',50,8],['k1',78,8],['k2',78,20],['k3',50,20]]);
 const s2000=face('K',[['k0',50,8],['k1',82,8],['k2',78,20],['k3',50,20]]);
 const entry=(f:Face,year:number,end:number|null)=>createAnchorEntry(
  createAnchor(asAnchorId(`a-K-${String(year)}`),createAnchorSnapshot([f.feature],createVertexStore(f.vertices))),
  timePointYear(year),end===null?null:timePointYear(end));
 const root:DomainRoot={...rootOf([]),histories:[{featureId:K,series:{entries:[entry(s1000,1000,2000),entry(s2000,2000,null)]}}]};
 const x=face('X',[['x0',64,7],['x1',80,7],['x2',80,18],['x3',64,18]]);
 const after=add(root,x,1500);
 const corner=findCorner(after,X,80,8,2000);
 expect(corner).toBeDefined();
 expect(cited(after,K,2000)).toContain(corner);
 expect(cited(after,K,1500)).not.toContain(corner);
 expect(checkConsistency(after,CAL).ok).toBe(true);
 expect(detectUnsharedSeamInconsistencies(after.histories,CAL)).toEqual([]);
});

// 先読み審査の範囲4・止める指摘3（材料F）: 削った角を優先した面へ入れた結果、その面を参照する別の
// 面との差分が計算できなくなり、確定できていた追加が拒否されていた。差分が計算できなくなる角は解決の
// 途中では入れず、全部の重なりを解決した後に入れる（原則 8。B815）。
describe('B198 角の共有が差分を壊すときは、その角を解決の後に入れる（範囲4・止める指摘3）',()=>{
 function addNewWins(root:DomainRoot,x:Face):DomainRoot{
  const binding=createLiveAddBinding(access(root));
  const proposal=createEditProposal(x.feature.id,T,{...x,sharedCandidateIds:new Map()});
  const first=binding.startProcess(proposal);
  if(first.status===PROCESS_STATUS.Committed)return first.state;
  expect(first.status).toBe(PROCESS_STATUS.ConflictsPending);
  if(first.status!==PROCESS_STATUS.ConflictsPending)throw Error(JSON.stringify(first));
  const policies=first.conflicts.map(c=>({
   conflictId:c.id,
   priorityFeatureId:x.feature.id,
   adjustFeatureId:String(c.a.featureId)===String(x.feature.id)?c.b.featureId:c.a.featureId,
  }));
  const next=applyToEnd(binding, proposal)(policies);
  if(next.status!==PROCESS_STATUS.Committed)throw Error(JSON.stringify(next));
  return next.state;
 }
 it('材料F: 3枚目の追加まで全部確定し、差分を壊す角も確定した記録では共有する',()=>{
  const s0=face('S0',[['s0a',39.6,8.8],['sh0',54.6,8.8],['sh1',52.7,27.9],['s0d',38.5,27.9]]);
  const s1=face('S1',[['sh0',54.6,8.8],['s1b',66.9,8.8],['s1c',65.1,27.9],['sh1',52.7,27.9]]);
  let root=rootOf([s0,s1]);
  root=addNewWins(root,face('N1',[['n1a',37.3,9.5],['n1b',39.1,18.7],['n1c',64,26.4]]));
  root=addNewWins(root,face('N2',[['n2a',37.3,9.5],['n2b',39.1,18.7],['n2c',40,22.4]]));
  root=addNewWins(root,face('N3',[['n3a',39.1,18.7],['n3b',64,26.4],['n3c',35.3,20.8]]));
  expect(checkConsistency(root,CAL).ok).toBe(true);
  // 解決の途中で見送った角 (39.234272, 18.7415219) を、確定した記録では N2 も N3 も引く。
  const corner=findCorner(root,asFeatureId('N2'),39.234272,18.7415219);
  expect(corner).toBeDefined();
  expect(cited(root,asFeatureId('N3'))).toContain(corner);
  expect(detectUnsharedSeamInconsistencies(root.histories,CAL)).toEqual([]);
 });
 it('重なっている面の判定は角を入れる前の優先面で行う（止める指摘3）',()=>{
  // 角を入れた後の優先面で重なりを調べると、共通部分を計算できない組が「重なり無し」になり、
  // 守るべき面が試行から外れて追加3が拒否されていた。
  let root=rootOf([face('S0',[['s0a',5.1,7.3],['s0b',1.5,9.2],['s0c',1.3,4.3]])]);
  root=addNewWins(root,face('N1',[['n1a',2.2,0.7],['n1b',4.2,7.7],['n1c',0.5,3.8]]));
  root=addNewWins(root,face('N2',[['n1a',2.2,0.7],['n1b',4.2,7.7],['n2c',1.3,7.1]]));
  root=addNewWins(root,face('N3',[['n1b',4.2,7.7],['n1c',0.5,3.8],['n3c',8.4,3.3]]));
  expect(checkConsistency(root,CAL).ok).toBe(true);
 });
});
