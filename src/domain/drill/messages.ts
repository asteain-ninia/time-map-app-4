// U27 — Japanese user-facing messages for the穴あけによる新地物生成 (FR-45 / FR-115).
//
// Single source for UI notification + test assertion (教訓5.26: 拒否理由は通知用文言
// とテスト可能な戻り値の両方で扱う). Each rejection kind maps to one Japanese message;
// the machine-readable kind lives in `drill-geometry.ts`'s discriminated result.

import { DRILL_REJECT, type DrillRejectKind } from './drill-geometry';

/**
 * 断りの文に入れる、穴あけの操作の名前（「〜ので、穴あけを確定しませんでした。」）。画面のコマンドの名前
 * （`ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.drill`）と同じ語。
 */
export const MSG_DRILL_OPERATION_NAME = '穴あけ';

/** Japanese rejection messages (FR-115). Keyed by the machine-readable kind. */
export const DRILL_REJECT_MESSAGE: Readonly<Record<DrillRejectKind, string>> = {
  [DRILL_REJECT.NotTerminal]:
    '集約地物には穴をあけられません。末端地物を選択してください。',
  [DRILL_REJECT.DegenerateRegion]:
    '指定領域の頂点が足りません。3 頂点以上で領域を指定してください。',
  // 面の追加の「面積がありません（3 点が一直線です）。どれか 1 点をずらしてください。」
  // と同じ趣旨。穴あけの指定領域は 4 点以上でも一直線になりうるので、点の数は言わない。
  [DRILL_REJECT.NoArea]:
    '指定領域の面積がありません（頂点が一直線上に並んでいます）。いずれかの頂点を移動して指定し直してください。',
  [DRILL_REJECT.EdgeFoldsBack]:
    '指定領域の辺が折り返して重なっています。折り返しの頂点を移動して指定し直してください。',
  [DRILL_REJECT.SelfIntersecting]:
    '指定領域が自己交差しています。交差しないように指定し直してください。',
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
    '対象面の形状を取得できませんでした。',
  [DRILL_REJECT.WorldCircling]:
    '世界を一周する輪郭を持つ面情報の穴あけを計算できませんでした。指定領域を変更してください。',
  [DRILL_REJECT.RegionCirclesWorld]:
    '指定領域が世界を一周しているため、穴をあけられません。穴・飛び地ツールで一周する穴を追加し、その中に面を作成してください。',
  [DRILL_REJECT.Internal]:
    '内部エラーが発生しました。開発者へ報告してください。',
  // 長いのは穴あけ後の形の辺で、指定領域の途中に点を打っても直らない。取れる次の手は「別の場所に穴をあける」。
  [DRILL_REJECT.LongEdge]:
    '穴あけ後の形が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。別の場所に穴をあけてください。',
  [DRILL_REJECT.DrawnLongEdge]:
    '指定領域の辺が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
  // 次の手は、重なっている頂点の組を全部離すこと。どちらの頂点が掴まれるかは輪の並びで決まるので、動かす向きは言わない。
  [DRILL_REJECT.RingRevisitsCoordinate]:
    '面の東の端と西の端が同じ位置で重なっているため、穴をあけられません。頂点ツールで、重なっている頂点がなくなるように端の頂点をドラッグしてから、もう一度穴をあけてください。',
};

/** Resolve the Japanese message for a rejection kind (FR-115). */
export function drillRejectMessage(kind: DrillRejectKind): string {
  return DRILL_REJECT_MESSAGE[kind];
}
