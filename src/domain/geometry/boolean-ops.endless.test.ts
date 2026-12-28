// 計算ライブラリの走査が終わらない組み合わせでも、座標の目盛りの整数で再計算して結果を返すこと（B510・B931・B932）。
// ライブラリの監視自体のテストは、戻らない呼び出しを止められる polygon-clipping/polygon-clipping.test.ts にある。
import { describe, expect, it } from 'vitest';

import { createCoordinate } from '../coordinate';
import { planarRingSignedAreaX2 } from '../geo/planar-area';
import { intersection, isOk, overlapIsBelowGrid, settledDifference, settledIntersection } from './boolean-ops';
import type { GeoMultiPolygon } from './types';

const face = (...at: readonly (readonly [number, number])[]): GeoMultiPolygon => [[at.map(([lon, lat]) => createCoordinate(lon, lat))]];
/** 穴の無い面の広さ（度の 2 乗）。 */
const areaOf = (mp: GeoMultiPolygon): number => mp.reduce((sum, [outer]) => sum + Math.abs(planarRingSignedAreaX2(outer!)) / 2, 0);

function settled(result: ReturnType<typeof settledIntersection>): GeoMultiPolygon {
  if (!isOk(result)) throw new Error('断られた');
  return result.result;
}

describe('走査が終わらない組', () => {
  it('角が 1 目盛りだけ入った幅 1 目盛りの針は、目盛りより細い重なりなので、重なりなしと答える', () => {
    const land = face([-47.1291474, 36.5405169], [-42.2896748, 36.8573346], [-42.5229148, 43.7062084], [-47.6425401, 43.5181772]);
    const needle = face([-42.5229149, 43.7062083], [-48.5997446, 43.5902342], [-48.5997445, 43.5902342]);
    for (const [a, b] of [[land, needle], [needle, land]] as const) {
      expect(isOk(intersection(a, b))).toBe(false);
      expect(settled(settledIntersection(a, b))).toEqual([]);
      expect(areaOf(settled(settledDifference(a, b)))).toBeCloseTo(areaOf(a), 5);
    }
  });

  it('ほぼ平行な辺を持つ大きな重なりは、引いた残りと足して元の広さになる', () => {
    const a = face([97, 54], [94, 50], [90, 47], [93, 47], [102, 44], [104, 40]);
    const b = face([103.1564804, 41.6870392], [94, 50], [93, 47]);
    expect(isOk(intersection(a, b))).toBe(false);
    const common = settled(settledIntersection(a, b));
    expect(areaOf(common)).toBeGreaterThan(1);
    expect(overlapIsBelowGrid(a, b, common)).toBe(false);
    expect(areaOf(settled(settledDifference(a, b))) + areaOf(common)).toBeCloseTo(areaOf(a), 5);
  });
});
