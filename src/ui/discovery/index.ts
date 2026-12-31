export {
  FEATURE_KIND_AXIS,
  type FeatureKindAxis,
  type DomainFeatureKind,
  kindAxisOf,
} from './axes';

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

export {
  type FeatureDisplayMeta,
  DIM_OPACITY_FACTOR,
  type ResolvedFeatureDisplay,
  resolveFeatureDisplay,
  isEmphasizedByOtherAxis,
  type HiddenReason,
  hiddenReasonOf,
} from './visibility';

export {
  type SearchableFeature,
  searchFeatures,
} from './search';

export { wireGlobalErrorHandlers } from './error-wiring';

export {
  LOG_LEVEL,
  type LogLevel,
  type LogEntry,
  DiagnosticLogger,
} from './log';

export {
  resolveDiagnosticLogSink,
  logSessionStart,
} from './log-sink';

export { ErrorBoundary } from './ErrorBoundary';

// 地物一覧（台帳）— 行の組み立てと仮想スクロール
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

export { DIAGNOSTICS_STRINGS } from './strings';
