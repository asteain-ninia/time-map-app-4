// 右クリックメニューの項目の名前と、無効にする理由の文。`items.ts` が引く。`messages.ts` は
// `items.ts` を読み込むので、そこへ置くと読み込みが輪になる。この表は何も読み込まない。

export const CONTEXT_MENU_ITEM_MESSAGES = {
  // プロパティパネルの削除のボタンと同じことを言う。
  delete: 'すべての年から削除',
  deleteVertex: '頂点を削除',
  editProperties: 'プロパティ編集',
  createAnchorHere: 'この年に歴史の錨を作成',
  /**
   * 年の途中の時点（「1200年7月1日」）を見ているとき。同じ年のほかの歴史の錨と取り違えない
   * 言い方にする。
   */
  createAnchorOn: (at: string): string => `${at}に歴史の錨を作成`,
  unshare: '共有解除',
  split: '分割',
  changeAffiliation: '所属を変更',
  merge: '結合',
  hideFeature: 'この地物を非表示',
  emphasizeFeature: 'この地物を強調',
  unemphasizeFeature: '強調を解除',
  markTarget: '対象に追加',
  unmarkTarget: '対象から除外',
  markSubtree: 'すべての下位領域を対象に追加',
  reparentMarked: '選択した地物の所属を一括変更',
  bulkKindLabel: '種別ラベルを一括設定',
  endHere: 'この年で終了する',
  endOn: (at: string): string => `${at}で終了する`,

  disabledEndHereNoSurvivingPeriod: 'この時点で終了すると、存在する期間が残りません。',
  disabledEndHereAtRunStart: '終了できるのは、存続期間の開始より後の時点のみです。',
  disabledMergeNeedsMoreTargets:
    '結合には 2 つ以上の対象が必要です。結合する地物を追加してください。',
  disabledMergeTargetNotMarked:
    'この地物は対象に含まれていません。「対象に追加」で追加すると結合できます。',
  disabledReparentNotArea: '点情報・線情報は上位領域を持たないため、所属を変更できません。',
  disabledFeatureAlreadyHidden: 'すでにこの地物は個別に非表示になっています。地物一覧の表示ボタンで解除できます。',
  disabledEmphasisFromOtherAxis:
    'この地物は種別または深さの強調によって既に強調されているため、個別の強調・解除では表示が変わりません。［表示 ▾］の［強調をすべて解除］で解除してください。',
  disabledAnchorAlreadyAtThisYear:
    'すでにこの年には歴史の錨があります。表示中の年の状態はこの錨に記録されているため、新しく作成する必要はありません。',
  disabledAnchorAlreadyOn: (at: string): string =>
    `すでに${at}には歴史の錨があります。表示中の状態はこの錨に記録されているため、新しく作成する必要はありません。`,
} as const;
