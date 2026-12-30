// B728: まとめた引き算と元の順の引き算を、土地と再利用される共有頂点で比較する。
import {expect,it,vi} from 'vitest';
import type {WorldCoordinate} from '../coordinate';
import {storedCoordinate} from '../geo/seam';
import {asRingId,asVertexId} from '../ids';
import {buildWorldDomainShape} from '../promotion/direct-domain';
import {createVertex} from '../vertex';
import {vertexCoordKey} from '../vertex-weld';
import {POLE_SIDE} from '../ring';
import {finishProcessSteps} from '../finish-steps';
import {prepareGroupedWorldCuts} from './grouped-subtraction';
import {isCalculable,sameWorldLand,subtractWorldLand, type WorldSubtraction} from './world-land';
import {circlingRing,ordinaryRing,pointsOf,worldAreaDeg2,WHOLE_WORLD_RING,type WorldArea} from './world-ring';
const c=(lon:number,lat:number):WorldCoordinate=>storedCoordinate({lon,lat});
const box=(x:number,y:number,w:number,h:number)=>[c(x,y),c(x+w,y),c(x+w,y+h),c(x,y+h)];
const polygon=(points:readonly WorldCoordinate[]):WorldArea=>[{outer:ordinaryRing(points),holes:[]}];
const square=(x:number,y:number,w:number,h:number)=>polygon(box(x,y,w,h));
const cap=(north:boolean):WorldArea=>[{outer:circlingRing([c(-120,north?5:-5),c(0,north?2:-2),c(120,north?7:-7)],north?POLE_SIDE.North:POLE_SIDE.South),holes:[]}];
function sequential(subject:WorldArea,clips:readonly WorldArea[]):WorldSubtraction{
 let rest=subject;for(const clip of clips){const r=subtractWorldLand(rest,clip);if(r.kind!=='ok')return r;rest=r.area;}
 return rest.length?{kind:'ok',area:rest}:{kind:'empty'};
}
/** 本体の使い方で、作った覚えから一件ずつ順に受け取る。条件外で覚えを作れなければ undefined。 */
function grouped(subject:WorldArea,clips:readonly WorldArea[],size:number):WorldArea|undefined{
 const cuts=finishProcessSteps(prepareGroupedWorldCuts(subject,clips,size));if(cuts===undefined)return undefined;
 let rest=subject;for(const clip of clips){const r=cuts.next(rest,clip);if(r?.kind!=='ok')throw Error('覚えが途中で失効した');rest=r.area;}
 return rest;
}
function shared(area:WorldArea, materials: readonly WorldArea[]){
 const all=new Map<string,ReturnType<typeof createVertex>>();
 for(const m of materials)for(const p of pointsOf(m)){
  const key=vertexCoordKey(p);if(!all.has(key))all.set(key,createVertex(asVertexId('known-'+all.size),p));
 }
 let n=0;const shape=buildWorldDomainShape(area,{nextVertexId:()=>asVertexId('new-'+(++n)),nextRingId:()=>asRingId('r-'+(++n))},[...all.values()])!;
 return shape.shape.rings.flatMap(r=>r.vertexIds).filter(id=>String(id).startsWith('known-')).sort();
}
const rng=(seed:number)=>()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
it('乱数300通り: 北/南/全球、離れた穴、境をまたぐ相手、接触と重なりの対照のうち、覚えを作れたものを一件ずつの答えと比較',()=>{
 let interior=0,other=0,ok=0;
 for(let seed=1;seed<=300;seed++){
  const r=rng(seed), north=seed%2===0;
  const subject=seed%5===0?[{outer:WHOLE_WORLD_RING,holes:[]}]:cap(north);
  const sign=north?1:-1;
  const n=2+Math.floor(r()*7);
  const clips=Array.from({length:n},(_,i)=>{
    const x=-150+35*i+r()*3,y=sign*(25+r()*5);
    return polygon([c(x,y),c(x+5+r()*2,y),c(x+8,y+sign*4),c(x+1,y+sign*5)]);
  });
  if(seed%4===0){clips[0]=square(178,north?25:-30,4,3);other++;}
  else if(seed%4===1){clips[0]=square(-145,-9,12,15);other++;}
  else if(seed%4===2){clips[1]=clips[0]!;other++;}
  else interior++;
  const got=grouped(subject,clips,3);
  if(got===undefined)continue;
  const stock=sequential(subject,clips);
  expect(stock.kind,'seed '+seed).toBe('ok');
  if(stock.kind!=='ok')continue;
  ok++;expect(isCalculable(got)).toBe(true);
  expect(sameWorldLand(stock.area,got),'land '+seed).toBe(true);
  expect(worldAreaDeg2(got),'area '+seed).toBeCloseTo(worldAreaDeg2(stock.area),7);
  expect(shared(got,[subject,...clips]),'IDs '+seed).toEqual(shared(stock.area,[subject,...clips]));
 }
 console.log('B728', {interior,other,ok});
 expect(ok).toBeGreaterThanOrEqual(90);
},60000);
it('空・一枚・触れる相手・範囲の重なる相手には覚えを作らない',()=>{
 const subject=cap(true);
 for(const clips of [[],[square(0,30,3,3)],[square(0,4,2,4),square(2,4,2,4)],[square(0,30,3,3),square(1,31,4,5)]]){
  expect(grouped(subject,clips,4)).toBeUndefined();
 }
});

import * as land from './world-land';
it('離れた穴は範囲ごとに引き、増え続ける途中の面は渡さない',()=>{
 const subject=cap(true),clips=Array.from({length:12},(_,i)=>square(-160+i*25,30,3,3));
 const spy=vi.spyOn(land,'subtractWorldLandSteps');
 try{
  expect(grouped(subject,clips,3)).toBeDefined();
  expect(spy).toHaveBeenCalledTimes(4);
  expect(spy.mock.calls.every(([before])=>before===subject)).toBe(true);
  expect(spy.mock.calls.map(([,clip])=>clip.length)).toEqual([3,3,3,3]);
 }finally{spy.mockRestore();}
});

it('40件の離れた二種類の輪、曲がった海岸からの差を順次計算と照合する', () => {
 const subject: WorldArea = [{outer:circlingRing(Array.from({length:256},(_,i) => {
  const x = -179 + i * 360 / 256;
  return c(x, 4 + 2 * Math.sin(x * Math.PI / 180));
 }),POLE_SIDE.North),holes:[]}];
 const clips=Array.from({length:40},(_,i) => {
  const x=-158+i%10*32,y=22+Math.floor(i/10)*12,n=i%2===0?9:17;
  return polygon(Array.from({length:n},(_,j) => {
   const t=j*2*Math.PI/n,scale=1+0.2*Math.sin(t*3);
   return c(x+scale*3*Math.cos(t),y+scale*2*Math.sin(t));
  }));
 });
 const original=sequential(subject,clips), candidate=grouped(subject,clips,4);
 expect(original.kind).toBe('ok');
 expect(candidate).toBeDefined();
 if(original.kind!=='ok'||candidate===undefined)return;
 expect(sameWorldLand(candidate,original.area)).toBe(true);
 expect(worldAreaDeg2(candidate)).toBeCloseTo(worldAreaDeg2(original.area),7);
 expect(shared(candidate,[subject,...clips])).toEqual(shared(original.area,[subject,...clips]));
},60000);
