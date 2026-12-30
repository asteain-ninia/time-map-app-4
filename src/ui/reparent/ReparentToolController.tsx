// 所属変更ツールの本体（FR-46〜FR-49・FR-94）。地図のクリックとキー操作を
// {@link useReparentTool} につなぎ、選んだ地物を地図とオプションバーに出し、ダイアログを開く。
//
// 記録は、ホストから渡された `onCommitted` を通してだけ書き換える。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ToolInputBridge, useToolCameraPassthrough } from '../shell/ToolInputBridge';
import { NOOP_COMMITTED, type ScreenToWorld, type FeatureAtPoint, type ResolveRecordedFeatures, type ResolveAnchorTime, type ResolveFeatures, type ResolveShapes, type ResolveVertexStore } from '../shell/tool-ports';
import {
  useReportDrawing,
} from '../shell/useToolReports';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { EditProposal, ProcessResult } from '../../domain/consistency/index';
import { isAreaFeature, type Feature } from '../../domain/feature';
import { stringTupleKey, type FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { AffiliationSnapshot } from '../../domain/editing/apply-affiliation-proposal';

import { absentAggregates } from '../../domain/hierarchy/existence';
import { buildForest } from '../../domain/hierarchy/forest';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import {
  affiliationRejectMessage,
  destinationCandidateFeatures,
  isLegalNewParent,
  type ParentDecision,
} from '../../domain/affiliation/index';
import type { CarryAcrossAbsence, CarryDestination } from '../../domain/affiliation/parent-carry';

import { buildReparentHighlight } from '../../render/reaffiliation-batch';
import type { DrawPrimitive } from '../../render/map-renderer';
import { type MapCameraInput, NOOP_MAP_CAMERA_INPUT } from '../map/index';
import type { SessionStore } from '../state/store';
import { EDIT_MODE } from '../state/session';
import type { OptionBarStore } from '../shell/option-bar';
import { useToolBarChrome, useToolBarTarget } from '../shell/useToolBarChrome';
import { describeOptionBarTarget } from '../shell/ToolOptionBar';
import { useAbsentTargetText, type DescribeAbsent } from '../shell/useAbsentTargetText';
import { useLiveRevision } from '../shell/useLiveRevision';
import { initialTargetOf } from '../shell/tool-initial-target';
import { TOOL_ID } from '../shell/tools';
import { useToolKeydown } from '../shell/useToolKeydown';
import { useDeferredCommit, type CommitScheduler } from '../shell/useDeferredCommit';

import {
  REPARENT_CHOICE,
  ReparentOptionsDialog,
  type ReparentChoice,
  type ReparentOptionsDialogProps,
} from './ReparentOptionsDialog';

import { REPARENT_STRINGS } from './strings';
import { presentPreviewTrial, type RecordPreviewPresentation, type ReparentCommitOptions } from './preview-decision';
import {
  REPARENT_FLOW,
  REPARENT_TARGET_SOURCE,
  useReparentTool,
  type ResolveReservedIds,
  type ReparentTargetSource,
  type ReparentPreviewTrial,
  type StartAffiliationProcess,
} from './useReparentTool';

/** 選んだ地物の強調を描く口。 */
export interface ReparentDrawSink {
  drawHighlight(primitives: readonly DrawPrimitive[]): void;
}

/** 何も描かない口。 */
export const NO_REPARENT_DRAW_SINK: ReparentDrawSink = {
  drawHighlight() {
  },
};

export interface ReparentToolControllerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 選んだまま、いまの年に存在しなくなった地物の名前を返す。 */
  readonly describeAbsent?: DescribeAbsent<S> | undefined;
  /** 記録の処理を始める関数。 */
  readonly startProcess: StartAffiliationProcess<S>;
  /** 確定する年に効いている地物。 */
  readonly resolveFeatures: ResolveFeatures;
  /** その年の記録にあるすべての地物。渡せば、その年に存在しない集約地物も移動先に選べる。 */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  /** 確定する年。 */
  readonly anchorTime: ResolveAnchorTime;
  /** 確定する年の頂点。 */
  readonly resolveStore: ResolveVertexStore;
  /** すべての年で使っている id。新しい上位領域と直轄領の採番で避ける。 */
  readonly resolveReservedIds: ResolveReservedIds;
  /** ポインタの位置を、世界の座標に直す。 */
  readonly screenToWorld: ScreenToWorld;
  /** 押した所に描かれている面。 */
  readonly featureAtPoint: FeatureAtPoint;
  /** 強調に使う形。 */
  readonly resolveShapes?: ResolveShapes | undefined;
  /** 選んだ地物の強調を描く先。 */
  readonly drawSink?: ReparentDrawSink | undefined;
  /** ホイールと左以外のボタンを、地図の移動・拡大へ渡す口。 */
  readonly mapCameraInput?: MapCameraInput | undefined;
  /**
   * オプションバー。ここから押し込むのは、対象・確定・設定。ツール名は `ToolOptionBar` が出す。
   * 渡さなくても動く。
   */
  readonly optionBar?: OptionBarStore | undefined;
  /** 記録する前に確認が要るなら、確認を出して真を返す。 */
  readonly askBeforeCommit?: ((result: ProcessResult<S>, commit: () => void) => boolean) | undefined;
  /** 確定した結果を、ホストに渡す。 */
  readonly onCommitted?:
    | ((
        result: ProcessResult<S>,
        snapshot: AffiliationSnapshot,
        source: ReparentTargetSource,
      ) => void)
    | undefined;
  /** 重なりが見つかったので、解決の画面を開く。 */
  readonly onConflicts?:
    | ((
        result: ProcessResult<S>,
        proposal: EditProposal<AffiliationSnapshot>,
        source: ReparentTargetSource,
        resume: () => void,
      ) => void)
    | undefined;
  /**
   * ツールが自分で選んだものがあるかを知らせる。ある間は、ホストがアプリ全体のショートカットを
   * 止める。
   */
  readonly onDrawingChange?: ((drawing: boolean) => void) | undefined;
  /** ダイアログが開いた・閉じたことを知らせる。開いている間は、保存も止める。 */
  readonly onModalChange?: ((open: boolean) => void) | undefined;
  /** 一覧でチェックした地物。あれば、それを対象にする。 */
  readonly markedFeatureIds?: readonly FeatureId[] | undefined;
  /** 確定を遅らせる口（{@link useDeferredCommit}）。テストでは、すぐに確定するものを渡す。 */
  readonly commitScheduler?: CommitScheduler | undefined;
  /**
   * 右サイドバーか右クリックから、1 件の地物を対象にする要求。`nonce` が変わるたびに受け付ける。
   * choice が null ならツールを選ぶだけで、それ以外は指定された選択肢でダイアログを開く。
   */
  readonly openOptionsRequest?:
    | { readonly nonce: number; readonly choice: ReparentChoice | null; readonly featureId: FeatureId }
    | null
    | undefined;
  /** 移動先がより新しい年に存在しなくなるときの予告。無ければ null。 */
  readonly parentAbsenceNotice?:
    | ((parentId: FeatureId, targetIds: readonly FeatureId[], carryAcrossAbsence?: CarryAcrossAbsence) => string | null)
    | undefined;
  /** 移す地物の、より新しい年の記録への引き継ぎの予告。 */
  readonly carryNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
        carryAcrossAbsence?: CarryAcrossAbsence,
        removedRecords?: ReadonlyMap<FeatureId, readonly TimePoint[]>,
      ) => readonly string[])
    | undefined;
  /** 下位領域をすべて失って、どの年にも存在しなくなる集約地物の予告。 */
  readonly emptiedNotice?: ReparentOptionsDialogProps['emptiedNotice'] | undefined;
  /** 確定の試しを通った前後の根の記録を比較する口。 */
  readonly recordPreview?: ((before: S, trial: ReparentPreviewTrial<S>) => RecordPreviewPresentation | null) | undefined;
  /** 引き継ぎが、存在しない期間をまたぐときの知らせ。 */
  readonly absenceCrossingNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
      ) => readonly string[])
    | undefined;
  /** より新しい年に、移動先が移す地物の下に入るので確定できないときの文。確定できるなら null。 */
  readonly cycleNotice?:
    | ((
        destination: CarryDestination,
        targetIds: readonly FeatureId[],
        features: readonly Feature[],
        carryAcrossAbsence?: CarryAcrossAbsence,
      ) => string | null)
    | undefined;
  /** 移動先がほかの年に持っていて、使い回す直轄領の名前。 */
  readonly reusedDirectDomainName?:
    | ((ownerId: FeatureId, targetIds: readonly FeatureId[]) => string | undefined)
    | undefined;
  readonly reusedDirectDomainNames?: ((ownerId: FeatureId, targetIds: readonly FeatureId[]) => ReadonlySet<string>) | undefined;
  /** その年の候補に無い地物の名前を、記録から探す。 */
  readonly recordedNameOf?: ((featureId: FeatureId) => string | undefined) | undefined;
  /** 対象にしていた地物が表示中の年に存在しなくなり、対象から外したことを知らせる口。 */
  readonly onTargetGone?: ((targetId: FeatureId) => void) | undefined;
}

function isExplicitSingleSource(source: ReparentTargetSource): boolean {
  return source === REPARENT_TARGET_SOURCE.Property || source === REPARENT_TARGET_SOURCE.ContextMenu;
}

export function ReparentToolController<S>(
  props: ReparentToolControllerProps<S>,
): JSX.Element | null {
  const { store, startProcess, resolveFeatures, anchorTime, screenToWorld, featureAtPoint, onConflicts } =
    props;
  const resolveStore = props.resolveStore;
  const resolveRecordedFeatures = props.resolveRecordedFeatures;
  const resolveReservedIds = props.resolveReservedIds;
  const mapCameraInput = props.mapCameraInput ?? NOOP_MAP_CAMERA_INPUT;
  // 右サイドバーか右クリックで 1 件を対象にしている間に見た、チェックの組み合わせ。対象を外した
  // 後に、同じチェックを対象へ引き継がないようにする。チェックが変わるか、ツールを選び直すまで引き
  // 継がない。
  const markedKeySeenFromSingleRef = useRef<string | null>(null);
  const hostOnCommitted = props.onCommitted;
  const onCommitted = useCallback(
    (result: ProcessResult<S>, snapshot: AffiliationSnapshot, source: ReparentTargetSource) => {
      // 1 件の操作を確定したら、覚えた組み合わせを捨て、残っているチェックを次の対象にする。
      if (isExplicitSingleSource(source)) {
        markedKeySeenFromSingleRef.current = null;
      }
      (hostOnCommitted ?? NOOP_COMMITTED)(result, snapshot, source);
    },
    [hostOnCommitted],
  );
  const resolveShapes = props.resolveShapes;
  const drawSink = props.drawSink ?? NO_REPARENT_DRAW_SINK;

  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  // 対象・移動先の名前・地図の強調・実際に移す地物を、年と記録が動くたびに取り直す。
  const liveRevision = useLiveRevision(store);
  const documentLoadActive = useStore(store,s=>s.documentLoadActive);
  const previewRevision=useMemo(()=>({liveRevision,documentLoadActive}),[liveRevision,documentLoadActive]);

  // ［キャンセル］を押したら、ツールも終える。終えないと、ツールのボタンが押された見た目のまま、
  // もう一度押しても何も起きない。
  //
  // Escape はここを通らない。Escape は 1 回に 1 段だけ戻り、ツールを終えるのは
  // `shell/escape-ladder.ts`。地物の選択は、このツールが選んだものではないので変えない。
  const releaseToolOnCancel = useCallback(() => {
    store.getState().setActiveTool(null);
  }, [store]);

  const readPreviewRoot = useCallback(() => store.getState().domain,[store]);
  const reparent = useReparentTool<S>({
    refuseCommit: () => store.getState().refuseEditDuringLoad(),
    ...(props.recordPreview ? {readPreviewRoot} : {}),
    resolveFeatures,
    resolveRecordedFeatures,
    resolveReservedIds,
    anchorTime,
    liveRevision,
    startProcess,
    onCommitted,
    onCancelled: releaseToolOnCancel,
    ...(props.askBeforeCommit ? { askBeforeCommit: props.askBeforeCommit } : {}),
    resolveStore,
    ...(onConflicts ? { onConflicts } : {}),
  });

  // ツールが切り替わったら、始めるか、すべて捨てる。
  const isReparentActive =
    mode === EDIT_MODE.Edit && activeTool === TOOL_ID.EditReparent;
  const prevActiveRef = useRef<boolean>(false);
  useEffect(() => {
    const prev = prevActiveRef.current;
    if (isReparentActive === prev) return;
    prevActiveRef.current = isReparentActive;
    if (isReparentActive) {
      reparent.start();
      // 選んでいる面を、最初の対象にする。
      const target = initialTargetOf(store.getState(), (id) => displayedFeatures(resolveFeatures()).find((f) => f.id === id));
      if (target !== null && isAreaFeature(target)) reparent.setTargets([target.id]);
    } else {
      reparent.resetForSwitch();
    }
    // ツールが切り替わったときだけ動かす。
  }, [isReparentActive]);

  // ツール内で選んだ対象がある間だけ、ショートカットを無効にする。一覧のチェックから来た
  // 対象だけのときは無効にしない。無効にすると、Escape キーをどこも受け付けなくなる。
  const holdsOwnDraft =
    reparent.targetSource !== REPARENT_TARGET_SOURCE.Marked || reparent.newParentId !== null;
  useReportDrawing(
    props.onDrawingChange,
    reparent.flow !== REPARENT_FLOW.Idle && reparent.targetId !== null && holdsOwnDraft,
  );

  // ダイアログの、最初に開く選択肢。押したボタンに合わせる。
  const [optionsChoice, setOptionsChoice] = useState<ReparentChoice | null>(null);
  const optionsOpen = optionsChoice !== null;
  /** ダイアログでいま選んでいる移動先の呼び名（オプションバーの対象欄に出す）。 */
  const [optionsDestination, setOptionsDestination] = useState<string>(REPARENT_STRINGS.parentUnset);

  // 対象が無くなったら、ダイアログも閉じる。
  const reparentTargetCount = reparent.targetIds.length;
  useEffect(() => {
    if (reparentTargetCount === 0) setOptionsChoice(null);
  }, [reparentTargetCount]);

  // 一覧のチェックを、対象として引き継ぐ。チェックそのものは変えない。
  const markedIds = props.markedFeatureIds;
  const markedKey = markedIds === undefined ? '' : stringTupleKey(markedIds);
  const setTargets = reparent.setTargets;
  const targetSourceNow = reparent.targetSource;
  useEffect(() => {
    if (!isReparentActive) {
      markedKeySeenFromSingleRef.current = null;
      return;
    }
    // 1 件だけを対象にしている間は、引き継がない。
    if (isExplicitSingleSource(targetSourceNow)) {
      markedKeySeenFromSingleRef.current = markedKey;
      return;
    }
    if (markedIds === undefined) return;
    if (markedKeySeenFromSingleRef.current === markedKey) return;
    // チェックが変わったら、記憶していた組み合わせを破棄する。残すと、同じ組み合わせに戻ったときに
    // 引き継がれない。
    markedKeySeenFromSingleRef.current = null;
    const displayed = new Map(displayedFeatures(resolveFeatures()).map((f) => [f.id, f] as const));
    const hasMovable = markedIds.some((id) => {
      const marked = displayed.get(id);
      return marked === undefined || isAreaFeature(marked);
    });
    if (!hasMovable) {
      // 点と線は所属を持たないので、対象にしない。チェックがすべて外れたら、対象も外す。
      if (targetSourceNow === REPARENT_TARGET_SOURCE.Marked) setTargets([]);
      return;
    }
    setTargets(markedIds, REPARENT_TARGET_SOURCE.Marked);
    // markedKey は配列の同一性ではなく中身で見る（一覧は毎回新しい配列を作る）。
  }, [isReparentActive, markedKey, targetSourceNow]);

  // 右サイドバーか右クリックから、1 件を対象にする頼み。一覧のチェックは変えない。
  const openOptionsRequest = props.openOptionsRequest ?? null;
  const lastOpenNonceRef = useRef<number>(-1);
  useEffect(() => {
    if (openOptionsRequest === null) return;
    if (openOptionsRequest.nonce === lastOpenNonceRef.current) return;
    lastOpenNonceRef.current = openOptionsRequest.nonce;
    if (!isReparentActive) return;
    setTargets([openOptionsRequest.featureId], openOptionsRequest.choice === null
      ? REPARENT_TARGET_SOURCE.ContextMenu : REPARENT_TARGET_SOURCE.Property);
    setOptionsChoice(openOptionsRequest.choice);
  }, [openOptionsRequest, isReparentActive, setTargets]);

  // いまの年に存在しなくなった対象を外して、知らせる。残すと、対象 0 件のダイアログが開き、
  // 確定できない理由も出ない。重なりの解決の間は、戻る先に要るので待つ。
  //
  // 一覧のチェックから来た対象は、一覧の側がチェックを外すので、ここでは外さない。年の移動なら、
  // 一覧が知らせる。同じ年のまま存在しなくなったときだけ、ここで知らせる。
  const onTargetGone = props.onTargetGone;
  const heldTargetIds = reparent.targetIds;
  const absentTargetIds = useMemo(() => {
    if (heldTargetIds.length === 0) return heldTargetIds;
    const here = new Set(displayedFeatures(resolveFeatures()).map((f) => f.id));
    return heldTargetIds.filter((id) => !here.has(id));
  }, [heldTargetIds, resolveFeatures, liveRevision]);
  const watchesTargets =
    isReparentActive &&
    reparent.flow !== REPARENT_FLOW.Idle &&
    reparent.flow !== REPARENT_FLOW.ConflictPaused;
  const clearReparentSelection = reparent.clearSelection;
  const shownTime = useStore(store, (s) => s.currentTime);
  const watchedTimeRef = useRef(shownTime);
  useEffect(() => {
    const timeMoved = watchedTimeRef.current !== shownTime;
    watchedTimeRef.current = shownTime;
    const gone = absentTargetIds[0];
    if (!watchesTargets || gone === undefined) return;
    if (targetSourceNow === REPARENT_TARGET_SOURCE.Marked) {
      if (!timeMoved) onTargetGone?.(gone);
      return;
    }
    // 地図と右サイドバーから来る対象は 1 件だが、残りがあれば持ち続ける。
    const kept = heldTargetIds.filter((id) => !absentTargetIds.includes(id));
    if (kept.length === 0) clearReparentSelection();
    else setTargets(kept, targetSourceNow);
    onTargetGone?.(gone);
  }, [
    shownTime,
    watchesTargets,
    absentTargetIds,
    heldTargetIds,
    targetSourceNow,
    clearReparentSelection,
    setTargets,
    onTargetGone,
  ]);

  // 確定の進行を表示し、二重クリックを防ぐ。
  const deferred = useDeferredCommit(
    props.commitScheduler === undefined ? undefined : { schedule: props.commitScheduler },
  );

  // 移動先に選べるかの判定。確定と同じ {@link isLegalNewParent} を使う。行ごとに呼ばれるので、
  // 上下の関係は 1 度だけ組み立てる。その年に存在しない集約地物も含める。
  const candidateForest = useCallback(() => {
    const features = resolveFeatures();
    const recorded = resolveRecordedFeatures?.();
    return buildForest(
      recorded === undefined ? features : destinationCandidateFeatures(features, absentAggregates(recorded)),
    );
  }, [resolveFeatures, resolveRecordedFeatures]);
  const optionsForest = useMemo(
    () => (optionsChoice === null ? null : candidateForest()),
    [optionsChoice, candidateForest],
  );
  const eligibility = useCallback(
    (candidateId: FeatureId): string | null => {
      const forest = optionsForest ?? candidateForest();
      for (const movedId of reparent.plan.movedIds) {
        const verdict = isLegalNewParent(forest, movedId, candidateId);
        if (!verdict.ok) return affiliationRejectMessage(verdict.reason);
      }
      return null;
    },
    [optionsForest, candidateForest, reparent.plan],
  );

  const discardPreview = reparent.discardPreview;
  useEffect(() => {
    if (optionsChoice === null || documentLoadActive) discardPreview();
  }, [optionsChoice, documentLoadActive, discardPreview]);
  const recordPreview = props.recordPreview;
  const trialForPreview = reparent.previewTrialWith;
  const previewRecordChanges = useCallback((
    decision: ParentDecision,
    options: ReparentCommitOptions,
  ): RecordPreviewPresentation | null => {
    if (recordPreview === undefined || store.getState().documentLoadActive) {
      discardPreview();
      return null;
    }
    const before=store.getState().domain;
    const trial=trialForPreview(decision,options);
    try {
      return presentPreviewTrial(trial,(committed)=>recordPreview(before,committed));
    } catch {
      discardPreview();
      return null;
    }
  }, [recordPreview, store, trialForPreview, discardPreview]);

  const confirmFromDialog = useCallback(
    (decision: ParentDecision, options: ReparentCommitOptions): void => {
      deferred.run(() => {
        // 断られたら、ダイアログを閉じない。閉じると、入力した名前と移動先が消える。
        if (reparent.confirmWith(decision, options)) setOptionsChoice(null);
      });
    },
    [deferred, reparent],
  );

  // ダイアログの開閉は、ダイアログが自分で知らせる。
  const onModalChange = props.onModalChange;

  // Escape。重なりの解決で止まっている間は、解決の画面が受ける。
  useToolKeydown({
    active: reparent.flow !== REPARENT_FLOW.Idle &&
      reparent.flow !== REPARENT_FLOW.ConflictPaused,
    confirmOpen: null,
    escapeInEditable: false,
    onEscape: (e) => {
      // Escape は 1 回に 1 段だけ戻る。
      //
      // 1. ダイアログが開いていれば、閉じる。
      // 2. 新しい上位領域を選んでいれば、それだけを外す。
      // 3. 対象を選んでいれば、外す。
      // 4. どれも無ければ何もせず、アプリ全体の Escape に任せる。
      if (optionsOpen) {
        e.preventDefault();
        // 確定が始まっていれば、閉じない。閉じても確定は終わりまで進むので、押していないのに
        // 変わったように見える。
        if (!deferred.busy) setOptionsChoice(null);
        return;
      }
      if (reparent.newParentId !== null) {
        e.preventDefault();
        reparent.clearNewParent();
        return;
      }
      if (reparent.targetId !== null) {
        // 一覧のチェックから来た対象は、ここでは外さない。外すと、一覧ではチェックが
        // 付いているのに、対象が無いことになる。
        if (reparent.targetSource === REPARENT_TARGET_SOURCE.Marked) return;
        e.preventDefault();
        reparent.clearSelection();
        return;
      }
      return;
    },
    deps: [
      reparent.flow,
      reparent.targetId,
      reparent.newParentId,
      reparent.clearNewParent,
      reparent.clearSelection,
      reparent.targetSource,
      optionsOpen,
      deferred.busy,
    ],
  });

  // 対象と移動先を、別の色で強調表示する。図形は id から作るため、表示の深さが変わって
  // 描画されなくなった地物も分かる。対象が無い間は、年が変わっても再描画しない。描画先をほかの
  // ツールと共有しており、再描画するとその表示を消してしまうため。
  const highlightRevision = reparent.targetIds.length === 0 ? null : liveRevision;
  useEffect(() => {
    const targetShapes =
      resolveShapes === undefined ? [] : reparent.targetIds.flatMap((id) => resolveShapes(id));
    const newParentShapes =
      resolveShapes === undefined || reparent.newParentId === null ? [] : resolveShapes(reparent.newParentId);
    drawSink.drawHighlight(buildReparentHighlight({ targetShapes, newParentShapes }));
  }, [reparent.targetIds, reparent.newParentId, resolveShapes, drawSink, highlightRevision]);

  // オプションバーに、手順の番号・対象・移動先を出す。このツールの対象は地物の選択とは別なので、
  // `ToolOptionBar` からは見えない。
  //
  // - `claim` は呼ばない。呼ぶと、`ToolOptionBar` が出したツール名が消える。
  // - 空にするのは、effect の後片付けで行う。本体で行うと、使っていないツールが、使っているツールの
  //   表示を消してしまう。
  const optionBar = props.optionBar;
  const reparentArmed = reparent.flow !== REPARENT_FLOW.Idle;
  // ツールの状態は、切り替わった後に 1 回遅れて変わる。遅れている間に、次のツールの表示を
  // 上書きしないよう、ストアの値も確かめる。
  const reparentArmedHoldsBar = reparentArmed && isReparentActive;
  const reparentStage = optionsOpen
    ? REPARENT_STRINGS.stage(3)
    : reparent.targetId === null
      ? REPARENT_STRINGS.stage(1)
      : reparent.newParentId === null
        ? REPARENT_STRINGS.stage(2)
        : REPARENT_STRINGS.stage(3);
  // 選んだ地物が 1 件もその年に存在しないときは、オプションバーと同じ言い方にする。
  const reparentAbsentText = useAbsentTargetText(
    store,
    props.describeAbsent,
    reparent.targetIds[0] ?? reparent.targetId,
  );
  const reparentTargetName = useMemo(() => {
    if (reparent.targetId === null) return reparentAbsentText;
    const features = displayedFeatures(resolveFeatures());
    const names = reparent.targetIds
      .map((id) => describeFeatureById(features, id))
      .filter((n): n is string => n !== null);
    const head = names[0];
    if (head === undefined) return reparentAbsentText;
    const target =
      names.length === 1 ? head : REPARENT_STRINGS.targetWithRest(head, names.length - 1);
    if (optionsOpen) {
      return REPARENT_STRINGS.targetWithParent(target, optionsDestination);
    }
    const parent =
      reparent.newParentId === null
        ? REPARENT_STRINGS.parentUnset
        : (describeFeatureById(features, reparent.newParentId) ?? REPARENT_STRINGS.parentUnset);
    return REPARENT_STRINGS.targetWithParent(target, parent);
  }, [
    reparent.targetId,
    reparent.targetIds,
    reparent.newParentId,
    optionsOpen,
    optionsDestination,
    resolveFeatures,
    reparentAbsentText,
    liveRevision,
  ]);
  useToolBarTarget({
    optionBar,
    active: reparentArmedHoldsBar,
    stage: reparentStage,
    targetName: reparentTargetName,
  });

  // 確定欄には［確定］と［キャンセル］だけを置き、ほかのボタンは設定欄に置く。重なりの解決をやめて
  // 戻った後は、前に選んでいた選択肢でダイアログを開く。地図で移動先を選び直していたら、
  // 既存の上位領域から選ぶ。
  const resumedChoice =
    reparent.newParentId === null && reparent.carriedChoice !== null
      ? reparent.carriedChoice.decision.kind
      : REPARENT_CHOICE.Existing;
  const reparentCommit = useMemo(
    () => [
      {
        id: 'confirm',
        testId: 'reparent-confirm',
        label: REPARENT_STRINGS.confirm,
        // 対象があれば押せる。移動先は、ダイアログの中でも選べる。
        disabled: reparent.targetIds.length === 0,
        onClick: () => setOptionsChoice(resumedChoice),
      },
      {
        id: 'cancel',
        testId: 'reparent-cancel',
        label: REPARENT_STRINGS.cancel,
        onClick: () => reparent.cancel(),
      },
    ],
    // 要るものだけを並べる。`reparent` を入れると、毎回作り直しになる。
    [reparent.targetIds.length, reparent.cancel, resumedChoice],
  );
  const reparentExtras = useMemo(
    () => (
      <>
        {/* 最上位にするボタン。押すとダイアログが開く。 */}
        <button
          type="button"
          data-testid="reparent-confirm-none"
          disabled={!reparent.canConfirmNone}
          onClick={() => setOptionsChoice(REPARENT_CHOICE.None)}
        >
          {REPARENT_STRINGS.confirmNone}
        </button>
        {/* 新しい上位領域を作るボタン。 */}
        <button
          type="button"
          data-testid="reparent-create-parent"
          disabled={!reparent.canConfirmNone}
          onClick={() => setOptionsChoice(REPARENT_CHOICE.Create)}
        >
          {REPARENT_STRINGS.parentCreate}
        </button>
        <button
          type="button"
          data-testid="reparent-clear"
          disabled={reparent.targetIds.length === 0}
          onClick={() => reparent.clearSelection()}
        >
          {REPARENT_STRINGS.clear}
        </button>
      </>
    ),
    [reparent.canConfirmNone, reparent.targetIds.length, reparent.clearSelection],
  );
  useToolBarChrome({
    optionBar,
    active: reparentArmedHoldsBar,
    slotId: 'reparent',
    nextStep: reparent.message ?? reparent.guide,
    nextStepIsRefusal: reparent.message !== null,
    commit: reparentCommit,
    extras: reparentExtras,
  });

  const onMapPointerDown = useCallback(
    (e: { clientX: number; clientY: number; button?: number }) => {
      if (e.button !== undefined && e.button !== 0) return;
      const world = screenToWorld(e.clientX, e.clientY);
      const fid = featureAtPoint(world);
      if (fid !== null) reparent.pick(fid);
    },
    [reparent, screenToWorld, featureAtPoint],
  );

  // ホイールと左以外のボタンは、地図の移動・拡大へ渡す。左ボタンはツールの入力。
  const {
    onMapWheel,
    onMapCameraPointerDown,
    onMapCameraPointerMove,
    onMapCameraPointerUp,
    onMapCameraPointerCancel,
  } = useToolCameraPassthrough(mapCameraInput);

  if (reparent.flow === REPARENT_FLOW.Idle) return null;

  return (
    <div className="reparent-tool" data-testid="reparent-tool" data-flow={reparent.flow}>
      {/* 地図の入力を受ける、透明な層。ダイアログが開いている間は外す。 */}
      {!optionsOpen && (
        <ToolInputBridge
          className="reparent-tool__input"
          testId="reparent-input-layer"
          onMapPointerDown={onMapPointerDown}
          onMapWheel={onMapWheel}
          onMapCameraPointerDown={onMapCameraPointerDown}
          onMapCameraPointerMove={onMapCameraPointerMove}
          onMapCameraPointerUp={onMapCameraPointerUp}
          onMapCameraPointerCancel={onMapCameraPointerCancel}
        />
      )}

      {/* 案内と断りの文は、オプションバーに出す。ここはテストが読むための隠し要素。 */}
      <span data-testid="reparent-guide" hidden>
        {reparent.guide}
      </span>

      {reparent.message !== null && (
        <span data-testid="reparent-message" hidden>
          {reparent.message}
        </span>
      )}

      {optionsChoice !== null && (
        <ReparentOptionsDialog
          at={anchorTime()}
          {...(onModalChange ? { onModalChange } : {})}
          {...(props.parentAbsenceNotice ? { parentAbsenceNotice: props.parentAbsenceNotice } : {})}
          {...(props.carryNotice ? { carryNotice: props.carryNotice } : {})}
          {...(props.emptiedNotice ? { emptiedNotice: props.emptiedNotice } : {})}
          {...(recordPreview ? { recordPreview: previewRecordChanges, recordPreviewRevision: previewRevision } : {})}
          {...(props.absenceCrossingNotice ? { absenceCrossingNotice: props.absenceCrossingNotice } : {})}
          {...(props.cycleNotice ? { cycleNotice: props.cycleNotice } : {})}
          {...(props.reusedDirectDomainName ? { reusedDirectDomainName: props.reusedDirectDomainName } : {})}
          {...(props.reusedDirectDomainNames ? { reusedDirectDomainNames: props.reusedDirectDomainNames } : {})}
          {...(props.recordedNameOf ? { recordedNameOf: props.recordedNameOf } : {})}
          features={resolveFeatures()}
          recordedFeatures={resolveRecordedFeatures?.()}
          plan={reparent.plan}
          initialChoice={optionsChoice}
          initialParentId={reparent.newParentId}
          carried={reparent.carriedChoice}
          eligibility={eligibility}
          message={reparent.message}
          committing={deferred.busy}
          onConfirm={confirmFromDialog}
          onCancel={() => setOptionsChoice(null)}
          onDestinationChange={setOptionsDestination}
        />
      )}

      {/* テストが読むための隠し要素。 */}
      <span data-testid="reparent-target" hidden>
        {reparent.targetId === null ? '' : String(reparent.targetId)}
      </span>
      <span data-testid="reparent-parent" hidden>
        {reparent.newParentId === null ? '' : String(reparent.newParentId)}
      </span>
    </div>
  );
}

/**
 * オプションバーに出す、地物の説明。書き方は {@link describeOptionBarTarget} に合わせる。
 * その年に存在しなければ null を返し、内部の id は出さない。
 */
function describeFeatureById(
  features: readonly Feature[],
  featureId: FeatureId,
): string | null {
  const feature = features.find((f) => f.id === featureId);
  return feature === undefined ? null : describeOptionBarTarget(feature);
}

