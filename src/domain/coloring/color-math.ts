// 自動配色の色の計算。色は `#rrggbb` で表し、透明度は含まない。

/** HSL の色。`h` は 0 以上 360 未満、`s` と `l` は 0 以上 1 以下。 */
export interface Hsl {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

/** 数値を `[min, max]` の範囲に収める。 */
function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** 色相を `[0, 360)` の範囲に収める。 */
function wrapHue(h: number): number {
  const m = h % 360;
  return m < 0 ? m + 360 : m;
}

function channelToHex(value: number): string {
  const clamped = clamp(Math.round(value), 0, 255);
  return clamped.toString(16).padStart(2, '0');
}

/** `#rgb` か `#rrggbb` を RGB（0〜255）に直す。読めなければ `null`。 */
export function parseHex(hex: string): { r: number; g: number; b: number } | null {
  const m = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(hex.trim());
  if (m === null) return null;
  const body = m[1];
  if (body === undefined) return null;
  if (body.length === 3) {
    const r = body[0];
    const g = body[1];
    const b = body[2];
    if (r === undefined || g === undefined || b === undefined) return null;
    return {
      r: parseInt(r + r, 16),
      g: parseInt(g + g, 16),
      b: parseInt(b + b, 16),
    };
  }
  return {
    r: parseInt(body.slice(0, 2), 16),
    g: parseInt(body.slice(2, 4), 16),
    b: parseInt(body.slice(4, 6), 16),
  };
}

/** RGB（`[0, 255]`）を小文字の `#rrggbb` 形式の文字列に変換する。 */
export function rgbToHex(r: number, g: number, b: number): string {
  return `#${channelToHex(r)}${channelToHex(g)}${channelToHex(b)}`;
}

/** RGB（`[0, 255]`）を正規化された HSL に変換する。 */
export function rgbToHsl(r: number, g: number, b: number): Hsl {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) {
    return { h: 0, s: 0, l };
  }
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h: number;
  if (max === rn) {
    h = (gn - bn) / delta + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }
  return { h: wrapHue(h * 60), s, l };
}

function hueToRgbComponent(p: number, q: number, t: number): number {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

/** 正規化された HSL を RGB（`[0, 255]`）に変換する。 */
export function hslToRgb(hsl: Hsl): { r: number; g: number; b: number } {
  const h = wrapHue(hsl.h) / 360;
  const s = clamp(hsl.s, 0, 1);
  const l = clamp(hsl.l, 0, 1);
  if (s === 0) {
    const v = l * 255;
    return { r: v, g: v, b: v };
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return {
    r: hueToRgbComponent(p, q, h + 1 / 3) * 255,
    g: hueToRgbComponent(p, q, h) * 255,
    b: hueToRgbComponent(p, q, h - 1 / 3) * 255,
  };
}

/** 16 進文字列を HSL に変換し、`fn` を適用してから 16 進文字列に戻す。 */
function transformHsl(hex: string, fn: (hsl: Hsl) => Hsl, fallback: string): string {
  const rgb = parseHex(hex);
  if (rgb === null) return fallback;
  const next = fn(rgbToHsl(rgb.r, rgb.g, rgb.b));
  const out = hslToRgb(next);
  return rgbToHex(out.r, out.g, out.b);
}

/** 塗りの色から、選択時の色を作る。明るく、鮮やかにする。 */
export const SELECTION_LIGHTEN_STEP = 0.18;
export const SELECTION_SATURATE_STEP = 0.2;

export function deriveSelectedColor(fillColor: string): string {
  return transformHsl(
    fillColor,
    (hsl) => ({
      h: hsl.h,
      // 無彩色の彩度を上げると、赤くなる。
      s: hsl.s === 0 ? 0 : clamp(hsl.s + SELECTION_SATURATE_STEP, 0, 1),
      l: clamp(hsl.l + SELECTION_LIGHTEN_STEP, 0, 1),
    }),
    fillColor,
  );
}

/**
 * 基準色から派生色を作る。色相を大きく変え、明度は `step` の偶数と奇数で上げ下げを切り替える。
 * 同じ `baseColor` と `step` からは、いつも同じ色になる。
 */
export const DERIVE_HUE_STEP_DEG = 37;
export const DERIVE_LIGHTNESS_STEP = 0.07;
export const DERIVE_SATURATION_STEP = 0.05;

export function deriveColor(baseColor: string, step: number): string {
  // 明度と彩度を範囲に収めるので、`step` が 0 でも元の色と同じとは限らない。呼び出し側は 1 以上を
  // 渡す。
  return transformHsl(
    baseColor,
    (hsl) => {
      const parity = step % 2 === 0 ? 1 : -1;
      return {
        h: wrapHue(hsl.h + DERIVE_HUE_STEP_DEG * step),
        s: clamp(hsl.s + DERIVE_SATURATION_STEP * step, 0.25, 1),
        l: clamp(hsl.l + DERIVE_LIGHTNESS_STEP * step * parity, 0.2, 0.85),
      };
    },
    baseColor,
  );
}
