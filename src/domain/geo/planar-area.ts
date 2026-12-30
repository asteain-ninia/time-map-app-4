// 地図の座標の上での、輪の面積（度の 2 乗）。惑星の上の面積ではない。輪の向き・入れ子の
// 大小・つぶれた輪の判定と、集合演算の検算に使う。画面に出す面積は ./geodesy を使う。
//
// 同じ計算をほかに書かない。同じ名前の定義は ESLint が止める（名前の一覧は
// scripts/test-lesson-rules.mjs）。

import type { WorldCoordinate } from '../coordinate';

/** 符号付きの面積の 2 倍（度の 2 乗）。正なら反時計回り。欠けた頂点は飛ばす。 */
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

/** 同じものを、座標の格子の整数で求める。積が倍精度に収まらないので、BigInt を使う。 */
export function cellRingSignedAreaX2(cells: readonly WorldCoordinate[]): bigint {
  return cells.reduce((sum, p, i) => {
    const q = cells[(i + 1) % cells.length]!;
    return sum + BigInt(p.lon) * BigInt(q.lat) - BigInt(q.lon) * BigInt(p.lat);
  }, 0n);
}
