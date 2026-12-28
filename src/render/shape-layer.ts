// 面情報のレイヤー。地図を動かすあいだ、描画済みの面情報をずらして再利用する（NFR 5.1）。
//
// 地図を動かしても変わるのはカメラだけである。しかし面情報を毎フレーム描き直すと、
// 実データの全体表示では線と塗りの計算だけで 1 フレームの予算（16.6ms）を超える。
// そのため面情報だけを別の描画先（レイヤー）に描いておき、次のフレームでは整数画素だけずらして、
// 新しく表示された帯だけを描き足す。
//
// 描画結果を破棄する条件は {@link reuseShift} の 1 か所で決める。
// 面情報の形状・色・線の幅・重ね順、拡大率、地図の大きさのいずれかが変わったとき、
// または移動量が画素の整数倍でないときに破棄する。破棄したフレームはレイヤーを使わずに直接
// 描画する。これにより、編集中や拡大縮小のフレームはレイヤーが無い場合と同じ手順で描画される。
//
// このファイルは純粋な判定処理だけを持つ。描画先を保持して実際に描画するのは canvas2d-renderer
// である。

import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport } from './camera';
import type { PolygonShapePrimitive } from './map-renderer';
import { worldToScreen, wrapTurnsForLonSpan, type WorldPoint } from './vtransform';

/** 1 フレームで描画した面情報と、そのときのカメラおよび表示領域。 */
export interface ShapeFrame {
  readonly shapes: readonly PolygonShapePrimitive[];
  readonly camera: Camera;
  readonly viewport: Viewport;
}

/** 物理ピクセル単位の矩形。 */
export interface PixelRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 物理ピクセル単位の移動量。右方向と下方向が正である。 */
export interface PixelShift {
  readonly dx: number;
  readonly dy: number;
}

/**
 * 整数ピクセルとみなす許容誤差。これより端数が大きい移動は、ずらすと描画がぼけるため再利用しない。
 */
const WHOLE_PIXEL_TOLERANCE = 1 / 256;

/** Canvas の既定の miterLimit。線は線幅の半分のこの倍数まで頂点からはみ出す。 */
const MITER_LIMIT = 10;

/** レイヤー描画先の大きさ。物理ピクセル単位。 */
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
 * `last` で描画した面情報を `next` のフレームでも再利用できるなら、ずらす画素数を返す。
 * 再利用できなければ null を返す。
 *
 * `origin` は面情報全体を最後に描画したときのカメラである。端数は `origin` を基準に計算する。
 * 直前のフレームから計算すると、許容した誤差がフレームごとに累積するためである。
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

/**
 * `from` から `to` へのカメラ移動で描画内容が動く画素数を返す。整数ピクセルでなければ null を返す。
 */
function wholeShift(from: Camera, to: Camera, viewport: Viewport): PixelShift | null {
  const scale = to.zoom * pixelRatio(viewport);
  const x = (from.centerLon - to.centerLon) * scale;
  const y = (to.centerLat - from.centerLat) * scale;
  const dx = Math.round(x);
  const dy = Math.round(y);
  // `!(… <= …)` の形にし、未計測の倍率などの NaN も再利用しない側に判定する。
  if (!(Math.abs(x - dx) <= WHOLE_PIXEL_TOLERANCE && Math.abs(y - dy) <= WHOLE_PIXEL_TOLERANCE)) {
    return null;
  }
  return { dx, dy };
}

/** ずらした後も前のフレームの描画内容が残る矩形。 */
function keptRect({ dx, dy }: PixelShift, width: number, height: number): PixelRect {
  return {
    x: Math.max(0, dx),
    y: Math.max(0, dy),
    width: width - Math.abs(dx),
    height: height - Math.abs(dy),
  };
}

/** ずらした後に描き足す帯の矩形一覧。縦の帯と、それに重ならない横の帯を返す。 */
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
 * 残る矩形の中で、前のフレームと次のフレームの面情報が同じ順序・同じ形状・同じ色かを判定する。
 *
 * 画面外の面情報は描画対象の一覧に入らないため、地図を動かすと一覧の要素は変わる。
 * 片方にしか無い面情報は、残る矩形に重ならないことを確認して読み飛ばす。
 * 重なる場合は、消えたか増えた面情報である。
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

/** 形状は参照で比較する。feature-layer は変わらない形状に対して毎フレーム同じ `pieces` と `world` を渡す。 */
function sameShape(a: PolygonShapePrimitive, b: PolygonShapePrimitive): boolean {
  return (
    a.pieces === b.pieces &&
    a.world === b.world &&
    a.fill === b.fill &&
    a.stroke === b.stroke &&
    a.strokeWidthPx === b.strokeWidthPx &&
    a.strokeHalo?.color === b.strokeHalo?.color &&
    a.strokeHalo?.widthPx === b.strokeHalo?.widthPx
  );
}

/**
 * 面情報を描画する周回の番号（±360° の複製）を返す。線の太さだけが画面にかかる周回も含める。
 *
 * レイヤーを使うフレームと使わないフレームの両方がこの関数を使う。
 * 片方だけが端の周回を省くと、画面の縁の描画結果が変わってしまうためである。
 */
export function shapeTurns(
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
): number[] {
  return turnsOver(shapeBounds(shape.pieces), shape, camera, viewport);
}

/** 面 `shape` の一部の点の並び `points` を描く周回の番号。決め方は {@link shapeTurns} と同じ。 */
export function pointsTurns(
  points: readonly WorldPoint[],
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
): number[] {
  let bounds = pointsBoundsCache.get(points);
  if (bounds === undefined) {
    bounds = measureBounds([[points]]);
    if (bounds === undefined) return [];
    pointsBoundsCache.set(points, bounds);
  }
  return turnsOver(bounds, shape, camera, viewport);
}

function turnsOver(
  b: ShapeBounds | undefined,
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
): number[] {
  if (b === undefined) return [];
  const marginDeg = camera.zoom > 0 ? strokeReachPx(shape) / camera.zoom : 0;
  return wrapTurnsForLonSpan(b.minLon - marginDeg, b.maxLon + marginDeg, camera, viewport);
}

/** 線が頂点からはみ出し得る幅。CSS ピクセル単位。 */
function strokeReachPx(shape: PolygonShapePrimitive): number {
  return (Math.max(shape.strokeWidthPx ?? 0, shape.strokeHalo?.widthPx ?? 0) / 2) * MITER_LIMIT + 1;
}

/** 面のいずれかの周回が、線の太さを含めて `rect` にかかるかを判定する。 */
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

/**
 * 形状ごとの外接矩形のキャッシュ。形状は破壊的に変更せず差し替えるため、参照をキーにすれば古い値が
 * 残らない。
 */
const boundsCache = new WeakMap<PolygonShapePrimitive['pieces'], ShapeBounds>();
const pointsBoundsCache = new WeakMap<readonly WorldPoint[], ShapeBounds>();

/** 面情報の全リングを含む外接矩形を返す。頂点が無ければ undefined を返す。 */
function shapeBounds(pieces: PolygonShapePrimitive['pieces']): ShapeBounds | undefined {
  const cached = boundsCache.get(pieces);
  if (cached !== undefined) return cached;
  const bounds = measureBounds(pieces);
  if (bounds !== undefined) boundsCache.set(pieces, bounds);
  return bounds;
}

function measureBounds(pieces: PolygonShapePrimitive['pieces']): ShapeBounds | undefined {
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
  return minLon === Infinity ? undefined : { minLon, maxLon, minLat, maxLat };
}
