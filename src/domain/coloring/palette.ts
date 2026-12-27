// U33 のパレット。名前付きの基準色の集合と、N 番目の色を供給する決定的な展開処理（基準色を先に
// 使い、不足時は決定的な派生色を生成する。FR-101）。
//
// U33 ではパレットの基準色を受け取って使うだけにする。パレット定義の永続化や管理は設定側の
// 責務である（spec §やらないこと。契約で整合）。設定層にはすでに `defaultPaletteTheme` と
// `customPalette`（FR-109）があり、ここでの `Palette` はその境界から渡される、
// テーマ ID と解決済み基準色一覧の組である。
//
// 純粋性: 純粋関数のみで構成し、変更を伴わず決定的に動作する（受け入れ基準2 / 6）。

import { deriveColor } from './color-math';

/** パレットテーマの識別子。設定層の `PaletteThemeId` に対応する。 */
export type PaletteThemeId = string;

/**
 * 解決済みのパレット。テーマ ID に紐づく、空でない順序付きの基準色一覧。
 * 並び順は意味を持ち、決定的な入力の一部になる（教訓 5.19）。
 * 同じ順序の基準色からは常に同じ配色結果が得られる。
 */
export interface Palette {
  readonly theme: PaletteThemeId;
  readonly baseColors: readonly string[];
}

/**
 * 組み込みの既定パレット（FR-109 既定パレットテーマ）。基準色だけで四色割り当てが収まりやすいよう、
 * 地図で見分けやすい 6 色を選んでいる。
 */
export const DEFAULT_PALETTE_THEME: PaletteThemeId = 'default';

export const DEFAULT_BASE_COLORS: readonly string[] = [
  '#4e79a7', // 青
  '#f28e2b', // 橙
  '#59a14f', // 緑
  '#e15759', // 赤
  '#b07aa1', // 紫
  '#edc948', // 黄
];

export const DEFAULT_PALETTE: Palette = {
  theme: DEFAULT_PALETTE_THEME,
  baseColors: DEFAULT_BASE_COLORS,
};

/**
 * テーマ ID と基準色一覧からパレットを作成する。渡された一覧が空のときは、展開の元になる色が
 * 常にあるように既定の基準色を使う（空のパレットでは着色できないため。
 * 教訓 5.18 長さによる空判定）。
 */
export function createPalette(
  theme: PaletteThemeId,
  baseColors: readonly string[],
): Palette {
  return {
    theme,
    baseColors: baseColors.length > 0 ? baseColors : DEFAULT_BASE_COLORS,
  };
}

/**
 * 2 つのパレットが同じかどうかを返す。テーマ名と基準色の並びが 1 つずつ一致していれば同じとする。
 * 色を連結した文字列で比較すると、区切り文字を含む色の並びがある場合に、別のパレットを同一と
 * 誤認してしまう。
 */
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

/**
 * 0 始まりの論理番号 `index` に対応する色を返す。基準色の範囲内なら基準色をそのまま返す。
 * 範囲外では決定的な派生色を生成する。`n`（`baseCount` 以上）番目の色は、基準色 `n % baseCount`
 * から段数 `floor(n / baseCount)` で派生させる（教訓 5.30 単一の派生色規則）。
 * 同じパレットと同じ番号からは常に同じ色が得られる。
 *
 * 配色処理で使う唯一の展開規則である。不足時に基準色から決定的に派生するという要件（FR-101）は、
 * 単に大きい番号を問い合わせることで実現する。
 */
export function colorAtIndex(palette: Palette, index: number): string {
  const baseCount = palette.baseColors.length;
  if (baseCount === 0) {
    // 防御的な処理。`createPalette` が非空を保証しているが、関数を全域関数に保つ。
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

/**
 * 論理番号が基準色を指すか、派生色を指すかを判定する。テストや UI で基準色と派生色を区別するのに
 * 使う（受け入れ基準2 不足時の派生色）。
 */
export function isBaseColorIndex(palette: Palette, index: number): boolean {
  return index >= 0 && index < palette.baseColors.length;
}
