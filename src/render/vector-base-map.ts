// 描画層におけるベクター背景地図のラスタライズ（焼き付け）処理である。
//
// 検証済みのベクター背景地図（domain/basemap/vector）を、指定した世界座標の矩形ぶんだけ指定ピクセル
// 寸法のキャンバスへ焼き付ける。結果は `CanvasImageSource` として既存のベースマップ描画経路
// （`buildBaseMapPrimitive` → `drawBaseMap`）にそのまま渡せる。
// そのため、日付変更線をまたぐ複製（FR-07）や当たり判定の対象外にする扱い（FR-06）も従来と
// 同じになる。
//
// 実 Canvas ではなく最小限のインタフェース {@link VectorBakeTarget} に対して命令を出すだけなので、
// モック用のコンテキストで単体検証できる（NFR 5.8 / 教訓 5.41）。
// Path2D の生成はブラウザ依存のため、呼び出し側（ui）が用意した不透明なパス値を受け取る。

import type { EquirectangularMeta } from '../domain/basemap/preset';
import type { VectorBaseMap } from '../domain/basemap/vector';

/**
 * 焼き付け先が満たすべき最小のインタフェース。Canvas 2D の部分集合である。
 *
 * 実 Canvas の `fillStyle` はグラデーションなども受け付ける union 型である。
 * ここでもその形に合わせ、書き込み側としては CSS 色文字列を代入できればよいという要求を表す。
 * これにより実 Canvas とテスト用の偽実装のどちらも代入できる。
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
 * ベクター背景地図の各パスを Path2D などの不透明な値へ 1 度だけ変換してまとめる。
 * ブラウザ環境での `createPath` は `(d) => new Path2D(d)` である。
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
 * SVG ユーザー座標から焼き付け先ピクセル座標へのアフィン変換を求める。
 *
 * `viewBox` の矩形が世界座標の矩形（経度 −180..180、緯度 90..−90）に線形対応するという規約だけから
 * 導く。両者とも正距円筒図法のため、変換は拡大縮小と平行移動だけになる。
 * 幅 0 の矩形のようなつぶれた入力では恒等変換を返し、呼び出し側でエラーが起きないようにする。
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

/**
 * `rect` に正の幅で重なる周回の番号を返す。0 は経度 -180〜180 を表し、境界に接するだけの周回は
 * 含めない。
 */
function vectorBakeTurns(rect: EquirectangularMeta): number[] {
  if (!Number.isFinite(rect.lonWest) || !Number.isFinite(rect.lonEast)) return [0];
  const first = Math.floor((rect.lonWest - 180) / 360) + 1;
  const last = Math.ceil((rect.lonEast + 180) / 360) - 1;
  const turns: number[] = [];
  for (let turn = first; turn <= last; turn += 1) turns.push(turn);
  return turns;
}

/**
 * `rect` が覆う世界座標の矩形ぶんを、`widthPx × heightPx` の焼き付け先へ描画する。
 *
 * 手順は、まず背景（海）を全面に塗り、次に重なる周回ごとにレイヤー順でパスを塗る。
 * 画面外のパスはブラウザ側で除外されるため、拡大するほど処理が軽くなる。
 * 実測値は世界全体で 19.8ms、10 倍ズームで 5.6ms である。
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
  // 元データは 1 周ぶんしか無いため、中心経度 180 の表示など矩形が日付変更線をまたぐ場合は、
  // 重なる周回ごとにずらして塗る。描画側の日付変更線での複製は焼き付けた画像ごとずらすだけで、
  // 画像の中の空白は埋まらないためである。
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
