// U18 のベースマップ関連ドメインロジックの公開モジュール（FR-03 / FR-04 / FR-12 / FR-13）。
// フレームワークに依存しない純粋な関数と定数を提供する。内容は、形式の妥当性検査・補正・代替処理の
// 判定（FR-04）、プリセット参照と表示ベースマップの決定（FR-03）、グリッドモデル・強調判定・ラベル
// 正規化（FR-13）、ズームに応じた経度シフトと中心経度プリセット（FR-12）である。描画は描画層、
// ウィジェットは UI 層が担当し、どちらもこれらを利用する（依存方向は internal → domain）。

export {
  MAX_IMAGE_DIMENSION_PX,
  MAX_BASE_MAP_IMAGE_BYTES,
  fitsBaseMapPixelLimit,
  validateImageDescriptor,
  type CorrectedDimensions,
  BASEMAP_OUTCOME,
  BASEMAP_FALLBACK_REASON,
  decideBasemapReplacement,
} from './format';

export {
  PRESET_BASEMAP_ID,
  type EquirectangularMeta,
  FULL_WORLD_META,
  DISPLAYED_BASEMAP,
  type DisplayedBasemapKind,
  resolveDisplayedBasemap,
} from './preset';

export {
  GRID_SPACINGS_DEG,
  type GridSpacingDeg,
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
  applyLongitudeShift,
  CENTER_LON_PRESET,
  type CenterLonPreset,
  centerLonForPreset,
  parseAbsoluteCenterLon,
  formatCenterLonDisplay,
} from './longitude-shift';
