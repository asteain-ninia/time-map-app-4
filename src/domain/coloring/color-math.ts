// U33 の色計算。自動配色で使うすべての色計算における単一の真実源（教訓 5.30 単一の真実源）。
// 16 進表記と HSL の相互変換、選択時の色の算出（通常色より明るく鮮やかにする）、
// 決定的な派生色の生成をこのモジュールに集約し、基準規則が重複しないようにする。
//
// 純粋性（受け入れ基準6 / NFR 5.8）: すべての関数は純粋関数である。
// 同じ入力からは同じ出力が得られ、入力を変更せず、乱数・時刻・反復タイミングに依存しない（教訓 5.19
// 決定性）。
//
// 色は 6 桁の `#rrggbb` 形式の 16 進文字列で表す（属性層の不透明文字列型 `Color`）。
// 透過度（アルファ値）は属性層で別管理し、ここの 16 進文字列には含めない。
// 穴の透過は描画側の責務である（spec §やらないこと）。このモジュールは RGB の色値だけを扱う。

/** 正規化された HSL 色。`h` は `[0, 360)`、`s` と `l` は `[0, 1]` の範囲。 */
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

/**
 * `#rgb` または `#rrggbb` 形式の 16 進文字列を RGB（`[0, 255]`）に変換する。
 * 不正な文字列の場合は例外を投げず、`null` を返す（教訓 5.26）。大文字・小文字は区別しない。
 */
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

/**
 * 選択時の色の算出（FR-101）。選択中の塗り色は、通常色より明るく鮮やかにした色とする。
 * この規則を置く唯一の場所であり（教訓 5.30）、自動配色でも手動配色の既定補助でもここを
 * 呼び出すことで、同じ決定的な変換を保つ。
 *
 * 明度を白側へ一定量上げ、彩度も一定量上げてそれぞれ範囲内に収める。
 * 決定的であり、同じ塗り色からは常に同じ選択時の色が得られる。
 */
export const SELECTION_LIGHTEN_STEP = 0.18;
export const SELECTION_SATURATE_STEP = 0.2;

export function deriveSelectedColor(fillColor: string): string {
  return transformHsl(
    fillColor,
    (hsl) => ({
      h: hsl.h,
      // 無彩色（`s=0`）は色相を持たないため、彩度を上げると色相 0（赤）が生じてしまう。
      // そのため明るくするだけにする。
      s: hsl.s === 0 ? 0 : clamp(hsl.s + SELECTION_SATURATE_STEP, 0, 1),
      l: clamp(hsl.l + SELECTION_LIGHTEN_STEP, 0, 1),
    }),
    fillColor,
  );
}

/**
 * 決定的な派生色の生成（FR-101）。パレットの基準色が不足したとき、単一の再現可能な規則で基準色から
 * 派生色を作る。`baseColor` の `step` 番目の派生色は、`step` に応じた一定量だけ色相・明度・
 * 彩度をずらした色になる。乱数は使わず、同じ `(baseColor, step)` からは常に同じ色が得られる
 * （教訓 5.19）。
 *
 * 派生色を視覚的に区別しやすくするため、色相を最も大きく変化させる。
 * 多くの色が必要になったときでも差が広がるよう、明度は `step` の偶奇で増減を交互に切り替える。
 */
export const DERIVE_HUE_STEP_DEG = 37;
export const DERIVE_LIGHTNESS_STEP = 0.07;
export const DERIVE_SATURATION_STEP = 0.05;

export function deriveColor(baseColor: string, step: number): string {
  // `step` が 0 の場合は `baseColor` がそのまま返るため、呼び出し側は 1 以上の値を渡す。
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
