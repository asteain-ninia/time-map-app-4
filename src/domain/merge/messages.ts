// U30 — 合体 (結合) フローの日本語ユーザー向け文言 (FR-115 / FR-117, 教訓 5.26).
//
// 拒否理由は機械可読な拒否種別 (precondition.ts の MERGE_REJECT / proposal.ts の追加
// 種別) と、本 module の日本語メッセージの両方で返す (教訓 5.26: テスト可能フィールドと
// 通知文言の両立)。文言は定数モジュールへ集約し (技術方針 5.5 FR-115)、将来の
// ローカライズの単一源とする。

import { INTERNAL_ERROR_MESSAGE } from '../internal-error-messages';
import { MERGE_REJECT, type MergeRejectKind } from './precondition';

/**
 * 断りの文に入れる、結合の操作の名前（「〜ので、結合を確定しませんでした。」）。画面のコマンドの名前
 * （`ui/shell/command-result-strings.ts` の `COMMAND_LABEL_TEXT.merge`）と同じ語。
 */
export const MSG_MERGE_OPERATION_NAME = '結合';

/** 結合対象が 2 件未満。 */
export const MSG_MERGE_TOO_FEW =
  '結合するには面情報を 2 つ以上選択してください。';

/** 対象が対象時間に存在しない (対象時間の切り口に居ない。時間を動かして対象が消えた場合も)。 */
export const MSG_MERGE_NOT_PRESENT =
  '対象時間に存在しない面情報が含まれているため、結合できません。';

/** 対象に点情報・線情報が含まれている。 */
export const MSG_MERGE_NOT_AREA =
  '点情報または線情報が含まれているため、結合できません。面情報だけを選択してください。';

/** 対象同士が縦方向 (上位下位) 関係にある。 */
export const MSG_MERGE_VERTICAL =
  '互いに上位・下位の関係にある面情報は結合できません。';

/** 形状の論理和 (U06) が退化ケースで拒否された。 */
export const MSG_MERGE_UNION_REJECTED =
  '形状の統合に失敗したため、結合できません（不正な形状）。';

/**
 * 論理和の結果に「1 辺で経度 180 度以上を渡る辺」ができた (N-51 / 技術方針 §6.8)。
 *
 * 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
 * 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。保存形式の恒久的な
 * 表現限界なので、書く側で止める以外に手が無い。横に長い面どうしを結合すると、集合演算が
 * 一直線上に並ぶ途中の頂点を落とすため、外周が「1 本の長い辺」に化けることがある。
 *
 * 利用者は結合では頂点を打たないので「途中に点を打つ」とは言えない。この道具で実際に
 * 取れる次の手は「別の組み合わせで結合する」なので、そう書く (追加の道具と同じ趣旨)。
 */
export const MSG_MERGE_LONG_EDGE =
  '結合後の形が世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。別の組み合わせで結合してください。';

/** プロパティ引き継ぎ元の指定が不正。 */
export const MSG_MERGE_INHERIT_SOURCE =
  '指定したプロパティ引き継ぎ元が結合対象に含まれていません。';

/** 想定外の内部不整合 (開発者向け)。 */
export const MSG_MERGE_INTERNAL = INTERNAL_ERROR_MESSAGE;

/** 事前条件の機械可読な拒否種別を日本語メッセージへ写像する (FR-115)。 */
export function mergeRejectMessage(kind: MergeRejectKind): string {
  switch (kind) {
    case MERGE_REJECT.TooFew:
      return MSG_MERGE_TOO_FEW;
    case MERGE_REJECT.NotPresentAtTime:
      return MSG_MERGE_NOT_PRESENT;
    case MERGE_REJECT.NotArea:
      return MSG_MERGE_NOT_AREA;
    case MERGE_REJECT.VerticalRelation:
      return MSG_MERGE_VERTICAL;
  }
}

/**
 * 結合の結果地物を置く上位領域が、確定の年かその後の年に結果地物の下（下位領域、またはその下）へ入るので、
 * その年に所属が輪になる（B217。所有者の答え: 輪になる置き場への確定を断る。`parent-cycle-refusal.ts`）。
 * `year` は輪になる最初の年、`name` は置き場にした上位領域の確定の年の名前。
 *
 * 文は用語集（`docs/要件定義書.md` §6）の語だけで書く（所有者の求め）。「輪」「循環参照」は用語集に無いので
 * 使わず、置き場が結果地物の下位領域の下へ入ることをそのまま言う。新しく作る上位領域を挟んで置き場の下に
 * 置くときも、結果地物はその置き場の下に入るので同じ文で言える。
 */
export function msgMergeParentCycle(year: string, name: string): string {
  return `結合後の地物を「${name}」の下位領域にすると、${year}に「${name}」が結合後の地物の下位領域の下に入るため設定できません。別の上位領域を選んでください。`;
}

/**
 * 合体した年より新しい年 `year` に、続いている主体 `names`（合体した年の名前）を合わせた形を作れない
 * （`later-shape-refusal.ts`。経度をちょうど一周する形・1 辺で経度 180 度以上を渡る形など、保存できない形になる）。
 */
export function msgMergeLaterShape(year: string, names: readonly string[]): string {
  return `${year}の${names.map((name) => `「${name}」`).join('と')}を合わせた形を作成できないため、結合できません。`;
}
