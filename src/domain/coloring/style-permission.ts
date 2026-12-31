// 色を編集できるかと、自動配色の切り替え。色の値は、自動配色が無効のときだけ編集できる。
// 自動配色のチェックは、どちらのときも切り替えられる。

import type { Color, ColorInfo, FeatureColorInfo } from '../attributes';
import { withAutoColorEnabled, withFillColor, withSelectedColor } from '../attributes';
import { FEATURE_KIND, type FeatureKind } from '../feature';

/** 自動配色と境界色が地図に反映される種類か。面情報だけが真。 */
export function usesAreaStyle(kind: FeatureKind): boolean {
  return kind === FEATURE_KIND.Leaf || kind === FEATURE_KIND.Aggregate;
}

/** 色の値（塗り・選択時の色・透明度）を編集できるか。 */
export function colorValuesEditable(autoColorEnabled: boolean): boolean {
  return !autoColorEnabled;
}

/** 自動配色の有効・無効のチェックボックスを切り替えられるかを返す。常に true である。 */
export function autoColorToggleable(): boolean {
  return true;
}

/** 自動配色を無効にしたときの色。いまの自動の色を、手動の色として残す。 */
export function manualColorsOnDisable<C extends FeatureColorInfo>(current: C): C {
  return withAutoColorEnabled(current, false);
}

/** 自動配色の色を書き込み、自動配色を有効にする。 */
export function applyAutoColors(
  current: ColorInfo,
  fillColor: Color,
  selectedColor: Color,
): ColorInfo {
  const withAuto = withAutoColorEnabled(current, true);
  const withFill = withFillColor(withAuto, fillColor);
  return withSelectedColor(withFill, selectedColor);
}
