// 穴と飛び地を追加・削除するツールの画面。状態は {@link useRingEditTool} が管理し、ここでは地図の
// クリックとキー入力の伝達、描きかけの輪の描画、オプションバーへの案内・ボタンの表示を行う。記録は
// `onCommitted` を通してのみ変更する。

import { useCallback, useEffect, useMemo, useRef } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { useControlKeyWatch } from '../shell/useControlKeyWatch';
import { NOOP_COMMITTED, type ScreenToWorld, type FeatureAtPoint, type ResolveAnchorTime, type ResolveFeature, type ResolveVertexStore } from '../shell/tool-ports';
import { formatThisTime } from '../timeline/time-display';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
  useReportUndoPoint,
} from '../shell/useToolReports';
import { useTargetPromotion } from '../shell/useTargetPromotion';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { AddToolKind } from '../../domain/add/index';
import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { FeatureSnapshot } from '../../domain/editing/index';
import { canFlipRingSide, placedRing, readRingCircling, vertexReuse, type RingIdPorts } from '../../domain/ring-edit/index';
import { canCircleDraft, VERTEX_REUSE } from '../../domain/world-ring/circling-draft';
import { coerceGridSpacing } from '../../domain/basemap/grid';

import { buildRingEditPrimitives, type RingEditStyle } from '../../render/ring-edit-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import type { SessionStore } from '../state/store';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import {
  DISCARD_REASON,
  DraftGuardConfirm,
} from '../shell/DraftDiscardConfirm';
import { useDraftSwitchGuard, type DraftSwitchGuard } from '../shell/useDraftSwitchGuard';
import type { DraftLostHandler } from '../shell/useDraftTimeGate';
import { useReleaseGoneTarget } from '../shell/useReleaseGoneTarget';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';
import { PROPERTY_STRINGS } from '../property/messages';
import { RING_KIND, type RingKind } from '../../domain/ring';
import { CirclingButton } from '../add/CirclingButton';
import { poleReachDeg, snapReachDeg } from '../add/snap-reach';
import { SnapOptions } from '../add/SnapOptions';
import { ADD_STRINGS, snapPreviewText } from '../add/strings';
import type { AddProximityCandidate } from '../add/useAddTool';
import type { SnapSettings } from '../state/session';

import { RING_EDIT_STRINGS } from './strings';
import {
  RING_EDIT_FLOW,
  RING_EDIT_SUBMODE,
  useRingEditTool,
  type ResolveCurrent,
  type StartRingEditProcess,
} from './useRingEditTool';

/** 描きかけの輪を地図に描く口。 */
export interface RingEditDrawSink {
  drawRingEdit(primitives: readonly DrawPrimitive[]): void;
}

/** 何も描かない口（テスト用）。 */
export const NO_RING_EDIT_DRAW_SINK: RingEditDrawSink = {
  drawRingEdit() {
  },
};

export interface RingEditToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の、名前を引く関数。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** オプションバー。［確定］などはここに出す。 */
  readonly optionBar?: OptionBarStore | undefined;
  /** 確定の手続きを始める関数。 */
  readonly startProcess: StartRingEditProcess<S>;
  /** 番号を作る関数。 */
  readonly ids: RingIdPorts;
  /** id から地物を引く。 */
  readonly resolveFeature: ResolveFeature;
  /** 頂点の表を引く。 */
  readonly resolveStore: ResolveVertexStore;
  /** 確定する年（今の年）。 */
  readonly anchorTime: ResolveAnchorTime;
  readonly current: ResolveCurrent<S>;
  /** 画面の座標を、地図の座標にする。 */
  readonly screenToWorld: ScreenToWorld;
  /** その点にある末端の地物の id。 */
  readonly featureAtPoint: FeatureAtPoint;
  /**
   * 近くにある既存の頂点。無ければ null。［面を追加］と同じもの（`ui/add/snap-ports.ts`）。
   * 渡さなければ吸着しない。
   */
  readonly resolveProximity?:
    | ((raw: WorldCoordinate, tool: AddToolKind, exclude?: ReadonlySet<VertexId>) => AddProximityCandidate | null)
    | undefined;
  /** 地物の表示名（吸着の予告「「◯◯」の頂点に合わせます」に使う）。 */
  readonly featureNameOf?: ((featureId: FeatureId) => string | null) | undefined;
  /** 「吸着」の設定のパネルの開閉を伝える口（［面を追加］と同じ）。 */
  readonly onSnapPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /**
   * 最後の外周を消すと地物がその年から消える場合、より新しい年で再び現れる年を返す。無ければ null。
   * 消えるのは次の歴史の錨までなので、「消えます」だけでは誤りになる。
   */
  readonly describeReappearsAfterDelete?: ((featureId: FeatureId) => string | null) | undefined;
  /**
   * 最後の外周を消すと地物がその年から消えるとき、下位領域が無くなって一緒に消える上位領域の文。
   * 無ければ空。
   */
  readonly describeEmptiedAfterDelete?: ((featureId: FeatureId) => readonly string[]) | undefined;
  /** 描きかけの輪を描く口。 */
  readonly drawSink?: RingEditDrawSink | undefined;
  /** ホイールと中ボタンを、地図の移動・拡大へ渡す。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /** 確定した。`endsJoined` は `useRingEditTool` を見る。 */
  readonly onCommitted?:
    | ((result: ProcessResult<S>, snapshot: FeatureSnapshot, endsJoined: boolean) => void)
    | undefined;
  /** 重なりが見つかった。解決の画面を出す。`resume` は `useRingEditTool` を見る。 */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: EditProposal<FeatureSnapshot>,
        drawnShape: boolean,
        resume: () => void,
        endsJoined: boolean,
      ) => void)
    | undefined;
  /**
   * 途中かを伝える。真の間、ホストは全体のショートカットを止める。止めないと、Ctrl+Z が二重に
   * 効き、Delete が対象の地物を消す。
   */
  readonly onDrawingChange?: ((drawing: boolean, target?: FeatureId) => void) | undefined;
  /**
   * 描きかけを捨てるかの確認ダイアログが開閉したことを通知する。`onDrawingChange` とは分ける。確認
   * ダイアログの表示中は、Ctrl+S も通さない。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /**
   * 輪を消す前の確認が、開いた・閉じたことを伝える。`onModalChange` と同じコールバックにすると、
   * 片方が閉じたときに、もう片方の印まで消える。
   */
  readonly onImpactModalChange?: ((open: boolean) => void) | undefined;
  /** 捨てた点の数を伝える（状態行に出す）。 */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 一覧で別の地物を選んで下書きを片付けたあとに視点を合わせる口。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** 選択を変更すると確認が必要になる下書きがあるかを通知する。確認画面の表示中は地図を動かさないため。 */
  readonly onDraftHeldChange?: ((held: boolean) => void) | undefined;
  /** Ctrl+Z をこのツールが受けるか。受けない間は、ホストが全体の「元に戻す」を通す。 */
  readonly onUndoPointChange?: ((hasPoint: boolean) => void) | undefined;
  /** 点を戻す関数を伝える（編集メニューの「元に戻す」が使う）。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /** 掴んでいた面がいまの年に居なくなり、手放したことを伝える口。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
  /** 描き方。 */
  readonly style?: RingEditStyle | undefined;
}

/** 最後の外周を消すときの文。後の年の記録で再び現れるなら、その年も言う（1-8 と同じ形）。 */
function lastTerritoryLine(at: string, reappearsLabel: string | null): string {
  return reappearsLabel === null
    ? PROPERTY_STRINGS.ringDeleteLineLastTerritory(at)
    : PROPERTY_STRINGS.ringDeleteLineLastTerritoryReappears(at, reappearsLabel);
}

/** 輪の種類の、画面に出す名前。 */
function ringKindLabel(kind: RingKind): string {
  return kind === RING_KIND.Hole
    ? RING_EDIT_STRINGS.ringKindHole
    : RING_EDIT_STRINGS.ringKindTerritory;
}

export function RingEditToolController<S>(
  props: RingEditToolControllerProps<S>,
): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    resolveFeature,
    resolveStore,
    anchorTime,
    current,
    screenToWorld,
    featureAtPoint,
    onConflicts,
    style,
  } = props;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  const onCommitted = props.onCommitted ?? NOOP_COMMITTED;
  const drawSink = props.drawSink ?? NO_RING_EDIT_DRAW_SINK;

  // グリッドの間隔。［面を追加］と同じ設定を使う。
  const gridSpacingRaw = useStore(store, (s) => s.projectSettings.gridSpacingDeg);
  const gridSpacing = coerceGridSpacing(gridSpacingRaw);

  const { promoteTargetSelection, unpromoteOwnTarget, forgetOwnPromotion } =
    useTargetPromotion(store);

  // ［キャンセル］では、ツールごとやめる。対象だけを外すと、ボタンは押されたままで、
  // もう一度押しても始まらない。
  //
  // Escape はここを通らない。1 回で 1 段だけ戻り、ツールをやめるのは `shell/escape-ladder.ts` が
  // 行う。
  const releaseToolOnCancel = useCallback(() => {
    unpromoteOwnTarget();
    store.getState().setActiveTool(null);
  }, [unpromoteOwnTarget, store]);

  const ring = useRingEditTool<S>({
    resolveFeature,
    resolveStore,
    anchorTime,
    current,
    ids,
    gridSpacing,
    resolveProximity: props.resolveProximity,
    startProcess,
    onCommitted,
    onTargetSelected: promoteTargetSelection,
    onCancelled: releaseToolOnCancel,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // 確定できる輪（3 点以上）があれば、ツールを切り替える前に確認する
  // （`shell/useDraftSwitchGuard`）。
  //
  // 重なりの解決を待っている間は 0 と数える。その点はもう確定の手続きに渡してあるので、
  // 数えると「頂点 4 個を捨てました」と誤って出る。
  const drawnCount = ring.draft === null ? 0 : placedRing(ring.draft).length;
  const ringVertexCount = ring.flow === RING_EDIT_FLOW.ConflictPaused ? 0 : drawnCount;
  const ringGuard: DraftSwitchGuard = useDraftSwitchGuard({
    store,
    toolId: TOOL_ID.EditRing,
    asksOnToolSwitch: ring.canConfirm,
    drawingIdentity: ring.draft?.vertices,
    heldTargetId: ring.targetId,
    vertexCount: ringVertexCount,
    onArm: ring.start,
    onDisarm: ring.resetForSwitch,
    // Escape の「捨てる」で、1 段戻る。
    onDiscardPoints: () => {
      if (ring.draft !== null && ring.draft.vertices.length > 0) {
        ring.discardDraftVertices();
        return;
      }
      ring.releaseTarget();
      unpromoteOwnTarget();
    },
    // 年の移動の［破棄する］は頂点列だけ。対象を掴んだまま（居ない年なら下の見張りが手放す）。
    onDiscardForTimeMove: ring.discardDraftVertices,
    onDraftDiscarded: props.onDraftDiscarded,
    onDraftLost: props.onDraftLost,
    onFocusSelection: props.onFocusSelection,
    onDraftHeldChange: props.onDraftHeldChange,
  });

  useReleaseGoneTarget({
    store,
    targetId: ring.targetId,
    resolveFeature,
    guard: ringGuard,
    watching: ring.flow !== RING_EDIT_FLOW.Idle && ring.flow !== RING_EDIT_FLOW.ConflictPaused,
    releaseTarget: ring.releaseTarget,
    forgetOwnPromotion,
    onTargetGone: props.onTargetGone,
  });

  // 状態が変わるたびに描き直す。空なら、地図から消える。
  useEffect(() => {
    drawSink.drawRingEdit(buildRingEditPrimitives(ring.draft, style, ring.draftBreak?.edges));
  }, [ring.draft, ring.draftBreak, drawSink, style]);

  // 面を選んでいる間は、常に Ctrl+Z を受け付ける。点があれば 1 つ戻し、無ければ面の選択を外す。
  // 削除のときは受け付けない。
  const ringHasUndoPoint = ring.draft !== null;
  const onUndoPointChange = props.onUndoPointChange;
  // 面を掴んだ直後の Ctrl+Z も大域へ漏らさない。
  useReportUndoPoint(onUndoPointChange, ringHasUndoPoint);

  // 編集メニューの「元に戻す」。点があり、確認の画面が出ておらず、重なりの解決を待っていない
  // 間だけ、点を 1 つ戻す。点が無いときの、面を外す操作はメニューに載せない。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const ringPointUndoOrNull =
    ring.draft !== null &&
    ring.draft.vertices.length > 0 &&
    ring.flow !== RING_EDIT_FLOW.Idle &&
    ring.flow !== RING_EDIT_FLOW.ConflictPaused &&
    ringGuard.pending === null
      ? ring.undoLastVertex
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.RingEdit, ringPointUndoOrNull);

  const onDrawingChange = props.onDrawingChange;
  // 重なりの解決を待っている間は、キーを受け付けない。受け付けると、解決画面の裏で Escape により
  // 下書きが破棄され、Ctrl+Z により点が減ってしまう。
  useToolKeydown({
    active: ring.flow !== RING_EDIT_FLOW.Idle && ring.flow !== RING_EDIT_FLOW.ConflictPaused,
    confirmOpen: () => ringGuard.pending !== null,
    escapeInEditable: false,
    onEscape: (e) => {
      // Escape は 1 回で 1 段だけ戻る。
      //
      //   0. 確認の画面が出ている → それに答える。ツールの切り替えで出たなら「続ける」、
      //      Escape で出たなら「捨てる」。
      //   1. 点がある → 点を全部捨てる。3 点以上なら、先に確認する。
      //   2. 対象を選んでいる → 対象を外す。
      //   3. 何も無い → 何もせず、`shell/escape-ladder.ts` に任せる。ここで止めると、
      //      ツールをやめられない。
      if (ringGuard.pending !== null) {
        e.preventDefault();
        if (ringGuard.pending === DISCARD_REASON.Escape) ringGuard.discard();
        else ringGuard.keep();
        return;
      }
      if (ring.draft !== null && ring.draft.vertices.length > 0) {
        e.preventDefault();
        // 3 点以上あれば、先に確認する。
        if (ring.canConfirm) {
          ringGuard.askOnEscape();
          return;
        }
        ring.discardDraftVertices();
        return;
      }
      if (ring.targetId !== null) {
        e.preventDefault();
        ring.releaseTarget();
        unpromoteOwnTarget();
        return;
      }
      return;
    },
    onOtherKey: (e) => {
      // 点が無いときの Ctrl+Z は、面を外して選び直しへ戻る。分割と穴あけでは、点が無ければ全体の
      // 「元に戻す」になる。Ctrl+Shift+Z はやり直しなので受けない。
      if (ringHasUndoPoint && undoesToolPoint(DRAFTING_TOOL.RingEdit, e)) {
        e.preventDefault();
        if (ring.draft !== null && ring.draft.vertices.length > 0) {
          ring.undoLastVertex();
          return;
        }
        ring.releaseTarget();
        unpromoteOwnTarget();
      }
    },
    deps: [
      ring.flow,
      ring.draft,
      ring.targetId,
      ring.discardDraftVertices,
      ring.releaseTarget,
      ring.undoLastVertex,
      ring.canConfirm,
      ringHasUndoPoint,
      unpromoteOwnTarget,
      ringGuard,
    ],
  });

  // 途中かをホストへ伝える。
  useReportDrawing(
    onDrawingChange,
    ring.flow !== RING_EDIT_FLOW.Idle && ring.targetId !== null,
    ring.targetId,
  );

  // 確認の画面が出ているかを、別に伝える。
  useReportModal(props.onModalChange, ringGuard.pending !== null);

  // オプションバーに、案内とボタンを出す。ボタンの列には 2 つしか入らないので、
  // ［確定］［キャンセル］だけを置き、残りは設定の側に置く。
  const optionBar = props.optionBar;
  const ringAdding = ring.subMode === RING_EDIT_SUBMODE.Add;
  const toggleSubMode = ring.toggleSubMode;
  const onDraftDiscarded = props.onDraftDiscarded;
  const ringIsBoardOpen = ringGuard.isBoardOpen;
  const onToggleSubMode = useCallback(() => {
    if (ringIsBoardOpen()) return;
    if (ringAdding && ring.canConfirm) {
      // 持ち替えと同じ確認を使う。道具は降りず、承認してから削除側へ切り替える。
      store.getState().runAfterDraftSettled(toggleSubMode, true, DISCARD_REASON.Action);
      return;
    }
    toggleSubMode();
    if (ringAdding && ringVertexCount > 0) onDraftDiscarded?.(ringVertexCount);
  }, [ringIsBoardOpen, ringAdding, ring.canConfirm, store, toggleSubMode, ringVertexCount, onDraftDiscarded]);
  // 吸着の設定。［面を追加］と同じ。変えたら、出ている予告をすぐ消す。
  const snapSettings = useStore(store, (s) => s.snapSettings);
  const clearPreviewSnap = ring.clearPreviewSnap;
  const setSnapSettings = useCallback(
    (patch: Partial<SnapSettings>): void => {
      store.getState().setSnapSettings(patch);
      clearPreviewSnap();
    },
    [store, clearPreviewSnap],
  );
  const onSnapPopoverOpenChange = props.onSnapPopoverOpenChange;
  const ringCommit = useMemo(
    () => [
      ...(ringAdding
        ? [
            {
              id: 'confirm',
              testId: 'ring-edit-confirm',
              label: RING_EDIT_STRINGS.confirmRing,
              disabled: !ring.canConfirm,
              onClick: () => ring.confirm(),
            },
          ]
        : []),
      {
        id: 'cancel',
        testId: 'ring-edit-cancel',
        label: RING_EDIT_STRINGS.cancel,
        onClick: () => ring.cancel(),
      },
    ],
    // 依存には要るものだけを入れる。ツールの戻り値を丸ごと入れると、毎回ボタンを作り直す。
    [ringAdding, ring.canConfirm, ring.confirm, ring.cancel],
  );
  // ［一周の輪郭にする］（点が 1〜2 個の間）か、［反対側にする］（どちらの側かを選べる輪）。
  // どちらもできなければ出さない。
  const ringDraft = ring.draft;
  const circlingAction = useMemo(() => {
    if (ringDraft === null) return null;
    if (canFlipRingSide(ringDraft)) return 'flip';
    return canCircleDraft(ringDraft) && readRingCircling(ringDraft) === null ? 'circle' : null;
  }, [ringDraft]);
  const ringExtras = useMemo(
    () => (
      <>
        <button
          type="button"
          data-testid="ring-edit-submode"
          onClick={onToggleSubMode}
        >
          {ring.subMode === RING_EDIT_SUBMODE.Add
            ? RING_EDIT_STRINGS.switchToDelete
            : RING_EDIT_STRINGS.switchToAdd}
        </button>
        {ringAdding && (
          <>
            <button
              type="button"
              data-testid="ring-edit-undo"
              disabled={ring.draft === null || ring.draft.vertices.length === 0}
              onClick={() => ring.undoLastVertex()}
            >
              {RING_EDIT_STRINGS.undoVertex}
            </button>
            {circlingAction !== null && (
              <CirclingButton
                circling={circlingAction === 'flip'}
                idPrefix="ring-edit"
                onCircle={ring.circleWorld}
                onFlip={ring.flipCirclingSide}
              />
            )}
            <label className="ring-edit-tool__grid">
              <input
                type="checkbox"
                data-testid="ring-edit-gridsnap"
                checked={ring.gridSnap}
                onChange={(e) => ring.setGridSnap(e.target.checked)}
              />
              {RING_EDIT_STRINGS.gridSnap}
            </label>
            {/* グリッドの行は上の欄が持つので、パネルには出さない。 */}
            <SnapOptions
              settings={snapSettings}
              onChange={setSnapSettings}
              gridSnap={undefined}
              onGridSnapChange={ring.setGridSnap}
              closeKey={TOOL_ID.EditRing}
              {...(onSnapPopoverOpenChange ? { onOpenChange: onSnapPopoverOpenChange } : {})}
            />
          </>
        )}
      </>
    ),
    [
      ringAdding,
      ring.subMode,
      ring.draft,
      ring.gridSnap,
      onToggleSubMode,
      ring.undoLastVertex,
      circlingAction,
      ring.circleWorld,
      ring.flipCirclingSide,
      ring.setGridSnap,
      snapSettings,
      setSnapSettings,
      onSnapPopoverOpenChange,
    ],
  );
  // 吸着の予告。断られた理由があれば、それを先に出す。この輪で使った頂点に吸着するときは、押すと
  // 断られることを先に示す。
  const featureNameOf = props.featureNameOf;
  const previewSnap = ring.draft?.previewSnap ?? null;
  const previewSnapUsed =
    ring.draft !== null && previewSnap !== null &&
    vertexReuse(ring.draft, previewSnap.vertexId, previewSnap.coordinate) === VERTEX_REUSE.SameTurn;
  const snapHint =
    previewSnap === null
      ? null
      : previewSnapUsed
        ? ADD_STRINGS.snapAlreadyUsed
        : snapPreviewText(featureNameOf?.(previewSnap.featureId) ?? null);
  // 現在のツールがこのツールのときだけ、オプションバーに表示する。`flow` はツールを外してから 1
  // 回遅れて変わるため、`flow` だけで判定すると次のツールの中身を上書きしてしまう。
  const ringArmedHoldsBar = (ring.flow !== RING_EDIT_FLOW.Idle) && ringGuard.armed;
  // 描いている輪が制約に反しているあいだは、その知らせを断りとして出す。
  const refusal = ring.message ?? ring.draftBreak?.text ?? null;
  useToolBarChrome({
    optionBar,
    active: ringArmedHoldsBar,
    slotId: 'ring-edit',
    nextStep: refusal ?? snapHint ?? ring.guide,
    nextStepIsRefusal: refusal !== null,
    commit: ringCommit,
    extras: ringExtras,
  });

  // 対象の欄は、このツールが自分で入れる。まだ選んでいないのに、一覧で選んだ地物の名前が
  // 出ないようにするため。
  //
  // 空へ戻すのは、片付けのときだけ。どのツールの部品も同時にあるので、「使っていなければ
  // 空にする」と書くと、使っているツールの中身を消す。
  const ringStage =
    ring.targetId === null ? RING_EDIT_STRINGS.stage(1) : RING_EDIT_STRINGS.stage(2);
  // 対象が引けないか、選んだ地物がその年に無ければ、「（この年には存在しません）」と出す。
  const ringAbsentText = useAbsentTargetText(store, props.describeAbsent, ring.targetId);
  const liveRevision = useLiveRevision(store);
  const ringTargetName = useMemo(() => {
    if (ring.targetId === null) return ringAbsentText;
    const feature = resolveFeature(ring.targetId);
    return feature === undefined ? ringAbsentText : describeOptionBarTarget(feature);
  }, [ring.targetId, resolveFeature, ringAbsentText, liveRevision]);
  useToolBarTarget({
    optionBar,
    active: ringArmedHoldsBar,
    stage: ringStage,
    targetName: ringTargetName,
  });

  const reachDegAt = useCallback(
    (x: number, y: number): number => snapReachDeg(screenToWorld, snapSettings.tolerancePx, x, y),
    [screenToWorld, snapSettings.tolerancePx],
  );
  const poleReachDegAt = useCallback(
    (e: Parameters<typeof poleReachDeg>[2]): number => poleReachDeg(screenToWorld, snapSettings, e),
    [screenToWorld, snapSettings],
  );

  // 最後のカーソルの位置。`Ctrl` だけを押したり離したりしたときに、予告を出し直す。
  const lastPointerRef = useRef<{ clientX: number; clientY: number; ctrlKey: boolean } | null>(null);

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const world = screenToWorld(e.clientX, e.clientY);
      // `Ctrl` を押している間は、既存の頂点に吸着しない。
      ring.handleClick(world, featureAtPoint(world), e.ctrlKey === true, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [ring, screenToWorld, featureAtPoint, reachDegAt, poleReachDegAt],
  );

  const onMapPointerMove = useCallback(
    (e: { clientX: number; clientY: number; ctrlKey?: boolean }) => {
      const ctrlKey = e.ctrlKey === true;
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY, ctrlKey };
      ring.updatePreview(screenToWorld(e.clientX, e.clientY), ctrlKey, reachDegAt(e.clientX, e.clientY), poleReachDegAt(e));
    },
    [ring, screenToWorld, reachDegAt, poleReachDegAt],
  );

  // 地図の外へ出たら、カーソルを追う点と辺を消す。打った点は残る。
  const onMapPointerLeave = useCallback(() => {
    lastPointerRef.current = null;
    ring.clearPreview();
  }, [ring]);

  // `Ctrl` だけを押したり離したりしたら、同じ位置で予告を出し直す。確認の画面の間は待つ。
  useControlKeyWatch(
    ring.flow === RING_EDIT_FLOW.Drafting,
    (ctrlKey) => {
      const last = lastPointerRef.current;
      if (last === null || last.ctrlKey === ctrlKey || ringGuard.pending !== null) return;
      lastPointerRef.current = { ...last, ctrlKey };
      ring.updatePreview(
        screenToWorld(last.clientX, last.clientY),
        ctrlKey,
        reachDegAt(last.clientX, last.clientY),
        poleReachDegAt({ ...last, ctrlKey }),
      );
    },
    onMapPointerLeave,
  );

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  if (ring.flow === RING_EDIT_FLOW.Idle) return null;

  return (
    <div className="ring-edit-tool" data-testid="ring-edit-tool" data-flow={ring.flow}>
      {/* 地図の上に重ねる、入力を受ける層。左クリックはツールへ、ホイールと中ボタンは地図へ渡す。 */}
      <ToolInputBridge
          className="ring-edit-tool__input"
          testId="ring-edit-input-layer"
        onMapPointerDown={onMapPointerDown}
        onMapPointerMove={onMapPointerMove}
        onMapPointerLeave={onMapPointerLeave}
        onMapWheel={onMapWheel}
        onMapCameraPointerDown={onMapCameraPointerDown}
        onMapCameraPointerMove={onMapCameraPointerMove}
        onMapCameraPointerUp={onMapCameraPointerUp}
        onMapCameraPointerCancel={onMapCameraPointerCancel}
      />

      {/* テストと読み上げのための隠し要素。画面の文は案内に出す。 */}
      <span data-testid="ring-edit-guide" hidden>
        {ring.guide}
      </span>
      {ring.message !== null && (
        <span data-testid="ring-edit-message" hidden>
          {ring.message}
        </span>
      )}
      {ring.draftBreak !== null && (
        <span data-testid="ring-edit-break" hidden>
          {ring.draftBreak.text}
        </span>
      )}
      <span data-testid="ring-edit-vertex-count" hidden>
        {drawnCount}
      </span>

      {/* 輪を消す前の確認。最後の外周なら、面ごと消えることを言う。 */}
      {ring.pendingDelete !== null && (
        <ImpactConfirmDialog
          {...(props.onImpactModalChange ? { onModalChange: props.onImpactModalChange } : {})}
          testIdPrefix="ring-delete-impact"
          title={ring.pendingDelete.coastlines > 0
            ? PROPERTY_STRINGS.seaDeleteTitle
            : PROPERTY_STRINGS.ringDeleteTitle(ringKindLabel(ring.pendingDelete.ringKind))}
          groups={[
            {
              testId: 'gone',
              heading: PROPERTY_STRINGS.impactHeadingGone,
              lines: ring.pendingDelete.lastTerritory
                ? [
                    PROPERTY_STRINGS.ringDeleteLineShape(
                      ringKindLabel(ring.pendingDelete.ringKind),
                    ),
                    lastTerritoryLine(
                      formatThisTime(anchorTime()),
                      ring.pendingDelete.snapshot.deletedFeatureId === undefined
                        ? null
                        : (props.describeReappearsAfterDelete?.(
                            ring.pendingDelete.snapshot.deletedFeatureId,
                          ) ?? null),
                    ),
                  ]
                : [
                    ring.pendingDelete.coastlines > 0
                      ? PROPERTY_STRINGS.seaDeleteLineShape(ring.pendingDelete.coastlines)
                      : PROPERTY_STRINGS.ringDeleteLineShape(ringKindLabel(ring.pendingDelete.ringKind)),
                  ],
            },
            // 下位領域を全て失って自動で消える上位領域（H2）。行が無ければ器は群を出さない。
            {
              testId: 'auto',
              heading: PROPERTY_STRINGS.impactHeadingAuto,
              lines:
                ring.pendingDelete.lastTerritory && ring.pendingDelete.snapshot.deletedFeatureId !== undefined
                  ? (props.describeEmptiedAfterDelete?.(ring.pendingDelete.snapshot.deletedFeatureId) ?? [])
                  : [],
            },
          ]}
          confirmLabel={ring.pendingDelete.coastlines > 0 ? PROPERTY_STRINGS.seaDeleteConfirm : PROPERTY_STRINGS.ringDeleteConfirm}
          cancelLabel={PROPERTY_STRINGS.impactCancel}
          note={PROPERTY_STRINGS.impactUndoNote}
          onConfirm={() => ring.confirmPendingDelete()}
          onCancel={() => ring.cancelPendingDelete()}
        />
      )}

      {ring.flow === RING_EDIT_FLOW.ConflictPaused && (
        <p data-testid="ring-edit-conflict-paused" role="status">
          {RING_EDIT_STRINGS.conflictPaused}
        </p>
      )}

      {/* 描きかけの輪を捨てる前の確認。 */}
      <DraftGuardConfirm idPrefix="ring-edit-draft-discard" guard={ringGuard} />
    </div>
  );
}

