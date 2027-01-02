// 地図を動かす間、描いた面をずらして使い回すための判定。描くのは `canvas2d-renderer.ts`。
//
// 全部の面を毎フレーム描き直すと、実データの全体表示では 1 フレーム（16.6ms）に収まらない。
// そこで面だけを別の層に描き、次のフレームでは画素の整数倍だけずらして、新しく見えた帯だけを描き
// 足す。
//
// 使い回せるかは {@link reuseShift} が決める。面の形・色・線の幅・重ね順、倍率、
// 地図の大きさのどれかが変わったときと、移動が画素の整数倍でないときは使い回さず、層を使わずに
// 直接描く。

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

/** 移動の量を整数の画素とみなす誤差。これより端数が大きいと、ずらした絵がぼける。 */
const WHOLE_PIXEL_TOLERANCE = 1 / 256;

/** Canvas の `miterLimit` の既定。線の角は、線の幅の半分のこの倍数まで外へ出る。 */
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
 * `last` で描いた面を `next` でも使い回せるなら、ずらす画素数を返す。使い回せなければ null。
 *
 * `origin` は、面の全体を最後に描いたときのカメラ。端数はここから数える。直前のフレームから
 * 数えると、誤差が溜まる。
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

/** カメラの移動で、絵が動く画素数。整数でなければ null。 */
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
 * 残る範囲で、前と次のフレームの面が、順番・形・色とも同じか。
 *
 * 画面の外の面は一覧に入らないので、地図を動かすと一覧は変わる。片方にしか無い面は、
 * 残る範囲に掛からなければ無視する。掛かるなら、消えたか増えた面。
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

/**
 * 形は参照で比べる。`feature-layer.ts` は、変わらない形に毎フレーム同じ `pieces` と
 * `world` を渡す。
 */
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
 * 面を描く写しの番号。線の太さだけが画面に掛かる写しも入れる。層を使うフレームも使わない
 * フレームもこれを使う。違うと、画面の縁の絵が変わる。
 */
export function shapeTurns(
  shape: PolygonShapePrimitive,
  camera: Camera,
  viewport: Viewport,
): number[] {
  return turnsOver(shapeBounds(shape.pieces), shape, camera, viewport);
}

/** 面 `shape` の点の並び `points` を描く写しの番号。決め方は {@link shapeTurns} と同じ。 */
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

/** 形ごとの範囲のキャッシュ。形は書き換えずに差し替えるため、参照をキーにして取得できる。 */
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
