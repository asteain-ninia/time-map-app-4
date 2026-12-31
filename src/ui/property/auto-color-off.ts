// 自動配色を切ったときに、いま塗られている色を手動の色として残す。
//
// 色を入れ替えるのは、自動配色が有効な記録で、この下書きで初めて切ったときだけ。
// それ以外の下書きは、もう手動の色を持っている。切り替えるたびに入れ替えると、入力した色が、
// 有効に戻してまた切っただけで消える。

import { manualColorsOnDisable } from '../../domain/coloring';
import { isAreaFeature, type Feature } from '../../domain/feature';

import type { StyleValues } from './style-section';

/**
 * 自動配色の切り替えに合わせて、見た目の欄の次の値を直す。初めて切ったときだけ、
 * 通常の色・選択時の色とそれぞれの透明度を、地物にいま塗られている色で置き換える。
 * 有効に戻したときの色は、確定のときに自動配色が決める。
 *
 * `draftAlreadyManual` は、この下書きですでに 1 度切ったか。`PropertyPanel` が下書きと一緒に
 * 持つ。
 */
export function styleOnAutoColorToggle(
  feature: Feature,
  current: StyleValues,
  next: StyleValues,
  draftAlreadyManual = false,
): StyleValues {
  if (!(current.autoColorEnabled === true && next.autoColorEnabled === false)) return next;
  if (!isAreaFeature(feature) || !feature.color.autoColorEnabled || draftAlreadyManual) return next;
  const kept = manualColorsOnDisable(feature.color);
  return {
    ...next,
    autoColorEnabled: kept.autoColorEnabled,
    fillColor: kept.fillColor,
    fillOpacity: kept.fillOpacity,
    selectedColor: kept.selectedColor,
    selectedOpacity: kept.selectedOpacity,
  };
}
