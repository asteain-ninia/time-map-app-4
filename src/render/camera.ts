// 描画層のカメラと表示領域の値型（U17）。
//
// カメラの状態（中心経度・中心緯度・ズーム）の正となる値は、U16 のセッションストア
// （`src/ui/state/session.ts`）が 1 か所で管理する（技術方針 2.5）。
// このファイルではその状態を持たず、変更もしない。描画層はカメラの値を受け取って変換を行い、
// U16 が保存するための新しいカメラ値を返す（教訓 5.17）。
// また、描画層は `render → domain only` の依存規則（技術方針 2.13。
// lint で強制され、`ui` を import できない）に従うため、U16 の `Camera` 型を直接参照できない。
//
// そこでここでは、描画層のカメラ引数の契約として、世界座標と画面座標の変換に実際に必要な 3 項目
// （ズームと中心座標）だけを定義する。これはパン移動量や変更追跡を含むセッション状態の
// 複製ではなく、変換入力の最小の形である。U16 の `Camera` はここに `panX` と `panY` を加えた型で、
// この型の引数へそのまま渡せる。そのため `ui` と `render` の両方を import できる UI 層の接続処理が、
// 互いのモジュールを参照せずに境界で両者をつなぐ。保存される実体は U16 の 1 か所だけであり、
// ここは変換用の読み取り形式に過ぎないため、単一定義の要件を満たす。
//
// `Viewport` と `ZoomRange` は描画層専用であり、セッション状態には置かない。
//
// - `Viewport`: CSS ピクセル単位の描画領域サイズと `devicePixelRatio`。
//   仕様 §HiDPI に従い、世界座標と画面座標の変換はすべて CSS ピクセルサイズだけで計算する。
//   `devicePixelRatio` はバッキングバッファの拡大縮小だけに使い、座標変換の計算には持ち込まない。
// - `ZoomRange`: 両端を含むズーム値の制限範囲。正規の上下限は U16 の設定が保持する。
//   ここでは渡された範囲を適用するだけであり、指定がない場合は FR-10 の暫定既定値（最小 1× 〜 最大
//   50×）を使う。

/**
 * カメラ変換の入力。連続した経度の中心経度（FR-07）、中心緯度、ズーム（1 度あたりの CSS px）を
 * 持つ。U16 のセッション側 `Camera` は項目がこれより多く、そのまま渡せる。
 * 保存される実体は U16 が保持する。
 */
export interface Camera {
  /** カメラの中心経度。連続した値であり、ここでは範囲 [-180, 180) に収めない。 */
  readonly centerLon: number;
  /** カメラの中心緯度（度）。 */
  readonly centerLat: number;
  /** ズーム値（1 度あたりの CSS px）。経度方向の x と緯度方向の y で共通の縮尺を使う（FR-05）。 */
  readonly zoom: number;
}

/**
 * CSS ピクセル単位で測る描画領域。世界座標と画面座標の変換はすべて CSS ピクセル空間で定義する。
 * `devicePixelRatio` をここに含めるのは、Canvas 2D 実装がバッキングバッファのサイズ（物理ピクセル =
 * CSS ピクセル × dpr）を決めるためだけである。座標変換に dpr が混入して端末ごとにサイズ一定保証
 * （FR-17）が崩れることを防ぐ（仕様 §HiDPI）。
 */
export interface Viewport {
  /** 描画領域の幅（CSS px）。 */
  readonly widthCss: number;
  /** 描画領域の高さ（CSS px）。 */
  readonly heightCss: number;
  /** デバイスピクセル比。バッキングバッファの縮尺専用であり、座標変換には使わない。 */
  readonly devicePixelRatio: number;
}

/** 両端を含むズーム値の制限範囲。ズームは経度・緯度 1 度あたりの CSS px。 */
export interface ZoomRange {
  readonly minZoom: number;
  readonly maxZoom: number;
}

/**
 * U16 がズーム範囲を指定しない場合に使う FR-10 の既定範囲。仕様で暫定的に最小 1× 〜 最大 50× と
 * 定められている。代わりの値をここ 1 か所だけに置くことで、範囲の未指定が暗黙に「無制限」
 * になることを防ぐ（教訓 5.18）。未指定を falsy な値の短絡評価で無制限にせず、名前付きの
 * 既定値として扱う。
 */
export const DEFAULT_ZOOM_RANGE: ZoomRange = {
  minZoom: 1,
  maxZoom: 50,
};

/** 世界の経度幅（度）。1 周分の 360° であり、U05 の周期に対応する。 */
export const WORLD_LON_SPAN_DEG = 360;
/** 世界の緯度幅（度）。-90° 〜 +90° の範囲を表す。 */
export const WORLD_LAT_SPAN_DEG = 180;

/**
 * ズーム値を両端を含む範囲に制限する純粋関数。すでに範囲内なら入力値をそのまま返す。
 * 病的入力の安全性を保つため、戻り値は常に有限値になる。
 * ここはすべてのカメラ利用側が信頼する唯一の制限境界である。
 * `zoomAtCursor`（`vtransform.ts`）は制限後のズーム値で除算を行うため、NaN や ∞ が返るとカメラ
 * 中心が NaN になり、以後のすべての世界座標と画面座標の変換および周回数の列挙が壊れる。
 * `<` や `>` の比較は NaN を素通りさせる（`NaN < min` も `NaN > max` も false）ため、
 * 値と範囲の両方で有限性を検査する。
 *
 * まず上下限を扱える範囲に正規化する。
 *
 * - `minZoom` が有限でないか 0 以下のときは、代わりの値として FR-10 の既定最小値を使う。
 * - `maxZoom` が有限でないか 0 以下のときは、代わりの値として FR-10 の既定最大値を使う。
 * - `min > max` のつぶれた範囲は `min` にまとめる。
 *
 * ズームは 1 度あたりの CSS px であるため、上下限は正の値でなければならない。
 * 有限でも `{0, 0}` や負値、0 をまたぐ範囲をそのまま受け入れると、正のズーム値が 0 に
 * 固定されてしまう。その結果、`zoomAtCursor` 内の `newCenter = world - Δ/0` が ±Infinity に発散し、
 * 以後のすべての変換と周回数の列挙が壊れる。0 以下の境界値を非有限値と同じように扱うことで、
 * 制限範囲を必ず正に保ち、戻り値が有限かつ 0 より大きくなることを保証する。
 *
 * 次に、有限でない `zoom` は符号に応じた境界値へ写像してから制限する。
 * これにより、戻り値が NaN や Infinity にならず、呼び出し側の意図も反転しない。
 *
 * - `+Infinity` はどの有限値より大きいため上限に固定する。
 *   ホイールで拡大したときに倍率が +∞ へオーバーフローしても、最小ズームではなく最大ズームで止める
 *   必要がある（`PointerDispatcher.wheel` を参照）。以前は一律に下限へ落としていたため、
 *   極端な拡大が最大の縮小へ反転していた。
 * - `-Infinity` はどの有限値より小さいため下限に固定する。
 * - `NaN` は数直線上の位置を持たないため、向きの意図が存在せず、安全な既定値として下限に固定する。
 */
export function clampZoom(zoom: number, range: ZoomRange = DEFAULT_ZOOM_RANGE): number {
  // ズームの上下限（1 度あたりの CSS px）は有限かつ正でなければならない。
  // 有限の `{0, 0}`、負値、0 をまたぐ範囲などの 0 以下の値は、FR-10 の既定値に置き換える。
  // 制限範囲が 0 に張り付いて、後続の `zoomAtCursor` で `Δ / zoom` が非有限値になるのを
  // 防ぐためである。
  const safeMin =
    Number.isFinite(range.minZoom) && range.minZoom > 0
      ? range.minZoom
      : DEFAULT_ZOOM_RANGE.minZoom;
  const safeMaxRaw =
    Number.isFinite(range.maxZoom) && range.maxZoom > 0
      ? range.maxZoom
      : DEFAULT_ZOOM_RANGE.maxZoom;
  // `min > max` のつぶれた範囲は `min` にまとめ、制限範囲が空にならず結果が一意に決まるようにする。
  const safeMax = safeMaxRaw < safeMin ? safeMin : safeMaxRaw;
  // 有限でない目標ズーム値は、一律に `min` に落とさず符号で振り分ける。
  // +∞ は上限、-∞ は下限、位置を持たない NaN は下限に固定する。
  // `<` と `>` の比較はどちらも NaN に対して false になり素通りするため、先に有限性を明示的に
  // 判定する。
  if (!Number.isFinite(zoom)) {
    return zoom === Number.POSITIVE_INFINITY ? safeMax : safeMin;
  }
  if (zoom < safeMin) return safeMin;
  if (zoom > safeMax) return safeMax;
  return zoom;
}

/**
 * 両端を含む緯度範囲。世界は -90°（南極）から +90°（北極）までである。
 *
 * 定義はドメインの `geo/latitude.ts` の 1 か所だけに置き、ここは再輸出とする。
 * 同じ ±90 を 2 か所に書くと、片方だけ直したときにカメラは止まるのに頂点は置けるような食い違いが
 * 起きる（教訓 5.29）。
 */
export {
  WORLD_LAT_MIN_DEG,
  WORLD_LAT_MAX_DEG,
} from '../domain/geo/latitude';
import { clampWorldLat } from '../domain/geo/latitude';

/**
 * カメラ中心の緯度を物理的な範囲 [-90, +90] に制限する純粋関数。
 * すでに範囲内なら入力値をそのまま返す。
 *
 * 連続した値で上限・下限がなく日付変更線で周回する `centerLon` とは異なり、緯度には周期性がない。
 * 北極の北や南極の南は存在しない。`zoomAtCursor` と `panCameraTo` は、制限のない「画面オフセット /
 * ズーム」の項を元の中心に加算して新しい `centerLat` を求める。
 * そのため、極付近で上端に合わせて拡大したり北へパンしたりすると、`centerLat` が ±90 を超え得る。
 * そのような中心になると世界全体の緯度が表示領域の外へ出てしまい、戻す操作手段もなく画面が
 * 空白のままになる。この関数は両方のカメラ更新処理が通る唯一の制限境界であり、
 * ズームに対する `clampZoom` と同じ役割を担う（病的入力の安全性）。
 * ズームの挙動は変わらず、制限するのは中心緯度だけである。
 */
export function clampLat(lat: number): number {
  return clampWorldLat(lat);
}
