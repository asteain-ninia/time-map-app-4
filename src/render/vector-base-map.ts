// ベクターの背景地図を、世界座標の範囲を指定してキャンバスに描く。結果は、画像の背景地図と
// 同じように描画器へ渡せる。`Path2D` はブラウザにしかないので、呼び出し側が作って渡す。

import type { EquirectangularMeta } from '../domain/basemap/preset';
import type { VectorBaseMap } from '../domain/basemap/vector';

/**
 * 描画先のキャンバスのうち、使う部分だけの型。実際の `fillStyle` は色の文字列以外も受け付けるので、
 * それに合わせてある。
 */
export interface VectorBakeTarget {
  /** 塗り色。CSS 色文字列。 */
  fillStyle: string | CanvasGradient | CanvasPattern;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  /** 不透明なパス値を塗りつぶす。ブラウザ環境では Path2D である。 */
  fill(path: unknown): void;
}

/** 塗り色ごとにまとめた生成済みパス値の一覧。Path2D は再利用すると高速になる。 */
export interface PreparedVectorLayer {
  readonly fill: string;
  readonly paths: readonly unknown[];
}

/** 焼き付けに使う準備済みデータ。パスの生成は 1 度だけ行う。 */
export interface PreparedVectorBaseMap {
  readonly map: VectorBaseMap;
  readonly layers: readonly PreparedVectorLayer[];
}

/**
 * パスの文字列を、描画できる形式に 1 度だけ変換しておく。ブラウザでは `createPath` に
 * `(d) => new Path2D(d)` を渡す。
 */
export function prepareVectorBaseMap(
  map: VectorBaseMap,
  createPath: (d: string) => unknown,
): PreparedVectorBaseMap {
  return {
    map,
    layers: map.layers.map((layer) => ({
      fill: layer.fill,
      paths: layer.paths.map((d) => createPath(d)),
    })),
  };
}

/**
 * SVG の座標から、描く先の画素の座標への変換。`viewBox` の全体が、経度 −180〜180、緯度 90〜−90 に
 * 当たる。幅が 0 の範囲なら、何も変えない変換を返す。
 */
export function vectorBakeTransform(
  map: VectorBaseMap,
  rect: EquirectangularMeta,
  widthPx: number,
  heightPx: number,
): { scaleX: number; scaleY: number; offsetX: number; offsetY: number } {
  const lonSpan = rect.lonEast - rect.lonWest;
  const latSpan = rect.latNorth - rect.latSouth;
  const vb = map.viewBox;
  if (
    !Number.isFinite(lonSpan) ||
    !Number.isFinite(latSpan) ||
    lonSpan === 0 ||
    latSpan === 0 ||
    widthPx <= 0 ||
    heightPx <= 0
  ) {
    return { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 };
  }
  // 経度: lon = (svgX − vb.x) / vb.width × 360 − 180
  //       px  = (lon − rect.lonWest) / lonSpan × widthPx
  const scaleX = (360 * widthPx) / (vb.width * lonSpan);
  const offsetX = (((-vb.x * 360) / vb.width - 180 - rect.lonWest) * widthPx) / lonSpan;
  // 緯度: lat = 90 − (svgY − vb.y) / vb.height × 180
  //       py  = (rect.latNorth − lat) / latSpan × heightPx
  const scaleY = (180 * heightPx) / (vb.height * latSpan);
  const offsetY = ((rect.latNorth - 90 - (vb.y * 180) / vb.height) * heightPx) / latSpan;
  return { scaleX, scaleY, offsetX, offsetY };
}

/** `rect` に掛かる周の番号。0 は経度 -180〜180。境に接するだけの周は入れない。 */
function vectorBakeTurns(rect: EquirectangularMeta): number[] {
  if (!Number.isFinite(rect.lonWest) || !Number.isFinite(rect.lonEast)) return [0];
  const first = Math.floor((rect.lonWest - 180) / 360) + 1;
  const last = Math.ceil((rect.lonEast + 180) / 360) - 1;
  const turns: number[] = [];
  for (let turn = first; turn <= last; turn += 1) turns.push(turn);
  return turns;
}

/**
 * `rect` の範囲を、`widthPx × heightPx` に描く。海を塗ってから、周ごとに順番にパスを塗る。
 *
 * 画面の外のパスはブラウザが省くので、拡大するほど速い（世界全体で 19.8ms、10 倍で 5.6ms）。
 */
export function bakeVectorBaseMap(
  target: VectorBakeTarget,
  prepared: PreparedVectorBaseMap,
  rect: EquirectangularMeta,
  widthPx: number,
  heightPx: number,
): void {
  // 背景（海）を描画する。変換を恒等に戻してから全面を塗る。
  target.setTransform(1, 0, 0, 1, 0, 0);
  target.fillStyle = prepared.map.background;
  target.fillRect(0, 0, widthPx, heightPx);

  const t = vectorBakeTransform(prepared.map, rect, widthPx, heightPx);
  // 元のデータは 1 周分しかないので、`rect` が日付変更線をまたぐときは、周ごとにずらして塗る。
  // 描画器の写しは画像ごとずらすだけで、画像の中の空白は埋まらない。
  const turnPx = t.scaleX * prepared.map.viewBox.width;
  for (const turn of vectorBakeTurns(rect)) {
    target.setTransform(t.scaleX, 0, 0, t.scaleY, t.offsetX + turn * turnPx, t.offsetY);
    for (const layer of prepared.layers) {
      target.fillStyle = layer.fill;
      for (const path of layer.paths) target.fill(path);
    }
  }
  // 呼び出し側が続けて描く場合に備えて変換を戻す。
  target.setTransform(1, 0, 0, 1, 0, 0);
}
