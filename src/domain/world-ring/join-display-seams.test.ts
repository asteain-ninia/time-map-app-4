import { expect, it, vi } from 'vitest';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { joinDisplaySeams } from './join-display-seams';
import { worldAreaOfPlanar, sameWorldLand } from './world-land';
import * as landOps from './world-land';
import * as operations from './world-area-ops';
const box=(w:number,s:number,e:number,n:number):GeoRing=>[{lon:w,lat:s},{lon:e,lat:s},{lon:e,lat:n},{lon:w,lat:n}];

it('同じ側に重なる壊れた二片がある場合、反対側の面があっても不整合を隠さない',()=>{
  const broken:GeoMultiPolygon=[[box(170,0,180,20)],[box(175,5,180,25)],[box(-180,0,-170,25)]];
  expect(joinDisplaySeams(broken)).toBeUndefined();
  const normal:GeoMultiPolygon=[[box(170,0,180,20)],[box(175,21,180,25)],[box(-180,0,-170,25)]];
  expect(joinDisplaySeams(normal)).toBeDefined();
});

it('穴とその中の飛び地が経線に沿って接するとき、穴の外の土地と飛び地をつなぐ',()=>{
  const land:GeoMultiPolygon=[
    [box(170,0,190,30),box(180,5,185,25)],
    [box(180,10,183,20)],
  ];
  const joined=joinDisplaySeams(land);
  expect(joined).toBeDefined();
  expect(sameWorldLand(worldAreaOfPlanar(land),joined!)).toBe(true);
  expect(joined).toHaveLength(1);
});

it('集合演算が成功を返しても、土地が違う答えを表示へ採用しない（異常な答えを注入）',()=>{
  const land:GeoMultiPolygon=[[box(170,0,180,20)],[box(-180,0,-170,20)]];
  const normal=joinDisplaySeams(land);
  expect(normal).toBeDefined();
  const wrong=worldAreaOfPlanar([[box(170,0,179,20)]]);
  expect(sameWorldLand(worldAreaOfPlanar(land),wrong)).toBe(false);
  const spy=vi.spyOn(operations,'normalizedWorldArea').mockReturnValue({ok:true,area:wrong});
  try { expect(joinDisplaySeams(land)).toBeUndefined(); } finally { spy.mockRestore(); }
});


it('経線に辺の無い大多数の普通の面では、世界面を作らずに返す',()=>{
  const spy=vi.spyOn(landOps,'joinableAreaOfPlanar');
  try {
    for(const land of [
      [[box(10,0,20,10)]],
      [[box(170,0,179.9999999,10)]],
      [[[{lon:179,lat:0},{lon:180,lat:5},{lon:179,lat:10}]]],
    ] as GeoMultiPolygon[]) expect(joinDisplaySeams(land)).toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(0);
    expect(joinDisplaySeams([[box(170,0,180,10)],[box(-180,0,-170,10)]])).toBeDefined();
    expect(spy).toHaveBeenCalledTimes(1);
  } finally {spy.mockRestore();}
});
