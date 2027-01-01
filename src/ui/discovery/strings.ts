// 地物一覧・表示の設定・検索・エラー・診断情報の文言。

import { REPORT_HINT } from '../strings';

export const FILTER_STRINGS = {
  sectionTitle: '地物の表示制御',
  sectionHelp:
    '種別・深さ・地物ごとに表示/非表示を切り替え、不透明度や強調を調整できます。これらは表示のみを変更し、地物データそのものは変更しません。',
  /**
   * 点・線・面の表示の枠の見出し。下の強調の枠と行が同じ文にならないように、行の文言にも区別を
   * 入れる。
   */
  kindGroupLabel: '地図に表示する種類',
  kindPointLabel: '点情報',
  kindLineLabel: '線情報',
  kindAreaLabel: '面情報',
  kindGroupHint: '点・線・面のうち地図に表示する種別を選びます。',
  depthLabel: '深さで表示',
  depthHint:
    '指定した深さまでの面情報のみ表示します（最上位=0、子は親+1）。空欄ですべての深さを表示します。',
  showAllHiddenLabel: (count: number): string => `個別非表示 ${count} 件をすべて再表示`,
  opacityLabel: '不透明度',
  opacityHint:
    '表示中の地物の不透明度を0〜1で調整します（1で不透明、0で透明）。',
  emphasizeHint:
    '指定した種別・深さ・地物を強調し、それ以外を薄く表示します。一時的な表示のみで、保存される外観は変更しません。',
  emphasizeKindGroupLabel: '強調する種類',
  /** 可視軸の 1 行（「点情報を出す」）。 */
  kindVisibleRowLabel: (kind: string): string => `${kind}を表示する`,
  /** 強調軸の 1 行（「点情報を目立たせる」）。 */
  kindEmphasizeRowLabel: (kind: string): string => `${kind}を強調する`,
  emphasizeKindGroupHint:
    '選んだ種別を強調し、それ以外の地物を薄く表示します。非表示設定とは別に動作します。',
  /** 設定欄のボタンの文字（「表示 ▾」）。 */
  displayMenuLabel: '表示',
  /** 種別（FR-40 の札）ごとの 3 トグルの群。 */
  kindLabelGroupLabel: '種別ごとの表示',
  kindLabelGroupHint:
    '「島国」「州」のように付けた種別ごとに、非表示・薄く表示・強調を切り替えます。押すとすぐに反映され、もう一度押すと解除されます（元に戻す操作の対象ではありません）。',
  kindLabelHide: '非表示',
  kindLabelDim: '薄く表示',
  kindLabelEmphasize: '強調',
  kindLabelCount: (n: number): string => `${String(n)}件`,
  kindLabelEmpty: '種別がまだ設定されていません。',
  emphasizeDepthLabel: '深さで強調する',
  emphasizeDepthHint:
    '指定した深さ以上の面情報を強調し、それ以外を薄く表示します（最上位=0、子は親+1）。',
  /** 強調の脱出口 — 種別・地物のどの強調も一括で解除する (強調中のみ活性). */
  emphasizeClearAllLabel: '強調をすべて解除',
  /**
   * 選んでいる地物が表示条件から外れているときの知らせ。深さを自動で上げることはせず、緩める
   * ボタンを出す。
   */
  hiddenSelectionTitle: 'この地物は表示条件から外れています',
  hiddenSelectionBody:
    '選択中のみ地図に表示しています。下のボタンで表示条件を緩めると、選択を解除しても表示されたままになります。',
  /** 緩めるボタン（軸ごと）。 */
  relaxIndividualLabel: 'この地物を表示する',
  relaxKindLabelLabel: (label: string): string => `種別「${label}」を表示する`,
  relaxKindLabel: (kind: string): string => `${kind}を表示する`,
  relaxDepthLabel: (depth: number): string => `深さ ${String(depth)} まで表示する`,
  /** 表示の設定の中の小見出し。 */
  gridGroupLabel: '緯経線グリッド',
  /** 赤道・0 度・180 度の線を強調するか（既定は強調する）。 */
  gridEmphasisLabel: '赤道・0度・180度の線を強調する',
  gridEmphasisHint:
    'この 3 本を太い赤線で表示します。オフにすると、ほかの緯線・経線と同じ線で表示します。この設定はファイルに保存されません。',
} as const;

export const ERROR_HANDLING_STRINGS = {
  windowErrorContext: '画面の未処理エラー',
  unhandledRejectionContext: '非同期処理の未処理エラー',
  fallbackTitle: '表示中に問題が発生しました',
  reportHint: REPORT_HINT,
  unexpectedLead: '予期しないエラーが発生しました。',
  commitContext: '編集の確定処理',
} as const;

export const DIAGNOSTICS_STRINGS = {
  panelTitle: '診断情報',
  help:
    'アプリ内部のエラーログとアプリ概況を表示します。情報は端末内にのみ記録され、外部へ送信されません。',
  logSectionTitle: 'エラーログ（直近）',
  summarySectionTitle: 'アプリ概況',
  emptyLog: '記録されたエラーはありません。',
  fieldContextTime: '操作時の作中時刻',
  fieldContext: '操作時の状況',
  fieldCause: '原因',
  privacyNote:
    '診断情報には個人情報やプロジェクトの内容は含まれません。外部への送信も行いません。',
} as const;

/** 地物一覧の文言。内部の呼び名（台帳など）は画面に出さない。 */
export const LEDGER_STRINGS = {
  /** 絞り込み欄。 */
  filterPlaceholder: '名前・種別・作業メモで絞り込み',
  filterAria: '地物一覧の絞り込み（名前・種別・作業メモ）',
  /** 絞り込み欄とは別に、地物の行をたどる一覧の読み上げ名。 */
  listAria: '地物一覧',
  /** 件数（絞り込みなし）。 */
  countAll: (total: number): string => `${String(total)}件`,
  /** 件数（絞り込み中）。 */
  countFiltered: (shown: number, total: number): string =>
    `${String(shown)} / ${String(total)}件`,
  emptyFeatures: '地物がありません。地図に地物を追加すると一覧に表示されます。',
  /** 表示中の時点には地物が無いが、別の年にはある。`at` は「0年」「1200年7月1日」。 */
  emptyFeaturesAt: (at: string): string =>
    `${at}に存在する地物はありません。［通史］を押すと、すべての年の地物を確認できます。`,
  emptyAnchors: '歴史の錨がありません。地物の履歴がここに表示されます。',
  noMatch: '絞り込み条件に一致する項目がありません。',
  /** 選択中で絞り込みに当たらない行。行の印・その説明・一覧の上の知らせ。 */
  outsideFilterMark: '外',
  memoMatch: '作業メモ一致',
  memoMatchTitle: '作業メモが絞り込み条件に一致しています。',
  outsideFilterTitle: '絞り込み条件に一致しません。',
  outsideFilterNote: '選択中の地物は絞り込み条件に一致しませんが、表示したままにしています。',
  /** 母集団の切り替え。 */
  modeAria: '一覧の表示形式',
  modeCurrentLabel: '現在時刻',
  modeHistoryLabel: '通史',
  /** 木 / 平 の切替（G-7 / FR-111）。 */
  treeLabel: '階層',
  flatLabel: '一覧',
  treeTitle: '階層構造に沿って並べます。',
  flatTitle: '絞り込んだ結果を、階層順のまま一覧で並べます。',
  /** 行の部品。 */
  expandLabel: (name: string): string => `${name} の下位領域を開く`,
  collapseLabel: (name: string): string => `${name} の下位領域を閉じる`,
  hideLabel: (name: string): string => `${name} を非表示にする`,
  showLabel: (name: string): string => `${name} を表示する`,
  /** 隠れている行の説明。どの条件で隠れているかと、押すと何が起きるかを書く。 */
  hiddenTitleIndividual: 'この地物は個別に非表示にしています。押すと表示に戻ります。',
  hiddenTitleKindLabel: (label: string): string =>
    `種別「${label}」が非表示のため、地図に表示されていません。押すとこの種別を表示に戻します。`,
  /** 点・線・面と深さは 1 件だけ戻せないので、押しても断る。 */
  hiddenTitleKind:
    '点・線・面の表示設定により非表示になっています。オプションバーの［表示 ▾］で表示に戻してください。',
  hiddenTitleDepth: '深さの条件で非表示になっています。オプションバーの［表示 ▾］で表示に戻してください。',
  /** 上の 2 つ（点線面・深さ）は行のボタンでは外せない条件なので、断りの理由を出す。 */
  showRefusedKind:
    '点・線・面の表示設定により非表示になっています。オプションバーの［表示 ▾］で表示に戻してください。',
  showRefusedDepth:
    '深さの条件で非表示になっています。オプションバーの［表示 ▾］で表示に戻してください。',
  anchorCount: (n: number): string => `${String(n)}本`,
  anchorCountTitle: (n: number): string => `歴史の錨 ${String(n)} 本`,
  /** 重複名の見分け（3 段）。 */
  qualifierParent: (parentName: string): string => `〈${parentName}〉`,
  pathSeparator: ' › ',
  noParent: '最上位',
  /** 短い座標（行が 28px なので 6 桁は入らない）。 */
  coordinate: (lat: string, lon: string): string => `${lat} ${lon}`,
  north: '北',
  south: '南',
  east: '東',
  west: '西',
  unknownCoordinate: '—',
  /** 通史の行（年 — 名前）。 */
  historyRowLabel: (year: string, name: string): string => `${year} — ${name}`,
  /** 一覧の状態行。 */
  footer: (shown: number, total: number): string =>
    `${String(total)} 件中 ${String(shown)} 件を表示`,
  /** 隠れている行の件数（状態行の件数の後ろに足す）。 */
  hiddenCount: (n: number): string => `（うち ${String(n)} 件は非表示）`,
  /** その場編集の断り。 */
  renameEmpty: '名前は空にできません。元の名前のままにしました。',
  /** 通史の行が押せない理由。 */
  historyRowHiddenTitle:
    'この歴史の錨の年では、この地物は表示条件から外れています。［表示 ▾］で表示に戻すと選択できます。',
  /** その場編集（F2 / ダブルクリック）。 */
  renameAria: (name: string): string => `${name} の名前`,
  /** 印の欄。印は集合で、選択とは別なので「選ぶ」と言わない。 */
  markAria: (name: string): string => `${name} を対象にする`,
  /** 印の件数（一覧の見出しに出す）。 */
  markedCount: (count: number): string => `対象 ${String(count)} 件`,
  markedCountFiltered: (count: number, hidden: number): string =>
    `対象 ${String(count)} 件（うち絞り込みで隠れているもの ${String(hidden)} 件）`,
  /** 印を全部外す。 */
  clearMarks: '対象のチェックをすべて解除',
  /** 読むだけのときは印を付けられない（司令塔の決定 (11)）。 */
  markReadOnly: '閲覧のみの状態のため、チェックを付けられません。編集ロックを解除してから操作してください。',
  /** 絞り込みの結果すべてに印を付ける／外す。 */
  markAllVisible: '表示中のすべてにチェック',
  unmarkAllVisible: '表示中のチェックを解除',
  markAllVisibleDone: (count: number): string => `表示中の ${String(count)} 件にチェックを付けました。`,
  markAllVisibleCleared: (count: number): string =>
    `表示中の ${String(count)} 件のチェックを解除しました。`,
  kindLabelAria: (name: string): string => `${name} の種別`,
  renameHint: 'Enter で確定、Esc でキャンセル',
  /** 読むだけのときに、その場編集を断る理由（K-6 / G-23 の共通枠へ出す）。 */
  editRefusedViewOnly: '閲覧のみの状態のため、編集できません。上部の編集ロックを解除してください。',
  /** 断りに添えるボタン。 */
  unlockLabel: '編集ロックを解除',
  /** 打ちかけを捨てた理由。黙って消えないように必ず出す。 */
  editDiscardedContextChanged:
    '年・編集ロック・ツールが変更されたため、一覧で入力中だった名前を破棄しました（別の年に誤って保存されるのを防ぐため）。もう一度入力してください。',
  /** ほかの場所を押して入力が消えた理由。 */
  editDiscardedBlur:
    'ほかの場所をクリックしたため、一覧で入力中だった名前を破棄しました。再度入力してください。',
  /** やり直して成功したときの知らせ。状態行に残った古い断りを上書きする。 */
  shownAgain: (name: string): string => `${name} を表示に戻しました。`,
  kindLabelShownAgain: (label: string): string => `種別「${label}」を表示に戻しました。`,
} as const;

/** 「検索して移動」（Ctrl+P）の文言。 */
export const JUMP_STRINGS = {
  title: '検索して移動',
  inputAria: '地物名・年・コマンドを入力',
  placeholder: '地物名／年／> でコマンド',
  yearCandidate: (year: string): string => `${year} へ移動`,
  /** 時間軸の範囲の外の年。押せない候補として出す。 */
  yearOutOfTimeline: (year: string, min: string, max: string): string =>
    `${year}（時間軸の範囲外。現在の時間軸は ${min}〜${max}）`,
  commandPrefixHint: '> を先頭に付けるとコマンドを検索します。',
  more: (n: number): string => `ほかに ${String(n)} 件（Enter で一覧を表示）`,
  noCandidate: '一致する候補がありません。',
  closeLabel: '閉じる',
} as const;

/** 診断ログの最初の 1 行と、診断情報の画面の中の文。 */
export const DIAGNOSTICS_TEXT = {
  sessionStart: 'セッション開始',
  /** ログの種別の日本語（内部の英語値を画面に出さない）。 */
  levelInfo: '情報',
  levelWarning: '警告',
  levelError: 'エラー',
  featureCount: '地物数',
  unsavedChanges: '未保存の変更',
  unsavedYes: 'あり',
  unsavedNo: 'なし',
} as const;
