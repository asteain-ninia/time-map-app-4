// 合体（結合）の文。

import { INTERNAL_ERROR_MESSAGE } from '../internal-error-messages';
import { MERGE_REJECT, type MergeRejectKind } from './precondition';

/** 断りの文に入れる操作の名前。画面のコマンドの名前（`COMMAND_LABEL_TEXT.merge`）と同じ語にする。 */
export const MSG_MERGE_OPERATION_NAME = '結合';

/** 結合対象が 2 件未満。 */
export const MSG_MERGE_TOO_FEW =
  '結合するには面情報を 2 つ以上選択してください。';

/** 合体する地物が、その年に存在しない。 */
export const MSG_MERGE_NOT_PRESENT =
  'その年に存在しない面情報が含まれているため、結合できません。';

/** 対象に点情報・線情報が含まれている。 */
export const MSG_MERGE_NOT_AREA =
  '点情報または線情報が含まれているため、結合できません。面情報だけを選択してください。';

/** 対象同士が縦方向 (上位下位) 関係にある。 */
export const MSG_MERGE_VERTICAL =
  '互いに上位・下位の関係にある面情報は結合できません。';

/** 形状の論理和 が退化ケースで拒否された。 */
export const MSG_MERGE_UNION_REJECTED =
  '形状の統合に失敗したため、結合できません（不正な形状）。';

/**
 * 合わせた形に、1 辺で経度 180 度以上を渡る辺ができた。保存して読み直すと別の形になる。
 * 横に長い面どうしを合わせると、一直線に並ぶ途中の頂点が消えて、長い辺になることがある。
 * 結合では利用者が頂点を足せないので、「別の組み合わせで結合する」と案内する。
 */
export const MSG_MERGE_LONG_EDGE =
  '結合後の形に世界を半周以上ある辺ができるため、保存できません（1 辺で経度 180 度以上）。別の組み合わせで結合してください。';

/** プロパティ引き継ぎ元の指定が不正。 */
export const MSG_MERGE_INHERIT_SOURCE =
  '指定したプロパティ引き継ぎ元が結合対象に含まれていません。';

/** 想定外の内部不整合 (開発者向け)。 */
export const MSG_MERGE_INTERNAL = INTERNAL_ERROR_MESSAGE;

/** 断りの種類から、画面の文を引く。 */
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
 * 結果地物の上位領域が、合体した年かより新しい年に、結果地物の下へ入るとき。`year` はそうなる
 * 最初の年、`name` は合体した年の上位領域の名前。「輪」「循環参照」は用語集に無いので使わない。
 * 新しい上位領域を挟むときも同じ文を使う。
 */
export function msgMergeParentCycle(year: string, name: string): string {
  return `結合後の地物を「${name}」の下位領域にすると、${year}に「${name}」自身が結合後の地物の下位領域に含まれてしまうため、設定できません。別の上位領域を選んでください。`;
}

/** 合体した年より新しい `year` に、主体 `names` を合わせた形を作れない。名前は合体した年のもの。 */
export function msgMergeLaterShape(year: string, names: readonly string[]): string {
  return `${year}の${names.map((name) => `「${name}」`).join('と')}を合わせた形を作成できないため、結合できません。`;
}
