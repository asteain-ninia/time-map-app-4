// U41 public barrel — 表示制御 / 検索 / エラー処理・ログ / バリデーション / 文言集約.
//
// 横断の「発見・健全性・文言基盤」(FR-113 / FR-115 / FR-116 / FR-117 / FR-118)。
// 純粋ロジック (フィルター・検索・バリデーション・エラー変換・表示状態解決) は React /
// Canvas / Zustand に依存せず Vitest 単体でテスト可能 (技術方針 2.13, NFR 5.8).
// 描画への反映は表示状態 (visibility 解決・検索ハイライト) を購読する規約で、本ユニットは
// 描画ロジックを持たない (技術方針 2.3).

// axes (FR-113 / FR-34 / FR-38)
export {
  FEATURE_KIND_AXIS,
  type FeatureKindAxis,
  type DomainFeatureKind,
  kindAxisOf,
} from './axes';

// filter state (FR-113)
export {
  type FilterState,
  DEFAULT_FILTER_STATE,
  setKindVisible,
  setDepthThreshold,
  setOpacity,
  setIndividualHidden,
  setEmphasizedIds,
  setEmphasizedKinds,
  setEmphasizedDepth,
  KIND_LABEL_TOGGLE,
  type KindLabelToggle,
  setKindLabelToggle,
  setFeatureEmphasized,
  setKindEmphasized,
  clearEmphasis,
  clearIndividualOverrides,
  reconcileToLiveFeatures,
  isFilterInert,
} from './filter-state';

// the single display-state resolution (教訓 5.29)
export {
  type FeatureDisplayMeta,
  DIM_OPACITY_FACTOR,
  type ResolvedFeatureDisplay,
  resolveFeatureDisplay,
  isEmphasizedByOtherAxis,
  type HiddenReason,
  hiddenReasonOf,
} from './visibility';

// search (FR-113, 教訓 5.3 / 5.5)
export {
  type SearchableFeature,
  searchFeatures,
} from './search';

// production wiring for the global handlers (FR-117, 教訓 5.7)
export { wireGlobalErrorHandlers } from './error-wiring';

// log + diagnostics (FR-117 / FR-02, 教訓 5.15 / 5.41)
export {
  LOG_LEVEL,
  type LogLevel,
  type LogEntry,
  DiagnosticLogger,
} from './log';

// diagnostic-log FILE SINK bridge + session marker (FR-117 / FR-02, 教訓 5.7 / 5.41)
export {
  resolveDiagnosticLogSink,
  logSessionStart,
} from './log-sink';

// React error boundary (FR-117)
export { ErrorBoundary } from './ErrorBoundary';

// 地物一覧（台帳）— 行の組み立てと仮想スクロール（増分 4 / 設計書 §C.5）
export {
  type LedgerFeature,
  LEDGER_ROW_HEIGHT,
  ledgerWindow,
  buildLedgerRows,
} from './ledger';

// 一覧のセッション状態（母集団・並べ方・絞り込み・展開）
export {
  LEDGER_MODE,
  DEFAULT_LEDGER_STATE,
} from './ledger-state';

// strings (FR-115 / FR-118)
export { DIAGNOSTICS_STRINGS } from './strings';
