import { describe, expect, it } from 'vitest';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { history } from '../../domain/deletion/fixtures';
import { checkDrillable, DRILL_CHECK_STATUS } from '../../domain/drill/drill-geometry';
import { drillRegion, DRILL_STATUS } from '../../domain/drill/drill';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from '../../domain/drill/fixtures';
import { toEditProposal } from '../../domain/drill/proposal';
import { createLeafFeature, FEATURE_KIND } from '../../domain/feature';
import { difference, intersection, isMultiPolygonEmpty, isOk, quantizeCoordinate, type GeoMultiPolygon } from '../../domain/geometry';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { checkConsistency, manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type DomainProject } from '../../domain/persistence';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import { createShape, createTerritoryRing, RING_KIND } from '../../domain/ring';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createVertex, createVertexStore } from '../../domain/vertex';
import { alignMultiPolygon, referenceLonForMultiPolygon } from '../../domain/geo';
import { timePointYear } from '../../domain/time/time-point';
import { PROCESS_STATUS } from '../../domain/consistency';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveDrillBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
const Y=timePointYear;
const c=createCoordinate;
const boundary=[c(10,10),c(15.9,14.4),c(14.25,16.05)];
const region=[c(15.4875,14.8125),c(14.745,15.555),c(12.95,13.025)];
function area(mp:GeoMultiPolygon):number{return mp.reduce((a,p)=>a+p.reduce((b,r,i)=>{const n=Math.abs(r.reduce((s,x,j)=>{const y=r[(j+1)%r.length]!;return s+x.lon*y.lat-y.lon*x.lat;},0))/2;return b+(i===0?n:-n);},0),0);}
function assertEqualLand(a:GeoMultiPolygon,b:GeoMultiPolygon){for(const [x,y] of [[a,b],[b,a]] as const){const d=difference(x,y);expect(isOk(d)).toBe(true);if(isOk(d))expect(isMultiPolygonEmpty(d.result)).toBe(true);}}
function setup(points:readonly WorldCoordinate[],cut:readonly WorldCoordinate[]){
 const {feature,store}=squareLeaf('A',points);const root:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[history('A',[{year:1000,features:[feature],vertices:[...store.byId.values()]}])], uiSettings: DEFAULT_UI_SETTINGS};
 const chk=checkDrillable(feature,store,cut);expect(chk,JSON.stringify({points,cut,chk})).toMatchObject({status:DRILL_CHECK_STATUS.Drillable});if(chk.status!==DRILL_CHECK_STATUS.Drillable)throw Error('un-drillable');
 const ids=freshIdPorts();const res=drillRegion({target:feature,store,region:cut,editBaseTime:Y(1200),newProperties:{attributes:ATTRS,color:COLOR},ids,reusable:createVertexReuseCheck(root.histories,Y(1200),CAL)});if(res.status!==DRILL_STATUS.Drilled)throw Error(res.reason);
 const live=createLiveDrillBinding({getRoot:()=>root,...ids}).startProcess(toEditProposal(res.proposal,Y(1200)));
 return {root,chk,res,live};
}
function verify(points:readonly WorldCoordinate[],cut:readonly WorldCoordinate[],expected:GeoMultiPolygon,expectHole:boolean){
 const {root,chk,res,live}=setup(points,cut);console.log('DRILL_GEOMETRY',JSON.stringify(chk.holedOriginal),JSON.stringify(chk.newRegion),'proposal',res.proposal.holedShape.rings.map(r=>r.kind),'live',live.status);
 expect(live.status).toBe(PROCESS_STATUS.Committed);if(live.status!==PROCESS_STATUS.Committed)throw Error(live.status);
 const f=featuresAt(live.state,Y(1200));const vs=verticesAt(live.state,Y(1200));const a=f.find(x=>x.id==='A')!,b=f.find(x=>x.id===res.newFeatureId)!;if(a.kind!==FEATURE_KIND.Leaf||b.kind!==FEATURE_KIND.Leaf)throw Error('missing leaf');
 const ref=referenceLonForMultiPolygon(expected);
 const am=alignMultiPolygon(resolveLeafShape(a.shape,vs)!,ref),bm=alignMultiPolygon(resolveLeafShape(b.shape,vs)!,ref);assertEqualLand(am,alignMultiPolygon(expected,ref));expect(Math.abs(area(am)+area(bm)-area(alignMultiPolygon([[points]],ref)))).toBeLessThan(1e-7);
 const overlap=intersection(am,bm);expect(isOk(overlap)).toBe(true);if(isOk(overlap))expect(isMultiPolygonEmpty(overlap.result)).toBe(true);
 expect(a.shape.rings.some(r=>r.kind===RING_KIND.Hole)).toBe(expectHole);
 const refsA=new Set(a.shape.rings.flatMap(r=>[...r.vertexIds]));const refsB=new Set(b.shape.rings.flatMap(r=>[...r.vertexIds]));
 for(const p of cut){const v=[...vs.byId.values()].find(v=>v.coordinate.lon===p.lon&&v.coordinate.lat===p.lat);expect(v).toBeDefined();expect(refsA.has(v!.id)&&refsB.has(v!.id)).toBe(true);}
 expect(checkConsistency(live.state,CAL).inconsistencies).toEqual([]);const parsed=parseManifest(JSON.parse(JSON.stringify(serialize(live.state))));if(parsed.outcome!==PARSE_OUTCOME.Ok)throw Error('parse');expect(projectsEqual(live.state,manifestToProject(parsed.manifest))).toBe(true);expect(live.command.undo(live.state).state).toBe(root);
}
describe('B367 斜めの辺に沿う穴あけ',()=>{
 it('docs/現状.md の三角: 共有線を消し外周のくぼみを作り、そのまま確定できる',()=>{
  verify(boundary,region,[[[boundary[0]!,boundary[1]!,region[0]!,region[2]!,region[1]!,boundary[2]!]]],false);
 });
 it('水平な辺の対照: くぼみ、面積、不重なり、共有点',()=>{
  const points=[c(0,0),c(10,0),c(10,10),c(0,10)],cut=[c(4,10),c(6,10),c(5,7)];
  verify(points,cut,[[[points[0]!,points[1]!,points[2]!,cut[1]!,cut[2]!,cut[0]!,points[3]!]]],false);
 });
 it('完全内側の穴の対照: 単なる近接で外周を欠かさない',()=>{
  const cut=[c(15.487499,14.812499),c(14.744999,15.554999),region[2]!];
  verify(boundary,cut,[[boundary,cut]],true);
 });
});

it.each([[-1,1],[1,1],[1,-1],[-1,-1],[2,1],[1,2],[-2,1],[1,-2]] as const)('傾き・並び・位置を変えた格子上の斜辺のくぼみ（反証） %s %s',(dx,dy)=>{
    // 辺B→Cは1/4、3/4が格子に正確に乗る。A・切り口はその左手に置く。
    const b=c(30.1,20.2),d=quantizeCoordinate(c(b.lon+dx*2.4,b.lat+dy*2.4)),a=quantizeCoordinate(c(b.lon-dy*3,b.lat+dx*3));
    const p=c(Math.round((b.lon+dx*0.6)*1e7)/1e7,Math.round((b.lat+dy*0.6)*1e7)/1e7);
    const q=c(Math.round((b.lon+dx*1.8)*1e7)/1e7,Math.round((b.lat+dy*1.8)*1e7)/1e7);
    const tip=c(Math.round((b.lon+dx*1.1-dy*0.7)*1e7)/1e7,Math.round((b.lat+dy*1.1+dx*0.7)*1e7)/1e7);
    verify([a,b,d],[p,tip,q],[[[a,b,p,tip,q,d]]],false);
});
it('元の輪・指定輪を逆順にしても同じ切り欠きになる',()=>{
  verify([...boundary].reverse(),[...region].reverse(),[[[boundary[0]!,boundary[1]!,region[0]!,region[2]!,region[1]!,boundary[2]!]]],false);
});
it('日付変更線の両側で斜辺に沿っても長い辺を作らず、保存して同じ形になる',()=>{
  const move=(p:WorldCoordinate)=>c(p.lon+166,p.lat);
  const wrap=(p:WorldCoordinate)=>c(Math.round((p.lon>180?p.lon-360:p.lon)*1e7)/1e7,p.lat);
  const pts=boundary.map(move),cut=region.map(move);
  verify(pts.map(wrap),cut.map(wrap),[[[pts[0]!,pts[1]!,cut[0]!,cut[2]!,cut[1]!,pts[2]!]]],false);
});
it.each([['格子1点分',15.4875001],['格子より細かく',15.48750002]])('斜辺の外へ%s出た範囲は、土地の所だけをくり抜く',(_,lon)=>{
  const {root,chk,live}=setup(boundary,[c(lon,14.8125),region[1]!,region[2]!]);
  expect(area(chk.holedOriginal)+area(chk.newRegion)).toBeCloseTo(area([[boundary]]),6);
  expect(area(chk.newRegion)).toBeCloseTo(area([[region]]),6);
  expect(live.status).toBe(PROCESS_STATUS.Committed);if(live.status!==PROCESS_STATUS.Committed)throw Error(live.status);
  expect(checkConsistency(live.state,CAL).inconsistencies).toEqual([]);
  expect(live.command.undo(live.state).state).toBe(root);
});
it('隣と斜辺を共有している場合、切り口2点は3面で同じIDになり昔の境にも入る',()=>{
  const {feature,store}=squareLeaf('A',boundary);
  const v=[...store.byId.values()];const d=createVertex(asVertexId('B-d'),c(20,20));
  const neighbour=createLeafFeature(asFeatureId('B'),ATTRS,COLOR,createShape([createTerritoryRing(asRingId('B-r'),[v[1]!.id,d.id,v[2]!.id])]));
  const root:DomainProject={settings:DEFAULT_SETTINGS,baseMap:DEFAULT_BASEMAP,histories:[history('A',[{year:1000,features:[feature],vertices:v}]),history('B',[{year:1000,features:[neighbour],vertices:[v[1]!,d,v[2]!]}])], uiSettings: DEFAULT_UI_SETTINGS};
  expect(checkConsistency(root,CAL).inconsistencies).toEqual([]);
  const ids=freshIdPorts(),drill=drillRegion({target:feature,store:createVertexStore(v),region,editBaseTime:Y(1200),newProperties:{attributes:ATTRS,color:COLOR},ids});
  if(drill.status!==DRILL_STATUS.Drilled)throw Error(drill.reason);
  const live=createLiveDrillBinding({getRoot:()=>root,...ids}).startProcess(toEditProposal(drill.proposal,Y(1200)));
  expect(live.status).toBe(PROCESS_STATUS.Committed);if(live.status!==PROCESS_STATUS.Committed)throw Error(live.status);
  for(const year of [1100,1200]){
    const f=featuresAt(live.state,Y(year)),vs=verticesAt(live.state,Y(year));
    for(const point of region.slice(0,2)){
      const vtx=[...vs.byId.values()].find(x=>x.coordinate.lon===point.lon&&x.coordinate.lat===point.lat)!;expect(vtx).toBeDefined();
      for(const id of year===1100?['A','B']:['A','B',drill.newFeatureId]){const x=f.find(y=>y.id===id);expect(x?.kind).toBe(FEATURE_KIND.Leaf);if(x?.kind===FEATURE_KIND.Leaf)expect(x.shape.rings.flatMap(r=>[...r.vertexIds])).toContain(vtx.id);}
    }
    const b=f.find(x=>x.id==='B')!;if(b.kind===FEATURE_KIND.Leaf) assertEqualLand(resolveLeafShape(b.shape,vs)!,[[[boundary[1]!,d.coordinate,boundary[2]!]]]);
  }
  expect(checkConsistency(live.state,CAL).inconsistencies).toEqual([]);
});

it('斜辺に1点だけ触る範囲は穴のまま、接した線として消さない',()=>{
  const cut=[region[0]!,c(14,14.8),region[2]!];
  const {root,chk,res,live}=setup(boundary,cut);
  expect(chk.holedOriginal.length).toBe(1);
  expect(chk.holedOriginal[0]!.length).toBe(2);
  expect(res.proposal.holedShape.rings.some(r=>r.kind===RING_KIND.Hole)).toBe(true);
  expect(live.status).toBe(PROCESS_STATUS.Committed);if(live.status!==PROCESS_STATUS.Committed)throw Error(live.status);
  expect(checkConsistency(live.state,CAL).inconsistencies).toEqual([]);
  expect(live.command.undo(live.state).state).toBe(root);
});
