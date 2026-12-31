// 背景地図・経緯線・経度の移動の公開窓口。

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
