// `MapRenderer` インターフェースは、呼び出し側（UI やセッション状態）と具体的な描画バックエンドを
// 分離する層間の規約である（U17、技術方針 2.4 / R1、開発ガイド §5.33 の両側テストで固定）。
//
// 目的（仕様書 §目的 1）: 描画層を抽象化し、既定の Canvas 2D バックエンドが計測で性能目標に
// 達しなかった場合に、ドメイン・UI・状態を変更せずに WebGL バックエンドへ差し替えられるようにする
// （R1 退避路）。この前提を保つため、規約は描画方式に依存しない要素だけで表現する。
// - `CanvasRenderingContext2D` など Canvas 専用の型を公開しない。
// - 描画入力は世界座標と表示属性を宣言した描画バッチとし、どのバックエンドでも同じ見た目を得る。
// - 当たり判定は描画と同じ世界座標と画面座標の相互変換で表す。
//   全経路で同じ変換を使うため、描画位置と判定位置がずれない（教訓 5.29）。
//
// 範囲（仕様書 §やること / §やらないこと）: ここでは規約と最小限の描画バッチ・当たり判定の型だけを
// 定義する。業務側の描画（自動配色、選択表示、エッジ滑り、穴の透過、種別ごとのラベル表示）や幾何
// 的な当たり判定（点の内外判定、最近傍頂点の探索）は別の部分で実装し、この描画バッチの構築や変換の
// 利用を行う。ここでは意図的に対象外とする。

import type { PointIcon } from '../domain/point-appearance';
import type { Camera, Viewport, ZoomRange } from './camera';
import type { PlacedName } from './name-placement';
import type { WrappedLabel } from './label-extent';
import type { ScreenPoint, WorldPoint } from './vtransform';

// --- 描画バッチ: 1 フレーム分の宣言的な記述 ---------------------------------
//
// 描画バッチは、何を描くかを世界座標と画面座標のサイズで表現したものである。
// レンダラーは現在のカメラで位置を変換するが、サイズは画面座標で固定する（FR-17）。
// 拡大・縮小しても位置は動くがサイズは変わらない（例外は、土地の形に合わせた名前の `placedName`）。サイズの項目（`radiusPx`、`widthPx`、
// `fontPx`）はここだけで決めるため、点情報・線情報・ラベルがそれぞれズーム依存のサイズを独自に
// 定義できない（教訓 §4、仕様書 §一定サイズ表示）。

/** 画面上の一定の半径で描画する点情報（FR-17）。 */
export interface PointPrimitive {
  readonly kind: 'point';
  /** 点情報の印。省略は従来の丸。 */
  readonly icon?: PointIcon;
  /** 世界座標の位置。毎フレーム、カメラで画面座標に変換される。 */
  readonly at: WorldPoint;
  /** CSS ピクセル単位の画面上で一定の半径。ズーム率からは算出しない。 */
  readonly radiusPx: number;
  /** 塗り色を表す CSS の色文字列。業務上の配色は別の部分から渡す。 */
  readonly fill: string;
}

/** 画面上の一定の線幅で描画する折れ線（FR-17）。 */
export interface LinePrimitive {
  readonly kind: 'line';
  /** 世界座標の頂点列。経度は連続した値とし、各位置はカメラで変換される。 */
  readonly points: readonly WorldPoint[];
  /** CSS ピクセル単位の画面上で一定の線幅。ズーム率からは算出しない。 */
  readonly widthPx: number;
  readonly stroke: string;
  /**
   * 任意の破線パターン。CSS ピクセル単位の `[dash, gap, …]` で指定し、Canvas の `setLineDash` の
   * 規約に従う。頂点選択コンテキストの地物を破線で縁取り、実線のアクティブハイライトとは異なる選択
   * 状態として見せるために使う（FR-82 点線アウトライン）。
   * `widthPx` と同じく画面座標で固定し、ズーム率を掛けない（FR-17）。
   * そのため、どの縮尺でも破線の間隔は同じになる。
   *
   * 未指定の場合は実線になり、既存のすべての線と同じ描画結果になる。
   * 未指定は特別な分岐ではなく既定値として扱う（教訓 5.18）。
   * 同じフレーム内の次の描画要素に影響しないよう、バックエンドは描画後に必ず実線の状態へ戻すこと。
   */
  readonly dashPx?: readonly number[];
}

/**
 * 塗りつぶしたポリゴンのリング。塗り領域は位置変換に従って地図とともに拡大・縮小する。
 * FR-17 がサイズを固定するのは点・線幅・ラベルのフォントであり、塗り領域の面積ではないため、
 * この挙動が正しい（開発ガイド §5.25）。枠線がある場合の線幅は、線と同様に画面座標で固定する。
 */
export interface PolygonPrimitive {
  readonly kind: 'polygon';
  /** 外周リングの世界座標の頂点列。位置はカメラで変換される。 */
  readonly ring: readonly WorldPoint[];
  readonly fill: string;
  /** 任意の枠線色。指定した場合の線幅は CSS ピクセル単位で画面座標に固定する。 */
  readonly stroke?: string;
  readonly strokeWidthPx?: number;
}

/**
 * 穴や飛び地を含む塗りつぶしポリゴン（FR-20、FR-21）。地物層（U19）が面情報に対して出力する描画
 * 要素である。閉じたリングの配列で、各要素の先頭（添字 0）が領土リング、残りが穴リングを表す。
 *
 * レンダラーは偶奇規則で塗りつぶす。これにより、領土内の穴は透過して塗りなしになり、
 * 穴の中の領土（飛び地）は再び塗りつぶされる。FR-24 が定める階層の交互構造を塗り規則だけで実現し、
 * リングごとの色分けや人工的な接続線を使わない（FR-21）。
 * 1 つの面情報に属する領土リングはすべて同じ `fill` と `stroke` を共有するため、
 * 飛び地で色が変わらない（FR-101）。枠線の幅は線と同様に画面座標で固定する（FR-17）。
 *
 * `pieces` はドメインの `GeoMultiPolygon`（各要素が `[外周, ...穴]`）と同じ構造だが、
 * レンダラーをドメインに依存させないため、単純な `WorldPoint` のリング列として保持する。
 */
export interface PolygonShapePrimitive {
  readonly kind: 'shape';
  /** 各要素の配列は、添字 0 が領土の外周リング、添字 1 以降が穴リングを表す。 */
  readonly pieces: readonly (readonly (readonly WorldPoint[])[])[];
  /**
   * 世界を一周する輪郭を持つ面だけに使う描画データ。このとき `pieces` は範囲を測るためだけに使い、塗りと
   * 枠線はこちらで描く。
   */
  readonly world?: WorldShapeOutline;
  readonly fill: string;
  /** 任意の枠線色。指定した場合の線幅は CSS ピクセル単位で画面座標に固定する。 */
  readonly stroke?: string;
  readonly strokeWidthPx?: number;
  /** 任意の、枠線の下に敷く線。選択中の面の縁を、どの下絵の上でも目立たせる。幅は枠線と同じく画面座標で固定する。 */
  readonly strokeHalo?: StrokeHalo;
}

/** 枠線の下に敷く線の色と幅（CSS px）。 */
export interface StrokeHalo {
  readonly color: string;
  readonly widthPx: number;
}

/**
 * 世界を一周する輪郭を持つ面の描き方（技術方針 §6.27）。
 *
 * 帯は、画面に掛かる周を 1 本に続けて描く。周ごとに塗り分けると、半透明の塗りの境目に縦の線が見えるためである。
 * 帯と輪は 1 つのパスにまとめ、偶奇規則で 1 度だけ塗る。
 */
export interface WorldShapeOutline {
  /**
   * `coast` から `to`（もう 1 本の海岸線か、地図の端の緯度）までの塗りつぶす帯状の領域。海岸線は西から
   * 東への 1 周分で、終点は始点の 360 度東にある。枠線は海岸線にだけ引く。
   */
  readonly bands: readonly {
    readonly coast: readonly WorldPoint[];
    readonly to: readonly WorldPoint[] | number;
    /** 真なら、`coast` は地図の端の線（世界の全部を囲む外周）で、枠線を引かない。 */
    readonly unlined?: true;
  }[];
  /** 閉じた輪。周の揃え方によらず、画面に掛かる周の全部に描く。 */
  readonly rings: readonly (readonly WorldPoint[])[];
  /** 閉じた輪の枠線。 */
  readonly lines: readonly { readonly points: readonly WorldPoint[]; readonly closed: boolean }[];
}

/**
 * 画面上の一定の線幅で描画する経緯線の線分。
 *
 * `wrap: false` を指定すると、レンダラーの ±360° の周回ループによる複製を無効にできる（FR-07）。
 * 経緯線層は表示領域の連続した全範囲にわたって経線をすでに列挙しており、日付変更線をまたいで自己
 * 展開済みである。レンダラー側でさらに複製すると、1 周ごとに全線分とラベルが重複描画され、
 * 大きく縮小した際に O(周回数²) のパス処理が発生する。さらに経緯線は半透明（FR-109 の不
 * 透明度）であるため、同じ画素を N 回重ねると不透明度が重なって線が濃くなる（Codex high #2）。
 * `wrap === false` の場合はオフセット 0 で 1 回だけ描画し、未指定または `true` の場合は地物の描画
 * 要素と同様に周回複製する。
 */
export interface GridLinePrimitive {
  readonly kind: 'gridline';
  readonly points: readonly WorldPoint[];
  readonly widthPx: number;
  readonly stroke: string;
  /** すでに連続範囲で展開済みの場合に、日付変更線をまたぐ周回複製を無効にする指定。 */
  readonly wrap?: boolean;
}

/**
 * 編集ハンドル（FR-87、HB3-9）。選択中の地物の頂点または辺の中点を操作するための目印で、
 * {@link PointPrimitive} と同様に画面上の一定サイズで描画する（FR-17、`radiusPx` にズーム率を
 * 掛けない）。編集用の重ね合わせを独立した層として扱い、振る舞いの E2E テストで地物の点とハンドルの
 * 描画要素数を別々に数えられるようにするため、`point` を再利用せず専用の種別としている（観測フック
 * `__E2E__` の種別カウント `handle|label|preview|shape`）。
 *
 * `handleKind` は頂点ハンドル（移動・削除の対象）と辺の中点ハンドル（新規頂点追加の対象、
 * FR-87）を区別する。レンダラーは両者を塗りつぶした円と中空の四角で描き分けて利用者が
 * 識別できるようにするが、サイズは他のマーカーと同じ画面固定の値を使う（教訓 5.30）。
 */
export interface HandlePrimitive {
  readonly kind: 'handle';
  /** 点情報の頂点ハンドルだけ、点の印に合わせる。 */
  readonly pointIcon?: PointIcon;
  /** 世界座標の位置（頂点座標または辺の中点）。毎フレーム変換される。 */
  readonly at: WorldPoint;
  /** CSS ピクセル単位の画面上で一定の半径。ズーム率からは算出しない（FR-17）。 */
  readonly radiusPx: number;
  /** ハンドルの塗り色。 */
  readonly fill: string;
  /** ハンドルの枠線色。どの背景色の上でも識別できるようにする。 */
  readonly stroke: string;
  /** CSS ピクセル単位の枠線幅。画面座標で固定する（FR-17）。 */
  readonly strokeWidthPx: number;
  /** このハンドルが操作対象とする要素の種別（FR-87）。 */
  readonly handleKind: 'vertex' | 'edge';
  /**
   * ハンドルの外側に描く任意の同心リング（FR-80、FR-82 選択ハイライト）。`fill` はすでに共有頂点の
   * 区別を表している（FR-30）。選択状態を `fill` の置き換えで表すと共有情報が失われるが、頂点は
   * 共有かつ選択中になりうる。そのため、リングを `fill` とは別の表現として外側に重ね、両方の状態を
   * 同時に判別できるようにしている。未指定の場合はリングを描かず、通常の未選択ハンドルと同じ
   * 描画結果になる。
   */
  readonly ring?: HandleRing;
}

/**
 * ハンドルの周囲に描く、画面座標で固定された選択リング（FR-82）。`radiusPx` はリング自体の CSS
 * ピクセル単位の半径であり、ハンドルの `radiusPx` より大きくして塗りを覆わないようにする。他の
 * ハンドル寸法と同様に、ズーム率は掛けない（FR-17）。
 */
export interface HandleRing {
  /**
   * CSS ピクセル単位のリングの半径。画面座標で固定し（FR-17）、ハンドルの半径より大きい値にする。
   */
  readonly radiusPx: number;
  /** リングの線色。選択中かドラッグ中かの種別を表す。 */
  readonly stroke: string;
  /** CSS ピクセル単位のリングの線幅。画面座標で固定する（FR-17）。 */
  readonly widthPx: number;
}

/** 世界座標に配置し、画面上で一定のフォントサイズ（px）で描画するテキストラベル（FR-17）。 */
export interface LabelPrimitive {
  readonly kind: 'label';
  readonly at: WorldPoint;
  readonly text: string;
  readonly wrapped?: WrappedLabel;
  /** CSS ピクセル単位の画面上で一定のフォントサイズ。ズーム率からは算出しない。 */
  readonly fontPx: number;
  readonly fill: string;
  /**
   * 文字の下に描く任意の縁取り色（HB3-26）。同色の塗りの上ではラベルが見えなくなるため、
   * 暗い文字の背後に明るい縁取りを描くなどして、どの背景色でも読めるようにする。
   * 未指定の場合は縁取りを描かない。経緯線ラベルにも指定する（grid-layer.ts）。
   */
  readonly halo?: string;
  /**
   * 文字を描く前に投影後の基準点へ加える画面座標上のずらし量（CSS ピクセル単位、V1 判読性）。
   * `fontPx` と同様に画面座標で固定する（FR-17）。世界座標から画面座標への変換後に加算するため、
   * ズームで拡大・縮小しない。これにより、経緯線ラベルを線に重ねずに横や下に配置したり、
   * ±90° の緯線ラベルをキャンバス内に収まるよう補正したりできる。
   * 未指定の場合は `{x:0, y:0}` として基準点そのものに描画し、既存の地物ラベルと同じ挙動になる。
   * 未指定は特別な分岐ではなく既定値として扱う（教訓 5.18）。
   */
  readonly offsetPx?: { readonly x: number; readonly y: number };
  /**
   * 文字の水平方向の基準位置。未指定の場合は Canvas 2D の既定値である `'left'` となり、
   * 既存ラベルの描画結果は変わらない。経線ラベルでは `'center'` を指定し、数値が経線の中央に
   * 来るようにする。
   */
  readonly align?: CanvasTextAlign;
  /**
   * 文字の垂直方向の基準位置。未指定の場合は Canvas 2D の既定値である `'alphabetic'` となる。
   * 直前の描画状態を引き継いでフレームごとに配置が変わるのを防ぐため、レンダラーが明示的に
   * 設定する。
   */
  readonly baseline?: CanvasTextBaseline;
  /**
   * 日付変更線をまたぐ周回複製を無効にする指定。{@link GridLinePrimitive.wrap} を参照。
   * 経緯線ラベルはすでに連続範囲の経度に配置されているため、複製すると文字が重複し、
   * 半透明ラベルでは不透明度が重なる（Codex high #2）。
   */
  readonly wrap?: boolean;
}

/**
 * 土地の形に合わせて 1 字ずつ配置した、面情報の名前（FR-17 / FR-86）。{@link LabelPrimitive} と違い、文字の
 * 大きさは地図のズーム倍率に応じて変わる。`fontPx` は、その倍率での大きさに上限を適用した値である。
 */
export interface PlacedNamePrimitive {
  readonly kind: 'placedName';
  /** 描く字の並び。変わらない名前には同じ参照を渡す。 */
  readonly name: PlacedName;
  /**
   * 文字の大きさに上限を適用する前の配置データ。倍率によって変わらないため、描画側が描画結果を
   * 再利用する際の識別子（キャッシュキー）として使う。
   */
  readonly uncapped: PlacedName;
  readonly fontPx: number;
  readonly fill: string;
  readonly halo: string;
  /** 置き方を替えるときの、溶け替えの途中の濃さ。無ければ 1。 */
  readonly opacity?: number;
  /** 溶け替えで消えていく側か。 */
  readonly leaving?: boolean;
}

/**
 * 最背面に世界座標の矩形として描画するベースマップ画像。
 * レンダラーは他の描画要素と同様に日付変更線をまたいで周回複製する（FR-07）。
 * 画像の取得と検証は別の部分が担い（仕様書 §やらないこと）、レンダラーは渡された画像を指定された
 * 世界座標の範囲に描くだけである。
 */
export interface BaseMapPrimitive {
  readonly kind: 'basemap';
  /** バックエンドが描画できる画像ソース（`ImageBitmap` や `HTMLImage` など）。 */
  readonly image: CanvasImageSource;
  /** 画像の左端と右端の世界座標の経度（連続した経度）。 */
  readonly lonWest: number;
  readonly lonEast: number;
  /** 画像の上端と下端の世界座標の緯度。 */
  readonly latNorth: number;
  readonly latSouth: number;
}

export type DrawPrimitive =
  | PointPrimitive
  | LinePrimitive
  | PolygonPrimitive
  | PolygonShapePrimitive
  | GridLinePrimitive
  | HandlePrimitive
  | LabelPrimitive
  | PlacedNamePrimitive
  | BaseMapPrimitive;

/**
 * 1 フレーム分の描画要素。配列に並んだ順に背面から前面へ描画する。
 * 空の `primitives` も有効な空フレームとして扱い（教訓 5.18）、falsy 判定で省略せず画面を消去した
 * 状態で描画する。
 */
export interface RenderBatch {
  readonly primitives: readonly DrawPrimitive[];
}

// --- 当たり判定の規約 -------------------------------------------------------
//
// ここでは結果の型と、座標変換に基づく最小限の契約だけを定義する。
// 地物単位の判定（点の内外判定、最近傍頂点の探索、選択の優先順位）は別の部分が `worldAt` と共通の
// 変換を使って実装する（仕様書 §やらないこと）。

/**
 * 画面座標に対する当たり判定の結果。`world` は共通の `screenToWorld` で求めた、その画面位置に
 * 対応する連続した経度を含む世界座標である。その位置にどの地物があるかは別の部分で判定する。どの
 * 地物にも当たらなかった場合も世界座標は常に設定して返すため、呼び出し側は `world` の null
 * 判定ではなく自身の判定処理で分岐できる（教訓 5.18）。
 */
export interface HitTestResult {
  /** 指定した画面位置の下にある世界座標。 */
  readonly world: WorldPoint;
}

// --- レンダラーの規約 -------------------------------------------------------

/**
 * 描画方式に依存しない描画の規約。既定の実装は Canvas 2D（`Canvas2DMapRenderer`）である。
 * 同じインターフェースを満たす WebGL 実装へ、呼び出し側を変更せずに差し替えられる（R1）。
 * 呼び出し側はこのインターフェースだけに依存し、具体的なバックエンドには依存しない
 * （受け入れ基準 5）。
 */
export interface MapRenderer {
  // -- カメラ / 表示領域（座標変換の規約） -------------------------------------
  /** 現在のカメラを設定する。元の状態は U16 が保持し、レンダラーはその写しを持つ。 */
  setCamera(camera: Camera): void;
  /** レンダラーが現在描画に使っているカメラを返す。 */
  getCamera(): Camera;
  /**
   * 表示領域のサイズ（CSS ピクセルと dpr）を設定する。`dpr` は描画用バッファの拡大縮小にのみ使う。
   */
  setViewport(viewport: Viewport): void;
  /** 現在の表示領域を返す。 */
  getViewport(): Viewport;
  /**
   * カーソル基準ズームに適用する拡大率の上下限を設定する。
   * U16 から渡し、未指定時は FR-10 の既定値を使う。
   */
  setZoomRange(range: ZoomRange): void;

  // -- 座標変換（描画と当たり判定で共有、教訓 5.29） ---------------------------
  /** 現在のカメラと表示領域を使い、世界座標を画面座標（CSS ピクセル）へ変換する。 */
  worldToScreen(world: WorldPoint): ScreenPoint;
  /** 現在のカメラと表示領域を使い、画面座標（CSS ピクセル）を世界座標へ変換する。 */
  screenToWorld(screen: ScreenPoint): WorldPoint;

  // -- 描画 --------------------------------------------------------------------
  /** 宣言的な描画バッチから 1 フレームを描画する。日付変更線をまたいで周回複製する。 */
  drawBatch(batch: RenderBatch): void;

  // -- 当たり判定 --------------------------------------------------------------
  /** 指定した画面位置の下にある世界座標と変換の文脈を返す。 */
  hitTest(screen: ScreenPoint): HitTestResult;

  // -- 操作補助（カーソル基準のホイールズーム、FR-08） -------------------------
  /**
   * カーソル基準ズームに実際に適用する拡大率の上下限を返す。
   * U16 から渡された範囲に対し、世界全体が収まるズーム率が設定上の下限より小さい場合は下限をその
   * 値まで下げる。これにより、FR-11 の全体表示の初期カメラが範囲内に収まる。
   * 外部のホイール処理（U40 ディスパッチャ、HB-1）が別の制限値を持たず、レンダラーと同じ実効範囲で
   * 制限できるように公開している（教訓 5.29）。
   */
  effectiveZoomRange(): ZoomRange;
}
