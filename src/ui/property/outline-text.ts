// 右サイドバーの「輪郭」の行（FR-07）に出す値とボタン。土地の側の呼び方と［反対側にする］は、面の追加と同じ文を使う。

import { OUTLINE_KIND, type OutlineState } from '../../domain/world-ring/circling-shape';
import { ADD_STRINGS } from '../add/strings';
import { OUTLINE_STRINGS } from './outline-strings';

/** 「輪郭」の行のボタンの操作。 */
export const OUTLINE_EDIT = { Convert: 'convert', Flip: 'flip' } as const;
export type OutlineEdit = (typeof OUTLINE_EDIT)[keyof typeof OUTLINE_EDIT];

export const OUTLINE_BUTTON: Readonly<Record<OutlineEdit, string>> = {
  [OUTLINE_EDIT.Convert]: OUTLINE_STRINGS.convert,
  [OUTLINE_EDIT.Flip]: ADD_STRINGS.flipCirclingSide,
};

/** 「輪郭」の行の値。 */
export function outlineText(outline: OutlineState): string {
  if (outline.kind === OUTLINE_KIND.MapFrame) return OUTLINE_STRINGS.mapFrame;
  if (outline.kind === OUTLINE_KIND.WholeWorld) {
    return outline.holes > 0 ? OUTLINE_STRINGS.wholeWorldWithHoles(outline.holes) : OUTLINE_STRINGS.wholeWorld;
  }
  if (outline.kind === OUTLINE_KIND.PoleSpan) {
    return outline.narrow === null ? OUTLINE_STRINGS.poleSpanEven : ADD_STRINGS.poleSpanState(outline.narrow);
  }
  if (outline.holes > 0) return OUTLINE_STRINGS.circlingWithHoles(outline.holes);
  const [side, other] = outline.sides;
  return side === undefined || other !== undefined ? OUTLINE_STRINGS.circlingBothSides : ADD_STRINGS.circlingState(side);
}
