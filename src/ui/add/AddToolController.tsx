// 地物の追加ツールの本体。ツールの切り替え・地図の操作・キー操作を {@link useAddTool} につなぎ、
// 描いている形を地図に出す。
//
// 確定のボタンはオプションバーに、名前などの入力欄は右サイドバーに出す。記録は、ホストから渡された
// `onCommitted` を通してだけ書き換える。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { useControlKeyWatch } from '../shell/useControlKeyWatch';
import type { ScreenToWorld } from '../shell/tool-ports';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import {
  ADD_TOOL_KIND,
  canCircleWorld,
  minVerticesFor,
  chosenParentOf,
  PARENT_TOP_LEVEL,
  parentSelection,
  placedVertices,
  readCircling,
  readPoleSpan,
  type AddProposal,
  type AddIdPorts,
  type AddToolKind,
  type ParentCandidate,
} from '../../domain/add/index';
import { SAME_WIDTH } from '../../domain/world-ring/pole-span';
import type { WorldCoordinate } from '../../domain/coordinate';
import { timePointKey } from '../../domain/anchor-id';
import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency/index';
import { MIN_LINE_VERTICES, type NewFeatureProperties } from '../../domain/feature';
import type { FeatureId, RingId, VertexId } from '../../domain/ids';
import type { SessionStore } from '../state/store';
import { EDIT_MODE, type SnapSettings, type ToolId } from '../state/session';

import { coerceGridSpacing } from '../../domain/basemap/grid';
import { buildAddPrimitives, type AddStyle } from '../../render/add-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import type { OptionBarStore } from '../shell/option-bar';
import { useOptionBarEpoch } from '../shell/useToolBarChrome';
import {
  DISCARD_REASON,
  DraftDiscardConfirm,
  escapeAsksBeforeDiscard,
  type DiscardReason,
} from '../shell/DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { formatTimePoint } from '../timeline/time-display';
import { useAddDrawingSelectionBaseline, useProjectDrawing } from '../shell/project-drawing';
import { selectionDisplacesDrawing, shouldAnnounceUnconfirmedDrawingExit } from '../shell/draft-selection';
import { useDraftGate } from '../shell/useDraftGate';
import { DRAFT_LOSS_CAUSE, useDraftTimeGate, type DraftLostHandler } from '../shell/useDraftTimeGate';

import { AddDraftStore, initialFieldsOf } from './add-draft-store';
import { CirclingButton } from './CirclingButton';
import { poleReachDeg, snapReachDeg } from './snap-reach';
import { SnapOptions } from './SnapOptions';
import { ADD_STRINGS, snapPreviewText, type SaveNavigationKind } from './strings';
import { addToolKindFor } from './tool-kind';
import { pointsOf } from '../../domain/world-ring/world-ring';
import type { AddSnapPorts, FacesContaining } from './snap-ports';
import { ADD_PHASE, useAddTool, type AddCommittedInfo, type StartAddProcess, type StartAddProcessWithProgress } from './useAddTool';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';
import { processProgressText } from '../shell/process-progress';

/**
 * 描いている形を捨ててよいかを聞いている間の状態。
 *
 * - `reason`: 聞いている理由。文と、捨てた後の動きが変わる。
 * - `keep`: 「このままにする」で、選択などを元へ戻す処理。
 * - `proceed`: 「捨てる」と答えたときに初めて行う切り替え（ツールの持ち替え・ロック）。
 *   先に切り替えると、切り替え先のツールの入力の層が確認の画面を覆い、ボタンを押せない。
 */
interface PendingDiscard {
  readonly reason: DiscardReason;
  readonly keep?: () => void;
  readonly proceed?: (discardedDraft?: string, approvedDiscard?: () => void) => void;
  readonly approvalOnly?: boolean | undefined;
}

/**
 * 確認画面で保留している操作の種類。無ければ null。保存が先に終わって確認が不要になったら、
 * 保留していた操作は行わず、実行されなかったことを通知する。
 */
function heldRequestKind(pending: PendingDiscard | null): SaveNavigationKind | null {
  if (pending === null || pending.proceed === undefined) return null;
  switch (pending.reason) {
    case DISCARD_REASON.Tool:
      return 'tool';
    case DISCARD_REASON.Time:
      return 'time';
    case DISCARD_REASON.Lock:
      return 'lock';
    default:
      return 'other';
  }
}

/** 描いている形を地図に出す口。 */
export interface AddDrawSink {
  /** 描いている形を差し替える。 */
  drawAdd(primitives: readonly DrawPrimitive[]): void;
}

export interface AddToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 記録の処理を始める関数。 */
  readonly startProcess: StartAddProcess<S>;
  readonly startProcessWithProgress?: StartAddProcessWithProgress<S>;
  /** id の採番。 */
  readonly ids: AddIdPorts;
  /** 輪の id の採番（面だけが使う）。 */
  readonly nextRingId: () => RingId;
  /** ポインタの位置を、世界の座標に直す。 */
  readonly screenToWorld: ScreenToWorld;
  /** 描いている形を出す先。 */
  readonly drawSink: AddDrawSink;
  /**
   * ホイールと左以外のボタン操作を、地図の移動・拡大縮小へ渡すインターフェース。描画中は入力の層が
   * 地図を覆うため、渡さないと地図を動かせない。
   */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * 確定した結果を、ホストに渡す。履歴・自動配色・未保存の印はホストが扱うので、
   * ここから直接ストアに書かない。
   */
  readonly onCommitted: (
    result: ProcessResult<S>,
    newFeatureId: FeatureId,
    committed?: AddCommittedInfo,
  ) => void;
  /**
   * 重なりが見つかったので、解決画面を開く。`unperformed` は、保存中に要求され、実行されなかった
   * 操作。解決画面が閉じたら、ホストから通知する。
   */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: AddProposal,
        unperformed?: SaveNavigationKind,
        /** 重なりの解決をやめたときに呼ぶ。点を打つ所へ戻る。 */
        resumeDrawing?: () => void,
      ) => void)
    | undefined;
  /**
   * 描いている形があるかを知らせる。ある間は、ホストがアプリ全体のショートカットを止める。
   * 止めないと、Ctrl+Z が最後の点と記録の両方を取り消す。
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /**
   * 破棄前の確認画面が開いた・閉じたことを通知する。開いている間に、保存や新規作成が
   * 実行されないようにするため。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 描画中の形を破棄したことを、破棄した頂点の数と一緒に通知する。ツールの切り替えやファイルを開く
   * 操作で、通知なしに消えないようにするため。
   */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを知らせる。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 保存によって確認が不要になり、保留していた操作（ツールの切り替え・年の移動・ロックなど）を行わなかった。 */
  readonly onPendingNavigationLost?: ((kind: SaveNavigationKind) => void) | undefined;
  /** 編集メニューの「元に戻す」が呼ぶ、最後の点を取り消す関数を知らせる。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /** 一覧で地物を選んで描いている形を捨てた後に、視点をその地物へ合わせる。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** いま見ている年の、上位領域の候補。 */
  readonly parentCandidates?: readonly ParentCandidate[] | undefined;
  /**
   * 描いた形を丸ごと含む面を、内側から順に返す関数。先頭を上位領域の既定にする。候補は絞らない。
   * 離れた面も、上位領域に選べるためである。
   */
  readonly facesContaining?: FacesContaining | undefined;
  readonly parentLand?: AddSnapPorts['parentLand'] | undefined;
  /** 近くの既存の頂点を探す。 */
  readonly resolveProximity?: AddToolControllerOptionalPorts['resolveProximity'];
  /** その座標が、内側か境界の上にある末端地物。 */
  readonly terminalsAt?: AddToolControllerOptionalPorts['terminalsAt'];
  /** 既存の頂点の、いまの記録での座標（無ければ null）。保存のときに吸着先を確かめる。 */
  readonly vertexBodyOf?: ((vertexId: VertexId) => WorldCoordinate | null) | undefined;
  /** 地物の表示名。吸着の予告に使う。見つからなければ、内部の id は出さない。 */
  readonly featureNameOf?: ((featureId: FeatureId) => string | null) | undefined;
  /**
   * 保存を遅らせるスケジューラー（{@link useDeferredCommit}）。省略時は 1 フレーム描画してから
   * 保存する。テストでは即座に保存するものを渡す。
   */
  readonly commitScheduler?: CommitScheduler | undefined;
  /** オプションバー。ツール名・対象・案内・設定・確定のボタンを出す。 */
  readonly optionBar?: OptionBarStore | undefined;
  /**
   * 「吸着」のポップオーバーが開いた・閉じたことを通知する。開いている間に、背後で取り消しや削除が
   * 実行されないようにするため。
   */
  readonly onSnapPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /** 右サイドバーに、入力欄を出す口。 */
  readonly addDraft?: AddDraftStore | undefined;
  /** 描いている形の見た目。 */
  readonly style?: AddStyle | undefined;
}

interface AddToolControllerOptionalPorts {
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind) => import('./useAddTool').AddProximityCandidate | null)
    | undefined;
  readonly terminalsAt?:
    | ((coordinate: WorldCoordinate) => readonly import('./useAddTool').AddTerminalHit[])
    | undefined;
}

/** 追加ツールの本体。地図に重ねる層の中に 1 つだけ置く。 */
export function AddToolController<S>(props: AddToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    nextRingId,
    screenToWorld,
    drawSink,
    parentCandidates,
    facesContaining,
    resolveProximity,
    terminalsAt,
    featureNameOf,
    optionBar,
    addDraft,
    style,
  } = props;
  const onDraftDiscarded = props.onDraftDiscarded;
  const onDraftLost = props.onDraftLost;
  const onFocusSelection = props.onFocusSelection;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const currentTime = useStore(store, (s) => s.currentTime);
  const gridSpacingRaw = useStore(store, (s) => s.projectSettings.gridSpacingDeg);
  const gridSpacing = coerceGridSpacing(gridSpacingRaw);

  const hostOnCommitted = props.onCommitted;
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const prevActiveRef = useRef<FeatureId | null>(activeFeature);
  const [pendingDiscard, setPendingDiscardState] = useState<PendingDiscard | null>(null);
  const pendingRef = useRef<PendingDiscard | null>(null);
  const setPendingDiscard = useCallback((next: PendingDiscard | null) => {
    // 保存の終わりと利用者の答えが同じ描画の間に来ても、最新の意思を読む。
    pendingRef.current = next;
    setPendingDiscardState(next);
  }, []);
  const onPendingNavigationLost = props.onPendingNavigationLost;
  // 保存による選択の変化を、利用者が別の地物を選んだと誤認させない。描画の順によっては「選択は
  // 新しい面、描いている形はまだある」状態が 1 回だけ発生し、破棄前の確認が一瞬表示されてしまう。
  // そのため、下の監視の基準を先に進める。
  const onCommitted = useCallback<typeof hostOnCommitted>(
    (result, featureId, committed) => {
      const unperformed = heldRequestKind(pendingRef.current);
      prevActiveRef.current = featureId;
      hostOnCommitted(result, featureId, committed);
      // 保存が先に終わると、破棄前の確認は閉じる。保留していた操作は、保存した直後の選択を
      // 変えてしまうので実行せず、実行しなかったことを通知する。
      if (result.status === PROCESS_STATUS.Committed && unperformed !== null) {
        onPendingNavigationLost?.(unperformed);
      }
    },
    [hostOnCommitted, onPendingNavigationLost],
  );
  // 保存が重なりで止まったときも同じ。通知は、重なりの解決画面が閉じてから出すので、ホストへ渡す。
  // 解決を中止したときに、点を打つ状態へ戻る関数も一緒に渡す。
  const resumeDrawingRef = useRef<() => void>(() => undefined);
  const hostOnConflicts = props.onConflicts;
  const onConflicts = useCallback<NonNullable<typeof hostOnConflicts>>(
    (result, proposal) => {
      hostOnConflicts?.(result, proposal, heldRequestKind(pendingRef.current) ?? undefined, () =>
        resumeDrawingRef.current(),
      );
    },
    [hostOnConflicts],
  );

  const snapSettings = useStore(store, (s) => s.snapSettings);

  const captureSaveGuard = useCallback(() => {
    const captured = store.getState();
    // 年を動かさない書き込みでは下書きを捨てないので、保存の照合も同じ値で行う。
    const capturedTimeKey = timePointKey(captured.currentTime);
    const fields = addDraft?.readReplacementFields();
    return (): boolean => {
      const live = store.getState();
      return live.domain === captured.domain && timePointKey(live.currentTime) === capturedTimeKey &&
        live.projectLoadNonce === captured.projectLoadNonce && live.mode === captured.mode &&
        live.activeTool === captured.activeTool && live.activeFeature === captured.activeFeature &&
        addDraft?.readReplacementFields() === fields;
    };
  }, [store, addDraft]);

  const add = useAddTool<S>({
    parentCandidates,
    facesContaining,
    parentLand: props.parentLand,
    currentTime,
    gridSpacing,
    ids,
    nextRingId,
    startProcess,
    ...(props.startProcessWithProgress === undefined ? {} : { startProcessWithProgress: props.startProcessWithProgress, captureSaveGuard }),
    onCommitted,
    onConflicts,
    ...(resolveProximity ? { resolveProximity } : {}),
    ...(terminalsAt ? { terminalsAt } : {}),
    ...(props.vertexBodyOf ? { vertexBodyOf: props.vertexBodyOf } : {}),
  });

  resumeDrawingRef.current = add.resumeDrawing;

  const activeKind: AddToolKind | null =
    mode === EDIT_MODE.Add ? addToolKindFor(activeTool) : null;
  const prevKindRef = useRef<AddToolKind | null>(null);

  // 描いている頂点の数。捨てた後では数えられないので、覚えておく。
  const draftSizeRef = useRef(0);
  // 重なりの解決で止まっている間は 0 と数える。頂点はもう保存の処理に渡してある。数えると、
  // 解決した直後に「描いている途中の頂点を捨てました」と出てしまう。
  const drawnCount = add.session === null ? 0 : placedVertices(add.session).length;
  draftSizeRef.current =
    add.phase === ADD_PHASE.ConflictPaused
      ? 0
      : add.phase === ADD_PHASE.PropertyForm
        ? (add.draft?.vertices.length ?? 0)
        : drawnCount;

  // 切り替える前のツール。「このままにする」で戻す先。
  const prevToolRef = useRef<ToolId | null>(activeTool);
  // 形を確定した後か。捨てると、描いた形と入力した内容を失う。
  const shapeConfirmed = add.phase === ADD_PHASE.PropertyForm || add.phase === ADD_PHASE.Rejected;
  // 名前などの入力欄に入力があるか。捨てたものを知らせるときに使う。
  const propertiesDirtyRef = useRef(false);
  const onPropertiesDirtyChange = useCallback((dirty: boolean) => {
    propertiesDirtyRef.current = dirty;
  }, []);
  useEffect(() => {
    if (!shapeConfirmed) propertiesDirtyRef.current = false;
  }, [shapeConfirmed]);
  /** 形を確定した後に、捨てると失うもの。確認の本文に出す。 */
  const heldText = (): string =>
    DRAFT_DISCARD_STRINGS.held(
      add.session?.tool === ADD_TOOL_KIND.Point
        ? DRAFT_DISCARD_STRINGS.heldPoint
        : DRAFT_DISCARD_STRINGS.heldShape(drawnCount),
      propertiesDirtyRef.current,
      addDraft?.typedName() ?? '',
    );
  /** いま捨てると失うものの文。確定したあとの形は頂点の数で言わない。 */
  const describeDraft = (): string => {
    if (shapeConfirmed) {
      return propertiesDirtyRef.current
        ? DRAFT_DISCARD_STRINGS.discardedShapeAndTyped
        : DRAFT_DISCARD_STRINGS.discardedShape;
    }
    return draftSizeRef.current > 0 ? DRAFT_DISCARD_STRINGS.discarded(draftSizeRef.current) : '';
  };
  // ツールの切り替えの effect は、段階が変わっても作り直さない。捨てる瞬間の文は、ref から読む。
  const describeDraftRef = useRef(describeDraft);
  describeDraftRef.current = describeDraft;
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  const loadNonceRef = useRef(projectLoadNonce);
  useEffect(() => {
    // ファイルを開いたときは、ツールとロックも同時に変わる。先にそれを判別し、確認せずに破棄して、
    // 破棄したことを通知する。
    if (loadNonceRef.current !== projectLoadNonce) {
      loadNonceRef.current = projectLoadNonce;
      const what = describeDraft();
      setPendingDiscard(null);
      prevKindRef.current = activeKind;
      prevToolRef.current = activeTool;
      prevActiveRef.current = store.getState().activeFeature;
      if (activeKind === null) add.resetForSwitch();
      else add.start(activeKind);
      if (what !== '') {
        onDraftLost?.(what, DRAFT_LOSS_CAUSE.ProjectSwitched, store.getState().currentTime);
      }
      return;
    }
    const prev = prevKindRef.current;
    if (activeKind === prev) return;
    // ツールの切り替えとロックでも、確定できる形があれば、捨てる前に聞く。形を確定して名前を
    // 入力している間も聞く。
    //
    // 重なりの解決で止まっている間は聞かない。そのときの切り替えは、利用者ではなくアプリが
    // 行っている。
    if (prev !== null && asksBeforeLosing) {
      // 確認が出ている間は、監視の基準を進めない。進めると、元へ戻した動きが新しい変化とみなされ、
      // 確認が閉じない。確認しないと決めたときは、確認が出ていても後始末をする。しないと、入力の
      // 層が無いまま動かなくなる。
      const restore = prevToolRef.current;
      const before = store.getState();
      const locked = before.mode === EDIT_MODE.View;
      // 切り替え先のツールは、「捨てる」と答えるまで使わない。使うと、その入力の層が確認の画面を
      // 覆う。
      const intended = before.activeTool;
      // ロックしたのなら、先に外す。`setMode` はツールを外すので、順序が要る。
      if (locked) store.getState().setMode(EDIT_MODE.Edit);
      store.getState().setActiveTool(restore);
      // 別の理由で確認が出ているなら、理由は変えない。ツールを元へ戻すのは同じ。
      if (pendingRef.current !== null) return;
      setPendingDiscard({
        reason: locked ? DISCARD_REASON.Lock : DISCARD_REASON.Tool,
        // 「このままにする」では何もしない。もう元へ戻してある。
        proceed: () => {
          const st = store.getState();
          if (locked) {
            st.setMode(EDIT_MODE.View);
            return;
          }
          st.setActiveTool(intended);
        },
      });
      return;
    }
    const previousTool = prevToolRef.current;
    prevKindRef.current = activeKind;
    prevToolRef.current = activeTool;
    // ツールの終了と選択の変化が同時に起きたとき（右クリックの［分割］など）に、下の監視処理が
    // 「描いている途中で別の地物を選んだ」と誤認しないようにする。
    if (activeKind === null) prevActiveRef.current = activeFeature;
    const lost = draftSizeRef.current;
    if (shouldAnnounceUnconfirmedDrawingExit(previousTool, store.getState(), lost)) {
      onDraftDiscarded?.(lost);
    }
    if (activeKind === null) {
      // 追加ツールを離れた。
      add.resetForSwitch();
    } else {
      add.start(activeKind);
    }
    // ツールの種類が変わったときだけ動かす。
  }, [activeKind, projectLoadNonce]);

  // 保存した後は、ツールを選んだまま待機する。すぐに描き始めた状態にすると、ツールが Ctrl+Z を受け
  // 取り、いま保存した追加を取り消せない。描き始めるのは、次に地図をクリックしたとき
  // （{@link onMapPointerDown}）。
  const armed = activeKind !== null && add.phase === ADD_PHASE.Idle && add.session === null;

  // 年が変わったときと、一覧で別の地物を選んだときの処理。描いている形は、その年とその選択のもとで
  // 描かれたものなので、残さない。年は月日まで見る。

  const cancelAction = add.cancel;
  const canCompleteNow = add.canComplete;
  // 重なりの解決で止まっている間は、描いている形として数えない。解決で追加した面が選択されると、
  // 破棄してよいかを確認してしまう。保存が拒否されたときは数える。
  const hasDraftNow =
    add.phase !== ADD_PHASE.ConflictPaused &&
    ((add.session?.vertices.length ?? 0) > 0 || shapeConfirmed);
  const asksBeforeLosing = hasDraftNow && (canCompleteNow || shapeConfirmed);
  useProjectDrawing(store, () =>
    asksBeforeLosing ? add.draft ?? add.session?.vertices ?? null : null,
  );
  useAddDrawingSelectionBaseline(store, () => prevActiveRef.current);

  useDraftGate(store, (proceed, _retainTool, reason, approvalOnly) => {
    if (reason === DISCARD_REASON.Lock && pendingRef.current !== null) return activeKind !== null;
    if (activeKind === null || !asksBeforeLosing) return false;
    setPendingDiscard({ reason: reason ?? DISCARD_REASON.Tool, proceed, approvalOnly });
    return true;
  });

  useDraftTimeGate({
    store,
    isBoardOpen: () => pendingRef.current !== null,
    hasDraft: hasDraftNow,
    asks: asksBeforeLosing,
    // 「このままにする」では、年が動いていないので何もしない。年だけ進めると、別の年の頂点で作った
    // 形を保存することになる。
    onAsk: (moveTime) => {
      setPendingDiscard({
        reason: DISCARD_REASON.Time,
        proceed: () => {
          moveTime();
          if (activeKind !== null) add.start(activeKind);
        },
      });
    },
    onDiscardSilently: () => {
      const what = describeDraft();
      cancelAction();
      return what;
    },
    onMovedAfterDiscard: (what) => {
      if (what !== '') onDraftLost?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
    },
    onRangeClamped: (time) => {
      const what = describeDraft();
      setPendingDiscard(null);
      cancelAction();
      if (activeKind !== null) add.start(activeKind);
      if (what !== '') onDraftLost?.(what, DRAFT_LOSS_CAUSE.RangeClamped, time);
    },
  });

  useEffect(() => {
    const prev = prevActiveRef.current;
    if (prev === activeFeature) return;
    // 確認が出ている間は、基準を進めない。
    if (pendingRef.current !== null) return;
    // 描いている途中で選択を外しただけでは、基準を変えない。変えると、同じ地物を選び直したときに
    // 「別の地物を選んだ」と判定する。描いている形が無ければ、空にする。
    if (activeFeature === null) {
      if (!hasDraftNow) prevActiveRef.current = null;
      return;
    }
    const displaced = selectionDisplacesDrawing(prev, activeFeature);
    if (displaced && asksBeforeLosing) {
      // 「このままにする」＝選択を戻す（視点も動かさない）。
      setPendingDiscard({
        reason: DISCARD_REASON.Select,
        keep: () => {
          store.getState().setActiveFeature(prev);
        },
      });
      return; // 基準は進めない。
    }
    prevActiveRef.current = activeFeature;
    if (!displaced) return; // 選択を外しただけ。
    if (!hasDraftNow) return;
    const lost = draftSizeRef.current;
    cancelAction();
    if (lost > 0) onDraftDiscarded?.(lost);
    onFocusSelection?.();
    // 確認が閉じたら見直すため、`pendingDiscard` も入れる。
  }, [
    activeFeature,
    hasDraftNow,
    asksBeforeLosing,
    pendingDiscard,
    cancelAction,
    onDraftDiscarded,
    onFocusSelection,
    store,
  ]);

  // 候補が変わったら、選んだ上位領域がまだ使えるかを確かめる。
  useEffect(() => {
    if (add.session === null) return;
    if (parentCandidates === undefined) return;
    add.revalidateParentSelection(parentCandidates);
    // 候補が変わったときだけ動かす。
  }, [parentCandidates, add.session, add.revalidateParentSelection]);

  useEffect(() => {
    drawSink.drawAdd(buildAddPrimitives(add.session, style, add.croppedArea));
  }, [add.session, add.croppedArea, drawSink, style]);

  // キー操作。名前などを入力している間も、Escape を受ける。
  useToolKeydown({
    active: add.phase === ADD_PHASE.Drawing || add.phase === ADD_PHASE.PropertyForm ||
      add.phase === ADD_PHASE.Rejected,
    confirmOpen: () => pendingRef.current !== null,
    escapeInEditable: true,
    onEscape: (e, { inEditable, target }) => {
      // 確認が出ていたら、Escape キーはその確認への回答として扱う。年や選択が変わって出た確認では
      // 「このままにする」、Escape で出た確認では「捨てる」。後者も「このままにする」にすると、
      // Escape キーを続けて押しても、確認が開いて閉じるだけで抜けられない。
      const pending = pendingRef.current;
      if (pending !== null) {
        e.preventDefault();
        if (pending.reason === DISCARD_REASON.Escape) {
          setPendingDiscard(null);
          const lost = draftSizeRef.current;
          const what = describeDraftRef.current();
          const inPropertyForm = add.phase === ADD_PHASE.PropertyForm;
          add.cancel();
          if (inPropertyForm && what !== '') {
            onDraftLost?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
          } else if (lost > 0) onDraftDiscarded?.(lost);
          return;
        }
        pending.keep?.();
        setPendingDiscard(null);
        return;
      }
      // 点を打っている間は、入力欄での Escape を受け付けない。その欄から抜ける操作だからである。
      // 名前を入力する間は、ツールの欄が右サイドバーにあるので受け付ける。
      if (inEditable && add.phase !== ADD_PHASE.PropertyForm) return;
      e.preventDefault();
      // 断られた画面の Escape は［戻って編集］と同じ。重なりの解決をやめたときと揃える。
      if (add.phase === ADD_PHASE.Rejected) {
        add.resumeDrawing();
        return;
      }
      // 名前などに入力があれば、欄の外で押した Escape でも、捨てる前に聞く。
      if (escapeAsksBeforeDiscard(
        add.phase === ADD_PHASE.PropertyForm && propertiesDirtyRef.current,
        inEditable,
        target?.pristine === true,
      )) {
        setPendingDiscard({ reason: DISCARD_REASON.Escape });
        return;
      }
      // 形を確定していて入力が無ければ、聞かずにやめる。
      if (add.phase === ADD_PHASE.PropertyForm) {
        const what = describeDraftRef.current();
        add.cancel();
        if (what !== '') {
          onDraftLost?.(what, DRAFT_LOSS_CAUSE.ToolSwitched, store.getState().currentTime);
        }
        return;
      }
      // 確定できる形があれば、捨てる前に聞く。
      if (add.canComplete) {
        setPendingDiscard({ reason: DISCARD_REASON.Escape });
        return;
      }
      add.cancel();
      return;
    },
    onOtherKey: (e) => {
      // ここから下のキーは、点を打っている間だけ。
      if (add.phase !== ADD_PHASE.Drawing) return;
      // Enter で確定する。確定できなければ、理由を出す。
      if (e.key === 'Enter') {
        e.preventDefault();
        add.completeShape();
        return;
      }
      if (undoesToolPoint(DRAFTING_TOOL.Add, e)) {
        e.preventDefault();
        add.undo();
      }
    },
    deps: [add.phase, add.cancel, add.undo, add.completeShape, add.canComplete, add.resumeDrawing, onDraftDiscarded, onDraftLost, store],
  });

  // 描いている形があるかをホストに通知し、ショートカットを無効にする。アプリ全体の Ctrl+Z のほうが
  // 先に届くため、ここでは止められない。
  const onDrawingChange = props.onDrawingChange;
  // 1 点も打っていない間は止めない。止めると、保存した直後の Ctrl+Z が届かない。
  const ownsDrawingKeys =
    add.phase !== ADD_PHASE.Idle &&
    (add.phase !== ADD_PHASE.Drawing || (add.session?.vertices.length ?? 0) > 0);
  // 1 点目の描画が見えた直後の Ctrl+Z も、アプリ全体に届く前にツールへ渡す。
  useReportDrawing(onDrawingChange, ownsDrawingKeys);

  // 点を打っていて、確認が出ていない間だけ、「元に戻す」で最後の点を取り消せるようにする。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const addPointUndo =
    add.phase === ADD_PHASE.Drawing &&
    (add.session?.vertices.length ?? 0) > 0 &&
    pendingDiscard === null
      ? add.undo
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.Add, addPointUndo);

  // 地図の操作。クリックで点を置き、移動で次の点を予告する。
  const pendingMoveRef = useRef<{
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
  } | null>(null);
  const moveFrameRef = useRef<number | null>(null);
  const lastPointerRef = useRef<typeof pendingMoveRef.current>(null);

  const reachDegAt = useCallback(
    (x: number, y: number): number => snapReachDeg(screenToWorld, snapSettings.tolerancePx, x, y),
    [screenToWorld, snapSettings.tolerancePx],
  );
  const poleReachDegAt = useCallback(
    (e: Parameters<typeof poleReachDeg>[2]): number => poleReachDeg(screenToWorld, snapSettings, e),
    [screenToWorld, snapSettings],
  );

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (add.phase !== ADD_PHASE.Drawing && !armed) return;
      // 左ボタンだけ。
      if (e.button !== undefined && e.button !== 0) return;
      // 保留中の移動処理を破棄する。残っていると、点を置いた後に実行され、置いたときに表示した
      // 断りの理由を消してしまう。
      if (moveFrameRef.current !== null) {
        cancelAnimationFrame(moveFrameRef.current);
        moveFrameRef.current = null;
      }
      pendingMoveRef.current = null;
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey === true };
      // 最初のクリックで描き始める。
      if (armed && activeKind !== null) add.start(activeKind);
      // `Ctrl` を押している間は、吸着しない。押しているかは、イベントから読む。
      add.placeAt(screenToWorld(e.clientX, e.clientY), e.ctrlKey === true, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [add.phase, add.placeAt, add.start, armed, activeKind, screenToWorld, reachDegAt, poleReachDegAt],
  );

  // 移動の処理は、1 フレームに 1 回にまとめる。動くたびに、吸着の判定と描き直しが走るためである。
  const previewAtRef = useRef(add.preview);
  previewAtRef.current = add.preview;
  const screenToWorldRef = useRef(screenToWorld);
  screenToWorldRef.current = screenToWorld;
  const reachDegAtRef = useRef(reachDegAt);
  reachDegAtRef.current = reachDegAt;
  const poleReachDegAtRef = useRef(poleReachDegAt);
  poleReachDegAtRef.current = poleReachDegAt;

  const dropPendingPreview = useCallback(() => {
    if (moveFrameRef.current !== null) cancelAnimationFrame(moveFrameRef.current);
    moveFrameRef.current = null;
    pendingMoveRef.current = null;
    lastPointerRef.current = null;
  }, []);
  useEffect(() => dropPendingPreview, [dropPendingPreview]);
  useEffect(() => {
    if (add.phase !== ADD_PHASE.Drawing) dropPendingPreview();
  }, [add.phase, dropPendingPreview]);

  const schedulePreview = useCallback((last: NonNullable<typeof pendingMoveRef.current>) => {
    lastPointerRef.current = last;
    pendingMoveRef.current = last;
    if (moveFrameRef.current !== null) return;
    moveFrameRef.current = requestAnimationFrame(() => {
      moveFrameRef.current = null;
      const pending = pendingMoveRef.current;
      pendingMoveRef.current = null;
      if (pending === null) return;
      previewAtRef.current(
        screenToWorldRef.current(pending.clientX, pending.clientY),
        pending.ctrlKey,
        reachDegAtRef.current(pending.clientX, pending.clientY),
        poleReachDegAtRef.current(pending),
      );
    });
  }, []);
  // 点を戻した後に、前の点の予告や断りを残さない。
  const countForPreview = add.session?.vertices.length ?? 0;
  const previousCountForPreview = useRef(countForPreview);
  useEffect(() => {
    const decreased = countForPreview < previousCountForPreview.current;
    previousCountForPreview.current = countForPreview;
    const last = lastPointerRef.current;
    if (decreased && add.phase === ADD_PHASE.Drawing &&
      last !== null && pendingRef.current === null) schedulePreview(last);
  }, [countForPreview, add.phase, schedulePreview]);

  const onMapPointerMove = useCallback(
    (e: { clientX: number; clientY: number; ctrlKey?: boolean }) => {
      if (add.phase !== ADD_PHASE.Drawing) return;
      schedulePreview({ clientX: e.clientX, clientY: e.clientY, ctrlKey: e.ctrlKey === true });
    },
    [add.phase, schedulePreview],
  );

  // ポインタが地図を出たら予約も最後の位置も捨てる。Ctrlで下見を戻さない。
  const clearPreviewOnLeave = add.clearPreview;
  const onMapPointerLeave = useCallback(() => {
    dropPendingPreview();
    clearPreviewOnLeave();
  }, [dropPendingPreview, clearPreviewOnLeave]);

  useControlKeyWatch(
    add.phase === ADD_PHASE.Drawing,
    (ctrlKey) => {
      const last = lastPointerRef.current;
      if (last === null || last.ctrlKey === ctrlKey || pendingRef.current !== null) return;
      // 同じフレームに移動があっても、最後のキーの状態でプレビューする。点を置くときは、クリックの
      // イベントから読む。
      schedulePreview({ ...last, ctrlKey });
    },
    onMapPointerLeave,
  );

  // ホイールと左以外のボタンは、地図の移動・拡大へ渡す。左ボタンはツールの入力。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  useEffect(() => {
    // 描いている形が無くなったら、確認を閉じる。
    if (!hasDraftNow) setPendingDiscard(null);
  }, [hasDraftNow]);

  useReportModal(props.onModalChange, pendingDiscard !== null);

  // オプションバーの中身が消されたときに、押し込み直すための番号。下の 4 つの effect が使う。
  const optionBarEpoch = useOptionBarEpoch(optionBar);
  useEffect(() => {
    if (optionBar === undefined) return;
    if (activeKind === null) return;
    return optionBar.claim({});
  }, [optionBar, activeKind]);

  const clearPreviewSnap = add.clearPreviewSnap;
  const setSnapSettings = useCallback(
    (patch: Partial<SnapSettings>): void => {
      store.getState().setSnapSettings(patch);
      // 吸着の設定を変えたら、予告を消す。残ると、切ったのに効いているように見える。
      clearPreviewSnap();
      // キーボードで設定を変え、カーソルが地図に残っているなら次の移動を待たない。
      const last = lastPointerRef.current;
      if (last !== null && pendingRef.current === null) schedulePreview(last);
    },
    [store, clearPreviewSnap, schedulePreview],
  );
  const changeGridSnap = add.toggleGridSnap;
  const toggleGridSnap = useCallback((on: boolean) => {
    changeGridSnap(on);
    const last = lastPointerRef.current;
    if (last !== null && pendingRef.current === null) schedulePreview(last);
  }, [changeGridSnap, schedulePreview]);
  const gridSnap = add.session?.gridSnap;

  // 「吸着」の設定欄。
  const onSnapPopoverOpenChange = props.onSnapPopoverOpenChange;
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    return optionBar.registerOptionSlot(
      'snap',
      <SnapOptions
        settings={snapSettings}
        onChange={setSnapSettings}
        gridSnap={gridSnap}
        onGridSnapChange={toggleGridSnap}
        // ツールを切り替えたら、ポップオーバーを閉じる。
        closeKey={activeKind}
        {...(onSnapPopoverOpenChange ? { onOpenChange: onSnapPopoverOpenChange } : {})}
      />,
    );
  }, [
    optionBar,
    optionBarEpoch,
    activeKind,
    snapSettings,
    setSnapSettings,
    gridSnap,
    toggleGridSnap,
    onSnapPopoverOpenChange,
  ]);

  const vertexCount = drawnCount;
  const previewSharedId = add.session?.previewSnap?.sharedCandidateId ?? null;
  const message = add.message;
  const messageIsRefusal = add.messageIsRefusal;
  const canComplete = add.canComplete;
  const completeShape = add.completeShape;
  const cancel = add.cancel;
  const undo = add.undo;
  const drawing = add.phase === ADD_PHASE.Drawing;
  const inPropertyForm = add.phase === ADD_PHASE.PropertyForm;
  const draftVertexCount = add.croppedArea === undefined ? add.draft?.vertices.length ?? 0 : pointsOf(add.croppedArea).length;
  const session = add.session;
  // 土地の側を選べる輪郭で、いま土地になっている側を示す文。
  const landSide = useMemo(() => {
    if (session === null || add.croppedArea !== undefined) return null;
    const side = readCircling(session)?.ring.poleSide;
    if (side !== undefined) return ADD_STRINGS.circlingState(side);
    const span = readPoleSpan(session);
    return span === null || span === SAME_WIDTH ? null : ADD_STRINGS.poleSpanState(span.narrow);
  }, [session, add.croppedArea]);
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    optionBar.setToolName(toolNameFor(activeKind));
    // 対象と案内は、段階に合わせて変える。
    optionBar.setTarget(
      null,
      landSide !== null
        ? ADD_STRINGS.targetLandSide(inPropertyForm ? draftVertexCount : vertexCount, landSide)
        : inPropertyForm
          ? ADD_STRINGS.targetVerticesConfirmed(draftVertexCount)
          : ADD_STRINGS.targetVertices(vertexCount),
    );
    optionBar.setNextStep(
      inPropertyForm
        ? (message ?? ADD_STRINGS.nextStepPropertyForm)
        : nextStepFor(activeKind, vertexCount, landSide !== null, message, previewSharedId, featureNameOf),
      [],
      null,
      messageIsRefusal,
    );
    // ［確定］は、点を打っている間だけ表示する。名前を入力している間は、［保存］が右
    // サイドバーにあるので［キャンセル］だけを表示する。確定した形は変わらないので、［1 つ戻す］も
    // 表示しない。重なりの解決で止まっている間は、どちらも表示しない。
    optionBar.setCommit(
      drawing
        ? [
            {
              id: 'complete',
              testId: 'add-complete',
              label: completeLabelFor(activeKind),
              disabled: !canComplete,
              onClick: completeShape,
            },
            { id: 'cancel', testId: 'add-cancel', label: ADD_STRINGS.cancel, onClick: cancel },
          ]
        : inPropertyForm
          ? [{ id: 'cancel', testId: 'add-cancel', label: ADD_STRINGS.cancel, onClick: cancel }]
          : [],
    );
  }, [
    optionBar,
    optionBarEpoch,
    activeKind,
    drawing,
    inPropertyForm,
    draftVertexCount,
    vertexCount,
    message,
    messageIsRefusal,
    previewSharedId,
    featureNameOf,
    canComplete,
    completeShape,
    cancel,
    landSide,
  ]);

  // 何年に記録されるかを、描いている間も出す。
  useEffect(() => {
    if (optionBar === undefined || activeKind === null) return;
    return optionBar.registerOptionSlot(
      'add-year',
      <span className="option-bar__muted" data-testid="add-record-year">
        {ADD_STRINGS.recordYear(formatTimePoint(currentTime))}
      </span>,
    );
  }, [optionBar, optionBarEpoch, activeKind, currentTime]);

  // ［1 つ戻す］。確定欄はボタン 2 つでいっぱいなので、設定欄に置く。
  useEffect(() => {
    if (optionBar === undefined || activeKind === null || !drawing) return;
    return optionBar.registerOptionSlot(
      'add-undo',
      <button
        type="button"
        className="option-bar__commit-button"
        data-testid="add-undo"
        disabled={vertexCount === 0}
        onClick={undo}
      >
        {ADD_STRINGS.undoVertex}
      </button>,
    );
  }, [optionBar, optionBarEpoch, activeKind, drawing, vertexCount, undo]);

  // ［一周の輪郭にする］（点が 1〜2 個のとき）と、［反対側にする］（土地の側を選べるとき）。
  const canCircle = session !== null && canCircleWorld(session);
  const circleWorldAction = add.circleWorld;
  const flipSide = add.flipLandSide;
  useEffect(() => {
    if (optionBar === undefined || activeKind === null || !drawing) return;
    if (landSide === null && !canCircle) return;
    return optionBar.registerOptionSlot(
      'add-circling',
      <CirclingButton circling={landSide !== null} idPrefix="add" onCircle={circleWorldAction} onFlip={flipSide} />,
    );
  }, [optionBar, optionBarEpoch, activeKind, drawing, landSide, canCircle, circleWorldAction, flipSide]);

  // 形を確定したら、名前などの入力欄を右サイドバーに出す。
  const chooseParent = add.chooseParent;
  const save = add.save;
  /** 保存は時間が掛かることがあるので、［保存］の文を変えてから始め、2 回目は受けない。 */
  const saveDeferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );
  const runSaveDeferred = saveDeferred.run;
  const runSave = useCallback(
    (properties: NewFeatureProperties) => {
      // 読み込み中は保存しない。断られた状態に移ると、やめるしかなくなる。
      if (store.getState().refuseEditDuringLoad()) return;
      if (props.startProcessWithProgress === undefined) runSaveDeferred(() => save(properties));
      else save(properties);
    },
    [runSaveDeferred, save, store, props.startProcessWithProgress],
  );
  const saveBusy = saveDeferred.busy || add.saving;
  const saveBusyLabel = add.progress !== null ? processProgressText(add.progress)
    : saveDeferred.busy ? ADD_STRINGS.saving : null;
  const phase = add.phase;
  const sessionTool = add.session?.tool;
  const defaultParentId = add.defaultParentId;

  // 点を打つ段階へ戻る前に、利用者が選んでいた上位領域。もう一度確定したら、既定値より優先して
  // 設定する。`undefined` は未選択、`null` は「最上位」を選択していたことを示す。
  const carriedFields = add.carriedFields;
  const carriedParentId = useMemo<FeatureId | null | undefined>(() => {
    const carried = carriedFields === null ? undefined : chosenParentOf(carriedFields.parent);
    if (carried === undefined || carried === null) return carried;
    return (parentCandidates ?? []).some((c) => c.featureId === carried) ? carried : undefined;
  }, [carriedFields, parentCandidates]);
  const formParentId = carriedParentId !== undefined ? carriedParentId : defaultParentId;

  useEffect(() => {
    if (phase !== ADD_PHASE.PropertyForm) return;
    if (carriedParentId !== undefined) {
      chooseParent(carriedParentId === null ? PARENT_TOP_LEVEL : parentSelection(carriedParentId), true);
      return;
    }
    if (defaultParentId === null) return;
    chooseParent(parentSelection(defaultParentId));
  }, [phase, defaultParentId, carriedParentId, chooseParent]);

  useEffect(() => {
    if (addDraft === undefined) return;
    // 自身の担当状態でなければ何もしない。この処理は分割・穴あけと共有のため、空にするとほかの
    // ツールの入力欄を消してしまう。
    if (phase !== ADD_PHASE.PropertyForm || sessionTool === undefined) return;
    addDraft.set({
      tool: sessionTool,
      parentCandidates: parentCandidates ?? [],
      defaultParentId: formParentId,
      currentTime,
      ...initialFieldsOf(carriedFields),
      onChooseParent: (featureId: FeatureId | null) =>
        chooseParent(featureId === null ? PARENT_TOP_LEVEL : parentSelection(featureId), true),
      onSave: runSave,
      onCancel: cancel,
      onDirtyChange: onPropertiesDirtyChange,
      busy: saveBusy,
      busyLabel: saveBusyLabel,
    });
    // ツールが外れるか下書きが消えたら、必ず入力欄を閉じる。
    return () => addDraft.set(null);
  }, [
    addDraft,
    phase,
    sessionTool,
    parentCandidates,
    defaultParentId,
    currentTime,
    chooseParent,
    runSave,
    saveBusy,
    saveBusyLabel,
    cancel,
    onPropertiesDirtyChange,
  ]);

  // 描いている間だけ、地図の上に入力の層を置く。
  return (
    <AddToolChrome
      add={add}
      armed={armed}
      inputActive={mode !== EDIT_MODE.View}
      pendingDiscard={pendingDiscard}
      held={shapeConfirmed ? heldText() : undefined}
      onKeepDraft={() => {
        pendingDiscard?.keep?.();
        setPendingDiscard(null);
      }}
      onDiscardDraft={() => {
        const lost = draftSizeRef.current;
        const what = describeDraft();
        const reason = pendingDiscard?.reason;
        const proceed = pendingDiscard?.proceed;
        setPendingDiscard(null);
        if (pendingDiscard?.approvalOnly && proceed !== undefined) {
          let consumed = false;
          proceed(undefined, () => {
            if (consumed) return;
            consumed = true;
            add.cancel();
            if (activeKind !== null) add.start(activeKind);
            if (shapeConfirmed && what !== '') {
              onDraftLost?.(what, DRAFT_LOSS_CAUSE.SelectionMoved, store.getState().currentTime);
            } else if (lost > 0) onDraftDiscarded?.(lost);
            prevKindRef.current = activeKind;
            prevToolRef.current = activeTool;
            prevActiveRef.current = activeFeature;
          });
          return;
        }
        add.cancel();
        const timeMoved = reason === DISCARD_REASON.Time;
        if (shapeConfirmed && !timeMoved && what !== '') {
          // 名前などを入力している間は、頂点の数では言えないので、失うものの文で言う。
          onDraftLost?.(
            what,
            reason === DISCARD_REASON.Select
              ? DRAFT_LOSS_CAUSE.SelectionMoved
              : DRAFT_LOSS_CAUSE.ToolSwitched,
            store.getState().currentTime,
          );
        } else if (lost > 0 && !timeMoved) onDraftDiscarded?.(lost);
        // 確認を表示している間に停止していた監視の基準を、現在の値に合わせる。合わせないと、切り
        // 替え先のツールが開始されない。
        prevKindRef.current = activeKind;
        prevToolRef.current = activeTool;
        prevActiveRef.current = activeFeature;
        // 待たせていた切り替えを、ここで行う。
        if (proceed !== undefined) {
          if (reason === DISCARD_REASON.Select && activeKind !== null) add.start(activeKind);
          proceed(reason === DISCARD_REASON.Tool || reason === DISCARD_REASON.Action ? what : undefined);
          // 年を動かしたときは、動いた後に知らせる。
          if (timeMoved && what !== '') {
            onDraftLost?.(what, DRAFT_LOSS_CAUSE.TimeMoved, store.getState().currentTime);
          }
          return;
        }
        if (activeKind !== null) add.start(activeKind);
        // 一覧で選んだのなら、視点を合わせる。
        if (reason === DISCARD_REASON.Select) onFocusSelection?.();
      }}
      onMapPointerDown={onMapPointerDown}
      onMapPointerMove={onMapPointerMove}
      onMapPointerLeave={onMapPointerLeave}
      onMapWheel={onMapWheel}
      onMapCameraPointerDown={onMapCameraPointerDown}
      onMapCameraPointerMove={onMapCameraPointerMove}
      onMapCameraPointerUp={onMapCameraPointerUp}
      onMapCameraPointerCancel={onMapCameraPointerCancel}
    />
  );
}

interface AddToolChromeProps {
  readonly add: ReturnType<typeof useAddTool>;
  /**
   * ツールを選んでいて、まだ 1 点も打っていない。最初のクリックで描き始めるので、この間も入力を
   * 受ける。
   */
  readonly armed: boolean;
  /** 捨ててよいかを聞いている最中の理由（聞いていなければ null）。 */
  readonly pendingDiscard: PendingDiscard | null;
  /** 形を確定した後に失うものの文。点を打っている間は無い。 */
  readonly held: string | undefined;
  /**
   * 編集できるか。ロックしたら、確認が出ている間でも入力の層を外す。外さないと、
   * ロックしているのに点を置ける。
   *
   * ツールを選んでいるかでは決めない。切り替えの確認が出ている間は一時的に選ばれていないので、
   * 確認に答えるまで地図が動かなくなる。
   */
  readonly inputActive: boolean;
  readonly onKeepDraft: () => void;
  readonly onDiscardDraft: () => void;
  readonly onMapPointerDown: (e: {
    clientX: number;
    clientY: number;
    button?: number;
    ctrlKey?: boolean;
  }) => void;
  readonly onMapPointerMove: (e: {
    clientX: number;
    clientY: number;
    ctrlKey?: boolean;
  }) => void;
  /** ポインタが地図を出た。 */
  readonly onMapPointerLeave: () => void;
  /** ホイールを、地図の拡大へ渡す。 */
  readonly onMapWheel: (e: {
    clientX: number;
    clientY: number;
    deltaY: number;
    deltaMode: number;
  }) => void;
  /** 左以外のボタンを、地図の移動へ渡す。 */
  readonly onMapCameraPointerDown: (e: PointerEvent) => void;
  readonly onMapCameraPointerMove: (e: PointerEvent) => void;
  readonly onMapCameraPointerUp: (e: PointerEvent) => void;
  readonly onMapCameraPointerCancel: (e: PointerEvent) => void;
}


function AddToolChrome(props: AddToolChromeProps): JSX.Element | null {
  const { add, armed, pendingDiscard } = props;

  if (!armed && (add.phase === ADD_PHASE.Idle || add.session === null)) {
    return null;
  }

  const isLine = add.session?.tool === ADD_TOOL_KIND.Line;

  return (
    <div className="add-tool" data-testid="add-tool" data-phase={add.phase}>
      {/* 地図の入力を受ける、透明な層。描いている間だけ置く。ホイールと左以外のボタンは、
         地図の移動・拡大へ渡す。 */}
      {(add.phase === ADD_PHASE.Drawing || armed) && props.inputActive && (
        <ToolInputBridge
          className="add-tool__input"
          testId="add-input-layer"
          onMapPointerDown={props.onMapPointerDown}
          onMapPointerMove={props.onMapPointerMove}
          onMapPointerLeave={props.onMapPointerLeave}
          onMapWheel={props.onMapWheel}
          onMapCameraPointerDown={props.onMapCameraPointerDown}
          onMapCameraPointerMove={props.onMapCameraPointerMove}
          onMapCameraPointerUp={props.onMapCameraPointerUp}
          onMapCameraPointerCancel={props.onMapCameraPointerCancel}
        />
      )}

      {/* 案内と断りの文は、オプションバーに出す。ここはテストが読むための隠し要素。 */}
      {add.message !== null && (
        <span data-testid="add-message" hidden>
          {add.message}
        </span>
      )}

      {/* 捨てる前の確認。 */}
      {pendingDiscard !== null && (
        <DraftDiscardConfirm
          idPrefix="add-draft-discard"
          reason={pendingDiscard.reason}
          vertexCount={add.session === null ? 0 : placedVertices(add.session).length}
          held={props.held}
          onKeep={props.onKeepDraft}
          onDiscard={props.onDiscardDraft}
        />
      )}

      {add.phase === ADD_PHASE.ConflictPaused && (
        <p data-testid="add-conflict-paused" role="status">
          {ADD_STRINGS.conflictPaused}
        </p>
      )}

      {add.phase === ADD_PHASE.Rejected && add.message !== null && (
        <div data-testid="add-rejected">
          <p role="alert">{add.message}</p>
          {/* 断られても描いた点と打った内容は失わない。点を打つ所へ戻って直せる。 */}
          <button type="button" data-testid="add-rejected-back" onClick={() => add.resumeDrawing()}>
            {ADD_STRINGS.backToDrawing}
          </button>
          <button type="button" data-testid="add-rejected-dismiss" onClick={() => add.cancel()}>
            {ADD_STRINGS.cancel}
          </button>
        </div>
      )}

      <span data-testid="add-vertex-count" hidden>
        {add.session === null ? 0 : placedVertices(add.session).length}
      </span>
      {isLine && <span data-testid="add-is-line" hidden />}
    </div>
  );
}

/** 面が閉じられるようになる頂点数（ドメインの規則をそのまま引く）。 */
const MIN_FACE_VERTICES = minVerticesFor(ADD_TOOL_KIND.Face);

function toolNameFor(kind: AddToolKind): string {
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      return ADD_STRINGS.toolNameFace;
    case ADD_TOOL_KIND.Line:
      return ADD_STRINGS.toolNameLine;
    case ADD_TOOL_KIND.Point:
      return ADD_STRINGS.toolNamePoint;
  }
}

function completeLabelFor(kind: AddToolKind): string {
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      return ADD_STRINGS.completeFace;
    case ADD_TOOL_KIND.Line:
      return ADD_STRINGS.completeLine;
    case ADD_TOOL_KIND.Point:
      return ADD_STRINGS.completePoint;
  }
}

/** オプションバーの案内の文。断った理由、吸着の予告、ふつうの案内の順に優先する。 */
function nextStepFor(
  kind: AddToolKind,
  vertexCount: number,
  choosesSide: boolean,
  message: string | null,
  previewSharedId: FeatureId | null,
  featureNameOf: ((featureId: FeatureId) => string | null) | undefined,
): string {
  if (message !== null) return message;
  if (previewSharedId !== null) return snapPreviewText(featureNameOf?.(previewSharedId) ?? null);
  switch (kind) {
    case ADD_TOOL_KIND.Face:
      if (choosesSide) return ADD_STRINGS.nextStepLandSide;
      if (vertexCount === 0) return ADD_STRINGS.nextStepFaceEmpty;
      // 3 点そろうまでは閉じられないので、Enter を案内しない（押しても断られる）。
      if (vertexCount < MIN_FACE_VERTICES) {
        return ADD_STRINGS.nextStepFaceMore(MIN_FACE_VERTICES - vertexCount);
      }
      return ADD_STRINGS.nextStepFace;
    case ADD_TOOL_KIND.Line:
      if (vertexCount === 0) return ADD_STRINGS.nextStepLineEmpty;
      if (vertexCount < MIN_LINE_VERTICES) {
        return ADD_STRINGS.nextStepLineMore(MIN_LINE_VERTICES - vertexCount);
      }
      return ADD_STRINGS.nextStepLine;
    case ADD_TOOL_KIND.Point:
      return vertexCount === 0 ? ADD_STRINGS.nextStepPointEmpty : ADD_STRINGS.nextStepPoint;
  }
}
