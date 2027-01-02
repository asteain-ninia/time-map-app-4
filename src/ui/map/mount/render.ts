// 地図の描画。描くたびにストアから読み、状態は持たない。カメラは `ports.writeCamera` だけで書く。

import type { MutableRefObject } from 'react';

import { EDIT_TOOL } from '../../../domain/editing/drag-session';
import { createAddHostPorts, type AddHostPorts } from '../../add/host-ports';
import { isFilterInert } from '../../discovery/index';
import { toolShowsVertexHandles } from '../../shell/tools';
import { EDIT_MODE } from '../../state/session';
import {
  buildActiveFeatureHandlePrimitives,
  buildFeatureMovePreviewPrimitives,
} from '../active-feature-handles';
import { buildCommittedFeatures, clearCommittedFeaturesCache } from '../committed-features';
import { clearDisplayResolutionCache, resolveDisplayFor } from '../display-resolution-cache';
import {
  allFeaturesBoundsAt,
  featureBoundsAt,
  type AllFeaturesBoundsOptions,
} from '../feature-bounds';
import { clearFilteredDisplayCache, isFeatureVisibleUnderFilter } from '../filtered-display';
import { keyboardZoomCamera, type ZoomDirection } from '../keyboard-zoom';
import { createRedrawScheduler } from '../redraw-scheduler';
import { redrawWatch, redrawWatchChanged } from '../redraw-watch';
import { withRubberBandLayer } from '../rubber-band';
import { withSlideHighlightLayer } from '../slide-highlight';
import { withCandidateHoverLayer } from '../candidate-hover';
import { cameraForBounds, cameraForFit } from '../../../render';
import type { Camera as RenderCamera, ZoomRange } from '../../../render/camera';
import { DEFAULT_LABEL_THRESHOLDS } from '../../../render/feature-layer';
import { DEFAULT_GRID_STYLE, type GridStyle } from '../../../render/grid-layer';
import { coerceGridSpacing } from '../../../domain/basemap/index';
import type { FeatureId } from '../../../domain/ids';
import type { E2EFrameSummary } from './observation';
import { displayedBaseMapInput, type BasemapStaging } from '../../file-ops/basemap-staging';
import type { MountStore, MountTransients } from './shared';

export interface MountRenderOptions {
  /** 地図の canvas を置く div。 */
  readonly el: HTMLDivElement;
  readonly store: MountStore;
  /** コンポーネント間で共有する可変の参照（編集プレビューと、保留中の再描画を直ちに描画する関数）。 */
  readonly transients: MountTransients;
  /** 有効なレンダラを格納する参照。 */
  readonly rendererRef: MutableRefObject<AddHostPorts | null>;
  /** マウント前に渡されたズーム範囲。 */
  readonly zoomRangeRef: MutableRefObject<ZoomRange | null>;
  /** S7 ベースマップ（出界図）: 読み込んだ下地画像のバイト列。 */
  readonly baseMapImageRef: MutableRefObject<Uint8Array>;
  /** 設定で選び、［保存］を待っている背景画像。ある間はそれを描く。 */
  readonly basemapStaging: Pick<BasemapStaging, 'peek' | 'subscribe' | 'reportUnusable'>;
  /** 地物に視点を合わせる関数の置き場。 */
  readonly fitCameraToFeatureRef: MutableRefObject<((featureId: FeatureId) => boolean) | null>;
  /** 全体表示関数を格納する参照。 */
  readonly fitCameraToAllRef: MutableRefObject<(() => void) | null>;
  /** 拡大・縮小関数を格納する参照。 */
  readonly zoomMapRef: MutableRefObject<((direction: ZoomDirection) => void) | null>;
  /** 拡大・縮小の前に呼ぶ関数。変える前の倍率と、上限・下限を渡す。 */
  readonly zoomCommandNoticeRef?: MutableRefObject<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >;
  /** HB-1 観測フックへカメラの状態を反映する関数。 */
  readonly publishCameraHooks: (camera: RenderCamera) => void;
  /** HB-14 観測フックへ可視地物数を反映する関数。 */
  readonly publishVisibleCountHook: (count: number) => void;
  /** フレームの内訳を観測へ渡す関数。 */
  readonly publishFrameHook: (summary: E2EFrameSummary) => void;
}

export interface MountRender {
  /** 有効なレンダラホスト。カメラの唯一の読み書き経路でもある。 */
  readonly ports: AddHostPorts;
  /**
   * 再描画を始める。入力のリスナーとモードの購読を登録した後に呼ぶ。先に呼ぶと、
   * 購読の順が変わる。
   */
  readonly startRedrawScheduling: () => void;
  /** 終了処理。購読解除、スケジューラ破棄、ホスト破棄、遅延接続の解除の順に行う。 */
  readonly dispose: () => void;
}

/** レンダラホストを作成し、描画内容を返す getter とカメラ操作を接続する。 */
export function createMountRender(options: MountRenderOptions): MountRender {
  const {
    el,
    store,
    transients,
    rendererRef,
    zoomRangeRef,
    baseMapImageRef,
    basemapStaging,
    fitCameraToFeatureRef,
    fitCameraToAllRef,
    zoomMapRef,
    zoomCommandNoticeRef,
    publishCameraHooks,
    publishVisibleCountHook,
    publishFrameHook,
  } = options;

  // 確定済みの地物。描くたびに読む。
  const ports = createAddHostPorts(el, {
    committedFeatures: () => {
      const s = store.getState();
      return buildCommittedFeatures(
        s.domain,
        s.currentTime,
        s.activeFeature,
        s.displayControl,
        s.filter,
      );
    },
    // 面のラベルの基準は設定から読む。点と線の基準は設定にないので、既定値を使う。
    labelThresholds: () => ({
      ...DEFAULT_LABEL_THRESHOLDS,
      areaMinOccupancy:
        store.getState().projectSettings.areaLabelOccupancyThreshold,
    }),
    fitNamesToArea: () => store.getState().appSettings.fitNamesToArea,
    // グリッドの間隔・色・不透明度は設定から読み、残りは既定値を使う。間隔は許可された値に
    // 補正する。
    gridStyle: (): GridStyle => {
      const ps = store.getState().projectSettings;
      return {
        ...DEFAULT_GRID_STYLE,
        spacing: coerceGridSpacing(ps.gridSpacingDeg),
        color: ps.gridColor,
        opacity: ps.gridOpacity,
        emphasisColor: ps.gridEmphasisColor,
        emphasisOpacity: ps.gridEmphasisOpacity,
        // 表示の設定で外せる、赤道・0 度・180 度の強調。
        emphasizeSpecialLines: store.getState().gridEmphasisVisible,
      };
    },
    gridVisible: (): boolean => {
      // ツールバーの表示切替（セッション限り）があればそれ、無ければプロジェクト設定。
      const s = store.getState();
      return s.gridVisibleOverride ?? s.projectSettings.gridVisible;
    },
    // カメラの変更を、ストアと観測へ渡す。
    onCameraChange: (camera) => publishCameraHooks(camera),
    // HB-14 観測フック。このフレームのクリップ後に残った確定済み地物の数。
    onVisibleFeatureCount: (count) => publishVisibleCountHook(count),
    // 選んでいる地物の頂点の印。形は描画と同じものを使う。
    //
    // `view` を渡すと、見えている頂点だけを数える。頂点の多い地物でも、拡大すれば編集できる。
    // 矩形選択の枠と、候補の一覧で指した頂点の囲みも、この層に描く。
    editHandles: withCandidateHoverLayer(() => transients.candidateHover, withRubberBandLayer(() => transients.rubberBand, withSlideHighlightLayer(() => transients.liveEditSession, (view) => {
      const s = store.getState();
      // 閲覧のみのときは、ハンドルを出さない（編集できない）。
      if (s.mode === EDIT_MODE.View) return [];
      // 頂点を扱うツールだけが、ハンドルを表示する。［動かす］は表示しないが、ドラッグ中の
      // 輪郭はここで描く。
      if (!toolShowsVertexHandles(s.activeTool)) {
        return buildFeatureMovePreviewPrimitives(
          s.domain,
          s.currentTime,
          s.activeFeature,
          s.displayControl,
          transients.liveEditSession,
          s.filter,
          undefined,
          s.appSettings.vertexMarkerCap,
        );
      }
      // ドラッグ中は、動いている位置に描く。選んでいない地物の頂点をドラッグしているときは、その
      // 地物も描く。数が上限を超えたら、ハンドルを表示しない。
      return buildActiveFeatureHandlePrimitives(
        s.domain,
        s.currentTime,
        s.activeFeature,
        s.displayControl,
        transients.liveEditSession,
        undefined,
        undefined,
        s.appSettings.vertexMarkerCap,
        // フィルタで非表示になっているアクティブ地物のハンドルを抑制する。
        s.filter,
        // 選んだ頂点を強調する。共有頂点は隣の地物と同じ番号なので、持ち主も渡す。
        //
        // `draggingVertexIds` は渡さない。渡すと、動いていない頂点まで、動いている色になる。
        {
          selectedVertexIds: s.selection.vertexIds,
          ownerFeatureId: s.selection.vertexOwner,
        },
        undefined,
        view,
      );
    }))),
    // 編集のドラッグの途中か。編集の形はツールの層でなくハンドルの層に描くので、別に知らせる。
    editPreviewActive: () => {
      const s = store.getState();
      return (
        s.mode !== EDIT_MODE.View &&
        // ツールを切り替えるとドラッグは捨てられるので、ここではツールを見ない。
        transients.liveEditSession !== null &&
        // 頂点の移動は、選んでいない地物でも作成中の形を描く。
        (transients.liveEditSession.target.tool === EDIT_TOOL.VertexMove ||
          transients.liveEditSession.target.featureId === s.activeFeature)
      );
    },
    onFrameComposed: (summary) => publishFrameHook(summary),
    // 背景画像。無ければ同梱のものを使う。設定で選んでいる途中の画像があれば、設定を開いている
    // 間だけ出す。
    baseMap: () =>
      displayedBaseMapInput(
        store.getState().domain.baseMap,
        baseMapImageRef.current,
        basemapStaging.peek(),
      ),
    onBaseMapUnusable: (bytes) => basemapStaging.reportUnusable(bytes),
  });
  rendererRef.current = ports;
  // 保持中のベースマップが変わったら（選択・破棄・確定による取り出し）再描画する。
  const unsubscribeBasemapStaging = basemapStaging.subscribe(() => ports.redraw());
  // マウント前に指定されたクランプ範囲を適用する。
  if (zoomRangeRef.current !== null) ports.setZoomRange(zoomRangeRef.current);

  // 地物が収まるようにカメラを動かす。範囲が分からなければ、動かさずに false を返す。
  fitCameraToFeatureRef.current = (featureId: FeatureId): boolean => {
    const s = store.getState();
    const bounds = featureBoundsAt(s.domain, s.currentTime, featureId);
    if (bounds === null) return false;
    const { viewport } = ports.readCamera();
    // 余白は既定（各辺に約 20%）。
    const camera = cameraForBounds(bounds, viewport, {
      range: ports.effectiveZoomRange(),
    });
    ports.writeCamera(camera);
    return true;
  };

  // 描いている地物を全部収める。1 つも無ければ、世界全体を収める。隠した地物は数えない。
  fitCameraToAllRef.current = (): void => {
    const s = store.getState();
    const { viewport } = ports.readCamera();
    let options: AllFeaturesBoundsOptions = {};
    if (!isFilterInert(s.filter)) {
      const resolution = resolveDisplayFor(s.domain, s.currentTime, s.displayControl);
      options = {
        isVisible: (featureId) => isFeatureVisibleUnderFilter(resolution, s.filter, featureId),
      };
    }
    const bounds = allFeaturesBoundsAt(s.domain, s.currentTime, options);
    ports.writeCamera(cameraForFit(bounds, viewport, { range: ports.effectiveZoomRange() }));
  };

  // 拡大・縮小。ホイールと違い、画面の中心を基準にする。
  zoomMapRef.current = (direction: ZoomDirection): void => {
    const { camera, viewport } = ports.readCamera();
    zoomCommandNoticeRef?.current?.(direction, camera.zoom, ports.effectiveZoomRange());
    ports.writeCamera(
      keyboardZoomCamera(camera, viewport, direction, ports.effectiveZoomRange()),
    );
  };

  // 再描画は、設定の FPS を上限にする。同じフレームの要求は 1 回にまとまる。
  let renderFps = store.getState().appSettings.renderFps;
  const redrawScheduler = createRedrawScheduler({
    draw: () => ports.redraw(),
    initialFps: renderFps,
  });
  const requestRedraw = (): void => redrawScheduler.request();
  // 当たり判定の前に、待っている描画を実行できるようにする。
  transients.flushRedraw = (): void => redrawScheduler.flush();
  // 編集のドラッグの描画も間引く。
  transients.scheduleEditPreviewRedraw = (): void => redrawScheduler.request();

  // 購読は `startRedrawScheduling` で始める。
  let unsubscribe: (() => void) | null = null;
  const startRedrawScheduling = (): void => {
    // 遅れるのは描画だけで、カメラなどの値はすぐ書かれる。
    ports.setRedrawRequester(requestRedraw);
    // 描画に使う値が変わったら描き直す。
    let prevWatch = redrawWatch(store.getState());
    let prevLoadNonce = store.getState().projectLoadNonce;
    unsubscribe = store.subscribe((s) => {
      // 別の書類を開いたら、前の書類の形のキャッシュを捨てる。
      if (s.projectLoadNonce !== prevLoadNonce) {
        prevLoadNonce = s.projectLoadNonce;
        clearDisplayResolutionCache();
        clearFilteredDisplayCache();
        clearCommittedFeaturesCache();
      }
      // FPS だけが変わったときは、間引きの間隔だけを変え、描き直さない。
      if (s.appSettings.renderFps !== renderFps) {
        renderFps = s.appSettings.renderFps;
        redrawScheduler.setFps(renderFps);
      }
      const watch = redrawWatch(s);
      if (!redrawWatchChanged(prevWatch, watch)) return;
      prevWatch = watch;
      requestRedraw();
    });
  };

  const dispose = (): void => {
    unsubscribe?.();
    unsubscribeBasemapStaging();
    redrawScheduler.dispose();
    ports.dispose();
    rendererRef.current = null;
    // 外さないと、片付けた後もメニューの拡大・縮小が押せる。
    zoomMapRef.current = null;
    fitCameraToAllRef.current = null;
    fitCameraToFeatureRef.current = null;
  };

  return { ports, startRedrawScheduling, dispose };
}
