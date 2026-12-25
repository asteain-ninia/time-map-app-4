// geo ドメインにおける日付変更線を扱うリングのテスト用 fast-check 生成器である（U05、R7）。
//
// 境界ケースを一貫して生成し、日付変更線のプロパティテストや別の部分のプロパティテストで再
// 利用するため、ここだけで定義する（技術方針 R7）。境界ケースとは、日付変更線をまたぐリング、
// 複数回周回するリング、代表区間の境界上の頂点、および極端なずれを含む値である。
// 各生成器は、座標をリテラルではなく実際の `createCoordinate` ファクトリ経由で作成する
// （教訓 5.39）。
//
// 名前の衝突を避けるため、U04 の測地計算用生成器 `./arbitraries` とは別のファイルに置いている。
// これにより、日付変更線をまたぐ形状、複数回周回する形状、境界値ちょうどの形状を、
// 検証対象の日付変更線モデルの近くに配置している。
//
// devDependency である fast-check をインポートする。このファイルは *.test.ts ファイルからのみ
// 使用し、本番コードからは使用しない。

import fc from 'fast-check';

import { createCoordinate, type WorldCoordinate } from '../coordinate';

/** 正距円筒図法の有効範囲 [-90, 90] にある緯度を生成する。折り返しは行わない。 */
export function seamLatArb(): fc.Arbitrary<number> {
  return fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true });
}

/**
 * [-180, +180) に収まる代表経度を生成する。往復変換や境界のプロパティが偶然ではなく頻繁に
 * 検証されるよう、区間の境界値に重みを付けている。
 */
export function representativeLonArb(): fc.Arbitrary<number> {
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc.double({ min: -180, max: 179.999999, noNaN: true, noDefaultInfinity: true }),
    },
    { weight: 1, arbitrary: fc.constantFrom(-180, -179.999999, -90, 0, 90, 179.999999) },
  );
}

/**
 * 連続した経度を生成する。範囲外の値、極端な複数周回のずれ（±1e6）、および周期の境界値ちょうど
 * （±180、±360、±540）を含む。これにより、無限ループや NaN、Infinity を起こしてはならない病的な
 * 入力に対する正規化をテストする（病的入力の落とし穴）。
 */
export function continuousLonArb(): fc.Arbitrary<number> {
  return fc.oneof(
    {
      weight: 3,
      arbitrary: fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
    },
    { weight: 1, arbitrary: fc.constantFrom(-540, -450, -360, -180, 0, 180, 360, 540) },
  );
}

/** 経度が [-180, 180) に収まり、緯度が有効範囲内にある代表座標を生成する。 */
export function representativeCoordinateArb(): fc.Arbitrary<WorldCoordinate> {
  return fc
    .tuple(representativeLonArb(), seamLatArb())
    .map(([lon, lat]) => createCoordinate(lon, lat));
}

/** 代表座標からなる通常のリングを生成する。頂点数は 2 から 12 である。 */
export function representativeRingArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  return fc.array(representativeCoordinateArb(), { minLength: 2, maxLength: 12 });
}

/**
 * 意図的に日付変更線をまたぐリングを生成する。経度を +180 付近の東端帯と -180 付近の西端帯の間で
 * 行き来させることで、経度を連続した値に直す前の隣接頂点間の差が 180° を超えるようにする。
 */
export function seamCrossingRingArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  const eastLon = fc.double({ min: 150, max: 179.999, noNaN: true, noDefaultInfinity: true });
  const westLon = fc.double({ min: -179.999, max: -150, noNaN: true, noDefaultInfinity: true });
  const eastVertex = fc.tuple(eastLon, seamLatArb()).map(([lon, lat]) => createCoordinate(lon, lat));
  const westVertex = fc.tuple(westLon, seamLatArb()).map(([lon, lat]) => createCoordinate(lon, lat));
  // 東側と西側の組を交互に並べ、少なくとも 1 回は日付変更線をまたぐようにする。
  return fc
    .array(fc.tuple(eastVertex, westVertex), { minLength: 1, maxLength: 6 })
    .map((pairs) => pairs.flatMap(([e, w]) => [e, w]));
}

/**
 * 一方向に進み続けるリングを生成する。頂点数と step が大きい組では世界を何周もする。
 * 単調増加する連続した座標列を作成し、
 * 範囲 [-180, 180) に収めて代表形式に変換する。これにより、保存データとして正当な
 * リングでありながら、経度を連続した値に直す処理で周回数を復元する必要がある入力となる。
 */
export function multiWindRingArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  // step を [30, 170] にすることで、隣り合う頂点の連続した経度の差を 180° 未満に保つ。
  // 頂点数と step が大きい組では世界を 2 周以上する（最小の 6 点・30° では 1 周に満たない）。
  const stepArb = fc.double({ min: 30, max: 170, noNaN: true, noDefaultInfinity: true });
  return fc
    .tuple(stepArb, fc.integer({ min: 6, max: 30 }), seamLatArb())
    .map(([step, count, lat]) => {
      const out: WorldCoordinate[] = [];
      for (let i = 0; i < count; i++) {
        const continuous = i * step;
        const rep = (((continuous + 180) % 360) + 360) % 360 - 180;
        out.push(createCoordinate(rep, lat));
      }
      return out;
    });
}

/**
 * 日付変更線のテストで重要となる 3 種類のリング形状を合わせた生成器である。
 * 通常のリング、日付変更線をまたぐリング、および複数回周回するリングを含む。
 * 各プロパティをこれら 3 種類すべてに対して検証するため、再利用する。
 */
export function anyRingArb(): fc.Arbitrary<readonly WorldCoordinate[]> {
  return fc.oneof(representativeRingArb(), seamCrossingRingArb(), multiWindRingArb());
}
