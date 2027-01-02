// B454: 遠い頂点を省いた形でも、引き算の結果の種類と残る面積が元の形と同じこと。乱数では断られる形を
// 作れていない（subtract-across-seam.diff-refused.test.ts）ので、ここで比べているのは引ける形だけ。
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { fcSeed } from '../../test-setup';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import type { GeoMultiPolygon } from '../geometry/index';
import { subtractAcrossSeam } from './subtract-across-seam';
import { simplifyClipForTrial } from './trial-clip';

/** 中心のまわりに並べた、交わらない輪。半径がばらつくので、凹みも細い突起もできる。 */
const ring = (lon: number, lat: number, radii: readonly number[], stretch: number): WorldCoordinate[] =>
  radii.map((r, i) => {
    const angle = (2 * Math.PI * i) / radii.length;
    return createCoordinate(lon + Math.cos(angle) * r * stretch, lat + Math.sin(angle) * r);
  });

const clipArb = fc.record({
  lon: fc.constantFrom(0, 100, 175, -178), lat: fc.double({ min: -20, max: 20, noNaN: true }),
  radii: fc.array(fc.double({ min: 0.5, max: 20, noNaN: true }), { minLength: 8, maxLength: 40 }),
  stretch: fc.double({ min: 1, max: 3, noNaN: true }),
});
/** 引かれる側は、引く側より小さい。中心を引く側の範囲の中に置く。 */
const subjectArb = fc.record({
  east: fc.double({ min: -50, max: 50, noNaN: true }), north: fc.double({ min: -20, max: 20, noNaN: true }),
  radii: fc.array(fc.double({ min: 0.2, max: 4, noNaN: true }), { minLength: 3, maxLength: 8 }),
  onCorner: fc.boolean(), corner: fc.nat(),
});

/** 引いた結果の種類と、残った土地の面積。 */
function subtracted(subject: GeoMultiPolygon, clip: GeoMultiPolygon): { kind: string; area: number } {
  const result = subtractAcrossSeam(subject, clip, []);
  return { kind: result.kind, area: result.kind === 'ok' ? result.area : 0 };
}

describe('試し引きで、引く側の遠い頂点を省く（B454）', () => {
  it('省いた形でも、結果の種類と残る面積が元の形と同じ（性質）', () => {
    let simplified = 0;
    fc.assert(
      fc.property(clipArb, subjectArb, (c, s) => {
        const outer = ring(c.lon, c.lat, c.radii, c.stretch);
        // 半分は、引く側の角に引かれる側の最初の角を重ねる（隣どうしが角を共有する形）。
        const at = outer[s.corner % outer.length]!;
        const face = ring(c.lon + s.east, c.lat + s.north, s.radii, 1);
        const shift = { lon: at.lon - face[0]!.lon, lat: at.lat - face[0]!.lat };
        const subject: GeoMultiPolygon = [[s.onCorner
          ? face.map((p) => createCoordinate(p.lon + shift.lon, p.lat + shift.lat)) : face]];
        const clip: GeoMultiPolygon = [[outer]];
        const short = simplifyClipForTrial(subject, clip);
        if (short === undefined) return;
        simplified += 1;
        expect(short[0]![0]!.length).toBeLessThan(outer.length);
        const before = subtracted(subject, clip);
        const after = subtracted(subject, short);
        expect(after.kind).toBe(before.kind);
        expect(Math.abs(after.area - before.area)).toBeLessThan(1e-3);
      }),
      { numRuns: 3000, seed: fcSeed(454) },
    );
    expect(simplified).toBeGreaterThan(1000);
  });

  it('離れた続きは両端だけを残し、置き換えた辺がほかの辺と交わるときは省かない', () => {
    const p = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
    const subject: GeoMultiPolygon = [[[p(20, 6), p(22, 6), p(22, 8), p(20, 8)]]];
    const farWest = [p(10, 10), p(0, 20), p(0, -10), p(10, 0)];
    const plain: GeoMultiPolygon = [[[p(30, 10), ...farWest, p(30, 0), p(30, 4), p(30, 5)]]];
    expect(simplifyClipForTrial(subject, plain)).toEqual([[[p(10, 10), p(10, 0), p(30, 0), p(30, 10)]]]);
    // 東から入る切れ込みの先 (9, 4.5) が、(10, 10) と (10, 0) を結ぶ辺を越える。
    const notched: GeoMultiPolygon = [[[p(30, 10), ...farWest, p(30, 0), p(30, 4), p(9, 4.5), p(30, 5)]]];
    expect(simplifyClipForTrial(subject, notched)).toBeUndefined();
    const near: GeoMultiPolygon = [[ring(21, 7, [1, 1, 1, 1, 1, 1, 1, 1], 1)]];
    expect(simplifyClipForTrial([[ring(21, 7, [9, 9, 9, 9], 1)]], near)).toBeUndefined();
  });
});
