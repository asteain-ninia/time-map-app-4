// `MapRenderer` の Canvas 2D での実装。`CanvasRenderingContext2D` を扱うのは、このファイルだけ。
// 座標の計算は `vtransform.ts` にある。
//
// - キャンバスの実寸は CSS px × `devicePixelRatio`。倍率は毎フレーム 1 回だけ掛け、あとは全部 CSS
//   px で描く。
// - 周回する描画要素は、画面に入る ±360° の写しごとに 1 回ずつ描く。`wrap` が `false` なら
//   1 回だけ。

import { POINT_ICON } from '../domain/point-appearance';
import { LONGITUDE_PERIOD } from '../domain/geo/seam';

import type { Camera, Viewport, ZoomRange } from './camera';
import { clampZoom, DEFAULT_ZOOM_RANGE } from './camera';
import { labelExtentPx, labelHaloPx, MAX_LABEL_WIDTH_PX, measureFixedLabel, type MeasuredLabel, type MeasureLabel } from './label-extent';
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
 * この描画器が使うキャンバス。単体テストの代用品も渡せるよう、`HTMLCanvasElement` にしない。
 * `width`・`height` は物理 px。
 */
export interface CanvasSurface {
  /** バックバッファの幅（物理ピクセル）。 */
  width: number;
  /** バックバッファの高さ（物理ピクセル）。 */
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | null;
}

/** 面を描いておく下地。ほかの下地へ写せるもの。 */
export type LayerSurface = CanvasSurface & CanvasImageSource;

/**
 * 面の層の描画先を作る。作れなければ null を返す。`onLost` は、描画内容が失われたときに呼ぶ（GPU の
 * 作り直しで、ブラウザがキャンバスを白紙に戻す）。
 */
export type CreateLayer = (onLost: () => void) => LayerSurface | null;

/** 地図のキャンバスと同じ文書にレイヤーを作る。DOM のキャンバスでなければ作れない。 */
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
 * 文字の配置の既定。省略されたときの値と、描いた後に戻す値の両方に使う。違うと、指定した配置が
 * 次のラベルに残る。
 */
const DEFAULT_TEXT_ALIGN: CanvasTextAlign = 'left';
const DEFAULT_TEXT_BASELINE: CanvasTextBaseline = 'alphabetic';

/** 寸法を保持するラベル数の上限。1 画面のラベル数より十分に多くし、測り直しを防ぐ。 */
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
   * 直前のフレームの面。`origin` は、層に描画してあれば全体を描いたときのカメラ、
   * 直接描画していればそのフレームのカメラである。
   */
  private lastShapes: { frame: ShapeFrame; origin: Camera; inLayer: boolean } | null = null;

  constructor(
    surface: CanvasSurface,
    initial?: {
      camera?: Camera;
      viewport?: Viewport;
      /** 面の層の下地を作成する関数。テスト時に差し替える。 */
      createLayer?: CreateLayer;
      /** ラベルを 1 フレームで描き切れず、再描画が必要なときに呼ぶ。`drawBatch` の中で呼ぶ。 */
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

  setCamera(camera: Camera): void {
    this.camera = camera;
  }

  getCamera(): Camera {
    return this.camera;
  }

  setViewport(viewport: Viewport): void {
    this.viewport = viewport;
    this.applyBackingBufferSize();
    // 表示領域が変わると、ズームの下限（全体表示の倍率）も動く。今の倍率を新しい範囲に収めないと、
    // 縮小の操作で拡大してしまう。値が変わったときだけ差し替える（呼び出し側が `getCamera()` の
    // 参照の違いで描き直しを決める）。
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
    // 設定の変更を、すぐ現在の倍率に適用する。範囲はホイール操作と同じで、値が変わったときだけ差し
    // 替える。
    const clamped = clampZoom(this.camera.zoom, this.effectiveZoomRange());
    if (clamped !== this.camera.zoom) {
      this.camera = { ...this.camera, zoom: clamped };
    }
  }

  /** キャンバスの実寸を物理 px にする。 */
  private applyBackingBufferSize(): void {
    const { width, height } = backingSize(this.viewport);
    this.surface.width = width;
    this.surface.height = height;
  }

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
   * ズームの範囲。全体表示の倍率が設定の下限より小さければ、下限をそこまで下げる。
   *
   * 起動のときは全体表示なので、狭い画面では倍率が設定の下限より小さい。下限をそのまま使うと、
   * 縮小の操作で拡大してしまう。表示領域がまだ測れていなければ、設定のまま。
   */
  effectiveZoomRange(): ZoomRange {
    const fit = fitWorldZoom(this.viewport);
    if (!Number.isFinite(fit) || fit <= 0 || fit >= this.zoomRange.minZoom) {
      return this.zoomRange;
    }
    return { minZoom: fit, maxZoom: this.zoomRange.maxZoom };
  }

  drawBatch(batch: RenderBatch): void {
    const { ctx } = this;
    const dpr = pixelRatio(this.viewport);

    // `devicePixelRatio` の倍率を掛ける。これより後は、全部 CSS px。
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.viewport.widthCss, this.viewport.heightCss);

    // 描画要素ごとに、画面に入る写しを描く。`wrap` が `false` のもの（経緯線など）は、
    // もう画面全体に並べてあるので 1 回だけ。重ねると、半透明の色が濃くなる。
    //
    // 写しの範囲は、要素自身の経度の範囲から求める。地物の経度は [-180, 180) に収まらないので、
    // その範囲を前提にすると、拡大したときに消える地物が出る。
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
   * 面を、直前のフレームの絵を使い回して層に用意する。使い回せなければ null（直接描く）。
   *
   * 使い回せると分かった最初のフレームで層に全部描き、次からは、ずらして端の帯だけを描き足す。
   * 面が変わり続けるフレーム（拡大縮小など）では、層へ描かない。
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
        return assertNeverPrimitive(primitive);
    }
  }

  /** 経度を ±360° ずらした世界座標を、画面の座標にする。 */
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
    // `radiusPx` は画面上の固定サイズであり、ズーム倍率を掛けない。
    if (p.icon === POINT_ICON.DoubleCircle) {
      drawDoublePointMarker(ctx, x, y, p.radiusPx, p.fill);
      return;
    }
    tracePointMarker(ctx, x, y, p.radiusPx, p.icon);
    ctx.fillStyle = p.fill;
    ctx.fill();
  }

  /**
   * 編集ハンドルを、画面上の決まった大きさで描く。頂点は円、辺の中点は四角。
   * 下の塗りに埋もれないよう、輪郭を付ける。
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
    // 点情報の頂点は、点の印と大きさに合わせる。ほかは円。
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
   * 選んだ頂点の輪を、ハンドルの外側に線だけで描く。塗ると、共有頂点を示すハンドルの色が
   * 見えなくなる。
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
    ctx.lineWidth = p.widthPx; // 画面上の固定サイズ。
    ctx.strokeStyle = p.stroke;
    // 破線は、この線だけに効かせ、すぐ実線へ戻す。ほかの描画は破線の設定を書き直さないので、
    // 残すと、次の境界まで破線になる。
    if (p.dashPx !== undefined) ctx.setLineDash([...p.dashPx]);
    ctx.stroke();
    if (p.dashPx !== undefined) ctx.setLineDash([]);
  }

  private drawGridLine(p: GridLinePrimitive, lonOffset: number): void {
    if (p.points.length < 2) return;
    const ctx = this.ctx;
    ctx.beginPath();
    this.tracePath(ctx, p.points, lonOffset);
    ctx.lineWidth = p.widthPx; // 画面上の固定サイズ。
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
      ctx.lineWidth = p.strokeWidthPx; // 塗りつぶし付きの場合も画面上の固定サイズ。
      ctx.strokeStyle = p.stroke;
      ctx.stroke();
    }
  }

  /**
   * 穴や飛び地のある面を描く。全部の輪を 1 つのパスにして even-odd で塗るので、穴は透け、
   * 穴の中の飛び地は塗られる。枠線は、穴の輪にも引く。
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
    ctx.fill('evenodd');
    this.strokeShape(ctx, p);
  }

  /** 今のパスに面の枠線を引く。下に敷く線があれば先に引く。 */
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
   * 世界を一周する輪郭を持つ面を描く（{@link WorldShapeOutline}）。画面にかかるすべての周回を 1
   * つのパスにまとめ、1 度だけ塗る。海岸線の両端は画面の外にあるため、帯をふさぐ縦の辺は画面に
   * 入らない。枠線は塗りとは別のパスで、海岸線と閉じた輪にだけ引く。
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

  // パンやズームのたびに同じラベルを測り直さない。測るのは画面に描くラベルだけ。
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
    // ずらす量は画面上の px。縁取りと文字の両方に効かせる。
    const x = anchor.x + (p.offsetPx?.x ?? 0);
    const y = anchor.y + (p.offsetPx?.y ?? 0);
    const ctx = this.ctx;
    ctx.font = labelFont(p.fontPx);
    ctx.textAlign = p.align ?? DEFAULT_TEXT_ALIGN;
    ctx.textBaseline = p.baseline ?? DEFAULT_TEXT_BASELINE;
    const lines = p.wrapped?.lines ?? [p.text];
    const pitch = p.wrapped?.pitchPx ?? 0;
    const top = y - pitch / 2;
    // 背景と同じ色でも読めるよう、縁取りを先に描く。角が尖らないよう `round` でつなぐ。
    if (p.halo !== undefined) {
      ctx.lineJoin = 'round';
      ctx.lineWidth = labelHaloPx(p.fontPx);
      ctx.strokeStyle = p.halo;
      lines.forEach((line, i) => ctx.strokeText(line, x, top + i * pitch, MAX_LABEL_WIDTH_PX));
      // ほかの描画は `lineJoin` を書き直さないので、既定に戻す。
      ctx.lineJoin = 'miter';
    }
    ctx.fillStyle = p.fill;
    lines.forEach((line, i) => ctx.fillText(line, x, top + i * pitch, MAX_LABEL_WIDTH_PX));
    // 配置の指定が次のラベルに残らないよう、既定に戻す。
    ctx.textAlign = DEFAULT_TEXT_ALIGN;
    ctx.textBaseline = DEFAULT_TEXT_BASELINE;
  }

  private drawPlacedName(p: PlacedNamePrimitive, lonOffset: number): void {
    const { x, y } = this.project(p.name.at, lonOffset);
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

/** 描画する要素列の中で先頭から連続する面（確定した地物の面。重ね順を変えずに 1 枚のレイヤーにまとめられる）。 */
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
 * 周回の写しを描くか。経緯線とラベルだけは、画面全体に並べて作ることがあるので `wrap` で
 * 止められる。省略すると写す。
 */
function primitiveWraps(primitive: DrawPrimitive): boolean {
  if (primitive.kind === 'gridline' || primitive.kind === 'label') {
    return primitive.wrap ?? true;
  }
  return true;
}

/**
 * 描画要素の経度の範囲 `[min, max]`。写しをいくつ描くかを決めるために使う。形が空なら
 * `undefined`。
 *
 * ラベルは、今の倍率での文字の幅を含める。基準の点が画面のすぐ外にある名前も、
 * 端に見えるようにするため。面は `shape-layer.ts` の `shapeTurns` が求める。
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
      const { at } = p.name;
      return { min: at.lon + (extent.left * p.fontPx) / zoom, max: at.lon + (extent.right * p.fontPx) / zoom };
    }
    case 'line':
    case 'gridline': {
      const span = lonSpanOfPoints(p.points);
      if (span === undefined) return undefined;
      // 折れ線の角は、線の幅の半分より外へ出る。Canvas の `miterLimit` の既定（10）を上限に使う。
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

// 頂点の配列ごとの経度範囲のキャッシュ。`drawBatch` は毎フレーム動くが、配列はデータか LOD が
// 変わるまで同じものが使われる。空配列の `undefined` も保持するため、`.has` で確認する。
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

function assertNeverPrimitiveSpan(value: never): undefined {
  throw new Error(`Canvas2DMapRenderer: unhandled primitive span ${JSON.stringify(value)}`);
}
