// `MapRenderer` の既定の Canvas 2D 実装である（U17、技術方針 2.4）。
//
// 描画層で Canvas 固有の API である `CanvasRenderingContext2D` を直接扱うのは、
// このファイルだけである。座標変換の計算は純粋な `vtransform` モジュールにある。
// そのためこのクラスは、カメラと表示領域の状態を保持すること、純粋な変換関数を呼んで配置を
// 求めること、描画命令を出すことだけを行う。WebGL バックエンドへ差し替える場合は、
// 同じ `MapRenderer` インターフェースに対してこのファイルだけを再実装すればよい（R1退避路、
// 受け入れ基準 5）。
//
// HiDPI の扱い（仕様書 §HiDPI）。バックバッファの寸法は物理ピクセル（CSS ピクセル ×
// `devicePixelRatio`）で指定する。コンテキストには毎フレーム 1 回だけ `devicePixelRatio` の倍率を
// 掛ける。それ以降の描画はすべて CSS ピクセル座標で行う。
// `devicePixelRatio` は世界座標と画面座標の変換には含めない。
// そのため FR-17 が定める画面上の固定サイズは端末に依存せず一定になる。
//
// 日付変更線の周回（FR-07）。毎フレーム、周回させる描画要素ごとに、その要素の経度範囲が画面に入る
// ±360° の周回オフセットの集合を純粋な変換関数から取得し、オフセットごとに 1 回ずつ描画する。
// `wrap` を `false` にした要素は 1 回だけ描画する。周期には U05 の定数を使い、
// このファイルに独自の周期定数は持たない。画面に入る周回が 1 つだけの要素は 1 回だけ描画する。
// 世界が複数周ぶん見えるまで縮小したフレームでは、隙間なく並べるために複数回描画する。
// 1 回だけの場合も同じループで処理し、特別な分岐は設けない（教訓 5.18）。

import { POINT_ICON } from '../domain/point-appearance';
import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport, ZoomRange } from './camera';
import { clampZoom, DEFAULT_ZOOM_RANGE } from './camera';
import { labelExtentPx, MAX_LABEL_WIDTH_PX, measureFixedLabel, type MeasuredLabel, type MeasureLabel } from './label-extent';
import type {
  BaseMapPrimitive,
  DrawPrimitive,
  GridLinePrimitive,
  HandlePrimitive,
  HitTestResult,
  LabelPrimitive,
  LinePrimitive,
  MapRenderer,
  PlacedNamePrimitive,
  PointPrimitive,
  PolygonPrimitive,
  PolygonShapePrimitive,
  RenderBatch,
  WorldShapeOutline,
} from './map-renderer';
import { drawDoublePointMarker, tracePointMarker } from './point-marker';
import { NameSprites } from './name-sprites';
import {
  backingSize,
  exposedRects,
  pixelRatio,
  pointsTurns,
  reuseShift,
  shapeTouches,
  shapeTurns,
  type PixelRect,
  type PixelShift,
  type ShapeFrame,
} from './shape-layer';
import type { ScreenPoint, WorldPoint } from './vtransform';
import {
  fitWorldZoom,
  initialCamera,
  screenToWorld,
  worldToScreen,
  wrapTurnsForLonSpan,
} from './vtransform';

/**
 * このレンダラーが駆動する最小限の Canvas サーフェスである。
 * テスト用の差し替え実装でも構築できるよう、DOM の `HTMLCanvasElement` ではなく構造的型で定義する。
 * 実物の `<canvas>` もこの型を満たす。HiDPI の寸法設定のため、物理ピクセル単位でバックバッファの
 * `width` / `height` を設定できる必要がある。CSS ピクセル単位のスタイルサイズは、
 * このレンダラーでは設定しない。
 */
export interface CanvasSurface {
  /** バックバッファの幅（物理ピクセル）。 */
  width: number;
  /** バックバッファの高さ（物理ピクセル）。 */
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

/** 面を描いておく下地。{@link CanvasSurface} のうち、ほかの下地へ写せるもの。 */
export type LayerSurface = CanvasSurface & CanvasImageSource;

/**
 * 面の層の下地を作る。作れない環境では null。`onLost` は、描いた中身が失われたときに呼ぶ
 * （GPU の作り直しで、ブラウザがキャンバスを白紙に戻す）。
 */
export type CreateLayer = (onLost: () => void) => LayerSurface | null;

/** 地図のキャンバスと同じ文書に下地を作る。DOM のキャンバスでなければ作れない。 */
function createDomLayer(surface: CanvasSurface, onLost: () => void): LayerSurface | null {
  if (typeof HTMLCanvasElement === 'undefined' || !(surface instanceof HTMLCanvasElement)) {
    return null;
  }
  const layer = surface.ownerDocument.createElement('canvas');
  layer.addEventListener('contextlost', onLost);
  layer.addEventListener('contextrestored', onLost);
  return layer;
}

/** 面の層。描いてある下地と、次にずらして写す先の 2 枚を交互に使う。 */
interface ShapeLayer {
  front: { readonly surface: LayerSurface; readonly ctx: CanvasRenderingContext2D };
  back: { readonly surface: LayerSurface; readonly ctx: CanvasRenderingContext2D };
}

const DEFAULT_VIEWPORT: Viewport = {
  widthCss: 0,
  heightCss: 0,
  devicePixelRatio: 1,
};

/**
 * Canvas 2D のテキスト配置の既定値である。ラベル 1 個ごとに 2 回使うため、インライン化せず定数名を
 * 与える。1 回目は `align` や `baseline` が未指定のときの代わりの値として、
 * 2 回目は描画後の復元値として使う。両者が同じ値でなければ、指定した配置が次のラベルに漏れる（V1
 * 判読性）。
 */
const DEFAULT_TEXT_ALIGN: CanvasTextAlign = 'left';
const DEFAULT_TEXT_BASELINE: CanvasTextBaseline = 'alphabetic';

/** 覚えておく名前の寸法の数。1 画面に描く名前の数より十分に多くし、描くたびに消えて測り直すことを防ぐ。 */
const MAX_MEASURED_LABELS = 65536;

function labelFont(fontPx: number): string {
  return `${fontPx}px sans-serif`;
}

export class Canvas2DMapRenderer implements MapRenderer {
  private readonly ctx: CanvasRenderingContext2D;
  private readonly surface: CanvasSurface;
  private camera: Camera;
  private viewport: Viewport;
  private zoomRange: ZoomRange;
  private readonly createLayer: CreateLayer;
  private readonly nameSprites: NameSprites;
  private readonly onUnfinished: () => void;
  /** 面の層。作れない環境では null。まだ作っていなければ undefined。 */
  private layer: ShapeLayer | null | undefined;
  /**
   * 直前のフレームの面。`origin` は、層に描いてあるならそれを全部描いたときのカメラ、
   * 直接描いたならそのフレームのカメラ。
   */
  private lastShapes: { frame: ShapeFrame; origin: Camera; inLayer: boolean } | null = null;

  constructor(
    surface: CanvasSurface,
    initial?: {
      camera?: Camera;
      viewport?: Viewport;
      /** 面の層の下地を作成する関数。テスト時に差し替える。 */
      createLayer?: CreateLayer;
      /** 名前を 1 コマで描き切れず、もう 1 度描いてほしいときに呼ぶ。`drawBatch` の中で呼ぶ。 */
      onUnfinished?: () => void;
    },
  ) {
    const ctx = surface.getContext('2d');
    if (ctx === null) {
      throw new Error('Canvas2DMapRenderer: 2D context unavailable');
    }
    this.surface = surface;
    this.ctx = ctx;
    this.createLayer = initial?.createLayer ?? ((onLost) => createDomLayer(surface, onLost));
    this.nameSprites = new NameSprites(this.createLayer);
    this.onUnfinished = initial?.onUnfinished ?? ((): void => {});
    this.viewport = initial?.viewport ?? DEFAULT_VIEWPORT;
    // 初期カメラの既定値は、与えられた表示領域に対する FR-11 の全体表示である。
    this.camera = initial?.camera ?? initialCamera(this.viewport);
    this.zoomRange = DEFAULT_ZOOM_RANGE;
    this.applyBackingBufferSize();
  }

  // -- カメラ / 表示領域 -------------------------------------------------------

  setCamera(camera: Camera): void {
    this.camera = camera;
  }

  getCamera(): Camera {
    return this.camera;
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.applyBackingBufferSize();
    // FR-10 即時反映（第7波 setviewport-reclamp）。有効なズームの下限は現在の表示領域の全体表示
    // ズームから算出するため、表示領域の変更で下限が動く場合がある。
    // 全体表示の倍率が 1 未満だったウィンドウを広げると、カメラが設定値の下限より下に置かれたまま、
    // 下限だけが設定値まで戻る。その結果、カメラが `effectiveZoomRange()` の範囲外に取り残される。
    // この状態でホイールを縮小方向に回すと、倍率が下限へ引き上げられて拡大してしまい、
    // 操作が逆転する。そこで `setZoomRange` と同じ単一の真実源のクランプ処理をここでも実行し、
    // 現在のカメラ倍率を新しい有効範囲に収め直す。これにより、ホイール操作から常に現在の倍率へ
    // 到達できる。値が変わったときだけ再代入し、範囲内のリサイズではカメラの参照を保つ。
    // 呼び出し側が `getCamera()` の差分で再描画や同期を判定するため、不要な通知を防げる。
    const clamped = clampZoom(this.camera.zoom, this.effectiveZoomRange());
    if (clamped !== this.camera.zoom) {
      this.camera = { ...this.camera, zoom: clamped };
    }
  }

  getViewport(): Viewport {
    return this.viewport;
  }

  setZoomRange(range: ZoomRange): void {
    this.zoomRange = range;
    // FR-10 / FR-109 即時反映。設定変更は次回のホイール操作まで待たず、現在のカメラへ即座に反映する
    // 必要がある。たとえば 50 倍まで拡大した状態で上限を 10 倍に下げた場合など、
    // 現在の倍率が新しい範囲から外れたら、ここで有効範囲へクランプし直す。
    // これにより次の描画フレームで制限内の倍率が反映される。
    // クランプにはホイール操作と同じ `effectiveZoomRange()` を使う。
    // 全体表示の下限が適用された範囲に合わせることで、ホイール操作で到達できない倍率に止まることを
    // 防ぐ。値が変わったときだけ再代入し、範囲内の更新では何もしない。
    // 呼び出し側が `getCamera()` の差分で再描画や同期を判定するため、カメラの参照を保つことで不要な
    // 通知を防げる。
    const clamped = clampZoom(this.camera.zoom, this.effectiveZoomRange());
    if (clamped !== this.camera.zoom) {
      this.camera = { ...this.camera, zoom: clamped };
    }
  }

  /**
   * バックバッファの寸法を物理ピクセル（CSS ピクセル × dpr）に設定する。
   * ストア側の値は CSS ピクセル基準のまま保つ。
   */
  private applyBackingBufferSize(): void {
    const { width, height } = backingSize(this.viewport);
    this.surface.width = width;
    this.surface.height = height;
  }

  // -- 座標変換（描画と当たり判定で共有、教訓 5.29） ---------------------------

  worldToScreen(world: WorldPoint): ScreenPoint {
    return worldToScreen(world, this.camera, this.viewport);
  }

  screenToWorld(screen: ScreenPoint): WorldPoint {
    return screenToWorld(screen, this.camera, this.viewport);
  }

  hitTest(screen: ScreenPoint): HitTestResult {
    return { world: this.screenToWorld(screen) };
  }

  /**
   * ホイールズームに実際に適用するズーム範囲を返す。全体表示の倍率が設定された下限より小さい
   * 場合は、下限を全体表示の倍率まで引き下げる（Codex medium #6）。
   *
   * 初期カメラは FR-11 の全体表示（`initialCamera` → `fitWorldZoom`）になる。
   * 300×100 のような狭い表示領域では、この値が `zoomRange.minZoom`（1）より小さくなることがある。
   * 設定値の下限をそのまま使うと、利用者が最初に縮小のホイール操作をしたときに倍率が下限へ
   * 引き上げられ、かえって拡大してしまい不自然な逆転が起きる。
   * 初期カメラと同じ基準から有効な下限を算出することで、全体表示の初期状態を許容範囲内に保ち、
   * 最初の縮小操作が正しく縮小として働くようにする。設定された上限は変更しない。
   * 表示領域が未計測で全体表示の倍率が 0 などつぶれた値になっている場合は、設定範囲をそのまま使う。
   */
  effectiveZoomRange(): ZoomRange {
    const fit = fitWorldZoom(this.viewport);
    if (!Number.isFinite(fit) || fit <= 0 || fit >= this.zoomRange.minZoom) {
      return this.zoomRange;
    }
    return { minZoom: fit, maxZoom: this.zoomRange.maxZoom };
  }

  // -- 描画 --------------------------------------------------------------------

  drawBatch(batch: RenderBatch): void {
    const { ctx } = this;
    const dpr = pixelRatio(this.viewport);

    // 変換行列をリセットし、dpr の倍率を 1 回だけ掛ける。以降の座標はすべて CSS ピクセルで扱う。
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewport.widthCss, this.viewport.heightCss);

    // 描画要素を外側のループで走査する。これにより、`wrap === false` の描画要素は周回ごとに繰り
    // 返さず 1 回だけ描画される。これは経緯線やグリッド層のように、すでに連続した表示領域全体へ
    // 並べて作成済みの要素である。すでに並べてある半透明の描画要素を周回ごとに重ね描きすると、
    // パス描画の計算量が増え（縮小時に約 O(turns²)）、同じ画素で不透明度が加算されて
    // 濃くなってしまう（Codex high #2）。周回対象の描画要素（地物やベースマップ）は周回
    // オフセットごとに 1 回描画し、画面上のすべての複製を日付変更線をまたいで並べる（FR-07）。
    //
    // HB-14 の根本修正（拡大すると地物が消える問題）。描画要素ごとの周回オフセット集合は、
    // `[-180, 180)` の基準範囲ではなく、その要素自身が持つ連続した経度範囲から
    // `wrapTurnsForLonSpan` で算出する。地物は連続した経度を保持する。
    // U03 は経度を範囲 [-180, 180) に収めず、`committed-features` も値をそのまま渡す。
    // たとえば経度 360 の点情報や、日付変更線をまたぐ経度 [179, 181] の線情報があり得る。
    // 従来の基準範囲の周回リストでは、拡大して 1 周分しか映らないときに `[0]` だけになり、
    // こうした地物が画面外へ描かれて消えてしまっていた。周期を考慮した表示クリップはすべての複製を
    // 検査して残していたにもかかわらずである。描画要素ごとに周回を求めることで、
    // クリップが残した複製を過不足なく描画し、どの拡大率でも保持された地物が必ず
    // 描画されるようにする。
    this.nameSprites.beginFrame(this.camera.zoom);
    const shapes = shapeRun(batch.primitives);
    const layered = this.prepareShapeLayer(shapes.items);
    for (let i = 0; i < batch.primitives.length; i += 1) {
      const primitive = batch.primitives[i]!;
      if (layered !== null && i === shapes.start) {
        // 面は層から写す。画素が 1 対 1 で重なるので、拡大も縮小もしない。
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(layered, 0, 0);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        i += shapes.items.length - 1;
        continue;
      }
      if (primitive.kind === 'shape') {
        this.drawShapeTurns(ctx, primitive);
      } else if (primitiveWraps(primitive)) {
        const span = primitiveLonSpan(primitive, this.camera.zoom);
        const turns =
          span === undefined
            ? [0]
            : wrapTurnsForLonSpan(span.min, span.max, this.camera, this.viewport);
        for (const turn of turns) {
          this.drawPrimitive(primitive, turn * LONGITUDE_PERIOD);
        }
      } else {
        this.drawPrimitive(primitive, 0);
      }
    }
    if (this.nameSprites.needsAnotherFrame) this.onUnfinished();
  }

  /**
   * 面の並びを、直前のコマの絵を使い回して層に用意する。使い回せないコマは null（直接描く）。
   *
   * 使い回せると分かった最初のコマで層に全部描き、次からはずらして帯だけを描き足す。面が変わり
   * 続けるコマ（拡大縮小など）では層へ描く手間をかけない。
   */
  private prepareShapeLayer(shapes: readonly PolygonShapePrimitive[]): LayerSurface | null {
    const frame: ShapeFrame = { shapes, camera: this.camera, viewport: this.viewport };
    const last = this.lastShapes;
    const shift =
      shapes.length === 0 || last === null ? null : reuseShift(last.frame, last.origin, frame);
    const layer = shift === null ? null : this.shapeLayer();
    if (last === null || shift === null || layer === null) {
      this.lastShapes = { frame, origin: frame.camera, inLayer: false };
      return null;
    }
    if (last.inLayer) {
      this.shiftLayer(layer, frame, shift);
      this.lastShapes = { frame, origin: last.origin, inLayer: true };
    } else {
      const size = backingSize(frame.viewport);
      for (const { surface } of [layer.front, layer.back]) {
        if (surface.width !== size.width) surface.width = size.width;
        if (surface.height !== size.height) surface.height = size.height;
      }
      layer.front.ctx.setTransform(1, 0, 0, 1, 0, 0);
      layer.front.ctx.clearRect(0, 0, size.width, size.height);
      this.drawShapesInto(layer.front.ctx, frame, { x: 0, y: 0, ...size });
      this.lastShapes = { frame, origin: frame.camera, inLayer: true };
    }
    return layer.front.surface;
  }

  private shapeLayer(): ShapeLayer | null {
    if (this.layer === undefined) {
      const make = (): ShapeLayer['front'] | null => {
        const surface = this.createLayer(() => {
          this.lastShapes = null;
        });
        const ctx = surface?.getContext('2d') ?? null;
        return surface === null || ctx === null ? null : { surface, ctx };
      };
      const front = make();
      const back = front === null ? null : make();
      this.layer = front === null || back === null ? null : { front, back };
    }
    return this.layer;
  }

  /** 層の絵を画素の数だけずらし、新しく見えた帯に面を描き足す。 */
  private shiftLayer(layer: ShapeLayer, frame: ShapeFrame, shift: PixelShift): void {
    if (shift.dx === 0 && shift.dy === 0) return;
    const size = backingSize(frame.viewport);
    const { front, back } = layer;
    back.ctx.setTransform(1, 0, 0, 1, 0, 0);
    back.ctx.clearRect(0, 0, size.width, size.height);
    back.ctx.drawImage(front.surface, shift.dx, shift.dy);
    for (const rect of exposedRects(shift, size)) this.drawShapesInto(back.ctx, frame, rect);
    layer.front = back;
    layer.back = front;
  }

  /** `rect`（物理ピクセル）の中だけに、そこへかかる面を重ね順どおりに描く。 */
  private drawShapesInto(
    ctx: CanvasRenderingContext2D,
    frame: ShapeFrame,
    rect: PixelRect,
  ): void {
    const dpr = pixelRatio(frame.viewport);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.width, rect.height);
    ctx.clip();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    for (const shape of frame.shapes) {
      if (shapeTouches(shape, frame.camera, frame.viewport, rect)) this.drawShapeTurns(ctx, shape);
    }
    ctx.restore();
  }

  private drawShapeTurns(ctx: CanvasRenderingContext2D, shape: PolygonShapePrimitive): void {
    if (shape.world !== undefined) {
      this.drawWorldShape(ctx, shape, shape.world);
      return;
    }
    for (const turn of shapeTurns(shape, this.camera, this.viewport)) {
      this.drawShape(ctx, shape, turn * LONGITUDE_PERIOD);
    }
  }

  private drawPrimitive(primitive: Exclude<DrawPrimitive, PolygonShapePrimitive>, lonOffset: number): void {
    switch (primitive.kind) {
      case 'basemap':
        this.drawBaseMap(primitive, lonOffset);
        return;
      case 'polygon':
        this.drawPolygon(primitive, lonOffset);
        return;
      case 'line':
        this.drawLine(primitive, lonOffset);
        return;
      case 'gridline':
        this.drawGridLine(primitive, lonOffset);
        return;
      case 'point':
        this.drawPoint(primitive, lonOffset);
        return;
      case 'handle':
        this.drawHandle(primitive, lonOffset);
        return;
      case 'label':
        this.drawLabel(primitive, lonOffset);
        return;
      case 'placedName':
        this.drawPlacedName(primitive, lonOffset);
        return;
      default:
        // 網羅性検査。新しい描画要素の種類を追加した場合は、この switch を拡張する。
        // 暗黙のスキップを許さない。
        return assertNeverPrimitive(primitive);
    }
  }

  /**
   * ±360° の経度オフセットを適用した世界座標を画面座標へ変換する。
   * 日付変更線の複製を描画するための処理である。
   */
  private project(world: WorldPoint, lonOffset: number): ScreenPoint {
    return worldToScreen(
      { lon: world.lon + lonOffset, lat: world.lat },
      this.camera,
      this.viewport,
    );
  }

  private drawPoint(p: PointPrimitive, lonOffset: number): void {
    const { x, y } = this.project(p.at, lonOffset);
    const ctx = this.ctx;
    ctx.beginPath();
    // `radiusPx` は画面上の固定サイズ（FR-17）であり、ズーム倍率を掛けない。
    if (p.icon === POINT_ICON.DoubleCircle) {
      drawDoublePointMarker(ctx, x, y, p.radiusPx, p.fill);
      return;
    }
    tracePointMarker(ctx, x, y, p.radiusPx, p.icon);
    ctx.fillStyle = p.fill;
    ctx.fill();
  }

  /**
   * 編集ハンドル（FR-87 / HB3-9）を画面上の固定サイズで描画する。`radiusPx` と `strokeWidthPx` は
   * 画面座標で固定されており、{@link drawPoint} と同様にズーム倍率を掛けない（FR-17）。頂点
   * ハンドルは塗りつぶしの円（移動・削除の対象）、辺ハンドルは四角（新規頂点追加の対象）として描き
   * 分ける。どちらも内側を `fill` の色で塗り、背景や塗りの色に埋もれないよう輪郭線を描く。
   */
  private drawHandle(p: HandlePrimitive, lonOffset: number): void {
    const { x, y } = this.project(p.at, lonOffset);
    const ctx = this.ctx;
    if (p.handleKind === 'edge') {
      // 辺の中点（頂点追加）のハンドルを四角で描く。
      const s = p.radiusPx;
      ctx.beginPath();
      ctx.rect(x - s, y - s, s * 2, s * 2);
      ctx.fillStyle = p.fill;
      ctx.fill();
      ctx.lineWidth = p.strokeWidthPx;
      ctx.strokeStyle = p.stroke;
      ctx.stroke();
      this.drawHandleRing(p, x, y);
      return;
    }
    // 点情報の頂点だけ、点の印と大きさに合わせる。ほかの頂点は従来の円。
    if (p.pointIcon === POINT_ICON.DoubleCircle) {
      drawDoublePointMarker(ctx, x, y, p.radiusPx, p.fill);
      ctx.beginPath();
      tracePointMarker(ctx, x, y, p.radiusPx, p.pointIcon);
    } else {
      ctx.beginPath();
      tracePointMarker(ctx, x, y, p.radiusPx, p.pointIcon);
      ctx.fillStyle = p.fill;
      ctx.fill();
    }
    ctx.lineWidth = p.strokeWidthPx;
    ctx.strokeStyle = p.stroke;
    ctx.stroke();
    this.drawHandleRing(p, x, y);
  }

  /**
   * 描画済みのハンドルと同心で、その外側に FR-82 の選択リングを線だけで描く。
   * ハンドル自身の輪郭線より上に強調表示を重ねるため、最後に描画する。
   * 塗りつぶしを行わないため、ハンドルの `fill` が示す FR-30 の共有頂点の色が下にそのまま見える。
   * これにより共有状態と選択状態を同時に判読できる。リングの半径と線幅は CSS ピクセル単位の画面固定
   * サイズであり、ズーム倍率を掛けない（FR-17）。
   */
  private drawHandleRing(p: HandlePrimitive, x: number, y: number): void {
    const ring = p.ring;
    if (ring === undefined) return;
    const ctx = this.ctx;
    ctx.beginPath();
    tracePointMarker(ctx, x, y, ring.radiusPx, p.pointIcon);
    ctx.lineWidth = ring.widthPx;
    ctx.strokeStyle = ring.stroke;
    ctx.stroke();
  }

  private drawLine(p: LinePrimitive, lonOffset: number): void {
    if (p.points.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath();
    this.tracePath(ctx, p.points, lonOffset);
    ctx.lineWidth = p.widthPx; // 画面上の固定サイズ（FR-17）。
    ctx.strokeStyle = p.stroke;
    // FR-82 点線アウトライン。任意で破線を指定できる。この線を描画する間だけ適用し、
    // 直後に実線へ戻す。ラベルの `lineJoin` や `textAlign` の復元と同じ扱いである。
    // 破線設定が残ると、次のポリゴン境界や次フレームの線まで意図せず破線になる。
    // 後続の呼び出しは `lineWidth` と `strokeStyle` を毎回設定するが、破線は設定しないためである。
    // `dashPx` を省略した場合は破線状態に一切触れないため、既存の線の描画結果は完全に同じになる。
    if (p.dashPx !== undefined) ctx.setLineDash([...p.dashPx]);
    ctx.stroke();
    if (p.dashPx !== undefined) ctx.setLineDash([]);
  }

  private drawGridLine(p: GridLinePrimitive, lonOffset: number): void {
    if (p.points.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath();
    this.tracePath(ctx, p.points, lonOffset);
    ctx.lineWidth = p.widthPx; // 画面上の固定サイズ（FR-17）。
    ctx.strokeStyle = p.stroke;
    ctx.stroke();
  }

  private drawPolygon(p: PolygonPrimitive, lonOffset: number): void {
    if (p.ring.length < 3) return;
    const ctx = this.ctx;
    ctx.beginPath();
    this.tracePath(ctx, p.ring, lonOffset);
    ctx.closePath();
    ctx.fillStyle = p.fill;
    ctx.fill();
    if (p.stroke !== undefined && p.strokeWidthPx !== undefined) {
      ctx.lineWidth = p.strokeWidthPx; // 塗りつぶし付きの場合も画面上の固定サイズ（FR-17）。
      ctx.strokeStyle = p.stroke;
      ctx.stroke();
    }
  }

  /**
   * 穴や飛び地を持つ面情報を描画する（FR-20 / FR-21）。すべての部分のリングを 1 つのパスにまとめ、
   * even-odd 規則で塗りつぶす。領土リングは領域を追加し、その内側の穴リングは領域をくり抜いて
   * 透過させ、穴の中の飛び地は再び塗りつぶす。これにより FR-24 の交互の階層を単一の塗り色で表す。
   * リングごとの色分けや接続線は使わない。輪郭線がある場合は、各リングを画面上の固定幅で描く
   * （FR-17）。穴の境界も実際の境界であるため、穴リングも領土リングと同様に輪郭線を描くが、個別に
   * 塗りつぶすことはない。別の塗りスタイルを持たないため、飛び地は本土と同じ色になる（FR-101）。
   */
  private drawShape(
    ctx: CanvasRenderingContext2D,
    p: PolygonShapePrimitive,
    lonOffset: number,
  ): void {
    let any = false;
    ctx.beginPath();
    for (const piece of p.pieces) {
      for (const ring of piece) {
        if (ring.length < 3) continue;
        this.tracePath(ctx, ring, lonOffset);
        ctx.closePath();
        any = true;
      }
    }
    if (!any) return;
    ctx.fillStyle = p.fill;
    // even-odd 規則により、入れ子の深さが奇数の穴は透過し、偶数の飛び地は再び塗られる（FR-21）。
    ctx.fill('evenodd');
    this.strokeShape(ctx, p);
  }

  /** 今のパスに面の枠線を引く。下に敷く線があれば先に引く。線幅は画面上の固定サイズ（FR-17）。 */
  private strokeShape(ctx: CanvasRenderingContext2D, p: PolygonShapePrimitive): void {
    if (p.stroke === undefined || p.strokeWidthPx === undefined) return;
    if (p.strokeHalo !== undefined) {
      ctx.lineWidth = p.strokeHalo.widthPx;
      ctx.strokeStyle = p.strokeHalo.color;
      ctx.stroke();
    }
    ctx.lineWidth = p.strokeWidthPx;
    ctx.strokeStyle = p.stroke;
    ctx.stroke();
  }

  /**
   * 世界を一周する輪郭を持つ面を描く（{@link WorldShapeOutline}）。画面に掛かるすべての周を 1 つの
   * パスにまとめて 1 度だけ塗る。海岸線の両端は画面の外にあるので、帯をふさぐ縦の辺は画面に入らない。枠線は
   * 塗りとは別のパスで、海岸線と閉じた輪にだけ引く。
   */
  private drawWorldShape(
    ctx: CanvasRenderingContext2D,
    p: PolygonShapePrimitive,
    { bands, rings, lines }: WorldShapeOutline,
  ): void {
    const turnsOf = (points: readonly WorldPoint[]): number[] =>
      pointsTurns(points, p, this.camera, this.viewport);
    const coastOf = (points: readonly WorldPoint[]): WorldPoint[] =>
      turnsOf(points)
        .sort((a, b) => a - b)
        .flatMap((turn, i) =>
          (i === 0 ? points : points.slice(1)).map(({ lon, lat }) => ({ lon: lon + turn * LONGITUDE_PERIOD, lat })),
        );
    const coasts: WorldPoint[][] = [];
    ctx.beginPath();
    for (const { coast, to, unlined } of bands) {
      const near = coastOf(coast);
      if (unlined !== true) coasts.push(near);
      let far: WorldPoint[];
      if (typeof to === 'number') far = [near[0]!, near[near.length - 1]!].map(({ lon }) => ({ lon, lat: to }));
      else {
        far = coastOf(to);
        coasts.push(far);
      }
      this.tracePath(ctx, [...near, ...[...far].reverse()], 0);
      ctx.closePath();
    }
    for (const ring of rings) {
      for (const turn of turnsOf(ring)) {
        this.tracePath(ctx, ring, turn * LONGITUDE_PERIOD);
        ctx.closePath();
      }
    }
    ctx.fillStyle = p.fill;
    ctx.fill('evenodd');
    if (p.stroke === undefined || p.strokeWidthPx === undefined) return;
    ctx.beginPath();
    for (const coast of coasts) this.tracePath(ctx, coast, 0);
    for (const { points, closed } of lines) {
      for (const turn of turnsOf(points)) {
        this.tracePath(ctx, points, turn * LONGITUDE_PERIOD);
        if (closed) ctx.closePath();
      }
    }
    this.strokeShape(ctx, p);
  }

  // パンやズームのたびに同じ名前を測り直さない。測るのは画面に描く名前だけ。
  private readonly measuredLabels = new Map<string, MeasuredLabel>();
  readonly measureLabel: MeasureLabel = (text, fontPx) => {
    const key = `${fontPx}:${text}`;
    const known = this.measuredLabels.get(key);
    if (known !== undefined) return known;
    const ctx = this.ctx;
    ctx.font = labelFont(fontPx);
    const measure = typeof ctx.measureText === 'function' ? (s: string) => ctx.measureText(s).width : undefined;
    const measured = measureFixedLabel(text, fontPx, measure);
    if (this.measuredLabels.size >= MAX_MEASURED_LABELS) this.measuredLabels.clear();
    this.measuredLabels.set(key, measured);
    return measured;
  };

  private drawLabel(p: LabelPrimitive, lonOffset: number): void {
    const anchor = this.project(p.at, lonOffset);
    // V1 判読性。画面座標での位置ずらしは投影後に適用し、ズーム倍率を掛けない（`fontPx` と同じく
    // FR-17 に従う）。縁取りと文字本体の配置をそろえ、輪郭が文字の下からずれないようにする。
    const x = anchor.x + (p.offsetPx?.x ?? 0);
    const y = anchor.y + (p.offsetPx?.y ?? 0);
    const ctx = this.ctx;
    // `fontPx` は画面上の固定サイズ（FR-17）である。フォントは CSS ピクセルで指定し、
    // ズーム倍率を掛けない。
    ctx.font = labelFont(p.fontPx);
    // V1 判読性。Canvas の既定値に暗黙で依存せず、テキストの基準位置を明示的に設定する。経線の下に
    // 中央揃えで置くラベルや、緯線から持ち上げるラベルでは、`align` や `baseline` の指定が
    // 必要になる。未指定時は Canvas の既定値を使うため、既存のラベルは従来どおり描画される。
    ctx.textAlign = p.align ?? DEFAULT_TEXT_ALIGN;
    ctx.textBaseline = p.baseline ?? DEFAULT_TEXT_BASELINE;
    const lines = p.wrapped?.lines ?? [p.text];
    const pitch = p.wrapped?.pitchPx ?? 0;
    const top = y - pitch / 2;
    // HB3-26。背景と同じ色の上でも文字が読めるよう、対照色の縁取りを先に描いてから本体を重ねる。
    // 角が尖らないよう丸い結合（`round`）を使う。
    if (p.halo !== undefined) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, p.fontPx / 5);
      ctx.strokeStyle = p.halo;
      lines.forEach((line, i) => ctx.strokeText(line, x, top + i * pitch, MAX_LABEL_WIDTH_PX));
      // HB3-26 レビュー修正。縁取りで設定した `'round'` が後続の線や次フレームのポリゴン境界・
      // 経緯線に影響しないよう、既定の `'miter'` に戻す。このレンダラーは各描画で `lineWidth` と
      // `strokeStyle` は設定するが、`lineJoin` は設定しないためである。
      ctx.lineJoin = 'miter';
    }
    ctx.fillStyle = p.fill;
    lines.forEach((line, i) => ctx.fillText(line, x, top + i * pitch, MAX_LABEL_WIDTH_PX));
    // Canvas のテキスト既定値を復元する（直前の `lineJoin` 復元と同じ扱い）。指定された `align` や
    // `baseline` が次のラベルや次フレームへ残ると、既定値に依存するすべてのラベルの配置が意図せず
    // 変わってしまう。
    ctx.textAlign = DEFAULT_TEXT_ALIGN;
    ctx.textBaseline = DEFAULT_TEXT_BASELINE;
  }

  private drawPlacedName(p: PlacedNamePrimitive, lonOffset: number): void {
    const { x, y } = this.project(p.at ?? p.name.at, lonOffset);
    const { left, right, top, bottom } = p.name.extent;
    if (x + right * p.fontPx < 0 || x + left * p.fontPx > this.viewport.widthCss) return;
    if (y + bottom * p.fontPx < 0 || y + top * p.fontPx > this.viewport.heightCss) return;
    this.nameSprites.draw(this.ctx, p, x, y, pixelRatio(this.viewport));
  }

  private drawBaseMap(p: BaseMapPrimitive, lonOffset: number): void {
    const ctx = this.ctx;
    const nw = this.project({ lon: p.lonWest, lat: p.latNorth }, lonOffset);
    const se = this.project({ lon: p.lonEast, lat: p.latSouth }, lonOffset);
    const w = se.x - nw.x;
    const h = se.y - nw.y;
    ctx.drawImage(p.image, nw.x, nw.y, w, h);
  }

  private tracePath(
    ctx: CanvasRenderingContext2D,
    points: readonly WorldPoint[],
    lonOffset: number,
  ): void {
    let started = false;
    for (const pt of points) {
      const { x, y } = this.project(pt, lonOffset);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
  }
}

/** 描く列の中で最初に続いて並ぶ面（確定した地物の面。重ね順を変えずに 1 枚の層にできる）。 */
function shapeRun(primitives: readonly DrawPrimitive[]): {
  readonly start: number;
  readonly items: readonly PolygonShapePrimitive[];
} {
  const start = primitives.findIndex((p) => p.kind === 'shape');
  const items: PolygonShapePrimitive[] = [];
  if (start < 0) return { start, items };
  for (let i = start; i < primitives.length; i += 1) {
    const p = primitives[i]!;
    if (p.kind !== 'shape') break;
    items.push(p);
  }
  return { start, items };
}

/**
 * 描画要素を日付変更線の周回ループで複製するかどうかを判定する（FR-07）。明示的に `wrap` を
 * オフにできるのは経緯線とラベルだけである。これらは grid-layer によって連続した
 * 表示領域全体にすでに並べて作成される場合があるためである。それ以外の描画要素はすべて周回させる。
 * 既定値は `true`（周回する）とし、フラグを省略した場合も並べて描画する元の動作を維持する。欠落した
 * フラグは暗黙にスキップせず、明示的な既定値で扱う（教訓 5.18）。
 */
function primitiveWraps(primitive: DrawPrimitive): boolean {
  if (primitive.kind === 'gridline' || primitive.kind === 'label') {
    return primitive.wrap ?? true;
  }
  return true;
}

/**
 * 周回対象の描画要素の内容が占める連続した経度の範囲 `[min, max]` を返す。
 * 空のジオメトリなど位置の範囲を持たない場合は `undefined` を返す。
 * 連続した経度が何周分ずれていても、画面上のすべての複製を正確に描画するための ±360° の周回
 * オフセットを選ぶために使う（HB-14）。
 *
 * 点情報は単一の基準点であるため `min === max` になる。ラベルは基準点に加えて現在のズーム倍率での
 * 文字列の幅を含む。これにより、基準点が画面端のすぐ外にある名前も端に表示される。
 * 線情報とポリゴンは頂点の範囲、ベースマップは指定された経度の両端を返す。
 * 面の周回オフセットは `shape-layer` の `shapeTurns` で求める。
 * 頂点配列が空の場合は `undefined` を返し、呼び出し側が元の位置の周回を代わりの値として使う。
 * データが無い場合に例外で落とさず、欠落として扱う（教訓 5.18）。
 */
function primitiveLonSpan(
  p: Exclude<DrawPrimitive, PolygonShapePrimitive>,
  zoom: number,
): { min: number; max: number } | undefined {
  switch (p.kind) {
    case 'point': {
      const margin = screenMarginDegrees(p.radiusPx, zoom);
      return { min: p.at.lon - margin, max: p.at.lon + margin };
    }
    case 'handle': {
      const reach = Math.max(p.radiusPx + p.strokeWidthPx / 2,
        p.ring === undefined ? 0 : p.ring.radiusPx + p.ring.widthPx / 2);
      const margin = screenMarginDegrees(reach, zoom);
      return { min: p.at.lon - margin, max: p.at.lon + margin };
    }
    case 'label': {
      const { left, right } = labelExtentPx(p);
      return { min: p.at.lon + left / zoom, max: p.at.lon + right / zoom };
    }
    case 'placedName': {
      const { extent } = p.name;
      const at = p.at ?? p.name.at;
      return { min: at.lon + (extent.left * p.fontPx) / zoom, max: at.lon + (extent.right * p.fontPx) / zoom };
    }
    case 'line':
    case 'gridline': {
      const span = lonSpanOfPoints(p.points);
      if (span === undefined) return undefined;
      // 折れ線の miter 接続は線幅の半分より外に出うる。2 点の場合は線自体の両側の幅だけ。
      // Canvas の既定 miterLimit=10 の上界を用いて安全側に候補を残す。
      const margin = screenMarginDegrees(p.widthPx / 2 * (p.points.length > 2 ? 10 : 1), zoom);
      return { min: span.min - margin, max: span.max + margin };
    }
    case 'polygon':
      return lonSpanOfPoints(p.ring);
    case 'basemap':
      return { min: Math.min(p.lonWest, p.lonEast), max: Math.max(p.lonWest, p.lonEast) };
    default:
      return assertNeverPrimitiveSpan(p);
  }
}

function screenMarginDegrees(pixels: number, zoom: number): number {
  return Number.isFinite(zoom) && zoom > 0 ? pixels / zoom : 0;
}

// 経度範囲のキャッシュ（bughunt3 #low: `drawBatch` ごとの再計算を解消）。
// `drawBatch` はパンやズームのたびに毎フレーム実行され、`primitiveLonSpan` はキャッシュが無ければ、
// 頂点配列を持つ描画要素の全頂点を毎回走査する。しかし描画要素のジオメトリは、
// カメラの移動では変わらず、ドメインデータ・選択時刻・LOD の変更時に再構築されるまで不変である。
// 経度範囲は頂点配列に対する純粋関数なので、配列参照をキーにしてキャッシュする。
// フレーム間で同じ `points` 配列を使い回せばキャッシュに当たり、再構築で新しい配列になれば 1 回だけ
// 再計算する。`WeakMap` を使うため、次の再構築で破棄された描画要素のキャッシュも GC で回収され、
// 肥大化しない。空配列を表す `undefined` も有効なキャッシュ値であり、`.has` で有無を判別する。
const lonSpanCache = new WeakMap<
  readonly WorldPoint[],
  { min: number; max: number } | undefined
>();

/** 頂点配列の経度範囲を返す。空の場合は `undefined` を返す。 */
function lonSpanOfPoints(
  points: readonly WorldPoint[],
): { min: number; max: number } | undefined {
  if (lonSpanCache.has(points)) return lonSpanCache.get(points);
  const span = computeLonSpanOfPoints(points);
  lonSpanCache.set(points, span);
  return span;
}

function computeLonSpanOfPoints(
  points: readonly WorldPoint[],
): { min: number; max: number } | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (const pt of points) {
    if (pt.lon < min) min = pt.lon;
    if (pt.lon > max) max = pt.lon;
  }
  return min === Infinity ? undefined : { min, max };
}

/** 描画要素のユニオン型に対するコンパイル時の網羅性検査である。 */
function assertNeverPrimitive(value: never): void {
  throw new Error(`Canvas2DMapRenderer: unhandled primitive ${JSON.stringify(value)}`);
}

/** {@link primitiveLonSpan} 用の網羅性検査である。 */
function assertNeverPrimitiveSpan(value: never): undefined {
  throw new Error(`Canvas2DMapRenderer: unhandled primitive span ${JSON.stringify(value)}`);
}
