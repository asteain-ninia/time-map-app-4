// B907: 名前の字の半分が見えていれば、位置と大きさを変えない。
// 字の実際の塗りを画素で読む代わりに、字幅と1emの高さの回転した箱の面積を使う。
// 箱の重なりは両方の面積に同じように数える。縁取りと字間は数えない。
import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import type { MeasuredLabel } from './label-extent';
import { glyphWidth, isBlankName } from './name-lines';
import type { PlacedName } from './name-placement';
import type { WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';

interface Point { readonly x: number; readonly y: number }
interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }
interface GlyphBox extends Box {
  readonly area: number;
  readonly corners?: readonly Point[];
}
interface NameInk {
  readonly boxes: readonly GlyphBox[];
  readonly extent: Box;
  readonly area: number;
  readonly widthSum: number;
  readonly heightSum: number;
}

function inkOf(boxes: readonly GlyphBox[]): NameInk {
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity, area = 0, widthSum = 0, heightSum = 0;
  for (const b of boxes) {
    left = Math.min(left, b.left); right = Math.max(right, b.right);
    top = Math.min(top, b.top); bottom = Math.max(bottom, b.bottom);
    area += b.area;
    widthSum += b.right - b.left; heightSum += b.bottom - b.top;
  }
  return { boxes, extent: { left, right, top, bottom }, area, widthSum, heightSum };
}

const nameInk = new WeakMap<PlacedName, NameInk>();
function placedInk(name: PlacedName): NameInk {
  const known = nameInk.get(name);
  if (known !== undefined) return known;
  const boxes: GlyphBox[] = [];
  for (const { text, x, y, angle } of name.glyphs) {
    if (isBlankName(text)) continue;
    const width = glyphWidth(text);
    const cos = Math.cos(angle), sin = Math.sin(angle);
    const halfX = (Math.abs(cos) * width + Math.abs(sin)) / 2;
    const halfY = (Math.abs(sin) * width + Math.abs(cos)) / 2;
    const box = { left: x - halfX, right: x + halfX, top: y - halfY, bottom: y + halfY, area: width };
    // 水平・垂直は普通の長方形なので、端が掛かる場合にも切り抜く計算は不要。
    if (Math.abs(cos * sin) < 1e-12) boxes.push(box);
    else {
      const corners = [[-width / 2, -0.5], [width / 2, -0.5], [width / 2, 0.5], [-width / 2, 0.5]]
        .map(([u, v]) => ({ x: x + cos * u! - sin * v!, y: y + sin * u! + cos * v! }));
      boxes.push({ ...box, corners });
    }
  }
  const ink = inkOf(boxes);
  nameInk.set(name, ink);
  return ink;
}

function clip(poly: readonly Point[], axis: 'x' | 'y', edge: number, sign: 1 | -1): Point[] {
  const clipped: Point[] = [];
  let a = poly.at(-1);
  if (a === undefined) return clipped;
  for (const b of poly) {
    const aInside = sign * (a[axis] - edge) >= 0;
    const bInside = sign * (b[axis] - edge) >= 0;
    if (aInside !== bInside) {
      const t = (edge - a[axis]) / (b[axis] - a[axis]);
      clipped.push(axis === 'x'
        ? { x: edge, y: a.y + (b.y - a.y) * t }
        : { x: a.x + (b.x - a.x) * t, y: edge });
    }
    if (bInside) clipped.push(b);
    a = b;
  }
  return clipped;
}

function visibleArea(box: GlyphBox, view: Box): number {
  const w = Math.min(box.right, view.right) - Math.max(box.left, view.left);
  const h = Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top);
  if (w <= 0 || h <= 0) return 0;
  if (box.left >= view.left && box.right <= view.right && box.top >= view.top && box.bottom <= view.bottom) return box.area;
  if (box.corners === undefined) return w * h;
  const polygon = clip(clip(clip(clip(box.corners, 'x', view.left, 1), 'x', view.right, -1),
    'y', view.top, 1), 'y', view.bottom, -1);
  let sum = 0;
  let a = polygon.at(-1);
  if (a === undefined) return 0;
  for (const b of polygon) { sum += a.x * b.y - b.x * a.y; a = b; }
  return Math.abs(sum) / 2;
}

/** 一番画面中央に近い周と、隣の周を確かめる。どれか1つの名前が半分以上見えるなら動かさない。 */
function visibleInkArea(at: WorldPoint, ink: NameInk, view: WorldRect, scale: number): number {
  if (!(scale > 0) || !Number.isFinite(scale) || ink.area === 0) return ink.area;
  const { extent } = ink;
  const top = (at.lat - view.maxLat) * scale;
  const bottom = (at.lat - view.minLat) * scale;
  if (top >= extent.bottom || bottom <= extent.top) return 0;
  const middle = (view.minLon + view.maxLon) / 2 - (extent.left + extent.right) / (2 * scale);
  const near = Math.round((middle - at.lon) / LONGITUDE_PERIOD);
  let max = 0;
  for (const k of [near, near - 1, near + 1]) {
    const centre = at.lon + k * LONGITUDE_PERIOD;
    const left = (view.minLon - centre) * scale;
    const right = (view.maxLon - centre) * scale;
    if (left >= extent.right || right <= extent.left) continue;
    if (left <= extent.left && right >= extent.right && top <= extent.top && bottom >= extent.bottom) return ink.area;
    let sum = 0;
    const visible = { left, right, top, bottom };
    for (const b of ink.boxes) {
      sum += visibleArea(b, visible);
    }
    max = Math.max(max, sum);
  }
  return max;
}

interface VisibilityMemo {
  readonly view: WorldRect;
  readonly scale: number;
  readonly visible: number;
}
const visibilityMemo = new WeakMap<PlacedName, VisibilityMemo>();


/** placedName の字面の半分が見えているか。単位は文字の大きさ。 */
export function placedNameHalfVisible(name: PlacedName, fontPx: number, view: WorldRect, zoom: number, fraction = 0.5): boolean {
  const ink = placedInk(name);
  const scale = zoom / fontPx;
  const last = visibilityMemo.get(name);
  if (last?.scale === scale && Number.isFinite(scale) && scale > 0
    && ink.extent.right - ink.extent.left < LONGITUDE_PERIOD * scale) {
    const dx = view.minLon - last.view.minLon;
    const dy = view.minLat - last.view.minLat;
    // 画面の2辺が動くことで、各字の箱が失う/得る面積の大きさの安全な上限。
    // 半分の境界を越えないと証明できる場合だけ、細かいパンの計算を省く。
    const lonMove = Math.abs(dx - Math.round(dx / LONGITUDE_PERIOD) * LONGITUDE_PERIOD);
    const bound = 2 * scale * (lonMove * ink.heightSum + Math.abs(dy) * ink.widthSum);
    if (Math.abs((view.maxLon - view.minLon) - (last.view.maxLon - last.view.minLon)) < 1e-10
      && Math.abs((view.maxLat - view.minLat) - (last.view.maxLat - last.view.minLat)) < 1e-10
      && Math.abs(last.visible - ink.area * fraction) > bound + 1e-8) {
      return last.visible >= ink.area * fraction - 1e-10;
    }
  }
  const visible = visibleInkArea(name.at, ink, view, scale);
  visibilityMemo.set(name, { view, scale, visible });
  return visible >= ink.area * fraction - 1e-10;
}

/** 固定文字も同じ判定。折返しの場合は実測の行幅ごとに数える。単位はCSS px。 */
export function fixedNameHalfVisible(at: WorldPoint, name: MeasuredLabel, fontPx: number, view: WorldRect, zoom: number, fraction = 0.5): boolean {
  const widths = name.wrapped?.lineWidthsPx ?? [name.widthPx];
  const pitch = name.wrapped?.pitchPx ?? fontPx;
  const ink = inkOf(widths.map((width, i) => {
    const y = (i - (widths.length - 1) / 2) * pitch;
    return { left: -width / 2, right: width / 2, top: y - fontPx / 2, bottom: y + fontPx / 2, area: width * fontPx };
  }));
  return visibleInkArea(at, ink, view, zoom) >= ink.area * fraction - 1e-10;
}
