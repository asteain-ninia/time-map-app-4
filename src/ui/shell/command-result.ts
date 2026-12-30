// UI layer (U20 / shell): 編集の結果を **1 か所** で日本語にして状態行へ渡す口（設計書 §H.5）。
//
// これまで状態行の「直前の結果」に届いていたのは **保存の成否だけ** だった。追加・編集・
// 削除・所属変更・結合・分割・穴あけ・スタイル変更・取り消し・やり直しは、すべて
// `recordCommand` という 1 本の漏斗を通っているのに、そこから結果が出ていなかったので、
// 画面は「（まだ何もしていません）」か古い保存結果のままだった（設計書 §H.5 が求める
// 「成功も失敗も映す唯一の常設の場所」になっていない）。
//
// **`Command.label` は内部の英語だけ**（開発ガイド §5.51 / B7）。UI 側は下の
// `UI_COMMAND_LABEL`、ドメイン側は各コマンド module の定数が全件で、画面の日本語は
// **写像表を 1 か所に置いて出口で直す**。以前はドメイン側の 2 か所が日本語、UI 側が
// 内部の英語で混ざっており、混ざったまま画面に出すと、たまたま日本語の経路だけ試して
// 「大丈夫」と判断してしまう（実機に「元に戻せます: edit」と出た）。表に無い値は
// 「編集」へ落とす（内部の英語を画面へ出すくらいなら、粗い日本語のほうがよい＝U-1）。
//
// 写像表は「ここが唯一の出口」であることに意味がある。新しいコマンドが増えて表に
// 載っていなければ「編集しました」と出るだけで、内部の識別子が画面に漏れることはない。

import { RECOLOR_COMMAND_LABEL } from '../../domain/coloring/recolor-command';

import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './command-result-strings';

/**
 * UI 側が `Command.label` に入れる内部の識別子の **全件**。ここが唯一の定義箇所で、
 * 確定経路（`consistency-binding.ts` の 6 つの束ね・パレット・共有解除・削除（`delete-feature-command.ts`）・
 * 存続期間（`consistency-interval-binding.ts`））が
 * ここから取る。**直書きしない** — 直書きすると下の写像表に載らない値が生まれ、画面に
 * 「編集」としか出なくなる（教訓 5.51 / 5.19）。
 *
 * **なぜ経路ごとに分けるのか**: 以前は追加・分割・穴あけ・結合・所属変更・素性の変更が
 * すべて共通の `makeCommand` を通り、揃って `'edit'` を入れていた。そのため面を 1 つ
 * 追加しただけで状態行に「素性の変更を行いました」と出て、**何をしたのかが読み取れなかった**
 * （実データで確認）。
 */
export const UI_COMMAND_LABEL = {
  /** 素性（名前・年代・色）の変更。 */
  Edit: 'edit',
  /** 地物の追加。 */
  Add: 'add',
  /** ナイフによる分割。 */
  Split: 'split',
  /** 穴あけ（深掘り）。 */
  Drill: 'drill',
  /** 地物どうしの結合。 */
  Merge: 'merge',
  /** 所属（上位領域）の変更。 */
  Affiliation: 'affiliation',
  /** 地物の削除。 */
  Delete: 'delete',
  /** 存続期間（開始年・終了年）の変更。 */
  Interval: 'interval',
  /** 既定配色・カスタムパレットの変更。 */
  Palette: 'palette',
  /** 設定の板の［保存］でプロジェクト設定を変えた（1-4。パレットだけの変更は {@link UI_COMMAND_LABEL.Palette}）。 */
  Settings: 'settings',
  /** 設定の板の［保存］で背景地図の画像を差し替えた（バグ狩り 2026-11-08-4 の 1-4）。 */
  BaseMapReplace: 'baseMapReplace',
  /** 頂点の共有解除。 */
  Unshare: 'unshare',
  /**
   * 右の欄の［保存］で **変えた欄が 1 種類だけ**のとき、その欄の操作名（バグ狩り 2026-11-08 の
   * 3 回目 1-11。以前は錨の側から「その年の錨の書き換え」と言い、名前を変えたと読めなかった）。
   * 2 種類以上を一度に変えたときは {@link UI_COMMAND_LABEL.Edit}（基本情報の変更）。
   */
  EditName: 'editName',
  EditKind: 'editKind',
  EditReference: 'editReference',
  EditColor: 'editColor',
  EditPointAppearance: 'editPointAppearance',
  EditNote: 'editNote',
  /** 値を変えずに「この年に歴史の錨を作成」（Ctrl+K, 増分 2 の中身 3）。 */
  CreateAnchor: 'createAnchor',
  /** 歴史の錨 1 本の削除（存続期間の保存とは別の操作）。 */
  DeleteAnchor: 'deleteAnchor',
  /** 錨編集（歴史の錨の項目を、1 つ古い錨か 1 つ新しい錨から写す）。 */
  AnchorEdit: 'anchorEdit',
  /**
   * 輪郭の道具で **穴・飛び地を足した**とき（増分 5 の手直し E3）。
   *
   * 輪郭の道具の確定（`tool-bootstraps.ts` の `createRingEditBootstrap`）が、足したか消したかで束ねを
   * 2 本に分けてこれと {@link UI_COMMAND_LABEL.RingDelete} を渡す（以前は label 無しで呼んで
   * 「素性の変更」に落ちていた）。
   */
  RingAdd: 'ringAdd',
  /** 輪郭の道具で **穴・飛び地を消した**とき（増分 5 の手直し E3。上と同じ申し送り）。 */
  RingDelete: 'ringDelete',
  /**
   * 印を付けた地物へ **まとめて種別を付けた**とき（増分 7 の中身 8。FR-73 / FR-94）。
   * 335 件でも **1 回の取り消し単位**なので、状態行にも 1 行しか出ない。
   */
  BulkKindLabel: 'bulkKindLabel',
  /**
   * 地図の上で **頂点をドラッグして動かした**とき（1 つでも、選んだ複数でも。B138）。以前は形を変える
   * 編集をまとめた処理が既定の {@link UI_COMMAND_LABEL.Edit} になり、取り消すと「元に戻しました: 素性の
   * 変更」と表示されていた。
   */
  VertexMove: 'vertexMove',
  /** ［動かす］で **面や集約地物を丸ごと動かした**とき（B138）。 */
  FeatureMove: 'featureMove',
  /** 辺の中点の印から **頂点を足した**とき（B138）。 */
  VertexAdd: 'vertexAdd',
  /** 選んだ頂点を **消した**とき（形が残る側。B138）。 */
  VertexDelete: 'vertexDelete',
  /** 右サイドバーの［一周の輪郭に変換］。 */
  OutlineConvert: 'outlineConvert',
  /** 右サイドバーの［反対側にする］。 */
  OutlineFlip: 'outlineFlip',
} as const;

export type UiCommandLabel = (typeof UI_COMMAND_LABEL)[keyof typeof UI_COMMAND_LABEL];

/**
 * `Command.label` から画面に出す日本語への対応表。**キーは実際に設定される値**であって、型や
 * コメントの宣言ではない（§5.51: 値を見る）。UI 側は上の {@link UI_COMMAND_LABEL} が全件、ドメイン
 * 側は各コマンド module の定数が全件で、`command-result.test.ts` が **両方を走査して** 漏れが
 * 無いことを保証する。
 */
const COMMAND_LABEL_JA: Readonly<Record<string, string>> = {
  // --- UI 側（内部の英語。UI_COMMAND_LABEL の全件がここに載る） ---
  [UI_COMMAND_LABEL.Edit]: COMMAND_LABEL_TEXT.edit,
  [UI_COMMAND_LABEL.Add]: COMMAND_LABEL_TEXT.add,
  [UI_COMMAND_LABEL.Split]: COMMAND_LABEL_TEXT.split,
  [UI_COMMAND_LABEL.Drill]: COMMAND_LABEL_TEXT.drill,
  [UI_COMMAND_LABEL.Merge]: COMMAND_LABEL_TEXT.merge,
  [UI_COMMAND_LABEL.Affiliation]: COMMAND_LABEL_TEXT.affiliation,
  [UI_COMMAND_LABEL.Delete]: COMMAND_LABEL_TEXT.delete,
  [UI_COMMAND_LABEL.Interval]: COMMAND_LABEL_TEXT.interval,
  [UI_COMMAND_LABEL.Palette]: COMMAND_LABEL_TEXT.palette,
  [UI_COMMAND_LABEL.Settings]: COMMAND_LABEL_TEXT.settings,
  [UI_COMMAND_LABEL.BaseMapReplace]: COMMAND_LABEL_TEXT.baseMapReplace,
  [UI_COMMAND_LABEL.Unshare]: COMMAND_LABEL_TEXT.unshare,
  // 「◯◯を行いました」に繋いだときに日本語として読める名詞句にする
  // （2026-09-05、増分 4 の手直し F3。旧: 「その年への錨の新設を行いました」
  // 「この年の錨づくりを行いました」＝ §H.5 の「過去形で言い切る」から外れていた）。
  [UI_COMMAND_LABEL.EditName]: COMMAND_LABEL_TEXT.editName,
  [UI_COMMAND_LABEL.EditKind]: COMMAND_LABEL_TEXT.editKind,
  [UI_COMMAND_LABEL.EditReference]: COMMAND_LABEL_TEXT.editReference,
  [UI_COMMAND_LABEL.EditColor]: COMMAND_LABEL_TEXT.editColor,
  [UI_COMMAND_LABEL.EditPointAppearance]: COMMAND_LABEL_TEXT.editPointAppearance,
  [UI_COMMAND_LABEL.EditNote]: COMMAND_LABEL_TEXT.editNote,
  [UI_COMMAND_LABEL.CreateAnchor]: COMMAND_LABEL_TEXT.createAnchor,
  [UI_COMMAND_LABEL.DeleteAnchor]: COMMAND_LABEL_TEXT.deleteAnchor,
  [UI_COMMAND_LABEL.AnchorEdit]: COMMAND_LABEL_TEXT.anchorEdit,
  // 輪郭の道具（増分 5 の手直し E3）。**「リング」は内部語**なので、§H.1 の第一表記「穴・飛び地」
  // と表記する。追加と削除を分けるのは、状態行が「何をしたか」を表示する場所であって、「どの道具を
  // 使ったか」を表示する場所ではないからである。
  [UI_COMMAND_LABEL.RingAdd]: COMMAND_LABEL_TEXT.ringAdd,
  [UI_COMMAND_LABEL.RingDelete]: COMMAND_LABEL_TEXT.ringDelete,
  [UI_COMMAND_LABEL.BulkKindLabel]: COMMAND_LABEL_TEXT.bulkKindLabel,
  // 地図の上で形を直す操作（B138）。
  [UI_COMMAND_LABEL.VertexMove]: COMMAND_LABEL_TEXT.vertexMove,
  [UI_COMMAND_LABEL.FeatureMove]: COMMAND_LABEL_TEXT.featureMove,
  [UI_COMMAND_LABEL.VertexAdd]: COMMAND_LABEL_TEXT.vertexAdd,
  [UI_COMMAND_LABEL.VertexDelete]: COMMAND_LABEL_TEXT.vertexDelete,
  [UI_COMMAND_LABEL.OutlineConvert]: COMMAND_LABEL_TEXT.outlineConvert,
  [UI_COMMAND_LABEL.OutlineFlip]: COMMAND_LABEL_TEXT.outlineFlip,
  // --- ドメイン側の 1 か所（定数経由で鍵を取る。直書きすると値がずれて漏れる） ---
  [RECOLOR_COMMAND_LABEL]: COMMAND_LABEL_TEXT.domainRecolor,
};

/** 表に無い label のときに出す、粗いが日本語の言い方。 */
const FALLBACK_LABEL_JA = COMMAND_LABEL_TEXT.fallback;

/**
 * `Command.label` を画面に表示できる日本語に変換する。**内部の英語は絶対に外へ出さない**（表に
 * 無ければ「編集」にする）。
 */
export function commandLabelJa(label: string | null | undefined): string {
  if (label === null || label === undefined) return FALLBACK_LABEL_JA;
  return COMMAND_LABEL_JA[label] ?? FALLBACK_LABEL_JA;
}

/** 状態行に出す結果の定型文（「何をしたか」を過去形で言い切る）。表は `command-result-strings.ts`。 */
export { RESULT_STRINGS };
