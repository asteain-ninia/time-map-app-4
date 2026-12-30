// 自動配色とスタイルの公開窓口。

export { deriveSelectedColor } from './color-math';

export {
  type PaletteThemeId,
  type Palette,
  DEFAULT_BASE_COLORS,
  DEFAULT_PALETTE,
  createPalette,
  colorAtIndex,
} from './palette';

export { computeColorPlan } from './auto-color';

export {
  colorValuesEditable,
  usesAreaStyle,
  autoColorToggleable,
  manualColorsOnDisable,
} from './style-permission';

export {
  type FeatureColorPort,
  type FeatureColorWrite,
  type PeriodRange,
  type AdjacencyTransition,
  type PaletteTransition,
  RECOLOR_COMMAND_LABEL,
  composeWithRecolor,
} from './recolor-command';
