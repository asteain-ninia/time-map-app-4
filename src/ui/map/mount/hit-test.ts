// 押した位置から対象を求め、選択・ドラッグ・右クリックのメニューへ渡す。描画と同じ形と、
// 同じ座標の変換を使う。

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
  selectionAfterListPick,
  type CandidateRelevantState,
  type DescribedVertexCandidate,
  type ListPick,
  type VertexSelectionView,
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
  withActiveFeature,
  type NextTargetPreference,
  type RectangleResolver,
} from '../../../domain/selection';
import type { TimePoint } from '../../../domain/time/time-point';
import type { MountDomainRoot, MountStore, MountTransients } from './shared';

/** 近くの地物を探す範囲の下限（px）。吸着を切っていても、エッジ滑りのために少し先まで調べる。 */
const SLIDE_LOOKAHEAD_PX = 8;

type RecordCommit = (
  result: ProcessResult<MountDomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
) => void;

/** 頂点と辺のハンドルを描いているか。`mount/render.ts` と同じ値で決める。 */
function handlesDrawnFor(s: {
  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
}): boolean {
  return s.mode !== EDIT_MODE.View && toolShowsVertexHandles(s.activeTool);
}

export interface MountHitTestOptions {
  readonly store: MountStore;
  /** カメラと表示領域の唯一の取得関数。描画と同じものを使う。 */
  readonly ports: AddHostPorts;
  /** 画面座標 → クライアント座標の逆変換に使う入力層の矩形。 */
  readonly hookTarget: HTMLElement;
  /** コンポーネント間で共有する可変の参照。編集プレビューの受け渡しに使う。 */
  readonly transients: MountTransients;
  /** 辺に頂点を足すときに使う、プロジェクト共通の頂点の番号。 */
  readonly nextVertexIdRef: MutableRefObject<(() => VertexId) | null>;
  /** プロジェクトで共通の、リングの ID の採番器。 */
  readonly nextRingIdRef: MutableRefObject<(() => RingId) | null>;
  /** 確定した編集を 1 つの「元に戻す」単位として記録する関数。 */
  readonly recordCommitRef: MutableRefObject<RecordCommit | null>;
  /** 確定の検査が編集を断ったときに、理由を表示する関数。App.tsx が設定する。 */
  readonly announceEditRefusalRef?: MutableRefObject<((reason: EditRefusalKind) => void) | null>;
  /** 辺の中点を押して動かさずに離したとき、頂点を追加しなかった理由を表示する関数。引数は線情報の辺かどうか。 */
  readonly announceEdgeAddUnmovedRef?: MutableRefObject<((ownerIsLine: boolean) => void) | null>;
  /** 集約地物を動かそうとして、動かせる対象がなかったときに理由を表示する関数。 */
  readonly announceAggregateMoveBlockedRef?: MutableRefObject<
    ((block: AggregateMoveBlock) => void) | null
  >;
  /** 集約地物を動かしたことを知らせる。動いた下位領域の数と、動かなかった共有頂点の数を渡す。 */
  readonly announceAggregateMovedRef?: MutableRefObject<
    | ((
        plan: AggregateMovePlan,
        carried: CarriedEdit | null,
      ) => void)
    | null
  >;
  /** 頂点の移動と追加を、より新しい年にも反映したことを知らせる。 */
  readonly announceCarryForwardRef?: MutableRefObject<((carried: CarriedEdit) => void) | null>;
  /** 確定が断られた理由を出す。 */
  readonly announceEditRejectionRef?: MutableRefObject<((rejected: RejectedResult) => void) | null>;
  /** 確定の計算を開始する関数。時間のかかる計算は分割して進め、結果は非同期で返る。 */
  readonly startEditProcess: StartEditProcess;
  /** 重なりで処理が止まったときに、解決画面を開く。未設定なら、記録せずに終了する。 */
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
  /** 今キーを受けているもの。ダイアログなら、右クリックを無視する。 */
  readonly focusOwnerRef: MutableRefObject<FocusOwner>;
  /**
   * 描きかけの形があるか。名前を入力している間は {@link focusOwnerRef} が `text` になって
   * 判別できないため、別に渡す。
   */
  readonly toolDraftRef: MutableRefObject<boolean>;
  readonly hasPropertyDraft?: () => boolean;
}

export interface MountHitTest {
  readonly hitTester: HitTester;
  readonly selectionPort: SelectionPort;
  readonly editSession: EditSessionPort;
  readonly contextMenu: ContextMenuPort;
  /** 掴める距離にある頂点の全部。 */
  readonly probeVertexCandidates: (point: ScreenPoint) => readonly DescribedVertexCandidate[];
  /** 候補の一覧から選んだ頂点を選択する。Shift で出した一覧なら、`shiftBase`（押す前の選択）へ加除する。 */
  readonly selectVertex: (featureId: FeatureId, vertexId: VertexId, shiftBase?: VertexSelectionView) => void;
}

/** 当たり判定・選択・編集のドラッグ・右クリックメニューをまとめて作る。 */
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

  // 画面の座標を、描画に使ったカメラで世界の座標へ直す。
  const surfaceToWorld = (point: ScreenPoint): WorldCoordinate => {
    const { camera, viewport } = ports.readCamera();
    return unprojectScreenToWorld(point, camera, viewport);
  };
  // 掴める距離でいちばん近い頂点、その点にある末端地物（穴は通り抜ける）、近くの点や線、
  // の順に調べる。
  //
  // `listPick` は、候補の一覧で選んだ直後の 1 回だけ効く。押すたびに `hitTest` が
  // 1 回呼ばれるので、ここで取り出して消す。使うのは `editSession.begin` だけ。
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
          // 描画と同じ表示集合で解決する。集約で隠れた末端地物や、描いていない頂点は拾わない。
          displayControl: s.displayControl,
          // フィルターで隠れた地物は拾わず、その下に描かれた地物に当てる。
          filter: s.filter,
          // 描画と同じカメラで、頂点・点情報・線情報との近さを画面 px で測る。
          toScreen: (w) => projectWorldToScreen(w, camera, viewport),
          // 周回の複製としてだけ見えている地物も掴めるよう、描画と同じ周回数で探す。
          wrap: { camera, viewport },
          // 辺の中点を掴めるのは、辺ハンドルを描画している選択中の地物だけ。
          activeFeature: s.selection.activeFeature,
          // 見えていない頂点を掴ませない。描画（`mount/render.ts`）と同じ条件を使う。
          handlesDrawn: handlesDrawnFor(s),
          point,
          // 掴める距離は画面倍率に合わせる（下限 8px。`grab-radius.ts`）。
          radiusPx: grabRadiusPx(camera, viewport),
        },
        // 末端地物の包含判定に使う、クリック位置の世界座標（レンダラーの逆変換）。
        surfaceToWorld(point),
      );
    },
  };
  // 結果は `restoreSelection` で反映する。`setActiveFeature` だけだと、前の頂点の選択が残る。
  // 矩形選択の頂点は、描画と同じ集合から探す。
  const rectangleResolver: RectangleResolver = {
    verticesInRectangle: (a, b) => {
      const s = store.getState();
      // 描いていない頂点は、矩形選択の対象にしない。
      if (!handlesDrawnFor(s)) return null;
      // 周回の複製としてだけ見えている頂点も選べるよう、描画やクリックと同じ周回数で探す。
      const { camera, viewport } = ports.readCamera();
      return verticesInRectangle(
        {
          root: s.domain,
          time: s.currentTime,
          displayControl: s.displayControl,
          // フィルターで隠れた地物の頂点は選ばない。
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
        restoreSelection: (sel) => store.getState().requestSelection(sel),
        tryToggleMarkedFeature: (id) => {
          const s = store.getState();
          // 選択ツールで編集できるときだけ対象とする。頂点操作の修飾キーや閲覧時の選択は変えない。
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
  // ドラッグの確定。`recordCommit` で 1 回分の「元に戻す」にする。プロジェクトと年は、
  // 使うたびに読む。
  //
  // 止めるのは、編集で増えた重なりだけ。エッジ滑りは掴んだ頂点しか見ないので、引きずられた辺が隣を
  // 横切る形は、ここで止める。
  const editAccess = {
    getRoot: () => store.getState().domain,
    // 重なりの解決で使う番号。ないと解決できない。後から設定されるため、呼ばれたときに参照する。
    nextVertexId: () => nextVertexIdRef.current!(),
    nextRingId: () => nextRingIdRef.current!(),
  };
  // 「元に戻す」に出す名前がツールごとに違うので、1 つずつ作る。集約地物の移動は、
  // 面の移動と同じものを使う。
  const editBindings: Readonly<Record<EditTool, ReturnType<typeof createLiveShapeEditBinding>>> = {
    [EDIT_TOOL.VertexMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexMove),
    [EDIT_TOOL.FeatureMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.FeatureMove),
    [EDIT_TOOL.EdgeAdd]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexAdd),
  };
  const editSnapshotCtx = {
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
  };
  // ドラッグ中に、近くの末端地物を調べる。毎フレーム動くので、索引で絞る。
  const neighboursQuery = createNeighboursQuery({
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
    getSnapDisplay: () => {
      const s = store.getState();
      return { control: s.displayControl, filter: s.filter };
    },
    // 探す範囲を広げる幅（度）。吸着するかは、`decideSnap` が px で決める。
    snapWorldMargin: () => {
      const { camera } = ports.readCamera();
      if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) return 0;
      const px = store.getState().appSettings.snapDistancePx;
      // 吸着が 0px でも、少し先まで探す。探さないと、速く引いたときに、頂点が細い隣の面を
      // 突き抜ける。同じ理由で、吸着の上限（`snapRadiusPx`）でも狭めない。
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
    // 辺に足す頂点の番号。渡さないと、辺を押しても選択になる。
    nextVertexId: () => nextVertexIdRef.current!(),
    // 動く頂点の一覧。それぞれに新しい番号を付ける。集約地物は自分の頂点を持たないので、
    // 移動の計画から取る。動かない共有頂点は入らない。
    featureVertexIds: (featureId) => {
      const s = store.getState();
      const aggregate = aggregateMoveAt(s.domain, s.currentTime, featureId);
      if (aggregate !== undefined) return aggregate.plan.movingVertexIds;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      return feature === undefined ? [] : featureVertexIds(feature);
    },
    // 地物ごと動かせるのは、［動かす］のツールで選択中の地物をドラッグしたときだけ。
    featureMoveAllowed: (hit) =>
      store.getState().activeTool === TOOL_ID.EditMove &&
      store.getState().selection.activeFeature === hit.featureId,
    // 選んだ頂点の 1 つを引くと、全部が一緒に動く。
    vertexSelection: () => store.getState().selection,
    // 離したときに読むが、押したときの年と同じ。ドラッグ中の年の変更は、`mount/input.ts` が止める。
    anchorTime: () => store.getState().currentTime,
    // `.ports` は重なりを調べないので渡さない。
    startProcessFor: (tool) => (proposal, onFinished) =>
      options.startEditProcess(editBindings[tool], proposal, onFinished),
    // 編集後の全体の記録。離したときに吸着していれば、吸着先の頂点を共有する。
    buildSnapshot: (session) => buildEditSnapshot(editSnapshotCtx, session),
    // 確定の検査が移動後の辺を調べるための、移動前のリング（連続した経度）。
    movingRings: (session) => buildMovingRings(editSnapshotCtx, session),
    // 吸着の近さを px で測るので、描画と同じ変換を渡す。
    worldToScreen: (world) => {
      const { camera, viewport } = ports.readCamera();
      return projectWorldToScreen(world, camera, viewport);
    },
    // 吸着距離（px）に、地図上の度数の上限を適用した半径。設定とズームは毎回取得する。
    snapDistancePx: () =>
      snapRadiusPx(store.getState().appSettings.snapDistancePx, ports.readCamera().camera.zoom),
    // 頂点を 1 つドラッグしているときだけ呼ばれる。地物の移動には、滑りや吸着の対象になる点がない。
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
    // 1 回分の「元に戻す」として記録し、選択を編集後の地物に合わせる。変化が無ければ記録しない。
    onReleased: (outcome, tool, session) => {
      // 理由を出さないと、離したのに何も起きないように見える。
      if (outcome.kind === RELEASE_OUTCOME.Refused) {
        options.announceEditRefusalRef?.current?.(outcome.reason);
        return;
      }
      // 押した位置のまま離した。線情報の辺には「隣の地物の中へは引けない」というメッセージを
      // 表示しない。
      if (outcome.kind === RELEASE_OUTCOME.NoOp && tool === EDIT_TOOL.EdgeAdd) {
        const s = store.getState();
        const ownerKind = featureByIdAt(s.domain, s.currentTime, session.target.featureId)?.kind;
        options.announceEdgeAddUnmovedRef?.current?.(ownerKind === FEATURE_KIND.Line);
        return;
      }
      if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
      // 穴や飛び地の形を壊す編集など。理由を表示しないと、離したのに形が戻るだけになる。
      if (outcome.result.status === PROCESS_STATUS.Rejected) {
        options.announceEditRejectionRef?.current?.(outcome.result);
        return;
      }
      // 重なりで止まった。記録するのは、解決の画面で［適用］を押したとき。
      if (outcome.result.status === PROCESS_STATUS.ConflictsPending) {
        options.openEditConflictRef?.current?.(
          outcome.result,
          editBindings[tool],
          outcome.proposal,
        );
        return;
      }
      if (outcome.result.status !== PROCESS_STATUS.Committed) return;
      // より新しい年の何個を書き換えるかは、記録する前に数える。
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
      // 共有を解いた相手にすぐ吸着しないよう、吸着させない頂点の番号も新しいものに直す。
      const movedRenames = outcome.proposal.snapshot.movedVertexRenames;
      if (movedRenames !== undefined && movedRenames.size > 0) {
        const s = store.getState();
        s.getUnshareSuppression().rename(s, movedRenames);
      }
      // 記録するとルートが置き換わるので、画面に表示する件数は記録の前に取得する。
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
    // ドラッグの状態が変わるたびに描き直す。終わると null が来る。
    onPreview: (session) => {
      transients.liveEditSession = session;
      transients.scheduleEditPreviewRedraw();
    },
    // 辺の中点の印を押したら、そこに頂点を追加する。位置は、描画した印と同じ `computeHandles` から
    // 取得する。
    edgeClickPoint: (session) => {
      const s = store.getState();
      return edgeAddMidpoint(
        resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
        session,
      );
    },
  });
  // ［動かす］では、選んでいる集約地物の下位領域を押しても、集約地物のほうを掴む。
  // 枠線だけを描いているときは、当たり判定が下位の地物を返すため。上にある点や線を押したときは、
  // そちらを掴む。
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
  // 右クリックのメニュー。押した地物を選んでから開く。メニューは position: fixed なので、
  // 位置を画面の座標へ直す。
  const contextMenu = createLiveContextMenuPort({
    surfaceToClient: (point) => {
      const box = hookTarget.getBoundingClientRect();
      return { x: point.x + box.left, y: point.y + box.top };
    },
    promoteHit: (hit) => {
      const s = store.getState();
      // 頂点の選択も外す。`setActiveFeature` だけだと残り、続く Delete が別の地物の頂点を消す。
      s.restoreSelection(promoteHitToSelection(s.selection, hit));
    },
    open: (request) => contextMenuOpenerRef.current?.open(request),
    // ダイアログが出ている間は、右クリックを無視する。描きかけの形があるだけなら、メニューは開き、
    // 選択は変えない。
    suspended: () => suspendsContextMenu(focusOwnerRef.current),
    promotes: () => !hasPropertyDraft?.() && promotesOnContextMenu({ toolDrawing: toolDraftRef.current }),
    // 押した点の近くにある、測量の線。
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
  // 一覧の行に出す座標と、その頂点を使っている地物の全部を足す。
  const probeVertexCandidates = (point: ScreenPoint): readonly DescribedVertexCandidate[] => {
    const s = store.getState();
    return describeNearVertices(
      resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
      probeNear(point),
    );
  };

  const selectVertex = (
    featureId: FeatureId,
    vertexId: VertexId,
    shiftBase?: VertexSelectionView,
  ): void => {
    const s = store.getState();
    s.requestSelection(
      selectionAfterListPick(withActiveFeature(s.selection, featureId), featureId, vertexId, shiftBase),
      // 直後の左ドラッグ 1 回だけ、この頂点を最寄りの頂点より先に掴む。
      () => listPick.arm({ featureId, vertexId, context: candidateContextOf() }),
    );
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
