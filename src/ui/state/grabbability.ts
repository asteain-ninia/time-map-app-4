// 今の表示で、頂点を所有する地物の引き口。深さ・フォーカス・年・ルート状態が変わるたびに、
// ストアが頂点の選択を見直すのに使う。見直さないと、所有する地物が描かれなくなった頂点が残り、
// 右サイドバーが「選択頂点の所有地物を特定できません」になる。
//
// 本体では、描画と当たり判定が使う `resolveDisplayFor` の `owners` を渡す。掴める頂点と描かれる
// 頂点をそろえるためである。

import type { VertexOwnerLookup } from '../../domain/selection';
import type { TimePoint } from '../../domain/time/time-point';

import type { FilterState } from '../discovery/index';

import type { DisplayControl } from './session';

/**
 * その年・表示の深さ・表示条件で、頂点を所有する地物を取得する。描かれていなければ `null`。
 * `ownerOf` が呼ばれるまで計算しない実装にする（空の選択で計算させない）。
 */
export type DisplayOwnersAt = (
  time: TimePoint,
  control: DisplayControl,
  filter: FilterState,
) => VertexOwnerLookup;

export interface DisplayGrabbabilityResolver {
  readonly displayOwnersAt: DisplayOwnersAt;
}
