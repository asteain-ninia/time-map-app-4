// U36 右クリックの項目の名前と、出したまま無効にする理由の文（FR-115）。
//
// 文言の表（開発ガイド §5.99）。`items.ts` の `MENU_ITEM_LABEL` / `DISABLE_REASON_MESSAGE` が
// ここを引く。`messages.ts` は `items.ts` を読み込んでいるので、そこへ足すと import が輪に
// なる ―― だからこの表は何も読み込まない。
//
// 画面側の `ui/discovery/strings.ts` にも同じ文が書いてある所がある（中核は画面側を読み込め
// ない）。両者の一字一句の一致は `ui/discovery/strings.test.ts` が見ている。

export const CONTEXT_MENU_ITEM_MESSAGES = {
  // 素性欄のボタン（「この地物をすべての年から削除」）と **同じことを言う**（用語の統一）。
  delete: 'すべての年から削除',
  deleteVertex: '頂点を削除',
  editProperties: 'プロパティ編集',
  createAnchorHere: 'この年に歴史の錨を作成',
  /** 年の途中の時点（「1200年7月1日」）を見ているとき。同じ年のほかの歴史の錨と取り違えない言い方にする。 */
  createAnchorOn: (at: string): string => `${at}に歴史の錨を作成`,
  unshare: '共有解除',
  split: '分割',
  // 用語集 §H.1 の第一表記は「所属を変える」（「所属変更」は説明文の中の名詞としてだけ使う）。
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
  /** 前の記録から続いていて、ちょうどこの時点から始まる歴史の錨があるとき（終了してもその歴史の錨は残るため）。 */
  disabledEndHereAtLaterAnchor:
    'この時点から始まる歴史の錨があるため、この時点では終了できません。より新しい時点で終了するか、先にその歴史の錨を削除してください。',
  disabledMergeNeedsMoreTargets:
    '結合には 2 つ以上の対象が必要です。結合する地物を追加してください。',
  disabledMergeTargetNotMarked:
    'この地物は対象に含まれていません。「対象に追加」で追加すると結合できます。',
  disabledFeatureAlreadyHidden: 'すでにこの地物は個別に非表示になっています。地物一覧の表示ボタンで解除できます。',
  disabledEmphasisFromOtherAxis:
    'この地物は種別または深さの強調によって既に強調されているため、個別の強調・解除では表示が変わりません。［表示 ▾］の［強調をすべて解除］で解除してください。',
  disabledAnchorAlreadyAtThisYear:
    'すでにこの年には歴史の錨があります。表示中の年の状態はこの錨に記録されているため、新しく作成する必要はありません。',
  disabledAnchorAlreadyOn: (at: string): string =>
    `すでに${at}には歴史の錨があります。表示中の状態はこの錨に記録されているため、新しく作成する必要はありません。`,
} as const;
