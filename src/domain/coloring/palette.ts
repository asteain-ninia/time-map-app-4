// 自動配色のパレット。基準色を先に使い、足りなければ派生色を作る。

import { deriveColor } from './color-math';

/** 配色処理内部のパレット識別子。プロジェクトや地物には保存しない。 */
export type PaletteThemeId = string;

/** パレット。基準色は 1 色以上あり、並びの順に使う。 */
export interface Palette {
  readonly theme: PaletteThemeId;
  readonly baseColors: readonly string[];
}

/** 組み込みのパレット。 */
export const DEFAULT_PALETTE_THEME: PaletteThemeId = 'default';

export const DEFAULT_BASE_COLORS: readonly string[] = [
  '#4e79a7',
  '#f28e2b',
  '#59a14f',
  '#e15759',
  '#b07aa1',
  '#edc948',
];

export const DEFAULT_PALETTE: Palette = {
  theme: DEFAULT_PALETTE_THEME,
  baseColors: DEFAULT_BASE_COLORS,
};

/** 基準色からパレットを作る。空なら組み込みの基準色を使う。 */
export function createPalette(
  theme: PaletteThemeId,
  baseColors: readonly string[],
): Palette {
  return {
    theme,
    baseColors: baseColors.length > 0 ? baseColors : DEFAULT_BASE_COLORS,
  };
}

/** 2 つのパレットが同じか。 */
export function samePalette(a: Palette, b: Palette): boolean {
  return (
    a.theme === b.theme &&
    a.baseColors.length === b.baseColors.length &&
    a.baseColors.every((color, i) => color === b.baseColors[i])
  );
}

/** 派生色の生成が始まる前にパレットが持つ基準色の数。 */
export function baseColorCount(palette: Palette): number {
  return palette.baseColors.length;
}

/** `index` 番目の色。基準色の数を超えたら、派生色を作る。 */
export function colorAtIndex(palette: Palette, index: number): string {
  const baseCount = palette.baseColors.length;
  if (baseCount === 0) {
    // `createPalette` を通れば空にならない。型を満たすために書く。
    return deriveColor('#808080', index + 1);
  }
  if (index < baseCount) {
    const c = palette.baseColors[index];
    return c ?? '#808080';
  }
  const baseIndex = index % baseCount;
  const step = Math.floor(index / baseCount);
  const base = palette.baseColors[baseIndex] ?? '#808080';
  return deriveColor(base, step);
}
