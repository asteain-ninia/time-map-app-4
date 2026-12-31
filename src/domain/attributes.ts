// 地物の属性（名前・表示用の年）と色。

/** 年。負の値は紀元前。 */
export type Year = number;

export interface BasicAttributes {
  readonly name: string;
  readonly startYear: Year;
  readonly endYear: Year;
}

export function createBasicAttributes(
  name: string,
  startYear: Year,
  endYear: Year,
): BasicAttributes {
  return { name, startYear, endYear };
}

/**
 * 表示用の終了年の「継続中」。終了年の無い地物を作る所は、この値を入れる。実データを作る
 * derle-map-visualizer の `gimoza.js` も、同じ 9999 を使う。表示用の年は、地物が存在する期間には
 * 影響しない。
 */
export const DECORATIVE_OPEN_END_YEAR: Year = 9999;

/**
 * 複数の地物から作る地物（結合した面・新しい上位領域）の、表示用の開始年と終了年。元の地物の最も
 * 早い開始年と、最も遅い終了年にする。元が無ければ、0 年から継続中。
 */
export function envelopeOfPeriods(
  periods: readonly Pick<BasicAttributes, 'startYear' | 'endYear'>[],
): { readonly startYear: Year; readonly endYear: Year } {
  let start = Number.POSITIVE_INFINITY;
  let end = Number.NEGATIVE_INFINITY;
  let open = false;
  for (const p of periods) {
    start = Math.min(start, p.startYear);
    end = Math.max(end, p.endYear);
    if (p.endYear === DECORATIVE_OPEN_END_YEAR) open = true;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { startYear: 0, endYear: DECORATIVE_OPEN_END_YEAR };
  }
  // 1 つでも「継続中」なら「継続中」。9999 より大きい具体的な年にも負けない。
  return { startYear: start, endYear: open ? DECORATIVE_OPEN_END_YEAR : end };
}

export function basicAttributesEqual(a: BasicAttributes, b: BasicAttributes): boolean {
  return a.name === b.name && a.startYear === b.startYear && a.endYear === b.endYear;
}

export function withName(attrs: BasicAttributes, name: string): BasicAttributes {
  return { name, startYear: attrs.startYear, endYear: attrs.endYear };
}

/** 色（`#rrggbb` など）。 */
export type Color = string;

/** 透過度を省いたときの既定（不透明）。 */
export const DEFAULT_OPACITY = 1;

/** 新しく作る面の塗りの透過度。重なった面が見えるように、少し透かす。 */
export const DEFAULT_NEW_FEATURE_FILL_OPACITY = 0.7;

export type Opacity = number;

/** 地物の種類によらない色の欄。 */
export interface CommonColorInfo {
  /** 自動の塗り分けを許すか。 */
  readonly autoColorEnabled: boolean;
  readonly fillColor: Color;
  /** 塗りの透過度（0〜1）。 */
  readonly fillOpacity: Opacity;
  readonly selectedColor: Color;
  /** 選択表示色の透過度（0〜1）。 */
  readonly selectedOpacity: Opacity;
}

/** 面情報の色。 */
export interface ColorInfo extends CommonColorInfo {
  readonly borderColor: Color;
}

/** 点情報と線情報の色。境界色を持たない（FR-97）ので、面情報の色をそのまま入れると型の誤りになる。 */
export interface PointLineColorInfo extends CommonColorInfo {
  readonly borderColor?: never;
}

export type FeatureColorInfo = ColorInfo | PointLineColorInfo;

export function createColorInfo(
  autoColorEnabled: boolean,
  fillColor: Color,
  selectedColor: Color,
  borderColor: Color,
  fillOpacity: Opacity = DEFAULT_OPACITY,
  selectedOpacity: Opacity = DEFAULT_OPACITY,
): ColorInfo {
  return {
    autoColorEnabled,
    fillColor,
    fillOpacity,
    selectedColor,
    selectedOpacity,
    borderColor,
  };
}

/** 点情報と線情報に使う色。`color` に境界色があれば除く。 */
export function pointLineColorOf(color: CommonColorInfo): PointLineColorInfo {
  const { autoColorEnabled, fillColor, fillOpacity, selectedColor, selectedOpacity } = color;
  return { autoColorEnabled, fillColor, fillOpacity, selectedColor, selectedOpacity };
}

export function colorInfoEqual(a: FeatureColorInfo, b: FeatureColorInfo): boolean {
  return (
    a.autoColorEnabled === b.autoColorEnabled &&
    a.fillColor === b.fillColor &&
    a.fillOpacity === b.fillOpacity &&
    a.selectedColor === b.selectedColor &&
    a.selectedOpacity === b.selectedOpacity &&
    a.borderColor === b.borderColor
  );
}

export function withAutoColorEnabled<C extends FeatureColorInfo>(info: C, autoColorEnabled: boolean): C {
  return { ...info, autoColorEnabled };
}

export function withFillColor(info: ColorInfo, fillColor: Color): ColorInfo {
  return { ...info, fillColor };
}

export function withFillOpacity(info: ColorInfo, fillOpacity: Opacity): ColorInfo {
  return { ...info, fillOpacity };
}

export function withSelectedColor<C extends FeatureColorInfo>(info: C, selectedColor: Color): C {
  return { ...info, selectedColor };
}

