import { describe, expect, it } from 'vitest';
import { isRgbHexColor } from './color-constraints';

describe('FR-116: 色選択器と保存形式は6桁のRGB', () => {
  it.each(['#123456', '#aBcDeF', '#000000', '#FFFFFF'])('6 桁の RGB %s', (value) => {
    expect(isRgbHexColor(value)).toBe(true);
  });
  it.each([
    '#abc', '#aBcd', '#AABBCCDD', 'red', 'Rebeccapurple', 'transparent', 'currentColor', 'CanvasText',
    'rgb(1,2,3)', 'rgb(10 20 30 / 50%)', 'rgba(1,2,3,0.4)', 'hsl(0 100% 50%)',
    'oklch(0.7 0.1 60)', 'color(display-p3 .2 .3 .4)', 'color-mix(in srgb, red, blue)',
    'あか', '', '    ', '4e79a7', '#1', '#gggggg', '#123456\n', ' #123456', '#123456 ',
    'rgb(nope, 0, 0)', 'red; background: blue', 'url(https://example.invalid)', 'var(--unknown)',
  ])('形式の違う色 %s は断る', (value) => {
    expect(isRgbHexColor(value)).toBe(false);
  });
  it.each([null, undefined, 123456, {}, ['#123456']])('文字列でない値 %j は断る', (value) => {
    expect(isRgbHexColor(value)).toBe(false);
  });
});
