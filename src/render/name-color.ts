// 面情報の名前の色。面の塗りと同じ色みの、暗い字と明るい縁取りにする。塗りがとても暗い面では、字が地に
// 沈んで縁取りだけが見えるので、明るい字と暗い縁取りに入れ替える。暗い色でも、下絵が透けるほど薄く塗った
// 面では入れ替えない。

export interface NameColors {
  readonly fill: string;
  readonly halo: string;
}

/** 字と縁取りの明るさと、鮮やかさの上限（%）。 */
const FILL_LIGHTNESS = 20;
const FILL_MAX_SATURATION = 45;
const HALO_LIGHTNESS = 93;
const HALO_MAX_SATURATION = 60;
/** これより暗い塗り（相対輝度）では、字と縁取りの色を入れ替える。 */
const DARK_FILL_LUMINANCE = 0.1;

/** 相対輝度（WCAG 2 の式。0 が黒、1 が白）。 */
function luminance(r: number, g: number, b: number): number {
  const linear = (v: number): number => (v <= 10 ? v / 3294.6 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** 2 つの相対輝度の差の比（WCAG 2 のコントラスト比）。 */
function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** `#rrggbb` か `rgb(…)`・`rgba(…)` を、赤・緑・青・不透明度に分ける。読めなければ null。 */
function parseColor(color: string): readonly [number, number, number, number] | null {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/iu.exec(color);
  if (hex !== null) return [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16), parseInt(hex[3]!, 16), 1];
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/u.exec(color);
  if (rgb === null) return null;
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
}

/** 塗りの色から決める。塗りの無い面では枠線の色から、どちらも読めなければ灰色にする。 */
export function nameColors(fill: string, stroke: string): NameColors {
  const painted = parseColor(fill);
  const isPainted = painted !== null && painted[3] > 0;
  const [r, g, b] = (isPainted ? painted : parseColor(stroke)) ?? [0, 0, 0];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const range = max - min;
  let hue = 0;
  if (range > 0) {
    if (max === r) hue = ((g - b) / range + 6) % 6;
    else if (max === g) hue = (b - r) / range + 2;
    else hue = (r - g) / range + 4;
  }
  const lightness = (max + min) / 510;
  const saturation = range === 0 ? 0 : (range / 255 / (1 - Math.abs(2 * lightness - 1))) * 100;
  // 書き出す色は整数に丸める。明るさも丸めた色で比べないと、わずかな差の色で見分けにくいほうを選ぶ。
  const hueDeg = Number((hue * 60).toFixed(0));
  const saturationWithin = (limit: number): number => Number(Math.min(limit, saturation).toFixed(0));
  const shade = (limit: number, light: number): string =>
    `hsl(${String(hueDeg)}, ${String(saturationWithin(limit))}%, ${String(light)}%)`;
  /** {@link shade} の色の相対輝度。 */
  const shadeLuminance = (limit: number, light: number): number => {
    const level = light / 100;
    const spread = (saturationWithin(limit) / 100) * Math.min(level, 1 - level);
    const channel = (n: number): number => {
      const k = (n + hueDeg / 30) % 12;
      return 255 * (level - spread * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
    };
    return luminance(channel(0), channel(8), channel(4));
  };
  const dark = shade(FILL_MAX_SATURATION, FILL_LIGHTNESS);
  const light = shade(HALO_MAX_SATURATION, HALO_LIGHTNESS);
  // 半透明の塗りは下絵が透ける。下絵の色は分からないので、いちばん明るい白に重ねた色で見積もり、その上で明るい字のほうが
  // 暗い字より差が大きいときだけ入れ替える。不透明な暗い塗りでは、いつも明るい字のほうが差が大きい。
  const opacity = painted === null ? 1 : Math.min(1, painted[3]);
  const onWhite = (v: number): number => v * opacity + 255 * (1 - opacity);
  const seen = luminance(onWhite(r), onWhite(g), onWhite(b));
  const isDark =
    isPainted &&
    luminance(r, g, b) < DARK_FILL_LUMINANCE &&
    contrast(shadeLuminance(HALO_MAX_SATURATION, HALO_LIGHTNESS), seen) > contrast(shadeLuminance(FILL_MAX_SATURATION, FILL_LIGHTNESS), seen);
  return isDark ? { fill: light, halo: dark } : { fill: dark, halo: light };
}
