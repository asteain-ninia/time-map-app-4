// 座標の変換のプロパティテストで使う、fast-check の生成器。極端な経度・上限と下限のズーム・大きさ 0
// の表示領域なども作る。

import fc from 'fast-check';

import type { Camera, Viewport } from './camera';
import type { ScreenPoint, WorldPoint } from './vtransform';

/** ズーム（1 度あたりの CSS px）。世界全体から都市までの範囲。 */
export function zoomArb(): fc.Arbitrary<number> {
  return fc.double({ min: 0.05, max: 5000, noNaN: true, noDefaultInfinity: true });
}

/** ±180° を超えて何周もし得る連続した経度。 */
export function continuousLonArb(): fc.Arbitrary<number> {
  return fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true });
}

/** 世界の範囲（-90° 〜 +90°）内の緯度。 */
export function latArb(): fc.Arbitrary<number> {
  return fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true });
}

export function cameraArb(): fc.Arbitrary<Camera> {
  return fc.record({
    zoom: zoomArb(),
    centerLon: continuousLonArb(),
    centerLat: latArb(),
  });
}

/** つぶれていない表示領域。正の CSS サイズと、HiDPI を含む妥当な dpr を持つ。 */
export function viewportArb(): fc.Arbitrary<Viewport> {
  return fc.record({
    widthCss: fc.double({ min: 1, max: 8000, noNaN: true, noDefaultInfinity: true }),
    heightCss: fc.double({ min: 1, max: 8000, noNaN: true, noDefaultInfinity: true }),
    devicePixelRatio: fc.constantFrom(1, 1.25, 1.5, 2, 3),
  });
}

export function worldPointArb(): fc.Arbitrary<WorldPoint> {
  return fc.record({ lon: continuousLonArb(), lat: latArb() });
}

/** 指定した表示領域の内部にある画面座標。 */
export function screenPointInArb(viewport: Viewport): fc.Arbitrary<ScreenPoint> {
  return fc.record({
    x: fc.double({ min: 0, max: viewport.widthCss, noNaN: true, noDefaultInfinity: true }),
    y: fc.double({ min: 0, max: viewport.heightCss, noNaN: true, noDefaultInfinity: true }),
  });
}
