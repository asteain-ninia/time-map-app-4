// 色見本で 2 件を見分けられるかの判定と、番号札を付けるかの判定。

import { describe, expect, it } from 'vitest';

import { DEFAULT_BASE_COLORS } from '../../domain/coloring/palette';

import { PARTICIPANT_TAGS, SWATCH_NEAR_DISTANCE, participantTags, swatchesIndistinguishable } from './participant-color';

describe('swatchesIndistinguishable', () => {
  it('同じ色（大文字・小文字の違いも同じ）は見分けられない', () => {
    expect(swatchesIndistinguishable('#4e79a7', '#4E79A7')).toBe(true);
  });

  it('明るさが 1 段ちがう程度の近い色も見分けられない', () => {
    expect(swatchesIndistinguishable('#2e7d32', '#388e3c')).toBe(true);
  });

  it('色相の違う色は見分けられる', () => {
    expect(swatchesIndistinguishable('#4e79a7', '#f28e2b')).toBe(false);
  });

  it('色が無い・読めないときは、見分けられないとみなす（安全側）', () => {
    expect(swatchesIndistinguishable(undefined, '#4e79a7')).toBe(true);
    expect(swatchesIndistinguishable('red', '#4e79a7')).toBe(true);
  });

  it('自動配色の既定のパレットの色どうしは、近いとみなす幅より離れている', () => {
    const colors = DEFAULT_BASE_COLORS;
    for (let i = 0; i < colors.length; i += 1) {
      for (let j = i + 1; j < colors.length; j += 1) {
        expect(
          swatchesIndistinguishable(colors[i], colors[j]),
          `${colors[i]!} と ${colors[j]!}（幅 ${String(SWATCH_NEAR_DISTANCE)}）`,
        ).toBe(false);
      }
    }
  });
});

describe('participantTags（番号札を付けるか）', () => {
  const BOTH = { a: PARTICIPANT_TAGS[0], b: PARTICIPANT_TAGS[1] };

  it('名前が違い、色見本で見分けられるなら付けない', () => {
    expect(participantTags(['サナ州', 'エナ州'], ['#4e79a7', '#f28e2b'])).toBeUndefined();
  });

  it('色見本が同じか近ければ付ける', () => {
    expect(participantTags(['サナ州', 'エナ州'], ['#2e7d32', '#388e3c'])).toEqual(BOTH);
  });

  it('画面に出る名前が同じなら、色見本で見分けられても付ける（B1511）', () => {
    expect(participantTags(['???州', '???州'], ['#4e79a7', '#f28e2b'])).toEqual(BOTH);
  });

  it('色見本を出さない画面では、名前が違えば付けず、名前が同じなら付ける', () => {
    expect(participantTags(['サナ州', 'エナ州'], undefined)).toBeUndefined();
    expect(participantTags(['???州', '???州'], undefined)).toEqual(BOTH);
  });
});
