// 地図の座標（経度・緯度の平面）の上の、輪の面積（靴紐公式）。度の 2 乗で、惑星の上の面積ではない。
//
// 集合演算の丸めの検算・輪の入れ子を決める面積の大小・輪の向き・つぶれた輪の判定に使う
// （技術方針 §2.9「地図の座標の上で測る量」）。画面に出す面積や片の大小は惑星の上で測るので、
// ./geodesy の関数を使う。
//
// ここで固定し、ほかで写さない（教訓 5.44。同じ名前の別定義は ESLint が止める。名前の一覧は
// scripts/test-lesson-rules.mjs）。足す順は先頭の辺から、最後の頂点→先頭の辺まで。絶対値や半分は
// 呼び出し側で掛ける。

import type { WorldCoordinate } from '../coordinate';

/**
 * 輪の符号つきの面積の 2 倍（度の 2 乗）。正は反時計回り（内側が辺の左）、負は時計回り。
 * 欠けた頂点は飛ばす。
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
