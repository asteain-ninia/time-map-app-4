// 地図の描画。レンダラーのホストを作り、描く内容・カメラの操作・再描画の間引きをつなぐ。
// 状態は持たず、描くたびにストアから読む。カメラは `ports.writeCamera` だけで書く。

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
  /** 地図の canvas のマウント先（AppShell が `onMapMount` に渡す div）。 */
  readonly el: HTMLDivElement;
  readonly store: MountStore;
  /** 部品間で共有する可変の参照（編集プレビューと保留中の再描画を直ちに描く関数）。 */
  readonly transients: MountTransients;
  /** 有効なレンダラを格納する参照。 */
  readonly rendererRef: MutableRefObject<AddHostPorts | null>;
  /** マウント前に渡された FR-10 のズーム範囲。 */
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
  /**
   * 拡大・縮小の前に呼ぶ関数の置き場。変更前の倍率と、いまの上限・下限を渡す。断りを出すかは
   * `map/zoom-limit-notice.ts` が決める。
   */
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
   * 再描画の間引きを始める。入力の側のリスナーと、モードの購読を登録した後に呼ぶ。先に呼ぶと、
   * マウント直後の描画が遅れ、購読の順も入れ替わる。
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
        // 表示条件。
        s.filter,
      );
    },
    // 面のラベルの基準は設定から読む。点と線の基準は設定に無いので、既定を使う。
    labelThresholds: () => ({
      ...DEFAULT_LABEL_THRESHOLDS,
      areaMinOccupancy:
        store.getState().projectSettings.areaLabelOccupancyThreshold,
    }),
    fitNamesToArea: () => store.getState().appSettings.fitNamesToArea,
    // グリッドの間隔・色・不透明度は設定から読み、残りは既定を使う。間隔は許された値に直す。
    gridStyle: (): GridStyle => {
      const ps = store.getState().projectSettings;
      return {
        ...DEFAULT_GRID_STYLE,
        spacing: coerceGridSpacing(ps.gridSpacingDeg),
        color: ps.gridColor,
        opacity: ps.gridOpacity,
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
    // 選択中の地物の編集ハンドル。地物と頂点は描画と同じ結果を使う。
    //
    // `view` を渡すと、見えている頂点だけを作って数える。大きな地物でも、拡大すれば上限を下回って
    // 編集できる（FR-110）。矩形選択の枠と、候補一覧で乗せた頂点の囲みも、この層のいちばん上に
    // 足す。
    editHandles: withCandidateHoverLayer(() => transients.candidateHover, withRubberBandLayer(() => transients.rubberBand, withSlideHighlightLayer(() => transients.liveEditSession, (view) => {
      const s = store.getState();
      // 閲覧のみのときは、ハンドルを出さない（編集できない）。
      if (s.mode === EDIT_MODE.View) return [];
      // ハンドルを出すのは頂点を操作するツールだけ（`toolShowsVertexHandles`）。「動かす」ツールは
      // ハンドルを出さないが、ドラッグ中の輪郭はここで描く。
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
      // ドラッグの間は、動いている位置に描く。選んでいない地物の頂点を引いているときは、
      // その地物も描く。頂点の数が上限（`vertexMarkerCap`）を超えたら、ハンドルを出さない
      // （FR-110）。
      return buildActiveFeatureHandlePrimitives(
        s.domain,
        s.currentTime,
        s.activeFeature,
        s.displayControl,
        transients.liveEditSession,
        undefined,
        undefined,
        s.appSettings.vertexMarkerCap,
        // FR-113: フィルタで非表示になっているアクティブ地物のハンドルを抑制する。
        s.filter,
        // 選んだ頂点を強調する。共有頂点は隣の地物も同じ ID を使うので、持ち主（`vertexOwner`）も
        // 渡す。
        //
        // `draggingVertexIds` は渡さない。動いている頂点は、ドラッグの状態から求める。
        // 選択から渡すと、動いていない頂点まで動いている色になる。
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
    // 背景画像。プロジェクトが持つ画像があればそれ、無ければ同梱の
    // 出界図（`resolveDisplayedBasemap`）。設定で選んでいる途中の画像があれば、設定を開いている
    // 間だけそれを描く。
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
  // マウント前に指定されたクランプ範囲を適用する（FR-10 即時反映）。
  if (zoomRangeRef.current !== null) ports.setZoomRange(zoomRangeRef.current);

  // 地物の範囲にカメラを合わせる。いまの歴上点の形を使う。範囲が求められなければ、
  // カメラを動かさずに false を返す。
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

  // 全体表示。描いている地物を全部収める。1 つも無ければ、世界全体を表示する（FR-11）。隠れた地物は
  // 数えない。数えると、何も無い所まで引いてしまう。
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

  // 拡大・縮小。ホイールと違い、画面の中心を基準にする（`keyboardZoomCamera`）。
  zoomMapRef.current = (direction: ZoomDirection): void => {
    const { camera, viewport } = ports.readCamera();
    zoomCommandNoticeRef?.current?.(direction, camera.zoom, ports.effectiveZoomRange());
    ports.writeCamera(
      keyboardZoomCamera(camera, viewport, direction, ports.effectiveZoomRange()),
    );
  };

  // 再描画をスケジューラに通し、設定の FPS を上限にする（FR-110）。同じフレームの要求は 1
  // 回にまとまる。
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

  // 購読は `startRedrawScheduling` で始める。それまでは null。
  let unsubscribe: (() => void) | null = null;
  const startRedrawScheduling = (): void => {
    // パン・ホイール・ツールの描画・大きさの変更による再描画も、同じスケジューラに通す。
    // カメラなどの状態はすぐに書かれ、遅れるのは描画だけ。
    ports.setRedrawRequester(requestRedraw);
    // 描画に使う値が変わったら描き直す。どの値を見るかは `map/redraw-watch` にまとめてある。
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
    // 破棄したホストを使わないよう、カメラの操作の関数を外す（教訓 5.2）。外さないと、
    // メニューの拡大・縮小が有効のまま残る。
    zoomMapRef.current = null;
    fitCameraToAllRef.current = null;
    fitCameraToFeatureRef.current = null;
  };

  return { ports, startRedrawScheduling, dispose };
}
