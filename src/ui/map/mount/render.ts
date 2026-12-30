// UI 層（地図マウントの接続と描画）。レンダラホストの組み立て、描画内容を返す getter 一式、
// カメラ操作（視点合わせ・全体表示・拡大縮小）、FR-110 の再描画スケジューラの接続を行う。
//
// 状態は一切保持しない。描画内容は合成のたびに U16 ストアから読み直す（教訓 5.6）。
// カメラの書き込み経路も `ports.writeCamera` の 1 本だけである（教訓 5.29）。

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

/** {@link createMountRender} の引数。 */
export interface MountRenderOptions {
  /** 地図キャンバスのマウント先（AppShell が `onMapMount` に渡す div）。 */
  readonly el: HTMLDivElement;
  /** 描く内容を毎フレーム読み直す唯一の U16 セッションストア。 */
  readonly store: MountStore;
  /** 部品間で共有する可変の参照（編集プレビューと保留中の再描画を直ちに描く関数）。 */
  readonly transients: MountTransients;
  /** 有効なレンダラを格納する参照。 */
  readonly rendererRef: MutableRefObject<AddHostPorts | null>;
  /** マウント前に渡された FR-10 のズーム範囲。 */
  readonly zoomRangeRef: MutableRefObject<ZoomRange | null>;
  /** S7 ベースマップ（出界図）: 読み込んだ下地画像のバイト列。 */
  readonly baseMapImageRef: MutableRefObject<Uint8Array>;
  /**
   * 設定で選択され、［保存］待ちのベースマップを保持する参照（B180）。
   * 保持している間は、それを地図に表示する。状態が変わったら再描画する。
   */
  readonly basemapStaging: Pick<BasemapStaging, 'peek' | 'subscribe' | 'reportUnusable'>;
  /** HB5-3 歴史の錨を起点とする視点合わせ関数を格納する参照。 */
  readonly fitCameraToFeatureRef: MutableRefObject<((featureId: FeatureId) => boolean) | null>;
  /** 全体表示関数を格納する参照。 */
  readonly fitCameraToAllRef: MutableRefObject<(() => void) | null>;
  /** 拡大・縮小関数を格納する参照。 */
  readonly zoomMapRef: MutableRefObject<((direction: ZoomDirection) => void) | null>;
  /**
   * 拡大・縮小を実行する前に通知するコールバック（増分 8E / G-21）。
   * 変更前の倍率と現在の有効な上下限だけを渡す。拒否するかどうかは呼び出し先
   * （`map/zoom-limit-notice.ts`）が判定する。ズームの処理自体は変えず、上限での
   * 動作はこれまでどおりクランプとする。
   */
  readonly zoomCommandNoticeRef?: MutableRefObject<
    ((direction: ZoomDirection, zoomBefore: number, range: ZoomRange) => void) | null
  >;
  /** HB-1 観測フックへカメラの状態を反映する関数。 */
  readonly publishCameraHooks: (camera: RenderCamera) => void;
  /** HB-14 観測フックへ可視地物数を反映する関数。 */
  readonly publishVisibleCountHook: (count: number) => void;
  /** HB3-9 観測フックへフレームの内訳を反映する関数。 */
  readonly publishFrameHook: (summary: E2EFrameSummary) => void;
}

/** {@link createMountRender} の戻り値。 */
export interface MountRender {
  /** 有効なレンダラホスト。カメラの唯一の読み書き経路でもある。 */
  readonly ports: AddHostPorts;
  /**
   * ストア購読による再描画と、ホスト自身の高頻度再描画に対する FPS 上限の適用を開始する。分割前と
   * 同じ位置、すなわち入力側のリスナーとモード購読を登録した後に呼ぶこと。ここより前に
   * `setRedrawRequester` を設定すると、マウント直後の `setZoomRange` による再クランプ描画が
   * 同期描画から rAF での遅延描画へ変わってしまう。また、モード中断の購読を先に行うストア購読の
   * 登録順も入れ替わってしまう。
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

  // P0-A: 確定済みの最新地物をレンダラへ渡す。ホストは合成のたびにこの getter を読むため、
  // 現在の歴上点で解決された最新のドメイン状態（FR-82 の現在の選択を含む）が描画される。
  // レンダラ内にドメインのコピーを持たない単一の真実源の構成である（教訓 5.29 / 5.6）。
  const ports = createAddHostPorts(el, {
    committedFeatures: () => {
      const s = store.getState();
      // 面情報は U34（集約地物・階層深度・フォーカス）を経由し、点情報と線情報は直接渡す（P0-A）。
      // 表示制御の値はストアから読むため、スライダー操作後の次の再描画で描画バッチが再生成される
      // （FR-42 / FR-43、教訓 5.5）。
      return buildCommittedFeatures(
        s.domain,
        s.currentTime,
        s.activeFeature,
        s.displayControl,
        // FR-113: セッションの表示フィルタ（種別・階層深度・個別非表示・不透明度）によって、
        // 描画バッチの間引きと不透明度の合成を行う。DEFAULT は何も行わない設定であるため、
        // フィルタ未変更時は描画結果が完全に一致する（性能方針）。
        // 変更時は `filter` が丸ごと差し替わるため、再描画購読の `s.filter === prevFilter` 判定で
        // 検知し、次の合成で再生成する（教訓 5.5）。
        s.filter,
      );
    },
    // FR-86 / FR-109: 面情報のラベル占有率のしきい値はプロジェクト設定から取得する。
    // 点情報と線情報のラベルしきい値は利用者が設定できないため DEFAULT を適用する。
    // 設定変更を次の再描画に反映できるよう、毎回最新の値を読む（教訓 5.35）。
    labelThresholds: () => ({
      ...DEFAULT_LABEL_THRESHOLDS,
      areaMinOccupancy:
        store.getState().projectSettings.areaLabelOccupancyThreshold,
    }),
    fitNamesToArea: () => store.getState().appSettings.fitNamesToArea,
    // FR-13 / FR-109 経緯線設定の即時反映。SettingsDialog の変更を次の再描画に反映するため、
    // プロジェクト設定（gridSpacingDeg / gridColor / gridOpacity）から最新の経緯線スタイルを
    // 導出する。以前はホストが DEFAULT_GRID_STYLE を固定で使っており、設定パネルの値が描画に
    // 反映されていなかった（不具合調査: グリッド設定が地図描画に反映されない）。強調・
    // 線幅・ラベルフォントは利用者が設定できないため DEFAULT のままとし（受け入れ基準 8）、上記 3
    // 項目だけを上書きする。間隔は許可された値へ正規化し、古い設定値から一覧外の間隔が
    // 生じないようにする（教訓 5.18、単一の coerce 規則）。古い値を参照し続けないよう、合成のたびに
    // 最新の値を読む（教訓 5.6）。
    gridStyle: (): GridStyle => {
      const ps = store.getState().projectSettings;
      return {
        ...DEFAULT_GRID_STYLE,
        spacing: coerceGridSpacing(ps.gridSpacingDeg),
        color: ps.gridColor,
        opacity: ps.gridOpacity,
        // 増分 8E（G-12）: 表示の設定で外せる、赤道・0 度・180 度の強調。
        emphasizeSpecialLines: store.getState().gridEmphasisVisible,
      };
    },
    // FR-13 経緯線の表示・非表示の即時反映。上部バーのトグルと SettingsDialog のチェックボックスを
    // 次の再描画に反映するため、プロジェクト設定から最新の表示状態を取得する。古い値を参照し
    // 続けないよう、合成のたびに最新の値を読む（教訓 5.6 / 5.35）。後続の設定購読が gridVisible の
    // 変化を監視するため、切り替え時に即座に再描画される（buildGridPrimitives(false,…) が明示的に
    // 空配列を返す。教訓 5.18）。
    gridVisible: (): boolean => {
      // FR-13 / K-6: 上書き値があればそれを使い、無ければプロジェクト設定を使う。
      // 上書き値は上部バーのトグルが書き込むセッション限りの値で、保存ファイルには含まれない
      // （`SessionState.gridVisibleOverride`）。「読むだけ」の間も表示切り替えは行える。
      const s = store.getState();
      return s.gridVisibleOverride ?? s.projectSettings.gridVisible;
    },
    // HB-1 観測フック。動作検証 E2E がパン量とズーム倍率の変化を読み取って検証できるよう、
    // 地図入力層の DOM data-* 属性へ最新のカメラ状態を反映する（既存の app-active-feature
    // マーカーと同じ方式）。これらの属性は状態を持たず、レンダラのカメラを反映するだけである
    // （技術方針 2.5）。
    onCameraChange: (camera) => publishCameraHooks(camera),
    // HB-14 観測フック。このフレームのクリップ後に残った確定済み地物の数。
    onVisibleFeatureCount: (count) => publishVisibleCountHook(count),
    // HB3-9 根本修正: 編集ハンドル層（FR-87）。以前は `computeHandles` が描画から一切呼ばれていない
    // 死んだ値だった（診断 HB3-9、教訓 5.7「ロジックはあるが UI から呼ばれない」）。
    // そのため、編集モードで地物を選択しても頂点や頂点追加のハンドルが見えず、
    // 利用者はどこを操作できるか分からなかった。現在は合成のたびにアクティブ地物について再評価し、
    // 画面座標で固定サイズ（FR-17）のハンドル描画要素を、確定済み形状の上・ツールオーバーレイの下へ
    // 渡す。編集モードかつアクティブ地物があるときだけ生成し、それ以外では [] を返してハンドルを
    // 描画しない（受け入れ基準: 非存在は描画指示に現れない）。
    // これは HB3-4（ドラッグプレビュー）と HB3-8（移動の排他）の前提である。
    // 地物と頂点ストアは描画・当たり判定と同じ resolveDisplayFor の結果を使うため、
    // ハンドルは描画された頂点に一致する（教訓 5.29）。
    //
    // FR-110 視野内カウント: `view` はこのフレームを合成するカメラと表示領域そのものである。
    // ハンドルビルダーへ渡し、表示領域内の頂点だけを生成・カウントさせる。
    // 大きな地物でも拡大すれば上限を下回り編集できる。
    //
    // 増分 8A（N-07）: 矩形選択の枠をこの層の最前面に追加する（`withRubberBandLayer`）。
    //
    // 増分 8A 修正: 候補一覧の行にカーソルが乗っている頂点のリングも追加する
    // （`withCandidateHoverLayer`）。
    editHandles: withCandidateHoverLayer(() => transients.candidateHover, withRubberBandLayer(() => transients.rubberBand, withSlideHighlightLayer(() => transients.liveEditSession, (view) => {
      const s = store.getState();
      // 増分 5b: 条件を「編集モードのとき」から「頂点を操作できるツールのとき」へ変更した（設計書
      // §C.3、実装計画 §5 の 5b）。モードの 3 ボタンが廃止されて `mode` がツールからの導出
      // 値になったため、`mode === Edit` は「面・線・点以外のツールを選んでいる」とほぼ同じ
      // 意味になり、判定条件として機能しなくなった。頂点を操作できるのは「頂点」ツールだけである。
      // 「選択」は地物だけを選び（B114）、「動かす」は地物だけを動かす（2026-11-01）。
      //
      // 「読むだけ」（ロック中）のときはハンドルを表示しない。
      // 選択と閲覧はできるが編集できないため（裁定 N-4）、操作可能な印を表示すると実態と食い違う。
      if (s.mode === EDIT_MODE.View) return [];
      // HB3-6/18 レビュー修正: 独自のオーバーレイを持つツール（分割ツール・合体（結合）・所属
      // 変更）は、強調表示のために対象地物を activeFeature に入れる。
      // これらのツールの使用中は、編集ハンドル層から対象地物の頂点ハンドルや辺ハンドルを重複して
      // 描画してはならない。ツールオーバーレイの下に不要なハンドルが描画されてしまうためである。
      // この除外判定は `toolShowsVertexHandles` に集約している。
      // 同じ判定を 2 か所に書くと、ツールが増えたときに片方だけ修正して食い違う（教訓 5.44）。
      //
      // 「動かす」ツールはハンドルを描画しないが、ドラッグ中のプレビュー（輪郭）はここで描画する。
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
      // HB3-4: 現在のドラッグセッションを渡し、ドラッグ中はアクティブ地物のハンドルとプレビュー
      // 輪郭をカーソルに追従するプレビュー位置に描画し、それ以外は確定位置に描画する。
      // 選んでいない地物の頂点を引いているときは、その地物も作成中の形で描く（B869）。
      //
      // FR-110: `appSettings.vertexMarkerCap`（単一の真実源は U16）を渡し、極端に大きいアクティブ
      // 地物ではハンドル描画全体を抑制して性能を保護する。既定の上限（2000）では通常の地物に
      // 影響しない。
      return buildActiveFeatureHandlePrimitives(
        s.domain,
        s.currentTime,
        s.activeFeature,
        s.displayControl,
        transients.liveEditSession,
        undefined,
        undefined,
        s.appSettings.vertexMarkerCap,
        // FR-113 (Codex F2): フィルタで非表示になっているアクティブ地物のハンドルを抑制する。
        s.filter,
        // FR-80/82 選択頂点ハイライトの接続。U22 の選択状態はここで描画経路へ渡る。
        // 以前はハンドル層に選択の入力が無く、選択状態自体は正しいのに頂点を選択しても画素が一切
        // 変化しなかった（実機接写ペアが md5 一致）。分類ロジックは domain/selection/visual
        // にあったが描画から呼ばれていなかった（教訓 5.7）。
        //
        // 頂点 ID はグローバルな VertexStore のキーであり、FR-30 共有頂点によって隣接地物も同じ ID
        // を参照する。そのため `vertexOwner` も一緒に渡す。
        // 所有者が無いと、別の地物で選択した頂点のリングがアクティブ地物側にも表示されてしまう
        // （FR-81 一owner）。所有者がアクティブ地物でない場合に、FR-82 の頂点選択コンテキスト地物を
        // 描画するためにも必要である。
        //
        // ここからは `draggingVertexIds` を渡さない（敵対レビュー MEDIUM）。
        // 橙色のリングは「この頂点はいま動いている」を意味する。
        // ドラッグの対象に指定される主頂点は 1 つであり（edit-session-adapter の targetFromHit が
        // 作る VertexMove は、選択中の随伴頂点を `companionVertexIds` として併せ持つ）、
        // ビルダーは実際に動く頂点を DragSession から直接導出するため、リングの位置がプレビュー
        // 位置と食い違うことはない。選択集合全体をドラッグ中として渡すと、v1 だけ動かしているのに
        // v2/v3 も確定位置で橙色に塗られる。さらに U22 の VertexDrag の一時状態は押下だけで
        // 有効になるため、移動量 0 のクリックでも選択集合が橙色になってしまう。
        // 加えて、選択ポートが PointerDown と PointerUp を 1 回の `end()` 内で処理するため、
        // ストア側には IDLE しか見えず、ここからは観測もできない。
        //
        // FR-80 多頂点同時移動（有効化済み）でも方針は同じである。
        // ビルダーがジェスチャ自身の状態である `movingVertexIds(session)`（プレビュー位置の計算に
        // 使うものと同じ和集合）からリング対象を決める。これにより、橙色の頂点はすべて実際に移動
        // 中でプレビュー位置に描画されている頂点になる。ここから選択集合を渡すと、
        // 押下のみや単一頂点ドラッグで動かない頂点にリングが出るという上記の不具合が再発する。
        {
          selectedVertexIds: s.selection.vertexIds,
          ownerFeatureId: s.selection.vertexOwner,
        },
        // contextOutlineStyle は既定値を使う（undefined で default を適用）。
        undefined,
        view,
      );
    }))),
    // HB3-4 観測フック。編集モードで、作成中の形を描くドラッグセッションが進行中であるときだけ真を
    // 返す。編集プレビューはツールオーバーレイではなく editHandles 層で合成されるため、オーバーレイ
    // 由来のプレビュー数には含まれない。動作検証 E2E および `__E2E__` フックでプレビューが
    // 表示中であることを検証できるよう、フレームの `hasLivePreview` との論理和に含める。
    editPreviewActive: () => {
      const s = store.getState();
      return (
        s.mode !== EDIT_MODE.View &&
        // ドラッグは「頂点」「動かす」ツールでしか始まらず、ツールを切り替えると破棄されるため、
        // ここではツールを判定しない。
        transients.liveEditSession !== null &&
        // 頂点の移動は、選んでいない地物でも作成中の形を描く（B869）。
        (transients.liveEditSession.target.tool === EDIT_TOOL.VertexMove ||
          transients.liveEditSession.target.featureId === s.activeFeature)
      );
    },
    // HB3-9 観測フック。直近に描画したフレームの描画要素の内訳を `__E2E__` へ反映する。
    onFrameComposed: (summary) => publishFrameHook(summary),
    // S7 ベースマップ（出界図）の接続（FR-03、教訓 5.7 合成ルートの結線漏れ）。
    // ストア内ドメインの `baseMap.source` と `meta`（読込・新規作成で差し替わる）および保持している
    // プロジェクト下地画像のバイト列（`baseMapImageRef`、読込・新規作成時に file-ops コントローラが
    // 設定）という最新の状態から、表示するベースマップを決定する。
    // 判定はドメイン側の単一関数 `resolveDisplayedBasemap` で行う。
    // バイト列を持つ非空の `source` を読み込んだプロジェクトでは、地物と位置が一致する自身の 4096
    // ×2048 画像を描画する。新規・空・プリセット ID のプロジェクトやバイト列が無い場合は、
    // 同梱のプリセットを描画する。読込や新規作成を次の再描画に反映するため、
    // 合成のたびに最新の値を読む（単一の真実源、古いコピーを持たない。教訓 5.6）。
    // これは実機報告「海岸線と地物が南北にズレる」の修正である。
    // プリセット SVG の陸地がプロジェクト画像とは異なる高さに正規化されていたため地物がずれて
    // 描画されていたが、プロジェクト自身の画像を描くことでずれを解消した。
    //
    // B180: 設定で選択して保持中の画像がある場合は、設定を開いている間だけそれを表示する。
    // ストアと保存用バイト列には触れず、破棄すれば確定済みの画像に戻る。
    baseMap: () =>
      displayedBaseMapInput(
        store.getState().domain.baseMap,
        baseMapImageRef.current,
        basemapStaging.peek(),
      ),
    onBaseMapUnusable: (bytes) => basemapStaging.reportUnusable(bytes),
  });
  rendererRef.current = ports;
  // B180: 保持中のベースマップが変わったら（選択・破棄・確定による取り出し）再描画する。
  const unsubscribeBasemapStaging = basemapStaging.subscribe(() => ports.redraw());
  // マウント前に指定されたクランプ範囲を適用する（FR-10 即時反映）。
  if (zoomRangeRef.current !== null) ports.setZoomRange(zoomRangeRef.current);

  // HB5-3 歴史の錨を起点とする視点合わせ。カメラを地物の世界座標の範囲に合わせる。
  // 唯一のカメラ書き込み経路である `ports`（教訓 5.29）がスコープ内にあるため、ここで定義する。
  // 現在の歴上点で最新のルート状態を読む。歴史の錨の行クリック時は先に `setCurrentTime` で錨の
  // 開始へ時刻を移すため、その歴上点の形状が解決される。レンダラ自身の表示領域と有効な FR-10 ズーム
  // 上限・下限（zoomMin/zoomMax、全体表示下限を適用済み）から適合カメラを計算し、
  // パン・ホイールと同じ `ports.writeCamera` で書き込む。
  // これにより `onCameraChange` 経由で U16 ストアのカメラ状態にも反映され、状態の二重化を防ぐ。
  // 範囲を解決できない場合はカメラを動かさずに false を返し、選択通知が輪郭表示を誤って
  // 案内しないようにする（B333）。
  fitCameraToFeatureRef.current = (featureId: FeatureId): boolean => {
    const s = store.getState();
    const bounds = featureBoundsAt(s.domain, s.currentTime, featureId);
    if (bounds === null) return false;
    const { viewport } = ports.readCamera();
    // paddingRatio の既定値は DEFAULT_FIT_PADDING_RATIO（各辺に約 20% の余白、HB5-3）。
    const camera = cameraForBounds(bounds, viewport, {
      range: ports.effectiveZoomRange(),
    });
    ports.writeCamera(camera);
    return true;
  };

  // 全体表示。現在の歴上点で描画されるすべての地物をカメラに収める。
  // 対象範囲が単一地物ではなくプロジェクト全体である点を除き、上述の歴史の錨一覧からの視点合わせと
  // 同じ計算を使う（`cameraForBounds`、`DEFAULT_FIT_PADDING_RATIO` による各辺約 20% の余白、
  // 有効な FR-10 ズームクランプ）。`cameraForFit` はこの計算に地物ゼロ時の代わりの処理を
  // 加えたものであり、両方の分岐でクランプに従う。書き込みも単一の `ports.writeCamera` 経路を使い、
  // `onCameraChange` 経由で U16 ストアのカメラ状態に反映する（単一の真実源、教訓 5.29）。
  // 地物が 0 件または全件非表示のときは FR-11 の既定視点（全体表示）を使う。
  //
  // FR-113 対象範囲（レビュー修正）: 外接矩形の計算には、地図が実際に描画する地物だけを含める。
  // committed-features は `visibleIds` 外の地物を除外するため、絞り込みで非表示の地物を含めると空の
  // 領域へズームアウトしてしまう（1 地物だけ表示中なのに全世界へ引く不具合）。
  // 判定には描画・当たり判定・一覧・ツール取得と同じ単一の関数 `isFeatureVisibleUnderFilter` を
  // 使う。フィルタが無効な通常の状態ではこの判定を呼ばず、解決や地物ごとの呼び出しコストを
  // 発生させない。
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

  // 拡大・縮小。マウスホイールの 1 段階に対応するキーボード・メニュー操作である。
  // `keyboardZoomCamera` はホイールと同じ U17 の `zoomStepAtCursor` による倍率変更と FR-10 ク
  // ランプを使うが、基準点がカーソル位置ではなく表示領域の中心である点だけが異なる。
  // 結果はホイールズームと同じ単一の `ports.writeCamera` 経路で書き込み（単一の真実源、
  // 教訓 5.29）、`onCameraChange` 経由で U16 ストアのカメラ状態に反映する。
  zoomMapRef.current = (direction: ZoomDirection): void => {
    const { camera, viewport } = ports.readCamera();
    zoomCommandNoticeRef?.current?.(direction, camera.zoom, ports.effectiveZoomRange());
    ports.writeCamera(
      keyboardZoomCamera(camera, viewport, direction, ports.effectiveZoomRange()),
    );
  };

  // FR-110 描画更新頻度。設定された renderFps が実際に描画頻度の上限として機能するよう、ストア
  // 駆動のすべての再描画を U19 の再描画スケジューラ経由にする。以前は FrameScheduler が
  // 存在したもののインスタンス化されておらず、renderFps は検証・クランプ・永続化されるだけで描画
  // ループに反映されない、機能していない設定だった（教訓 5.7）。スケジューラは 1 フレーム内の N
  // 回の要求を 1 回の描画にまとめ（受け入れ基準 5）、1 フレームあたりの許容時間より短い間隔での
  // 描画を制限する。renderFps が変更されたときは後続の購読で検知し、`setFps` で上限を即座に更新する
  // （FR-110 即時反映）。単一 rAF による間引き規則は U19 にあり、ここでは接続だけを行う（規則を
  // 二重に持たない）。
  let renderFps = store.getState().appSettings.renderFps;
  const redrawScheduler = createRedrawScheduler({
    draw: () => ports.redraw(),
    initialFps: renderFps,
  });
  const requestRedraw = (): void => redrawScheduler.request();
  // スケジューラの作成後に事前宣言済みの flush を接続し、pointerdown 時の当たり判定の前に保留中の再
  // 描画を完了させる（描画と状態を一致させる。『見える＝掴める』）。
  transients.flushRedraw = (): void => redrawScheduler.flush();
  // HB3-4: 他の高頻度再描画と同じ FPS 上限付きスケジューラへ、編集ドラッグ中のプレビュー再描画を
  // 通す。これにより、ドラッグ中の移動ごとのプレビューもパンやズームと同様に、1 フレーム内の N 回の
  // 移動が 1 回の合成にまとまり、上限が適用される（受け入れ基準 5）。セッションは `onPreview` 内で
  // 同期的に保存済みのため、遅延フレームでも最新のプレビューが読まれ、更新の取りこぼしは起きない
  // （教訓 5.6）。
  transients.scheduleEditPreviewRedraw = (): void => redrawScheduler.request();

  // ストア購読は、入力側のモード中断購読の後で登録する（分割前と同じ登録順）。
  // 購読の解除関数が入るのは `startRedrawScheduling` を呼んだ時点であり、それまでは null である。
  let unsubscribe: (() => void) | null = null;
  const startRedrawScheduling = (): void => {
    // FR-110 の根本修正（bughunt round-2）: ホスト自身の高頻度な再描画も同じスケジューラに通す。
    // 以前は、パン操作やホイール操作（`writeCamera`）、作成中の形の移動（`drawAdd` /
    // `drawKnife`）、リサイズ（`resyncViewport`）のたびに、画面全体の同期的な再合成が呼ばれていた。
    // そのため、FR-110 で制限すべきこれらの操作が `FrameScheduler` を迂回していた。
    // `FrameScheduler` がストア購読による再描画にしか接続されておらず、入力イベントの発生
    // 頻度そのままに再描画されていたためである。ここで再描画要求の関数を渡すと、
    // ホストは合成処理を `redrawScheduler.request()` に委ねるようになる。
    // その描画処理が `ports.redraw()` を再び呼ぶことで、1 フレーム内の N 回の入力イベントが 1 回の
    // 合成にまとまり、設定された描画 FPS で描画頻度が制限される（受け入れ基準 5）。
    // カメラとオーバーレイの状態は引き続きホスト内で同期的に書き込まれる。
    // そのため、`readCamera` や当たり判定、観測用フックからは最新のカメラ状態が即座に見える。
    // 制限されるのは画素の描画だけである。
    ports.setRedrawRequester(requestRedraw);
    // 確定済みのドメイン状態、現在の時間、選択状態、表示制御、またはラベル表示しきい値の設定が
    // 変わるたびに再合成する。これにより、追加・編集・分割された地物や、スライダー・設定の変更が
    // 即座に描画される（P0-A / 教訓 5.5）。Canvas は React の描画経路を通らず、
    // ストアを直接購読する（技術方針 2.3 / 2.5）。ツールのオーバーレイ描画の後に行う再描画はべき
    // 等である。直前と同じオーバーレイで再合成するため、情報源が二重になるおそれはない。
    // どの状態変化で再合成するかの判定は、`let prevX` のような変数を手動で並べる代わりに、
    // 単体テスト済みの純粋関数（`map/redraw-watch`）の 1 か所で行う。
    // 手動で管理していた変数の一覧は、ホストの getter が実際に読む値と 2 度ずれた。
    // 1 度目は FR-13 のグリッド設定（`gridStyle`）、2 度目は FR-80/82 の頂点選択
    // （`editHandles`）である。頂点を選択しても `activeFeature` は変化しない。
    // U22 の `HIT_KIND.Vertex` 分岐が、設計上それを変更しないためである。
    // FR-82 には独立した「頂点選択コンテキスト地物」の状態がある。
    // そのため、すでにアクティブ地物になっている地物で頂点を選ぶと、それまでの監視対象の値がすべて
    // 変わらないまま早期リターンし、再描画されなかった。結果として、FR-82 の選択リングは無関係な
    // 入力を動かすまで表示されなかった。監視対象の集合は回帰テストの隣に置かれている。
    // getter が読む値はすべてこの集合に含めなければならないという不変条件も、
    // そこに 1 か所だけ記載されている（教訓 5.35 / 5.7）。
    let prevWatch = redrawWatch(store.getState());
    let prevLoadNonce = store.getState().projectLoadNonce;
    unsubscribe = store.subscribe((s) => {
      // 別の書類を開いたら、前の書類の形の控えを捨てる（B792）。控えは階層深度を戻したときに使い回す
      // ため、いま使っていない地物の形も残すが、前の書類の形はもう使わない。
      if (s.projectLoadNonce !== prevLoadNonce) {
        prevLoadNonce = s.projectLoadNonce;
        clearDisplayResolutionCache();
        clearFilteredDisplayCache();
        clearCommittedFeaturesCache();
      }
      // FR-110: 実行中に `renderFps` が変更された場合、フレームごとの描画予算を設定し直す。
      // 上限値はスケジューラの生成時に固定されるため、`setFps` は予算を再構築する。
      // この処理は直後の早期リターンの対象外である。`renderFps` だけが変更されたときは、
      // 内容が変わっていないのに再描画を強制せず、予算だけを設定し直す。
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
    // 教訓 5.2（全経路で破棄）: カメラを操作する実行関数は、破棄済みの `ports` をクロージャで
    // 参照している。null に戻さないと、各コマンドの `canRun` が true のまま残る。その結果、表示 →
    // 拡大 / 縮小 / 全体表示が有効な状態で表示され、破棄済みのホストに対して `readCamera` や
    // `writeCamera` を呼んでしまう。ここで null に戻しておけば、再マウントで再割り当てされるまで、
    // これらのコマンドは無効な状態になる。setup はこのクリーンアップの後に実行されるため、再
    // マウント時には再び値が設定される。
    zoomMapRef.current = null;
    fitCameraToAllRef.current = null;
    fitCameraToFeatureRef.current = null;
  };

  return { ports, startRedrawScheduling, dispose };
}
