// 編集の結果を日本語にして、ステータスバーへ渡す。
//
// `Command.label` は内部の英語なので、画面に出す前に必ずここの表で変換する。表に無い値は「編集」に
// なる。

import { RECOLOR_COMMAND_LABEL } from '../../domain/coloring/recolor-command';

import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './command-result-strings';

/**
 * UI 側が `Command.label` に入れる値の全部。直書きすると下の表に載らず、画面に「編集」としか出
 * ない。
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
  /** 設定ダイアログの［保存］。パレットだけの変更は {@link UI_COMMAND_LABEL.Palette}。 */
  Settings: 'settings',
  /** 設定の板の［保存］で背景地図の画像を差し替えた。 */
  BaseMapReplace: 'baseMapReplace',
  /** 頂点の共有解除。 */
  Unshare: 'unshare',
  /**
   * 右サイドバーの［保存］で変えた欄が 1 種類だけのとき。2 種類以上は
   * {@link UI_COMMAND_LABEL.Edit}。
   */
  EditName: 'editName',
  EditKind: 'editKind',
  EditReference: 'editReference',
  EditColor: 'editColor',
  EditPointAppearance: 'editPointAppearance',
  EditNote: 'editNote',
  /** 値を変えずに「この年に歴史の錨を作成」（Ctrl+K）。 */
  CreateAnchor: 'createAnchor',
  /** 歴史の錨 1 本の削除（存続期間の保存とは別の操作）。 */
  DeleteAnchor: 'deleteAnchor',
  /** 錨編集（歴史の錨の項目を、1 つ古い錨か 1 つ新しい錨から写す）。 */
  AnchorEdit: 'anchorEdit',
  /** 輪郭のツールで穴・飛び地を足した。 */
  RingAdd: 'ringAdd',
  /** 輪郭のツールで穴・飛び地を消した。 */
  RingDelete: 'ringDelete',
  /** 印を付けた地物へまとめて種別を付けた。何件でも取り消しは 1 回。 */
  BulkKindLabel: 'bulkKindLabel',
  /** 頂点をドラッグして動かした（複数でも）。 */
  VertexMove: 'vertexMove',
  /** 面や集約地物を丸ごと動かした。 */
  FeatureMove: 'featureMove',
  /** 辺の中点の印から頂点を足した。 */
  VertexAdd: 'vertexAdd',
  /** 頂点を消した。 */
  VertexDelete: 'vertexDelete',
  /** 右サイドバーの［一周の輪郭に変換］。 */
  OutlineConvert: 'outlineConvert',
  /** 右サイドバーの［反対側にする］。 */
  OutlineFlip: 'outlineFlip',
} as const;

export type UiCommandLabel = (typeof UI_COMMAND_LABEL)[keyof typeof UI_COMMAND_LABEL];

/** `Command.label` から画面の日本語への表。漏れは `command-result.test.ts` が止める。 */
const COMMAND_LABEL_JA: Readonly<Record<string, string>> = {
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
  [UI_COMMAND_LABEL.EditName]: COMMAND_LABEL_TEXT.editName,
  [UI_COMMAND_LABEL.EditKind]: COMMAND_LABEL_TEXT.editKind,
  [UI_COMMAND_LABEL.EditReference]: COMMAND_LABEL_TEXT.editReference,
  [UI_COMMAND_LABEL.EditColor]: COMMAND_LABEL_TEXT.editColor,
  [UI_COMMAND_LABEL.EditPointAppearance]: COMMAND_LABEL_TEXT.editPointAppearance,
  [UI_COMMAND_LABEL.EditNote]: COMMAND_LABEL_TEXT.editNote,
  [UI_COMMAND_LABEL.CreateAnchor]: COMMAND_LABEL_TEXT.createAnchor,
  [UI_COMMAND_LABEL.DeleteAnchor]: COMMAND_LABEL_TEXT.deleteAnchor,
  [UI_COMMAND_LABEL.AnchorEdit]: COMMAND_LABEL_TEXT.anchorEdit,
  [UI_COMMAND_LABEL.RingAdd]: COMMAND_LABEL_TEXT.ringAdd,
  [UI_COMMAND_LABEL.RingDelete]: COMMAND_LABEL_TEXT.ringDelete,
  [UI_COMMAND_LABEL.BulkKindLabel]: COMMAND_LABEL_TEXT.bulkKindLabel,
  // 地図の上で形を直す操作。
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

/** 表に無ければ「編集」にする。内部の英語は画面に出さない。 */
export function commandLabelJa(label: string | null | undefined): string {
  if (label === null || label === undefined) return FALLBACK_LABEL_JA;
  return COMMAND_LABEL_JA[label] ?? FALLBACK_LABEL_JA;
}

export { RESULT_STRINGS };
