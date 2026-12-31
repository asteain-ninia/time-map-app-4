// 重なりの解決の画面の文。

export const CONFLICT_STRINGS = {
  title: '重なりの解決',
  /** 編集が止まっている理由。 */
  pausedBanner:
    '末端地物どうしの重なりが見つかったため、編集の確定を一時停止しています。各重なりで残す地物を選んでから適用してください。',
  repairBanner: '読み込む記録の重なった部分を取り除きます。表示された期間ごとに、残す地物を選んでから適用してください。',
  listHeading: '重なりの一覧',
  kindTerminalOverlap: '末端地物の重なり',
  stateUnresolved: '未選択',
  stateResolved: '選択済み',
  /** まだ選んでいない件数の、前と後ろの語。 */
  remainingPrefix: '未選択',
  remainingSuffix: '件',
  allResolved: 'すべての重なりで残す地物を選びました。適用できます。',
  /** 冒頭の文の言い換え。「末端地物」が初めての人には分からないので、用語集の説明を添える。 */
  pausedBannerParaphrase:
    '末端地物は「国境を持つ面」のことです。実際に形を持ち、隣と重なれない面のため、重なった部分をどちらに残すかを選んでください。',
} as const;

/** 解決した後に、状態行へ出す文。 */
export const RESOLVED_STRINGS = {
  /** 元に戻す操作の名前。 */
  undoLabel: '重なりの解消',
  /** 「アルラーク国とバアカの重なりを解消しました（1200年）」。 */
  one: (a: string, b: string, at: string): string => `${a}と${b}の重なりを解消しました（${at}）`,
  /** 2 件以上を解消したとき。名前は最初の 1 件だけを出し、残りは件数で言う。 */
  many: (a: string, b: string, rest: number, at: string): string =>
    `${a}と${b}ほか ${String(rest)} 件の重なりを解消しました（${at}）`,
  /** 作るはずの地物が全部覆われ、どの年にも残らなかったとき。上の文の後ろに続ける。 */
  neverCreated: (names: readonly string[]): string =>
    `${names.join('と')}は、すべての期間で全体がほかの地物に覆われたため、作成されませんでした。`,
  /** ［キャンセル］でやめたとき。 */
  cancelled: '重なりの解決を中止しました。一時停止していた編集は記録されていません。',
  /**
   * 輪郭・結合・所属変更の確定が止まっていたとき。ツールによって残るものが違うので、
   * 点とは言わない。
   */
  cancelledBackToTool:
    '重なりの解決を中止しました。編集は記録されていません。ツールは確定を押す前の状態に戻っています。',
  /** 追加・分割・穴あけの保存が止まっていたとき。点を打っている途中へ戻る。 */
  cancelledBackToDrawing:
    '重なりの解決を中止しました。編集は記録されていません。配置した頂点は残っています。頂点を追加するか、最後の頂点を取り消して形を修正できます。',
  /** 解決した結果が、元の記録と同じだったとき。記録しない。ツールは［キャンセル］と同じ所へ戻る。 */
  unchanged: '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。',
  unchangedBackToTool:
    '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。ツールは確定を押す前の状態に戻っています。',
  unchangedBackToDrawing:
    '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。配置した頂点は残っています。頂点を追加するか、最後の頂点を取り消して形を修正できます。',
} as const;

/** 記録せずに閉じ、ツールを確定の前へ戻したときの文の組（描いた点が残るか、対象が残るか）。 */
export const RESUMED_TEXT = {
  drawing: { cancelled: RESOLVED_STRINGS.cancelledBackToDrawing, unchanged: RESOLVED_STRINGS.unchangedBackToDrawing },
  tool: { cancelled: RESOLVED_STRINGS.cancelledBackToTool, unchanged: RESOLVED_STRINGS.unchangedBackToTool },
} as const;

/** 残す側を選ぶ欄。 */
export const POLICY_STRINGS = {
  prompt: '残す地物を選択',
  priorityPrefix: '優先',
  /** 残さない側がどうなるか。いつ戻るかは言わない。確定のしかたによって違うため。 */
  adjustNote: 'もう一方は重なった部分が取り除かれます。すべて重なっている期間は、存在しなくなります。',
  /** 修復のとき: 形が残らない差し引きは断るので、存在しなくなる年は作らない。 */
  adjustNoteRepair: 'もう一方は重なった部分が取り除かれます。取り除くと形が残らない場合は、残す地物を選び直してください。',
} as const;

/** 小さい地図。 */
export const PREVIEW_STRINGS = {
  ariaLabel: '重なりのプレビュー地図',
  legendPriority: '優先（そのまま残す）',
  legendRemaining: '調整後に残る領域',
  legendOverlap: '重なり（取り除かれる領域）',
  /** 残す側を選ぶ前に出す。 */
  chooseFirst: '残す地物を選ぶと、取り除かれる領域が表示されます。',
  /** 残す側を選ぶ前の灰色の凡例。 */
  legendNeutral: '残す側を選ぶ前の面',
} as const;

/** 小さい地図で見えない細さの重なりの説明。一覧で選んでいる行の中に出す。 */
export const THIN_OVERLAP_STRINGS = {
  /** 説明のまとまりの名前（読み上げ）。 */
  groupLabel: '細い重なりの説明',
  /**
   * 小さい地図で 1 ピクセルに満たないとき。`width` は「5.57 m」の形で、測地の設定が渡らなければ
   * 無い。
   */
  noticeSubpixel: (width: string | undefined): string =>
    width === undefined
      ? 'この重なりは、ミニマップでは 1 ピクセルより細いため、位置を赤い印で示しています。'
      : `重なりの幅は約 ${width} で、ミニマップでは 1 ピクセルより細いため、位置を赤い印で示しています。`,
  /** 小さい地図で 1 ピクセル以上あるが、両側の輪郭線に隠れるとき。 */
  noticeUnderOutline: (width: string | undefined): string =>
    width === undefined
      ? 'この重なりは、ミニマップでは輪郭線に隠れる細さのため、位置を赤い印で示しています。'
      : `重なりの幅は約 ${width} で、ミニマップでは輪郭線に隠れる細さのため、位置を赤い印で示しています。`,
  /** 本体の地図を倍率の上限まで拡大したときの見え方。上の文の後ろに続ける。 */
  atMaxZoomSubpixel: '地図を最大まで拡大しても、1 ピクセルより細いままです。',
  atMaxZoomUnderOutline: '地図を最大まで拡大しても、輪郭線に隠れる細さです。',
  atMaxZoomVisible: '地図を拡大すると見える太さです。',
  /** 細い重なりが 2 か所以上あるとき。 */
  morePieces: (count: number): string =>
    `細い重なりは ${String(count)} か所あります。拡大図は、いちばん幅の広い 1 か所です。`,
  /** 拡大図の名前（見出しと読み上げ）。 */
  figureLabel: '重なった部分の拡大図',
  /** 幅の向きだけを引き伸ばした図に添える。`times` は「60,000」の形。 */
  figureStretched: (times: string): string =>
    `細すぎて見えないため、幅の方向だけを約 ${times} 倍に引き伸ばしています。`,
  legendOverlap: '重なり',
  legendVertex: '頂点',
  legendSkipped: '飛ばした頂点',
  /**
   * 描いている面が、相手の頂点を飛ばして結んでいると確実に見分けられたときの直し方。
   * `drawn` は描いている面、`other` は相手、`count` は飛ばした頂点の数。
   */
  skipHint: (drawn: string, other: string, count: number): string =>
    `${drawn}の辺が、${other}の頂点を ${String(count)} 個飛ばして結んでいるため、その分だけ重なっています。重なりを作らないようにするには、キャンセルして、飛ばした頂点に吸着させて描き直してください。`,
} as const;

/** {@link ACTION_STRINGS.retryNext} が名前で言う行の数の上限。 */
const RETRY_ROWS_SHOWN = 3;

/** ボタン。 */
export const ACTION_STRINGS = {
  apply: '適用',
  /** 止まっていた確定をやめる。ツールは確定の前へ戻り、描いた点と選んだ対象は残る。 */
  cancel: 'キャンセル',
  /** ［適用］が押せない理由。 */
  applyDisabledHint: 'すべての重なりで残す地物を選ぶと適用できます。',
  /** 断られたときに、編集を捨てずに選び直す。 */
  retry: '選択し直す',
  retryUntried: 'まだ試していない選び方を表示',
  /** 断られた後、まだ試していない残し方があるとき。どの行を変えるかを言う。多ければ 3 行まで。 */
  retryNext: (changedRows: readonly string[]): string => {
    const shown = changedRows.slice(0, RETRY_ROWS_SHOWN).map((row) => `「${row}」`).join('');
    const rest = changedRows.length - RETRY_ROWS_SHOWN;
    return `残す地物の選び方を変更すると、確定できる場合があります。まだ試していない選び方を表示できます（確定できるかは未確認です）。今の選択から変更される行: ${shown}${rest > 0 ? `ほか${String(rest)}行` : ''}`;
  },
  /** 全部の選び方が断られたとき。 */
  retryNone: (total: number): string =>
    `試した ${String(total)} 通りはすべて確定できませんでした。キャンセルして形を修正してください。`,
  /** 行の呼び方（{@link ACTION_STRINGS.retryNext} など）。 */
  retryRowName: (a: string, b: string): string => `${a}／${b}`,
} as const;

/**
 * 選んだ結果で、上位領域がどの年にも無くなるときの確認。どの上位領域かの文は、ほかのツールと同じ
 * （`property/messages.ts` の `endHereImpactCascadedWhole`・
 * `endHereImpactCascadedRecordKept`）。
 */
export const VANISH_STRINGS = {
  title: '選択した内容で重なりを解決しますか',
  heading: '存在しなくなる上位領域',
} as const;

/** 使い方。枠は `shell/GuidePanel` を使う。 */
export const GUIDE_STRINGS = {
  heading: 'この画面の使い方',
  steps: [
    '重なりが見つかったため、確定を保留しています。',
    '各重なりで、残す側の末端地物を選びます。',
    'もう一方は、重なった部分が自動で取り除かれます。',
    'すべての重なりで残す地物を選ぶと［適用］できます。',
    'ミニマップで、どこがどれだけ重なっているかを確認できます。',
  ] as readonly string[],
  dismiss: '今後表示しない',
  close: '閉じる',
  reshow: '使い方を表示',
} as const;

/**
 * 削った形が作れなかったときの、何が起きたかの文。次にどうするかを
 * {@link ACTION_STRINGS.retryNext} か {@link ACTION_STRINGS.retryNone} で言うときは、
 * これだけを出す。{@link REJECTION_TEXT.untrimmable} の勧める選び方は、もう断られている。
 */
const untrimmableFact = (kept: string, trimmed: string): string =>
  `${kept}を残す選び方では、${trimmed}の重なった部分を取り除いた形を安全に作成できませんでした。`;

/** 適用が断られたときの、理由を言い分ける文（言い分けない理由は確定の手続きの文のまま出す）。 */
export const REJECTION_TEXT = {
  /**
   * 残す側を選ぶと、もう一方の形が作れない（多くは、全部覆われて何も残らない）。重なりが
   * 1 行だけなら「ほかの行」は無いので、削る側を残すように言う。
   */
  untrimmable: (kept: string, trimmed: string, rowCount = 1): string =>
    rowCount <= 1
      ? `${untrimmableFact(kept, trimmed)}${trimmed}を残す側に選ぶか、キャンセルして形を修正してください。`
      : `${untrimmableFact(kept, trimmed)}ほかの行の選択も影響する場合があります。選び直すか、キャンセルして形を修正してください。`,
  untrimmableFact,
} as const;

/** 地物の呼び名。 */
export const PARTICIPANT_NAME_STRINGS = {
  /** 「名前のない面（1500年に作成）」。 */
  unnamedWithYear: (kindWord: string, createdLabel: string): string =>
    `名前のない${kindWord}（${createdLabel}に作成）`,
  /** 作成の年が分からないとき（履歴に見つからない＝通常は起きない）。 */
  unnamed: (kindWord: string): string => `名前のない${kindWord}`,
  /** 同じ名前の地物を見分けるために作成の年を添える「州（900年に作成）」。 */
  namedWithYear: (name: string, createdLabel: string): string => `${name}（${createdLabel}に作成）`,
} as const;

/** 名前の無い地物の種別の語（`participant-name.ts`）。 */
export const PARTICIPANT_KIND_TEXT = {
  kindPoint: '点',
  kindLine: '線',
  kindLeaf: '面',
  kindAggregate: '面',
  /** 種類の分からない地物（どこにも見つからない）を呼ぶ語。 */
  unknownKind: '地物',
} as const;

/** 一覧の 1 行。 */
export const CONFLICT_ROW_TEXT = {
  timeSince: (from: string): string => `${from}から`,
  timeBetween: (from: string, until: string): string => `${from}から${until}になるまで`,
  timeSpanSeparator: '、',
  /** 2 件の名前のあいだ（前の空白も値に含む。後ろの空白は部品の側の {' '}）。 */
  participantSeparator: ' ／',
  /** ［まだ試していない選び方を表示］が、利用者が自分で選んだ残し方から残す地物を変えた行の印。 */
  changedFromOwnChoice: '自分で選んだ残し方から変更',
} as const;
