// 穴あけのツールの画面。末端の面を選び、くり抜く形の点を打ち、新しい地物の名前を入れて保存する。
// 状態は {@link useDrillTool} が持ち、ここでは次のことを行う。
// - ツールとモードの切り替えで、始めたり、やめたりする。
// - 地図のクリックを、対象の選択か、点の配置として渡す。
// - Esc・Enter・Ctrl+Z を受ける。
// - 描いている形を、地図に描く（{@link buildDrillPrimitives}）。
// - 名前と種別は、右サイドバーの「新規の姿」で入れてもらう（{@link AddDraftStore}）。
//
// 記録は `onCommitted` を通してだけ変える。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { NOOP_COMMITTED, type ScreenToWorld, type FeatureAtPoint, type ResolveAnchorTime, type ResolveFeature, type ResolveVertexStore } from '../shell/tool-ports';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
  useReportUndoPoint,
} from '../shell/useToolReports';
import { useTargetPromotion } from '../shell/useTargetPromotion';
import { useControlKeyWatch } from '../shell/useControlKeyWatch';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import type { DrillEditProposal } from '../../domain/drill/index';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import { timePointKey } from '../../domain/anchor-id';
import { coerceGridSpacing } from '../../domain/basemap/grid';

import { buildDrillPrimitives, type DrillStyle } from '../../render/drill-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import type { SnapSettings } from '../state/session';
import type { SessionStore } from '../state/store';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import {
  DISCARD_REASON,
  DraftGuardConfirm,
  escapeAsksBeforeDiscard,
} from '../shell/DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { useDraftSwitchGuard, type DraftSwitchGuard } from '../shell/useDraftSwitchGuard';
import type { DraftLostHandler } from '../shell/useDraftTimeGate';
import { useReleaseGoneTarget } from '../shell/useReleaseGoneTarget';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';

import { initialFieldsOf, type AddDraftPrompt, type AddDraftStore } from '../add/add-draft-store';
import { poleReachDeg } from '../add/snap-reach';
import { SnapOptions } from '../add/SnapOptions';
import { ADD_STRINGS, snapPreviewText } from '../add/strings';
import { ADD_TOOL_KIND, type ParentCandidate } from '../../domain/add/index';

import { DRILL_STRINGS } from './strings';
import {
  DRILL_FLOW,
  useDrillTool,
  type StartDrillProcess,
  type UseDrillToolOptions,
} from './useDrillTool';

/** 描いている形を地図に描く口。 */
export interface DrillDrawSink {
  drawDrill(primitives: readonly DrawPrimitive[]): void;
}

/** 何も描かない口（単体テスト用）。 */
export const NO_DRILL_DRAW_SINK: DrillDrawSink = {
  drawDrill() {
  },
};

export interface DrillToolControllerProps<S> {
  readonly carveEndNotice?: (targetId: FeatureId) => string | null;
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の、名前を引く関数。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** オプションバー。［確定］などはここに出す。 */
  readonly optionBar?: OptionBarStore | undefined;
  /** 確定の手続きを始める関数。 */
  readonly startProcess: StartDrillProcess<S>;
  /** 番号を作る関数。 */
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を、新しい地物が使い回してよいかの判定。確定のときに作る。省けば、いつも使い回す。 */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** id から地物を引く。 */
  readonly resolveFeature: ResolveFeature;
  /** 頂点の表を引く。 */
  readonly resolveStore: ResolveVertexStore;
  /** 確定する年（今の年）。 */
  readonly anchorTime: ResolveAnchorTime;
  /** 画面の座標を、地図の座標にする。 */
  readonly screenToWorld: ScreenToWorld;
  /** その点にある末端の地物の id。 */
  readonly featureAtPoint: FeatureAtPoint;
  /**
   * 打つ点の近くにある既存の頂点を探す（［面を追加］と同じ `ui/add/snap-ports.ts`）。
   * 無ければ吸着しない。
   */
  readonly resolveProximity?: UseDrillToolOptions<S>['resolveProximity'];
  /** 地物の表示名（吸着の予告「「◯◯」の頂点に合わせます」に使う）。 */
  readonly featureNameOf?: ((featureId: FeatureId) => string | null) | undefined;
  /** 「吸着」の設定のパネルの開閉を伝える口（［面を追加］と同じ）。 */
  readonly onSnapPopoverOpenChange?: ((open: boolean) => void) | undefined;
  /** 形を描く口。省けば描かない。 */
  readonly drawSink?: DrillDrawSink | undefined;
  /** ホイールと中ボタンを、地図の移動・拡大へ渡す。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /** 確定した。 */
  readonly onCommitted?:
    | ((result: ProcessResult<S>, snapshot: DrillEditProposal) => void)
    | undefined;
  /** 重なりが見つかった。解決の画面を出す。 */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<DrillEditProposal>, resume: () => void) => void)
    | undefined;
  /**
   * 穴あけの途中かを伝える。真の間、ホストは全体のショートカットを止める。止めないと、
   * Ctrl+Z が二重に効き、Delete が対象の地物を消す。
   */
  readonly onDrawingChange?: ((drawing: boolean, target?: FeatureId) => void) | undefined;
  /**
   * 確認の画面が開いた・閉じたことを伝える。`onDrawingChange` とは分ける。形を描いているだけなら
   * Ctrl+S を通してよいが、確認の画面が出ている間は通さない。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /** 捨てた頂点の数を伝える（状態行に出す）。 */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 一覧で別の地物を選んで下書きを片付けたあとに視点を合わせる口。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** 選択を動かすと確認が要る下書きがあるかを伝える。確認の画面の間、地図を動かさないため。 */
  readonly onDraftHeldChange?: ((held: boolean) => void) | undefined;
  /** Ctrl+Z で戻す点があるか。無い間は、ホストが全体の「元に戻す」を通す。 */
  readonly onUndoPointChange?: ((hasPoint: boolean) => void) | undefined;
  /** 点を戻す関数を伝える（編集メニューの「元に戻す」が使う）。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /** 掴んでいた面がいまの年に居なくなり、手放したことを伝える口。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
  /**
   * 名前と種別を、右サイドバーの「新規の姿」で入れてもらうための口。渡さないと入れる所が
   * 無くなり、先へ進めない。
   */
  readonly addDraft?: AddDraftStore | undefined;
  /** 描き方。 */
  readonly style?: DrillStyle | undefined;
}

/** 上位領域の候補。欄を出さないので、いつも空。毎回作ると、参照が変わって購読者へ通知が飛ぶ。 */
const NO_PARENT_CANDIDATES: readonly ParentCandidate[] = [];

/** 上位領域は元の末端地物から引き継ぐので、選ばせない。 */
const NOOP_CHOOSE_PARENT = (): void => {
};

export function DrillToolController<S>(props: DrillToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    reusableVertex,
    resolveFeature,
    resolveStore,
    anchorTime,
    screenToWorld,
    featureAtPoint,
    onConflicts,
    style,
  } = props;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  const onCommitted = props.onCommitted ?? NOOP_COMMITTED;
  const drawSink = props.drawSink ?? NO_DRILL_DRAW_SINK;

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

  const gridSpacing = coerceGridSpacing(useStore(store, (s) => s.projectSettings.gridSpacingDeg));
  const drill = useDrillTool<S>({
    gridSpacing,
    resolveProximity: props.resolveProximity,
    resolveFeature,
    resolveStore,
    anchorTime,
    ids,
    ...(reusableVertex === undefined ? {} : { reusableVertex }),
    startProcess,
    onCommitted,
    onTargetSelected: promoteTargetSelection,
    onCancelled: releaseToolOnCancel,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // 確定できる形（3 点以上）があれば、ツールを切り替える前に確認する
  // （`shell/useDraftSwitchGuard`）。
  //
  // 確認の画面に出す点の数は、点を打っている間だけ数える。名前を入れている間も言うと、無くなるのが
  // 点だけに読める。
  const drillDrawingRegion = drill.flow === DRILL_FLOW.DrawingRegion;
  const drillDraftPoints = drillDrawingRegion ? drill.placedCount : 0;
  // 名前か種別に何か入れたか。右サイドバーの欄が、変わったときに知らせる。Escape と、年を動かして
  // 捨てたときに見る。
  const propertiesDirtyRef = useRef(false);
  // くり抜く形を確定した後の属性を保持している状態（入力途中と、保存が拒否された後）。
  const drillHoldsProperties =
    drill.flow === DRILL_FLOW.EnteringProperties || drill.flow === DRILL_FLOW.Rejected;
  const drillGuard: DraftSwitchGuard = useDraftSwitchGuard({
    store,
    toolId: TOOL_ID.EditDrill,
    // 3 点で確定できる（`canConfirm` と同じ）。名前を入れている間も、形と名前が無くなるので
    // 確認する。
    asksOnToolSwitch: drillDraftPoints >= 3 || drillHoldsProperties,
    drawingIdentity: drill.region,
    heldTargetId: drill.targetId,
    // 年を動かすときも、同じ条件で確認する。
    vertexCount: drillDraftPoints,
    onArm: drill.start,
    onDisarm: drill.resetForSwitch,
    // Escape の「捨てる」で、1 段戻る。名前を入れている間は `region` も残っているので、
    // 点の数で決めてはいけない。
    onDiscardPoints: () => {
      if (drill.flow === DRILL_FLOW.DrawingRegion && drill.region.length > 0) {
        drill.discardRegion();
        return;
      }
      drill.releaseTarget();
      unpromoteOwnTarget();
    },
    // 年の移動の［破棄する］は下書きだけ。対象を掴んだまま（居ない年なら下の見張りが手放す）。
    onDiscardForTimeMove: drill.discardForTimeMove,
    describeDraft: () => {
      if (drillHoldsProperties) {
        return propertiesDirtyRef.current
          ? DRAFT_DISCARD_STRINGS.discardedRegionAndTyped
          : DRAFT_DISCARD_STRINGS.discardedRegion;
      }
      return drillDraftPoints > 0 ? DRAFT_DISCARD_STRINGS.discarded(drillDraftPoints) : '';
    },
    onDraftDiscarded: props.onDraftDiscarded,
    onDraftLost: props.onDraftLost,
    onFocusSelection: props.onFocusSelection,
    onDraftHeldChange: props.onDraftHeldChange,
  });

  useReleaseGoneTarget({
    store,
    targetId: drill.targetId,
    resolveFeature,
    guard: drillGuard,
    watching: drill.flow !== DRILL_FLOW.Idle && drill.flow !== DRILL_FLOW.ConflictPaused,
    releaseTarget: drill.releaseTarget,
    forgetOwnPromotion,
    onTargetGone: props.onTargetGone,
  });

  // 形が変わるたびに描き直す。空なら、地図から消える。
  useEffect(() => {
    drawSink.drawDrill(
      buildDrillPrimitives(
        { region: drill.drawnRegion, preview: drill.preview, previewSnap: drill.previewSnap?.coordinate ?? null },
        style,
      ),
    );
  }, [drill.drawnRegion, drill.preview, drill.previewSnap, drawSink, style]);

  // 名前を入れている間に地図を押したか。押したら、押せない理由を案内に出す。
  const [mapLockedHint, setMapLockedHint] = useState(false);

  // キーを受けるのは、穴あけの途中だけ。重なりの解決の画面が出ている間は、そちらが Esc を受ける。
  const onDrawingChange = props.onDrawingChange;
  useToolKeydown({
    active: drill.flow !== DRILL_FLOW.Idle && drill.flow !== DRILL_FLOW.ConflictPaused,
    confirmOpen: () => drillGuard.pending !== null,
    escapeInEditable: true,
    onEscape: (e, { inEditable, target }) => {
      // Escape は 1 回で 1 段だけ戻る。
      //
      //   0. 確認の画面が出ている → それに答える。
      //   1. 名前を入れている → 対象を外す所まで戻る。入れたものがあれば、先に確認する。
      //   2. 点がある → 点を全部捨てる。3 点以上なら、先に確認する。
      //   3. 対象を選んでいる → 対象を外す。
      //   4. 何も無い → 何もせず、`shell/escape-ladder.ts` に任せる。
      if (drillGuard.pending !== null) {
        e.preventDefault();
        if (drillGuard.pending === DISCARD_REASON.Escape) drillGuard.discard();
        else drillGuard.keep();
        return;
      }
      // 名前を入れているとき。何か入れてあれば確認する。フォーカスのある欄だけでなく、
      // 中身でも見る。地図を押すとフォーカスが欄から外れるため。
      if (drill.flow === DRILL_FLOW.EnteringProperties) {
        e.preventDefault();
        if (escapeAsksBeforeDiscard(
          propertiesDirtyRef.current,
          inEditable,
          target?.pristine === true,
        )) {
          drillGuard.askOnEscape();
          return;
        }
        drill.releaseTarget();
        unpromoteOwnTarget();
        return;
      }
      if (inEditable) return; // ここから下は文字の欄の中では動かさない。
      // 断られた後の Escape は、重なりの解決をやめたときと同じく形の描き直しへ戻る。
      if (drill.flow === DRILL_FLOW.Rejected) {
        e.preventDefault();
        drill.resumeFromRejected();
        return;
      }
      if (drill.region.length > 0) {
        e.preventDefault();
        // 3 点以上あれば、先に確認する。
        if (drill.region.length >= 3) {
          drillGuard.askOnEscape();
          return;
        }
        drill.discardRegion();
        return;
      }
      if (drill.targetId !== null) {
        e.preventDefault();
        drill.releaseTarget();
        unpromoteOwnTarget();
        return;
      }
      return;
    },
    onOtherKey: (e) => {
      // ここから下は作図中の打鍵だけ。文字の欄の中は上の関門で既に降りている。
      if (drill.flow !== DRILL_FLOW.DrawingRegion) return;
      // Enter は、点が足りなくても止める。止めないと、フォーカスの残ったツールのボタンが押され、
      // 形が消える。
      if (e.key === 'Enter') {
        e.preventDefault();
        if (drill.canConfirm) drill.confirmRegion();
        return;
      }
      if (undoesToolPoint(DRAFTING_TOOL.Drill, e)) {
        e.preventDefault();
        drill.undoLastVertex();
      }
    },
    deps: [
      drill.flow,
      drill.region,
      drill.targetId,
      drill.cancel,
      drill.discardRegion,
      drill.releaseTarget,
      drill.resumeFromRejected,
      drill.undoLastVertex,
      drill.canConfirm,
      drill.confirmRegion,
      unpromoteOwnTarget,
      drillGuard,
    ],
  });

  // 穴あけの途中かをホストへ伝える。
  useReportDrawing(
    onDrawingChange,
    drill.flow !== DRILL_FLOW.Idle && drill.targetId !== null,
    drill.targetId,
  );

  // 戻す点が無いのは、点が 1 つも無い間だけ。名前を入れている間は「ある」とする。
  const onUndoPointChange = props.onUndoPointChange;
  const drillHasUndoPoint = !(drill.flow === DRILL_FLOW.DrawingRegion && drill.region.length === 0);
  // 点を打った直後の Ctrl+Z も効くよう、点の表示と同時に伝える。
  useReportUndoPoint(onUndoPointChange, drillHasUndoPoint);

  // 編集メニューの「元に戻す」。点を打っていて、確認の画面が出ていない間だけ、点を 1 つ戻す。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const drillPointUndo =
    drill.flow === DRILL_FLOW.DrawingRegion &&
    drill.region.length > 0 &&
    drillGuard.pending === null
      ? drill.undoLastVertex
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.Drill, drillPointUndo);

  // 名前と種別は、右サイドバーの「新規の姿」で入れる。地図の上に出すと、くり抜いた形が隠れる。
  // 上位領域は元の地物から引き継ぐので、欄を出さない（`showParent: false`）。
  //
  // 名前を入れる段でなければ、何もしない。追加・分割・穴あけが同じ口を使うので、`null` を入れると、
  // ほかのツールの欄を消してしまう。片付けも、自分が入れたものが残っているときだけ行う。
  const addDraft = props.addDraft;
  const drillEntering = drill.flow === DRILL_FLOW.EnteringProperties;
  const enteringTime = anchorTime();
  // 値で比べる。同じ年を別のオブジェクトで受け取っても、欄を作り直さない。
  const enteringTimeKey = timePointKey(enteringTime);
  const drillSave = drill.save;
  const drillCancel = drill.cancel;
  const drillCarriedFields = drill.carriedFields;
  // 読み込みの間は、保存せずに欄を残す。確定で断ると、点と名前を捨てることになる。
  const runDrillSave = useCallback(
    (properties: Parameters<typeof drillSave>[0]) => {
      if (store.getState().refuseEditDuringLoad()) return;
      drillSave(properties);
    },
    [drillSave, store],
  );
  // 素性欄の打ちかけ。欄が変わったときだけ知らせてもらう。
  const onPropertiesDirtyChange = useCallback((dirty: boolean) => {
    propertiesDirtyRef.current = dirty;
  }, []);
  useEffect(() => {
    if (!drillEntering) setMapLockedHint(false);
  }, [drillEntering]);
  useEffect(() => {
    if (!drillHoldsProperties) propertiesDirtyRef.current = false;
  }, [drillHoldsProperties]);
  const liveRevision = useLiveRevision(store);
  const endNotice = useMemo(
    () => drillEntering && drill.targetId !== null ? props.carveEndNotice?.(drill.targetId) ?? null : null,
    [drillEntering, drill.targetId, props.carveEndNotice, liveRevision],
  );
  useEffect(() => {
    if (addDraft === undefined || !drillEntering) return;
    const mine: AddDraftPrompt = {
      // できるのは面。
      tool: ADD_TOOL_KIND.Face,
      parentCandidates: NO_PARENT_CANDIDATES,
      defaultParentId: null,
      currentTime: enteringTime,
      showParent: false,
      ...initialFieldsOf(drillCarriedFields),
      onChooseParent: NOOP_CHOOSE_PARENT,
      // 種別も含めて、全部渡す。
      onSave: runDrillSave,
      onCancel: drillCancel,
      note: endNotice,
      onDirtyChange: onPropertiesDirtyChange,
    };
    addDraft.set(mine);
    // この段を離れる・ツールをやめる・部品が外れる、のどれでも必ず閉じる。
    return () => {
      if (addDraft.get() === mine) addDraft.set(null);
    };
  }, [
    addDraft,
    drillEntering,
    enteringTimeKey,
    endNotice,
    drillCarriedFields,
    runDrillSave,
    drillCancel,
    onPropertiesDirtyChange,
  ]);

  // 確認の画面だけがモーダル。名前は右サイドバーで入れるので、モーダルではない。
  useReportModal(props.onModalChange, drillGuard.pending !== null);

  // オプションバーに、案内と［確定］［キャンセル］などを出す。
  const optionBar = props.optionBar;
  // 断られたときと、名前を入れている間は、［確定］を出さない。名前を入れている間の確定は、
  // 右サイドバーの［保存］が行う。［キャンセル］は残す。名前の欄にフォーカスがあると、
  // Escape がツールに届かないため。
  //
  // 断られたときは［戻って編集］も出す。押すと Esc と同じく、点と名前を残して描き直しへ戻る。
  const drillRejected = drill.flow === DRILL_FLOW.Rejected;
  const drillCommit = useMemo(
    () =>
      drillRejected || drillEntering
        ? [
            ...(drillRejected
              ? [
                  {
                    id: 'back',
                    testId: 'drill-rejected-back',
                    label: ADD_STRINGS.backToDrawing,
                    onClick: () => drill.resumeFromRejected(),
                  },
                ]
              : []),
            {
              id: 'cancel',
              testId: 'drill-cancel',
              label: DRILL_STRINGS.cancel,
              onClick: () => drill.cancel(),
            },
          ]
        : [
            {
              id: 'confirm',
              testId: 'drill-confirm',
              label: DRILL_STRINGS.confirmRegion,
              disabled: !drill.canConfirm,
              onClick: () => drill.confirmRegion(),
            },
            {
              id: 'cancel',
              testId: 'drill-cancel',
              label: DRILL_STRINGS.cancel,
              onClick: () => drill.cancel(),
            },
          ],
    // 依存には要るものだけを入れる。ツールの戻り値を丸ごと入れると、毎回ボタンを作り直す。
    [
      drillRejected,
      drillEntering,
      drill.canConfirm,
      drill.confirmRegion,
      drill.cancel,
      drill.resumeFromRejected,
    ],
  );
  // ［1 つ戻す］は、点を打っている間だけ出す。名前を入れている間に押せると、確定した形から点が
  // 減る。
  //
  // 吸着の設定は［面を追加］と同じもの。変えたら、すぐに予告を消す。
  const snapSettings = useStore(store, (s) => s.snapSettings);
  const clearPreviewSnap = drill.clearPreviewSnap;
  const setSnapSettings = useCallback(
    (patch: Partial<SnapSettings>): void => {
      store.getState().setSnapSettings(patch);
      clearPreviewSnap();
    },
    [store, clearPreviewSnap],
  );
  const onSnapPopoverOpenChange = props.onSnapPopoverOpenChange;
  const drillExtras = useMemo(
    () =>
      drillEntering || drillRejected ? null : (
        <>
          <button
            type="button"
            data-testid="drill-undo"
            disabled={drill.region.length === 0}
            onClick={() => drill.undoLastVertex()}
          >
            {DRILL_STRINGS.undoVertex}
          </button>
          <SnapOptions
            settings={snapSettings}
            onChange={setSnapSettings}
            gridSnap={drill.gridSnap}
            onGridSnapChange={drill.setGridSnap}
            closeKey={TOOL_ID.EditDrill}
            {...(onSnapPopoverOpenChange ? { onOpenChange: onSnapPopoverOpenChange } : {})}
          />
        </>
      ),
    [
      drillEntering,
      drillRejected,
      drill.region,
      drill.undoLastVertex,
      drill.gridSnap,
      drill.setGridSnap,
      snapSettings,
      setSnapSettings,
      onSnapPopoverOpenChange,
    ],
  );
  // 吸着の予告（「次の一手」欄）。断りの文があればそちらを出す（［面を追加］と同じ優先順）。
  const previewSnap = drill.previewSnap;
  const featureNameOf = props.featureNameOf;
  const snapHint =
    previewSnap === null
      ? null
      : previewSnap.used
        ? ADD_STRINGS.snapAlreadyUsed
        : snapPreviewText(featureNameOf?.(previewSnap.featureId) ?? null);
  // 今のツールが穴あけのときだけ、オプションバーに入れる。`flow` は、ツールを外してから
  // 1 回遅れて変わるので、それだけで見ると、次のツールの中身を上書きする。
  const drillArmedHoldsBar = (drill.flow !== DRILL_FLOW.Idle) && drillGuard.armed;
  useToolBarChrome({
    optionBar,
    active: drillArmedHoldsBar,
    slotId: 'drill',
    // 名前を入れる段では、どこで入れるかまで言う。断られた理由があれば、それを先に出す。
    nextStep:
      drill.message ??
      (drillEntering
        ? mapLockedHint
          ? DRILL_STRINGS.mapLockedWhileNaming
          : DRILL_STRINGS.nextStepEnterProperties
        : (snapHint ?? drill.guide)),
    nextStepIsRefusal: drill.message !== null || (drillEntering && mapLockedHint),
    commit: drillCommit,
    extras: drillExtras,
  });

  // 対象の欄は、このツールが自分で入れる。まだ選んでいないのに、一覧で選んだ地物の名前が
  // 出ないようにするため。空に戻すのは、片付けのとき。
  const drillStage =
    drill.flow === DRILL_FLOW.EnteringProperties
      ? DRILL_STRINGS.stage(3)
      : drill.targetId === null
        ? DRILL_STRINGS.stage(1)
        : DRILL_STRINGS.stage(2);
  // 選んだ対象がその年に無ければ、「（この年には存在しません）」と出す。
  const drillAbsentText = useAbsentTargetText(store, props.describeAbsent, drill.targetId);
  const drillTargetName = useMemo(() => {
    if (drill.targetId === null) return drillAbsentText;
    const feature = resolveFeature(drill.targetId);
    return feature === undefined ? drillAbsentText : describeOptionBarTarget(feature);
  }, [drill.targetId, resolveFeature, drillAbsentText, liveRevision]);
  useToolBarTarget({
    optionBar,
    active: drillArmedHoldsBar,
    stage: drillStage,
    targetName: drillTargetName,
  });

  // 最後のカーソルの位置。`Ctrl` だけを押したり離したりしたときに、予告を出し直すために使う。
  const lastPointerRef = useRef<{ clientX: number; clientY: number; ctrlKey: boolean } | null>(null);

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (e.button !== undefined && e.button !== 0) return;
      // 名前を入れている間は、地図のクリックを受けるだけで何もせず、理由を案内に出す。
      if (drillEntering) {
        setMapLockedHint(true);
        return;
      }
      const world = screenToWorld(e.clientX, e.clientY);
      // `Ctrl` を押している間は、既存の頂点に吸着しない。
      drill.handleClick(world, featureAtPoint(world), e.ctrlKey === true, poleReachDeg(screenToWorld, snapSettings, e));
    },
    [drill, drillEntering, screenToWorld, featureAtPoint, snapSettings],
  );

  const onMapPointerMove = useCallback(
    (e: { clientX: number; clientY: number; ctrlKey?: boolean }) => {
      if (drillEntering) return;
      const ctrlKey = e.ctrlKey === true;
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY, ctrlKey };
      drill.updatePreview(screenToWorld(e.clientX, e.clientY), ctrlKey, poleReachDeg(screenToWorld, snapSettings, e));
    },
    [drill, drillEntering, screenToWorld, snapSettings],
  );

  // カーソルが地図の外に出たら、仮の点と辺を消す。打った点は残る。
  const onMapPointerLeave = useCallback(() => {
    lastPointerRef.current = null;
    drill.clearPreview();
  }, [drill]);

  // `Ctrl` だけを押したり離したりしたら、予告を出し直す。確認の画面が出ている間は待つ。
  useControlKeyWatch(
    drill.flow === DRILL_FLOW.DrawingRegion,
    (ctrlKey) => {
      const last = lastPointerRef.current;
      if (last === null || last.ctrlKey === ctrlKey || drillGuard.pending !== null) return;
      lastPointerRef.current = { ...last, ctrlKey };
      drill.updatePreview(
        screenToWorld(last.clientX, last.clientY),
        ctrlKey,
        poleReachDeg(screenToWorld, snapSettings, { ...last, ctrlKey }),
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

  if (drill.flow === DRILL_FLOW.Idle) return null;

  const drawing = drill.flow === DRILL_FLOW.SelectingTarget || drill.flow === DRILL_FLOW.DrawingRegion;

  return (
    <div className="drill-tool" data-testid="drill-tool" data-flow={drill.flow}>
      {/* 地図の上に重ねる、入力を受ける層。左クリックはツールへ、ホイールと中ボタンは地図へ渡す。 */}
      {/* 名前を入れている間も残し、ほかの地物を選んだり動かしたりさせない。 */}
      {(drawing || drillEntering) && (
        <ToolInputBridge
          className="drill-tool__input"
          testId="drill-input-layer"
          locked={drillEntering}
          onMapPointerDown={onMapPointerDown}
          onMapPointerMove={onMapPointerMove}
          onMapPointerLeave={onMapPointerLeave}
          onMapWheel={onMapWheel}
          onMapCameraPointerDown={onMapCameraPointerDown}
          onMapCameraPointerMove={onMapCameraPointerMove}
          onMapCameraPointerUp={onMapCameraPointerUp}
          onMapCameraPointerCancel={onMapCameraPointerCancel}
        />
      )}

      {/* テストが読むための隠し要素。 */}
      <span data-testid="drill-guide" hidden>
        {drill.guide}
      </span>
      {drill.message !== null && (
        <span data-testid="drill-message" hidden>
          {drill.message}
        </span>
      )}
      <span data-testid="drill-vertex-count" hidden>
        {drill.placedCount}
      </span>

      {/* 名前を入れている段かを、テストが見るための隠し要素。 */}
      {drillEntering && <span data-testid="drill-props" hidden />}

      {/* 形を捨てる前の確認。 */}
      <DraftGuardConfirm
        idPrefix="drill-draft-discard"
        guard={drillGuard}
        held={
          drillHoldsProperties
            ? DRAFT_DISCARD_STRINGS.held(
                DRAFT_DISCARD_STRINGS.heldRegion(drill.placedCount),
                propertiesDirtyRef.current,
                addDraft?.typedName() ?? '',
              )
            : undefined
        }
      />

      {drill.flow === DRILL_FLOW.ConflictPaused && (
        <p data-testid="drill-conflict-paused" role="status">
          {DRILL_STRINGS.conflictPaused}
        </p>
      )}

      {/* 断られたときの文を、テストが見るための隠し要素。文は案内に出す。 */}
      {drill.flow === DRILL_FLOW.Rejected && drill.message !== null && (
        <span data-testid="drill-rejected" hidden>
          {drill.message}
        </span>
      )}
    </div>
  );
}

