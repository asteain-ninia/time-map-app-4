// ベクターの背景地図を描き直す時期を決める純粋な判定。描くのは render 層の `bakeVectorBaseMap`、
// キャンバスを作るのは host-ports。
//
// - 表示領域より一回り大きい矩形を画像に描いておき、余白に収まるパンでは画像をずらして使い回す。
// - ズームは 1/4 オクターブの段に丸める。段が変わるまで同じ画像を使う。
// - 矩形は段ごとの座標の格子へ吸着させる。元の位置へ戻ると同じキーになるので、描くのは実質的にその
//   領域の初回だけになる。
// - キーの先頭はデータの識別子なので、データが変わればキャッシュ全体が無効になる。

import type { EquirectangularMeta } from '../../domain/basemap/preset';
import type { Camera, Viewport } from '../../render';

/**
 * 表示領域の外側に余分に描く割合（段の基準の表示幅・高さに対する比）。
 *
 * 格子への吸着で中心が最大 `格子/2` ずれるので、確実に覆える半幅は
 * `基準幅 × ((1 + 2·PADDING) − GRID_RATIO) / 2` になる。これが表示領域の半幅以上になるよう、
 * 次を満たすこと。`(1 + 2·PADDING) − GRID_RATIO ≥ 1`（いまは 1.6 − 0.4 = 1.2）
 */
export const VECTOR_BAKE_PADDING = 0.3;

/** 座標の格子の粗さ（段の基準の表示幅・高さに対する比）。上の不等式を満たすように決める。 */
export const VECTOR_BAKE_GRID_RATIO = 0.4;

/**
 * 画像の 1 辺（px）と総画素数の上限。メモリの消費（4 バイト/画素。1,600 万画素で約 64 MB）と、
 * ブラウザのキャンバスの寸法の制限を超えないため。
 */
export const MAX_VECTOR_BAKE_PX = 6144;
export const MAX_VECTOR_BAKE_PIXELS = 16_000_000;

/**
 * 1 オクターブあたりの段数。大きいほど、段の中での解像度の余り（最大 2^(1/段数) 倍）が減って
 * 画像が小さくなり、描き直しの回数は増える。
 */
export const VECTOR_BAKE_ZOOM_STEPS = 4;

/** 一度に描画する領域と、そのキャッシュキー。 */
export interface VectorBakePlan {
  /** 描画する世界座標の矩形。経度は連続した経度であり、±180° をまたいでよい。 */
  readonly rect: EquirectangularMeta;
  readonly widthPx: number;
  readonly heightPx: number;
  /** 同じキーであれば再生成は不要。データ識別子は呼び出し側で含める。 */
  readonly key: string;
}

/** ズーム段階（整数）。連続的なズーム値を量子化し、再生成の回数を抑える。 */
export function vectorBakeZoomLevel(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 0;
  return Math.floor(Math.log2(zoom) * VECTOR_BAKE_ZOOM_STEPS);
}

/**
 * 段の下限ズーム（px/度）。描く範囲の広さはこちらで決める。常に実際のズーム以下なので、
 * 範囲は必ず表示領域以上になる。実際のズーム以上の値で決めると、範囲が足りず画面の端が欠ける。
 */
export function vectorBakeSpanZoomFor(level: number): number {
  return Math.pow(2, level / VECTOR_BAKE_ZOOM_STEPS);
}

/** 段の上限ズーム（px/度）。解像度はこちらで決める。常に実際のズーム以上なので、ぼやけない。 */
export function vectorBakeZoomFor(level: number): number {
  return Math.pow(2, (level + 1) / VECTOR_BAKE_ZOOM_STEPS);
}

/**
 * いまのカメラと表示領域に対して、どの矩形をどの寸法で描くかを決める。
 *
 * 経度は 1 周分（360°）、緯度は ±90° を上限にする。360° を超える分は、描画側が複製を並べる。
 * 未計測の 0×0 などつぶれた表示領域やカメラでは、世界全体を最低の解像度で描く。
 */
export function planVectorBake(camera: Camera, viewport: Viewport): VectorBakePlan {
  const degenerate =
    !Number.isFinite(viewport.widthCss) ||
    !Number.isFinite(viewport.heightCss) ||
    viewport.widthCss <= 0 ||
    viewport.heightCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    !Number.isFinite(camera.centerLon) ||
    !Number.isFinite(camera.centerLat);
  if (degenerate) {
    const rect: EquirectangularMeta = {
      lonWest: -180,
      lonEast: 180,
      latNorth: 90,
      latSouth: -90,
    };
    return { rect, widthPx: 2048, heightPx: 1024, key: 'world:0' };
  }

  const level = vectorBakeZoomLevel(camera.zoom);
  const spanZoom = vectorBakeSpanZoomFor(level); // 実ズーム以下のため、基準幅は表示領域以上になる。
  const resZoom = vectorBakeZoomFor(level); // 実ズーム以上のため、解像度は表示領域以上になる。

  // 範囲は段の下限ズームから決める。実際のズームから決めると、同じ段でもキーが変わって
  // 毎回描き直しになる。
  const padFactor = 1 + VECTOR_BAKE_PADDING * 2;
  const baseLonSpan = viewport.widthCss / spanZoom;
  const baseLatSpan = viewport.heightCss / spanZoom;
  const lonSpan = Math.min(360, baseLonSpan * padFactor);
  const latSpan = Math.min(180, baseLatSpan * padFactor);

  const gridLon = baseLonSpan * VECTOR_BAKE_GRID_RATIO;
  const gridLat = baseLatSpan * VECTOR_BAKE_GRID_RATIO;
  const cx = Math.round(camera.centerLon / gridLon) * gridLon;
  const cy = Math.round(camera.centerLat / gridLat) * gridLat;

  let latNorth = cy + latSpan / 2;
  let latSouth = cy - latSpan / 2;
  // 緯度が ±90° の範囲をはみ出さないよう平行移動してから切り詰める。
  if (latNorth > 90) {
    latSouth -= latNorth - 90;
    latNorth = 90;
  }
  if (latSouth < -90) {
    latNorth += -90 - latSouth;
    latSouth = -90;
  }
  latNorth = Math.min(90, latNorth);
  latSouth = Math.max(-90, latSouth);

  const rect: EquirectangularMeta = {
    lonWest: cx - lonSpan / 2,
    lonEast: cx + lonSpan / 2,
    latNorth,
    latSouth,
  };

  // ピクセル寸法は度数と段階解像度の積から算出し、1 辺と総画素数の両方で上限を抑える。
  const rawW = (rect.lonEast - rect.lonWest) * resZoom;
  const rawH = (rect.latNorth - rect.latSouth) * resZoom;
  const shrink = Math.min(
    1,
    MAX_VECTOR_BAKE_PX / Math.max(rawW, rawH, 1),
    Math.sqrt(MAX_VECTOR_BAKE_PIXELS / Math.max(rawW * rawH, 1)),
  );
  const widthPx = Math.max(1, Math.round(rawW * shrink));
  const heightPx = Math.max(1, Math.round(rawH * shrink));

  return {
    rect,
    widthPx,
    heightPx,
    key: `${level}:${cx.toFixed(4)}:${cy.toFixed(4)}:${widthPx}x${heightPx}`,
  };
}
