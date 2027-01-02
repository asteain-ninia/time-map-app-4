// 保存ボタン・拒否メッセージ・ファイルサイズの増加量の文言。ほかのモジュールは読み込まない。

export const EDIT_PLAN_STRINGS = {
  /** バッジの区切り。 */
  badgeSeparator: '｜',
  noteOverwrite: (year: string): string => `${year}の歴史の錨を編集します`,
  /** 「閲覧のみ」のとき。編集はできないため、表示している歴史の錨だけを示す。 */
  noteViewing: (year: string | null): string => `${year === null ? '' : `${year}の`}歴史の錨を表示しています`,
  noteNewAnchor: '歴史の錨を新しく作成します',
  /** 増える量は、圧縮した後のファイルの大きさで言う。 */
  noteNewAnchorWithCost: (bytes: string): string =>
    `歴史の錨を新しく作成します（保存ファイルが${bytes}増えます）`,
  /** 次の 3 つの `at` は「この年」。月日のある時点なら、その月日（`formatThisTime`）。 */
  noteFeatureAbsent: (at: string): string => `${at}にはまだ存在しません`,
  noteFeatureEnded: (at: string): string => `${at}には存在しません（終了しています）`,
  /**
   * 歴史の錨はあるのに、その年に存在しない（下位領域の無い集約地物など）。終了年は
   * 書かれていないので、「終わっています」とは表示しない。
   */
  noteFeatureNotExisting: (at: string): string => `${at}には存在しません`,
  saveLabelOverwrite: (year: string): string => `${year}の錨を上書き保存`,
  saveLabelNewAnchor: (year: string): string => `${year}に錨を作成して保存`,
  /** 行き先を約束しないボタンの文字（押せないとき・存続期間だけを保存するとき）。 */
  saveLabelPlain: '保存',
  reasonFeatureAbsent: (year: string): string =>
    `${year}にはこの地物はまだ存在しません。存在する年へ移動すると保存できます。`,
  reasonFeatureEnded: (year: string): string =>
    `${year}にはこの地物は存在しません（終了しています）。存在する年へ移動すると保存できます。`,
  reasonFeatureNotExisting: (year: string): string => `${year}にはこの地物は存在しないため、保存できません。`,
  /** この年に歴史の錨を作成（Ctrl+K）。 */
  createAnchorHereLabel: (year: string): string => `${year}に錨を作成`,
  createAnchorHereDisabledReason: (year: string): string => `${year}にはすでに歴史の錨があります。`,
  /** 選択したまま存在しない年で押したとき。その年の状態がないためコピーできない。 */
  createAnchorHereAbsent: (year: string): string =>
    `${year}にはこの地物は存在しないため、歴史の錨を作成できません。存在する年へ移動してから押してください。`,
  createAnchorHereChangedContext: '表示中の地物や時点が変更されたため、歴史の錨を作成しませんでした。',
  /** 対象の地物が決まっていない（キーボードから押したときに起きる）。 */
  createAnchorHereNoTarget: '歴史の錨を作成する地物が選択されていません。地図または一覧で 1 つ選択してください。',
  /** 「閲覧のみ」のとき。 */
  createAnchorHereViewOnly: '現在は「閲覧のみ」です。編集ロックを解除すると歴史の錨を作成できます。',
  /** より新しいどの歴史の錨まで同じ値が入るか。多いときは、先頭の 2 件と残りの件数にする。 */
  carryForwardSuffix: (years: readonly string[]): string => {
    if (years.length === 0) return '';
    if (years.length <= 2) return `（${years.join('・')}の記録にも同じ値を反映します）`;
    const head = years.slice(0, 2).join('・');
    return `（${head}ほか ${String(years.length - 2)} 件の記録にも同じ値を反映します）`;
  },
  /** 保存した状態がいつまで続くか。この先ずっと続くときは、幅を取るだけなので表示しない。 */
  effectRangeUntil: (year: string): string => `この状態は${year}まで続きます。`,
  /** 値が変わっていないときは、保存を押せなくする。 */
  noChangeNote: '値が変更されていません。',
  /**
   * 値を変えていなくても、すぐ下の［○年に錨を作成］は押せるとき。1 行に収め、全文は次の項目を
   * title で出す。
   */
  noChangeNoteCreatable: '値が変更されていません。錨だけは作成できます。',
  noChangeNoteWithCreateAnchor: (year: string, thisTime: string): string =>
    `値が変更されていません。${thisTime}に歴史の錨だけを作成する場合は、［${year}に錨を作成］を押してください。`,
} as const;

/** 増える量の言い方。数は呼び手が整える。 */
export const APPROX_BYTES_STRINGS = {
  unknown: '不明',
  underOneKb: '1 KB 未満',
  kb: (amount: string): string => `約 ${amount} KB`,
  mb: (amount: string): string => `約 ${amount} MB`,
} as const;
