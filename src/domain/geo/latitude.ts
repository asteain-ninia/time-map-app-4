// 世界の緯度の範囲を定義する domain 層のモジュール（U05 / geo。増分 3 の手直し A6、バグ狩り #3）。
//
// 経度は周期的なため折り返す（`./longitude`）が、緯度は周期的ではなく、北極の上にも南極の下にも
// 場所は存在しない。しかし画面座標から世界座標への逆変換は緯度を切り詰めないため、
// 全体表示で地図セルの上端をクリックすると緯度 120° に相当することがあり、北緯 120° の頂点をそのまま
// 配置できてしまう。実際にバグ狩りで、「極の外」という名前の四角形（緯度 103〜118°、
// 面積 1,475 万 km²）が作成できた。
//
// 一方で状態行では、`ui/shell/cursor-position.ts` が「北緯 120° は場所ではない」として同じ場所の
// 座標を「—」と非表示にしている。座標を表示できない場所なのにクリックは通ってしまう食い違いを、
// このモジュールで解消する。
//
// 頂点の配置は切り詰め（clamp）ではなく拒否する。切り詰めると利用者がクリックした場所とは別の位置に
// 頂点が置かれ、意図せず別の形状になるためである（教訓 5.22 の趣旨）。
// 面の輪郭と分断線の点だけは、地図の外を極と読む（`domain/world-ring/pole-press.ts`）。極は 1 つの点なので、
// 押した経度が違っても同じ場所である。
// 記録に残らない値は切り詰めてよい。対象はカメラの中心緯度（`render/camera.ts` の `clampLat`）と、
// ［📏 測量］の端点（B143。所有者の回答 2026-12-11、`domain/survey/survey-state.ts`）である。
// 境界の値はこのモジュールが 1 か所で定義する。
//
// 純粋関数のみで構成され、I/O・時計・乱数は使わない。

/** 世界の緯度の下限・上限（度）。南極 −90 / 北極 +90 を含む。 */
export const WORLD_LAT_MIN_DEG = -90;
export const WORLD_LAT_MAX_DEG = 90;

/**
 * 指定された緯度が世界の範囲内にあるかを判定する。±90° ちょうどは範囲内に含め、
 * 有限でない値は範囲外とみなす。
 */
export function isWorldLatitude(lat: number): boolean {
  return Number.isFinite(lat) && lat >= WORLD_LAT_MIN_DEG && lat <= WORLD_LAT_MAX_DEG;
}

/**
 * 緯度を世界の範囲へ切り詰める。記録に残らない値だけに使い、頂点の座標には使わない。
 * カメラの中心緯度を切り詰める `render/camera.ts` の `clampLat` と、測量の端点を範囲内に収める
 * `domain/survey/survey-state.ts` がこの関数を呼ぶ。境界の値（±90）はこのモジュールで 1 か所だけ
 * 定義する。
 */
export function clampWorldLat(lat: number): number {
  if (lat < WORLD_LAT_MIN_DEG) return WORLD_LAT_MIN_DEG;
  if (lat > WORLD_LAT_MAX_DEG) return WORLD_LAT_MAX_DEG;
  return lat;
}
