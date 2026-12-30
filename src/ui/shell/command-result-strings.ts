// 状態行に出す「何をしたか」の言葉（操作名と、結果の定型文）。
//
// 文言の表（開発ガイド §5.99）。`COMMAND_LABEL_TEXT` は `command-result.ts` の写像表
// （`Command.label` → 日本語）の値、`RESULT_STRINGS` は `command-result.ts` に置いていた表を
// 一字一句そのまま移したもの（`command-result.ts` から同じ名前で再び公開している）。
// この表は何も読み込まない。

/** 操作名（「元に戻せます」「◯◯を行いました」に入る名詞句）。 */
export const COMMAND_LABEL_TEXT = {
  // --- UI 側（`UI_COMMAND_LABEL` の全件） ---
  edit: '基本情報の変更',
  add: '地物の追加',
  split: '分割',
  drill: '穴あけ',
  merge: '結合',
  affiliation: '所属変更',
  delete: '地物の削除',
  interval: '存続期間の変更',
  palette: '配色の変更',
  // 設定の板の［保存］でプロジェクト設定を変えた（バグ狩り 2026-11-08-3 の 1-4。パレットだけなら palette）。
  settings: '設定の変更',
  baseMapReplace: 'ベースマップの差し替え',
  unshare: '頂点の共有解除',
  // 「◯◯を行いました」に繋いだときに日本語として読める名詞句にする（増分 4 の手直し F3）。
  editName: '名前の変更',
  editKind: '種別の変更',
  editReference: '参照名の変更',
  editColor: '色の変更',
  editPointAppearance: '点情報の見た目の変更',
  editNote: '作業メモの変更',
  createAnchor: '歴史の錨の追加',
  deleteAnchor: '歴史の錨の削除',
  anchorEdit: '歴史の錨の編集',
  // 輪郭の道具（増分 5 の手直し E3）。「リング」は内部語なので §H.1 の第一表記「穴・飛び地」で言う。
  ringAdd: '穴・飛び地の追加',
  ringDelete: '穴・飛び地の削除',
  bulkKindLabel: '種別ラベルの一括設定',
  // 地図の上で形を直す操作（B138。以前は全部「素性の変更」と言っていた）。
  vertexMove: '頂点の移動',
  featureMove: '地物の移動',
  vertexAdd: '頂点の追加',
  vertexDelete: '頂点の削除',
  outlineConvert: '一周の輪郭への変換',
  outlineFlip: '土地の側の変更',
  // --- ドメイン側の 1 か所（`recolor`） ---
  domainRecolor: '自動配色',
  /** 表に無い label のときに出す、粗いが日本語の言い方。 */
  fallback: '編集',
} as const;

/** 状態行に出す結果の定型文（「何をしたか」を過去形で言い切る）。 */
export const RESULT_STRINGS = {
  /**
   * 編集が成功したときの文。対象の名前が分かるときは添える。**「◯◯を行いました」の形にする**
   * のは、操作名が名詞（「素性の変更」「地物の削除」）だからで、「◯◯しました」と繋ぐと「素性の
   * 変更しました」のような不自然な日本語になるため。
   */
  done: (labelJa: string, targetName?: string | null): string =>
    targetName === null || targetName === undefined || targetName === ''
      ? `${labelJa}を実行しました`
      : `${targetName}: ${labelJa}を実行しました`,
  /**
   * 右の欄の［保存］で、その年に錨が無かったので新しく作ったとき、結果の文の後ろに続ける文（B172）。
   * 取り消し・やり直しの文には付けない（操作名は変えた欄の名前のまま）。`at` は「この年」か、月日つきの時点。
   */
  anchorCreatedHere: (at: string): string => `${at}に歴史の錨を作成しました`,
  /** 元に戻す枠と取り消しの文に表示する「何の操作か」（例: 「南ケナ州の素性の変更」）。名前が無ければ操作名だけ。 */
  undoTarget: (labelJa: string, targetName: string | null): string =>
    targetName === null ? labelJa : `${targetName}の${labelJa}`,
  /** 取り消した。 */
  undone: (labelJa: string): string => `元に戻しました: ${labelJa}`,
  /** やり直した。 */
  redone: (labelJa: string): string => `やり直しました: ${labelJa}`,
  /** 削除（対象の名前つき）。削除だけは「何を消したか」を必ず名指しする。 */
  deleted: (targetName: string | null): string =>
    targetName === null || targetName === '' ? '削除しました' : `${targetName}を削除しました`,
} as const;
