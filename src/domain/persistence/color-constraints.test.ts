import { describe, expect, it } from 'vitest';
import { isPaintColor, isRgbHexColor } from './color-constraints';

describe('FR-116: 色選択器の RGB と文字で指定する色の違い', () => {
  it.each(['#123456', '#aBcDeF', '#000000', '#FFFFFF'])('6 桁の RGB %s', (value) => {
    expect(isRgbHexColor(value)).toBe(true);
    expect(isPaintColor(value)).toBe(true);
  });
  it.each([
    '#abc', '#aBcd', '#AABBCCDD', 'red', 'Rebeccapurple', 'transparent', 'currentColor', 'CanvasText',
    'rgb(1,2,3)', 'rgb(10 20 30 / 50%)', 'rgba(1,2,3,0.4)', 'hsl(0 100% 50%)',
    'oklch(0.7 0.1 60)', 'color(display-p3 .2 .3 .4)', 'color-mix(in srgb, red, blue)',
    'rgb(from red r g b)', 'rgb(10 20 30 / calc(50% * 0.5))', '  red  ', 'red/**/',
  ])('他の書き方の色 %s', (value) => {
    expect(isRgbHexColor(value)).toBe(false);
    expect(isPaintColor(value)).toBe(true);
  });
  it.each([
    'あか', '', '    ', '4e79a7', '#1', '#gggggg', 'rgb(nope, 0, 0)', 'rgb(1,2,3,4,5)',
    'rgb(1 2 3', 'rgb(1 2 3))', 'rgb(1 2 3) junk', 'red; background: blue', 'url(https://example.invalid)',
    'red/**/blue', 'inherit', 'initial', 'var(--unknown)', 'var(--unknown, red)',
    'rgb(1 2 3 / var(--alpha))', 'color(foo 1 2 3)', 'color-mix(in srgb, red, wat)',
  ])('色にならない文字 %s', (value) => {
    expect(isRgbHexColor(value)).toBe(false);
    expect(isPaintColor(value)).toBe(false);
  });
});
