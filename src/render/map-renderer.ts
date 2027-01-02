// 地図の描画器の型。描くものは、世界座標と画面上の大きさで書いた描画要素の一覧で渡す。
// Canvas に固有の型は出さないので、WebGL の描画器に替えられる。

import type { PointIcon } from '../domain/point-appearance';
import type { Camera, Viewport, ZoomRange } from './camera';
import type { PlacedName } from './name-placement';
import type { WrappedLabel } from './label-extent';
import type { ScreenPoint, WorldPoint } from './vtransform';

// 描画要素。位置は世界座標で、地図と一緒に動く。大きさ（`radiusPx`・`widthPx`・`fontPx`）は画面上の
// px で、拡大しても変わらない。土地の形に合わせた名前（`placedName`）だけは、地図と一緒に
// 大きくなる。

/** 画面上の一定の半径で描画する点情報。 */
export interface PointPrimitive {
  readonly kind: 'point';
  /** 点の印。省略すると丸。 */
  readonly icon?: PointIcon;
  /** 世界座標の位置。毎フレーム、カメラで画面座標に変換される。 */
  readonly at: WorldPoint;
  /** CSS ピクセル単位の画面上で一定の半径。ズーム率からは算出しない。 */
  readonly radiusPx: number;
  /** 塗り色を表す CSS の色文字列。業務上の配色は別の部分から渡す。 */
  readonly fill: string;
}

/** 画面上の一定の線幅で描画する折れ線。 */
export interface LinePrimitive {
  readonly kind: 'line';
  /** 世界座標の頂点列。経度は連続した値とし、各位置はカメラで変換される。 */
  readonly points: readonly WorldPoint[];
  /** CSS ピクセル単位の画面上で一定の線幅。ズーム率からは算出しない。 */
  readonly widthPx: number;
  readonly stroke: string;
  /**
   * 破線のパターン（CSS px の `[dash, gap, …]`）。拡大しても変わらない。省略すると実線。描画器は、
   * 描画後に実線へ戻す。
   */
  readonly dashPx?: readonly number[];
}

/** 塗った多角形。塗りは地図と一緒に大きくなり、枠線の幅は変わらない。 */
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
 * 穴や飛び地のある面。`pieces` の要素は `[領土の輪, ...穴の輪]`。
 *
 * even-odd で塗るので、穴は透け、穴の中の飛び地は塗られる。色は全部の輪で同じ。
 * 描画器がドメインの型に依存しないよう、`GeoMultiPolygon` と同じ形を `WorldPoint` で持つ。
 */
export interface PolygonShapePrimitive {
  readonly kind: 'shape';
  /** 各要素の配列は、添字 0 が領土の外周リング、添字 1 以降が穴リングを表す。 */
  readonly pieces: readonly (readonly (readonly WorldPoint[])[])[];
  /**
   * 世界を一周する輪郭を持つ面だけに使う。このとき `pieces` は範囲を測るためだけに使い、
   * 塗りと枠線はこちらで描く。
   */
  readonly world?: WorldShapeOutline;
  readonly fill: string;
  /** 任意の枠線色。指定した場合の線幅は CSS ピクセル単位で画面座標に固定する。 */
  readonly stroke?: string;
  readonly strokeWidthPx?: number;
  /** 枠線の下に敷く線。選んだ面の縁を、どの下絵の上でも目立たせる。幅は画面上の px。 */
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
 * 帯は、画面に掛かる周を 1 本に続けて描く。周ごとに塗り分けると、半透明の塗りの境目に縦の線が
 * 見える。帯と輪は 1 つのパスにまとめ、even-odd で 1 度だけ塗る。
 */
export interface WorldShapeOutline {
  /**
   * `coast` から `to`（もう 1 本の海岸線か、地図の端の緯度）までを塗る帯。海岸線は西から東への
   * 1 周で、終点は始点の 360 度東。枠線は海岸線にだけ引く。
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
 * 経緯線 1 本。`wrap: false` なら ±360° の写しを描かない。経緯線はもう画面全体に並べてあるので、
 * 写すと半透明の色が濃くなる。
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
 * 編集ハンドル。頂点（移動・削除）と辺の中点（追加）を `handleKind` で分ける。大きさは画面上の
 * px。E2E が地物の点と分けて数えられるよう、`point` とは別の種類にする。
 */
export interface HandlePrimitive {
  readonly kind: 'handle';
  /** 点情報の頂点ハンドルだけ、点の印に合わせる。 */
  readonly pointIcon?: PointIcon;
  /** 世界座標の位置（頂点座標または辺の中点）。毎フレーム変換される。 */
  readonly at: WorldPoint;
  /** CSS ピクセル単位の画面上で一定の半径。ズーム率からは算出しない。 */
  readonly radiusPx: number;
  /** ハンドルの塗り色。 */
  readonly fill: string;
  /** ハンドルの枠線色。どの背景色の上でも識別できるようにする。 */
  readonly stroke: string;
  /** CSS ピクセル単位の枠線幅。画面座標で固定する。 */
  readonly strokeWidthPx: number;
  /** このハンドルが操作対象とする要素の種別。 */
  readonly handleKind: 'vertex' | 'edge';
  /** ハンドルの外側の輪。塗りは共有頂点を示すので、選んでいることは輪で示す。省略すると描かない。 */
  readonly ring?: HandleRing;
}

/** ハンドルの周りの輪。`radiusPx` はハンドルの半径より大きくし、塗りを覆わない。 */
export interface HandleRing {
  /** 輪の半径（CSS px）。 */
  readonly radiusPx: number;
  /** リングの線色。選択中かドラッグ中かの種別を表す。 */
  readonly stroke: string;
  /** CSS ピクセル単位のリングの線幅。画面座標で固定する。 */
  readonly widthPx: number;
}

/** 文字のラベル。置く所は世界座標、字の大きさは画面上の px。 */
export interface LabelPrimitive {
  readonly kind: 'label';
  readonly at: WorldPoint;
  readonly text: string;
  readonly wrapped?: WrappedLabel;
  /** CSS ピクセル単位の画面上で一定のフォントサイズ。ズーム率からは算出しない。 */
  readonly fontPx: number;
  readonly fill: string;
  /** 文字の下に描く縁取りの色。省略すると描かない。 */
  readonly halo?: string;
  /** 文字をずらす量（画面上の px）。省略するとずらさない。 */
  readonly offsetPx?: { readonly x: number; readonly y: number };
  /** 文字の横の基準。省略すると `'left'`。 */
  readonly align?: CanvasTextAlign;
  /** 文字の縦の基準。省略すると `'alphabetic'`。 */
  readonly baseline?: CanvasTextBaseline;
  /** `false` なら ±360° の写しを描かない。{@link GridLinePrimitive.wrap} と同じ。 */
  readonly wrap?: boolean;
}

/**
 * 土地の形に合わせて 1 字ずつ配置した、面の名前。字の大きさは倍率で変わる。`fontPx` は、上限を
 * 適用した後の値。
 */
export interface PlacedNamePrimitive {
  readonly kind: 'placedName';
  /** 描く字の並び。変わらない名前には同じ参照を渡す。 */
  readonly name: PlacedName;
  /** 上限を適用する前の配置。倍率で変わらないため、描画結果を使い回すときのキーにする。 */
  readonly uncapped: PlacedName;
  readonly fontPx: number;
  readonly fill: string;
  readonly halo: string;
  /** 置き方を替えるときの、溶け替えの途中の濃さ。無ければ 1。 */
  readonly opacity?: number;
  /** 溶け替えで消えていく側か。 */
  readonly leaving?: boolean;
}

/** 背景地図の画像。いちばん奥に、世界座標の範囲へ描く。 */
export interface BaseMapPrimitive {
  readonly kind: 'basemap';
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

/** 1 フレーム分の描画要素。並んだ順に、奥から手前へ描く。空なら、何も無い画面にする。 */
export interface RenderBatch {
  readonly primitives: readonly DrawPrimitive[];
}

/** 画面の点に当たる世界座標。その点にどの地物があるかは、呼び出し側が調べる。 */
export interface HitTestResult {
  /** 指定した画面位置の下にある世界座標。 */
  readonly world: WorldPoint;
}

/** 地図の描画器。既定は `Canvas2DMapRenderer`。 */
export interface MapRenderer {
  /** カメラを渡す。元の値はストアにあり、描画器は写しを持つ。 */
  setCamera(camera: Camera): void;
  /** レンダラーが現在描画に使っているカメラを返す。 */
  getCamera(): Camera;
  /** 表示領域の大きさ（CSS px）と `devicePixelRatio` を渡す。 */
  setViewport(viewport: Viewport): void;
  /** 現在の表示領域を返す。 */
  getViewport(): Viewport;
  /** ズームの範囲を渡す。渡さなければ既定の範囲。 */
  setZoomRange(range: ZoomRange): void;

  /** 現在のカメラと表示領域を使い、世界座標を画面座標（CSS ピクセル）へ変換する。 */
  worldToScreen(world: WorldPoint): ScreenPoint;
  /** 現在のカメラと表示領域を使い、画面座標（CSS ピクセル）を世界座標へ変換する。 */
  screenToWorld(screen: ScreenPoint): WorldPoint;

  /** 宣言的な描画バッチから 1 フレームを描画する。日付変更線をまたいで周回複製する。 */
  drawBatch(batch: RenderBatch): void;

  /** 指定した画面位置の下にある世界座標と変換の文脈を返す。 */
  hitTest(screen: ScreenPoint): HitTestResult;

  /**
   * 実際に使うズームの範囲。全体表示の倍率が設定の下限より小さければ、下限をそこまで下げる。
   * ホイールの操作も、この範囲を使う。
   */
  effectiveZoomRange(): ZoomRange;
}
