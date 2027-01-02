import { describe, expect, it } from 'vitest';

import {
  parseHex,
  rgbToHex,
  rgbToHsl,
  hslToRgb,
  deriveSelectedColor,
  deriveColor,
} from './color-math';

describe('color-math: hex parsing', () => {
  it('parses #rrggbb', () => {
    expect(parseHex('#4e79a7')).toEqual({ r: 0x4e, g: 0x79, b: 0xa7 });
  });

  it('is case-insensitive', () => {
    expect(parseHex('#4E79A7')).toEqual({ r: 0x4e, g: 0x79, b: 0xa7 });
  });
});

describe('color-math: hsl round-trip', () => {
  it('round-trips common colors within 1 channel step', () => {
    for (const hex of ['#4e79a7', '#f28e2b', '#59a14f', '#000000', '#ffffff', '#808080']) {
      const rgb = parseHex(hex);
      const hsl = rgbToHsl(rgb.r, rgb.g, rgb.b);
      const back = hslToRgb(hsl);
      const reHex = rgbToHex(back.r, back.g, back.b);
      const reRgb = parseHex(reHex);
      expect(Math.abs(reRgb.r - rgb.r)).toBeLessThanOrEqual(1);
      expect(Math.abs(reRgb.g - rgb.g)).toBeLessThanOrEqual(1);
      expect(Math.abs(reRgb.b - rgb.b)).toBeLessThanOrEqual(1);
    }
  });
});

describe('color-math: selection color (FR-101 brighter & more vivid)', () => {
  it('selected is lighter and at least as saturated as the fill', () => {
    const fill = '#4e79a7';
    const selected = deriveSelectedColor(fill);
    const fr = parseHex(fill);
    const sr = parseHex(selected);
    const fh = rgbToHsl(fr.r, fr.g, fr.b);
    const sh = rgbToHsl(sr.r, sr.g, sr.b);
    expect(sh.l).toBeGreaterThan(fh.l);
    expect(sh.s).toBeGreaterThanOrEqual(fh.s);
  });

  it('keeps an achromatic fill achromatic (no invented hue)', () => {
    for (const fill of ['#808080', '#000000', '#333333']) {
      const selected = deriveSelectedColor(fill);
      const sr = parseHex(selected);
      expect(sr.r).toBe(sr.g);
      expect(sr.g).toBe(sr.b);
      const fr = parseHex(fill);
      expect(sr.r).toBeGreaterThan(fr.r);
    }
  });

  it('is deterministic (same fill -> same selected color)', () => {
    expect(deriveSelectedColor('#59a14f')).toBe(deriveSelectedColor('#59a14f'));
  });

});

describe('color-math: derived color (FR-101 deterministic derivation)', () => {
  it('is deterministic for the same (base, step)', () => {
    expect(deriveColor('#4e79a7', 1)).toBe(deriveColor('#4e79a7', 1));
    expect(deriveColor('#4e79a7', 3)).toBe(deriveColor('#4e79a7', 3));
  });

  it('different steps from the same base differ', () => {
    expect(deriveColor('#4e79a7', 1)).not.toBe(deriveColor('#4e79a7', 2));
  });

  it('produces a valid hex token', () => {
    expect(deriveColor('#4e79a7', 2)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
