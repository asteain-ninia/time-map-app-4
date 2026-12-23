import { describe, expect, it } from 'vitest';
import { createCoordinate } from '../coordinate';
import { alignMultiPolygon } from '../geo/index';
import { countLongEdgesInMultiPolygon } from '../geo/long-edge';
import type { GeoMultiPolygon, GeoRing } from '../geometry/types';
import { netLonLatArea, sameLandAcrossSeam, subtractAcrossSeam } from './subtract-across-seam';
import { periodicUnion } from './periodic-union';

const ring = (west: number, south: number, east: number, north: number): GeoRing =>
  [[west,south],[east,south],[east,north],[west,north]].map(([x,y])=>createCoordinate(x!,y!));
const rect = (w: number,s: number,e: number,n: number): GeoMultiPolygon => [[ring(w,s,e,n)]];
const unioned = (areas: GeoMultiPolygon[], purpose: 'record' | 'calculation' = 'record') => {
  const got = periodicUnion(areas, areas.flat(3), purpose);
  if (got.kind !== 'ok') throw new Error(got.kind);
  return got.area;
};

describe('B260: 180度で切るのは計算のためだけ', () => {
  it('継ぎ目をまたぐ長方形の面積と外周を保ち、偽の境を残さない', () => {
    const a = rect(170,0,180,10), b = rect(-180,0,-170,10);
    const result = unioned([a,b]);
    expect(result).toHaveLength(1);
    expect(netLonLatArea(result)).toBe(200);
    const outer = result[0]![0]!;
    const length = outer.reduce((sum,p,i)=>{const q=outer[(i+1)%outer.length]!;return sum+Math.hypot(p.lon-q.lon,p.lat-q.lat);},0);
    expect(length).toBe(60);
    expect(sameLandAcrossSeam(result,rect(170,0,190,10))).toBe(true);
  });
  it('継ぎ目の両側に渡る穴を一緒に動かし、別々のくぼみにはしない', () => {
    const donut: GeoMultiPolygon = [[ring(160,0,200,30),ring(175,10,185,20)]];
    // 経度の覆いが一周するが、離れた小島なので切らずに戻せる。
    const other = [rect(-160,50,-40,60),rect(-40,50,80,60),rect(80,50,160,60)];
    for (const items of [[donut,...other],[...other,donut]]) {
      const got=unioned(items);
      expect(got.filter(p=>p.length===2)).toHaveLength(1);
      expect(netLonLatArea(got)).toBe(4300);
      expect(sameLandAcrossSeam(got,alignMultiPolygon([donut[0]!,...other.flat()]))).toBe(true);
    }
  });
  it('一周の帯は記録として拒否するが、引くための計算なら1周の面積を保つ', () => {
    const items=[rect(-180,-90,-60,-80),rect(-60,-90,60,-80),rect(60,-90,180,-80)];
    expect(periodicUnion(items,items.flat(3),'record').kind).toBe('unrepresentable');
    const calc=unioned(items,'calculation');
    expect(netLonLatArea(calc)).toBe(3600);
    // 親が継ぎ目をまたぐ。計算専用の切断面の境は差し引きで残らない。
    expect(subtractAcrossSeam(rect(175,-90,185,-80),calc,[]).kind).toBe('empty');
  });
  it('北極側でも一周の帯の扱いは南極側と同じ', () => {
    const items=[rect(-180,80,-60,90),rect(-60,80,60,90),rect(60,80,180,90)];
    const calc=unioned(items,'calculation');
    expect(netLonLatArea(calc)).toBe(3600);
    expect(subtractAcrossSeam(rect(-185,80,-175,90),calc,[]).kind).toBe('empty');
    expect(periodicUnion(items,items.flat(3),'record').kind).toBe('unrepresentable');
  });
  it('元の頂点のない180度ちょうどの辺を継ぎ目用の点で勝手に刻まない', () => {
    const result=periodicUnion([rect(-100,0,0,10),rect(0,0,80,10)],[],'record');
    expect(result.kind).toBe('ok');
    if(result.kind==='ok') {
      expect(result.area[0]![0]!).toHaveLength(4);
      expect(countLongEdgesInMultiPolygon(result.area)).toBe(2); // 後の結合の長い辺の検査で断る。
    }
  });
});

import { locatePointInMultiPolygon, POINT_LOCATION } from '../geometry/index';
import { commonLonFrame } from '../geo/index';
it.each([0, 0.2])('B260: 経度のずれ %s の格子の独立した面積・被覆と一致する', (slope) => {
  let rng = 88623;
  const rnd = () => ((rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0) / 4294967296);
  let accepted=0, wrapped=0, rejected=0;
  for (let i=0; i<100; i++) {
    const cells=Array.from({length:48},(_,n)=>({col:n%12,row:Math.floor(n/12),present:rnd()<0.35}));
    const items=cells.filter(c=>c.present).map(c=>rect(-180+c.col*30,-20+c.row*10,-150+c.col*30,-10+c.row*10).map(poly=>poly.map(r=>r.map(v=>createCoordinate(v.lon+slope*(v.lat+20),v.lat)))));
    const expectedArea=cells.filter(c=>c.present).length*300;
    const validate=(area:GeoMultiPolygon) => {
      const aligned=alignMultiPolygon(area,0);
      expect(netLonLatArea(aligned)).toBeCloseTo(expectedArea,5);
      for(const cell of cells) {
        const lat=-15+cell.row*10,lon=-165+cell.col*30+slope*(lat+20);
        const inside=[-360,0,360].some(turn=>locatePointInMultiPolygon(createCoordinate(lon+turn,lat),aligned)===POINT_LOCATION.Inside);
        expect(inside).toBe(cell.present);
      }
    };
    const calc=unioned(items,'calculation');
    // 計算専用の窓なら1周の帯を含めて必ず全セルを覆う。
    validate(calc);
    const a=periodicUnion(items,items.flat(3),'record'), b=periodicUnion([...items].reverse(),items.flat(3),'record');
    expect(a.kind).toBe(b.kind);
    if(a.kind==='ok'&&b.kind==='ok') {
      accepted++;
      if(commonLonFrame(items).wraps) wrapped++;
      validate(a.area);validate(b.area);
      expect(a.area).toEqual(b.area);
    } else rejected++;
  }
  expect(accepted).toBeGreaterThan(50);
  expect(wrapped).toBeGreaterThan(0);
  // 巻き付く連結成分などは不正な輪を記録しない。
  expect(accepted+rejected).toBe(100);
});
