// UI layer (U39): centralised Japanese text for the file-operation UI (FR-115 /
// NFR 5.7). Every user-visible string the file-ops flows show lives here as a
// constant; no component / handler hardcodes a literal inline (教訓 5.19). A
// future localisation unit forks this single module (no i18n abstraction layer).

import { FEATURE_NAME_TEXT } from '../strings';

/** 世界を一周する領土リングの知らせで、名前を並べる形の数（B660）。 */
const WORLD_CIRCLING_RINGS_SHOWN = 3;

/** ダイアログが受け持っている間はドロップを予約しない（B416）。 */
export const FILE_DROP_STRINGS = {
  blockedByDialog: '確認や設定などの画面が開いているため、ドロップしたファイルを開きませんでした。',
} as const;

/** 窓を閉じる操作を受けられなかった理由（B473）。 */
export const CLOSE_REFUSED_STRINGS = {
  blockedByDialog: '確認や設定などの画面が開いているため、終了しませんでした。',
  blockedByFileOperation: 'ファイルの処理が完了していないため、終了しませんでした。',
} as const;

/** The unsaved-changes warning dialog (FR-107, 3 択). */
export const UNSAVED_STRINGS = {
  title: '未保存の変更があります',
  drawingDiscard: '切り替え時に作成中の形を破棄して続行',
  drawingDiscardQuit: '作成中の形を破棄して終了',
  /**
   * 文書の入れ替え前の 1 枚の確認の題と本文。失うもの（未保存の変更・道具の
   * 描きかけ・右の欄の入力・一覧の入力・設定の入力・重なりの解決を待つ変更・計算中の変更）の組み合わせで文を作る。
   * 組み合わせごとに文を書き分けると種類が増えるたびに倍になるため、部品から
   * 組む（所有者の決まり 2026-12-20 で一覧の入力、B447 で設定の入力が加わった）。
   */
  replacementTitle: (lost: {
    readonly dirty: boolean;
    readonly drawing: boolean;
    readonly property: boolean;
    readonly ledger: boolean;
    readonly settings?: boolean;
    readonly pausedChange?: boolean;
    readonly calculatingEdit?: boolean;
  }): string => {
    const items = [
      ...(lost.dirty ? ['未保存の変更'] : []),
      ...(lost.drawing ? ['作成中の形'] : []),
      ...(lost.property ? ['右サイドバーの未確定の変更'] : []),
      ...(lost.ledger ? ['一覧の未確定の変更'] : []),
      ...(lost.settings ? ['設定の未確定の変更'] : []),
      ...(lost.pausedChange ? ['未解決の重なり'] : []),
      ...(lost.calculatingEdit ? ['計算中の変更'] : []),
    ];
    const joined = items.length <= 2 ? items.join('と') : items.join('・');
    return `${joined}があります`;
  },
  replacementBody: (lost: {
    readonly dirty: boolean;
    readonly drawing: boolean;
    readonly property: boolean;
    readonly ledger: boolean;
    readonly settings?: boolean;
    readonly pausedChange?: boolean;
    readonly calculatingEdit?: boolean;
  }, quit = false): string => {
    const drafts = [
      ...(lost.drawing ? [lost.property || lost.ledger || lost.settings || lost.pausedChange || lost.calculatingEdit ? 'ツールで作成中の形' : '作成中の形'] : []),
      ...(lost.property ? ['右サイドバーの未確定の変更'] : []),
      ...(lost.ledger ? ['一覧で入力中の内容'] : []),
      ...(lost.settings ? ['設定の画面の未確定の変更'] : []),
      ...(lost.pausedChange ? ['重なりの解決待ちの変更'] : []),
      ...(lost.calculatingEdit ? ['計算が終わっていない変更'] : []),
    ];
    const prefix = lost.dirty ? '保存するのは確定済みの変更だけです。' : '';
    return quit
      ? `${prefix}終了すると、${drafts.join('と')}は失われます。`
      : `${prefix}新しいプロジェクトに切り替わると、${drafts.join('と')}は失われます。`;
  },
  discardDrafts: '切り替え時に未確定の変更を破棄して続行',
  discardDraftsQuit: '未確定の変更を破棄して終了',
  staleReplacement: '確認後にプロジェクトや未確定の変更が更新されたため、切り替えを中止しました。',
  staleQuit: '確認後にプロジェクトや未確定の変更が更新されたため、終了を中止しました。',
  /** Body shown above the three choices. */
  body: '未保存の変更があります。操作を選択してください。',
  /** 保存: save (necessarily 名前を付けて保存 when no path), then continue on success. */
  save: '保存して続行',
  saveQuit: '保存して終了',
  /** 保存せず続行: discard and continue. */
  discard: '保存せずに続行',
  discardQuit: '保存せずに終了',
  /** キャンセル: abort, keep current state. */
  cancel: 'キャンセル',
  /**
   * 「保存して続行」で **どのファイルへ書くのか**（A3）。この枝は 開く / 新規 /
   * ドラッグ＆ドロップ / × / Alt+F4 / OS シャットダウン の 6 経路すべてが通るのに、
   * これまで行き先を一度も見せていなかった。上書き確認と同じことを、押す前に見せる。
   */
  destinationLabel: '保存先',
  /** 保存先がまだ決まっていない（押すと「名前を付けて保存」になる）。 */
  destinationUndetermined: '未確定（「名前を付けて保存」になります）',
} as const;

/**
 * 上書き保存の確認（設計書 §H.6 / 実装計画 増分 1 の中身 3）。
 *
 * **Ctrl+S は確認なく読み込み元を上書きしていた**（V12）。実データのフル版と間引き版を
 * 取り違えたまま保存する事故は、これが原因で起きる（開発ガイド §5.48 の再発防止の UI 側）。
 * このセッションでそのファイルへ初めて上書きするときだけ、行き先の名前を見せて聞く。
 * 2 回目からは聞かない（毎回聞くと確認が儀式になり、読まずに押すようになる）。
 */
export const OVERWRITE_STRINGS = {
  title: '上書き保存の確認',
  /** 行き先のファイル名を必ず含める（何を上書きするのかが分からないと確認の意味がない）。 */
  body: (fileName: string): string => `${fileName} に上書き保存します。よろしいですか？`,
  /** 行き先のフルパス（同名ファイルの取り違えはここでしか見分けられない）。 */
  pathLabel: '保存先',
  confirm: '上書き保存する',
  cancel: 'キャンセル',
  /** 状態行に出す結果（成功）。 */
  saved: (fileName: string): string => `保存しました（${fileName}）`,
  /** 状態行に出す結果（保存はできたが、バックアップの世代を作れなかった。B612）。 */
  savedWithoutBackup: (fileName: string): string =>
    `保存しました（${fileName}）。バックアップは作成できませんでした。保存先の空き容量と書き込みの権限を確認してください。`,
  /** 状態行に出す結果（利用者がやめた）。 */
  cancelled: '保存をキャンセルしました。ファイルは変更されていません。',
  /**
   * 状態行に出す結果（未保存の変更が無いので上書き保存で書かなかった。バグ狩り 2026-11-08-3 の 1-5）。
   * 書き直すと世代の控えが 1 つ増え、前の作業の世代が押し出されるので書かない。
   */
  noChanges: '変更はありません。ファイルは更新されていません。',
  /** 状態行に出す結果（保存できなかった）。 */
  failed: '保存できませんでした。保存先が利用可能か確認してください。',
  /**
   * 状態行に出す結果（保存できなかった・main が理由を返したとき）。**OS の警告ボックスは
   * 出さない**（同じ失敗を 2 か所で知らせていた＝設計書 §H.5「唯一の常設の場所」に反する）。
   */
  failedWith: (reason: string): string =>
    `保存できませんでした: ${reason} 保存先が利用可能か確認してください。`,
  /** 保存の途中で例外になり、理由の文が取れなかったときの理由の代わり。 */
  failedUnknownReason: '原因が不明です。',
  /** 上の例外を診断ログに書くときの文。元の文は一緒に書く原因に入る。 */
  logException: '保存の処理の途中で例外が発生しました。',
  /**
   * 状態行に出す結果（確認の間に保存先が変わったので中止した = A2）。**確認した先と
   * 別のファイルへ書くくらいなら、何もしないほうがよい。**
   */
  destinationChanged:
    '保存先が変更されたため、中止しました。再度保存を実行し、保存先を確認してください。',
  /**
   * 状態行に出す結果（保存を頼んだあと、書く前に別のファイルを開いた・新規にしたので、やめた。B197）。
   * 頼まれたのは前のファイルの保存なので、いま開いているファイルへは書かない。
   */
  documentChanged: '保存の待機中に開いているファイルが変更されたため、保存を中止しました。どのファイルにも書き込んでいません。',
} as const;

/**
 * 保存の直前に、年をまたぐ所属の食い違いを見せて聞く板（増分 7 の手直し 2 回目 / B67）。
 * **保存を止めて行き止まりにしない**ので、［このまま保存する］で書ける。書いたファイルは
 * 次に開くときに読み込みの修復を聞かれる（それを先に言う）。
 */
export const PRE_SAVE_STRINGS = {
  title: '保存前の確認',
  intro:
    '次の地物は、年によって所属の記録が一致していません。このまま保存すると、次回開いたときに修復の確認が表示されます。',
  /** 行が多いときの畳み（先頭の数行だけ見せる）。 */
  more: (count: number): string => `ほか ${String(count)} 件`,
  /**
   * 次に開くと修復の板が出て、各行の先頭（既定）の方法は上の各行の「→」に書いたとおりに
   * その区間だけを直す（増分 7 の手直し 3 回目 1-3。すべての年から削除方法は既定にしていない）。
   */
  confirm: 'このまま保存する（次回開いたときに、上の「→」のとおりに修復できます）',
  cancel: 'キャンセル',
} as const;

/** 修復の板を通して読み込んだ結果の件数。 */
export interface RepairSummary {
  /** 修復した不整合の行の数。 */
  readonly repaired: number;
  /** 捨てた記録の数。 */
  readonly discarded: number;
  /** 「そのまま残す」を選んだ数（同じ地物・同じ組は年が違っても 1 つ）。 */
  readonly kept: number;
}

/** The load-time consistency auto-repair UI (FR-106). */
export const REPAIR_STRINGS = {
  title: '読み込みデータの不整合',
  /**
   * Intro shown above the per-inconsistency list.
   *
   * 増分 8D: 直し方が 1 つしか無い行はラジオを出さなくなったので、「各項目の修復方法を
   * 選んでください」は事実と合わなくなった（選ぶ行は一部だけ）。挙動に合わせて直した
   * （言い回しの総点検は増分 8E）。
   */
  intro: '読み込んだデータに次の不整合が見つかりました。それぞれの修復方法を確認してください。',
  /** 直し方が 1 つしか無い行の頭（増分 8D / N-22）。 */
  fixLabel: '修復内容: ',
  /** 直し方が 2 つ以上ある行の見出し（増分 8D。行ごとに冒頭の説明文を繰り返さない）。 */
  chooseLegend: '修復方法を選択してください',
  /** Apply the chosen repairs and continue loading. */
  apply: '修復して読み込む',
  /** Abort: do not load (修復せず読み込まない). */
  abort: '読み込みを中止',
  /** Shown when a repair did not fully resolve the data (受け入れ基準 3 末項). */
  unresolved: '選択した修復ではすべての不整合を解消できませんでした。別の方法を選んでください。',
  /**
   * Final notice when even the SECOND repair attempt could not make the data
   * consistent (or the retry was cancelled): the load is aborted rather than
   * silently loading inconsistent data (FR-106 / 教訓 5.22 確定までドメインを破壊しない).
   */
  abortedUnresolved:
    '不整合を解消できなかったため、読み込みを中止しました。データは変更されていません。',
  /**
   * 修復の板を通して読み込んだ結果。状態行に 1 回で出す（状態行は置き換えなので、分けると先の知らせが消える）。
   * - 修復した不整合の件数（B470）。全部を「そのまま残す」にしたら言わない。
   * - 捨てた記録の件数（黙って捨てない）。捨てるのは次の 2 つの修復で、同じ年に地物自身の年表の記録と食い違っていた、
   *   ほかの所の記録。孤立した歴史の行の「各地物に自分の年表を作って残す」では孤立した歴史の中の記録、置き場の行の
   *   「下位領域ごとの歴史の錨へ移す」（B58）では上位領域の歴史の錨の中の記録。
   * - 「そのまま残す」を選んだ件数。記録は何も変えていないので、次に開くときにもう一度聞くことと、子を持つ面の
   *   整え方を言う（所属の道具は、存在期間の違う親子では断るので、整え方としては言わない）。
   */
  loaded: ({ repaired, discarded, kept }: RepairSummary): string =>
    [
      repaired > 0 ? `不整合 ${String(repaired)} 件を修復して読み込みました。` : '読み込みました。',
      discarded > 0
        ? `同じ年に別の記録があった古い記録 ${String(discarded)} 件は、地物自身の歴史の錨の記録を残して破棄しました。`
        : '',
      kept > 0
        ? `変更せずに残した記録 ${String(kept)} 件は、次回開くときに再度確認します（下位領域を持つ面は「直轄領を生成」を選ぶと修復できます）。`
        : '',
    ].join(''),
  /**
   * 開くときに、上位領域の歴史の錨の中に書かれていた下位領域の記録を、下位領域ごとの歴史の錨へ移した件数（B58。
   * 計画 §2 の案 C。修復のダイアログを出さずに当てて 1 回言う）。名前は並べず件数で言う。状態行に収まるよう短くした。
   */
  movedToOwnSeries: (count: number): string =>
    `下位領域 ${String(count)} 件の記録を、それぞれの歴史の錨へ移動しました。`,
  /** B324: 確認板では聞かず、開いた後に件数だけ知らせる。 */
  unsharedSeams: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.unsharedSeam} ${String(count)} 件をそのまま残しました。`,
  /** B897: ファイルのベースマップの画像が壊れていて、同梱の地図に替わった。 */
  baseMapUnusable: 'ファイルに保存されているベースマップを読み込めないため、アプリに同梱の地図を表示しています。',
  brokenTerritoryRings: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing} ${String(count)} 件をそのまま残しました。`,
  /** B420: 長さ 0 の辺を持つ線情報。開いた後に件数だけ知らせる。 */
  lineZeroLengthEdges: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.lineZeroLengthEdge} ${String(count)} 件をそのまま残しました。`,
  /** B660: 世界を一周する領土リングを持つ形の呼び方（「「南極大陸」の1900年の形」）。名前が空なら「名前のない地物」。 */
  worldCirclingRingShape: (featureName: string, atLabel: string): string =>
    `${FEATURE_NAME_TEXT.quoted(featureName)}の${atLabel}の形`,
  /**
   * B660: 普通の輪と記録されたまま世界を一周する領土リングを、開いた後に知らせる。壊れた領土リングの件数とは分け、どの地物のどの年の
   * 形かを言う（`shapes` は {@link REPAIR_STRINGS.worldCirclingRingShape} の並び）。状態行に収まるよう、名前は 3 件まで
   * 並べ、残りは件数にまとめる。
   */
  worldCirclingRings: (shapes: readonly string[]): string => {
    const shown = shapes.slice(0, WORLD_CIRCLING_RINGS_SHOWN);
    const rest = shapes.length - shown.length;
    const listed = rest > 0 ? [...shown, `ほか ${String(rest)} 件`] : shown;
    return `${INCONSISTENCY_LABEL_TEXT.worldCirclingRing} ${String(shapes.length)} 件をそのまま残しました（${listed.join('、')}）。塗りと面積を正しく表示できないため、面のツールで描き直してください。極を含む面は、地図の端まで下ろさずに、世界を一周する輪郭のまま描けます。`;
  },
  /** Field labels for one inconsistency row. */
  fieldTime: '作中時刻',
  fieldRange: '時間範囲',
} as const;

/**
 * ファイルを開けなかったときの断り（B596。組み立ては `load-flow.ts` の `loadRejectionNotice`）。
 * バックアップは残っていないこともあるので、開けると言い切らない。別のファイルを開いている間の
 * 一覧はそのファイルのものなので、ファイルの選び直し（{@link BACKUP_LIST_STRINGS} の `pickOther`）まで言う。
 */
export const LOAD_REJECTION_STRINGS = {
  file: {
    notOpened: (name: string): string => `「${name}」を開けませんでした。`,
    openBackup:
      'バックアップが残っていれば、［ファイル］メニューの［バックアップから開く］から以前の内容を開けます。',
    pickThenOpenBackup:
      'バックアップが残っていれば、［ファイル］メニューの［バックアップから開く］で［別のファイルを選択…］を押し、このファイルを選択すると、一覧から以前の内容を選択して開けます。',
  },
  /** 開こうとしたのが世代（バックアップ）だったとき。名前は元の保存ファイルのもの。 */
  backup: {
    notOpened: (name: string): string => `「${name}」のバックアップを開けませんでした。`,
    openBackup:
      'ほかのバックアップが残っていれば、［ファイル］メニューの［バックアップから開く］から選択して開けます。',
    pickThenOpenBackup:
      'ほかのバックアップが残っていれば、［ファイル］メニューの［バックアップから開く］で［別のファイルを選択…］を押し、元のファイルを選択すると、一覧から選択して開けます。',
  },
} as const;

/**
 * 「バックアップから開く」の世代の一覧（増分 8D / 設計書 §E.1 の V14 の手順 (a)）。
 * 保存のたびに保存ファイルの隣へ残る世代を、日時・大きさ・地物数で並べて選ばせる。
 */
export const BACKUP_LIST_STRINGS = {
  title: 'バックアップから開く',
  /** 一覧の上の 1 文。どのファイルの世代かを必ず出す（同名の取り違えを防ぐ）。 */
  intro: (sourceName: string): string =>
    `${sourceName} を保存したときの世代です。選択すると、その時点の内容を開きます。`,
  /** 開いたあとどうなるかを先に言う（保存先にはならない）。 */
  note: '開いた内容は元のファイルを上書きしません。最初の保存は「名前を付けて保存」になります。',
  /** 世代が 1 つも無いとき。 */
  empty: '戻せる世代はまだありません。保存するたびに 1 世代ずつ残ります。',
  /**
   * どのファイルの世代を見ればよいか分からないとき（増分 8D の手直し）。新規のとき・元の
   * ファイルが壊れて開けなかったとき。「無い」とは言わない（隣に世代が残っていることがある）。
   */
  noBasis: '開いているファイルがありません。元のファイルを選択すると、保存された世代を一覧表示します。',
  /** 元のファイルを主プロセスのダイアログで選ばせるボタン。 */
  pickSource: '元のファイルを選択…',
  /** 一覧が出ているときに、別のファイルの世代へ選び直す（増分 8D の再手直し）。 */
  pickOther: '別のファイルを選択…',
  columnSavedAt: '保存日時',
  columnSize: '大きさ',
  columnFeatures: '地物数',
  /** 地物数が読めなかった世代。 */
  unknownFeatures: '—',
  /** 地物数をまだ数えている世代（増分 8D の手直し。一覧を先に出し、後から埋める）。 */
  countingFeatures: '…',
  /** 地物数の表示。 */
  features: (count: number): string => `${String(count)} 件`,
  /** 行のボタンの読み上げ名（押すと開く）。 */
  openRow: (savedAt: string): string => `${savedAt} の世代を開く`,
  cancel: 'キャンセル',
} as const;

/** 件数つきの方法の文（{@link repairOptionText}）。 */
export const REPAIR_OPTION_TEXT = {
  dropOverlapTarget: (name: string): string =>
    `対象の1番目（${name}）を、すべての年の記録ごと読み込みから除外します。`,
  dropOrphanHistoryWithCount: (members: number): string =>
    members === 0
      ? '持ち主のない空の歴史を読み込みから除外します。'
      : `持ち主のない歴史（中に地物の記録 ${String(members)} 件）を、中身ごと読み込みから除外します（中の地物も削除されます）。`,
} as const;

/** 読み込みの修復の板（`repair-flow.ts`）。対象の呼び方と、細かい理由の組み立て。 */
export const REPAIR_FLOW_TEXT = {
  /** 「種類（対象: …）」。 */
  describe: (label: string, target: string): string => `${label}（対象: ${target}）`,
  /** 対象の名前を並べるときの区切り。 */
  listSeparator: '、',
  historyOf: (label: string): string => `${label}の歴史`,
  unknownNameTarget: '名称不明の地物',
  orphanEmpty: '持ち主のない空の歴史',
  orphanMore: (rest: string): string => ` ほか ${rest} 件`,
  orphanWithMembers: (shown: string, more: string): string =>
    `持ち主のない歴史（中の地物: ${shown}${more}）`,
  unnamedCount: (count: string): string => `名前のない地物 ${count} 件`,
  unknownCount: (count: string): string => `名称不明の地物 ${count} 件`,
  missingVertices: (count: string): string => `存在しない頂点を ${count} 個参照しています。`,
  vertexDiverges: '同じ頂点の座標が歴史によって異なります。',
  duplicateHistories: (count: string): string => `同じ地物の歴史が ${count} 件あります。`,
} as const;

/** 不整合の細かい理由（`repair-flow.ts` の `DETAIL_TEXT`。`detail` の固定の符号ごと）。 */
export const REPAIR_DETAIL_TEXT = {
  topLevelMismatch: '最上位フラグと、上位領域の有無が一致していません。',
  cycle: '上位領域をたどると循環しています。',
  danglingParent: '上位領域に指定された地物が、どの年にも存在しません。',
  directDomainNeverExists: '直轄領ですが、有効になる年の記録がありません（どの年にも存在しません）。',
  pointLineParent: '点情報または線情報が上位領域に指定されています。上位領域にできるのは面情報のみです。',
  duplicateId: '同じ地物が複数存在します。',
  leafEmptyShape: '地図上の形（点・線・面）がありません。',
  aggregateNeverExists: 'どの年にも下位領域がありません（どの年にも存在しません）。',
  leafWithChildren: '末端地物ですが、下位領域を持っています。',
  positiveAreaOverlap: '面積のある重なりがあります。',
  sameTimeSpatialConflict: '同じ時刻に重なっています。',
  ownerFeatureAbsent: 'この歴史の持ち主の地物が、どの年にも存在しません。',
  lineAreaSharedVertex:
    '線情報と面情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointAreaSharedVertex:
    '点情報と面情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointLineSharedVertex:
    '点情報と線情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointPointSharedVertex:
    '点情報どうしが頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  recordOutsideOwnSeries: '下位領域の歴史の錨が、上位領域の歴史の錨の中に含まれています。',
  sameCoordinateDifferentVertex:
    '同じ位置に、共有頂点ではない別々の頂点があります。片方を移動すると境界が離れます。',
  tJunction:
    '一方の頂点が他方の辺上にあり、他方には同じ位置に頂点がありません。その頂点を移動すると境界が離れます。',
} as const;

/** 不整合の種類の名前（`repair-flow.ts` の `INCONSISTENCY_LABELS`）。 */
export const INCONSISTENCY_LABEL_TEXT = {
  missingVertexReference: '存在しない頂点参照',
  treeTopology: '階層（ツリー）構造の不整合',
  shapePreservation: '形状保持規則の違反',
  ringHierarchyInvalid: 'リング階層（領土と穴の入れ子関係・包含）の不整合',
  terminalExclusion: '末端地物の重なり',
  timeConflict: '時間（歴史の錨の並び）の矛盾',
  anchorSpatialOverlap: '同時刻の地物どうしの空間的重なり',
  orphanHistory: '持ち主の地物が存在しない歴史',
  duplicateOwnerHistory: '同じ地物の歴史の重複',
  vertexCoordinateDivergence: '歴史どうしでの共有頂点の位置の不一致',
  forbiddenSharedVertex: '共有できない地物どうしの頂点の共有',
  recordOutsideOwnSeries: '上位領域の歴史の錨の中にある下位領域の記録',
  unsharedSeam: '共有頂点でつながっていない境界',
  brokenTerritoryRing: '壊れた領土リング',
  worldCirclingRing: '世界を一周する領土リング',
  lineZeroLengthEdge: '隣り合う頂点が同じ位置にある線情報',
} as const;

/** 画面に出す言葉（教訓 5.19）。設計書 §F の G-10 の文に合わせる。 */
export const BASEMAP_ASPECT_STRINGS = {
  title: 'ベースマップの縦横比',
  question: (ratio: string): string => `この画像の縦横比は ${ratio} です。2:1 に補正しますか、このまま使用しますか。`,
  explainCorrectable:
    '地図は縦横比 2:1 で描画されます。補正すると、足りない側に余白を追加して 2:1 にします（画像自体は縮小しません）。このまま使用すると、地図に合わせて引き伸ばされます。',
  questionUncorrectable: (ratio: string): string =>
    `この画像の縦横比は ${ratio} です。2:1 から大きく離れているため補正できません。このまま使用しますか。`,
  questionCorrectionTooLarge: (ratio: string): string =>
    `この画像の縦横比は ${ratio} です。補正すると画像が大きくなりすぎるため、補正できません。このまま使用しますか。`,
  explainUncorrectable: '地図は縦横比 2:1 で描画されるため、このまま使用すると大きく歪みます。',
  /**
   * 補正すると地図の上で何が起きるか（増分 8E の手直し。反証 2-4）。余白を足すので、絵は
   * 地図の中で縮んで描かれ、絵に合わせて描いてあった地物とは端へ行くほど合わなくなる。
   * 地物の座標そのものは動かない。`axis` は絵が縮んで見える向き（横に足りない画像なら横）。
   */
  explainCorrectShift: (axis: string): string =>
    `余白を追加するため、画像は${axis}方向に縮んで見え、地図の端の地物と位置が合わなくなることがあります。`,
  axisHorizontal: '横',
  axisVertical: '縦',
  correct: '2:1 に補正する',
  keep: 'このまま使用する',
  cancel: 'キャンセル',
  /** 答える前に窓を閉じようとしたとき、この画面の中に出す理由（B473）。 */
  closeRefused: '終了できませんでした。いずれかを選択してから、再度終了してください。',
  /** 状態行（何が起きたか）。 */
  // 選んだ画像は、設定を開いているあいだだけ地図に出る（B180）。設定の［保存］で差し替わり（取り消しで
  // 戻る）、［キャンセル］で元の画像に戻る（バグ狩り 2026-11-08-4 の 1-4）。
  appliedCorrected:
    'ベースマップの画像を選択しました（余白を追加して 2:1 に補正済み）。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。',
  appliedKept: (ratio: string): string =>
    `ベースマップの画像を選択しました（縦横比 ${ratio} のまま、地図に合わせて引き伸ばして描画します）。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。`,
  applied: 'ベースマップの画像を選択しました。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。',
  cancelled: 'ベースマップの差し替えを中止しました。地図は変更されていません。',
  /** 画像を選んでいる間に設定の画面が閉じた（B611）。 */
  settingsClosed:
    '設定の画面が閉じたため、選択した画像は使用しませんでした。差し替えるには、設定の画面でもう一度画像を選択してください。',
  correctFailed: '画像を 2:1 に補正できなかったため、差し替えを中止しました。地図は変更されていません。',
} as const;

/** ズームの上限・下限の断り（`zoom-limit.ts` の `ZOOM_LIMIT_REJECTION`）。数は呼ぶ側で整える。 */
export const ZOOM_LIMIT_TEXT = {
  notANumber: '数値を入力してください。',
  outOfRange: (floor: string, ceil: string): string =>
    `ズーム倍率は ${floor} 倍から ${ceil} 倍の範囲で入力してください。`,
  order: '最小ズーム倍率は最大ズーム倍率以下にしてください。',
} as const;

/** 背景地図に使えない画像を選んだとき（`basemap-replace.ts`）。 */
export const BASEMAP_REPLACE_TEXT = {
  rejectNotice:
    '選択した画像をベースマップとして読み込めなかったため、差し替えを中止しました。対応形式は PNG / JPEG（サイズ・容量の上限内）です。',
  tooLarge:
    '選択した画像の容量が 64 MB を超えているため、ベースマップを差し替えできません。容量を小さくした PNG / JPEG を選択してください。',
  readFailed:
    'ベースマップの画像を読み込めなかったため、差し替えを中止しました。ファイルが移動・削除されていないこと、ほかのアプリで使用中でないことを確認して、もう一度選択してください。',
} as const;

/** 以前の保存の一覧（`BackupListDialog.tsx`）。 */
export const BACKUP_LIST_TEXT = {
  bytes: (count: string): string => `${count} バイト`,
} as const;

/** 修復の板の時間の欄（`RepairDialog.tsx`）。 */
export const REPAIR_DIALOG_TEXT = {
  subtract: '重なった部分を片方の地物から取り除きます。',
  subtractRejected: '重なった部分を取り除くと、地物の形がなくなるか、残す地物の選択や対象期間外の記録と矛盾します。残す地物を選び直してください。',
  // 理由ごとの断り文。キーは repair-overlap-subtract の理由と、差し引き後に新しい不整合が出た場合。
  subtractRejectedByReason: {
    'invalid-request': 'この組み合わせでは重なった部分を取り除けませんでした。残す地物を選び直してください。',
    'priority-cycle': '残す地物の選択が循環しています。残す地物を選び直してください。',
    'resolution-failed': 'この組み合わせでは重なった部分を取り除けませんでした。残す地物を選び直してください。',
    'snap-mark': '重なった部分を取り除くと、吸着の記録が選択した期間の外に影響します。残す地物を選び直してください。',
    'outside-period-changed': '重なった部分を取り除くと、選択した期間外の記録も変更されます。残す地物を選び直してください。',
    'feature-gone': '重なった部分を取り除くと、選択した期間に地物の形が残りません。残す地物を選び直してください。',
    'land-changed': '重なった部分を取り除くと、選択していない地物の領域も変更されます。残す地物を選び直してください。',
    'overlap-remains': '重なった部分を取り除いても重なりが残ります。残す地物を選び直してください。',
    'new-inconsistency': '重なった部分を取り除くと、別の不整合が生じます。残す地物を選び直してください。',
  },
  overlapRangeScope: (field: string, start: string, end: string | null): string =>
    end === null ? `${field}: ${start}以降（終了年なし）` : `${field}: ${start}から${end}まで（終点を含まない）`,
  rangeScope: (field: string, start: string, end: string | null): string =>
    end === null ? `${field}: ${start}以降（終了年なし）` : `${field}: ${start}から${end}まで（終点を含む）`,
} as const;
