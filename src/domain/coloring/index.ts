// U33 の公開バレル。面情報のスタイル属性と自動四色配色（FR-100 / FR-101 / FR-102）。
//
// 純粋なドメインロジックのみを公開する。内容は、決定的な色計算（16 進表記と HSL の相互変換、
// 選択時の色と派生色の規則）、パレット展開（基準色の後に決定的な派生色を生成）、
// 隣接グラフの正規化と署名、自動配色の計画作成（貪欲法による四色割り当て。
// ID から塗り色・選択時の色へ変換）、結果状態を契機とする再配色コマンド（教訓 5.6）、
// 自動配色と手動配色のスタイル変更可否規則（教訓 5.13）。
// 描画・UI・シェル層への依存は持たない（依存方向はドメイン層へ内向き）。

export {
  type Hsl,
  parseHex,
  rgbToHex,
  rgbToHsl,
  hslToRgb,
  deriveSelectedColor,
  deriveColor,
  SELECTION_LIGHTEN_STEP,
  SELECTION_SATURATE_STEP,
  DERIVE_HUE_STEP_DEG,
  DERIVE_LIGHTNESS_STEP,
  DERIVE_SATURATION_STEP,
} from './color-math';

export {
  type PaletteThemeId,
  type Palette,
  DEFAULT_PALETTE_THEME,
  DEFAULT_BASE_COLORS,
  DEFAULT_PALETTE,
  createPalette,
  baseColorCount,
  colorAtIndex,
  isBaseColorIndex,
} from './palette';

export {
  type AdjacencyEdge,
  type AdjacencyGraph,
  buildAdjacencyGraph,
  neighborsOf,
  adjacencySignature,
} from './adjacency';

export { buildAdjacencyFromLeaves } from './adjacency-from-features';

export {
  type FeatureColorPlan,
  type ColorPlan,
  type PeriodNeighbor,
  computeColorPlan,
  computeColorPlanFor,
} from './auto-color';

export {
  colorValuesEditable,
  usesAreaStyle,
  paletteSelectable,
  autoColorToggleable,
  manualColorsOnDisable,
  applyAutoColors,
} from './style-permission';

export {
  type FeatureColorPort,
  type FeatureColorWrite,
  type PeriodRange,
  type AdjacencyTransition,
  type PaletteTransition,
  RECOLOR_COMMAND_KIND,
  RECOLOR_COMMAND_LABEL,
  composeWithRecolor,
} from './recolor-command';
