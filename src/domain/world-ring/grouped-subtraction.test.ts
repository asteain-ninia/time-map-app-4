// B728: まとめた引き算と元の順の引き算を、土地と再利用される共有頂点で比較する。
import {expect,it,vi} from 'vitest';
import type {WorldCoordinate} from '../coordinate';
import {storedCoordinate} from '../geo/seam';
import {asRingId,asVertexId} from '../ids';
import {buildWorldDomainShape} from '../promotion/direct-domain';
import {createVertex} from '../vertex';
import {vertexCoordKey} from '../vertex-weld';
import {POLE_SIDE} from '../ring';
import {subtractWorldLandGrouped} from './grouped-subtraction';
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
function shared(area:WorldArea, materials: readonly WorldArea[]){
 const all=new Map<string,ReturnType<typeof createVertex>>();
 for(const m of materials)for(const p of pointsOf(m)){
  const key=vertexCoordKey(p);if(!all.has(key))all.set(key,createVertex(asVertexId('known-'+all.size),p));
 }
 let n=0;const shape=buildWorldDomainShape(area,{nextVertexId:()=>asVertexId('new-'+(++n)),nextRingId:()=>asRingId('r-'+(++n))},[...all.values()])!;
 return shape.shape.rings.flatMap(r=>r.vertexIds).filter(id=>String(id).startsWith('known-')).sort();
}
const rng=(seed:number)=>()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
it('乱数300通り: 北/南/全球、離れた穴、境をまたぐ相手、接触と重なりの対照を比較',()=>{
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
  const stock=sequential(subject,clips),grouped=subtractWorldLandGrouped(subject,clips,3);
  expect(grouped.kind,'seed '+seed).toBe(stock.kind);
  if(stock.kind==='ok'&&grouped.kind==='ok'){
   ok++;expect(isCalculable(grouped.area)).toBe(true);
   expect(sameWorldLand(stock.area,grouped.area),'land '+seed).toBe(true);
   expect(worldAreaDeg2(grouped.area),'area '+seed).toBeCloseTo(worldAreaDeg2(stock.area),7);
   expect(shared(grouped.area,[subject,...clips]),'IDs '+seed).toEqual(shared(stock.area,[subject,...clips]));
  }
 }
 console.log('B728', {interior,other,ok});
 expect(ok).toBeGreaterThan(250);
},60000);
it('空・断り・一枚・触れる相手も元の順の引き算と同じ',()=>{
 const subject=cap(true);
 for(const clips of [[],[square(0,30,3,3)],[square(0,4,2,4),square(2,4,2,4)],[square(0,30,3,3),square(1,31,4,5)]]){
  const a=sequential(subject,clips),b=subtractWorldLandGrouped(subject,clips,4);
  expect(b.kind).toBe(a.kind);
  if(a.kind==='ok'&&b.kind==='ok')expect(sameWorldLand(a.area,b.area)).toBe(true);
 }
 expect(subtractWorldLandGrouped(subject,[],0)).toEqual({kind:'rejected'});
 expect(subtractWorldLandGrouped(subject,[],NaN)).toEqual({kind:'rejected'});
});

import * as land from './world-land';
it('離れた穴は範囲ごとに引き、増え続ける途中の面は渡さない',()=>{
 const subject=cap(true),clips=Array.from({length:12},(_,i)=>square(-160+i*25,30,3,3));
 const spy=vi.spyOn(land,'subtractWorldLandSteps');
 try{
  const result=subtractWorldLandGrouped(subject,clips,3);
  expect(result.kind).toBe('ok');
  expect(spy).toHaveBeenCalledTimes(4);
  expect(spy.mock.calls.every(([before])=>before===subject)).toBe(true);
  expect(spy.mock.calls.map(([,clip])=>clip.length)).toEqual([3,3,3,3]);
 }finally{spy.mockRestore();}
});

it('相手が互いに接する場合は順序を保ち、一件ずつ前の引き算の結果から引く', () => {
 const subject = cap(true);
 const clips = [square(0, 30, 3, 3), square(3, 30, 4, 3), square(10, 30, 3, 3)];
 const expected = sequential(subject, clips);
 const spy = vi.spyOn(land, 'subtractWorldLandSteps');
 try {
  const actual = subtractWorldLandGrouped(subject, clips, 3);
  expect(actual.kind).toBe(expected.kind);
  if (actual.kind === 'ok' && expected.kind === 'ok') {
   expect(sameWorldLand(actual.area, expected.area)).toBe(true);
   expect(shared(actual.area, [subject, ...clips])).toEqual(shared(expected.area, [subject, ...clips]));
  }
  expect(spy.mock.calls.map(([, clip]) => clip)).toEqual(clips);
  expect(spy.mock.calls[0]![0]).toBe(subject);
  expect(spy.mock.calls[1]![0]).not.toBe(subject);
 } finally { spy.mockRestore(); }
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
 const original=sequential(subject,clips), candidate=subtractWorldLandGrouped(subject,clips,4);
 expect(original.kind).toBe('ok');
 expect(candidate.kind).toBe('ok');
 if(original.kind!=='ok'||candidate.kind!=='ok')return;
 expect(sameWorldLand(candidate.area,original.area)).toBe(true);
 expect(worldAreaDeg2(candidate.area)).toBeCloseTo(worldAreaDeg2(original.area),7);
 expect(shared(candidate.area,[subject,...clips])).toEqual(shared(original.area,[subject,...clips]));
},60000);
