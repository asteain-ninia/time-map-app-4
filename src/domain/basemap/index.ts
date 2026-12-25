// U18 のベースマップ関連ドメインロジックの公開バレル（FR-03 / FR-04 / FR-12 / FR-13）。
// フレームワークに依存しない純粋な関数と定数を提供する。
// 内容は、形式の妥当性検査・補正・代わりの処理の判定（FR-04）、プリセット参照と表示ベースマップの
// 決定（FR-03）、グリッドモデル・強調判定・ラベル正規化（FR-13）、ズームに応じた経度シフトと中心
// 経度プリセット（FR-12）である。描画は描画層、ウィジェットは UI 層が担当し、
// どちらもこれらの純粋な値を利用する（依存方向は internal → domain）。

export {
  EQUIRECTANGULAR_ASPECT,
  ASPECT_TOLERANCE,
  MAX_CORRECTABLE_ASPECT_FACTOR,
  MAX_IMAGE_DIMENSION_PX,
  MIN_IMAGE_DIMENSION_PX,
  MAX_BASE_MAP_IMAGE_BYTES,
  type ValidatedImageDescriptor,
  IMAGE_VALIDATION_ERROR,
  type ImageValidationError,
  type ImageValidation,
  validateImageDescriptor,
  aspectRatio,
  isFormatAdequate,
  isCorrectable,
  type CorrectedDimensions,
  correctedDimensions,
  BASEMAP_OUTCOME,
  BASEMAP_FALLBACK_REASON,
  type BasemapFallbackReason,
  type BasemapDecision,
  decideBasemapReplacement,
} from './format';

export { basemapNotice } from './messages';

export {
  PRESET_BASEMAP_ID,
  type EquirectangularMeta,
  FULL_WORLD_META,
  DISPLAYED_BASEMAP,
  type DisplayedBasemapKind,
  type ResolvedBasemap,
  resolveDisplayedBasemap,
} from './preset';

export {
  GRID_SPACINGS_DEG,
  type GridSpacingDeg,
  DEFAULT_GRID_SPACING_DEG,
  isGridSpacing,
  coerceGridSpacing,
  GRID_EMPHASIS,
  type GridEmphasis,
  latitudeEmphasis,
  longitudeEmphasis,
  LAT_MIN_DEG,
  LAT_MAX_DEG,
  graticuleLatitudes,
  graticuleLongitudes,
  formatLatitudeLabel,
  formatLongitudeLabel,
} from './grid';

export {
  SHIFT_PX_PER_UNIT,
  shiftToLonDelta,
  applyLongitudeShift,
  CENTER_LON_PRESET,
  type CenterLonPreset,
  CENTER_LON_PRESET_VALUE,
  centerLonForPreset,
  parseAbsoluteCenterLon,
  representativeCenterLon,
  formatCenterLonDisplay,
} from './longitude-shift';
