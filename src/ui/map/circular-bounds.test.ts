import { describe, expect, it } from 'vitest';
import type { WorldBounds } from '../../render';
import { coverWorldBounds } from './circular-bounds';

const box = (minLon: number, maxLon: number, minLat = -1, maxLat = 2): WorldBounds => ({minLon,maxLon,minLat,maxLat});

/** Independent exhaustive check: narrowest interval must start at an input's western edge.
 * Try each cut, and explicitly move every interval into its following 360° window. */
function oracle(parts: readonly WorldBounds[]): number {
  let best = 360;
  for (const {minLon: cut} of parts) {
    let end = cut;
    for (const p of parts) {
      const turns = Math.ceil((cut - p.minLon) / 360 - 1e-12);
      end = Math.max(end, p.maxLon + 360 * turns);
    }
    best = Math.min(best, end - cut);
  }
  return best;
}
function checkCoverage(parts: readonly WorldBounds[], actual: WorldBounds): void {
  const width = actual.maxLon - actual.minLon;
  expect(width).toBeCloseTo(oracle(parts), 6);
  expect(width).toBeLessThanOrEqual(360);
  if (width < 360 - 1e-7) for(const p of parts) {
    const turns = Math.ceil((actual.minLon-p.minLon)/360 - 1e-10);
    expect(p.minLon + turns * 360).toBeGreaterThanOrEqual(actual.minLon - 1e-7);
    expect(p.maxLon + turns * 360).toBeLessThanOrEqual(actual.maxLon + 1e-7);
  }
  expect(actual.minLat).toBe(Math.min(...parts.map(p=>p.minLat)));
  expect(actual.maxLat).toBe(Math.max(...parts.map(p=>p.maxLat)));
}

describe('B521: 経度の区間を同じ窓に収める',()=>{
  it('空と点、1つの連続した広い面は別々に扱う',()=>{
    expect(coverWorldBounds([])).toBeNull();
    expect(coverWorldBounds([box(721,721)])).toEqual(box(1,1));
    checkCoverage([box(-100,180)],coverWorldBounds([box(-100,180)])!);
    expect(coverWorldBounds([box(0,360,-90,-60),box(175,195,10,15)])).toEqual(box(-180,180,-90,15));
    expect(coverWorldBounds([box(-180,-60),box(-60,60),box(60,180)])).toEqual(box(-180,180));
  });
  it('同じ幅の最大空白が複数あっても入力順で変わらない',()=>{
    const parts=[box(0,0),box(140,140),box(220,220)];
    const actual=coverWorldBounds(parts)!;
    checkCoverage(parts,actual);
    expect(coverWorldBounds([...parts].reverse())).toEqual(actual);
  });
  it('小さい空白を格子の丸めで一周と決めない（格子にない既存座標）',()=>{
    const parts=[box(-180,0),box(0,179.99999998)];
    const actual=coverWorldBounds(parts)!;
    expect(actual.maxLon-actual.minLon).toBeLessThan(360);
    expect(actual.maxLon-actual.minLon).toBeCloseTo(359.99999998,8);
  });
  it('固定種の区間集合で総当たりとは独立に最小幅・全区間の包含・順序と周回の不変性を比較する',()=>{
    let seed=0x8b521123;
    const next = (): number => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
    for(let i=0;i<1500;i+=1){
      const count=1+next()%12;
      const parts=Array.from({length:count},(_,j)=>{
        const minLon=next()%360-180+(next()%5-2)*360+(i%2===0?0:(next()%1000)/10000);
        const width=next()%4===0?0:next()%(i%3===0?30:361)+(i%2===0?0:(next()%1000)/10000);
        return box(minLon,minLon+width,-j,j+1);
      });
      const actual=coverWorldBounds(parts)!;
      checkCoverage(parts,actual);
      expect(coverWorldBounds([...parts].reverse())).toEqual(actual);
      const shifted=parts.map((p,j)=>({...p,minLon:p.minLon+(j%3-1)*360,maxLon:p.maxLon+(j%3-1)*360}));
      const other=coverWorldBounds(shifted)!;
      checkCoverage(shifted,other);
      expect(other.maxLon-other.minLon).toBeCloseTo(actual.maxLon-actual.minLon,6);
    }
  });
});
