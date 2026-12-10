// その年の実効の上位領域（B191。所有者の答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。
// 錨は増やさない」）。
//
// **決まり**: 地物の記録の `parentId` が P を指すとき、その年の断面に P が居れば P の下位領域、居なければ
// その年は最上位と読む。年の断面の上位領域を読む所は、全部この 1 本を通す（教訓 §5.44: 同じ判定の写しを
// 作らない）。森（`forest.ts`）の親子・根・先祖へのたどり、深さ（`depth.ts`）、自動配色の層、作図の
// 「描いた形を含む面」、所属変更の予告がここを呼ぶ。
//
// **書く所はこれを使わない**（計画の D8）。分割・穴あけの新しい片、改名などで記録を書くときは、生の
// `parentId` を写し続ける。ここの答え（居ない）を記録へ書き戻すと、自動で所属を外したのと同じになる。
//
// 「どの年にも居ない親」（本当に壊れた参照）を見分けるのは検査の仕事で、ここでは区別しない（その年に
// 居なければ最上位と読むだけ）。

import type { Feature } from '../feature';
import type { FeatureId } from '../ids';

/** その年の断面に居る地物の id を引ける入れ物（森の `byId` や、id の集合をそのまま渡せる）。 */
export interface PresentFeatureIds {
  has(id: FeatureId): boolean;
}

/**
 * その年の実効の上位領域の id。記録の `parentId` が `present`（その年の断面に居る地物）に居ればその id、
 * 所属が無いか、上位領域がその年に居なければ undefined（最上位）。
 */
export function effectiveParentId(feature: Feature, present: PresentFeatureIds): FeatureId | undefined {
  const parentId = feature.parentId;
  return parentId !== undefined && present.has(parentId) ? parentId : undefined;
}
