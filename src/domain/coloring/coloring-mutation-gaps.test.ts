import { describe, expect, it } from 'vitest';

import { asFeatureId } from '../ids';
import { buildAdjacencyGraph } from './adjacency';
import { computeColorPlan } from './auto-color';
import { deriveColor, parseHex, rgbToHsl } from './color-math';
import { colorAtIndex, createPalette, isBaseColorIndex } from './palette';

// 変異検査（条件の反転・境の等号外し）で既存の検査が落ちなかった所を固定する。
describe('coloring-mutation-gaps: 色相の原点と派生色の向き', () => {
  it('赤の色相は 360 でなく 0（色相は 0 以上 360 未満）', () => {
    expect(rgbToHsl(255, 0, 0)).toEqual({ h: 0, s: 1, l: 0.5 });
    expect(rgbToHsl(0, 255, 0).h).toBe(120);
    expect(rgbToHsl(0, 0, 255).h).toBe(240);
    // 最大が赤で緑が青より小さい形（色相が 360 をまたぐ側）。
    expect(rgbToHsl(255, 0, 255).h).toBe(300);
  });

  it('派生色は奇数段で暗く、偶数段で明るくなる（明るさの向きが段の偶奇で決まる）', () => {
    const base = '#4e79a7';
    const baseRgb = parseHex(base)!;
    const baseHsl = rgbToHsl(baseRgb.r, baseRgb.g, baseRgb.b);
    const hslOf = (hex: string) => {
      const rgb = parseHex(hex)!;
      return rgbToHsl(rgb.r, rgb.g, rgb.b);
    };
    const step1 = hslOf(deriveColor(base, 1));
    const step2 = hslOf(deriveColor(base, 2));
    expect(step1.l).toBeLessThan(baseHsl.l);
    expect(step2.l).toBeGreaterThan(baseHsl.l);
    // 色相は段ごとに 37 度ずつ進む。
    expect(step1.h).toBeCloseTo(baseHsl.h + 37, 0);
    expect(step2.h).toBeCloseTo(baseHsl.h + 74, 0);
  });
});

describe('coloring-mutation-gaps: パレットの境目', () => {
  it('基準色の数ちょうどの番号は派生色で、灰色の代わりにはならない', () => {
    const palette = createPalette('t', ['#4e79a7', '#f28e2b']);
    expect(colorAtIndex(palette, 2)).toBe(deriveColor('#4e79a7', 1));
    expect(colorAtIndex(palette, 3)).toBe(deriveColor('#f28e2b', 1));
    expect(colorAtIndex(palette, 4)).toBe(deriveColor('#4e79a7', 2));
    expect(isBaseColorIndex(palette, -1)).toBe(false);
  });

  it('基準色が空のパレットでも灰色からの派生色を返す', () => {
    const empty = { theme: 't', baseColors: [] as readonly string[] };
    expect(colorAtIndex(empty, 0)).toBe(deriveColor('#808080', 1));
  });
});

describe('coloring-mutation-gaps: 保つ色を探す上限', () => {
  it('基準色 1 色では 31 番の派生色は保ち、32 番はパレットの外として詰め直す', () => {
    const palette = createPalette('t', ['#4e79a7']);
    const id = asFeatureId('a');
    const graph = buildAdjacencyGraph([id], []);
    const keep31 = colorAtIndex(palette, 31);
    const kept = computeColorPlan(graph, palette, new Set([id]), new Map(), new Map([[id, keep31]]));
    expect(kept.get(id)?.fillColor).toBe(keep31);
    expect(kept.get(id)?.colorIndex).toBe(31);

    const keep32 = colorAtIndex(palette, 32);
    const refilled = computeColorPlan(
      graph,
      palette,
      new Set([id]),
      new Map(),
      new Map([[id, keep32]]),
    );
    expect(refilled.get(id)?.colorIndex).toBe(0);
    expect(refilled.get(id)?.fillColor).toBe('#4e79a7');
  });
});
