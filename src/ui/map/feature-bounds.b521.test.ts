// B521 — 片ごとの連続した経度範囲を、地球を一周する幅を含めて、円周の最小の窓に収める。
import { describe, expect, it } from 'vitest';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import { createAggregateFeature, createLeafFeature, createLineFeature, createPointFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex } from '../../domain/vertex';
import { wrapLonDeg } from '../../domain/geo/longitude';
import { timePointYear } from '../../domain/time/time-point';
import { history } from '../../domain/deletion/fixtures';
import { buildEmptyProject } from '../file-ops/save-context';
import type { DomainProject } from '../../domain/persistence';
import type { WorldBounds } from '../../render';
import { allFeaturesBoundsAt, featureBoundsAt } from './feature-bounds';
const T = timePointYear(1000);
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
type LonLat = readonly [number,number];
type History = DomainProject['histories'][number];
// 幅の広い外周は、頂点が少なくても辺が半周を越えないように区切る。
function rect(w:number,e:number,s=-20,n=20):LonLat[] {
  const steps = Math.max(1, Math.ceil((e-w)/60));
  const xs=Array.from({length:steps+1},(_,i)=>w+(e-w)*i/steps);
  return [...xs.map(x=>[x,s] as const),...xs.reverse().map(x=>[x,n] as const)];
}
function leaf(id:string, rings:readonly (readonly LonLat[])[], parent?:string):History {
 const vertices=rings.map((r,j)=>r.map(([lon,lat],i)=>createVertex(asVertexId(`${id}-${j}-${i}`),{lon:wrapLonDeg(lon),lat})));
 const feature=createLeafFeature(asFeatureId(id),createBasicAttributes(id,1000,2000),color,createShape(vertices.map((r,j)=>createTerritoryRing(asRingId(`${id}-r${j}`),r.map(v=>v.id)))),parent===undefined?{}:{parentId:asFeatureId(parent)});
 return history(id,[{year:1000,features:[feature],vertices:vertices.flat()}]);
}
function line(id:string, coords:readonly LonLat[]):History {
 const vertices=coords.map(([lon,lat],i)=>createVertex(asVertexId(`${id}-${i}`),{lon:wrapLonDeg(lon),lat}));
 const feature=createLineFeature(asFeatureId(id),createBasicAttributes(id,1000,2000),pointLineColorOf(color),vertices.map(v=>v.id));
 return history(id,[{year:1000,features:[feature],vertices}]);
}
function point(id:string, x:number,y=0):History {
 const v=createVertex(asVertexId(id+'v'),{lon:wrapLonDeg(x),lat:y});const feature=createPointFeature(asFeatureId(id),createBasicAttributes(id,1000,2000),pointLineColorOf(color),v.id);
 return history(id,[{year:1000,features:[feature],vertices:[v]}]);
}
const root=(...histories:History[]):DomainProject=>({...buildEmptyProject(),histories});
function expectExtent(bounds:WorldBounds|null, west:number,east:number,south:number,north:number):void {
 expect(bounds).not.toBeNull();expect(bounds!.maxLon-bounds!.minLon).toBeCloseTo(east-west,6);
 if(east-west<360)expect(wrapLonDeg((bounds!.minLon+bounds!.maxLon)/2-(west+east)/2)).toBeCloseTo(0,6);
 expect(bounds!.minLat).toBeCloseTo(south,6);expect(bounds!.maxLat).toBeCloseTo(north,6);
}
describe('B521: 地物・全体表示の範囲',()=>{
 it.each([0,170,-75])('離れた外周2本を同じ窓へ収める（移動 %d 度）',shift=>{
  const r=root(leaf('a',[rect(170+shift,178+shift),rect(182+shift,190+shift,-12,24)]));
  expectExtent(featureBoundsAt(r,T,asFeatureId('a')),170+shift,190+shift,-20,24);
  expectExtent(allFeaturesBoundsAt(r,T),170+shift,190+shift,-20,24);
 });
 it('集約の別々の子が日付変更線を挟む場合も20度へ寄る',()=>{
  const agg=createAggregateFeature(asFeatureId('p'),createBasicAttributes('p',1000,2000),color);
  const r=root(leaf('a',[rect(170,178)],'p'),leaf('b',[rect(182,190)],'p'),history('p',[{year:1000,features:[agg],vertices:[]}]))
  expectExtent(featureBoundsAt(r,T,agg.id),170,190,-20,20);
  expectExtent(allFeaturesBoundsAt(r,T),170,190,-20,20);
 });
 it('広い連続外周を頂点間の空白と読み違えない（280度）',()=>{
  const r=root(leaf('wide',[rect(-120,160),rect(165,170,30,35)]));
  expectExtent(featureBoundsAt(r,T,asFeatureId('wide')),-120,170,-20,35);
  expectExtent(allFeaturesBoundsAt(r,T),-120,170,-20,35);
 });
 it('極の帯は一周、別の飛び地を加えても360度を超えない',()=>{
  const r=root(leaf('world',[rect(-180,180,-90,-65),rect(170,185,5,10)]));
  expectExtent(featureBoundsAt(r,T,asFeatureId('world')),-180,180,-90,10);
  expectExtent(allFeaturesBoundsAt(r,T),-180,180,-90,10);
 });
 it('別々の片がつながって全周を覆う',()=>{
  const r=root(leaf('p',[rect(-180,-60,-20,-10),rect(-60,60,0,10),rect(60,180,20,30)]));
  expectExtent(featureBoundsAt(r,T,asFeatureId('p')),-180,180,-20,30);
  expectExtent(allFeaturesBoundsAt(r,T),-180,180,-20,30);
 });
 it('線は経路の幅を保ち、一周以上の経路でも世界より広くならない',()=>{
  const a=line('a',[[0,0],[90,1],[180,2],[270,3]]);const b=line('b',[[0,0],[90,1],[180,2],[270,3],[360,4],[450,5]]);
  expectExtent(featureBoundsAt(root(a),T,asFeatureId('a')),0,270,0,3);
  expectExtent(featureBoundsAt(root(b),T,asFeatureId('b')),-180,180,0,5);
  expectExtent(allFeaturesBoundsAt(root(b),T),-180,180,0,5);
 });
 it('全体表示は地物の中で一度窓を閉じてから足すのではなく、全外周・点・線の空きを同時に選ぶ',()=>{
  // aだけなら0〜10と160〜170を結ぶ幅170。線は220〜280、点は300。
  // 最大空白は10→160の150度で、160〜370（210度）が最小。aの窓でその空白を埋めてはいけない。
  const a=leaf('a',[rect(0,10),rect(160,170)]);const b=line('b',[[220,35],[280,36]]);const c=point('c',300,-40);
  for(const h of [[a,b,c],[b,c,a],[c,a,b],[a,c,b],[b,a,c],[c,b,a]])expectExtent(allFeaturesBoundsAt(root(...h),T),160,370,-40,36);
 });
 it('地物間の最大空白の選択は順番で変わらない',()=>{
  // 0,150,220 の3点。150度の最大空白を除けば150→360の210度。
  const a=point('a',0),b=point('b',150),c=point('c',220);
  for(const h of [[a,b,c],[c,b,a],[a,c,b],[b,a,c],[b,c,a],[c,a,b]])expectExtent(allFeaturesBoundsAt(root(...h),T),150,360,0,0);
 });
});
