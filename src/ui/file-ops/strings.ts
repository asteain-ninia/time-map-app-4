// ファイル操作の画面の文言。

import { FEATURE_NAME_TEXT } from '../strings';

/** 世界を一周する領土リングの知らせで、名前を並べる形の数。 */
const WORLD_CIRCLING_RINGS_SHOWN = 3;

/** ダイアログが受け持っている間はドロップを予約しない。 */
export const FILE_DROP_STRINGS = {
  blockedByDialog: '確認や設定などの画面が開いているため、ドロップしたファイルを開きませんでした。開いている画面を閉じてからもう一度ドロップしてください。',
  multipleFirstOnly: '複数のファイルがドロップされたため、先頭の1件だけを開きました。',
} as const;

/** 窓を閉じる操作を受けられなかった理由。 */
export const CLOSE_REFUSED_STRINGS = {
  blockedByDialog: '確認や設定などの画面が開いているため、終了しませんでした。開いている画面を閉じてからもう一度お試しください。',
  blockedByFileOperation: 'ファイルの処理が完了していないため、終了しませんでした。',
} as const;

/** 未保存の確認。 */
export const UNSAVED_STRINGS = {
  title: '未保存の変更があります',
  drawingDiscard: '切り替え時に作成中の形を破棄して続行',
  drawingDiscardQuit: '作成中の形を破棄して終了',
  /**
   * 文書を差し替える前の確認の、題と本文。失うもの（未保存の変更・描きかけ・右サイドバーや一覧や
   * 設定の入力・重なりの解決を待つ変更・計算中の変更）を組み合わせて作る。組み合わせごとに文を
   * 書くと、種類が増えるたびに倍になる。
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
      ...(lost.settings ? ['設定画面の未確定の変更'] : []),
      ...(lost.pausedChange ? ['重なりの解決待ちの変更'] : []),
      ...(lost.calculatingEdit ? ['計算が終わっていない変更'] : []),
    ];
    const prefix = lost.dirty ? '保存するのは確定済みの変更だけです。' : '';
    return quit
      ? `${prefix}終了すると、${drafts.join(drafts.length <= 2 ? 'と' : '・')}は失われます。`
      : `${prefix}新しいプロジェクトに切り替わると、${drafts.join(drafts.length <= 2 ? 'と' : '・')}は失われます。`;
  },
  discardDrafts: '切り替え時に未確定の変更を破棄して続行',
  discardDraftsQuit: '未確定の変更を破棄して終了',
  staleReplacement: '確認後にプロジェクトや未確定の変更が更新されたため、切り替えを中止しました。もう一度操作してください。',
  staleQuit: '確認後にプロジェクトや未確定の変更が更新されたため、終了を中止しました。もう一度操作してください。',
  body: '未保存の変更があります。操作を選択してください。',
  save: '保存して続行',
  saveQuit: '保存して終了',
  discard: '保存せずに続行',
  discardQuit: '保存せずに終了',
  cancel: 'キャンセル',
  /** 「保存して続行」がどのファイルへ書くのかを、押す前に見せる。 */
  destinationLabel: '保存先',
  /** 保存先がまだ決まっていない（押すと「名前を付けて保存」になる）。 */
  destinationUndetermined: '未確定（「名前を付けて保存」になります）',
} as const;

/**
 * 上書き保存の確認。似た名前のファイルの取り違えを防ぐ（教訓 §5.48）。保存先ごとに、初回だけ
 * 確認する。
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
  /** 保存はできたが、バックアップの世代を作れなかった。 */
  savedWithoutBackup: (fileName: string): string =>
    `保存しました（${fileName}）。バックアップは作成できませんでした。保存先の空き容量と書き込み権限を確認してください。`,
  /** 状態行に出す結果（利用者がやめた）。 */
  cancelled: '保存をキャンセルしました。ファイルは変更されていません。',
  /** 未保存の変更が無いため、書き込まなかった。書き込むと世代が 1 つ増え、古い世代が押し出される。 */
  noChanges: '変更はありません。ファイルは更新されていません。',
  /** 状態行に出す結果（保存できなかった）。 */
  failed: '保存できませんでした。保存先が利用可能か確認してください。',
  /** 保存できなかった。理由はメインプロセスが返す。 */
  failedWith: (reason: string): string =>
    `保存できませんでした: ${reason} 保存先が利用可能か確認してください。`,
  /** 保存の途中で例外が発生し、原因の文を取得できなかったときの代替文。 */
  failedUnknownReason: '原因が不明です。',
  /** 上記の例外を診断ログに記録するときの文。元の文は、一緒に記録する原因に含まれる。 */
  logException: '保存処理の途中で例外が発生しました。',
  /** 確認の間に保存先が変わったので、やめた。 */
  destinationChanged:
    '保存先が変更されたため、保存を中止しました。もう一度保存し、保存先を確認してください。',
  /** 保存を頼んだ後に、別のファイルを開くか新規にしたので、やめた。 */
  documentChanged: '保存を待つ間に開いているファイルが切り替わったため、保存を中止しました。どのファイルにも書き込んでいません。',
} as const;

/**
 * 保存の前に、年をまたぐ所属の食い違いを表示して確認を求める画面。保存を止めずに続行できる。
 * 保存したファイルは、次に開くときに修復するかどうかを確認される。
 */
export const PRE_SAVE_STRINGS = {
  title: '保存前の確認',
  intro:
    '次の地物は、年によって所属の記録が一致していません。このまま保存すると、次回開いたときに修復の確認が表示されます。',
  /** 行が多いときの畳み（先頭の数行だけ見せる）。 */
  more: (count: number): string => `ほか ${String(count)} 件`,
  /** 次に開くと修復の画面が出て、既定の直し方が、上の「→」のとおりになる。 */
  confirm: 'このまま保存する（次回開いたときに、上の「→」のとおりに修復できます）',
  cancel: 'キャンセル',
} as const;

/** 修復の画面を通して読み込んだ結果の件数。 */
export interface RepairSummary {
  /** 修復した不整合の行の数。 */
  readonly repaired: number;
  /** 捨てた記録の数。 */
  readonly discarded: number;
  /** 「そのまま残す」を選んだ数（同じ地物・同じ組は年が違っても 1 つ）。 */
  readonly kept: number;
}

/** 読み込みのときの修復の画面。 */
export const REPAIR_STRINGS = {
  title: '読み込みデータの不整合',
  /** 一覧の上の説明。修復方法が 1 つしかない行は選択が不要なため、「選んでください」とは表記しない。 */
  intro: '読み込んだデータに次の不整合が見つかりました。それぞれの修復方法を確認してください。',
  /** 直し方が 1 つしか無い行の頭。 */
  fixLabel: '修復内容: ',
  /** 直し方が 2 つ以上ある行の見出し。 */
  chooseLegend: '修復方法を選択してください',
  apply: '修復して読み込む',
  abort: '読み込みを中止',
  /** 修復で直りきらなかったとき。 */
  unresolved: '選択した修復ではすべての不整合を解消できませんでした。別の方法を選んでください。',
  /** 2 回目の修復でも直りきらないか、2 回目で中止したとき。読み込まない。 */
  abortedUnresolved:
    '不整合を解消できなかったため、読み込みを中止しました。データは変更されていません。',
  /**
   * 修復して読み込んだ結果。状態行に 1 回で出す。
   *
   * - 直した件数。全部を「そのまま残す」にしたら言わない。
   * - 捨てた記録の件数。同じ年に、地物自身の歴史の記録と食い違っていた、ほかの所の記録。
   * - 「そのまま残す」の件数。次に開くときにもう一度聞くことと、整え方も言う。所属変更ツールは、
   *   存在する期間が違う親子を断るので、整え方には挙げない。
   */
  loaded: ({ repaired, discarded, kept }: RepairSummary): string =>
    [
      repaired > 0 ? `不整合 ${String(repaired)} 件を修復して読み込みました。` : '読み込みました。',
      discarded > 0
        ? `同じ年に別の記録があった ${String(discarded)} 件は、地物自身の歴史の錨の記録を残して破棄しました。`
        : '',
      kept > 0
        ? `変更せずに残した記録 ${String(kept)} 件は、次回開くときに再度確認します（下位領域を持つ面は「直轄領を生成」を選ぶと修復できます）。`
        : '',
    ].join(''),
  /** 開くときに、下位領域の記録を下位領域自身の歴史へ移した件数。 */
  movedToOwnSeries: (count: number): string =>
    `下位領域 ${String(count)} 件の記録を、それぞれの歴史の錨へ移動しました。`,
  /** 確認の画面では聞かず、開いた後に件数だけ知らせる。 */
  unsharedSeams: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.unsharedSeam} ${String(count)} 件をそのまま残しました。`,
  /** ファイルのベースマップの画像が壊れていて、同梱の地図に替わった。 */
  baseMapUnusable: 'ファイルに保存されているベースマップを読み込めないため、アプリに同梱の地図を表示しています。',
  brokenTerritoryRings: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.brokenTerritoryRing} ${String(count)} 件をそのまま残しました。`,
  /** 長さ 0 の辺を持つ線情報。開いた後に件数だけ知らせる。 */
  lineZeroLengthEdges: (count: number): string =>
    `${INCONSISTENCY_LABEL_TEXT.lineZeroLengthEdge} ${String(count)} 件をそのまま残しました。`,
  /**
   * 世界を一周する輪を持つ形の呼び方（「「南極大陸」の1900年の形」）。名前が空なら「名前のない
   * 地物」。
   */
  worldCirclingRingShape: (featureName: string, atLabel: string): string =>
    `${FEATURE_NAME_TEXT.quoted(featureName)}の${atLabel}の形`,
  /**
   * 普通の輪として記録されたまま、世界を一周している輪についての通知。`shapes` は
   * {@link REPAIR_STRINGS.worldCirclingRingShape} の一覧。状態行に収まるよう、名前は 3 件まで並べ、
   * 残りは件数で表示する。
   */
  worldCirclingRings: (shapes: readonly string[]): string => {
    const shown = shapes.slice(0, WORLD_CIRCLING_RINGS_SHOWN);
    const rest = shapes.length - shown.length;
    const listed = rest > 0 ? [...shown, `ほか ${String(rest)} 件`] : shown;
    return `${INCONSISTENCY_LABEL_TEXT.worldCirclingRing} ${String(shapes.length)} 件をそのまま残しました（${listed.join('、')}）。塗りと面積を正しく表示できないため、面のツールで描き直してください。極を含む面は、地図の上下端まで広げずに、世界を一周する輪郭のまま描けます。`;
  },
  fieldTime: '作中時刻',
  fieldRange: '時間範囲',
} as const;

/**
 * ファイルを開けなかったときの文（組み立ては `load-flow.ts` の `loadRejectionNotice`）。
 * バックアップは残っていないこともあるため、開けるとは言い切らない。一覧は今開いている
 * ファイルのものなので、元のファイルの選び直し（{@link BACKUP_LIST_STRINGS} の `pickOther`）まで
 * 案内する。
 */
export const LOAD_REJECTION_STRINGS = {
  file: {
    notOpened: (name: string): string => `「${name}」を開けませんでした。`,
    openBackup:
      'バックアップが残っていれば、［ファイル］メニューの［バックアップから開く］から以前の内容を開けます。',
    pickThenOpenBackup:
      'バックアップが残っていれば、［ファイル］メニューの［バックアップから開く］で［別のファイルを選択…］を押し、このファイルを選ぶと一覧から以前の内容を開けます。',
  },
  /** 開こうとしたのが世代（バックアップ）だったとき。名前は元の保存ファイルのもの。 */
  backup: {
    notOpened: (name: string): string => `「${name}」のバックアップを開けませんでした。`,
    openBackup:
      'ほかのバックアップが残っていれば、［ファイル］メニューの［バックアップから開く］から選択して開けます。',
    pickThenOpenBackup:
      'ほかのバックアップが残っていれば、［ファイル］メニューの［バックアップから開く］で［別のファイルを選択…］を押し、元のファイルを選ぶと一覧から開けます。',
  },
} as const;

/** 「バックアップから開く」の世代の一覧。 */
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
   * どのファイルの世代を見ればよいか分からないとき。世代が残っていることもあるため、「無い」とは
   * 表記しない。
   */
  noBasis: '開いているファイルがありません。元のファイルを選択すると、保存された世代を一覧表示します。',
  /** 元のファイルをメインプロセスのダイアログで選ばせるボタン。 */
  pickSource: '元のファイルを選択…',
  /** 一覧が出ているときに、別のファイルの世代へ選び直す。 */
  pickOther: '別のファイルを選択…',
  columnSavedAt: '保存日時',
  columnSize: '大きさ',
  columnFeatures: '地物数',
  /** 地物数が読めなかった世代。 */
  unknownFeatures: '—',
  /** 地物数を、まだ数えている。 */
  countingFeatures: '…',
  /** 地物数の表示。 */
  features: (count: number): string => `${String(count)} 件`,
  /** 行のボタンの読み上げ名（押すと開く）。 */
  openRow: (savedAt: string): string => `${savedAt} の世代を開く`,
  cancel: 'キャンセル',
} as const;

/** 件数の入る、直し方の文（{@link repairOptionText}）。 */
export const REPAIR_OPTION_TEXT = {
  dropOverlapTarget: (name: string): string =>
    `対象の1番目（${name}）を、すべての年の記録ごと読み込みから除外します。`,
  dropOrphanHistoryWithCount: (members: number): string =>
    members === 0
      ? '対応する地物がない空の歴史を読み込みから除外します。'
      : `対応する地物がない歴史（中の地物の記録 ${String(members)} 件）を、中身ごと読み込みから除外します（中の地物も削除されます）。`,
} as const;

/** 修復の画面での、対象の呼び方と、細かい理由（`repair-flow.ts`）。 */
export const REPAIR_FLOW_TEXT = {
  describe: (label: string, target: string): string => `${label}（対象: ${target}）`,
  /** 対象の名前を並べるときの区切り。 */
  listSeparator: '、',
  historyOf: (label: string): string => `${label}の歴史`,
  unknownNameTarget: '名称不明の地物',
  orphanEmpty: '対応する地物がない空の歴史',
  orphanMore: (rest: string): string => ` ほか ${rest} 件`,
  orphanWithMembers: (shown: string, more: string): string =>
    `対応する地物がない歴史（中の地物: ${shown}${more}）`,
  unnamedCount: (count: string): string => `${FEATURE_NAME_TEXT.unnamedFeature} ${count} 件`,
  unknownCount: (count: string): string => `名称不明の地物 ${count} 件`,
  missingVertices: (count: string): string => `存在しない頂点を ${count} 個参照しています。`,
  vertexDiverges: '同じ頂点の座標が歴史によって異なります。',
  duplicateHistories: (count: string): string => `同じ地物の歴史が ${count} 件あります。`,
} as const;

/** 不整合の細かい理由（`detail` の符号ごと。`repair-flow.ts` の `DETAIL_TEXT`）。 */
export const REPAIR_DETAIL_TEXT = {
  cycle: '上位領域をたどると循環しています。',
  danglingParent: '上位領域に指定された地物が、どの年にも存在しません。',
  directDomainNeverExists: '直轄領ですが、有効になる年の記録がありません（どの年にも存在しません）。',
  pointLineParent: '点情報または線情報が上位領域に指定されています。上位領域にできるのは面情報のみです。',
  duplicateId: '同じ地物が複数存在します。',
  leafEmptyShape: '地図上の形（点・線・面）がありません。',
  aggregateNeverExists: '集約地物ですが、どの年にも下位領域がありません（どの年にも存在しません）。',
  leafWithChildren: '末端地物ですが、下位領域を持っています。',
  positiveAreaOverlap: '面積のある重なりがあります。',
  sameTimeSpatialConflict: '同じ時刻に重なっています。',
  ownerFeatureAbsent: 'この歴史に対応する地物が、どの年にも存在しません。',
  lineAreaSharedVertex:
    '線情報と面情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointAreaSharedVertex:
    '点情報と面情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointLineSharedVertex:
    '点情報と線情報が頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  pointPointSharedVertex:
    '点情報どうしが頂点を共有しています。頂点を共有できるのは、面情報どうしと線情報どうしだけです。',
  recordOutsideOwnSeries: '下位領域の記録が、上位領域の歴史の錨の中に入っています。',
} as const;

/** 不整合の種類の名前（`repair-flow.ts` の `INCONSISTENCY_LABELS`）。 */
export const INCONSISTENCY_LABEL_TEXT = {
  missingVertexReference: '存在しない頂点参照',
  treeTopology: '階層（ツリー）構造の不整合',
  shapePreservation: '形状保持規則の違反',
  ringHierarchyInvalid: 'リング階層（領土と穴の入れ子）の不整合',
  terminalExclusion: '末端地物の重なり',
  timeConflict: '時間（歴史の錨の並び）の矛盾',
  anchorSpatialOverlap: '同じ時刻の地物どうしの重なり',
  orphanHistory: '対応する地物がない歴史',
  duplicateOwnerHistory: '同じ地物の歴史の重複',
  vertexCoordinateDivergence: '歴史どうしでの共有頂点の位置の不一致',
  forbiddenSharedVertex: '共有できない地物どうしの頂点の共有',
  recordOutsideOwnSeries: '上位領域の歴史の錨の中にある下位領域の記録',
  unsharedSeam: '共有頂点でつながっていない境界',
  brokenTerritoryRing: '壊れた領土の輪郭',
  worldCirclingRing: '世界を一周する領土の輪郭',
  lineZeroLengthEdge: '隣り合う頂点が同じ位置にある線情報',
} as const;

/** 背景地図の縦横比の確認。 */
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
   * 補正したときに起きること。余白を足すので、画像は地図の中で縮んで見え、画像に合わせて描いた
   * 地物とは、端へ行くほど合わなくなる。地物は動かない。`axis` は、画像が縮んで見える向き。
   */
  explainCorrectShift: (axis: string): string =>
    `余白を追加するため、画像は${axis}方向に縮んで見え、地図の端の地物と位置が合わなくなることがあります。`,
  axisHorizontal: '横',
  axisVertical: '縦',
  axisBoth: '縦横両',
  correct: '2:1 に補正する',
  keep: 'このまま使用する',
  cancel: 'キャンセル',
  /** 答える前に窓を閉じようとしたとき、この画面の中に出す理由。 */
  closeRefused: '終了できませんでした。いずれかを選択してから、再度終了してください。',
  /** 状態行（何が起きたか）。 */
  // 選んだ画像は、設定を開いている間だけ地図に出る。設定の［保存］で差し替わり、［キャンセル］で
  // 元に戻る。
  appliedCorrected:
    'ベースマップの画像を選択しました（余白を追加して 2:1 に補正済み）。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。',
  appliedKept: (ratio: string): string =>
    `ベースマップの画像を選択しました（縦横比 ${ratio} のまま、地図に合わせて引き伸ばして描画します）。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。`,
  applied: 'ベースマップの画像を選択しました。設定の［保存］で反映され、［キャンセル］で元の画像に戻ります。',
  cancelled: 'ベースマップの差し替えを中止しました。地図は変更されていません。',
  /** 画像を選んでいる間に設定の画面が閉じた。 */
  settingsClosed:
    '設定画面が閉じたため、選択した画像は使用しませんでした。差し替えるには、設定画面でもう一度画像を選択してください。',
  correctFailed: '画像を 2:1 に補正できなかったため、差し替えを中止しました。地図は変更されていません。',
} as const;

/** ズームの上限・下限を断る文（`zoom-limit.ts`）。 */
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
    '選択した画像の容量が 64 MB を超えているため、ベースマップを差し替えられません。容量を小さくした PNG / JPEG を選択してください。',
  readFailed:
    'ベースマップの画像を読み込めなかったため、差し替えを中止しました。ファイルが移動・削除されていないこと、ほかのアプリで使用中でないことを確認して、もう一度選択してください。',
} as const;

/** 世代の一覧の画面（`BackupListDialog.tsx`）。 */
export const BACKUP_LIST_TEXT = {
  bytes: (count: string): string => `${count} バイト`,
} as const;

/** 修復の画面の、時間の欄（`RepairDialog.tsx`）。 */
export const REPAIR_DIALOG_TEXT = {
  subtract: '重なった部分を片方の地物から取り除きます。',
  subtractRejected: '重なった部分を取り除くと、地物の形がなくなるか、残す地物の選択や対象期間外の記録と矛盾します。残す地物を選び直してください。',
  // 重なりを削れなかった理由。キーは `repair-overlap-subtract.ts` の理由と、削った後に新しい
  // 不整合が出た場合。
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
