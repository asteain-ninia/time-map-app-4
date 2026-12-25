// 地図の UI 層: 頂点・辺の中点・点情報・線情報を掴める距離（増分 8A の中身 1 / 設計書 §M-11 ①・§E.1
// V9）。
//
// 以前は `live-hit-test.ts` の `DEFAULT_HIT_RADIUS_PX = 8` 固定だった。
// 設計書は「画面倍率に連動させ、下限を設ける（8px を下回らせない）」と定めている（§M-11 ①）。
// P1 案の「隣までの距離 × 0.45」は実データ（バアカ）で 1.09px まで縮み、狙いにくくなるため
// 採用しない。
//
// 採用した仕様（実装時に決定し、手直しで数値を変更した）:
//
// - 倍率は「世界全体表示（360°×180° がちょうど収まる倍率）の何倍か」で測る。
// - 64 倍までは下限の 8px を維持する。それ以上は倍率に比例して広げ、128 倍で上限の 16px に止める。
//
// 既定のズーム範囲では 8px のままにする（増分 8A の手直し・設計適合 2-1）。
// 当初は 16 倍から広げていたが、実データの隣の頂点までの距離（中央値）は倍率にほぼ比例する（世界
// 全体表示で 0.40〜0.44px、16 倍で 6.4〜7.0px。設計書 §F.3）。
// そのため 16 倍から先で半径も比例させると「半径 ÷ 隣までの距離」が約 1.2 のまま変わらず、
// どこまで拡大しても隣の頂点が掴める距離に残ってしまい、クリックのたびに候補一覧が出ていた
// （バアカでズームの上限まで拡大して半径 9.87px、隣まで 8.69px）。
// 8px 固定なら拡大すれば隣が外れ、候補一覧無しで直接クリックできる。
//
// 64 倍にした理由: 既定のズームの上限は 50px/度（`DEFAULT_ZOOM_RANGE.maxZoom`）。
// 世界全体表示の倍率は `min(地図の幅/360, 地図の高さ/180)` なので、50px/度が 64 倍を超えるのは
// 地図の幅が 281px より狭いときだけである（ウィンドウの最小幅は 800px）。
// つまりズームの上限を上げたプロジェクトでのみ半径が広がる。
// 設計書 §M-11 ① の「倍率に連動させ、下限 8px を下回らせない」の主旨は距離を縮めないこと（P1 案の
// 「隣までの距離 × 0.45」が 1.09px まで縮んだ問題への対策）なので、これで満たせる。
//
// 戻し方: `GRAB_RADIUS_GROW_FROM_RATIO` を 16 に戻すと手直し前の曲線（32 倍で 16px）になる。
// `grabRadiusPx` が常に `GRAB_RADIUS_MIN_PX` を返すようにすると元の 8px 固定に戻る。

import type { Camera, Viewport } from '../../render';

/** 掴める距離の下限（px）。旧 `DEFAULT_HIT_RADIUS_PX` と同じ値（設計書 §M-11 ①）。 */
export const GRAB_RADIUS_MIN_PX = 8;
/** 掴める距離の上限（px）。 */
export const GRAB_RADIUS_MAX_PX = 16;
/** ここまでの倍率（世界全体表示の何倍か）では下限のまま。既定のズーム範囲はこの内側。 */
export const GRAB_RADIUS_GROW_FROM_RATIO = 64;

/**
 * 世界全体表示の倍率（CSS px / 度）。360°×180° がちょうど収まる値であり、表示領域の大きさだけで
 * 決まる。プロジェクトのズーム範囲設定は参照しない（設定変更で掴める距離が
 * 変わらないようにするため）。計測できていない（0 以下・非有限）ときは 0 を返す。
 */
export function worldFitZoom(viewport: Viewport): number {
  const w = viewport.widthCss;
  const h = viewport.heightCss;
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return 0;
  return Math.min(w / 360, h / 180);
}

/**
 * 現在の画面での掴める距離（CSS px）。下限は {@link GRAB_RADIUS_MIN_PX}、上限は
 * {@link GRAB_RADIUS_MAX_PX}。カメラや表示領域が計測できていないときは下限を返す。
 */
export function grabRadiusPx(camera: Camera, viewport: Viewport): number {
  const fit = worldFitZoom(viewport);
  const zoom = camera.zoom;
  if (fit <= 0 || !Number.isFinite(zoom) || zoom <= 0) return GRAB_RADIUS_MIN_PX;
  const ratio = zoom / fit;
  const grown = (GRAB_RADIUS_MIN_PX * ratio) / GRAB_RADIUS_GROW_FROM_RATIO;
  return Math.min(GRAB_RADIUS_MAX_PX, Math.max(GRAB_RADIUS_MIN_PX, grown));
}
