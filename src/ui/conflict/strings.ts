// UI layer (U35 / conflict): Japanese UI text for the conflict-resolution modal,
// centralised (FR-115, 技術方針 5.5「i18n 抽象なし方針」).
//
// Every user-visible string the modal, list, policy controls, guide and error
// banner show lives here as a plain constant. No component hardcodes a literal
// inline (教訓 5.19: 表示文言・分岐識別子は定数を経由する). A future localisation
// unit (FR-7.2) forks this single module — there is no i18n abstraction layer.

/** Modal chrome: title, paused-confirmation banner, list/section headings. */
export const CONFLICT_STRINGS = {
  /** Modal title. */
  title: '重なりの解決',
  /**
   * The paused-confirmation banner (FR-62): tells the user the edit is held
   * because terminal features overlap, so they know confirmation is suspended.
   */
  pausedBanner:
    '末端地物どうしの重なりが見つかったため、編集の確定を一時停止しています。各重なりで残す地物を選んでから適用してください。',
  repairBanner: '読み込む記録の重なった部分を取り除きます。表示された期間ごとに、残す地物を選んでから適用してください。',
  /** List section heading. */
  listHeading: '重なりの一覧',
  /** Column header: in-story time. */
  colTime: '作中時間',
  /** Column header: the two terminal feature names. */
  colFeatures: '重なっている末端地物',
  /** Column header: conflict kind. */
  colKind: '種類',
  /** Column header: resolution state. */
  colState: '状態',
  /** The single conflict-kind label in scope (FR-26: terminal overlap only). */
  kindTerminalOverlap: '末端地物の重なり',
  /** Resolution state: not yet chosen. */
  stateUnresolved: '未選択',
  /** Resolution state: a priority feature was chosen. */
  stateResolved: '選択済み',
  /** Remaining-unresolved counter prefix (受け入れ基準 2: 未選択の件数が一目で分かる). */
  remainingPrefix: '未選択',
  /** Remaining-unresolved counter suffix. */
  remainingSuffix: '件',
  /** All conflicts resolved message. */
  allResolved: 'すべての重なりで残す地物を選びました。適用できます。',
  /**
   * 冒頭の文の **言い換え**（増分 8E / 設計書 §E.1 の V13・§H.1）。冒頭の文そのものは
   * 変えない（文言の総点検は 8E の後半でまとめて行う）。「末端地物」が初見では読めない
   * ので、用語集の説明文をそのまま添える。
   */
  pausedBannerParaphrase:
    '末端地物は「国境を持つ面」のことです。実際に形を持ち、隣と重なることができない面のため、重なった部分をどちらに残すかを選んでください。',
} as const;

/**
 * 解決を適用したあとに状態行へ出す文（増分 8E / 設計書 §E.1 の V13 ⑦）。
 * 「何をしたか」を過去形で言い切り、どの年の話かを添える（§H.5）。
 */
export const RESOLVED_STRINGS = {
  /** 元に戻す枠に出す操作名（設計書 §E.1 の V13「元に戻せます: 重なりの解消（Ctrl+Z）」）。 */
  undoLabel: '重なりの解消',
  /** 「アルラーク国とバアカの重なりを解消しました（1200年）」。 */
  one: (a: string, b: string, at: string): string => `${a}と${b}の重なりを解消しました（${at}）`,
  /** 2 件以上を解消したとき（2 回目からの質問で答えた組も数える）。名前は最初の 1 件だけ出し、残りは件数で言う。 */
  many: (a: string, b: string, rest: number, at: string): string =>
    `${a}と${b}ほか ${String(rest)} 件の重なりを解消しました（${at}）`,
  /** 確定で新しくできるはずだった地物が、解決で全部覆われ、どの年にも残らなかったとき（B738）。上の文の後ろへ続ける。 */
  neverCreated: (names: readonly string[]): string =>
    `${names.join('と')}は、すべての期間で全体がほかの地物に覆われたため、作成されませんでした。`,
  /**
   * 板の［キャンセル］で重なりの解決をやめたとき。止まっていた編集は記録されない
   * （何が起きたか → どうなったか）。成功でも失敗でもないので中立の色で出す。
   */
  cancelled: '重なりの解決を中止しました。一時停止していた編集は記録されていません。',
  /**
   * 輪郭・結合・所属変更の確定が止まっていたとき（B491）。穴・飛び地の点を打っている途中か、対象を選んだ所へ
   * 戻る。道具によって残るものが違うので、点とは言わない。
   */
  cancelledBackToTool:
    '重なりの解決を中止しました。編集は記録されていません。ツールは確定を押す前の状態に戻っています。',
  /**
   * 追加（面・線・点）・分割・穴あけの保存が止まっていたとき（B491）。点を打っている途中へ戻るので、
   * 何が残っていて次に何ができるかまで言う。
   */
  cancelledBackToDrawing:
    '重なりの解決を中止しました。編集は記録されていません。配置した頂点は残っています。頂点を追加するか、最後の頂点を取り消して形を修正できます。',
  /**
   * 解決した結果が元の記録と同じだったとき（B519。開始年の変更の断りと同じ言い方）。記録も取り消しの 1 回も増えない。
   * 道具は［キャンセル］と同じ所へ戻るので、残っているものの言い分けも同じ。
   */
  unchanged: '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。',
  unchangedBackToTool:
    '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。ツールは確定を押す前の状態に戻っています。',
  unchangedBackToDrawing:
    '重なりを解決しても各時点の記録は元と変わらないため、編集は記録されていません。配置した頂点は残っています。頂点を追加するか、最後の頂点を取り消して形を修正できます。',
} as const;

/** 記録せずに画面を閉じて、止まっていた道具を確定を押す前へ戻したときの文の組（描いた点が残るか、道具の対象が残るか）。 */
export const RESUMED_TEXT = {
  drawing: { cancelled: RESOLVED_STRINGS.cancelledBackToDrawing, unchanged: RESOLVED_STRINGS.unchangedBackToDrawing },
  tool: { cancelled: RESOLVED_STRINGS.cancelledBackToTool, unchanged: RESOLVED_STRINGS.unchangedBackToTool },
} as const;

/** Resolution-policy control labels (FR-63: choose the priority feature). */
export const POLICY_STRINGS = {
  /** Prompt above the two priority choices. */
  prompt: '残す地物を選択',
  /** Radio/label prefix for the priority (kept-whole) feature. */
  priorityPrefix: '優先',
  /**
   * Description of what happens to the non-priority feature. 存在しなくなる期間の終わり（再び存在する年）は言わない。
   * 形を変える確定では、残した地物の形が変わる年に戻るが、その年だけを調べる確定（右サイドバーの保存）では、
   * 取り除かれた地物の次の歴史の錨まで戻らない。
   */
  adjustNote: 'もう一方は重なった部分が取り除かれます。すべて重なっている期間は、存在しなくなります。',
  /** 修復のとき（B91）: 形が残らない差し引きは断るので、存在しなくなる年は作らない。 */
  adjustNoteRepair: 'もう一方は重なった部分が取り除かれます。取り除くと形が残らない場合は、残す地物を選び直してください。',
} as const;

/** Minimap preview labels and region descriptions (FR-63 描き分け). */
export const PREVIEW_STRINGS = {
  /** Accessible label of the minimap canvas region. */
  ariaLabel: '重なりのプレビュー地図',
  /** Legend: the priority (kept-whole) feature. */
  legendPriority: '優先（そのまま残す）',
  /** Legend: the adjusted (trimmed) feature's remaining area. */
  legendRemaining: '調整後に残る領域',
  /** Legend: the overlap area that is removed from the adjusted feature. */
  legendOverlap: '重なり（取り除かれる領域）',
  /** Shown before a priority is chosen. */
  chooseFirst: '残す地物を選ぶと、取り除かれる領域が表示されます。',
  /**
   * 凡例: 残す側を選ぶ前の灰色（増分 8E / N-17）。選ぶ前のミニマップは両方の面を同じ灰色で
   * 描くので、その色が何なのかを凡例に足す（選んだあとは出さない）。
   */
  legendNeutral: '残す側を選ぶ前の面',
} as const;

/** {@link ACTION_STRINGS.retryNext} が名前で言う行の数の上限。 */
const RETRY_ROWS_SHOWN = 3;

/** Action buttons (FR-63 / 受け入れ基準 5・7). */
export const ACTION_STRINGS = {
  /** Apply (confirm) button. Disabled until every conflict has a policy. */
  apply: '適用',
  /**
   * Cancel button: abandons the paused confirmation (nothing is recorded). 道具の確定が止まっていたなら、
   * 道具は確定を押す前へ戻り、描いた点・選んだ対象は残る（B491）。
   */
  cancel: 'キャンセル',
  /** Title shown on the disabled apply button explaining why. */
  applyDisabledHint: 'すべての重なりで残す地物を選ぶと適用できます。',
  /**
   * Retry button shown in the rejection banner (FR-115 行き止まり解消): re-enters
   * the resolving phase so the user can pick different policies and apply again,
   * WITHOUT abandoning the paused edit (cancel) — the rejected drafts are spent
   * (教訓 5.2) so the user starts the re-pick fresh.
   */
  retry: '選択し直す',
  retryUntried: 'まだ試していない選び方を表示',
  /**
   * 断られた後、まだ試していない選び方が残っているとき（B468）。［まだ試していない選び方を表示］で
   * 置く選び方が、利用者が自分で選んだ残し方からどの行を変えるかを言う。行は「地物／地物」で呼び、多ければ 3 行
   * までにする。
   */
  retryNext: (changedRows: readonly string[]): string => {
    const shown = changedRows.slice(0, RETRY_ROWS_SHOWN).map((row) => `「${row}」`).join('');
    const rest = changedRows.length - RETRY_ROWS_SHOWN;
    return `残す地物の選び方を変更すると、確定できる場合があります。まだ試していない選び方を表示できます（確定できるかは未確認です）。自分で選んだ残し方から変更される行: ${shown}${rest > 0 ? `ほか${String(rest)}行` : ''}`;
  },
  /** 全部の選び方が断られたとき。 */
  retryNone: (total: number): string =>
    `試した ${String(total)} 通りはすべて確定できませんでした。キャンセルして形を修正してください。`,
  /** 行を「地物／地物」で呼ぶ（{@link ACTION_STRINGS.retryNext} ほか）。 */
  retryRowName: (a: string, b: string): string => `${a}／${b}`,
} as const;

/**
 * 選んだ結果で上位領域がどの年にも存在しなくなるとき、記録する前に出す確認（B576）。どの上位領域かの文は、ほかのツールの
 * 確認と同じ（`property/messages.ts` の `endHereImpactCascadedWhole`・`endHereImpactCascadedRecordKept`）。
 */
export const VANISH_STRINGS = {
  title: '選択した内容で重なりを解決しますか',
  heading: '存在しなくなる上位領域',
} as const;

/**
 * First-time guide (FR-118). Japanese only (FR-115).
 *
 * **形は共有の器（`shell/GuidePanel`）が持つ**（増分 6）。ここは「重なり解決の使い方」
 * という中身だけを持ち、初回起動のガイド（`shell/strings.ts` の `FIRST_RUN_GUIDE`）と
 * 同じ器を通る ―― 器を写して 2 枚にすると、閉じ方だけが 1 枚で違う、が必ず起きる
 * （教訓 5.44）。
 */
export const GUIDE_STRINGS = {
  /** Guide heading. */
  heading: 'この画面の使い方',
  /** Step-by-step body lines (read in order). */
  steps: [
    '重なりが見つかったため、確定を保留しています。',
    '各重なりで、残す側の末端地物を選びます。',
    'もう一方は、重なった部分が自動で取り除かれます。',
    'すべての重なりで残す地物を選ぶと［適用］できます。',
    'ミニマップで、どこがどれだけ重なっているかを確認できます。',
  ] as readonly string[],
  /** Dismiss-and-suppress button. */
  dismiss: '今後表示しない',
  /** Close-without-suppress button (keep showing next time). */
  close: '閉じる',
  /** Re-show the guide control label (when suppressed). */
  reshow: '使い方を表示',
} as const;

/**
 * 削った形が作れなかった断りの、何が起きたかだけの文。次にどうするかを別の文（{@link ACTION_STRINGS.retryNext}・
 * {@link ACTION_STRINGS.retryNone}）で言う場面ではこれだけを出す。{@link REJECTION_TEXT.untrimmable} の「削る側を
 * 残す側に選ぶか」は、その選び方がもう断られた後では合わない（B468）。
 */
const untrimmableFact = (kept: string, trimmed: string): string =>
  `${kept}を残す選び方では、${trimmed}の重なった部分を取り除いた形を安全に作成できませんでした。`;

/** 適用が断られたときの、理由を言い分ける文（言い分けない理由は確定の手続きの文のまま出す）。 */
export const REJECTION_TEXT = {
  /**
   * 残す側を選ぶと、もう一方の形が作れない（多くは、全部覆われて何も残らない。B130）。
   * 重なりが 1 行だけなら「ほかの行」は無いので、削る側を残す選び直しを言う。
   * 2 行以上なら、名指しの行だけ選び直して進める場合と、ほかの行の選び直しが要る場合がある。
   */
  untrimmable: (kept: string, trimmed: string, rowCount = 1): string =>
    rowCount <= 1
      ? `${untrimmableFact(kept, trimmed)}${trimmed}を残す側に選ぶか、キャンセルして形を修正してください。`
      : `${untrimmableFact(kept, trimmed)}ほかの行の選択も影響する場合があります。選び直すか、キャンセルして形を修正してください。`,
  untrimmableFact,
} as const;

/** 画面に出す言葉（教訓 5.19: 文言は定数を経由する）。 */
export const PARTICIPANT_NAME_STRINGS = {
  /** 「名前のない面（1500年に作成）」。 */
  unnamedWithYear: (kindWord: string, createdLabel: string): string =>
    `名前のない${kindWord}（${createdLabel}に作成）`,
  /** 作成の年が分からないとき（履歴に見つからない＝通常は起きない）。 */
  unnamed: (kindWord: string): string => `名前のない${kindWord}`,
  /** 同じ名前の地物を見分けるために作成の年を添える「州（900年に作成）」。 */
  namedWithYear: (name: string, createdLabel: string): string => `${name}（${createdLabel}に作成）`,
} as const;

/** 名前の無い地物を呼ぶ「何であるか」の語（`participant-name.ts` の `UNNAMED_KIND_WORD` / `UNKNOWN_KIND_WORD`）。 */
export const PARTICIPANT_KIND_TEXT = {
  kindPoint: '点',
  kindLine: '線',
  kindLeaf: '面',
  kindAggregate: '面',
  /** 種類の分からない地物（どこにも見つからない）を呼ぶ語。 */
  unknownKind: '地物',
} as const;

/** 重なりの一覧の 1 行（`model.ts` / `ConflictResolutionModal.tsx`）。 */
export const CONFLICT_ROW_TEXT = {
  timeSince: (from: string): string => `${from}から`,
  timeBetween: (from: string, until: string): string => `${from}から${until}になるまで`,
  timeSpanSeparator: '、',
  /** 2 件の名前のあいだ（前の空白も値に含む。後ろの空白は部品の側の {' '}）。 */
  participantSeparator: ' ／',
  /** ［まだ試していない選び方を表示］が、利用者が自分で選んだ残し方から残す地物を変えた行の印（B468）。 */
  changedFromOwnChoice: '自分で選んだ残し方から変更',
} as const;
