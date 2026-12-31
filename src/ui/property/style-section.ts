// 右サイドバーの見た目の節で、どの欄を変えられるかを決める。
//
// 色と透明度を変えられるのは、自動配色が無効なときだけ。自動配色の切り替えは、いつでもできる。
// 点情報と線情報には自動配色が無いので、切り替えの欄を出さず、色はいつでも変えられる。
//
// 透明度は 0〜1 の値で、`#rrggbb` の色とは別に持つ。

import {
  colorValuesEditable,
  autoColorToggleable,
} from '../../domain/coloring';
import type { PointAppearance } from '../../domain/point-appearance';
import { STYLE_STRINGS } from './messages';

export { STYLE_STRINGS };

/** 見た目の欄ごとの、変えられるかどうか。 */
export interface StylePermissions {
  readonly colorValuesEditable: boolean;
  readonly autoColorToggleable: boolean;
  /** 自動配色の欄を出すか（面情報だけ）。 */
  readonly autoColorShown: boolean;
}

/** 自動配色の有無から決める。`areaStyle` は `usesAreaStyle` の答え。 */
export function resolveStylePermissions(autoColorEnabled: boolean | undefined, areaStyle: boolean): StylePermissions {
  return {
    autoColorShown: areaStyle,
    colorValuesEditable: !areaStyle || colorValuesEditable(autoColorEnabled === true),
    autoColorToggleable: autoColorToggleable(),
  };
}

export interface StyleValues extends PointAppearance {
  /** 面情報だけが持つ。 */
  readonly autoColorEnabled?: boolean;
  readonly fillColor: string;
  readonly fillOpacity: number;
  readonly selectedColor: string;
  readonly selectedOpacity: number;
}

export function clampOpacity(value: number): number {
  if (Number.isNaN(value)) return 1;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
