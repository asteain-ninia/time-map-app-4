// 右サイドバーの「輪郭」の行の値（FR-07）。
import { expect, it } from 'vitest';

import { OUTLINE_KIND } from '../../domain/world-ring/circling-shape';
import { OUTLINE_STRINGS } from './outline-strings';
import { outlineText } from './outline-text';

it('世界の全部の面では、外側の輪郭が無いことと、穴の数を出す', () => {
  expect(outlineText({ kind: OUTLINE_KIND.WholeWorld, holes: 0 })).toBe(OUTLINE_STRINGS.wholeWorld);
  expect(outlineText({ kind: OUTLINE_KIND.WholeWorld, holes: 2 })).toBe(OUTLINE_STRINGS.wholeWorldWithHoles(2));
});
