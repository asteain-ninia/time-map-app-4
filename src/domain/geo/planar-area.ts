// 地図の座標、すなわち経度・緯度の平面上で、靴紐公式によりリングの面積を求める。
// 単位は度の 2 乗であり、惑星上の面積ではない。
//
// 集合演算の丸めの検算、リングの入れ子を決める面積の大小比較、リングの向き、
// およびつぶれたリングの判定に使う。技術方針 §2.9「地図の座標の上で測る量」を参照。
// 画面に表示する面積や断片の大小は惑星上で測るため、./geodesy の関数を使う。
//
// ここだけで定義し、他所にコピーしない。教訓 5.44 に従い、同名の別定義は ESLint が止める。
// 対象名の一覧は scripts/test-lesson-rules.mjs にある。足す順は先頭の辺から、
// 最後の頂点と先頭の頂点を結ぶ辺までとする。絶対値や半分を掛ける処理は呼び出し側で行う。

import type { WorldCoordinate } from '../coordinate';

/**
 * リングの符号付き面積の 2 倍を度の 2 乗で返す。正の値は反時計回りを表し、内側が辺の左側にある。
 * 負の値は時計回りを表す。欠けた頂点は飛ばす。
 */
export function planarRingSignedAreaX2(ring: readonly WorldCoordinate[]): number {
  const n = ring.length;
  let acc = 0;
  for (let i = 0; i < n; i += 1) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    if (p === undefined || q === undefined) continue;
    acc += p.lon * q.lat - q.lon * p.lat;
  }
  return acc;
}

/**
 * 座標の目盛りの整数で書いたリングの、符号付き面積の 2 倍。目盛りの積は倍精度で正確に表せる大きさを超えるので BigInt で足し、
 * 端数を出さない。
 */
export function cellRingSignedAreaX2(cells: readonly WorldCoordinate[]): bigint {
  return cells.reduce((sum, p, i) => {
    const q = cells[(i + 1) % cells.length]!;
    return sum + BigInt(p.lon) * BigInt(q.lat) - BigInt(q.lon) * BigInt(p.lat);
  }, 0n);
}
