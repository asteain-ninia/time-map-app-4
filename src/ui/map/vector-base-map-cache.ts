// ベクターベースマップの再生成タイミングを判定する（ui/map、純粋関数）。
//
// 方針（ユーザー裁定 2026-08-09「ズーム時に焼き直し・焼き直しは初回のみ・ベクター地図が
// 更新されたときは全破棄」）：
// - 表示領域より一回り大きい世界座標の矩形をまとめてオフスクリーン画像に描画する
//   （バッキングストア）。余白内に収まるパンやズームでは再生成せず、既存の画像をずらして描画する。
// - ズーム値は1/4 オクターブ単位の段階に量子化する。連続的なホイール操作で毎フレーム再生
//   成されるのを防ぎ、段階が変わるまで同じ画像を再利用できる。
// - 描画対象の矩形は段階ごとの座標の格子へ吸着する。わずかな移動でキャッシュキーが変わるのを防ぎ、
//   元の位置に戻ると同じキーになるため、実質的にその領域の初回のみ生成する。
// - ベクターデータ自体が更新されるとキー前半のデータ識別子が変わるため、キャッシュ全体が
//   破棄される。
//
// このモジュールはどの矩形をどのピクセル寸法で描画するかを決める純粋な判定だけを持つ。
// 実際の描画処理は render 層の `bakeVectorBaseMap`、キャンバス生成は合成ルート（host-ports）が
// 担う。

import type { EquirectangularMeta } from '../../domain/basemap/preset';
import type { Camera, Viewport } from '../../render';

/**
 * 表示領域の外側に余分に描画する割合。段階基準の表示幅・高さに対する比で表す。
 *
 * この余白は座標の格子への吸着による中心のずれを吸収する必要がある。
 * 描画矩形の半幅は `基準幅 × (1 + 2·PADDING) / 2` であり、中心は最大 `グリッド/2` ずれるため、
 * カメラ中心から確実に覆える半幅は `基準幅 × ((1 + 2·PADDING) − GRID_RATIO) / 2` となる。
 * この値が表示領域の半幅（最大で基準幅の半分）以上である必要がある。
 * `(1 + 2·PADDING) − GRID_RATIO ≥ 1`
 * 現在値（0.3 / 0.4）では 1.6 − 0.4 = 1.2 であり、2 割の余裕がある。
 */
export const VECTOR_BAKE_PADDING = 0.3;

/**
 * 座標の格子の粗さ。段階基準の表示幅・高さに対する比で表し、上の不等式を満たすように余白と
 * 合わせる。
 */
export const VECTOR_BAKE_GRID_RATIO = 0.4;

/**
 * オフスクリーン画像の 1 辺の上限（px）と総画素数の上限。
 * メモリ消費量（4 バイト/画素）とブラウザのキャンバス寸法制限を超えることを防ぐ。
 * 総画素数 1,600 万は約 64 MB に相当する。
 */
export const MAX_VECTOR_BAKE_PX = 6144;
export const MAX_VECTOR_BAKE_PIXELS = 16_000_000;

/**
 * ズーム段階の細かさ。1 オクターブあたりの段数を指定する（4 は 1/4 オクターブ刻み）。
 * 値が大きいほど同一段階内での解像度の余剰（最大 2^(1/段数) 倍）が小さくなり、
 * オフスクリーン画像の寸法を抑えられる。ズーム時の再生成回数は増えるが、1 回あたり 6〜20 ms のため
 * 影響は小さい。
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
 * 段階の下限ズーム（px/度）。描画範囲の広さはこれで決める。
 *
 * 実際のズーム以上の値で範囲を決めると、描画範囲が表示領域より狭くなり、さらに吸着によるずれが
 * 加わって画面端が描画されない。これは実機報告「画面端部分の地図表示がかなり消える」の原因だった。
 * 段階の下限は常に実際のズーム以下であるため、こちらを使えば描画範囲は必ず表示領域以上になる。
 */
export function vectorBakeSpanZoomFor(level: number): number {
  return Math.pow(2, level / VECTOR_BAKE_ZOOM_STEPS);
}

/**
 * 段階の上限ズーム（px/度）。描画解像度はこれで決める。実際のズーム以上であるため、
 * 画面の 1 画素に対して生成画像が 1 画素以上対応し、ぼやけない。
 */
export function vectorBakeZoomFor(level: number): number {
  return Math.pow(2, (level + 1) / VECTOR_BAKE_ZOOM_STEPS);
}

/**
 * 現在のカメラと表示領域に対して、どの矩形をどの寸法で描画するかを決める。
 *
 * 経度方向は 1 周分（360°）を超えないよう制限する。それ以上は同じ絵の繰り返しであり、
 * 描画側が±360° の周回の複製（FR-07）で並べるため再描画する意味がない。
 * 緯度方向は ±90° を上限とする。未計測の 0×0 など、つぶれた表示領域またはカメラの場合は世界全体を
 * 最低解像度で描画する。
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

  // 覆う角度の範囲は段階の下限ズームから決める。実ズームから決めると同一段階内でも矩形と画素寸法が
  // 変化してキーが変わり、毎回再生成されてしまう。上限ズームから決めると表示領域より狭くなり画面
  // 端が欠ける。いずれの不具合も単体テストで検出済みである。
  const padFactor = 1 + VECTOR_BAKE_PADDING * 2;
  const baseLonSpan = viewport.widthCss / spanZoom;
  const baseLatSpan = viewport.heightCss / spanZoom;
  const lonSpan = Math.min(360, baseLonSpan * padFactor);
  const latSpan = Math.min(180, baseLatSpan * padFactor);

  // 段階ごとの座標の格子へ吸着することで、わずかな移動ではキーが変わらないようにする。
  // 格子の粗さは余白と釣り合わせる（`VECTOR_BAKE_PADDING` の不等式を参照）。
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
