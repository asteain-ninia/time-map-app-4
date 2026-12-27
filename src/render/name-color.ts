// 面情報の名前の色。面の塗りと同じ色みの、暗い字と明るい縁取りにする。

export interface NameColors {
  readonly fill: string;
  readonly halo: string;
}

/** 字と縁取りの明るさと、鮮やかさの上限（%）。 */
const FILL_LIGHTNESS = 20;
const FILL_MAX_SATURATION = 45;
const HALO_LIGHTNESS = 93;
const HALO_MAX_SATURATION = 60;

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
  const [r, g, b] = (painted !== null && painted[3] > 0 ? painted : parseColor(stroke)) ?? [0, 0, 0];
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
  const shade = (limit: number, light: number): string =>
    `hsl(${(hue * 60).toFixed(0)}, ${Math.min(limit, saturation).toFixed(0)}%, ${String(light)}%)`;
  return { fill: shade(FILL_MAX_SATURATION, FILL_LIGHTNESS), halo: shade(HALO_MAX_SATURATION, HALO_LIGHTNESS) };
}
