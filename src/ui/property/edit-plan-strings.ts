// 素性欄の保存の言葉（保存ボタンの出し分け・バッジ・断り）と、保存ファイルの増分の言い方。
//
// 文言の表（開発ガイド §5.99）。`EDIT_PLAN_STRINGS` は `edit-plan.ts` に置いていた表を一字一句
// そのまま移したもので、`edit-plan.ts` から同じ名前で再び公開している（読み込む側は変えない）。
// この表は何も読み込まない。

/** 画面に出す言葉（1 か所に集める、NFR 5.7 / 教訓 5.29）。 */
export const EDIT_PLAN_STRINGS = {
  /** バッジの区切り。 */
  badgeSeparator: '｜',
  noteOverwrite: (year: string): string => `${year}の歴史の錨を編集します`,
  /** 「閲覧のみ」のとき。編集はできないので、表示している歴史の錨だけを言う（B776）。 */
  noteViewing: (year: string | null): string => `${year === null ? '' : `${year}の`}歴史の錨を表示しています`,
  noteNewAnchor: '歴史の錨を新しく作成します',
  /**
   * **実ファイルの増分**で言う（設計書 §N-13 の書き直し）。旧版は圧縮前の JSON の量を
   * 「ファイルが約 270 KB 増えます」と出していたので、実際の 4 倍以上に見えていた。
   */
  noteNewAnchorWithCost: (bytes: string): string =>
    `歴史の錨を新しく作成します（保存ファイルが${bytes}増えます）`,
  /** 次の 3 つの `at` は「この年」。月日つきの時点ならその月日（`formatThisTime`）。 */
  noteFeatureAbsent: (at: string): string => `${at}にはまだ存在しません`,
  noteFeatureEnded: (at: string): string => `${at}には存在しません（終了しています）`,
  /**
   * 歴史の錨はあるのに、その年に存在しない（下位領域が 1 つも存在しない集約地物など。問 2 の段 Q2-2）。終了年が
   * 書かれていないので「終わっています」とは表示しない。理由は右の欄の見出しの下に表示する。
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
  /** 選んだまま存在しない年で押したとき（B26）。その年の姿が無いので写せない。 */
  createAnchorHereAbsent: (year: string): string =>
    `${year}にはこの地物は存在しないため、歴史の錨を作成できません。存在する年へ移動してから押してください。`,
  createAnchorHereChangedContext: '表示中の地物や時点が変更されたため、歴史の錨を作成しませんでした。',
  /** 対象の地物が決まっていない（鍵盤から押したときに起きる）。 */
  createAnchorHereNoTarget: '記録を作成する地物が選択されていません。地図または一覧で 1 つ選択してください。',
  /** 「読むだけ」のとき（教訓 5.13 の一括無効化に、鍵盤経路でも文字を付ける）。 */
  createAnchorHereViewOnly: '現在は「閲覧のみ」です。編集ロックを解除すると記録を作成できます。',
  /**
   * 引き継ぎの予告（A1）。**押す前に、後ろのどの記録まで同じ値が入るかを見せる。**数が多いときは
   * 先頭 2 件＋残りの本数にする（ボタンの文字がダイアログからはみ出さないようにする）。
   */
  carryForwardSuffix: (years: readonly string[]): string => {
    if (years.length === 0) return '';
    if (years.length <= 2) return `（${years.join('・')}の記録にも同じ値を反映します）`;
    const head = years.slice(0, 2).join('・');
    return `（${head}ほか ${String(years.length - 2)} 件の記録にも同じ値を反映します）`;
  },
  /**
   * 保存したあと、その姿がいつまで続くか（A1 の「この姿は 1500 年まで」）。
   * **この先ずっと続くときは出さない**（素性欄は幅 280px・縦も狭いので、いつも同じことを
   * 言う行で保存列を太らせない。行き先そのものはボタンの文言が言っている）。
   */
  effectRangeUntil: (year: string): string => `この状態は${year}まで続きます。`,
  /** 値が変わっていないのに保存を押させない（A6 / GPT#6）。 */
  noChangeNote: '値が変更されていません。',
  /**
   * 値を変えていなくても、すぐ下の［○年に錨を作成］は押せるときの文言。1 行に収まる長さにする。全文は次の項目が
   * title で表示する（B779）。
   */
  noChangeNoteCreatable: '値が変更されていません。錨だけは作成できます。',
  noChangeNoteWithCreateAnchor: (year: string, thisTime: string): string =>
    `値が変更されていません。${thisTime}に歴史の錨だけを作成する場合は、［${year}に錨を作成］を押してください。`,
} as const;

/** 概算バイト数の言い方（`edit-plan.ts` の `formatApproximateBytes`）。数の整形は呼ぶ側。 */
export const APPROX_BYTES_STRINGS = {
  unknown: '不明',
  underOneKb: '1 KB 未満',
  kb: (amount: string): string => `約 ${amount} KB`,
  mb: (amount: string): string => `約 ${amount} MB`,
} as const;
