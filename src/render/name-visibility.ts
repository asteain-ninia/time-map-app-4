// B907: 一定の大きさの名前は、字の半分が見えていれば動かさない。
// 字の実際の塗りを画素で読む代わりに、行幅と字の高さの箱の面積を使う。縁取りと字間は数えない。
import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import type { MeasuredLabel } from './label-extent';
import type { WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';

interface Box { readonly left: number; readonly right: number; readonly top: number; readonly bottom: number }

const areaIn = (box: Box, view: Box): number =>
  Math.max(0, Math.min(box.right, view.right) - Math.max(box.left, view.left)) *
  Math.max(0, Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top));

/** 折返しの場合は実測の行幅ごとに数える。単位は CSS px。画面の中央に近い周と、その隣の周を確かめる。 */
export function fixedNameHalfVisible(at: WorldPoint, name: MeasuredLabel, fontPx: number, view: WorldRect, zoom: number, fraction = 0.5): boolean {
  if (!(zoom > 0) || !Number.isFinite(zoom)) return true;
  const widths = name.wrapped?.lineWidthsPx ?? [name.widthPx];
  const pitch = name.wrapped?.pitchPx ?? fontPx;
  const lines = widths.map((width, i): Box => {
    const y = (i - (widths.length - 1) / 2) * pitch;
    return { left: -width / 2, right: width / 2, top: y - fontPx / 2, bottom: y + fontPx / 2 };
  });
  const total = widths.reduce((sum, width) => sum + width * fontPx, 0);
  const near = Math.round(((view.minLon + view.maxLon) / 2 - at.lon) / LONGITUDE_PERIOD);
  return [near, near - 1, near + 1].some((k) => {
    const lon = at.lon + k * LONGITUDE_PERIOD;
    const screen = {
      left: (view.minLon - lon) * zoom, right: (view.maxLon - lon) * zoom,
      top: (at.lat - view.maxLat) * zoom, bottom: (at.lat - view.minLat) * zoom,
    };
    return lines.reduce((sum, line) => sum + areaIn(line, screen), 0) >= total * fraction - 1e-10;
  });
}
