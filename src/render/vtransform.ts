// VTransform は、正距円筒図法の世界座標と画面座標を変換する純粋関数の集まりである（U17、
// FR-05 / FR-07 / FR-08 / FR-11 / FR-17）。
//
// このファイルの関数はすべて純粋関数である。`CanvasRenderingContext2D`、グローバル変数、時刻、
// 状態の書き換えは一切使わない（教訓 5.17）。Canvas 2D 描画系と将来の WebGL 描画系は、
// この変換結果を使って描画コマンドを発行する。変換自体は描画系に依存しないため、
// WebGL の退避路（技術方針 R1）でそのまま再利用でき、素の Node 上で単体テストとプロパティテストを
// 実行できる（NFR 5.8）。
//
// 座標モデル（spec §3 / §実装方針）は次の通りである。
// - 世界座標は度単位の (lon, lat) である。経度は U03 の `WorldCoordinate` と同じく連続した
//   経度であり、カメラの centerLon も連続値のまま扱う。ここでは範囲 [-180, 180) に収める
//   処理はしない。表示時の経度の正規化と ±360° の周回回数の計算はすべて U05 の `seam` と
//   `longitude` を通す。このモジュールでは日付変更線の検出や ±360° の折り返しを再実装しない
//   （教訓 §4 / §5.30。1 か所で定義する方針）。
// - 画面座標は CSS ピクセル単位の (x, y) である。原点は描画領域の左上、x は右向き、
//   y は下向きとする。devicePixelRatio は関わらない（spec §HiDPI）。
//   CSS ピクセル基準のため、FR-17 の一定の画面サイズは端末に依らず安定する。
// - zoom は 1 度あたりの CSS ピクセル数である。正距円筒図法の線形性に従い、
//   経度方向と緯度方向で同じ倍率を使う（FR-05）。緯度は上向きに増えるため、
//   緯度が増えると画面座標の y は減る。
//
// この 1 組の変換が、描画、当たり判定、将来の選択の根拠になる（教訓 5.29 派生形状は単一判定）。
// worldToScreen と screenToWorld は厳密に逆関数であり、「ここに描かれているならここを
// クリックできる」という対応がずれない。

import { wrapLonDeg } from '../domain/geo/longitude';
import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport, ZoomRange } from './camera';
import { clampLat, clampZoom, WORLD_LAT_SPAN_DEG, WORLD_LON_SPAN_DEG } from './camera';

/**
 * 1 フレームで列挙する ±360° 周回の複製の最大数である。
 *
 * 下の日付変更線をまたぐ描画用のループは、両端を含む整数の周回範囲を列挙する。
 * 通常は小さい範囲に収まる。実用的な倍率なら 1 つ、最大まで縮小しても数十個である。
 * しかし、次の 2 つの有限で異常な入力ではこの範囲が膨れ上がる。
 * 値が有限のままであるため、フレームごとの有限性の検査では防げない。
 *
 * - 巨大な有限の `centerLon`（例: 1e20）。centerLon は連続した経度であり、上限も下限も無く、
 *   クランプされない。移動や拡大縮小でクランプされるのは倍率だけである（camera.ts の clampZoom を
 *   参照）。そのため 2^53 を超える値になり得る。このとき leftLon と rightLon、
 *   ひいては minTurn と maxTurn が `Number.MAX_SAFE_INTEGER` を超える。
 *   その規模では 1 が ULP より小さく `t += 1` が何も変わらないため、ループが終わらず描画や当たり
 *   判定のフレームが停止する。
 * - 極端に小さい正の倍率で非常に広い範囲を覆う場合、`maxTurn − minTurn` が有限だが巨大な値になる。
 *   描画系と当たり判定の両方がこれを毎フレーム呼ぶため、巨大な turns[] 配列が確保されてメモリが
 *   枯渇する。
 *
 * `MAX_WRAP_REPLICAS` で列挙数に上限を設けることで、どちらの経路でも停止やメモリ枯渇を防ぐ。
 * 通常の周回数の上限は、表示領域の幅を、最小の実用倍率における 1 周分の画面幅で割った値である。
 * FR-10 の最小倍率（1 px/deg）で 4K 幅の表示領域（約 4096 px）なら約 12 周分になる。
 * 実際に最大まで縮小したフレームを切り詰めないよう余裕を持たせつつ、異常な入力では処理を打ち切る。
 */
export const MAX_WRAP_REPLICAS = 100_000;

/** CSS ピクセル単位の画面座標上の点である。原点は左上、y は下向きとする。 */
export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

/** 世界座標上の点である。連続した経度と、度単位の緯度を持つ。 */
export interface WorldPoint {
  readonly lon: number;
  readonly lat: number;
}

/**
 * 世界座標を画面座標（CSS ピクセル）に変換する。表示領域の中心がカメラの中心に対応し、
 * 経度・緯度の 1 度が `zoom` CSS ピクセルに相当する。経度は範囲 [-180, 180) に収めず、
 * 連続した差 `lon - centerLon` をそのまま使う。日付変更線をまたぐ移動と周回ごとの複製描画
 * （{@link wrapTurnsForViewport} を参照）で連続性を保つためである。
 * ここで範囲 [-180, 180) に収めると、±180° をまたぐ地物がちぎれてしまう。
 *
 * 緯度は上下が反転し、緯度が増えると y が減る。純粋関数であり、逆関数は {@link screenToWorld}
 * である。
 *
 * 未計測カメラの検査（病的入力の安全性。{@link zoomAtCursor} や {@link wrapTurnsForViewport} と同じ
 * 方針）: 地図の描画領域が最初に計測される前は、カメラの zoom は 0 である。
 * `initialCamera` と `fitWorldZoom` は、つぶれた表示領域や未計測の表示領域に対して「未計測」を表す
 * 0 を返す。0×0 でマウントされた場合もまさにそのカメラが初期値になる（host-ports の
 * `createAddHostPorts` を参照）。zoom が有限でないか 0 以下のとき、`(world − center) * zoom` という
 * 縮尺には意味が無い。中心に NaN や ±Infinity が入っていればそれも伝播するため、
 * この時点では画面座標を定義できない。そこで、すべての世界座標を表示領域の中心（カメラ中心に
 * 対応する画面座標）へ集約する。これにより結果は有限に保たれ、{@link screenToWorld} の同じ代わりの
 * 処理と厳密に逆対応する。最初に計測されたフレームから有限の正の zoom が入り、
 * 通常のアフィン変換に戻る。
 */
export function worldToScreen(
  world: WorldPoint,
  camera: Camera,
  viewport: Viewport,
): ScreenPoint {
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return { x: cx, y: cy };
  }
  const x = cx + (world.lon - camera.centerLon) * camera.zoom;
  const y = cy - (world.lat - camera.centerLat) * camera.zoom;
  return { x, y };
}

/**
 * 画面座標（CSS ピクセル）を世界座標に変換する。{@link worldToScreen} の厳密な代数的逆関数である。
 * 世界座標→画面座標→世界座標、および画面座標→世界座標→画面座標の往復は、浮動小数点の丸め誤差を
 * 除いて元の値に一致する（受け入れ基準 1。プロパティテストで検証済み）。
 * 返される経度は連続した経度であり、[-180, 180) の外に出ることもある。
 * 代表値の経度が必要な呼び出し側は、この関数の中で独自に折り返さず、U05 の正規化に通す。
 *
 * 未計測カメラの検査（病的入力の安全性。bughunt2 の不具合対策）: 描画領域が計測される前は、
 * カメラの zoom は 0 である。これは `initialCamera` や `fitWorldZoom` が返す未計測を示す値で、
 * 0×0 でマウントされた場合もこれが設定される（host-ports の `createAddHostPorts` を参照）。
 * 画面上の位置ずれを zoom 0 で割ると経度・緯度が ±Infinity になり、後続の処理をすべて壊す。
 * 最も起きやすいのは計測前の `pointerdown` である。App の当たり判定が `liveHitTestAt` からこの
 * `screenToWorld` を呼び、∞ の世界座標が頂点の近接判定や面情報の包含判定を壊していた。
 * この検査では、縮尺が無いと位置ずれを計算できないため、有限な世界座標としてカメラの中心を返す。
 * これは {@link worldToScreen} の代わりの処理（表示領域の中心とカメラの中心の対応）と厳密に逆
 * 対応する。`zoomAtCursor` は自前で除算を検査しているが、ここで変換ペア自体を保護することですべての
 * 呼び出し側が安全になる。最初に計測されたフレームから有限の正の zoom が入り、通常の変換に戻る。
 */
export function screenToWorld(
  screen: ScreenPoint,
  camera: Camera,
  viewport: Viewport,
): WorldPoint {
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return { lon: camera.centerLon, lat: camera.centerLat };
  }
  const lon = camera.centerLon + (screen.x - cx) / camera.zoom;
  const lat = camera.centerLat - (screen.y - cy) / camera.zoom;
  return { lon, lat };
}

/**
 * FR-11 の初期表示で世界全体を収める倍率を求める。経度 360° と緯度 180° の両方が表示領域に収まる
 * 最大の倍率（1 度あたりの CSS ピクセル数）である。制約が厳しい軸に合わせる。
 * 横長なら緯度、縦長なら経度が制約になる。そのため、どちらの軸からもはみ出さず、
 * 不必要に小さくなることもない（受け入れ基準 4）。
 *
 * 表示領域だけに依存する純粋関数で、カメラには依存しない。
 * 幅や高さが 0 以下または有限でないつぶれた表示領域に対しては、NaN や Infinity ではなく 0 を返す。
 * これにより、呼び出し側は `zoom === 0` で未計測を判定できる（病的入力の安全性）。
 */
export function fitWorldZoom(viewport: Viewport): number {
  const { widthCss, heightCss } = viewport;
  if (
    !Number.isFinite(widthCss) ||
    !Number.isFinite(heightCss) ||
    widthCss <= 0 ||
    heightCss <= 0
  ) {
    return 0;
  }
  const zoomForLon = widthCss / WORLD_LON_SPAN_DEG;
  const zoomForLat = heightCss / WORLD_LAT_SPAN_DEG;
  return Math.min(zoomForLon, zoomForLat);
}

/**
 * FR-11 の初期カメラを返す。中心経度 0°、中心緯度 0°、zoom は {@link fitWorldZoom} の値である。
 * 新しい U16 の `Camera` 値として返す。描画層がこの値を提案し、U16 が保存する（1 か所で定義する
 * 方針）。純粋関数。
 */
export function initialCamera(viewport: Viewport): Camera {
  return {
    centerLon: 0,
    centerLat: 0,
    zoom: fitWorldZoom(viewport),
  };
}

/**
 * カーソル位置を基準としたホイールズーム（FR-08）。倍率変更後も、いまカーソル下にある世界座標が同じ
 * 画面座標にとどまる新しいカメラを計算する。これはカーソルに向かって拡大縮小するための不変
 * 条件である（受け入れ基準 2。任意のカーソル位置と倍率変化量についてプロパティテストで検証済み）。
 *
 * 手順（spec §カーソル中心ズーム。純粋な代数計算だけで行う）は次の通りである。
 * - 変更前のカメラで `cursor` の下にある世界座標 W を求める。
 * - 指定された新しい倍率を `range` の範囲に収める。
 * - worldToScreen(W, newCamera) === cursor となる新しい中心を求める。
 *   正距円筒図法の変換では閉じた式で解ける。
 *   - newCenterLon = W.lon - (cursor.x - cx) / newZoom
 *   - newCenterLat = W.lat + (cursor.y - cy) / newZoom
 *
 * centerLon は連続した経度のまま扱い、範囲 [-180, 180) に収めない。
 * そのため、日付変更線の近くで拡大縮小しても中心が戻されない（受け入れ基準 2 末項）。
 * 入力のカメラは変更せず、新しい `Camera` を返す（教訓 5.17）。
 * 倍率がすでに上下限に達していてクランプで固定された場合は、その固定値で中心を再計算する。
 * 結果としてカメラは変わらず、不変条件も保たれる。
 */
export function zoomAtCursor(
  camera: Camera,
  viewport: Viewport,
  cursor: ScreenPoint,
  nextZoom: number,
  range?: ZoomRange,
): Camera {
  // カーソルの不変条件を保つには、`screenToWorld` で変更前のカメラを逆変換する必要がある。
  // その際に `camera.zoom` で割る（vtransform.ts §screenToWorld）。
  // `clampZoom` が保証するのは新しい倍率が有限の正の値であることだけで、変更前の倍率は
  // 検査されない。地図の描画領域が最初に計測される前はカメラの zoom が 0 である（`initialCamera` と
  // `fitWorldZoom` が、つぶれた表示領域や未計測の表示領域に対して未計測を示す 0 を返す）。
  // その状態でホイール操作が起きると 0 で割ることになり、カーソル下の世界座標が ±Infinity になる。
  // さらに centerLon と centerLat も ∞ に壊れ、以後の変換と周回数の列挙がすべて壊れる。
  // 未計測のカメラ（zoom が有限でないか 0 以下）に対しては何もしない。
  // この時点ではカーソル下に意味のある世界座標は無く、描画系も `zoom === 0` を未計測として
  // 扱っているためである（病的入力の安全性。周回範囲を求める関数と同じ代わりの処理の方針）。
  // 最初に計測されたフレームで有限の正の zoom が設定される。
  if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) {
    return camera;
  }
  const world = screenToWorld(cursor, camera, viewport);
  const clampedZoom = clampZoom(nextZoom, range);
  const cx = viewport.widthCss / 2;
  const cy = viewport.heightCss / 2;
  return {
    zoom: clampedZoom,
    centerLon: world.lon - (cursor.x - cx) / clampedZoom,
    // 連続した経度の centerLon と違い、緯度には周期性が無い。
    // 極付近の画面上下端で拡大縮小すると、画面上の位置ずれの項によって新しい中心が ±90° を超え、
    // 世界が画面外に出て戻れなくなる恐れがある。そこで世界の物理的な範囲 [−90, 90] に制限する
    // （clampLat は clampZoom と同じ役割で、緯度の制限境界を 1 か所で定義する）。
    // 範囲内の操作ではカーソルの不変条件が保たれ、極を超える異常な場合だけが制限される。
    centerLat: clampLat(world.lat + (cursor.y - cy) / clampedZoom),
  };
}

/**
 * カーソル位置を基準に、倍率を掛け算で変える 1 段階のズーム（例: ホイール 1 目盛りで factor 1.1）を
 * 適用する。{@link zoomAtCursor} の薄い補助関数であり、クランプ前の目標倍率は
 * `camera.zoom * factor` である。純粋関数。
 */
export function zoomStepAtCursor(
  camera: Camera,
  viewport: Viewport,
  cursor: ScreenPoint,
  factor: number,
  range?: ZoomRange,
): Camera {
  return zoomAtCursor(camera, viewport, cursor, camera.zoom * factor, range);
}

/**
 * 日付変更線に隙間を作らず表示領域全体を覆うために必要な、±360° の周回オフセットの一覧を返す（FR-07
 * 端ラップ表示）。
 *
 * 返り値は整数の周回数（…, -1, 0, +1, …）の配列である。呼び出し側は各周回ごとに、
 * 地物・経緯線・ベースマップを経度方向に `turns * 360°` だけずらして描画する。
 * 周期（360°）は U05 の `LONGITUDE_PERIOD` を使い、ここには独自の定数を持たない（教訓 §4 / spec
 * §連続スカラー経度と端ラップ。1 か所で定義する方針）。
 *
 * 一覧は、表示領域が覆う経度範囲から 1 回の計算で求める。
 * ±360° を繰り返し加減しないため、浮動小数点の誤差が蓄積しない（spec §量子化の落とし穴）。
 * 画面の左端と右端の連続した経度を求め、それぞれを周期で割って境界の周回番号を得て、
 * 両端を含む整数範囲を列挙する。大きく縮小して複数周を覆う表示領域では複数のオフセットを返す。
 * 1 周内に収まる場合は `[0]` を明示的に返す。日付変更線をまたがない長さ 1 の配列を空に畳み込まない
 * （教訓 5.18）。つぶれた表示領域や幅 0 の表示領域では `[0]` を返す。
 *
 * この関数が返すのは周回オフセットであり、範囲 [-180, 180) に収めた経度ではない。
 * 表示時に中心経度自体を正規化する場合（FR-12 の代表区間）は、U05 の `wrapLonDeg` を使う
 * （{@link representativeCenterLon} を参照）。
 */
export function wrapTurnsForViewport(camera: Camera, viewport: Viewport): number[] {
  if (
    !Number.isFinite(viewport.widthCss) ||
    viewport.widthCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    // centerLon は連続した経度であり範囲 [-180, 180) に収めない（FR-07）が、有限である必要はある。
    // 有限でないと leftLon と rightLon、ひいては minTurn と maxTurn も有限でなくなる。
    // その結果、下の `t += 1` のループが無限大の `maxTurn` を超えられず、描画や当たり判定の
    // フレームが停止する（病的入力の安全性）。
    !Number.isFinite(camera.centerLon)
  ) {
    return [0];
  }
  // 画面の左端と右端における連続した経度。
  const leftLon = screenToWorld({ x: 0, y: 0 }, camera, viewport).lon;
  const rightLon = screenToWorld({ x: viewport.widthCss, y: 0 }, camera, viewport).lon;

  // 周回数 `t` の複製は、すべての経度を `t * period` だけずらして描画する。
  // 本来の範囲が [-180, 180) にある複製が表示範囲 [leftLon, rightLon] と交わるには、
  // 表示範囲を周期で割った区間にまたがる周回数が必要である。
  // 両端を含む整数の周回範囲を 1 回で計算する。
  const minTurn = Math.floor((leftLon + 180) / LONGITUDE_PERIOD);
  const maxTurn = Math.floor((rightLon + 180) / LONGITUDE_PERIOD);

  // 大きさの検査（病的入力の安全性）。上の有限性の検査で境界は有限になるが、
  // 有限でも巨大な centerLon（2^53 超）では境界が安全な整数の精度を超える。
  // その場合 `t += 1` が何も変わらないためループが終わらない。
  // また、極端に小さい倍率で広い範囲を覆う場合は (maxTurn − minTurn) が有限でも巨大になり、
  // 毎フレーム巨大な配列が確保される。どちらの場合も、幅 0 の表示領域と同じ代わりの値として、
  // 元の位置の周回 `[0]` を返す。
  if (
    !Number.isSafeInteger(minTurn) ||
    !Number.isSafeInteger(maxTurn) ||
    maxTurn - minTurn >= MAX_WRAP_REPLICAS
  ) {
    return [0];
  }

  const turns: number[] = [];
  for (let t = minTurn; t <= maxTurn; t += 1) {
    turns.push(t);
  }
  // 安全策。幅が正の表示領域では right ≥ left のため空にはならないが、1 フレームで少なくとも元の
  // 位置の周回は描画する必要があるため、空配列 `[]` は返さない。
  return turns.length === 0 ? [0] : turns;
}

/**
 * The set of ±360° turn offsets at which a primitive whose CONTENT spans the
 * continuous longitudes `[lonMin, lonMax]` must be drawn so every on-screen replica
 * is painted (HB-14 ROOT FIX — 拡大すると地物が消える).
 *
 * WHY THIS EXISTS (the recurring classic): {@link wrapTurnsForViewport} assumes a
 * primitive's content lives in the base range `[-180, 180)` and enumerates the turns
 * that tile THAT base across the seam. But feature primitives carry CONTINUOUS-scalar
 * longitudes (U03 never folds them, and `committed-features` passes them through
 * verbatim — a point can sit at lon = 360, a seam-crossing line at lon ∈ [179, 181]).
 * For such content the base-range turn list is WRONG: at a zoomed-in camera whose view
 * span is a single turn, `wrapTurnsForViewport` collapses to `[0]`, so a feature at
 * lon = 360 was drawn at screen x = (360 − centerLon)·zoom — far off-screen — and
 * VANISHED on zoom-in even though the view-clip (which checks every replica) kept it.
 * Clip ⊇ draw was violated: the candidate set kept the feature but the renderer never
 * painted the turn that would land it on screen.
 *
 * This helper makes the turn enumeration RELATIVE TO THE PRIMITIVE'S OWN longitude
 * span, so the replica `[lonMin + k·360, lonMax + k·360]` is enumerated for exactly
 * the integers k where it can intersect the covered view span `[leftLon, rightLon]`.
 * The result therefore covers any continuous longitude, and — crucially — AGREES with
 * the period-aware view clip (which keeps a feature iff some replica intersects), so
 * "kept by clip ⇒ painted by renderer" holds at every zoom (教訓 5.29 単一真実源).
 *
 * Closed form (no per-turn float累積, same discipline as {@link wrapTurnsForViewport}):
 *   minTurn = ceil((leftLon  − lonMax) / period)   // first replica reaching the left edge
 *   maxTurn = floor((rightLon − lonMin) / period)  // last replica still touching the right edge
 * The inclusive integer range [minTurn, maxTurn] is exactly the overlapping replicas.
 * A degenerate viewport/camera, or a non-finite span, yields `[0]` (a frame always
 * draws at least the identity turn — 教訓 5.18). When the span is empty (lonMin >
 * lonMax, which cannot arise from a min/max bbox) the identity turn is returned.
 */
export function wrapTurnsForLonSpan(
  lonMin: number,
  lonMax: number,
  camera: Camera,
  viewport: Viewport,
): number[] {
  if (
    !Number.isFinite(viewport.widthCss) ||
    viewport.widthCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0 ||
    // See {@link wrapTurnsForViewport}: a non-finite centerLon makes the edge
    // longitudes and the turn bounds non-finite, hanging the enumeration loop.
    !Number.isFinite(camera.centerLon) ||
    !Number.isFinite(lonMin) ||
    !Number.isFinite(lonMax) ||
    lonMin > lonMax
  ) {
    return [0];
  }
  const leftLon = screenToWorld({ x: 0, y: 0 }, camera, viewport).lon;
  const rightLon = screenToWorld({ x: viewport.widthCss, y: 0 }, camera, viewport).lon;
  const minTurn = Math.ceil((leftLon - lonMax) / LONGITUDE_PERIOD);
  const maxTurn = Math.floor((rightLon - lonMin) / LONGITUDE_PERIOD);
  // Same magnitude guard as {@link wrapTurnsForViewport}: a finite-but-huge centerLon
  // (or lonMin/lonMax) pushes the bounds past safe-integer precision (the `t += 1`
  // loop never advances → frame hang), and a tiny zoom over a wide span makes the
  // inclusive count enormous-but-finite (unbounded allocation each frame). Bail to the
  // identity turn [0] in either case.
  if (
    !Number.isSafeInteger(minTurn) ||
    !Number.isSafeInteger(maxTurn) ||
    maxTurn - minTurn >= MAX_WRAP_REPLICAS
  ) {
    return [0];
  }
  const turns: number[] = [];
  for (let t = minTurn; t <= maxTurn; t += 1) turns.push(t);
  return turns.length === 0 ? [0] : turns;
}

/**
 * The display-time representative center longitude (FR-12): fold the continuous
 * scalar center into [-180, +180) via U05's `wrapLonDeg`. The render layer does
 * NOT decide the representative interval itself — it delegates entirely to U05 so
 * the seam convention (+180 → -180) lives in one place. Pure.
 */
export function representativeCenterLon(camera: Camera): number {
  return wrapLonDeg(camera.centerLon);
}
