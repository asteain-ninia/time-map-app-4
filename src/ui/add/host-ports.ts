// 地図の描画をまとめる。キャンバスを作り、背景地図・地物・ツールの図形を重ねて描く。ツールには、
// 座標の変換や描画の関数を渡す。

import { Canvas2DMapRenderer } from '../../render/canvas2d-renderer';
import type { DrawPrimitive } from '../../render/map-renderer';
import type { Camera, Viewport, ZoomRange } from '../../render/camera';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { GridStyle } from '../../render/grid-layer';
import type { EvaluatedArea, EvaluatedFeature, LabelThresholds } from '../../render/feature-layer';
import { NameRelocationSession } from '../../render/name-pan-seat';
import { NamePlanner, type NameRequest } from '../../render/name-planner';
import { NameReselector } from '../../render/name-reselect';
import { initialCamera } from '../../render/vtransform';
import { createHostBaseMap, type BaseMapInput, type DecodeBaseMapImage, type LoadPresetBaseMapImage } from './host-base-map';
import { composeFrameWithCount, type FrameSummary } from './host-frame';

/**
 * 描画内容を取得する関数と、通知を受け取る関数。どちらも描画のたびに読む。設定漏れを型検査で
 * 見つけるため、既定値のあるものと {@link onBaseMapUnusable} のほかは必須にしてある。
 */
export interface CreateAddHostPortsOptions {
  /** いまの年に効いている地物。 */
  readonly committedFeatures: () => readonly EvaluatedFeature[];
  /** 名前を出すかを決める値。 */
  readonly labelThresholds: () => LabelThresholds;
  /** 面の名前を、土地の形に合わせて大きく描くか。 */
  readonly fitNamesToArea: () => boolean;
  /** グリッドの見た目。 */
  readonly gridStyle: () => GridStyle;
  /** グリッドを出すか。 */
  readonly gridVisible: () => boolean;
  /** 表示範囲が変わったら呼ぶ。 */
  readonly onCameraChange: (camera: Camera) => void;
  /** 描くたびに、表示範囲に入った地物の数を渡す。 */
  readonly onVisibleFeatureCount: (count: number) => void;
  /**
   * 選んだ地物の編集の印。編集していなければ空。印の数の上限は、見えている印だけで数えるので、
   * 描くときの表示範囲を渡す。
   */
  readonly editHandles: (view: {
    readonly camera: Camera;
    readonly viewport: Viewport;
  }) => readonly DrawPrimitive[];
  /**
   * 頂点や地物をドラッグしているか。移動中の形状は、ツールの図形ではなく編集の印のレイヤーに
   * 描画するため、別に通知する。
   */
  readonly editPreviewActive: () => boolean;
  /** 描くたびに、描いたものの数を渡す。E2E が読む。 */
  readonly onFrameComposed: (summary: FrameSummary) => void;
  /** 表示する背景地図の材料。 */
  readonly baseMap: () => BaseMapInput;
  /**
   * 利用者の画像が使えず、同梱の地図に替えたことを知らせる。画像ごとに 1 回だけ。
   * 画像が無いときは知らせない。
   */
  readonly onBaseMapUnusable?: (bytes: Uint8Array) => void;
  /** 画像を描ける形に直す処理。省略時は `createImageBitmap` を使う。テストでは、別のものを渡す。 */
  readonly decodeBaseMapImage?: DecodeBaseMapImage;
  /** 同梱の地図を読み込む処理。テストでは、別のものを渡す。 */
  readonly loadPresetBaseMapImage?: LoadPresetBaseMapImage;
}

export interface AddHostPorts {
  /** ポインタの位置を、世界の座標に直す。 */
  screenToWorld(clientX: number, clientY: number): WorldCoordinate;
  /** 追加ツールの図形を描く。 */
  drawAdd(primitives: readonly DrawPrimitive[]): void;
  /** 分割ツールの図形を描く。 */
  drawKnife(primitives: readonly DrawPrimitive[]): void;
  /** 測量線を描く。ほかのツールの図形とは別に持つので、空の配列を渡すまで残る。 */
  drawSurvey(primitives: readonly DrawPrimitive[]): void;
  /** 一覧でチェックした地物の印を描く。空の配列で消える。 */
  drawMarked(primitives: readonly DrawPrimitive[]): void;
  /** 全体を描き直す。 */
  redraw(): void;
  /**
   * 描き直しを頼む関数を差し込む。差し込んだ後は、地図の移動やツールの図形の変化でも、
   * すぐには描かず、1 フレームに 1 回にまとめる。差し込むまでは、すぐに描く。
   *
   * まとめるのは描画だけ。表示範囲は、すぐに変わる。
   */
  setRedrawRequester(request: () => void): void;
  /** いまの拡大率（1 度あたりの CSS ピクセル）。 */
  zoom(): number;
  /** いまの表示範囲と、画面の大きさ。 */
  readCamera(): { readonly camera: Camera; readonly viewport: Viewport };
  /** 表示範囲を変え、描き直しを頼む。変わったことは {@link onCameraChange} で知らせる。 */
  writeCamera(camera: Camera): void;
  /** 拡大率の範囲を変える。 */
  setZoomRange(range: ZoomRange): void;
  /** 実際に効いている拡大率の範囲。世界全体が収まる拡大率を、下限に反映したもの。 */
  effectiveZoomRange(): ZoomRange;
  /** キャンバスを片付ける。 */
  dispose(): void;
}

/** `mount` にキャンバスを置き、描画を始める。2D の描画が使えない環境では、例外を投げる。 */
export function createAddHostPorts(
  mount: HTMLElement,
  options: CreateAddHostPortsOptions,
): AddHostPorts {
  const canvas = mount.ownerDocument.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  mount.appendChild(canvas);

  // 大きさは、キャンバスの矩形から測る。座標の変換と同じ要素を使い、ずれないようにする。
  const initialRect = canvas.getBoundingClientRect();
  const widthCss = initialRect.width || canvas.clientWidth || mount.clientWidth || 0;
  const heightCss = initialRect.height || canvas.clientHeight || mount.clientHeight || 0;
  const dpr = mount.ownerDocument.defaultView?.devicePixelRatio ?? 1;

  const renderer = new Canvas2DMapRenderer(canvas, {
    viewport: { widthCss, heightCss, devicePixelRatio: dpr },
    // 描いている途中に描き直しを頼まれたら、次の機会に回す。
    onUnfinished: () => {
      cancelNameRepaint ??= later(() => {
        cancelNameRepaint = null;
        requestPaint();
      }, 0);
    },
  });
  const later = (run: () => void, delayMs: number): (() => void) => {
    const timer = setTimeout(run, delayMs);
    return () => clearTimeout(timer);
  };
  let cancelNameRepaint: (() => void) | null = null;
  const nameRelocations = new NameRelocationSession();
  let lastNamedFeatures: ReturnType<typeof options.committedFeatures> | undefined;
  const names = new NamePlanner({
    schedule: later,
    now: () => performance.now(),
    onReady: () => requestPaint(),
  });
  const reselected = new NameReselector({
    schedule: later,
    now: () => performance.now(),
    repaint: () => requestPaint(),
    reducedMotion: () =>
      mount.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  });

  let disposed = false;
  const baseMap = createHostBaseMap(mount, renderer, options, () => disposed, () => paintWith(lastOverlay));
  // 最後に受け取ったツールの図形。ほかの理由で描き直すときも、消さずに重ねる。
  let lastOverlay: readonly DrawPrimitive[] = [];
  // 最後に受け取った測量の線。
  let lastSurvey: readonly DrawPrimitive[] = [];
  // 一覧でチェックした地物の印。ツールの図形とは別に持つので、ツールを終えても消えない。
  let lastMarked: readonly DrawPrimitive[] = [];

  const paintWith = (overlay: readonly DrawPrimitive[]): void => {
    lastOverlay = overlay;
    // 背景地図が変わっていれば、用意を始める。
    baseMap.ensureBaseMap();
    // 地物は 1 度だけ取り出し、数えるのも描くのも同じものを使う。
    const committed = options.committedFeatures();
    // 地物が変わったら、記録していた名前の位置を破棄する。地図の移動と拡大では、地物は変わらない。
    if (lastNamedFeatures !== committed) { nameRelocations.clear(); lastNamedFeatures = committed; }
    const camera = renderer.getCamera();
    const viewport = renderer.getViewport();
    const editing = options.editPreviewActive();
    names.beginFrame();
    nameRelocations.beginFrame();
    reselected.beginFrame(camera, viewport);
    const nameRequest = (area: EvaluatedArea): NameRequest => ({
      id: area.id, shape: area.shape, name: area.label, ...(area.world === undefined ? {} : { world: area.world }),
    });
    const { primitives, visibleCount } = composeFrameWithCount({
      baseImage: baseMap.baseImage,
      baseMeta: baseMap.baseMeta,
      committed,
      overlay,
      survey: lastSurvey,
      marked: lastMarked,
      editHandles: options.editHandles({ camera, viewport }),
      camera,
      viewport,
      thresholds: options.labelThresholds(),
      measureLabel: renderer.measureLabel,
      nameRelocations,
      shownAreaNames: (area, whole) => reselected.shown(nameRequest(area), whole),
      placeAreaName: options.fitNamesToArea()
        ? (area, minFontDeg) => names.placementOf(nameRequest(area), minFontDeg)
        : null,
      grid: options.gridStyle(),
      gridEnabled: options.gridVisible(),
    });
    renderer.drawBatch({ primitives });
    // ドラッグしている間は名前の計算を止め、離した後の描画で続ける。
    names.endFrame(editing);
    reselected.endFrame(editing);
    nameRelocations.endFrame();
    // 描いたものを、種類ごとに数える。
    let handle = 0;
    let label = 0;
    let shape = 0;
    let point = 0;
    let line = 0;
    let dashedLine = 0;
    const vertexHandlePositions: { lon: number; lat: number }[] = [];
    for (const p of primitives) {
      switch (p.kind) {
        case 'handle':
          handle += 1;
          // 頂点の印の位置を記録する。
          if (p.handleKind === 'vertex') {
            vertexHandlePositions.push({ lon: p.at.lon, lat: p.at.lat });
          }
          break;
        case 'label':
          label += 1;
          break;
        case 'placedName':
          if (p.leaving !== true) label += 1;
          break;
        case 'shape':
          shape += 1;
          break;
        case 'point':
          point += 1;
          break;
        case 'line':
          line += 1;
          if (p.dashPx !== undefined) dashedLine += 1;
          break;
        default:
          break;
      }
    }
    // ツールの図形があるか、ドラッグしている。
    const editPreview = options.editPreviewActive();
    options.onFrameComposed({
      handle,
      label,
      namesSettled: names.idle && reselected.idle,
      shape,
      point,
      line,
      dashedLine,
      preview: overlay.length,
      hasLivePreview: overlay.length > 0 || editPreview,
      vertexHandlePositions,
    });
    options.onVisibleFeatureCount(visibleCount);
  };

  // 描き直しを頼む関数。既定では、すぐに描く。`setRedrawRequester` で差し替える。
  let requestPaint = (): void => paintWith(lastOverlay);

  /** キャンバスの、いまの大きさを測る。画面の密度は、別のモニタへ移ると変わる。 */
  const measureViewport = (): Viewport => {
    const box = canvas.getBoundingClientRect();
    return {
      widthCss: box.width || canvas.clientWidth || 0,
      heightCss: box.height || canvas.clientHeight || 0,
      devicePixelRatio: mount.ownerDocument.defaultView?.devicePixelRatio ?? 1,
    };
  };

  /** 大きさが変わっていれば、描画の大きさを合わせて描き直す。表示範囲は変えない。 */
  const resyncViewport = (): void => {
    if (disposed) return;
    const next = measureViewport();
    const cur = renderer.getViewport();
    if (
      next.widthCss === cur.widthCss &&
      next.heightCss === cur.heightCss &&
      next.devicePixelRatio === cur.devicePixelRatio
    ) {
      return;
    }
    // 大きさが 0 のまま始まると、拡大率が 0 になり、座標を直せない。初めて大きさが決まったときに、
    // 世界全体が収まる表示範囲にする。ふつうの大きさの変化では、表示範囲を変えない。
    const wasUnmeasured = cur.widthCss <= 0 || cur.heightCss <= 0;
    const nowMeasured = next.widthCss > 0 && next.heightCss > 0;
    const cameraBefore = renderer.getCamera();
    renderer.setViewport(next);
    if (wasUnmeasured && nowMeasured) {
      renderer.setCamera(initialCamera(next));
      options.onCameraChange(renderer.getCamera());
    } else if (renderer.getCamera() !== cameraBefore) {
      // 大きさが変わると、拡大率の下限も変わる。拡大率が変わったら知らせる。
      options.onCameraChange(renderer.getCamera());
    }
    requestPaint();
  };

  // 大きさの変化を監視する。`resize` は、大きさを変えずに画面の密度だけが変わる場合（別のモニタへの
  // 移動）に対応する。
  const view = mount.ownerDocument.defaultView;
  let resizeObserver: ResizeObserver | null = null;
  if (typeof view?.ResizeObserver === 'function') {
    resizeObserver = new view.ResizeObserver(() => resyncViewport());
    resizeObserver.observe(canvas);
  }
  const onWindowResize = (): void => resyncViewport();
  view?.addEventListener('resize', onWindowResize);

  // 最初の描画。
  paintWith([]);
  // 最初の表示範囲を知らせる。
  options.onCameraChange(renderer.getCamera());

  return {
    screenToWorld(clientX, clientY): WorldCoordinate {
      const box = canvas.getBoundingClientRect();
      const world = renderer.screenToWorld({ x: clientX - box.left, y: clientY - box.top });
      return { lon: world.lon, lat: world.lat };
    },
    drawAdd(primitives): void {
      lastOverlay = primitives;
      requestPaint();
    },
    drawKnife(primitives): void {
      lastOverlay = primitives;
      requestPaint();
    },
    drawMarked(primitives): void {
      lastMarked = primitives;
      requestPaint();
    },
    drawSurvey(primitives): void {
      lastSurvey = primitives;
      requestPaint();
    },
    redraw(): void {
      paintWith(lastOverlay);
    },
    setRedrawRequester(request): void {
      requestPaint = request;
    },
    zoom(): number {
      return renderer.getCamera().zoom;
    },
    readCamera(): { readonly camera: Camera; readonly viewport: Viewport } {
      return { camera: renderer.getCamera(), viewport: renderer.getViewport() };
    },
    writeCamera(camera: Camera): void {
      // 表示範囲はすぐに変え、描画だけをまとめる。ポインタが動くたびに呼ばれるためである。
      renderer.setCamera(camera);
      options.onCameraChange(camera);
      requestPaint();
    },
    setZoomRange(range: ZoomRange): void {
      // 拡大率の範囲が変わると、いまの拡大率も変わることがある。変わったときだけ、知らせて描き
      // 直す。
      const before = renderer.getCamera();
      renderer.setZoomRange(range);
      const after = renderer.getCamera();
      if (after.zoom !== before.zoom) {
        options.onCameraChange(after);
        requestPaint();
      }
    },
    effectiveZoomRange(): ZoomRange {
      return renderer.effectiveZoomRange();
    },
    dispose(): void {
      disposed = true;
      names.dispose();
      reselected.dispose();
      cancelNameRepaint?.();
      resizeObserver?.disconnect();
      view?.removeEventListener('resize', onWindowResize);
      canvas.remove();
    },
  };
}
