// 単体の確かめ: 2 つの面の土地が、1 目盛りの違いも無く同じか（経度の継ぎ目をまたいで比べる）。
//
// 本体は使わない。集合演算の結果は辺と辺の交点を座標の目盛りへ丸めるので、作り替えの前後をこれで比べると、土地の
// 変わらない形まで断る（B641）。本体の土地の比べは `promotion/subtract-across-seam.ts` の `sameLandAcrossSeam` と
// `landWithinRoundingOf`。

import { alignMultiPolygon, referenceLonForPair, replicateAcrossSeam } from '../geo/index';
import { difference, isOk } from '../geometry/boolean-ops';
import { isMultiPolygonEmpty, type GeoMultiPolygon } from '../geometry/types';

/**
 * Two areas are equal within tolerance iff BOTH directional differences vanish:
 * (a \ b) is empty (no overflow) AND (b \ a) is empty (no gap). Emptiness is
 * decided through U06's difference + its quantization tolerance, so float
 * micro-slivers do not register as a violation (R2, 技術方針 注意点). A union /
 * difference rejection is treated as "not equal" (the defense layer refused the
 * shape, which is itself a failure to confirm equality).
 */
export function areasEqualWithinTolerance(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  return directionalDiffEmpty(a, b) && directionalDiffEmpty(b, a);
}

/** True iff (a \ b) reduces to the empty multi-polygon under U06 tolerance. */
function directionalDiffEmpty(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  // 同じ周へ揃え、`b` は ±360 の写しで引く（B108）。整列は基準 ±180 の窓の片側にしか置かないので、
  // 幅いっぱいの面と継ぎ目にかかる子の和では、片側の半分が 1 周ずれて「等しくない」に見える。
  const ref = referenceLonForPair(a, b);
  const subject = alignMultiPolygon(a, ref);
  const diff = difference(subject, replicateAcrossSeam(alignMultiPolygon(b, ref), subject));
  return isOk(diff) && isMultiPolygonEmpty(diff.result);
}
