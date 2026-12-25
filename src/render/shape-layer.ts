// 面情報の層: 地図を動かすあいだ、描いてある面をずらして使い回す（NFR 5.1）。
//
// 地図を動かしても変わるのはカメラだけだが、面を毎コマ描き直すと、実データの全体表示では
// 線と塗りの計算だけで 1 コマの予算（16.6ms）を超える。そこで面だけを別の下地（層）に描いておき、
// 次のコマでは画素の数だけずらして、新しく見えた帯だけを描き足す。
//
// 何が変わったら捨てるかは {@link reuseShift} の 1 か所で決める。面の形・色・線の幅・重ね順、
// 倍率、地図の大きさ、画素の整数倍でない移動のどれかが変われば捨てる。捨てたコマは層を使わずに
// 直接描くので、編集中や拡大縮小のコマは層が無いときと同じ手順で描かれる。
//
// ここは純粋な判定だけを持つ。下地を持って描くのは canvas2d-renderer。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport } from './camera';
import type { PolygonShapePrimitive } from './map-renderer';
import { worldToScreen, wrapTurnsForLonSpan } from './vtransform';

/** 1 コマで描いた面と、そのときの見え方。 */
export interface ShapeFrame {
  readonly shapes: readonly PolygonShapePrimitive[];
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/** 画素（物理ピクセル）で数えた矩形。 */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 画素（物理ピクセル）で数えた移動量。右と下が正。 */
export interface PixelShift {
  readonly dx: number;
  readonly dy: number;
}

/** 整数の画素とみなす誤差。これより端数が大きい移動は、ずらすと絵がぼけるので使い回さない。 */
const WHOLE_PIXEL_TOLERANCE = 1 / 256;

/** Canvas の既定の角の伸び（miterLimit）。線は幅の半分のこの倍数まで頂点からはみ出す。 */
const MITER_LIMIT = 10;

/** 下地の大きさ（物理ピクセル）。 */
export function backingSize(viewport: Viewport): { width: number; height: number } {
  const dpr = pixelRatio(viewport);
  return {
    width: Math.max(0, Math.round(viewport.widthCss * dpr)),
    height: Math.max(0, Math.round(viewport.heightCss * dpr)),
  };
}

export function pixelRatio(viewport: Viewport): number {
  return viewport.devicePixelRatio > 0 ? viewport.devicePixelRatio : 1;
}

/**
 * `last` に描いた面を `next` のコマでも使えるなら、ずらす画素数を返す。使えなければ null。
 *
 * `origin` は面を最後に全部描いたときのカメラ。端数はここから数える。直前のコマから数えると、
 * 許した誤差がコマごとに積もる。
 */
export function reuseShift(last: ShapeFrame, origin: Camera, next: ShapeFrame): PixelShift | null {
  if (
    next.camera.zoom !== last.camera.zoom ||
    next.viewport.widthCss !== last.viewport.widthCss ||
    next.viewport.heightCss !== last.viewport.heightCss ||
    next.viewport.devicePixelRatio !== last.viewport.devicePixelRatio
  ) {
    return null;
  }
  const now = wholeShift(origin, next.camera, next.viewport);
  const before = wholeShift(origin, last.camera, last.viewport);
  if (now === null || before === null) return null;
  const shift = { dx: now.dx - before.dx, dy: now.dy - before.dy };
  const { width, height } = backingSize(next.viewport);
  if (Math.abs(shift.dx) >= width || Math.abs(shift.dy) >= height) return null;
  return sameShapesWhereKept(last, next, keptRect(shift, width, height)) ? shift : null;
}

/** `from` から `to` への移動で、絵が動く画素数。整数でなければ null。 */
function wholeShift(from: Camera, to: Camera, viewport: Viewport): PixelShift | null {
  const scale = to.zoom * pixelRatio(viewport);
  const x = (from.centerLon - to.centerLon) * scale;
  const y = (to.centerLat - from.centerLat) * scale;
  const dx = Math.round(x);
  const dy = Math.round(y);
  // `!(… <= …)` にして、NaN（未計測の倍率など）も使い回さない側へ倒す。
  if (!(Math.abs(x - dx) <= WHOLE_PIXEL_TOLERANCE && Math.abs(y - dy) <= WHOLE_PIXEL_TOLERANCE)) {
    return null;
  }
  return { dx, dy };
}

/** ずらした後も前の絵が残る矩形。 */
function keptRect({ dx, dy }: PixelShift, width: number, height: number): PixelRect {
  return {
    x: Math.max(0, dx),
    y: Math.max(0, dy),
    width: width - Math.abs(dx),
    height: height - Math.abs(dy),
  };
}

/** ずらした後に描き足す帯（縦の帯と、それに重ならない横の帯）。 */
export function exposedRects(
  { dx, dy }: PixelShift,
  { width, height }: { readonly width: number; readonly height: number },
): PixelRect[] {
  const rects: PixelRect[] = [];
  if (dx !== 0) {
    rects.push({ x: dx > 0 ? 0 : width + dx, y: 0, width: Math.abs(dx), height });
  }
  if (dy !== 0) {
    rects.push({
      x: Math.max(0, dx),
      y: dy > 0 ? 0 : height + dy,
      width: width - Math.abs(dx),
      height: Math.abs(dy),
    });
  }
  return rects;
}

/**
 * 残る矩形の中で、前のコマと次のコマの面が同じ順・同じ形・同じ色か。
 *
 * 画面の外の面は描く列に入らないので、地図を動かすと列の顔ぶれは変わる。片方にしか無い面は、
 * 残る矩形にかからないことを確かめて読み飛ばす。かかるなら、消えたか増えたかした面である。
 */
function sameShapesWhereKept(last: ShapeFrame, next: ShapeFrame, kept: PixelRect): boolean {
  const a = last.shapes;
  const b = next.shapes;
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const before = a[i];
    const after = b[j];
    if (before !== undefined && after !== undefined && sameShape(before, after)) {
      i += 1;
      j += 1;
    } else if (before !== undefined && !shapeTouches(before, next.camera, next.viewport, kept)) {
      i += 1;
    } else if (after !== undefined && !shapeTouches(after, next.camera, next.viewport, kept)) {
      j += 1;
    } else {
      return false;
    }
  }
  return true;
}

/** 形は参照で比べる。feature-layer が、変わらない形には毎コマ同じ `pieces` を渡す。 */
function sameShape(a: PolygonShapePrimitive, b: PolygonShapePrimitive): boolean {
  return (
    a.pieces === b.pieces &&
    a.fill === b.fill &&
    a.stroke === b.stroke &&
    a.strokeWidthPx === b.strokeWidthPx
  );
}

/**
 * 面を描く周（±360° の複製）の番号。線の太さが画面にかかるだけの周も入れる。
 *
 * 層を使うコマと使わないコマの両方がここから引く。片方だけが端の周を省くと、画面の縁の絵が変わる。
 */
export function shapeTurns(
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
): number[] {
  const b = shapeBounds(shape.pieces);
  if (b === undefined) return [];
  const marginDeg = camera.zoom > 0 ? strokeReachPx(shape) / camera.zoom : 0;
  return wrapTurnsForLonSpan(b.minLon - marginDeg, b.maxLon + marginDeg, camera, viewport);
}

/** 線が頂点からはみ出しうる幅（CSS ピクセル）。 */
function strokeReachPx(shape: PolygonShapePrimitive): number {
  return ((shape.strokeWidthPx ?? 0) / 2) * MITER_LIMIT + 1;
}

/** 面（どれかの周）が、線の太さも含めて `rect` にかかるか。 */
export function shapeTouches(
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
  rect: PixelRect,
): boolean {
  const b = shapeBounds(shape.pieces);
  if (b === undefined) return false;
  const dpr = pixelRatio(viewport);
  const reach = strokeReachPx(shape) * dpr;
  for (const turn of shapeTurns(shape, camera, viewport)) {
    const offset = turn * LONGITUDE_PERIOD;
    const nw = worldToScreen({ lon: b.minLon + offset, lat: b.maxLat }, camera, viewport);
    const se = worldToScreen({ lon: b.maxLon + offset, lat: b.minLat }, camera, viewport);
    if (
      nw.x * dpr - reach < rect.x + rect.width &&
      se.x * dpr + reach > rect.x &&
      nw.y * dpr - reach < rect.y + rect.height &&
      se.y * dpr + reach > rect.y
    ) {
      return true;
    }
  }
  return false;
}

interface ShapeBounds {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

/** 形ごとの外接矩形。形は作り替えずに差し替わるので、参照を鍵にすれば古くならない。 */
const boundsCache = new WeakMap<PolygonShapePrimitive['pieces'], ShapeBounds>();

/** 面の全部の輪の外接矩形。頂点が無ければ undefined。 */
function shapeBounds(pieces: PolygonShapePrimitive['pieces']): ShapeBounds | undefined {
  const cached = boundsCache.get(pieces);
  if (cached !== undefined) return cached;
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const piece of pieces) {
    for (const ring of piece) {
      for (const p of ring) {
        if (p.lon < minLon) minLon = p.lon;
        if (p.lon > maxLon) maxLon = p.lon;
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
      }
    }
  }
  if (minLon === Infinity) return undefined;
  const bounds = { minLon, maxLon, minLat, maxLat };
  boundsCache.set(pieces, bounds);
  return bounds;
}
