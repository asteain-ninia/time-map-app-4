// B463, Q17: actual raw kernel output captured in a separate, instrumented
// checkout of Q12#172 (0a170372), using the Q11 three-snap material and the
// accumulating resolution callback. These are fixed observations, not an
// alternative polygon-clipping entry point. No product runtime is changed.
import { describe, expect, it } from 'vitest';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { asFeatureId } from '../ids';
import { detectTerminalOverlaps } from '../spatial/index';
import { areasMatchWithinRounding, netLonLatArea, commonPartsAcrossSeam, landWithinRoundingOf, subtractAcrossSeam } from '../promotion/subtract-across-seam';
import { checkMultiPolygonInvariants, difference, intersection, union, EMPTY_MULTI_POLYGON, isOk, QUANTIZE_SCALE, type GeoMultiPolygon } from './index';
import { isOnQuantizeGrid, quantizeMultiPolygon } from './quantize';

type Pair = readonly [number, number];
type Pairs = readonly (readonly (readonly Pair[])[])[];
const geometry = (p: Pairs): GeoMultiPolygon => p.map(poly => poly.map(r => r.map(([x,y]) => createCoordinate(x,y))));
const materials = [
  { mask: 0,
    subject: [[[[-20,10],[-10,10],[-10,15]]],[[[-10,15],[-6.4516129,16.7741935],[-10,20]]],[[[-10,20],[-6.3157895,16.8421053],[-4.2105263,15.037594],[4,8]]]],
    clip: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-6.3157895,16.8421053]]]],
    raw: [[[[-20,10],[-10,10],[-10,15]]],[[[-10,15],[-6.4516129,16.7741935],[-10,20]]],[[[-6.3157895,16.8421053],[-4.2105263117841005,15.037593981529229],[4,8],[-4.2105263,15.037594]]]],
    quantized: [[[[-20,10],[-10,10],[-10,15]]],[[[-10,15],[-6.4516129,16.7741935],[-10,20]]],[[[-6.3157895,16.8421053],[-4.2105263,15.037594],[4,8],[-4.2105263,15.037594]]]],
  },
  { mask: 4,
    subject: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-4.2105263,15.037594]]]],
    clip: [[[[-10,10],[0,10],[0,10.9090909],[-6.4516129,16.7741935],[-10,20],[-10,15]]],[[[-10,20],[-6.3157895,16.8421053],[0,11.4285714],[4,8]]]],
    raw: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-4.2105263117841005,15.037593981529229],[-6.3157895,16.8421053]],[[-10,20],[-4.2105263,15.037594],[-2.105263149588673,13.233082699647433],[-4.2105263117841005,15.037593981529229]]]],
    quantized: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-4.2105263,15.037594],[-6.3157895,16.8421053]],[[-10,20],[-4.2105263,15.037594],[-2.1052631,13.2330827],[-4.2105263,15.037594]]]],
  },
  { mask: 6,
    subject: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-4.2105263,15.037594]]]],
    clip: [[[[-10,10],[0,10],[0,10.9090909],[-6.4516129,16.7741935],[-10,20],[-10,15]]],[[[-10,20],[-6.3157895,16.8421053],[-4.2105263,15.037594],[0,11.4285714],[4,8]]]],
    raw: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-2.1052631357163376,13.23308268775686]]],[[[-10,20],[-6.3157895,16.8421053],[-4.2105263,15.037594]]]],
    quantized: [[[[-10,20],[-6.4516129,16.7741935],[0,10.9090909],[12,0],[12,8],[4,8],[0,11.4285714],[-2.1052631,13.2330827]]],[[[-10,20],[-6.3157895,16.8421053],[-4.2105263,15.037594]]]],
  },
] as const;

function key(p: WorldCoordinate): string {
  return JSON.stringify([p.lon, p.lat]);
}
function gridOptions(point: WorldCoordinate): WorldCoordinate[] {
  if (isOnQuantizeGrid(point)) return [point];
  const cells = (x: number) => [...new Set([Math.floor(x*QUANTIZE_SCALE), Math.ceil(x*QUANTIZE_SCALE)])];
  return cells(point.lon).flatMap(x => cells(point.lat).map(y => createCoordinate(x/QUANTIZE_SCALE,y/QUANTIZE_SCALE)));
}
function candidates(raw: GeoMultiPolygon): GeoMultiPolygon[] {
  const points = [...new Map(raw.flatMap(poly => poly.flatMap(r => r.map(p => [key(p),p] as const)))).values()]
    .filter(p => !isOnQuantizeGrid(p));
  const choices = points.map(gridOptions);
  const count = choices.reduce((a,b) => a*b.length,1);
  if (count > 256) return [];
  const mapped = new Map<string,WorldCoordinate>();
  const output: GeoMultiPolygon[] = [];
  const walk = (i: number) => {
    if (i === points.length) {
      output.push(raw.map(poly => poly.map(r => r.map(p=>mapped.get(key(p))??p))));
      return;
    }
    for(const p of choices[i]!) {
      mapped.set(key(points[i]!),p);
      walk(i+1);
    }
  };
  walk(0);
  return output;
}
function perimeter(mp: GeoMultiPolygon): number {
  return mp.reduce((sum,poly)=>sum+poly.reduce((sub,r)=>sub+r.reduce((s,p,i)=>{
    const q=r[(i+1)%r.length]!;
    return s+Math.hypot(p.lon-q.lon,p.lat-q.lat);
  },0),0),0);
}
function ringArea2(mp: GeoMultiPolygon): bigint {
  return mp.reduce((sum,poly)=>sum+poly.reduce((sub,r,i)=>{
    const a=r.reduce((s,p,j)=>{
      const q=r[(j+1)%r.length]!;
      return s+BigInt(Math.round(p.lon*QUANTIZE_SCALE))*BigInt(Math.round(q.lat*QUANTIZE_SCALE))
        -BigInt(Math.round(p.lat*QUANTIZE_SCALE))*BigInt(Math.round(q.lon*QUANTIZE_SCALE));
    },0n);
    return sub+(i===0?1n:-1n)*(a<0n?-a:a);
  },0n),0n);
}

describe('B463: 生の交点だけを隣の格子へ選び直す設計の反証', () => {
  it.each(materials)('mask $mask: 面積だけでは選び直しを許可できない', material => {
    const subject = geometry(material.subject);
    const clip = geometry(material.clip);
    const raw = geometry(material.raw);
    const rounded = geometry(material.quantized);
    expect(quantizeMultiPolygon(raw)).toEqual(rounded);
    expect(checkMultiPolygonInvariants(rounded).length).toBeGreaterThan(0);
    expect(isOk(difference(subject, clip))).toBe(false);
    const normalized = union(subject, EMPTY_MULTI_POLYGON);
    const common = commonPartsAcrossSeam(subject, clip);
    const normalizedClip = union(clip, EMPTY_MULTI_POLYGON);
    expect(isOk(normalized)).toBe(true);
    expect(common).toBeDefined();
    expect(isOk(normalizedClip)).toBe(true);
    if (!isOk(normalized) || common === undefined || !isOk(normalizedClip)) {
      throw new Error('area oracle rejected');
    }
    const area = netLonLatArea(normalized.result) - common.reduce((s, p) => s + netLonLatArea(p), 0);
    const perimeterDeg = perimeter(normalized.result) + perimeter(clip);
    const clipRegular = normalizedClip.result;
    const all = candidates(raw);
    const valid = all.filter(p => checkMultiPolygonInvariants(p).length === 0);
    const noOverlap = valid.filter(p => checkMultiPolygonInvariants([...p, ...clipRegular]).length === 0);
    const areaOk = valid.filter(p => areasMatchWithinRounding(area, netLonLatArea(p), perimeterDeg));
    // All valid-looking alternatives pass the current coarse whole-area
    // accounting, yet NONE is disjoint from the normalized priority.
    const counts = material.mask === 4 ? [16, 0, 0, 0] : [4, 3, 3, 0];
    expect([all.length, valid.length, areaOk.length, noOverlap.length]).toEqual(counts);
    expect(checkMultiPolygonInvariants(clip).map(v => v.kind)).toEqual(material.mask === 0 ? [] : ['self-intersection']);

    // Three distinct policies, deliberately not production:
    // 0 remove the exactly retraced outer; 4 remove the exactly retraced hole;
    // 6 normalize the overlapping positive components by union.
    const alternate: GeoMultiPolygon[] = [];
    if (material.mask === 0) {
      expect(ringArea2([rounded[2]!])).toBe(0n);
      expect(netLonLatArea([raw[2]!])).toBeGreaterThan(0);
      expect(ringArea2([subject[2]!])).toBeGreaterThan(0n);
      alternate.push(rounded.slice(0, 2));
    } else if (material.mask === 4) {
      expect(ringArea2([[rounded[0]![1]!]])).toBe(0n);
      expect(netLonLatArea([[raw[0]![1]!]])).toBeGreaterThan(0);
      alternate.push([[rounded[0]![0]!]]);
    } else {
      expect(ringArea2([rounded[1]!])).toBe(2255639n);
      for (const p of [rounded, ...all]) {
        const repaired = union(p, EMPTY_MULTI_POLYGON);
        if (isOk(repaired)) alternate.push(repaired.result);
      }
    }
    expect(alternate).toHaveLength(material.mask === 6 ? 5 : 1);
    for (const shape of alternate) {
      expect(checkMultiPolygonInvariants(shape)).toEqual([]);
      expect(areasMatchWithinRounding(area, netLonLatArea(shape), perimeterDeg)).toBe(true);
      expect(landWithinRoundingOf(shape, subject)).toBe(true);
      const commonAfter = intersection(shape, clipRegular);
      expect(isOk(commonAfter)).toBe(true);
      if (!isOk(commonAfter)) throw new Error('intersection rejected');
      if (material.mask === 6) {
        // The union is individually valid and passes the area check, but a
        // positive intersection persists. Do not pretend it is no overlap.
        expect(netLonLatArea(commonAfter.result)).toBeGreaterThan(0);
        expect(checkMultiPolygonInvariants([...shape, ...clipRegular])).toContainEqual(
          expect.objectContaining({ kind: 'overlapping-pieces' }),
        );
      } else {
        expect(commonAfter.result).toEqual([]);
        expect(checkMultiPolygonInvariants([...shape, ...clipRegular])).toEqual([]);
      }
    }
  });

  it('大きな面積の許容差を使っても実在する小面の全面重複を見失わない', () => {
    const tiny = geometry([[[
      [-10, 20], [-6.3157895, 16.8421053], [-4.2105263, 15.037594],
    ]]]);
    const large = geometry([[[[10, 10], [30, 10], [30, 30], [10, 30]]]]);
    expect(ringArea2(tiny)).toBe(2255639n);
    expect(checkMultiPolygonInvariants(tiny)).toEqual([]);
    // Whole-area tolerance alone also accepts losing the entire tiny piece,
    // despite its strictly positive integer-grid area.
    expect(areasMatchWithinRounding(netLonLatArea([...large, ...tiny]), netLonLatArea(large), perimeter(large))).toBe(true);
    expect(detectTerminalOverlaps([
      { id: asFeatureId('tiny-a'), shape: tiny }, { id: asFeatureId('tiny-b'), shape: tiny },
    ])).toHaveLength(1);
    const shared = intersection(tiny, tiny);
    expect(isOk(shared)).toBe(true);
    if (!isOk(shared)) throw new Error('intersection refused');
    expect(ringArea2(shared.result)).toBe(2255639n);
    expect(subtractAcrossSeam(tiny, tiny, []).kind).toBe('empty');
    const distant = subtractAcrossSeam(tiny, large, []);
    expect(distant.kind).toBe('ok');
    if (distant.kind !== 'ok') throw new Error('distant trim refused');
    expect(ringArea2(distant.shape)).toBe(2255639n);
    const mixed = subtractAcrossSeam([...large, ...tiny], tiny, []);
    expect(mixed.kind).toBe('ok');
    if (mixed.kind !== 'ok') throw new Error('mixed trim refused');
    expect(ringArea2(mixed.shape)).toBe(ringArea2(large));
  });
});
