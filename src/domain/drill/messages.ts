// 穴あけを断るときの文。

import { DRILL_REJECT, type DrillRejectKind } from './drill-geometry';

/**
 * 断りの文に入れる、穴あけの操作の名前。画面のコマンドの
 * 名前（`ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.drill`）と同じ語にする。
 */
export const MSG_DRILL_OPERATION_NAME = '穴あけ';

export const DRILL_REJECT_MESSAGE: Readonly<Record<DrillRejectKind, string>> = {
  [DRILL_REJECT.NotTerminal]:
    '集約地物のため、穴をあけられません。末端地物を選択してください。',
  [DRILL_REJECT.DegenerateRegion]:
    '指定領域の頂点が足りません。3 頂点以上で領域を指定してください。',
  // 範囲は 4 点以上でも一直線になりうるので、点の数は言わない。
  [DRILL_REJECT.NoArea]:
    '指定領域の面積がありません（頂点が一直線上に並んでいます）。いずれかの頂点を移動して指定し直してください。',
  [DRILL_REJECT.EdgeFoldsBack]:
    '指定領域の辺が折り返して重なっています。折り返しの頂点を移動して指定し直してください。',
  [DRILL_REJECT.SelfIntersecting]:
    '指定領域の輪郭が自分自身と交わっています。交わらないように指定し直してください。',
  [DRILL_REJECT.NoLand]:
    '指定領域が末端地物の土地に重なっていないため、穴をあけられません。土地に重なるように指定し直してください。',
  [DRILL_REJECT.WholeLand]:
    '指定領域が末端地物の土地をすべて覆っているため、穴をあけられません。土地の一部が残るように指定し直してください。',
  [DRILL_REJECT.InvalidShape]:
    '穴あけ後の形状が不正になります。指定領域を変更してください。',
  [DRILL_REJECT.TargetSelfIntersecting]:
    '対象の末端地物の輪郭が自分自身と交わっているため、穴をあけられません。頂点ツールで交わりを直してから、もう一度穴をあけてください。',
  [DRILL_REJECT.TooThin]:
    '末端地物または指定領域に幅がほとんどない部分があるため、穴をあけられません。細い部分から離して指定し直してください。',
  [DRILL_REJECT.Unresolvable]:
    '対象の末端地物の形状を取得できませんでした。',
  [DRILL_REJECT.WorldCircling]:
    '世界を一周する輪郭を持つ面情報の穴あけを計算できませんでした。指定領域を変更してください。',
  [DRILL_REJECT.RegionCirclesWorld]:
    '指定領域が世界を一周しているため、穴をあけられません。分割ツールで、世界を一周する分断線を描いて分割してください。',
  [DRILL_REJECT.Internal]:
    '内部エラーが発生しました。開発者へ報告してください。',
  // 長いのは穴あけ後の形の辺で、範囲の途中に点を打っても直らない。別の場所にあけるよう案内する。
  [DRILL_REJECT.LongEdge]:
    '穴あけ後の形が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。別の場所に穴をあけてください。',
  [DRILL_REJECT.DrawnLongEdge]:
    '指定領域の辺が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
};

export function drillRejectMessage(kind: DrillRejectKind): string {
  return DRILL_REJECT_MESSAGE[kind];
}
