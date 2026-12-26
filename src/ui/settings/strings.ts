// UI layer (U38 / settings): Japanese UI text for the settings dialog, centralised
// (FR-115 / NFR 5.7, 技術方針 5.5「i18n 抽象なし方針」).
//
// Every user-visible string the settings dialog shows lives here as a plain
// constant; no component hardcodes a literal inline (教訓 5.19: 表示文言・分岐識別子
// は定数を経由する). Validation rejection messages are produced from a single map so
// the dialog UI and the confirm-entry validation (which can be hit without the UI)
// return the SAME Japanese reason (教訓 5.26). A future localisation unit (FR-7.2)
// forks this single module — there is no i18n abstraction layer.

import { FLATTENING_MAX, FLATTENING_MIN } from '../../domain/persistence/settings-constraints';
import {
  AUTO_SAVE_INTERVAL_MINUTES_RANGE,
  BACKUP_GENERATIONS_RANGE,
} from '../../shell/ipc/contract';

/** Dialog chrome: title, tab labels, action buttons. */
export const SETTINGS_STRINGS = {
  propertyConsentBody: '設定を保存すると、右サイドバーの未確定の変更が失われます。',
  propertyConsentKeep: '設定に戻る',
  propertyConsentDiscard: '未確定の変更を破棄して設定を保存',
  /**
   * 設定を保存すると、いま見ている年がタイムラインの範囲の外へ出て、道具の描きかけを捨てることになるとき
   * （B492。所有者の裁定 2026-12-23: 保存する前に聞く）。
   */
  drawingConsentBody:
    '作成中の形があります。設定を保存すると表示中の年が時間軸の範囲外になるため、作成中の形は破棄されます。破棄して保存しますか？',
  drawingConsentKeep: '設定に戻る',
  drawingConsentDiscard: '作成中の形を破棄して設定を保存',

  /** Dialog title. */
  title: '設定',
  /** Tab label for project-specific settings (FR-109). */
  tabProject: 'プロジェクト設定',
  /** Tab label for app-wide settings (FR-110). */
  tabApp: 'アプリ全体設定',
  /** 増分 8D: 保存とバックアップの節（G-5）。 */
  tabBackup: '保存とバックアップ',
  /** Hint shown under the project tab clarifying the save context (教訓 5.36). */
  projectScopeHint:
    'これらの設定はプロジェクトごとに保存されます（変更すると未保存の変更になります）。',
  /** Hint shown under the app tab clarifying the save context (教訓 5.36). */
  appScopeHint: 'これらの設定はアプリ全体に適用され、どのプロジェクトでも共通です。',
  /**
   * K-6「閲覧のみ」の告知（教訓 5.13 / 5.36）。プロジェクト設定は保存ファイルの中身
   * なので、表示専用モードの間は 1 件も変更できない。入力を disabled にするだけだと
   * 「なぜ押せないのか」が画面から読み取れず、利用者は壊れたと受け取る（過去に同じ
   * 形で「押せないボタン」の問い合わせが出ている）ので、理由と戻り方を必ず添える。
   * アプリ全体設定は所有者裁定どおり変更できるので、その旨も同じ 1 文に入れる。
   */
  projectReadOnlyHint:
    '「閲覧のみ」の間はプロジェクト設定を変更できません（アプリ全体設定は変更できます）。変更するには編集ロックを解除してください。',
  /** Save / apply button (確定). */
  save: '保存',
  /** Cancel button: discards all draft state (教訓 5.2). */
  cancel: 'キャンセル',
  /** Close (×) button label. */
  close: '閉じる',
} as const;

/** Project-specific field labels (FR-109). */
export const PROJECT_FIELD_STRINGS = {
  projectName: 'プロジェクト名',
  projectDescription: '説明',
  equatorLengthKm: '赤道長 (km)',
  flattening: '扁平率',
  timelineMinYear: '時間軸の最小年',
  timelineMaxYear: '時間軸の最大年',
  // FR-13 グリッド ON/OFF切替 (受け入れ基準 9).
  gridVisible: 'グリッドを表示',
  gridSpacingDeg: 'グリッド間隔',
  gridColor: 'グリッド色',
  gridOpacity: 'グリッド不透明度',
  baseMapId: 'ベースマップ',
  areaLabelOccupancyThreshold: '面情報ラベルの表示閾値（画面占有率）',
  newAreaAutoColorDefault: '新規の面の自動配色を既定で有効にする',
  defaultPaletteTheme: '既定のパレットテーマ',
  customPalette: 'カスタムパレット',
  // FR-10 zoom-limit inputs (provided by U39; range 0.1×..10000×, min ≤ max).
  zoomMin: '最小ズーム倍率',
  zoomMax: '最大ズーム倍率',
} as const;

/** Base-map controls (FR-04 / FR-109; replacement runs through the host runner). */
export const BASEMAP_STRINGS = {
  /** Button that hands the replacement request to the host (起動点のみ). */
  replace: 'ベースマップを差し替える…',
  /**
   * Note clarifying the FR-04 contract: only the image is swapped — the current
   * projection / range (正距円筒メタ) is kept, so features stay aligned. Unreadable
   * images are rejected and the current map is kept.
   */
  note: '同一投影・範囲を前提に画像のみを差し替えます（PNG / JPEG）。読み込めない画像は適用されません。',
} as const;

/** Custom-palette management controls (FR-109 / FR-102). */
export const PALETTE_STRINGS = {
  add: '色を追加',
  remove: '削除',
  empty: 'カスタムパレットは空です。',
} as const;

/**
 * 「保存とバックアップ」の節（増分 8D / 設計書 G-5・FR-108、V12 の合格条件④）。
 * 自動保存の間隔と残す世代の数。アプリ全体に効く（どのプロジェクトでも同じ）。
 */
export const BACKUP_SETTINGS_STRINGS = {
  hint: 'これらの設定はアプリ全体に適用されます（どのプロジェクトでも共通）。［適用］を押すとすぐに反映されます。',
  interval: '自動保存の間隔（分）',
  generations: '残す世代の数',
  apply: '適用',
  applied: '適用しました。',
  intervalInvalid: `自動保存の間隔は ${String(AUTO_SAVE_INTERVAL_MINUTES_RANGE.min)}〜${String(AUTO_SAVE_INTERVAL_MINUTES_RANGE.max)} 分の整数で入力してください。`,
  /**
   * 下限は 2（増分 8D の手直し）。いちばん新しい世代はいまのファイルの写しなので、1 では
   * 戻す先が無い。理由も一緒に言う。
   */
  generationsInvalid: `残す世代の数は ${String(BACKUP_GENERATIONS_RANGE.min)} 以上 ${String(BACKUP_GENERATIONS_RANGE.max)} 以下の整数で入力してください。最新の世代は現在のファイルと同じ内容のため、1 世代では前の状態に戻せません。`,
  /** いまの世代の数（V14 の入口）。 */
  generationCount: (sourceName: string, count: number): string =>
    `${sourceName} の世代は現在 ${String(count)} 個あります（「ファイル」→「バックアップから開く」から戻せます）。`,
  generationNone: '戻せる世代はまだありません。保存するたびに 1 世代ずつ残ります。',
  /** どのファイルの世代を数えればよいか分からない（増分 8D の手直し。「無い」とは言わない）。 */
  generationNoBasis:
    '開いているファイルがありません。ファイルを開くか保存すると、世代の数を表示します。',
  generationLoading: '世代数を確認しています…',
  generationUnavailable: '世代の数を取得できませんでした。',
  /** 世代数を下げると次の保存で消える数（増分 8D の手直し。欄の下に先に出す）。 */
  shrinkPreview: (sourceName: string, deleteCount: number, keep: number): string =>
    `この数に変更すると、次の保存時に ${sourceName} の古い世代が ${String(deleteCount)} 個削除されます（新しい ${String(keep)} 個が残ります）。`,
  /** 世代数を下げた（いま開いているファイルで数が出せないとき）。 */
  shrinkGeneric:
    '残す数を減らすと、次にファイルを保存したときに、その数を超える古い世代から削除されます。',
  /** ［適用］／［保存］で出す確認の見出し。 */
  shrinkConfirmTitle: (keep: number): string => `残す世代の数を ${String(keep)} に減らします`,
  /** ［適用］／［保存］で出す確認（いま開いているファイルで消える数が分かるとき）。 */
  shrinkConfirm: (sourceName: string, deleteCount: number): string =>
    `次の保存時に ${sourceName} の古い世代が ${String(deleteCount)} 個削除されます。ほかのファイルも、次の保存時に上限を超える古い世代が削除されます。この数に変更しますか？`,
  /**
   * ［適用］／［保存］で出す確認（数が分からないとき。増分 8D の再手直し・司令塔の決定 2-3:
   * 開いているファイルが無くても、下げたら必ず確かめる）。
   */
  shrinkConfirmGeneric: (keep: number): string =>
    `次に保存したファイルで、新しい上限（${String(keep)} 個）を超える古い世代が削除されます。この数に変更しますか？`,
  shrinkConfirmYes: 'この数に変更する',
  shrinkConfirmNo: 'キャンセル（数を戻す）',
  /** 設定を書けなかった（増分 8D の手直し。入力は残す）。 */
  writeFailed: (detail: string): string =>
    `設定をファイルに書き込めませんでした${detail.length > 0 ? `（${detail}）` : ''}。値は変更していません。`,
  /** 自動保存がいつ動くか（静かに待機していることを先に言う。状態行の断り書きと同じ趣旨）。 */
  autoSaveNote:
    '自動保存は、保存先が決まっていて一度上書きを確認したファイルにのみ、変更があるときに実行されます。',
} as const;

/** App-wide field labels (FR-110). */
export const APP_FIELD_STRINGS = {
  /** 描くときの吸着の許容範囲は別にあり、オプションバーの「吸着 ▾」で決める。 */
  snapDistancePx: '頂点を移動するときの吸着の許容範囲 (px)',
  renderFps: '描画更新頻度 (FPS)',
  vertexMarkerCap: '全頂点マーカー表示上限',
  undoStackSize: '「元に戻す」の履歴上限',
  showConflictGuide: '重なりの解決画面の使い方を表示する',
  showFirstRunGuide: '起動時に使い方の案内を表示する',
} as const;

/** 設定の値の断り（`validation.ts` の `REJECTION`）。数や一覧は呼ぶ側で整える。 */
export const SETTINGS_REJECTION_TEXT = {
  timelineOrder: '時間軸の最小年は最大年より小さくしてください。',
  equatorNonPositive: '赤道長は 0 より大きい値を入力してください。',
  flatteningRange: `扁平率は ${String(FLATTENING_MIN)} 以上 ${String(FLATTENING_MAX)} 以下の値を入力してください。`,
  gridVisibleType: 'グリッド表示は ON / OFF のいずれかで指定してください。',
  gridOpacityRange: 'グリッド不透明度は 0 以上 1 以下の数値で入力してください。',
  occupancyRange: '面情報ラベル表示閾値は 0 以上 1 以下の数値で入力してください。',
  snapDistanceRange: '頂点を移動するときの吸着の許容範囲は 0 以上の数値で入力してください。',
  vertexMarkerCapRange: '全頂点マーカー表示上限は 0 以上の整数で入力してください。',
  undoStackSizeRange: '「元に戻す」の履歴上限は 1 以上の整数で入力してください。',
  notANumber: '数値を入力してください。',
  /**
   * 数の欄が空のまま［保存］された（バグ狩り 2026-11-08-3 の 1-12）。どの欄かを名前で言う ――
   * 以前は空が 0 に読まれ、欄によって黙って前の値に戻ったり、最小と最大の順のような関係の
   * ない理由で断られたりした。
   */
  empty: (label: string): string => `「${label}」が未入力です。数値を入力してください。`,
  timelineYearBound: (max: string): string =>
    `時間軸の年は ±${max} 年以内の整数で入力してください。`,
  /** 選べるグリッド間隔を並べるときの区切り。 */
  gridSpacingSeparator: '・',
  gridSpacing: (spacings: string): string =>
    `グリッド間隔は ${spacings} 度のいずれかを選択してください。`,
  fpsRange: (min: string, max: string): string =>
    `描画更新頻度は ${min}〜${max} FPS の範囲で入力してください。`,
} as const;

/** 設定の画面の部品の中の文（`SettingsDialog.tsx`）。 */
export const SETTINGS_DIALOG_TEXT = {
  customPaletteColorLabel: (index: string): string => `カスタムパレット色 ${index}`,
} as const;
