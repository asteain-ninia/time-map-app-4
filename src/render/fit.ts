// 世界座標の外接矩形を画面に収めるカメラを算出する、描画層の計算（U17）。
//
// FR-11 の `initialCamera` が世界全体を収めるのに対し、このモジュールは任意の世界座標の外接矩形を
// 収める。選択した地物の範囲を収めることで、「錨一覧」や時間軸の起点の選択時に、
// その地物へ表示を即座に合わせられる（タスク HB5-3）。`fitWorldZoom` や `initialCamera` と同様に、
// 現在のカメラに依存せず表示領域だけを使う純粋関数である。
// 新しい U16 の `Camera` 値を提案するにとどまり、U16 が `writeCamera` を通じてのみ保存する。
// カメラの状態を保存する場所は 1 か所だけであり、描画層は状態を持たない（教訓 5.29、camera.ts）。
//
// 経度は連続した値として扱う（U05）。呼び出し側は連続した範囲にそろえた境界を渡す。
// たとえば日付変更線をまたぐ地物は、範囲 [-180, 180) に収めた [170, −170] ではなく [170, 190]
// として渡す。このため中点と幅は自然に短い側の範囲になり、返される `centerLon` も連続した値のまま
// 保たれる。ここでは範囲 [-180, 180) に収める処理を行わない。周回のずれは、描画側が描くときに
// ±360° の複製で扱う。
// 緯度は周期的ではないため、中心緯度は `clampLat` の 1 か所を通して世界の物理的な範囲 [−90, 90] に
// 制限する。

import { clampLat, clampZoom, type Camera, type Viewport, type ZoomRange } from './camera';
import { initialCamera } from './vtransform';

/**
 * 描画処理と同じ連続した `(lon, lat)` 座標系で表した、世界座標の軸平行な外接矩形。
 * `minLon <= maxLon` かつ `minLat <= maxLat` を満たす。点情報のような幅が 0 のつぶれた外接矩形も
 * 許容する。その軸はズームを制限せず、最終的なズームはクランプで決まる。
 */
export interface WorldBounds {
  readonly minLon: number;
  readonly maxLon: number;
  readonly minLat: number;
  readonly maxLat: number;
}

/**
 * fit 時の既定の余白比率。対象の幅に対する割合として各辺に加える余白を表す（タスク HB5-3
 * 「パディング~20%」）。値が 0.2 のとき、対象は各軸の中央 約 1/(1 + 2·0.2) ≈ 71% を占める。
 * 各辺に約 20% の余白ができるため、形状が表示領域の端に接しない。
 */
export const DEFAULT_FIT_PADDING_RATIO = 0.2;

/** {@link cameraForBounds} のオプション。 */
export interface FitOptions {
  /** 対象の幅に対する各辺の余白の割合。既定値は {@link DEFAULT_FIT_PADDING_RATIO} である。 */
  readonly paddingRatio?: number;
  /**
   * 両端を含むズームの制限範囲（FR-10、U16 の zoomMin / zoomMax）。
   * {@link clampZoom} を通して適用する。
   */
  readonly range?: ZoomRange;
}

/**
 * `bounds` を `viewport` 内に収めるカメラを返す。外接矩形の中心に合わせ、余白込みの矩形が両軸とも
 * 収まる最大のズーム（1 度あたりの CSS px）を選ぶ。より制約の厳しい軸に合わせて決めるため、
 * 対象が表示領域からはみ出ない。
 *
 * つぶれた入力の扱い（`fitWorldZoom` と同じく、病的入力に対する安全性を確保する）。
 *
 * - 幅が 0 の軸はズームを制限せず、fit ズームを +∞ とする。点情報や未計測の表示領域などが該当する。
 *   両軸ともつぶれている場合、制限前のズームは +∞ になる。
 *   これは {@link clampZoom} によって範囲の最大ズームに丸められるため、点情報は自身を中心として
 *   許可された最も近いズームに収まり、NaN にはならない。
 * - `clampZoom` が保証するため、結果のズームは常に有限かつ正の値になる。
 *   生成されたカメラは、そのまま世界座標と画面座標の変換に渡してよい。
 *
 * 純粋関数であり、入力を変更せずに新しい `Camera` を返す（教訓 5.17）。
 */
export function cameraForBounds(
  bounds: WorldBounds,
  viewport: Viewport,
  options: FitOptions = {},
): Camera {
  const paddingRatio =
    Number.isFinite(options.paddingRatio) && (options.paddingRatio as number) >= 0
      ? (options.paddingRatio as number)
      : DEFAULT_FIT_PADDING_RATIO;

  const centerLon = (bounds.minLon + bounds.maxLon) / 2;
  const centerLat = clampLat((bounds.minLat + bounds.maxLat) / 2);

  // 余白込みの幅を求める。対象の幅の両側に `paddingRatio` 分を加える。
  const spanFactor = 1 + 2 * paddingRatio;
  const paddedLon = Math.max(0, bounds.maxLon - bounds.minLon) * spanFactor;
  const paddedLat = Math.max(0, bounds.maxLat - bounds.minLat) * spanFactor;

  // 各軸の fit ズーム（px/deg）を求める。余白込みの幅が 0、または表示領域の軸がつぶれている場合は、
  // 0/0 の NaN を避けて +∞ とし、その軸の制限を外す。
  const zoomForLon =
    paddedLon > 0 && Number.isFinite(viewport.widthCss) && viewport.widthCss > 0
      ? viewport.widthCss / paddedLon
      : Number.POSITIVE_INFINITY;
  const zoomForLat =
    paddedLat > 0 && Number.isFinite(viewport.heightCss) && viewport.heightCss > 0
      ? viewport.heightCss / paddedLat
      : Number.POSITIVE_INFINITY;

  // より制約の厳しい軸を採用する。`clampZoom` で FR-10 / U16 の範囲に収め、両軸とも制限なしの +∞ は
  // 範囲の最大値へ丸める。
  const zoom = clampZoom(Math.min(zoomForLon, zoomForLat), options.range);

  return { centerLon, centerLat, zoom };
}

/**
 * 収める対象が存在しない場合もある fit 用のカメラを返す。
 * `bounds` があるときはその範囲を収め、無いときは FR-11 の既定視点（中心 0/0 で世界全体を収める
 * `initialCamera`）に同じズーム制限を適用して返す。表示 →「全体表示」コマンドがこれを使うため、
 * 2 つの分岐で FR-10 の制限方針が食い違わないようにここだけで決める。
 *
 * 代わりの値への制限処理は、レビュー修正で判明した必須の処置である。
 * `initialCamera` は表示領域からカメラを提案するだけの関数であり、利用者の zoomMin / zoomMax を
 * 知らない。そのため値をそのまま書き込むと、次の 2 つの問題が起き得る。
 *
 * - 設定の zoomMax がこの表示領域の世界全体表示ズームより低い場合（スキーマ上は許可される）、
 *   カメラが `effectiveZoomRange` の外に取り残される。これは canvas2d-renderer で一度修正した
 *   不具合と同種であり、次のホイール操作で操作とは逆方向にズームが制限される。
 * - レイアウト前に呼び出された場合、`fitWorldZoom` が仕様どおり未計測の表示領域に対してズーム 0 を
 *   返すため、次のホイール操作まで何も描画されない。
 *
 * `clampZoom` を通すことで、どちらの場合も許可された範囲に収める。
 *
 * 純粋関数である。`bounds === null` は「枠にすべき物が無い」ことを明示的に表す入力である
 * （教訓 5.18）。
 */
export function cameraForFit(
  bounds: WorldBounds | null,
  viewport: Viewport,
  options: FitOptions = {},
): Camera {
  if (bounds !== null) return cameraForBounds(bounds, viewport, options);
  const world = initialCamera(viewport);
  return { ...world, zoom: clampZoom(world.zoom, options.range) };
}
