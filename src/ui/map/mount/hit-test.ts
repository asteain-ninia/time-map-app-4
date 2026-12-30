// UI 層（地図マウントの接続 / 当たり判定）: クリック位置から対象を解決し、選択・編集ドラッグ・右
// クリックメニューへ渡す関数群を組み立てる。
//
// 描画・当たり判定・矩形選択・ツールの吸着は、同じ 1 つの解決結果を参照する（教訓 5.29:
// 描かれているもの == 掴めるもの）。画面座標と世界座標の変換も、レンダラーの逆変換だけを使う。

import type { MutableRefObject } from 'react';

import type { AddHostPorts } from '../../add/host-ports';
import { createLiveShapeEditBinding, type LiveConsistencyBinding } from '../../consistency-binding';
import type { StartEditProcess } from '../../EditProcessHost';
import { UI_COMMAND_LABEL } from '../../shell/command-result';
import { EDIT_TOOL, featureVertexIds, type EditTool } from '../../../domain/editing';
import { featureByIdAt, leafAtPoint, verticesAt } from '../../live-lookup';
import {
  promotesOnContextMenu,
  suspendsContextMenu,
  type FocusOwner,
} from '../../shell/focus-owner';
import { TOOL_ID, isSelectTool, toolShowsVertexHandles } from '../../shell/tools';
import { EDIT_MODE, type EditMode, type ToolId } from '../../state/session';
import type { AggregateMovePlan } from '../../../domain/editing/move';
import { aggregateMoveAt, aggregateMoveBlock, carriedEditOf, committedVertexRenames, type AggregateMoveBlock, type CarriedEdit } from '../aggregate-move';
import type { HitResult } from '../../../domain/selection';
import { createEditSessionPort } from '../edit-session-adapter';
import {
  buildEditSnapshot,
  buildMovingRings,
  ringIdForLeafVertex,
} from '../edit-session-snapshot';
import {
  liveHitTestAt,
  verticesInRectangle,
  verticesNearPoint,
  type NearVertexCandidate,
} from '../live-hit-test';
import {
  createLiveContextMenuPort,
  promoteHitToSelection,
} from '../live-context-menu-port';
import { createLiveSelectionPort } from '../live-selection-port';
import type { ContextMenuOpener } from '../MapContextMenu';
import type {
  ContextMenuPort,
  EditSessionPort,
  HitTester,
  SelectionPort,
} from '../ports';
import { createNeighboursQuery } from '../slide-snap-neighbours';
import { resolveDisplayFor } from '../display-resolution-cache';
import { edgeAddMidpoint } from '../edge-click';
import { grabRadiusPx } from '../grab-radius';
import { withRubberBand } from '../rubber-band';
import {
  createListPickOnce,
  describeNearVertices,
  preferListPick,
  type CandidateRelevantState,
  type DescribedVertexCandidate,
  type ListPick,
} from '../vertex-candidates';
import {
  worldToScreen as projectWorldToScreen,
  screenToWorld as unprojectScreenToWorld,
  type ScreenPoint,
} from '../../../render';
import {
  PROCESS_STATUS,
  type ConflictsPendingResult,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
} from '../../../domain/consistency/index';
import type { WorldCoordinate } from '../../../domain/coordinate';
import {
  RELEASE_OUTCOME,
  type EditRefusalKind,
  type FeatureSnapshot,
  snapRadiusPx,
} from '../../../domain/editing/index';
import { surveyLinesAt } from '../../../domain/survey/index';
import { FEATURE_KIND } from '../../../domain/feature';
import type { FeatureId, RingId, VertexId } from '../../../domain/ids';
import {
  HIT_KIND,
  replaceVertices,
  withActiveFeature,
  type NextTargetPreference,
  type RectangleResolver,
} from '../../../domain/selection';
import type { TimePoint } from '../../../domain/time/time-point';
import type { MountDomainRoot, MountStore, MountTransients } from './shared';

/**
 * 近くの地物を探す範囲の下限（画面 px）。吸着を切っていても（`snapDistancePx=0`）、エッジ滑りで先の位置を
 * 確認できるようにする。
 */
const SLIDE_LOOKAHEAD_PX = 8;

/** `recordCommitRef` が持つ確定ハンドラの型（App.tsx 側の宣言と同型）。 */
type RecordCommit = (
  result: ProcessResult<MountDomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
) => void;

/**
 * 頂点と辺のハンドルを描画しているかを返す。描画条件と当たり判定条件は同じ入力を使い、
 * `mount/render.ts` と同じ 2 つの値で判定する。
 */
function handlesDrawnFor(s: {
  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
}): boolean {
  return s.mode !== EDIT_MODE.View && toolShowsVertexHandles(s.activeTool);
}

/** {@link createMountHitTest} の入力。 */
export interface MountHitTestOptions {
  /** 当たり判定が毎回読み直す唯一の U16 のセッションストア。 */
  readonly store: MountStore;
  /** カメラと表示領域の唯一の取得関数。描画と同じものを使う。 */
  readonly ports: AddHostPorts;
  /** 画面座標 → クライアント座標の逆変換に使う入力層の矩形。 */
  readonly hookTarget: HTMLElement;
  /** コンポーネント間で共有する可変の参照。編集プレビューの受け渡しに使う。 */
  readonly transients: MountTransients;
  /** FR-87 辺ハンドル追加が使う、プロジェクト共通の頂点 id 発行器。 */
  readonly nextVertexIdRef: MutableRefObject<(() => VertexId) | null>;
  /** U06 の差分書き戻しが使う、プロジェクト共通のリング id 発行器。 */
  readonly nextRingIdRef: MutableRefObject<(() => RingId) | null>;
  /** 確定した編集を 1 つの「元に戻す」単位として記録する関数。 */
  readonly recordCommitRef: MutableRefObject<RecordCommit | null>;
  /** 確定の検査が編集を拒否したとき、理由を結果の表示へ出す関数（設計書 §H.5）。App.tsx が設定する。 */
  readonly announceEditRefusalRef?: MutableRefObject<((reason: EditRefusalKind) => void) | null>;
  /**
   * 辺の中点をドラッグして、押した位置のまま離したとき、頂点を足さなかった理由を出す関数（教訓 5.86）。
   * App.tsx が設定する。引数は、辺の持ち主が線情報かどうか。線情報の辺には「隣の地物の中へは引けない」
   * という制約が無い（B174）。
   */
  readonly announceEdgeAddUnmovedRef?: MutableRefObject<((ownerIsLine: boolean) => void) | null>;
  /**
   * 「動かす」ツールで集約地物をドラッグして離したときに、移動できる対象が無い理由を画面へ表示する
   * 関数。確定には進まず、空の「元に戻す」履歴を積まない（教訓 5.24）。
   */
  readonly announceAggregateMoveBlockedRef?: MutableRefObject<
    ((block: AggregateMoveBlock) => void) | null
  >;
  /**
   * 「動かす」ツールで集約地物の移動を確定したことを画面へ表示する関数。
   * 移動した下位領域の数と、移動しなかった共有頂点の数を通知する。
   * より新しい年へも反映した場合は `carried` に値が入る。
   */
  readonly announceAggregateMovedRef?: MutableRefObject<
    | ((
        plan: AggregateMovePlan,
        carried: CarriedEdit | null,
      ) => void)
    | null
  >;
  /**
   * 頂点の移動と追加を、より新しい年の記録へも反映したことを画面へ出す関数。出さないと、この年しか
   * 直っていないように見える。
   */
  readonly announceCarryForwardRef?: MutableRefObject<((carried: CarriedEdit) => void) | null>;
  /** 確定処理（U13）が、穴や飛び地の形を壊す編集などを拒否したとき、理由を出す関数。App.tsx が設定する。 */
  readonly announceEditRejectionRef?: MutableRefObject<((rejected: RejectedResult) => void) | null>;
  /** 確定の計算を開始する関数。時間のかかる計算は分割して進め、結果は非同期で返る（B490）。 */
  readonly startEditProcess: StartEditProcess;
  /**
   * 確定処理（U13）がドラッグ編集を重なりで停止したときに、競合解決ダイアログを開く関数（B98 /
   * FR-29 / FR-62）。停止した結果、検出に使ったバインディング（「適用」処理の生成に使う）、
   * および編集提案を渡す。App.tsx が設定する。未設定の場合、停止した編集は記録されずに終了する。
   */
  readonly openEditConflictRef?: MutableRefObject<
    | ((
        pending: ConflictsPendingResult<MountDomainRoot>,
        binding: LiveConsistencyBinding<FeatureSnapshot>,
        proposal: EditProposal<FeatureSnapshot>,
      ) => void)
    | null
  >;
  /** 右クリックメニューを開く React 側の関数。 */
  readonly contextMenuOpenerRef: MutableRefObject<ContextMenuOpener | null>;
  /**
   * 現在キーボードフォーカスがある対象（設計書 §D.1）。ダイアログにフォーカスがある場合、右クリックは
   * 無視する。ツールが作成中の形を持つ場合は、メニューは開くが選択は変えない。判定は
   * `shell/focus-owner.ts` にある。
   */
  readonly focusOwnerRef: MutableRefObject<FocusOwner>;
  /**
   * ツールが作成中の形を持っているか。{@link focusOwnerRef} は、素性の入力中は `text` になって作成中の形を
   * 表せないので、別に渡す（`focus-owner.ts` の `promotesOnContextMenu`）。
   */
  readonly toolDraftRef: MutableRefObject<boolean>;
  readonly hasPropertyDraft?: () => boolean;
}

/** {@link createMountHitTest} の戻り値。U40 のディスパッチャへ渡す 4 つのポートを含む。 */
export interface MountHitTest {
  readonly hitTester: HitTester;
  readonly selectionPort: SelectionPort;
  readonly editSession: EditSessionPort;
  readonly contextMenu: ContextMenuPort;
  /**
   * 掴める距離にある頂点をすべて返す（設計書 §B.5）。`hitTester` と同じ `verticesNearPoint` で探す
   * （教訓 5.29）。
   */
  readonly probeVertexCandidates: (point: ScreenPoint) => readonly DescribedVertexCandidate[];
  /** 候補一覧から 1 つ選んだときの選択状態の更新関数。U22 と同じ形式の選択状態を生成する。 */
  readonly selectVertex: (featureId: FeatureId, vertexId: VertexId) => void;
}

/**
 * クリック解決（U22 の HitResult）と、それに続く選択・編集ドラッグ・右クリックメニューの
 * ポートをまとめて生成する。
 */
export function createMountHitTest(options: MountHitTestOptions): MountHitTest {
  const {
    store,
    ports,
    hookTarget,
    transients,
    nextVertexIdRef,
    nextRingIdRef,
    recordCommitRef,
    contextMenuOpenerRef,
    focusOwnerRef,
    toolDraftRef,
    hasPropertyDraft,
  } = options;

  // 当たり判定は、描画と同じ表示の解決と座標の変換を使う（教訓 5.29）。分割・リング編集・穴あけなどのツールの
  // 対象だけは、集約しない `leafAtPoint` で探す。集約地物の中の末端地物を直接選べるようにするためである
  // （HB3-16）。
  //
  // 画面座標を、そのフレームの描画に使ったカメラで世界座標へ変換する。当たり判定と選択で共有する。
  const surfaceToWorld = (point: ScreenPoint): WorldCoordinate => {
    const { camera, viewport } = ports.readCamera();
    return unprojectScreenToWorld(point, camera, viewport);
  };
  // 優先順位は、掴める距離の中で最も近い頂点、カーソルを含む末端地物（穴は通り抜ける）、近くの点情報か線情報の順。
  //
  // `listPick` は、候補の一覧から選んだ直後の 1 回だけ効く印。ディスパッチャは、どのボタンでも押すたびに
  // `hitTest` を 1 回呼ぶので、ここで取り出して消す。使うのは下の `editSession.begin` だけで、右クリックと
  // 選択には当たり判定の結果をそのまま渡す。
  const listPick = createListPickOnce();
  let pressPick: ListPick | null = null;
  const candidateContextOf = (): CandidateRelevantState => {
    const s = store.getState();
    return {
      domain: s.domain,
      currentTime: s.currentTime,
      mode: s.mode,
      activeTool: s.activeTool,
      displayControl: s.displayControl,
      filter: s.filter,
      camera: s.camera,
    };
  };
  const hitTester: HitTester = {
    hitTest: (point) => {
      pressPick = listPick.take();
      const s = store.getState();
      const { camera, viewport } = ports.readCamera();
      return liveHitTestAt(
        {
          root: s.domain,
          time: s.currentTime,
          // 描画と同じ表示集合で解決する。集約で隠れた末端地物や、描いていない頂点は拾わない（教訓 5.29）。
          displayControl: s.displayControl,
          // フィルターで隠れた地物は拾わず、その下に描かれた地物に当てる（FR-113）。
          filter: s.filter,
          // 描画と同じカメラで、頂点・点情報・線情報との近さを画面 px で測る。
          toScreen: (w) => projectWorldToScreen(w, camera, viewport),
          // 周回の複製としてだけ見えている地物も掴めるよう、描画と同じ周回数で探す。
          wrap: { camera, viewport },
          // 辺の中点を掴めるのは、辺ハンドルを描いている、選んでいる地物だけ（FR-87）。
          activeFeature: s.selection.activeFeature,
          // 見えていない頂点を掴ませない。描画（`mount/render.ts`）と同じ条件を使う（教訓 5.30）。
          handlesDrawn: handlesDrawnFor(s),
          point,
          // 掴める距離は画面倍率に合わせる（下限 8px。`grab-radius.ts`）。
          radiusPx: grabRadiusPx(camera, viewport),
        },
        // 世界座標での末端地物の包含判定に使うクリック位置の世界座標（レンダラーの逆変換）。
        surfaceToWorld(point),
      );
    },
  };
  // 選択の規則は U22 のリデューサーに任せ、結果を `restoreSelection` で書く。`setActiveFeature` だけを呼ぶと、
  // 古い頂点の選択が残る。
  //
  // 矩形選択の頂点は、クリックや描画と同じ集合から探す（FR-80 / 教訓 5.29）。
  const rectangleResolver: RectangleResolver = {
    verticesInRectangle: (a, b) => {
      const s = store.getState();
      // 描いていない頂点は、矩形選択の対象にしない（B114）。
      if (!handlesDrawnFor(s)) return null;
      // 周回の複製としてだけ見えている頂点も選べるよう、描画やクリックと同じ周回数で探す。
      const { camera, viewport } = ports.readCamera();
      return verticesInRectangle(
        {
          root: s.domain,
          time: s.currentTime,
          displayControl: s.displayControl,
          // フィルターで隠れた地物の頂点は選ばない（FR-113）。
          filter: s.filter,
          wrap: { camera, viewport },
          activeFeature: s.selection.activeFeature,
          vertexOwner: s.selection.vertexOwner,
        },
        a,
        b,
      );
    },
  };
  // 空いた所からのドラッグの間だけ、矩形選択の枠を描く（`withRubberBand`）。
  const selectionPort = withRubberBand(
    createLiveSelectionPort(
      {
        getSelection: () => store.getState().selection,
        restoreSelection: (sel) => store.getState().restoreSelection(sel),
        tryToggleMarkedFeature: (id) => {
          const s = store.getState();
          // 選択の道具で直せるときだけ。頂点操作の修飾キーや閲覧時の選択を変えない。
          if (s.mode !== EDIT_MODE.Edit || !isSelectTool(s.activeTool)) return false;
          if (id !== null && featureByIdAt(s.domain, s.currentTime, id) !== undefined) {
            s.toggleFeatureMark(id);
          }
          return true;
        },
      },
      surfaceToWorld,
      rectangleResolver,
    ),
    (band) => {
      transients.rubberBand = band;
      transients.scheduleEditPreviewRedraw();
    },
  );
  // 頂点と地物のドラッグの確定。追加・分割・競合解決と同じ `recordCommit` で、1 つの「元に戻す」にまとめる
  // （教訓 5.11）。ルートと年は、使うたびに読む（教訓 5.6）。
  //
  // 確定には、形を変える編集のバインディングを使い、増えた重なりだけを止める（B98）。エッジ滑りは掴んだ頂点の
  // 動きしか見ないので、引きずられた辺が隣を横切る形や、面情報の移動は、確定のときに止める（教訓 5.102）。
  const editAccess = {
    getRoot: () => store.getState().domain,
    // U06 の差分の書き戻しに使う ID 発行器。無いと `applyResolutionAt` が `undefined` を返し、競合を
    // 解決できない。`sharedMint` から後で代入されるので、呼ばれたときに読む。
    nextVertexId: () => nextVertexIdRef.current!(),
    nextRingId: () => nextRingIdRef.current!(),
  };
  // 確定と「元に戻す」の文言をツールごとに分ける（B138）。バインディングは作るときに操作名を決めるので、
  // ツールごとに 1 つずつ作る。集約地物の移動は、面情報の移動と同じツールとして扱う。
  const editBindings: Readonly<Record<EditTool, ReturnType<typeof createLiveShapeEditBinding>>> = {
    [EDIT_TOOL.VertexMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexMove),
    [EDIT_TOOL.FeatureMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.FeatureMove),
    [EDIT_TOOL.EdgeAdd]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexAdd),
  };
  const editSnapshotCtx = {
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
  };
  // ドラッグ中に毎フレーム使う、近くの末端地物の検索（HB3-20）。全地物を走査せず、U10 の RBush で絞る
  // （教訓 5.3 / 5.4）。境界の辺・ポリゴン・吸着の候補の頂点と、穴や飛び地の頂点を引くときの親の範囲を返す。
  const neighboursQuery = createNeighboursQuery({
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
    // 探す範囲を広げる幅を、世界座標の単位で返す（`zoom` は 1 度あたりの CSS px）。吸着するかどうかは、
    // `decideSnap` が画面座標で決める（FR-31）。
    snapWorldMargin: () => {
      const { camera } = ports.readCamera();
      if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) return 0;
      const px = store.getState().appSettings.snapDistancePx;
      // 吸着を切っていても（0px）、エッジ滑りのために最低限の先まで探す。探さないと、速いドラッグで頂点が薄い
      // 隣の領域を突き抜ける。同じ理由で、吸着の半径の上限（`snapRadiusPx`）では狭めない。
      const queryPx = Math.max(Number.isFinite(px) && px > 0 ? px : 0, SLIDE_LOOKAHEAD_PX);
      return queryPx / camera.zoom;
    },
  });
  const editSessionInner = createEditSessionPort<MountDomainRoot>({
    // 当たり判定や選択と同じ変換を使う。
    screenToWorld: surfaceToWorld,
    // 引いている頂点が属する、末端地物のリング。点情報と線情報は `undefined`。
    ringIdForVertex: (hit) =>
      ringIdForLeafVertex(editSnapshotCtx, hit.featureId, hit.vertexId),
    // 辺から足す頂点の ID を予約する（FR-87）。プロジェクト共通の発行器なので、ほかの ID とぶつからない
    // （教訓 5.37）。渡さないと、辺を押しても通常の選択になる。
    nextVertexId: () => nextVertexIdRef.current!(),
    // 動く頂点ごとに新しい ID を予約するための一覧（頂点の不変化）。集約地物は自分の頂点を持たないので、移動計画
    // から取る。外部と共有していて動かない頂点は含まない。
    featureVertexIds: (featureId) => {
      const s = store.getState();
      const aggregate = aggregateMoveAt(s.domain, s.currentTime, featureId);
      if (aggregate !== undefined) return aggregate.plan.movingVertexIds;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      return feature === undefined ? [] : featureVertexIds(feature);
    },
    // 地物全体の移動は、「地物移動」ツールで、選択中の地物をドラッグしたときだけ開始する（FR-88 /
    // HB3-8）。頂点の編集中に、地物全体が動くのを防ぐ。
    featureMoveAllowed: (hit) =>
      store.getState().activeTool === TOOL_ID.EditMove &&
      store.getState().selection.activeFeature === hit.featureId,
    // 選んだ頂点の 1 つを掴むと、選んだ頂点が全部一緒に動く（FR-80）。規則は U22 の `companionVertexIdsFor` にある。
    vertexSelection: () => store.getState().selection,
    // 離したときに読むが、値は押したときの年である。ドラッグ中の年の変更は `mount/input.ts` が止め、変わった
    // 場合は離す前に取り消す。`editSnapshotCtx`・近傍検索・`edgeClickPoint` も同じ読み方をする。
    anchorTime: () => store.getState().currentTime,
    currentState: () => store.getState().domain,
    // バインディングの `.ports` は検出処理が空なので渡さない。バインディングが提案に結び直して実行する
    // （B98 / 教訓 5.101）。
    startProcessFor: (tool) => (proposal, onFinished) =>
      options.startEditProcess(editBindings[tool], proposal, onFinished),
    // 編集後の完全なスナップショットを作る。離したときに吸着が残っていれば、`decideSharePairAtRelease` が
    // 吸着先の頂点と共有にする（HB3-20）。
    buildSnapshot: (session) => buildEditSnapshot(editSnapshotCtx, session),
    // 確定の検査が移動後の辺を調べるための、移動前のリング（連続した経度）。
    movingRings: (session) => buildMovingRings(editSnapshotCtx, session),
    // エッジ滑りと吸着（HB3-20）。`decideSnap` は候補との近さを画面の px で測るので、描画と同じ変換を渡す。
    worldToScreen: (world) => {
      const { camera, viewport } = ports.readCamera();
      return projectWorldToScreen(world, camera, viewport);
    },
    // 吸着距離（px、FR-110）に、地図上の度数の上限を通した半径（B102）。設定とズームは毎回読む（教訓 5.35）。
    snapDistancePx: () =>
      snapRadiusPx(store.getState().appSettings.snapDistancePx, ports.readCamera().camera.zoom),
    // 頂点を 1 つ引いているときだけ呼ばれる。地物の移動には、滑りや吸着の対象になる点が無い。
    neighboursAt: (preview, session) => neighboursQuery(preview, session),
    suppressedSnapTargets: (id, position, radius, project) => {
      const state = store.getState();
      return state.getUnshareSuppression().targets(state, id, position, radius, project,
        (former) => verticesAt(state.domain, state.currentTime).byId.get(former)?.coordinate);
    },
    snapSuppressionDrag: {
      begin: () => {
        const state = store.getState();
        state.getUnshareSuppression().beginDrag(state);
      },
      settle: (committed) => {
        const state = store.getState();
        state.getUnshareSuppression().settleDrag(state, committed);
      },
    },
    // 確定した編集を 1 つの「元に戻す」として記録し、選択を編集後の地物に合わせ直す（教訓 5.11）。
    // 何も変わらなければ記録しない。
    onReleased: (outcome, tool, session) => {
      // 理由を出さないと、離したのに何も起きないように見える。
      if (outcome.kind === RELEASE_OUTCOME.Refused) {
        options.announceEditRefusalRef?.current?.(outcome.reason);
        return;
      }
      // 押した位置のまま離した。線情報の辺には「隣の地物の中へは引けない」という文を出さない（B174）。
      if (outcome.kind === RELEASE_OUTCOME.NoOp && tool === EDIT_TOOL.EdgeAdd) {
        const s = store.getState();
        const ownerKind = featureByIdAt(s.domain, s.currentTime, session.target.featureId)?.kind;
        options.announceEdgeAddUnmovedRef?.current?.(ownerKind === FEATURE_KIND.Line);
        return;
      }
      if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
      // 穴や飛び地の形を壊す編集など。理由を出さないと、離したのに形が戻るだけになる。
      if (outcome.result.status === PROCESS_STATUS.Rejected) {
        options.announceEditRejectionRef?.current?.(outcome.result);
        return;
      }
      // 重なりで止まった（B98）。ここでは記録せず、ダイアログの［適用］で記録する。検出と同じバインディングを渡す。
      if (outcome.result.status === PROCESS_STATUS.ConflictsPending) {
        options.openEditConflictRef?.current?.(
          outcome.result,
          editBindings[tool],
          outcome.proposal,
        );
        return;
      }
      if (outcome.result.status !== PROCESS_STATUS.Committed) return;
      // より新しい年の記録を何本書き換えるかを、記録する前のプロジェクトで数える。判定は `applyEditProposal` と
      // 同じである。
      const carried = carriedEditOf(store.getState().domain, outcome.proposal);
      const featureId =
        outcome.proposal.snapshot.feature?.id ??
        outcome.proposal.snapshot.deletedFeatureId;
      // 動いた頂点と、隣と共有になった頂点は番号が変わるので、選択も付け替える。
      const vertexRenames = committedVertexRenames(outcome.result.state, outcome.proposal);
      const preference =
        featureId !== undefined
          ? { featureId, ...(vertexRenames !== undefined ? { vertexRenames } : {}) }
          : undefined;
      // 共有を解除した相手へすぐ吸着し直さないよう、吸着の抑止の対象も新しい番号に付け替える。吸着で共有に
      // なった分は含めない。
      const movedRenames = outcome.proposal.snapshot.movedVertexRenames;
      if (movedRenames !== undefined && movedRenames.size > 0) {
        const s = store.getState();
        s.getUnshareSuppression().rename(s, movedRenames);
      }
      // 記録するとルートが置き換わるので、画面へ出す件数は記録の前に取る。
      const aggregateMove =
        featureId === undefined
          ? undefined
          : aggregateMoveAt(store.getState().domain, outcome.proposal.anchorTime, featureId);
      // 再配色の基準にする歴史の錨は、提案が持つ確定した年で決める。
      recordCommitRef.current?.(outcome.result, preference, outcome.proposal.anchorTime);
      if (aggregateMove !== undefined) {
        options.announceAggregateMovedRef?.current?.(aggregateMove.plan, carried);
        return;
      }
      // 記録の後に出して、「頂点の移動を行いました」の文と置き換える。
      if (carried !== null) options.announceCarryForwardRef?.current?.(carried);
    },
    // ドラッグの開始・移動・終了・取り消しのたびに、いまのセッションを受け取って描き直す（HB3-4）。終了と
    // 取り消しでは null になり、次のフレームは確定済みの形を描く。
    onPreview: (session) => {
      transients.liveEditSession = session;
      transients.scheduleEditPreviewRedraw();
    },
    // 辺の中点の印をクリックしたら、その中点に頂点を足す。位置は、描いた印と同じ `computeHandles` から取る
    // （`edge-click.ts`）。
    edgeClickPoint: (session) => {
      const s = store.getState();
      return edgeAddMidpoint(
        resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
        session,
      );
    },
  });
  // ［動かす］ツールでは、選んでいる集約地物の下位領域を押しても、その集約地物を掴む。階層深度で開かれて枠線だけを
  // 描いているとき（B128）と、和集合の形が解けないときは、当たり判定が下位の地物を返すためである。
  // 上に描かれた点情報や線情報を押したときは、見えているほうを掴む（教訓 5.14）。
  const aggregateUnderPress = (hit: HitResult, point: ScreenPoint): HitResult => {
    const s = store.getState();
    const active = s.selection.activeFeature;
    if (
      hit.kind !== HIT_KIND.FeatureBody ||
      hit.featureId === active ||
      active === null ||
      s.activeTool !== TOOL_ID.EditMove
    ) {
      return hit;
    }
    const live = aggregateMoveAt(s.domain, s.currentTime, active);
    if (live === undefined) return hit;
    const kind = featureByIdAt(s.domain, s.currentTime, hit.featureId)?.kind;
    if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) return hit;
    const leaf = leafAtPoint(s.domain, s.currentTime, surfaceToWorld(point));
    return leaf !== null && live.plan.leaves.some((f) => f.id === leaf)
      ? { kind: HIT_KIND.FeatureBody, featureId: active }
      : hit;
  };
  // この押下で掴んだ集約地物。離したときに、動かせるものがあるかを確かめる。
  let pressedAggregateMove: FeatureId | null = null;
  const editSession: EditSessionPort = {
    begin: (pressed, point, modifiers) => {
      const s = store.getState();
      const hit = aggregateUnderPress(pressed, point);
      pressedAggregateMove =
        hit.kind === HIT_KIND.FeatureBody &&
        s.activeTool === TOOL_ID.EditMove &&
        s.selection.activeFeature === hit.featureId &&
        featureByIdAt(s.domain, s.currentTime, hit.featureId)?.kind ===
          FEATURE_KIND.Aggregate
          ? hit.featureId
          : null;
      const pick = pressPick;
      pressPick = null;
      // 一覧から選んだ直後のドラッグ 1 回だけ、選んだ頂点を最寄りの頂点より先に掴む。
      const preferred = preferListPick(
        hit,
        pick,
        modifiers,
        { context: candidateContextOf(), selection: store.getState().selection },
        () => probeNear(point),
      );
      return editSessionInner.begin(preferred, point, modifiers);
    },
    update: (point) => editSessionInner.update(point),
    release: (point, wasDrag) => {
      const aggregate = pressedAggregateMove;
      pressedAggregateMove = null;
      if (aggregate !== null && wasDrag) {
        const s = store.getState();
        const live = aggregateMoveAt(s.domain, s.currentTime, aggregate);
        const block = live === undefined ? null : aggregateMoveBlock(live.plan);
        if (block !== null) {
          editSessionInner.cancel();
          options.announceAggregateMoveBlockedRef?.current?.(block);
          return;
        }
      }
      editSessionInner.release(point, wasDrag);
    },
    cancel: () => {
      pressedAggregateMove = null;
      editSessionInner.cancel();
    },
  };
  // 右クリックのメニュー（FR-96）。左クリックと同じ書き込み経路で、右クリックした地物を選んでからメニューを開く
  // （教訓 5.11）。メニューは position:fixed なので、画面座標を `hookTarget` の矩形でクライアント座標へ戻す。
  const contextMenu = createLiveContextMenuPort({
    surfaceToClient: (point) => {
      const box = hookTarget.getBoundingClientRect();
      return { x: point.x + box.left, y: point.y + box.top };
    },
    promoteHit: (hit) => {
      const s = store.getState();
      // 地物を選ぶときは、頂点の選択をすべて外す。`setActiveFeature` だけを呼ぶと古い頂点の選択が残り、
      // 続く削除が別の地物の頂点を消してしまう。
      s.restoreSelection(promoteHitToSelection(s.selection, hit));
    },
    open: (request) => contextMenuOpenerRef.current?.open(request),
    // ダイアログがキーボードフォーカスを持っている間は、右クリックを無視する。ツールが作成中の形を
    // 保持しているだけなら、メニューは開き、選択だけを変えない（下の `promotes`。設計書 §I.3）。
    suspended: () => suspendsContextMenu(focusOwnerRef.current),
    promotes: () => !hasPropertyDraft?.() && promotesOnContextMenu({ toolDrawing: toolDraftRef.current }),
    // 押した点に当たる測量の線（設計書 §E.1）。8px の許容値は、ドメイン側が `zoom` で度に直して測る。
    probeSurveyLines: (point) => {
      const lines = store.getState().survey.lines;
      if (lines.length === 0) return [];
      const { camera, viewport } = ports.readCamera();
      const world = unprojectScreenToWorld(point, camera, viewport);
      return surveyLinesAt(lines, world, camera.zoom).map((hit) => hit.lineId);
    },
  });

  // 頂点の候補の一覧。`hitTester` と同じ入力を渡し、いま掴める頂点と一致させる。
  const probeNear = (point: ScreenPoint): readonly NearVertexCandidate[] => {
    const s = store.getState();
    const { camera, viewport } = ports.readCamera();
    return verticesNearPoint(
      {
        root: s.domain,
        time: s.currentTime,
        displayControl: s.displayControl,
        filter: s.filter,
        toScreen: (w) => projectWorldToScreen(w, camera, viewport),
        wrap: { camera, viewport },
        activeFeature: s.selection.activeFeature,
        handlesDrawn: handlesDrawnFor(s),
        point,
        // 当たり判定と同じ、掴める距離。
        radiusPx: grabRadiusPx(camera, viewport),
      },
      surfaceToWorld(point),
    );
  };
  // 一覧の行に出す座標と、その頂点を使っている地物の全部を足す（B42）。
  const probeVertexCandidates = (point: ScreenPoint): readonly DescribedVertexCandidate[] => {
    const s = store.getState();
    return describeNearVertices(
      resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
      probeNear(point),
    );
  };

  const selectVertex = (featureId: FeatureId, vertexId: VertexId): void => {
    const s = store.getState();
    // U22 の手順どおり、地物を選び直してからその頂点を 1 つ選択する。
    s.restoreSelection(
      replaceVertices(withActiveFeature(s.selection, featureId), featureId, new Set([vertexId])),
    );
    // 直後の左ドラッグ 1 回だけ、この頂点を最寄りの頂点より先に掴む。
    listPick.arm({ featureId, vertexId, context: candidateContextOf() });
  };

  return {
    hitTester,
    selectionPort,
    editSession,
    contextMenu,
    probeVertexCandidates,
    selectVertex,
  };
}
