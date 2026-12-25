// U40: パン操作の純粋な計算を行うモジュールである。押下位置と画面座標の移動量から新しいカメラ中心を
// 求める（FR-09）。
//
// パン操作はカーソルの下で地図をドラッグする動きになる。
// ポインターが押下位置から Δscreen だけ移動したとき、最初に掴んだ地点がポインターの下に留まるよう、
// カメラ中心を世界座標で逆向きに同じ距離だけ動かす。画面座標から世界座標への変換には U17 の
// VTransform（`screenToWorld`）を使い、ここでは座標計算や ±360° の周回処理を再実装しない
// （受け入れ基準 7、教訓 §4 / 5.30 単一の真実源）。
//
// 計算はすべて純粋関数で構成されており、DOM やストアに依存しない。
// コントローラーが押下時のカメラと画面座標を記録し、移動のたびに現在の画面座標で
// {@link panCameraTo} を呼び出して新しいカメラ値を取得し、U16 へ書き戻す。
// 新しい中心は前フレームではなく押下時のカメラを基準に算出するため、長いドラッグでも浮動小数点の
// 誤差が蓄積しない。また、同じ押下位置と現在位置の組み合わせに対して冪等になる（受け入れ基準 4、
// プロパティベーステスト済み）。
//
// centerLon は連続した経度のまま保持する（R3 / FR-07 無限横スクロール）。
// 押下時の centerLon に世界座標の移動量をそのまま加算し、ここでは範囲 [-180, 180) に収める処理を
// 行わない。表示時の正規化は U05 と U17 の役割である。パン操作の途中で範囲 [-180, 180) に収めると、
// 日付変更線（±180°）をまたぐパン操作で表示が途切れる（受け入れ基準 1 末項）。

import {
  clampLat,
  screenToWorld,
  type Camera,
  type ScreenPoint,
  type Viewport,
} from '../../render';

/**
 * pointerdown 時に記録するパン操作の基準情報である。開始時のカメラ、その時点の表示領域、
 * 押下した画面座標を保持する。以降の移動量はすべてこの基準に対する相対値で計算するため、
 * 動作が安定し誤差が蓄積しない（受け入れ基準 4）。コントローラーが一時状態として保持し、
 * すべての終了経路で破棄する（受け入れ基準 6）。
 */
export interface PanReference {
  /** 押下時のカメラ中心とズーム倍率である。以降のすべての移動量の基準となる。 */
  readonly camera: Camera;
  /** 押下時の表示領域である。変換時に 1 度あたりのピクセル数を求める元となる。 */
  readonly viewport: Viewport;
  /** 押下した画面座標である。地図を掴んだ起点となる。 */
  readonly origin: ScreenPoint;
}

/**
 * 押下位置で掴んだ地点が `current` の下にくるよう、新しいカメラ中心を計算する。
 * 正距円筒図法の VTransform において、2 つの画面座標の世界座標差を押下時の中心から引く計算になる。
 *
 * - ΔworldLon = (current.x - origin.x) / zoom（単位は度、`screenToWorld` 経由）
 * - ΔworldLat = (origin.y - current.y) / zoom（緯度が上向き、y 座標が下向きのため符号が反転する）
 * - newCenterLon = pressCenterLon - ΔworldLon
 * - newCenterLat = pressCenterLat - ΔworldLat
 *
 * ズーム倍率で直接割らず、U17 の `screenToWorld` を通して両方の世界座標を求める。
 * これにより変換の定義が単一の真実源となり、将来 U17 の投影法が変わってもパン操作が自動で追随する
 * （教訓 §4）。結果のズーム倍率は押下時のまま変わらず、centerLon は範囲 [-180, 180) に収めず
 * 連続した経度のまま返す。純粋関数であり、引数のカメラや基準情報は変更しない。
 */
export function panCameraTo(ref: PanReference, current: ScreenPoint): Camera {
  const { camera, viewport, origin } = ref;
  const worldAtOrigin = screenToWorld(origin, camera, viewport);
  const worldAtCurrent = screenToWorld(
    {
      x: origin.x + wholeDevicePixels(current.x - origin.x, viewport),
      y: origin.y + wholeDevicePixels(current.y - origin.y, viewport),
    },
    camera,
    viewport,
  );
  const dLon = worldAtCurrent.lon - worldAtOrigin.lon;
  const dLat = worldAtCurrent.lat - worldAtOrigin.lat;
  return {
    zoom: camera.zoom,
    // ポインターを右へ動かすと地図も右へ動くよう、カメラ中心は左へ移動させるため減算する。
    centerLon: camera.centerLon - dLon,
    // 緯度は連続した経度と異なり周期的ではない。北極や南極を越えてパン操作すると centerLat が ±90
    // を超え、地図全体が画面外へ出て戻す操作ができなくなる。
    // そのため U17 の `clampLat` を使い、物理的な範囲 [−90, 90] に制限する。
    // この関数は zoomAtCursor と共有する緯度制限の単一の真実源である。
    // パン操作はズーム倍率を変えず、中心緯度だけを範囲内に収める。
    centerLat: clampLat(camera.centerLat - dLat),
  };
}

/**
 * 移動量を画面の物理ピクセルの整数倍に丸める。
 *
 * 描画内容が物理ピクセルの整数倍だけ移動するフレームでは、描画側で描画済みの領域をずらして再
 * 利用できる（`render/shape-layer.ts`）。表示倍率 125% の画面では CSS ピクセルで整数の移動が物理
 * ピクセルの端数になるため、ここで揃える。ポインターとのずれは最大でも 0.5 物理ピクセルである。
 * 押下位置から計算するため誤差は蓄積しない。
 */
function wholeDevicePixels(deltaCss: number, viewport: Viewport): number {
  const dpr = viewport.devicePixelRatio > 0 ? viewport.devicePixelRatio : 1;
  return Math.round(deltaCss * dpr) / dpr;
}
