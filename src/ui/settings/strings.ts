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
  propertyConsentBody: '設定を保存すると、右サイドバーに入力中の内容が失われます。',
  propertyConsentKeep: '設定に戻る',
  finishPropertyConfirmationBeforePaletteSave:
    '先に設定を閉じて「入力中の内容があります」の確認に答えるか、配色の変更を取りやめてから設定を保存してください。',
  propertyConsentDiscard: '入力中の内容を捨てて設定を保存',
  /**
   * 設定を保存すると、いま見ている年がタイムラインの範囲の外へ出て、道具の描きかけを捨てることになるとき
   * （B492。所有者の裁定 2026-12-23: 保存する前に聞く）。
   */
  drawingConsentBody:
    '描きかけがあります。設定を保存すると、いま見ている年がタイムラインの範囲の外に出るので、描きかけを捨てることになります。捨てますか？',
  drawingConsentKeep: '設定に戻る',
  drawingConsentDiscard: '描きかけを捨てて設定を保存',
  finishBackupConfirmationBeforeSave: '先にバックアップの確認に答えてから、もう一度設定を保存してください。',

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
    'これらの設定はプロジェクトごとに保存されます（変更すると未保存状態になります）。',
  /** Hint shown under the app tab clarifying the save context (教訓 5.36). */
  appScopeHint: 'これらの設定はアプリ全体に適用され、どのプロジェクトでも共通です。',
  /**
   * K-6「読むだけ」の告知（教訓 5.13 / 5.36）。プロジェクト設定は保存ファイルの中身
   * なので、表示専用モードの間は 1 件も変更できない。入力を disabled にするだけだと
   * 「なぜ押せないのか」が画面から読み取れず、利用者は壊れたと受け取る（過去に同じ
   * 形で「押せないボタン」の問い合わせが出ている）ので、理由と戻り方を必ず添える。
   * アプリ全体設定は所有者裁定どおり変更できるので、その旨も同じ 1 文に入れる。
   */
  projectReadOnlyHint:
    '「読むだけ」の間はプロジェクト設定を変更できません（アプリ全体設定は変更できます）。変更するには 追加 か 編集 のモードへ切り替えてください。',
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
  timelineMinYear: 'タイムライン最小年',
  timelineMaxYear: 'タイムライン最大年',
  // FR-13 グリッド ON/OFF切替 (受け入れ基準 9).
  gridVisible: 'グリッドを表示',
  gridSpacingDeg: 'グリッド間隔',
  gridColor: 'グリッド色',
  gridOpacity: 'グリッド不透明度',
  baseMapId: 'ベースマップ',
  areaLabelOccupancyThreshold: '面情報ラベル表示閾値（画面占有率）',
  newAreaAutoColorDefault: '新規面の自動配色を既定で有効にする',
  defaultPaletteTheme: '既定パレットテーマ',
  customPalette: 'カスタムパレット',
  // FR-10 zoom-limit inputs (provided by U39; range 0.1×..10000×, min ≤ max).
  zoomMin: '最小ズーム倍率',
  zoomMax: '最大ズーム倍率',
} as const;

/** Base-map controls (FR-04 / FR-109; replacement runs through the host runner). */
export const BASEMAP_STRINGS = {
  /** Button that hands the replacement request to the host (起動点のみ). */
  replace: 'ベースマップを差し替え…',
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
  hint: 'これらの設定はアプリ全体に効きます（どのプロジェクトでも共通）。［適用］ですぐに効きます。',
  interval: '自動保存の間隔（分）',
  generations: '残す世代の数',
  apply: '適用',
  applied: '適用しました。',
  intervalInvalid: `自動保存の間隔は ${String(AUTO_SAVE_INTERVAL_MINUTES_RANGE.min)}〜${String(AUTO_SAVE_INTERVAL_MINUTES_RANGE.max)} 分の整数で入れてください。`,
  /**
   * 下限は 2（増分 8D の手直し）。いちばん新しい世代はいまのファイルの写しなので、1 では
   * 戻す先が無い。理由も一緒に言う。
   */
  generationsInvalid: `残す世代の数は ${String(BACKUP_GENERATIONS_RANGE.min)}〜${String(BACKUP_GENERATIONS_RANGE.max)} の整数で入れてください（いちばん新しい世代はいまのファイルと同じ中身なので、1 つでは戻せません）。`,
  /** いまの世代の数（V14 の入口）。 */
  generationCount: (sourceName: string, count: number): string =>
    `${sourceName} の世代はいま ${String(count)} 個あります（ファイル →「以前の保存から開く」で戻せます）。`,
  generationNone: '戻せる世代はまだありません。保存するたびに 1 世代ずつ残ります。',
  /** どのファイルの世代を数えればよいか分からない（増分 8D の手直し。「無い」とは言わない）。 */
  generationNoBasis:
    '開いているファイルがありません。ファイルを開くか保存すると、その世代の数を出します。',
  generationLoading: '世代を数えています…',
  generationUnavailable: '世代の数を読めませんでした。',
  /** 世代数を下げると次の保存で消える数（増分 8D の手直し。欄の下に先に出す）。 */
  shrinkPreview: (sourceName: string, deleteCount: number, keep: number): string =>
    `この数にすると、次に保存したときに ${sourceName} の古い世代が ${String(deleteCount)} 個消えます（残すのは新しい ${String(keep)} 個です）。`,
  /** 世代数を下げた（いま開いているファイルで数が出せないとき）。 */
  shrinkGeneric:
    '残す数を減らすと、ファイルを次に保存したときに、その数を超える古い世代から消えます。',
  /** ［適用］／［保存］で出す確認（いま開いているファイルで消える数が分かるとき）。 */
  shrinkConfirm: (sourceName: string, deleteCount: number): string =>
    `次の保存で ${sourceName} の古い世代が ${String(deleteCount)} 個消えます（ほかのファイルも、次に保存したときに新しい数を超える分が消えます）。この数にしますか？`,
  /**
   * ［適用］／［保存］で出す確認（数が分からないとき。増分 8D の再手直し・司令塔の決定 2-3:
   * 開いているファイルが無くても、下げたら必ず確かめる）。
   */
  shrinkConfirmGeneric: (keep: number): string =>
    `次に保存したファイルの古い世代が、新しい数（${String(keep)} 個）を超える分だけ消えます。この数にしますか？`,
  shrinkConfirmYes: 'この数にする',
  shrinkConfirmNo: 'やめる（数を戻す）',
  /** 設定を書けなかった（増分 8D の手直し。入力は残す）。 */
  writeFailed: (detail: string): string =>
    `設定をファイルに書き込めませんでした${detail.length > 0 ? `（${detail}）` : ''}。値は変えていません。`,
  /** 自動保存がいつ動くか（静かに待機していることを先に言う。状態行の断り書きと同じ趣旨）。 */
  autoSaveNote:
    '自動保存は、保存先が決まっていて上書きを一度確かめたファイルにだけ、変更があるときに書きます。',
} as const;

/** App-wide field labels (FR-110). */
export const APP_FIELD_STRINGS = {
  snapDistancePx: '共有頂点スナップ距離 (px)',
  renderFps: '描画更新頻度 (FPS)',
  vertexMarkerCap: '全頂点マーカー表示上限',
  undoStackSize: 'アンドゥ履歴の上限',
  showConflictGuide: '重なり解決画面の使い方を表示する',
  showFirstRunGuide: '起動時にこの画面の使い方を表示する',
} as const;

/** 設定の値の断り（`validation.ts` の `REJECTION`）。数や一覧は呼ぶ側で整える。 */
export const SETTINGS_REJECTION_TEXT = {
  timelineOrder: 'タイムラインの最小年は最大年より小さくしてください。',
  equatorNonPositive: '赤道長は 0 より大きい値を入力してください。',
  flatteningRange: `扁平率は ${String(FLATTENING_MIN)} 以上 ${String(FLATTENING_MAX)} 以下の値を入力してください。`,
  gridVisibleType: 'グリッド表示は ON / OFF のいずれかで指定してください。',
  gridOpacityRange: 'グリッド不透明度は 0 から 1 の範囲で入力してください。',
  occupancyRange: '面情報ラベル表示閾値は 0 から 1 の範囲で入力してください。',
  snapDistanceRange: '共有頂点スナップ距離は 0 以上の数値で入力してください。',
  vertexMarkerCapRange: '全頂点マーカー表示上限は 0 以上の整数で入力してください。',
  undoStackSizeRange: 'アンドゥ履歴の上限は 1 以上の整数で入力してください。',
  notANumber: '数値を入力してください。',
  /**
   * 数の欄が空のまま［保存］された（バグ狩り 2026-11-08-3 の 1-12）。どの欄かを名前で言う ――
   * 以前は空が 0 に読まれ、欄によって黙って前の値に戻ったり、最小と最大の順のような関係の
   * ない理由で断られたりした。
   */
  empty: (label: string): string => `「${label}」が空です。数を入れてください。`,
  timelineYearBound: (max: string): string =>
    `タイムラインの年は整数かつ ±${max} 年以内で入力してください。`,
  /** 選べるグリッド間隔を並べるときの区切り。 */
  gridSpacingSeparator: '・',
  gridSpacing: (spacings: string): string =>
    `グリッド間隔は ${spacings} 度のいずれかを選んでください。`,
  fpsRange: (min: string, max: string): string =>
    `描画更新頻度は ${min} から ${max} FPS の範囲で入力してください。`,
} as const;

/** 設定の画面の部品の中の文（`SettingsDialog.tsx`）。 */
export const SETTINGS_DIALOG_TEXT = {
  customPaletteColorLabel: (index: string): string => `カスタムパレット色 ${index}`,
} as const;
