// U04 測地プロパティテストで共有する fast-check ジェネレーター（技術方針 R7）。
//
// 日付変更線、扁平率 0 の球のケース、基本範囲外の値を一貫して生成するため、ここだけで作成し、
// すべての geo プロパティテストから再利用する。仕様 §4.6 に従い、年や時刻のジェネレーターは
// 置かない。U04 は時間に依存しないため、生成するのは経度、緯度、赤道長、扁平率、
// 頂点リストだけである。座標はリテラルではなく実際の createCoordinate ファクトリで生成する
// （教訓 5.39）。
//
// devDependency の fast-check をインポートする。*.test.ts ファイルからのみ使用する。

import fc from 'fast-check';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createGeoParams, type GeoParams } from './geo-params';

/**
 * 日付変更線での折り返し処理を検証するため、基本範囲 [-180, 180) をあえて超える経度のスカラー値
 * （仕様 §4.6。±540 などの値を含む）。
 */
export function lonArb(): fc.Arbitrary<number> {
  return fc.double({ min: -540, max: 540, noNaN: true, noDefaultInfinity: true });
}

/** 有効な [-90, 90] の範囲内の緯度。 */
export function latArb(): fc.Arbitrary<number> {
  return fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true });
}

export function coordinateArb(): fc.Arbitrary<WorldCoordinate> {
  return fc.tuple(lonArb(), latArb()).map(([lon, lat]) => createCoordinate(lon, lat));
}

/** 正の値で現実的な規模に収めた赤道長。 */
export function equatorKmArb(): fc.Arbitrary<number> {
  return fc.double({ min: 1, max: 1_000_000, noNaN: true, noDefaultInfinity: true });
}

/**
 * [0, 0.1] の範囲の扁平率。「扁平率 0 なら球の計算に一致する」性質を検証するため、f = 0 の球のケースを必ず
 * 含める。
 */
export function flatteningArb(): fc.Arbitrary<number> {
  return fc.oneof(
    fc.constant(0),
    fc.double({ min: 0, max: 0.1, noNaN: true, noDefaultInfinity: true }),
  );
}

export function geoParamsArb(): fc.Arbitrary<GeoParams> {
  return fc
    .tuple(equatorKmArb(), flatteningArb())
    .map(([equatorKm, flattening]) => createGeoParams(equatorKm, flattening));
}

/** 順序付きの座標リスト。線の長さのプロパティテストに使う。 */
export function pointsArb(
  options: { minLength?: number; maxLength?: number } = {},
): fc.Arbitrary<readonly WorldCoordinate[]> {
  return fc.array(coordinateArb(), {
    minLength: options.minLength ?? 0,
    maxLength: options.maxLength ?? 8,
  });
}

/** 1 つのリングを構成する頂点リスト。つぶれていないポリゴンになるよう 3 点以上とする。 */
export function ringVerticesArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  return fc.array(coordinateArb(), { minLength: 3, maxLength: 8 });
}
