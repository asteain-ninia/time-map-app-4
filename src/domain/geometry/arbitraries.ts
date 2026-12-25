// ドメイン層（geometry）: U06 の集合演算および不変条件のプロパティテスト（R7）で使う fast-check
// ジェネレーター。1 か所で定義して各プロパティテストから再利用することで、つぶれた形状、
// 複数パーツの形状、境界の形状を一貫して生成する。座標は本物の `createCoordinate` ファクトリー
// 経由で作る（教訓 5.39）。
//
// devDependency の fast-check をインポートしているため、`*.test.ts` からのみ利用する。

import fc from 'fast-check';

import { createCoordinate } from '../coordinate';
import type { GeoMultiPolygon, GeoRing } from './types';

/**
 * 起点の座標と幅・高さで決まる、軸に平行な長方形のリング。常に単純で反時計回り（CCW）である。
 * 確実に有効な入力を与えることで、ランダムなリングの大半がつぶれた形状になってテストの入力が
 * 不足するのを防ぎ、「ok の結果は常に有効である」ことをプロパティで検証できるようにする。
 */
export function rectRingArb(): fc.Arbitrary<GeoRing> {
  return fc
    .tuple(
      fc.double({ min: -160, max: 0, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: -80, max: 0, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 1, max: 80, noNaN: true, noDefaultInfinity: true }),
      fc.double({ min: 1, max: 80, noNaN: true, noDefaultInfinity: true }),
    )
    .map(([x, y, w, h]) => rect(x, y, w, h));
}

/**
 * 軸に平行で反時計回り（CCW）の長方形のリングを作る。開いた配列であり、先頭の頂点は末尾に繰り
 * 返さない。
 */
export function rect(x: number, y: number, w: number, h: number): GeoRing {
  return [
    createCoordinate(x, y),
    createCoordinate(x + w, y),
    createCoordinate(x + w, y + h),
    createCoordinate(x, y + h),
  ];
}

/** 1 つの長方形からなるマルチポリゴン。外周が 1 つだけで、穴はない。 */
export function rectMultiPolygonArb(): fc.Arbitrary<GeoMultiPolygon> {
  return rectRingArb().map((ring) => [[ring]]);
}
