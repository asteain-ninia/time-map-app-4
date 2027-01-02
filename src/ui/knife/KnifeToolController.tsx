// 分割のツールの画面。面を選び、分断線を引き、引き継ぐ面を選び、新しい地物の名前を入れて保存する。
// 状態は {@link useKnifeTool} が持ち、ここでは次のことを行う。
// - ツールとモードの切り替えで、始めたり、やめたりする。
// - 地図のクリックを、対象の選択・点の配置・線を閉じる操作に分けて渡す。
// - Esc・Enter・Ctrl+Z を受ける。
// - 分断線と対象の強調を、地図に描く（{@link buildKnifePrimitives}）。
// - 名前と種別は、右サイドバーの「新規の姿」で入れてもらう（{@link AddDraftStore}）。
//
// 記録は `onCommitted` を通してだけ変える。

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import {
  type ScreenToWorld,
  type FeatureAtPoint,
  type ResolveLeafShape,
  type ResolveAnchorTime,
  type ResolveFeature,
  type ResolveVertexStore,
} from '../shell/tool-ports';
import { useTargetPromotion } from '../shell/useTargetPromotion';
import {
  useReportDrawing,
  useReportModal,
  useReportToolPointUndo,
  useReportUndoPoint,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import { timePointKey } from '../../domain/anchor-id';
import { FEATURE_KIND, featureDisplayName, type LeafFeature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import { placedShortWay } from '../../domain/geo/long-edge';
import { leafShapePieces, resolveLeafShape as recordedLeafShape } from '../../domain/hierarchy/resolve-shape';
import { shapeCirclesWorld } from '../../domain/ring';
import { pressedPole } from '../../domain/world-ring/pole-press';
import {
  KNIFE_LINE_KIND,
  KNIFE_PHASE,
  MIN_POINTS_TO_CUT,
  confirmedArea,
  inheritedPreview,
  pieceAreasKm2,
  INITIAL_PLACES,
  placeOf,
  placesFor,
  sideAreaKm2,
  smallestPieceIndex,
  shouldCloseOnCircleClick,
  splitsIntoManyPieces,
  summarizePieces,
  type SplitEditProposal,
  type SplitResult,
} from '../../domain/knife/index';
import { canCircleCut, circlingCut } from '../../domain/knife/circling-cut';
import { CirclingButton } from '../add/CirclingButton';
import { formatAreaKm2 } from '../property/messages';

import { buildKnifePrimitives, DEFAULT_KNIFE_STYLE, type KnifeStyle } from '../../render/knife-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import type { TargetShape } from '../../render/reaffiliation-batch';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';

import type { SessionStore } from '../state/store';
import { initialTargetOf } from '../shell/tool-initial-target';
import { TOOL_ID } from '../shell/tools';
import { EDIT_MODE } from '../state/session';
import { useToolKeydown } from '../shell/useToolKeydown';
import { DRAFTING_TOOL, undoesToolPoint, type ToolPointUndoChange } from '../shell/tool-keys';
import type { OptionBarStore } from '../shell/option-bar';
import type { StatusMessageStore } from '../shell/status-message';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import {
  DISCARD_REASON,
  DraftGuardConfirm,
  escapeAsksBeforeDiscard,
} from '../shell/DraftDiscardConfirm';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';
import { useDraftSwitchGuard, type DraftSwitchGuard } from '../shell/useDraftSwitchGuard';
import type { DraftLostHandler } from '../shell/useDraftTimeGate';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';

import { initialFieldsOf, type AddDraftPrompt, type AddDraftStore } from '../add/add-draft-store';
import { poleReachDeg } from '../add/snap-reach';
import { ADD_STRINGS } from '../add/strings';
import { ADD_TOOL_KIND, type ParentCandidate } from '../../domain/add/index';

import { InheritorModal } from './InheritorModal';
import type { IslandChoicesProps } from './IslandChoices';
import { KNIFE_DIRECTION_LABEL, KNIFE_STRINGS } from './strings';
import {
  KNIFE_FLOW,
  useKnifeTool,
  type StartSplitProcess,
} from './useKnifeTool';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';

/** 分断線などを地図に描く口。 */
export interface KnifeDrawSink {
  drawKnife(primitives: readonly DrawPrimitive[]): void;
}

export interface KnifeToolControllerProps<S> {
  readonly carveEndNotice?: (targetId: FeatureId) => string | null;
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま存在しない年の地物の、名前を引く関数。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** オプションバー。［確定］などはここに出す。 */
  readonly optionBar?: OptionBarStore | undefined;
  /** 確定の手続きを始める関数。 */
  readonly startProcess: StartSplitProcess<S>;
  /** 番号を作る関数。 */
  readonly ids: ShapeToolIdPorts;
  /** 元の頂点を新しい片が使い回してよいかの判定（確定の時点で作る。省略時は常に使い回す）。 */
  readonly reusableVertex?: () => VertexReuseCheck;
  /** `useKnifeTool` の同じ名前のもの。 */
  readonly cutRefusal: ((target: LeafFeature, result: SplitResult, inheritIndex: number) => string | null) | undefined;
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
  /** 対象の面の形を引く（強調に使う）。無ければ強調しない。 */
  readonly resolveLeafShape?: ResolveLeafShape | undefined;
  /** 分断線などを描く口。 */
  readonly drawSink: KnifeDrawSink;
  /** ホイールと中ボタンを、地図の移動・拡大へ渡す。渡さないと、分割の間は地図を動かせない。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /** 確定した。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: SplitEditProposal) => void;
  /** 重なりが見つかった。解決の画面を出す。 */
  readonly onConflicts?:
    | ((result: ProcessResult<S>, proposal: EditProposal<SplitEditProposal>, resume: () => void) => void)
    | undefined;
  /**
   * 分割の途中かどうかを通知する。true の間、ホストは全体のショートカットを無効にする。
   * 無効にしないと、Ctrl+Z が二重に効き、Delete が対象の地物を削除してしまう。
   */
  readonly onDrawingChange?: ((drawing: boolean, target?: FeatureId) => void) | undefined;
  /**
   * 画面（引き継ぐ面の選択・確認）が開いた・閉じたことを伝える。`onDrawingChange` とは分ける。線を
   * 引いているだけなら Ctrl+S を通してよいが、画面が表示されている間は通さない。
   */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /** 確定を少し遅らせ、先に「分割しています…」を出す。単体テストでは、すぐ動くものを渡す。 */
  readonly commitScheduler?: CommitScheduler | undefined;
  /** 状態行の「直前の結果」。引き継ぎ先を選ぶ画面の［キャンセル］でやめたことを出す。 */
  readonly statusMessages?: StatusMessageStore | undefined;
  /** 捨てた点の数を伝える（状態行に出す）。 */
  readonly onDraftDiscarded?: ((count: number) => void) | undefined;
  /** 年の移動・設定の補正・読み込みで捨てたものを報せる口。 */
  readonly onDraftLost?: DraftLostHandler | undefined;
  /** 一覧で別の地物を選んで下書きを破棄したあとに視点を合わせるコールバック。 */
  readonly onFocusSelection?: (() => void) | undefined;
  /** 選択を変更すると確認が必要な下書きがあるかを伝える。確認画面が表示されている間、地図を動かさないため。 */
  readonly onDraftHeldChange?: ((held: boolean) => void) | undefined;
  /** Ctrl+Z で戻す点があるか。無い間は、ホストが全体の「元に戻す」を通す。 */
  readonly onUndoPointChange?: ((hasPoint: boolean) => void) | undefined;
  /** 点を戻す関数を伝える（編集メニューの「元に戻す」が使う）。 */
  readonly onToolPointUndoChange?: ToolPointUndoChange | undefined;
  /** 掴んでいた面がいまの年に居なくなり、手放したことを伝える口。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
  /**
   * 名前と種別を右サイドバーの「新規の姿」で入力してもらうためのストア。渡さないと入力欄が
   * 無くなり、先へ進めない。
   */
  readonly addDraft?: AddDraftStore | undefined;
  /** 描き方。 */
  readonly style?: KnifeStyle | undefined;
}

/** 上位領域の候補。欄を表示しないので、常に空。毎回作ると、参照が変わって購読者へ通知が飛ぶ。 */
const NO_PARENT_CANDIDATES: readonly ParentCandidate[] = [];

/** 上位領域は元の面から引き継ぐので、選ばせない。 */
const NOOP_CHOOSE_PARENT = (): void => {
};

export function KnifeToolController<S>(props: KnifeToolControllerProps<S>): JSX.Element | null {
  const {
    store,
    startProcess,
    ids,
    reusableVertex,
    cutRefusal,
    resolveFeature,
    resolveStore,
    anchorTime,
    screenToWorld,
    featureAtPoint,
    resolveLeafShape,
    drawSink,
    onConflicts,
    style,
  } = props;
  const optionBar = props.optionBar;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;

  // 地図の倍率。円の大きさに使う。App で購読して渡すと、ホイールのたびに画面全体を描き直すので、
  // 使うここで購読する。
  const zoom = useStore(store, (s) => s.camera.zoom);
  const snapSettings = useStore(store, (s) => s.snapSettings);

  const onCommitted = props.onCommitted;

  const { promoteTargetSelection, unpromoteOwnTarget, forgetOwnPromotion } = useTargetPromotion(store);

  // ［キャンセル］では、ツールごとやめる。対象だけを外すと、ボタンは押されたままで、
  // もう一度押しても始まらない。
  //
  // Escape はここを通らない。1 回で 1 段だけ戻り、ツールをやめるのは `shell/escape-ladder.ts` が
  // 行う。
  const releaseToolOnCancel = useCallback(() => {
    unpromoteOwnTarget();
    store.getState().setActiveTool(null);
  }, [unpromoteOwnTarget, store]);

  // 片の大小（既定の継承先・小さい方の枠）は、板に出す面積と同じプロジェクトの惑星で測る。
  const resolveGeoParams = useCallback(() => {
    const settings = store.getState().projectSettings;
    return createGeoParams(settings.equatorLengthKm, settings.flattening);
  }, [store]);

  const knife = useKnifeTool<S>({
    resolveFeature,
    resolveStore,
    resolveGeoParams,
    anchorTime,
    ids,
    ...(reusableVertex === undefined ? {} : { reusableVertex }),
    cutRefusal,
    startProcess,
    onCommitted,
    onTargetSelected: promoteTargetSelection,
    onCancelled: releaseToolOnCancel,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // 強調する形は、このツールが選んだ対象（`knife.state.targetId`）から引く。画面の選択から引くと、
  // 対象を選ぶ前に別の地物が強調されることがある。
  //
  // 倍率だけが変わったときは、引き直さない。年・記録・表示設定が変わったら引き直す。
  // 引き直さないと、前の年の形を強調したまま、今の年の形を切る。
  const liveTime = useStore(store, (s) => s.currentTime);
  const liveDomain = useStore(store, (s) => s.domain);
  const liveFilter = useStore(store, (s) => s.filter);
  const liveDisplayControl = useStore(store, (s) => s.displayControl);
  // 隠した面は選んでいるあいだだけ描くので、引く関数は選択も読む。
  const liveActiveFeature = useStore(store, (s) => s.activeFeature);
  const knifeState = knife.state;
  const targetShape = useMemo((): TargetShape | undefined => {
    if (
      knifeState.phase === KNIFE_PHASE.Inactive ||
      knifeState.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return undefined;
    }
    return resolveLeafShape?.(knifeState.targetId);
  }, [
    knifeState,
    resolveLeafShape,
    // `resolveLeafShape` の中で読む値。変わったら引き直す。
    liveTime,
    liveDomain,
    liveFilter,
    liveDisplayControl,
    liveActiveFeature,
  ]);

  // 飛び地のある面と、外周が自身に接する面は、何度横切っても 2 つにしか分かれない。そのことを
  // 確定前に通知する。判定は分割と同じ `splitsIntoManyPieces` で行う。
  const targetIdForNotice = knifeState.phase === KNIFE_PHASE.Inactive || knifeState.phase === KNIFE_PHASE.SelectingTarget
    ? undefined : knifeState.targetId;
  const twoPiecesReason = useMemo((): string | null => {
    if (targetShape === undefined || targetIdForNotice === undefined) return null;
    const target = resolveFeature(targetIdForNotice);
    if (target?.kind !== FEATURE_KIND.Leaf) return null;
    // 分割は記録された輪を切るので、この判定にも、強調の形ではなく記録の形を使う。
    if (shapeCirclesWorld(target.shape)) {
      return (leafShapePieces(target.shape)?.length ?? 0) > 1 ? KNIFE_STRINGS.twoPiecesReasonExclave : null;
    }
    const recorded = recordedLeafShape(target.shape, resolveStore());
    if (recorded === undefined || recorded.length === 0 || splitsIntoManyPieces(recorded)) return null;
    // 1 つの輪で 2 つにしかならないのは、外周が自分に接する面だけ。画面ではこれを「穴」と呼ぶ。
    return recorded.length > 1
      ? KNIFE_STRINGS.twoPiecesReasonExclave
      : KNIFE_STRINGS.twoPiecesReasonHole;
  }, [targetShape, targetIdForNotice, resolveFeature, resolveStore, liveDomain, liveTime]);
  const twoPiecesNote =
    twoPiecesReason === null
      ? null
      : KNIFE_STRINGS.twoPiecesNote(twoPiecesReason);

  // 面積は、右サイドバーと同じ測り方をする。
  const equatorLengthKm = useStore(
    store,
    (s) => s.projectSettings.equatorLengthKm,
  );
  const flattening = useStore(store, (s) => s.projectSettings.flattening);
  const geoParams = useMemo(
    () => createGeoParams(equatorLengthKm, flattening),
    [equatorLengthKm, flattening],
  );
  // 板の面積と、小さい方の枠の片は、同じ `pieceAreasKm2` の数から出す。
  const pieceAreas = useMemo((): readonly string[] | undefined => {
    if (knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) return undefined;
    return pieceAreasKm2(knifeState.result, geoParams).map(formatAreaKm2);
  }, [knifeState, geoParams]);
  const smallestIndex = useMemo((): number | undefined => {
    if (knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) return undefined;
    return smallestPieceIndex(knifeState.result, geoParams);
  }, [knifeState, geoParams]);
  // 飛び地の形と呼び名は、行き先を変えても同じなので、1 回だけ作る。
  const outlines =
    knifeState.phase === KNIFE_PHASE.ChoosingInheritor ? knifeState.result.outlines : undefined;
  const islandRows = useMemo(() => {
    if (outlines === undefined || outlines.islands.length === 0) return undefined;
    const areas = outlines.islands.map(({ whole }) => confirmedArea(whole));
    // 閉じた線では `fixed` が空なので、方角の基準にする土地全体を、分けた 2 つの片から取る。
    const all = outlines.original === undefined
      ? [...areas, ...outlines.fixed.map(({ whole }) => confirmedArea(whole))].flat()
      : outlines.original.pieces.flatMap(confirmedArea);
    return summarizePieces(areas, all).map(({ number, direction }, i) => ({
      area: areas[i]!,
      label: KNIFE_STRINGS.islandLabel(
        number,
        KNIFE_DIRECTION_LABEL[direction],
        formatAreaKm2(sideAreaKm2(outlines.islands[i]!.whole, geoParams)),
      ),
      options: placesFor(outlines.islands[i]!),
    }));
  }, [outlines, geoParams]);
  const { placeIsland, showIsland } = knife;
  const islands = useMemo((): IslandChoicesProps | undefined => {
    if (islandRows === undefined || outlines === undefined || knifeState.phase !== KNIFE_PHASE.ChoosingInheritor) {
      return undefined;
    }
    return {
      islands: islandRows.map((row, i) => ({ ...row, place: placeOf(outlines.islands[i]!, i, knifeState.result.islandPlaces ?? INITIAL_PLACES, knifeState.selectedIndex) })),
      geometric: outlines.geometric === true,
      shownIsland: knifeState.shownIsland,
      onPlace: placeIsland,
      onShow: showIsland,
    };
  }, [islandRows, outlines, knifeState, placeIsland, showIsland]);
  // 扁平率が変わったら、選び直していない引き継ぎ先を、新しい大小に合わせる。そうしないと、
  // 画面の面積と合わない。
  const followGeoParams = knife.followGeoParams;
  // 描画前に追随させる（面積だけ新しい設定になり、選択が古い大小のまま描画される 1 フレームを
  // 作らない）。
  useLayoutEffect(() => {
    followGeoParams(geoParams);
  }, [followGeoParams, geoParams]);

  // 対象の形が取得できなくなったら（非表示・その年に無い）、対象を選ぶ段階へ戻る。ツールは
  // 継続する。`resolveLeafShape` が無いときと、重なりの解決を待っている間は、何もしない。
  const dropTarget = knife.dropTarget;
  const knifeFlow = knife.flow;
  const onTargetGone = props.onTargetGone;
  // プロパティ欄の入力途中フラグ（年の移動で破棄した内容を通知するときにも参照するため、
  // 監視処理より前に置く）。
  const propertiesDirtyRef = useRef(false);
  // ツールを終了するコミットでは確認しない（読み込みで対象が消えても、対象を
  // 解除したとはみなさない）。
  const knifeArmedNow = useStore(
    store,
    (s) => s.mode === EDIT_MODE.Edit && s.activeTool === TOOL_ID.EditKnife,
  );
  // 確定できる分断線（2 点以上）があれば、ツールを切り替える前に確認する
  // （`shell/useDraftSwitchGuard`）。
  const cutPoints =
    knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points.length : 0;
  const cutClosed =
    knife.state.phase === KNIFE_PHASE.DrawingCut &&
    knife.state.line.kind === KNIFE_LINE_KIND.Closed;
  // 分割後の属性を保持している状態（入力中と、その保存が拒否された後）。
  const cutHoldsProperties =
    knife.flow === KNIFE_FLOW.EnteringProperties || knife.flow === KNIFE_FLOW.Rejected;
  const releaseTarget = knife.releaseTarget;
  const letTargetGo = useCallback((): void => {
    releaseTarget();
    unpromoteOwnTarget();
  }, [releaseTarget, unpromoteOwnTarget]);
  // ［選択を解除］で確認の画面を出している間は真。［破棄する］なら、対象の選択も外す。
  const releasesOnDiscardRef = useRef(false);
  const knifeGuard: DraftSwitchGuard = useDraftSwitchGuard({
    store,
    toolId: TOOL_ID.EditKnife,
    // 2 点で確定できる。引き継ぐ面を選んでいる間と、名前を入力している間も、分けた形が無くなるので
    // 確認する。1 点で世界を一周する線も確定できる。
    asksOnToolSwitch:
      cutPoints >= 2 ||
      cutClosed ||
      knife.flow === KNIFE_FLOW.ChoosingInheritor ||
      cutHoldsProperties,
    drawingIdentity: knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points : knife.state,
    heldTargetId: knife.targetId,
    // 年を動かすときも、同じ条件で確認する。
    vertexCount: cutPoints,
    onArm: () => {
      // 前に使ったときの控えが残っていると、対象を離したときに古い選択へ戻る。
      forgetOwnPromotion();
      knife.start();
      // 選んである末端地物を、そのまま対象にする。集約地物や形の無い地物なら、選んでもらう。
      const target = initialTargetOf(store.getState(), resolveFeature);
      if (target === null || target.kind !== FEATURE_KIND.Leaf) return;
      if (resolveLeafShape !== undefined && resolveLeafShape(target.id) === undefined) return;
      knife.selectTarget(target.id);
    },
    onDisarm: knife.resetForSwitch,
    // Escape の「捨てる」で 1 段階戻る。点を配置していれば点を破棄し、名前を入力していれば対象を
    // 外す。
    onDiscardPoints: () => {
      if (
        !releasesOnDiscardRef.current &&
        knife.state.phase === KNIFE_PHASE.DrawingCut &&
        knife.state.line.points.length > 0
      ) {
        knife.discardCutLine();
        return;
      }
      letTargetGo();
    },
    // 年の移動時の［破棄する］は下書きだけを破棄し、対象は選択したままにする（対象が存在しない
    // 年なら、下の監視処理が解除する）。
    onDiscardForTimeMove: knife.discardForTimeMove,
    describeDraft: () => {
      if (cutHoldsProperties) {
        return propertiesDirtyRef.current
          ? DRAFT_DISCARD_STRINGS.discardedCutAndTyped
          : DRAFT_DISCARD_STRINGS.discardedCut;
      }
      if (knife.flow === KNIFE_FLOW.ChoosingInheritor) return DRAFT_DISCARD_STRINGS.discardedCut;
      return cutPoints > 0 ? DRAFT_DISCARD_STRINGS.discarded(cutPoints) : '';
    },
    onDraftDiscarded: props.onDraftDiscarded,
    onDraftLost: props.onDraftLost,
    onFocusSelection: props.onFocusSelection,
    onDraftHeldChange: props.onDraftHeldChange,
  });

  const askBeforeRelease = cutPoints >= 2 || cutClosed;
  const askOnEscape = knifeGuard.askOnEscape;
  /** ［選択を解除］。確定できる分断線があるときは、Esc と同じく破棄する前に確認する。 */
  const onClearTarget = useCallback((): void => {
    if (askBeforeRelease) {
      releasesOnDiscardRef.current = true;
      askOnEscape();
      return;
    }
    letTargetGo();
  }, [askBeforeRelease, askOnEscape, letTargetGo]);

  // 確認の画面の間は待つ。
  const knifeIsBoardOpen = knifeGuard.isBoardOpen;
  const knifeBoard = knifeGuard.pending;
  useEffect(() => {
    if (knifeBoard === null) releasesOnDiscardRef.current = false;
  }, [knifeBoard]);
  useEffect(() => {
    if (resolveLeafShape === undefined) return;
    if (!knifeArmedNow) return;
    if (knifeFlow === KNIFE_FLOW.Idle || knifeFlow === KNIFE_FLOW.ConflictPaused) return;
    if (
      knifeState.phase === KNIFE_PHASE.Inactive ||
      knifeState.phase === KNIFE_PHASE.SelectingTarget
    ) {
      return;
    }
    if (targetShape !== undefined) return;
    if (knifeIsBoardOpen()) return;
    dropTarget();
    // 手放した理由を言う。居ないのか隠れたのかは宿主が見分ける。
    if (resolveFeature(knifeState.targetId) === undefined) onTargetGone?.(knifeState.targetId);
  }, [
    knifeArmedNow,
    knifeState,
    knifeFlow,
    targetShape,
    resolveLeafShape,
    dropTarget,
    resolveFeature,
    onTargetGone,
    knifeIsBoardOpen,
    knifeBoard,
  ]);

  // 分割後に記録が変更された場合（元に戻す操作など）、分割した形が現在の面に対応するものかを
  // 確認する。
  const recheckCut = knife.recheckCut;
  const knifePaused = knifeFlow === KNIFE_FLOW.ConflictPaused;
  useEffect(() => {
    if (!knifePaused) recheckCut();
  }, [liveDomain, knifePaused, recheckCut]);

  // 状態が変わるたびに描き直す。空なら、地図から消える。
  useEffect(() => {
    drawSink.drawKnife(
      buildKnifePrimitives({ state: knife.state, targetShape, zoom }, style),
    );
  }, [knife.state, targetShape, zoom, drawSink, style]);

  // 分断線の確定。ボタンと Enter が、同じ条件と処理を使う。
  const drawingCut = knife.state.phase === KNIFE_PHASE.DrawingCut;
  /** 分割には数秒かかることがある。その間はボタンを「分割しています…」にし、2 回目の操作を受け付けない。 */
  const knifeDeferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );
  const confirmCut = knife.confirmCut;
  const runConfirmCut = useCallback(() => {
    knifeDeferred.run(() => confirmCut());
  }, [knifeDeferred, confirmCut]);
  // 点が足りない間は、確定を押せない。開いた線は 2 点から。理由は「次の一手」に出す。
  const cutTooShort = drawingCut && !cutClosed && cutPoints < MIN_POINTS_TO_CUT;
  const canConfirmCut = drawingCut && !cutTooShort && !knifeDeferred.busy;

  // キー入力を受け付けるのは分割の途中だけ。重なりの解決画面が出ている間は、そちらが Esc キーを受け
  // 付ける。
  useToolKeydown({
    active: knife.flow !== KNIFE_FLOW.Idle && knife.flow !== KNIFE_FLOW.ConflictPaused,
    confirmOpen: () => knifeGuard.pending !== null,
    escapeInEditable: true,
    onEscape: (e, { inEditable, target }) => {
      // Escape は 1 回で 1 段だけ戻る。
      //
      //   0. 確認の画面が出ている → それに答える。ツールの切り替えで出たなら「続ける」、
      //      Escape で出たなら「捨てる」。
      //   1. 引き継ぐ面を選んでいる → その画面を閉じ、分断線へ戻る。キーは画面の側が受ける。
      //   2. 名前を入れている → 対象を外す所まで戻る。入れたものがあれば、先に確認する。
      //   3. 点がある → 点を全部捨てる。2 点以上なら、先に確認する。
      //   4. 対象を選んでいる → 対象を外す。
      //   5. 何も無い → 何もせず、`shell/escape-ladder.ts` に任せる。ここで止めると、
      //      ツールをやめられない。
      if (knifeGuard.pending !== null) {
        e.preventDefault();
        if (knifeGuard.pending === DISCARD_REASON.Escape) knifeGuard.discard();
        else knifeGuard.keep();
        return;
      }
      // 名前を入力しているとき。名前や種別を入力したか、引き継ぐ面か飛び地の行き先を
      // 変更していれば、確認する。フォーカスのある欄だけを見ると、地図を押した後の Escape で、
      // 確認なしに消える。
      if (knife.flow === KNIFE_FLOW.EnteringProperties) {
        e.preventDefault();
        // ユーザーが選択した時点のフラグを参照する。現在の大小と比べ直すと、扁平率を変更しただけで
        // 結果が変わる。
        const inheritChosen = knife.inheritChosenByUser;
        if (escapeAsksBeforeDiscard(
          propertiesDirtyRef.current || inheritChosen,
          inEditable,
          target?.pristine === true,
        )) {
          knifeGuard.askOnEscape();
          return;
        }
        letTargetGo();
        return;
      }
      if (inEditable) return; // ここから下は文字の欄の中では動かさない。
      // 拒否された後の Escape は、重なりの解決をやめたときと同じく分断線の引き直しへ戻る。
      if (knife.flow === KNIFE_FLOW.Rejected) {
        e.preventDefault();
        knife.resumeFromRejected();
        return;
      }
      if (
        knife.state.phase === KNIFE_PHASE.DrawingCut &&
        knife.state.line.points.length > 0
      ) {
        e.preventDefault();
        // 2 点以上あれば、先に確認する。
        if (askBeforeRelease) {
          knifeGuard.askOnEscape();
          return;
        }
        knife.discardCutLine();
        return;
      }
      if (knife.targetId !== null) {
        e.preventDefault();
        letTargetGo();
        return;
      }
      return;
    },
    onOtherKey: (e) => {
      // ここから下は作図中のキー操作だけ。文字の入力欄の中は、上の確認で既に抜けている。
      if (!drawingCut) return;
      // Enter は、点が足りなくても止める。止めないと、フォーカスの残ったツールのボタンが押され、
      // 線が消える。
      if (e.key === 'Enter') {
        e.preventDefault();
        if (canConfirmCut) runConfirmCut();
        return;
      }
      if (undoesToolPoint(DRAFTING_TOOL.Knife, e)) {
        e.preventDefault();
        knife.undoCutPoint();
      }
    },
    // `knife.state` を丸ごと入れる。点の数も見るので、点を打つたびに作り直す。
    deps: [
      knife.flow,
      knife.state,
      knife.targetId,
      knife.discardCutLine,
      letTargetGo,
      askBeforeRelease,
      knife.resumeFromRejected,
      knife.undoCutPoint,
      knifeGuard,
      knife.inheritChosenByUser,
      canConfirmCut,
      runConfirmCut,
    ],
  });

  // 分割の途中かをホストへ伝える。
  useReportDrawing(
    props.onDrawingChange,
    knife.flow !== KNIFE_FLOW.Idle && knife.targetId !== null,
    knife.targetId,
  );

  // 戻す点が無いのは、点が 1 つも無い間だけ。引き継ぐ面を選んでいる間と、名前を入力している間は
  // 「ある」とする。
  const onUndoPointChange = props.onUndoPointChange;
  const knifeHasUndoPoint = !(
    knife.state.phase === KNIFE_PHASE.DrawingCut && knife.state.line.points.length === 0
  );
  // 点を描いた直後の Ctrl+Z が、大域にも届く前に持ち主を確定する。
  useReportUndoPoint(onUndoPointChange, knifeHasUndoPoint);

  // 編集メニューの「元に戻す」。点を打っていて、確認の画面が出ていない間だけ、点を 1 つ戻す。
  const onToolPointUndoChange = props.onToolPointUndoChange;
  const knifePointUndo =
    cutPoints > 0 &&
    knife.flow !== KNIFE_FLOW.ConflictPaused &&
    knifeGuard.pending === null
      ? knife.undoCutPoint
      : null;
  useReportToolPointUndo(onToolPointUndoChange, DRAFTING_TOOL.Knife, knifePointUndo);

  // 名前と種別は、右サイドバーの「新規の姿」で入れる。地図の上に出すと、切った形が隠れる。
  // 上位領域は元の面から引き継ぐので、欄を出さない（`showParent: false`）。
  //
  // 名前を入れる段でなければ、何もしない。追加・分割・穴あけが同じ口を使うので、`null` を入れると、
  // ほかのツールの欄を消してしまう。片付けも、自分が入れたものが残っているときだけ行う。
  const addDraft = props.addDraft;
  // 名前を入れている段か。
  const enteringProperties = knife.flow === KNIFE_FLOW.EnteringProperties;
  // 名前を入力している間に地図を押したかどうか。押した場合は、操作できない理由を案内に表示する。
  const [mapLockedHint, setMapLockedHint] = useState(false);
  useEffect(() => {
    if (!enteringProperties) setMapLockedHint(false);
  }, [enteringProperties]);
  const enteringTime = anchorTime();
  // 値で比べる。同じ年を別のオブジェクトで受け取っても、欄を作り直さない。
  const enteringTimeKey = timePointKey(enteringTime);
  const knifeSave = knife.save;
  const knifeCancel = knife.cancel;
  // 引き継ぐ面を選ぶ画面の［キャンセル］は、分断線ごと分割をやめる。黙って閉じると、線が消えた
  // 理由が画面から分からないので、やめたことを状態行に出す。
  const statusMessages = props.statusMessages;
  const cancelAtInheritor = useCallback((): void => {
    knifeCancel();
    statusMessages?.notice(KNIFE_STRINGS.cancelledAtInheritor);
  }, [knifeCancel, statusMessages]);
  const knifeCarriedFields = knife.carriedFields;
  /** 時間がかかるのは［保存］なので、ここでも「分割しています…」を表示し、2 回目の操作を受け付けない。 */
  const knifeSaveDeferred = useDeferredCommit(
    props.commitScheduler === undefined
      ? undefined
      : { schedule: props.commitScheduler },
  );
  const runKnifeSave = useCallback(
    (properties: Parameters<typeof knifeSave>[0]) => {
      // 読み込み中は、保存せずに入力欄を残す。確定時に拒否すると、分断線と名前を
      // 破棄することになる。
      if (store.getState().refuseEditDuringLoad()) return;
      knifeSaveDeferred.run(() => knifeSave(properties));
    },
    [knifeSaveDeferred, knifeSave, store],
  );
  const saveBusy = knifeSaveDeferred.busy;
  // 名前か種別に何か入れたか。欄が変わったときに知らせる。
  const onPropertiesDirtyChange = useCallback((dirty: boolean) => {
    propertiesDirtyRef.current = dirty;
  }, []);
  useEffect(() => {
    if (!cutHoldsProperties) propertiesDirtyRef.current = false;
  }, [cutHoldsProperties]);
  // 名前を入力する段階の案内。線を延長した先でも切れたことと、残りの部分が 1 つの新しい地物になることを、先頭に
  // 表示する。右サイドバーに行を追加すると、低いウィンドウで［保存］が押せなくなる。
  const enteringResult =
    knife.state.phase === KNIFE_PHASE.EnteringProperties ? knife.state.result : undefined;
  const enteringPrefix = useMemo((): string => {
    if (enteringResult === undefined) return '';
    const newPieces =
      enteringResult.pieces.length - 1;
    const beyond =
      enteringResult.cutsBeyondLine === true ? KNIFE_STRINGS.beyondLineShort : '';
    const shared = newPieces >= 2 ? KNIFE_STRINGS.groupedPiecesNote(newPieces) : '';
    return `${beyond}${shared}`;
  }, [enteringResult]);
  // 名前の入力欄にも、どの面に付ける名前かを地図のラベルと同じ番号で表示する。
  const inheritIndex =
    knife.state.phase === KNIFE_PHASE.EnteringProperties ? knife.state.inheritIndex : undefined;
  const namedPiecesNote = useMemo((): string | null => {
    if (enteringResult === undefined) return null;
    const pieces = enteringResult.pieces;
    const named = summarizePieces(pieces.map(confirmedArea)).filter((_, i) => i !== inheritIndex);
    const only = named.length === 1 ? named[0] : undefined;
    return KNIFE_STRINGS.namedPiecesNote(
      only === undefined
        ? named.map((s) => String(s.number))
        : [KNIFE_STRINGS.pieceLabel(only.number, KNIFE_DIRECTION_LABEL[only.direction], null)],
    );
  }, [enteringResult, inheritIndex]);
  const liveRevision = useLiveRevision(store);
  const endNotice = useMemo(
    () => enteringProperties && knife.targetId !== null ? props.carveEndNotice?.(knife.targetId) ?? null : null,
    [enteringProperties, knife.targetId, props.carveEndNotice, liveRevision],
  );
  useEffect(() => {
    if (addDraft === undefined || !enteringProperties) return;
    const mine: AddDraftPrompt = {
      // できるのは面。
      tool: ADD_TOOL_KIND.Face,
      parentCandidates: NO_PARENT_CANDIDATES,
      defaultParentId: null,
      currentTime: enteringTime,
      showParent: false,
      ...initialFieldsOf(knifeCarriedFields),
      onChooseParent: NOOP_CHOOSE_PARENT,
      // 種別も含めて、全部渡す。
      onSave: runKnifeSave,
      onCancel: knifeCancel,
      busyLabel: saveBusy ? KNIFE_STRINGS.committing : null,
      note: endNotice === null ? namedPiecesNote : `${namedPiecesNote ?? ''}${endNotice}`,
      onDirtyChange: onPropertiesDirtyChange,
    };
    addDraft.set(mine);
    // 局面を離れる・道具を降りる・アンマウントの全経路で必ず閉じる。
    return () => {
      if (addDraft.get() === mine) addDraft.set(null);
    };
  }, [
    addDraft,
    enteringProperties,
    enteringTimeKey,
    endNotice,
    knifeCarriedFields,
    runKnifeSave,
    knifeCancel,
    saveBusy,
    namedPiecesNote,
    onPropertiesDirtyChange,
  ]);

  // モーダルは、引き継ぐ面を選ぶ画面と確認画面だけ。名前は右サイドバーで入力するので、
  // モーダルではない。モーダルと伝えると、名前を入力している間に Ctrl+S が効かなくなる。
  useReportModal(
    props.onModalChange,
    knife.flow === KNIFE_FLOW.ChoosingInheritor || knifeGuard.pending !== null,
  );

  // 地図のクリック。対象を選ぶ段なら、その点の地物を選ぶ。線を引く段なら、最初の点の円の中なら線を
  // 閉じ、外なら点を打つ。
  //
  // 世界を一周する線で分けられるのは、一周する輪のある面だけ。
  const targetCirclesWorld = targetShape !== undefined && 'world' in targetShape;
  const circleWorldRadius = useMemo(
    () => (zoom > 0 ? DEFAULT_KNIFE_STYLE.circleRadiusPx / zoom : Infinity),
    [zoom],
  );

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number; ctrlKey?: boolean }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const s = knife.state;
      // 名前を入力している間は、地図のクリックを受け付けるだけで何もせず、理由を案内に表示する。
      if (s.phase === KNIFE_PHASE.EnteringProperties) {
        setMapLockedHint(true);
        return;
      }
      const world = screenToWorld(e.clientX, e.clientY);
      if (s.phase === KNIFE_PHASE.SelectingTarget) {
        const fid = featureAtPoint(world);
        if (fid !== null) knife.selectTarget(fid);
        return;
      }
      if (s.phase === KNIFE_PHASE.DrawingCut) {
        const first = s.line.points[0];
        // 円の大きさは画面の px で決まるので、度に直して比べる。円は 1 周ごとに描かれるので、
        // 押した所と、点を打つ所の両方で測る。
        const placed = placedShortWay(s.line.points.at(-1), world);
        // 一周する線で分けられる面では、世界を回って戻った、最初の点の 1 周先でも閉じる。
        const around = targetCirclesWorld ? [placedShortWay(first, world)] : [];
        const within =
          first !== undefined &&
          [world, placed, ...around].some((p) => Math.hypot(first.lon - p.lon, first.lat - p.lat) <= circleWorldRadius);
        const insideCircle =
          within && shouldCloseOnCircleClick(s.line.points.length, true);
        if (first !== undefined && insideCircle) {
          knife.clickInsideCircle(world, true);
        } else {
          // 地図の端と外は極の点になる（面の輪郭と同じ）。
          knife.placeCutPoint(pressedPole(world, poleReachDeg(screenToWorld, snapSettings, e)) ?? world);
        }
      }
    },
    [knife, screenToWorld, featureAtPoint, circleWorldRadius, targetCirclesWorld, snapSettings],
  );

  // カメラの素通し（車輪と左以外のポインタ。左ボタンは道具の入力）。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  // オプションバーに、案内と［確定］［キャンセル］などを表示する。［1 つ戻す］は、ボタンの列に
  // 収まらないので設定側に置く。
  const rejected = knife.flow === KNIFE_FLOW.Rejected;
  const knifeCommit = useMemo(
    () =>
      drawingCut
        ? [
            {
              id: 'confirm',
              testId: 'knife-confirm-cut',
              label: knifeDeferred.busy ? KNIFE_STRINGS.committing : KNIFE_STRINGS.confirmCut,
              disabled: !canConfirmCut,
              busy: knifeDeferred.busy,
              onClick: runConfirmCut,
            },
            {
              id: 'cancel',
              testId: 'knife-cancel',
              label: KNIFE_STRINGS.cancel,
              onClick: () => knife.cancel(),
            },
          ]
        : // **素性入力中も確定欄を空にしない**（追加の道具と同じ形＝`ADD_STRINGS` の側の
          // 名前を入れている間も［キャンセル］は残す。名前の欄にフォーカスがあると、
          // Escape がツールに届かない。保存は右サイドバーで行う。
          //
          // 断られたときは［戻って編集］も出す。押すと Esc と同じく、点と名前を残して引き直しへ
          // 戻る。
          rejected || enteringProperties
          ? [
              ...(rejected
                ? [
                    {
                      id: 'back',
                      testId: 'knife-rejected-back',
                      label: ADD_STRINGS.backToDrawing,
                      onClick: () => knife.resumeFromRejected(),
                    },
                  ]
                : []),
              {
                id: 'cancel',
                testId: 'knife-cancel',
                label: KNIFE_STRINGS.cancel,
                onClick: () => knife.cancel(),
                // 保存の間は、やめられない。
                disabled: saveBusy,
              },
            ]
          : [],
    // 依存には要るものだけを入れる。ツールの戻り値を丸ごと入れると、毎回ボタンを作り直す。
    [
      drawingCut,
      rejected,
      enteringProperties,
      runConfirmCut,
      knifeDeferred.busy,
      canConfirmCut,
      saveBusy,
      knife.cancel,
      knife.resumeFromRejected,
    ],
  );
  const cutLine = knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line : null;
  const cutCirclesWorld = useMemo(
    () => targetCirclesWorld && cutLine !== null && circlingCut(cutLine) !== null,
    [targetCirclesWorld, cutLine],
  );
  const offersCircling = targetCirclesWorld && cutLine !== null && canCircleCut(cutLine);
  const knifeUndoButton = useMemo(
    () =>
      drawingCut ? (
        <button
          type="button"
          data-testid="knife-undo"
          disabled={
            knife.state.phase !== KNIFE_PHASE.DrawingCut ||
            knife.state.line.points.length === 0
          }
          onClick={() => knife.undoCutPoint()}
        >
          {KNIFE_STRINGS.undoVertex}
        </button>
      ) : null,
    [drawingCut, knife.state, knife.undoCutPoint],
  );
  const knifeExtras = useMemo(
    () => (
      <>
        {knifeUndoButton}
        {offersCircling && <CirclingButton circling={false} idPrefix="knife" onCircle={knife.circleCutLine} />}
        {/* 対象を選ぶ段でも、押せない形で出す。後から出すと、ボタンの並びが動く。 */}
        {(drawingCut || knife.flow === KNIFE_FLOW.SelectingTarget) && (
          <button type="button" data-testid="knife-clear" disabled={!drawingCut} onClick={onClearTarget}>
            {KNIFE_STRINGS.clear}
          </button>
        )}
      </>
    ),
    [knifeUndoButton, offersCircling, knife.circleCutLine, drawingCut, knife.flow, onClearTarget],
  );
  // 現在のツールが分割のときだけ、オプションバーに表示する。`flow` はツールを外してから 1 回遅れて
  // 変わるので、それだけで判定すると、次のツールの中身を上書きする。
  const knifeArmedHoldsBar = (knife.flow !== KNIFE_FLOW.Idle) && knifeGuard.armed;
  // 案内の文。断られた理由があれば、それを先に出す。
  //   - 確定の途中: 「分割しています…」
  //   - 名前を入れている: 入れる場所。地図を押されたら、触れないことを言う。
  //   - 線を閉じた: 閉じたこと。
  //   - 点が足りない: 確定を押せない理由。
  //   - 2 つにしか分かれない面: そのこと。閉じた線では、いつも 2 つなので言わない。
  const knifeNextStep = useMemo((): string => {
    if (knife.message !== null) return knife.message;
    if (saveBusy || knifeDeferred.busy) return KNIFE_STRINGS.committing;
    if (enteringProperties) {
      return `${enteringPrefix}${
        mapLockedHint
          ? KNIFE_STRINGS.mapLockedWhileNaming
          : KNIFE_STRINGS.nextStepEnterProperties
      }`;
    }
    if (drawingCut) {
      if (cutClosed) return cutCirclesWorld ? KNIFE_STRINGS.nextStepCircled : KNIFE_STRINGS.nextStepClosed;
      // 末尾が切れるので、大事な順に並べる。
      const reason = cutTooShort
        ? KNIFE_STRINGS.cutNeedsPoints(cutPoints)
        : '';
      const note =
        twoPiecesReason === null
          ? ''
          : KNIFE_STRINGS.twoPiecesShort(twoPiecesReason);
      // 1 点目の後は、理由だけにする。案内も足すと、幅 1280px で切れる。
      return `${reason}${note}${cutPoints === 1 ? '' : knife.guide}`;
    }
    return knife.guide;
  }, [
    knife.message,
    knife.guide,
    saveBusy,
    knifeDeferred.busy,
    enteringProperties,
    enteringPrefix,
    mapLockedHint,
    drawingCut,
    cutClosed,
    cutCirclesWorld,
    cutTooShort,
    cutPoints,
    twoPiecesReason,
  ]);
  useToolBarChrome({
    optionBar,
    active: knifeArmedHoldsBar,
    slotId: 'knife',
    // 名前を入力する段階では、どこで入力するかまで案内する。拒否された理由があれば、それを先に
    // 表示する。
    nextStep: knifeNextStep,
    nextStepIsRefusal:
      knife.message !== null || (mapLockedHint && enteringProperties && !saveBusy && !knifeDeferred.busy),
    commit: knifeCommit,
    extras: knifeExtras,
  });

  // 対象の欄は、このツールが設定する。まだ選んでいないのに、一覧で選んだ地物の名前が
  // 出ないようにするため。
  const knifeStage = useMemo(() => {
    switch (knife.state.phase) {
      case KNIFE_PHASE.Inactive:
        return null;
      case KNIFE_PHASE.SelectingTarget:
        return KNIFE_STRINGS.stage(1);
      case KNIFE_PHASE.DrawingCut:
        return KNIFE_STRINGS.stage(2);
      case KNIFE_PHASE.ChoosingInheritor:
        return KNIFE_STRINGS.stage(3);
      case KNIFE_PHASE.EnteringProperties:
        return KNIFE_STRINGS.stage(4);
    }
  }, [knife.state.phase]);
  // 選んだ対象がその年に無ければ、「（この年には存在しません）」と出す。
  const knifeAbsentText = useAbsentTargetText(store, props.describeAbsent, knife.targetId);
  const knifeTargetName = useMemo(() => {
    if (knife.targetId === null) return knifeAbsentText;
    const feature = resolveFeature(knife.targetId);
    return feature === undefined ? knifeAbsentText : describeOptionBarTarget(feature);
  }, [knife.targetId, resolveFeature, knifeAbsentText, liveRevision]);
  // 継承先の板の「○○として残る」の名前（種別を添えない素の表示名）。
  const knifeTargetDisplayName = useMemo(() => {
    if (knife.targetId === null) return undefined;
    const feature = resolveFeature(knife.targetId);
    return feature === undefined ? undefined : featureDisplayName(feature);
  }, [knife.targetId, resolveFeature, liveRevision]);
  useToolBarTarget({
    optionBar,
    active: knifeArmedHoldsBar,
    stage: knifeStage,
    targetName: knifeTargetName,
  });

  // 今やめると無くなるもの（確認の文に出す）。
  const held =
    knife.state.phase === KNIFE_PHASE.ChoosingInheritor || knife.state.phase === KNIFE_PHASE.EnteringProperties
      ? DRAFT_DISCARD_STRINGS.held(
          DRAFT_DISCARD_STRINGS.heldCut(knife.state.line.points.length),
          propertiesDirtyRef.current,
          addDraft?.typedName() ?? '',
        )
      : undefined;

  return (
    <KnifeToolChrome
      knife={knife}
      guard={knifeGuard}
      held={held}
      pieceAreas={pieceAreas}
      smallestIndex={smallestIndex}
      islands={islands}
      targetName={knifeTargetDisplayName}
      twoPiecesNote={twoPiecesNote}
      onCancelAtInheritor={cancelAtInheritor}
      onMapPointerDown={onMapPointerDown}
      onMapWheel={onMapWheel}
      onMapCameraPointerDown={onMapCameraPointerDown}
      onMapCameraPointerMove={onMapCameraPointerMove}
      onMapCameraPointerUp={onMapCameraPointerUp}
      onMapCameraPointerCancel={onMapCameraPointerCancel}
    />
  );
}

interface KnifeToolChromeProps<S> {
  readonly knife: ReturnType<typeof useKnifeTool<S>>;
  /** 捨てる前の確認。 */
  readonly guard: DraftSwitchGuard;
  /** 線を確定した後に失うものの文。線を描いている間は無い。 */
  readonly held: string | undefined;
  /** 引き継ぐ面を選ぶ画面に出す、面ごとの面積。 */
  readonly pieceAreas: readonly string[] | undefined;
  /** 小さい方の枠を付ける片。板の面積と同じ数で決める。 */
  readonly smallestIndex: number | undefined;
  /** 行き先を変えられる飛び地の一覧。 */
  readonly islands: IslandChoicesProps | undefined;
  /** 切る前の地物の名前（「○○として残る」の 1 文）。 */
  readonly targetName: string | undefined;
  /** 穴・飛び地で 2 つにまとまる注記（V10 ③④）。 */
  readonly twoPiecesNote: string | null;
  /** 引き継ぐ面を選ぶ画面の［キャンセル］。 */
  readonly onCancelAtInheritor: () => void;
  readonly onMapPointerDown: (e: { clientX: number; clientY: number; button?: number }) => void;
  /** ホイールを、地図の拡大へ渡す。 */
  readonly onMapWheel: (e: {
    clientX: number;
    clientY: number;
    deltaY: number;
    deltaMode: number;
  }) => void;
  /** 左でないボタンを、地図の移動へ渡す。 */
  readonly onMapCameraPointerDown: (e: PointerEvent) => void;
  readonly onMapCameraPointerMove: (e: PointerEvent) => void;
  readonly onMapCameraPointerUp: (e: PointerEvent) => void;
  readonly onMapCameraPointerCancel: (e: PointerEvent) => void;
}


function KnifeToolChrome<S>(props: KnifeToolChromeProps<S>): JSX.Element | null {
  const { knife, guard, held } = props;

  if (knife.flow === KNIFE_FLOW.Idle) return null;

  const choosing = knife.state.phase === KNIFE_PHASE.ChoosingInheritor;
  const entering = knife.state.phase === KNIFE_PHASE.EnteringProperties;

  return (
    <div className="knife-tool" data-testid="knife-tool" data-flow={knife.flow}>
      <span data-testid="knife-point-count" hidden>
        {knife.state.phase === KNIFE_PHASE.DrawingCut ? knife.state.line.points.length : 0}
      </span>
      {/* 地図の上に重ねる、入力を受ける層。左クリックはツールへ、ホイールと中ボタンは地図へ渡す。 */}
      {(knife.flow === KNIFE_FLOW.SelectingTarget ||
        knife.flow === KNIFE_FLOW.DrawingCut ||
        // 名前を入れている間も残し、ほかの地物を選んだり動かしたりさせない。
        knife.flow === KNIFE_FLOW.EnteringProperties) && (
        <ToolInputBridge
          className="knife-tool__input"
          testId="knife-input-layer"
          locked={knife.flow === KNIFE_FLOW.EnteringProperties}
          onMapPointerDown={props.onMapPointerDown}
          onMapWheel={props.onMapWheel}
          onMapCameraPointerDown={props.onMapCameraPointerDown}
          onMapCameraPointerMove={props.onMapCameraPointerMove}
          onMapCameraPointerUp={props.onMapCameraPointerUp}
          onMapCameraPointerCancel={props.onMapCameraPointerCancel}
        />
      )}

      {/* テストと読み上げのための隠し要素。画面の文は案内に出す。 */}
      <span data-testid="knife-guide" hidden>
        {knife.guide}
      </span>
      {knife.message !== null && (
        <span data-testid="knife-message" hidden>
          {knife.message}
        </span>
      )}

      {/* テストが読む、点の数。 */}
      <span data-testid="knife-cut-count" hidden>
        {knife.state.phase === KNIFE_PHASE.DrawingCut
          ? knife.state.line.points.length
          : 0}
      </span>

      {/* 引き継ぐ面を選ぶ画面。 */}
      {choosing && knife.state.phase === KNIFE_PHASE.ChoosingInheritor && (
        <InheritorModal
          pieces={knife.state.result.pieces.map(confirmedArea)}
          preview={inheritedPreview(knife.state.result, knife.state.selectedIndex).map(({ side, inherited }) => ({ area: confirmedArea(side), inherited }))}
          smallestIndex={props.smallestIndex ?? 0}
          selectedIndex={knife.state.selectedIndex}
          areas={props.pieceAreas}
          islands={props.islands}
          targetName={props.targetName}
          // 「2 つにしか分かれません」は、開いた線のときだけ表示する。閉じた線は常に 2 つに
          // 分かれるため。
          note={
            knife.state.line.kind === KNIFE_LINE_KIND.Open ? props.twoPiecesNote : null
          }
          beyondNote={
            knife.state.result.cutsBeyondLine === true ? KNIFE_STRINGS.beyondLineNote : null
          }
          refusal={knife.message}
          onSelect={(index) => knife.selectInheritor(index)}
          onConfirm={() => knife.confirmInheritor()}
          onCancel={props.onCancelAtInheritor}
          onBack={knife.backToCut}
        />
      )}

      {/* 名前を入れている段かを、テストが見るための隠し要素。 */}
      {entering && <span data-testid="knife-props" hidden />}

      {/* 分断線を捨てる前の確認。 */}
      <DraftGuardConfirm idPrefix="knife-draft-discard" guard={guard} held={held} />

      {knife.flow === KNIFE_FLOW.ConflictPaused && (
        <p data-testid="knife-conflict-paused" role="status">
          {KNIFE_STRINGS.conflictPaused}
        </p>
      )}

      {/* 断られたときの文を、テストが見るための隠し要素。文は案内に出す。 */}
      {knife.flow === KNIFE_FLOW.Rejected && knife.message !== null && (
        <span data-testid="knife-rejected" hidden>
          {knife.message}
        </span>
      )}
    </div>
  );
}
