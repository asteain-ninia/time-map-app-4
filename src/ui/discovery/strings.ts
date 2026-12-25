// U41 — Japanese UI text for filter / search / errors / diagnostics (FR-115 /
// FR-118, 技術方針 5.5, ui layer).
//
// 機能宣言: 本ユニットが追加する UI 文言 (フィルター/検索の UI ラベル・ヘルプ・例示、
// エラーメッセージ、ツールチップ) を日本語で文言定数モジュールへ集約する。i18n 抽象
// レイヤ (翻訳キー解決・ロケール切替) は設けない (FR-115).
//
// 適用 (教訓 5.30「過少共有と過剰共有の両方を戒める」/ 単一の真実源): 先行ユニット U20 の
// 文言定数モジュール (src/ui/shell/strings.ts) は「シェル骨格・メニュー・ツール・モード」
// の文言を、U13/U37 等の各 messages/strings は各機能の文言を担う。本ユニットの文言は
// U20 の語彙と重複しない「発見・健全性・バリデーション」固有のものに限り、ここへ集約する
// (二重に文言モジュールを作らない)。後続ユニットは同じカテゴリ分け・命名 (XXX_STRINGS の
// const オブジェクト、キーは用途) で文言を追加できる。
//
// すべて日本語。コンポーネント・定数は本モジュールのキーを参照し、インラインのリテラルを
// 持たない (教訓 5.19).

import { REPORT_HINT } from '../strings';

/** Display-control (filter) UI labels, hints and examples (FR-113 / FR-118). */
export const FILTER_STRINGS = {
  /** Section heading for the feature display-control panel (地物一覧区画内)。 */
  sectionTitle: '地物の表示制御',
  sectionHelp:
    '種別・深さ・地物ごとに表示/非表示を切り替え、不透明度や強調を調整できます。これらは表示のみを変更し、地物データそのものは変更しません。',
  // 種別軸 (FR-113)
  /**
   * 点 / 線 / 面 の可視軸の枠見出し。
   *
   * **2026-09-05 の手直し（F3。設計書 §H.1 の N-50）**: 前は「種別で表示」「種別を強調」で、
   * **枠の中の 3 行はどちらも「点情報 / 線情報 / 面情報」と同じ**だった。区別が 11px の
   * 灰色の枠見出しだけに載っていたので、行だけを見ると自分がどちらの軸を押しているのか
   * 分からない。**行の文言そのものに区別を入れる**（下の `kindVisibleRowLabel` /
   * `kindEmphasizeRowLabel`）。
   *
   * §H.1 の第一表記は「点を隠す」だが、**この升目は「入れると出る」向き**なので、
   * そのまま「隠す」にすると意味が裏返る。向きに合わせて「出す」にしてある。
   */
  kindGroupLabel: '地図に表示する種類',
  kindPointLabel: '点情報',
  kindLineLabel: '線情報',
  kindAreaLabel: '面情報',
  kindGroupHint: '点・線・面のうち地図に表示する種別を選びます。',
  // 階層深度軸 (FR-38)
  depthLabel: '深さで表示',
  depthHint:
    '指定した深さまでの面情報のみ表示します（最上位=0、子は親+1）。空欄ですべての深さを表示します。',
  depthExample: '例: 「2」を指定すると深さ 0〜2 の面情報だけが表示されます。',
  // 個別地物軸 (FR-113)
  individualHideLabel: 'この地物を非表示',
  individualHint: '選んだ地物だけを個別に非表示にできます。',
  /** 「個別非表示 n 件を全て再表示」button label (n = 現在の個別非表示件数). */
  showAllHiddenLabel: (count: number): string => `個別非表示 ${count} 件をすべて再表示`,
  // 不透明度 (FR-113)
  opacityLabel: '不透明度',
  opacityHint:
    '表示中の地物の不透明度を0〜1で調整します（1で不透明、0で透明）。',
  // 強調 (FR-113)
  emphasizeLabel: '強調表示',
  emphasizeHint:
    '指定した種別・深さ・地物を強調し、それ以外を薄く表示します。一時的な表示のみであり、保存される外観は変更しません。',
  /** 右クリック「強調を解除」/ 個別地物の強調解除 (対象1件). */
  emphasizeClearLabel: '強調を解除',
  /** 右クリック「この地物を強調」(individualHideLabel と対称の個別地物操作). */
  emphasizeFeatureLabel: 'この地物を強調',
  /** パネルの種別強調トグル群 (kindGroupLabel と対称). */
  emphasizeKindGroupLabel: '強調する種類',
  /** 可視軸の 1 行（「点情報を出す」）。 */
  kindVisibleRowLabel: (kind: string): string => `${kind}を表示する`,
  /** 強調軸の 1 行（「点情報を目立たせる」）。 */
  kindEmphasizeRowLabel: (kind: string): string => `${kind}を強調する`,
  emphasizeKindGroupHint:
    '選んだ種別を強調し、それ以外の地物を薄く表示します。非表示設定とは別に動作します。',
  // --- 増分 4: オプションバーの「表示 ▾」（C7 で一覧の下からここへ移した）---------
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
  /** 深さの強調（G-6 / R8。`filter-state.ts` に在るのに呼び出し元が無かった軸）。 */
  emphasizeDepthLabel: '深さで強調する',
  emphasizeDepthHint:
    '指定した深さ以上の面情報を強調し、それ以外を薄く表示します（最上位=0、子は親+1）。',
  /** 強調の脱出口 — 種別・地物のどの強調も一括で解除する (強調中のみ活性). */
  emphasizeClearAllLabel: '強調をすべて解除',
  // --- 増分 4 の手直し E1: 表示 ▾ の先頭に出す「外れている」の知らせ（設計書 §D.6）--
  /**
   * 選んでいる地物が表示条件から外れているときの知らせ。
   *
   * **「深さを自動で上げる」は採らなかった**（設計書 §D.6 の規則②。増分 4 で不採用）
   * ので、代わりに **緩める操作をボタンにして見せる**（§H.5「次の一手をボタンにする」）。
   * 黙って特別扱いせず、外れていること・いま一時的に描いていること・戻し方の 3 つを出す。
   */
  hiddenSelectionTitle: 'この地物は表示条件から外れています',
  hiddenSelectionBody:
    '選択中のみ地図に表示しています。下のボタンで表示条件を緩和すると、選択を解除しても表示されたままになります。',
  /** 緩めるボタン（軸ごと）。 */
  relaxIndividualLabel: 'この地物を表示する',
  relaxKindLabelLabel: (label: string): string => `種別「${label}」を表示する`,
  relaxKindLabel: (kind: string): string => `${kind}を表示する`,
  relaxDepthLabel: (depth: number): string => `深さ ${String(depth)} まで表示する`,
  // --- 増分 8E（G-12）: 緯経線グリッドの強調（FR-13）-----------------------------------
  /** 表示の設定の中の小見出し。 */
  gridGroupLabel: '緯経線グリッド',
  /** 赤道・0 度・180 度の線を強調するか（既定は強調する）。 */
  gridEmphasisLabel: '赤道・0度・180度の線を強調する',
  gridEmphasisHint:
    'この 3 本を太い赤線で表示します。オフにすると、ほかの緯線・経線と同じ線で表示します。この設定はファイルに保存されません。',
} as const;

// 検索モーダルの文言（`SEARCH_STRINGS`）は **2026-09-05 の増分 4 の手直しで消した**。
//
// 増分 4 で「地物を検索」は一覧の絞り込み欄へ統合され（E-6）、モーダルは画面から
// 無くなった。文言だけが残っていて、しかも中身は古い例（種別ラベルが「都市」＝
// `docs/現状.md` B45）だったので、**画面に出ないのに用語の食い違いとして数えられる**
// 状態になっていた。到達できない文言は消す（開発ガイド §2.11 の裏面）。
//
// 探す規則そのもの（`search.ts` / `adapters.ts`）は残してある ―― 説明・属性値で
// 絞り込む話（B53 / 増分 8E）でそのまま使う材料だからで、消すと作り直しになる。
// いまは画面から呼ばれていないことをここに明記しておく。

/** Validation messages — one per machine reason (FR-115 / FR-116, 教訓 5.26). */
export const VALIDATION_STRINGS = {
  emptyQuery: '検索キーワードを入力してください。',
  queryTooLong:
    '検索キーワードが長すぎます。256文字以内で入力してください。',
  opacityOutOfRange:
    '不透明度は 0 以上 1 以下の数値で入力してください。',
  depthInvalid:
    '深さは 0 以上の整数で入力してください。',
} as const;

/** Error-handling / report-hint messages (FR-115 / FR-117). */
export const ERROR_HANDLING_STRINGS = {
  /** The boundary error-boundary fallback title. */
  fallbackTitle: '表示中に問題が発生しました',
  /** The boundary error-boundary fallback body (recovery guidance). */
  fallbackBody:
    `この部分の表示を中断しました。操作をやり直しても改善しない場合は、${REPORT_HINT}`,
  /** Suffix appended to unrecoverable/unexpected errors (FR-115). */
  reportHint: REPORT_HINT,
  /** Prefix for a recoverable (user-actionable) error. */
  recoverablePrefix: '入力内容を確認してください: ',
  /** Generic unexpected-error lead-in (FR-117). */
  unexpectedLead: '予期しないエラーが発生しました。',
} as const;

/** Diagnostics-view labels (FR-117 診断情報). */
export const DIAGNOSTICS_STRINGS = {
  /** Menu/command label (ヘルプメニュー). */
  commandLabel: '診断情報を表示',
  panelTitle: '診断情報',
  help:
    'アプリ内部のエラーログとアプリ概況を表示します。情報は端末内にのみ記録され、外部へ送信されません。',
  logSectionTitle: 'エラーログ（直近）',
  summarySectionTitle: 'アプリ概況',
  emptyLog: '記録されたエラーはありません。',
  /** Column / field labels for a log entry. */
  fieldRecordedAt: '記録時刻（実時間）',
  fieldContextTime: '操作時の作中時刻',
  fieldLevel: '種別',
  fieldMessage: 'メッセージ',
  fieldContext: '操作時の状況',
  fieldCause: '原因',
  /** Note about privacy (FR-117 / FR-02). */
  privacyNote:
    '診断情報には個人情報やプロジェクトの内容は含まれません。外部への送信も行いません。',
} as const;

/**
 * 地物一覧（台帳）の文言（増分 4 / 設計書 §C.5 / §H.1）。
 *
 * **画面の第一表記は設計書 §H.1 に従う**: 台帳 → 「地物一覧」、素性欄 → 「選んだ地物」、
 * 束 → 「作業リスト」、種別ラベル → 「種別」、階層深度 → 「深さ」。内部語をそのまま
 * 画面へ出さない（U-1 / N-30）。
 */
export const LEDGER_STRINGS = {
  /** 絞り込み欄（Ctrl+F の行き先）。**「地物を検索」はこの欄に統合した**（E-6）。 */
  filterPlaceholder: '名前・種別で絞り込み',
  filterAria: '地物一覧を名前・種別で絞り込み',
  /** 件数（絞り込みなし）。 */
  countAll: (total: number): string => `${String(total)}件`,
  /** 件数（絞り込み中）。 */
  countFiltered: (shown: number, total: number): string =>
    `${String(shown)} / ${String(total)}件`,
  emptyFeatures: '地物がありません。地図に地物を追加すると一覧に表示されます。',
  /** 表示中の時点には地物が無いが、別の年にはある（B582）。`at` は「0年」「1200年7月1日」。 */
  emptyFeaturesAt: (at: string): string =>
    `${at}に存在する地物はありません。［通史］を押すと、すべての年の地物を確認できます。`,
  emptyAnchors: '歴史の錨がありません。地物の履歴がここに表示されます。',
  noMatch: '絞り込み条件に一致する項目がありません。',
  /** 絞り込みに当たらないが、選んでいるので残している行（B162）。行の印・その説明・一覧の上の知らせ。 */
  outsideFilterMark: '外',
  outsideFilterTitle: '絞り込み条件に一致しませんが、選択中のため表示しています。',
  outsideFilterNote: '選択中の地物は絞り込み条件に一致しませんが、表示を残しています。',
  /** 母集団の切替（U-18 の裁定どおり 2 つのまま。§N-14 の (A)）。 */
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
  /**
   * 隠れている行の説明（手直し B1 / 決定 (2)）。**行は消さずに 🚫 を出す**ので、
   * どの条件で隠れているかと、そのボタンで何が起きるかを言う。
   */
  hiddenTitleIndividual: 'この地物は個別に非表示にしています。押すと表示に戻ります。',
  hiddenTitleKindLabel: (label: string): string =>
    `種別「${label}」が非表示のため、地図に表示されていません。押すとこの種別を表示に戻します。`,
  /**
   * **押しても戻らない 2 つ**（2026-09-06、2 回目の手直し）。
   *
   * 点線面の軸と深さは「この地物だけ」では外せない条件なので、行のボタンは断る
   * （下の `showRefusedKind` / `showRefusedDepth`）。それなのに吹き出しは
   * 「押すとこの地物だけ表示に戻します。」と書いていた ―― **説明と実際が逆**で、
   * 押した人は断られてから初めて知る。吹き出しの側を実際の行き先に合わせる。
   */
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
  /**
   * 行の「済」の印と、その説明。
   *
   * 行には印だけを出し、**何を編集したかは説明に書く**（設計書 §H.1。増分 4 の手直し F3）。
   */
  // 行の幅が狭く、4 文字にすると地物の名前が 1 文字しか見えない。何を編集したかは説明に出る。
  doneMark: '済',
  doneTitleName: '名前を編集しました（作成時の名前と異なります）。',
  doneTitleKindLabel: '種別を編集しました（作成時の種別と異なります）。',
  doneTitleBoth: '名前と種別を編集しました（作成時と異なります）。',
  /** 重複名の見分け（3 段）。 */
  qualifierParent: (parentName: string): string => `〈${parentName}〉`,
  /** 上の書式の開き括弧。段の判定にも使うので 1 か所に置く。 */
  qualifierParentOpen: '〈',
  pathSeparator: ' › ',
  noParent: '最上位',
  /** 3 段目: 束の通し番号（あれば）と代表点の座標。 */
  qualifierPosition: (index: number | null, coordinate: string | null): string => {
    const parts: string[] = [];
    if (index !== null) parts.push(`#${String(index)}`);
    if (coordinate !== null) parts.push(coordinate);
    return parts.length === 0 ? '' : parts.join(' ／ ');
  },
  /** 短い座標（行が 28px なので 6 桁は入らない）。 */
  coordinate: (lat: string, lon: string): string => `${lat} ${lon}`,
  north: '北',
  south: '南',
  east: '東',
  west: '西',
  unknownCoordinate: '—',
  /** 通史の行（年 — 名前）。 */
  historyRowLabel: (year: string, name: string): string => `${year} — ${name}`,
  /**
   * 一覧の状態行（手直し A1 / B11）。
   *
   * **束が無いときは出さない**（件数は絞り込み欄の右にもう出ているので、同じ数を
   * 2 か所に置くだけの行になる）。低い窓では 1 行が行 1 つぶんの高さに相当する。
   */
  footer: (shown: number, total: number, done: number | null): string =>
    done === null
      ? `${String(total)} 件中 ${String(shown)} 件を表示`
      : `${String(total)} 件中 ${String(shown)} 件を表示 ／ 編集済み ${String(done)} 件`,
  /** 隠れている行の件数（絞り込み欄の右に足す）。 */
  hiddenCount: (n: number): string => `（うち ${String(n)} 件は非表示）`,
  /** 送りが末尾から先頭へ回り込んだ（手直し B11）。 */
  bundleWrapped: '末尾まで到達したため、先頭の未処理へ戻りました。',
  /** 束が全部済んだ（送りの行き先が無い）。 */
  bundleAllDone: 'この作業リストはすべて編集済みです。',
  /** 送りの行き先は無いが、済んでいない地物がいまの年に存在しないだけ（B494）。 */
  bundleRestAbsent: (n: number): string =>
    `この作業リストの残り ${String(n)} 件は、表示中の年には存在しません。`,
  /** その場編集の断り（手直し B11）。 */
  renameEmpty: '名前は空にできません。元の名前のままにしました。',
  /** 通史の行が押せない理由（手直し G3）。 */
  historyRowHiddenTitle:
    'この歴史の錨の年では、この地物は表示条件から外れています。［表示 ▾］で表示に戻すと選択できます。',
  /** その場編集（F2 / ダブルクリック）。 */
  renameAria: (name: string): string => `${name} の名前`,
  /**
   * 対象の印の升目（`markedFeatures`。増分 7 / 設計書 §D.5・§C.5）。**選択とは別概念**
   * なので「選ぶ」ではなく「対象にする」と言う ―― 選択は 0 か 1 件、印は集合である。
   */
  markAria: (name: string): string => `${name} を対象にする`,
  /** 印の件数（一覧の見出しに出す）。 */
  markedCount: (count: number): string => `対象 ${String(count)} 件`,
  /** 印を全部外す。 */
  clearMarks: '対象のチェックをすべて解除',
  /** 読むだけのときは印を付けられない（司令塔の決定 (11)）。 */
  markReadOnly: '閲覧のみの状態ではチェックを付けられません。編集ロックを解除してから操作してください。',
  /** 絞り込みの結果すべてに印を付ける／外す（バグ狩り #14 の観察）。 */
  markAllVisible: '表示中のすべてにチェック',
  unmarkAllVisible: '表示中のチェックを解除',
  markAllVisibleDone: (count: number): string => `表示中の ${String(count)} 件にチェックを付けました。`,
  markAllVisibleCleared: (count: number): string =>
    `表示中の ${String(count)} 件のチェックを解除しました。`,
  kindLabelAria: (name: string): string => `${name} の種別`,
  renameHint: 'Enter で確定、Esc でキャンセル',
  /** 読むだけのときに、その場編集を断る理由（K-6 / G-23 の共通枠へ出す）。 */
  editRefusedViewOnly: '閲覧のみの状態のため、編集できません。上部の編集ロックを解除してください。',
  /** 上の断りに添える「次の一手」のボタン（手直し E1 / 設計書 §H.5）。 */
  unlockLabel: '編集ロックを解除',
  /** 打ちかけを捨てた理由（手直し G1 / K-5）。黙って消えないように必ず出す。 */
  editDiscardedContextChanged:
    '年・編集ロック・ツールが変更されたため、一覧で入力中だった名前を破棄しました。別の年に誤って保存されるのを防ぐためです。再度入力してください。',
  /**
   * **ほかの場所を押して打ちかけが消えた理由**（2026-09-06、2 回目の手直し）。
   *
   * その場編集の入力欄は焦点を失うと打ちかけを捨てる。Escape は利用者が自分で
   * やめたのだから黙ってよいが、状態行やモードのボタンを押しただけで消えるのは
   * **利用者から見て理由が無い**。年が動いたときと同じように、必ず理由を出す。
   */
  editDiscardedBlur:
    'ほかの場所をクリックしたため、一覧で入力中だった名前を破棄しました。再度入力してください。',
  /**
   * **やり直して通ったときの知らせ**（2026-09-06、2 回目の手直し）。
   *
   * 断りは状態行の「直前の結果」に残る（K-7: 起きた事実は消さない）。だから断られた
   * 操作をやり直して通っても、**古い断りが画面に居座り、直っていないように読める**。
   * 「次の一手」を下ろすだけでは足りないので、通ったことも同じ場所へ書いて上書きする。
   */
  shownAgain: (name: string): string => `${name} を表示に戻しました。`,
  kindLabelShownAgain: (label: string): string => `種別「${label}」を表示に戻しました。`,
} as const;

/**
 * 作業リスト（内部語では「束」。設計書 §C.5 / §H.1）の文言。
 *
 * **束 ＝「絞り込み式を 1 回だけ走らせた結果を、そのときの並びと名前ごと固定したもの」。**
 */
export const BUNDLE_STRINGS = {
  label: '作業',
  selectAria: '作業リストを選択',
  expressionAria: '作業リストの絞り込み式',
  expressionPlaceholder: '絞り込み式（例: 付近の領域[0-9]+$）',
  makeLabel: '作業リストにする',
  /** 束を作れたときの知らせ（2026-09-06。古い断りを上書きする）。 */
  made: (n: number): string => `${String(n)} 件の作業リストを作成しました。`,
  makeTitle: '現在の絞り込み結果を、並び順と当時の名前を含めて固定します。',
  clearLabel: '終了',
  clearTitle: '作業リストを終了します（編集した内容は残ります）。',
  prevLabel: '◀ 前へ',
  nextLabel: '次へ ▶',
  /** 「3 / 220」。 */
  position: (index: number, total: number): string =>
    `${String(index)} / ${String(total)}`,
  onlyUnfinishedLabel: '未処理のみ',
  emptyResult: 'この式に一致する地物がありません。式を変更してください。',
  /** **内部の英語をそのまま出さない**（手直し B11）。読めない式は「読めない」で足りる。 */
  invalidExpression:
    '式の構文が正しくありません。括弧の対応や記号を確認してください（例: 付近の領域[0-9]+$）。',
  /** 空の式は何にでも当たるので断る（手直し B11）。 */
  emptyExpression:
    '式が空です。空の式はすべての地物に一致するため、条件を入力してください。',
  allDone: 'この作業リストはすべて編集済みです。',
  /** まだ選べない既定（配線が揃っていない束の形）。 */
  presetUnavailable: (label: string): string => `${label}（現在は使用できません）`,
  /** 束に残っているが、いまの年には居ないメンバー（手直し G2）。 */
  unavailableMembers: (n: number): string =>
    `この作業リストの ${String(n)} 件は、表示中の年には存在しません（削除済み、または出現前です）。切り替え時はスキップします。`,
  /** 束の既定の式 10 種（設計書 §C.5 の表）。実データの命名規約はアプリが知らないので、
   *  式そのものを画面に出して編集できるようにする。 */
  presetKana1: '仮名: ○○付近の領域NN',
  presetKana2: '仮名: ○○の島NN',
  presetKana3: '仮名: （○○不明国X）',
  presetKana4: '仮名: ○○の海域NN',
  presetKana5: '仮名: ??? を含む',
  presetDuplicateName: '名前が重複しているもの',
  presetNoKindLabel: '種別が未設定のもの',
  presetChangedThisYear: 'この年に変更されたもの',
  presetFamily: 'この地物と上位・下位領域（親・自身・子孫）',
  presetMarked: 'チェックを付けたもの',
} as const;

/**
 * 「検索して移動」（Ctrl+P。設計書 §C.2 の 26）の文言。
 *
 * **年を属性の検索対象に入れない**（C10 の罠を作り直さない）。数字だけなら年、文字を
 * 含むなら地物名だけを探す。
 */
export const JUMP_STRINGS = {
  title: '検索して移動',
  inputAria: '地物名・年・コマンドを入力',
  placeholder: '地物名／年／> でコマンド',
  yearCandidate: (year: string): string => `${year} へ移動`,
  /**
   * **時間軸の範囲の外の年**（2026-09-06、2 回目の手直し）。押せない候補として出す。
   * 旧版は普通の候補として出し、押すと黙って端へ丸めていた（表示と行き先が違う）。
   */
  yearOutOfTimeline: (year: string, min: string, max: string): string =>
    `${year}（時間軸の範囲外。現在の時間軸は ${min}〜${max}）`,
  commandPrefixHint: '> を先頭に付けるとコマンドを検索します。',
  more: (n: number): string => `ほかに ${String(n)} 件（Enter で一覧を表示）`,
  noCandidate: '一致する候補がありません。',
  closeLabel: '閉じる',
} as const;

/** 診断ログの最初の 1 行（`log-sink.ts`）と、診断の板の部品の中の文（`HelpToolsController.tsx`）。 */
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
