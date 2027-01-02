// B522: 下見の差分を、周をまたぐ確定形と揃え、幅の広い面の共通部分を短い辺と誤って
// 扱わないようにする。
import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../../domain/coordinate';
import { asFeatureId } from '../../domain/ids';
import { wrapLonDeg } from '../../domain/geo/longitude';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { netLonLatArea } from '../../domain/promotion/subtract-across-seam';
import { timePointYear } from '../../domain/time/time-point';
import type { Conflict } from '../../domain/consistency';
import { buildConflictPreview, PREVIEW_COLORS, PREVIEW_PADDING_FRACTION, remainingArea } from './preview';

/** 幅を保つため、幅60度以下の辺で囲む（経度が連続したポリゴン）。 */
const ring=(w:number,e:number,s:number,n:number)=>{
  const steps=Math.max(1,Math.ceil((e-w)/60));
  const xs=Array.from({length:steps+1},(_,i)=>w+(e-w)*i/steps);
  return [...xs.map(x=>createCoordinate(x,s)),...xs.reverse().map(x=>createCoordinate(x,n))];
};
const box=(w:number,e:number,s:number,n:number):GeoMultiPolygon=>[[ring(w,e,s,n)]];
const a=asFeatureId('a'),b=asFeatureId('b');
const parts=(aShape:GeoMultiPolygon,bShape:GeoMultiPolygon)=>({aFeatureId:a,bFeatureId:b,aShape,bShape});
const conflict=(overlap:GeoMultiPolygon):Conflict=>({id:'c',kind:'terminal-overlap',time:{kind:'point',at:timePointYear(1200)},a:{featureId:a,displayName:'A'},b:{featureId:b,displayName:'B'},overlap});
const viewport={widthCss:200,heightCss:200,devicePixelRatio:1};
/** 縦に長い窓で下見を作ったカメラ。拡大率が経度の幅だけで決まる。 */
const tall={widthCss:200,heightCss:20000,devicePixelRatio:1};
const cameraFor=(shapes:ReturnType<typeof parts>,overlap:GeoMultiPolygon)=>buildConflictPreview(conflict(overlap),shapes,{viewport:tall,priorityFeatureId:undefined}).camera;
/** カメラが収めている経度の幅（余白を除く）。 */
const lonSpanOf=(camera:{readonly zoom:number})=>tall.widthCss/(camera.zoom*(1+2*PREVIEW_PADDING_FRACTION));

describe('B522: 周対応の差分と下見の範囲',()=>{
 it('別周の完全包含を空として答え、内側を残す逆向きでは穴を保つ',()=>{
   const outer=box(165,195,-10,10),inner=box(-181,-177,-5,5);
   expect(remainingArea(inner,outer)).toEqual([]);
   const rest=remainingArea(outer,inner);
   expect(rest).toHaveLength(1);expect(rest[0]).toHaveLength(2);
   expect(netLonLatArea(rest)).toBe(560);
 });
 it('広い面は相手の前後2周に重なり、双方の端から削る',()=>{
   const wide=box(-170,170,0,10),clip=box(165,195,-5,15);
   // 共通部分は両端の5度×10度ずつ。片側しか引かないと3350になる。
   expect(netLonLatArea(remainingArea(wide,clip))).toBe(3300);
   expect(netLonLatArea(remainingArea(clip,wide))).toBe(500);
   const camera=cameraFor(parts(wide,clip),[...box(-170,-165,0,10),...box(165,170,0,10)]);
   expect(camera).toMatchObject({ centerLon:0,centerLat:5 });
   expect(lonSpanOf(camera)).toBeCloseTo(360);
 });
 it('片が別周にある面から両方の片を引いても、片を落とさない',()=>{
   const islands=[...box(170,178,-10,10),...box(-178,-170,-10,10)];
   const clip=box(174,186,-5,5);
   const rest=remainingArea(islands,clip);
   expect(rest).toHaveLength(2);expect(netLonLatArea(rest)).toBe(240);
   const camera=cameraFor(parts(islands,clip),[...box(174,178,-5,5),...box(-178,-174,-5,5)]);
   expect(lonSpanOf(camera)).toBeCloseTo(20);
   expect(wrapLonDeg(camera.centerLon-180)).toBe(0);
 });
 it('既に連続した共通部分の長い辺を反対側の短い辺として読み替えない',()=>{
   const wide=box(-130,130,-20,20),clip=box(-120,120,-10,10);
   // 集合演算の出力は一直線上の頂点を除くので、ここでは240度の辺をそのまま渡す。
   const overlap:GeoMultiPolygon=[[[createCoordinate(-120,-10),createCoordinate(120,-10),createCoordinate(120,10),createCoordinate(-120,10)]]];
   const preview=buildConflictPreview(conflict(overlap),parts(wide,clip),{viewport,priorityFeatureId:a});
   const red=preview.primitives.find(p=>p.kind==='shape'&&p.fill===PREVIEW_COLORS.overlap);
   expect(red?.kind).toBe('shape');
   if(red?.kind!=='shape')throw Error('重なりを描いていない');
   expect(netLonLatArea(red.pieces)).toBe(4800);
   expect(preview.camera.centerLon).toBeCloseTo(0);
   expect(preview.camera.zoom).toBeCloseTo(200/(260*1.3));
 });
 it('修復の保存値で渡された折り畳み経度でも、下見の両形を短い周へ揃える',()=>{
   const folded:GeoMultiPolygon=[[[createCoordinate(165,0),createCoordinate(-170,0),createCoordinate(-170,30),createCoordinate(165,30)]]];
   const other=box(-178,-158,-5,35),overlap=box(182,190,0,30);
   const preview=buildConflictPreview(conflict(overlap),parts(folded,other),{viewport,priorityFeatureId:a,tags:{a:'①',b:'②'}});
   const green=preview.primitives.find(p=>p.kind==='shape'&&p.fill===PREVIEW_COLORS.priority);
   if(green?.kind!=='shape')throw Error('優先面を描いていない');
   expect(netLonLatArea(green.pieces)).toBe(750);
   expect(lonSpanOf(cameraFor(parts(folded,other),overlap))).toBeCloseTo(37);
   expect(wrapLonDeg(preview.camera.centerLon-183.5)).toBeCloseTo(0,6);
   const labels=preview.primitives.filter(p=>p.kind==='label');
   expect(labels).toHaveLength(2);
   // ラベルの位置は非重複部分の外周の頂点平均。凹型の平均は内側とは限らない。C は 8
   // 頂点の平均 189 度で、重なりを除かずに全体で平均すると 192 度になる。
   expect(wrapLonDeg(labels[0]!.at.lon-165)).toBeGreaterThan(0);
   expect(wrapLonDeg(labels[0]!.at.lon-165)).toBeLessThan(17);
   expect(wrapLonDeg(labels[1]!.at.lon-189)).toBeCloseTo(0,6);
 });
});
