// 所属変更ツールの状態（FR-46〜FR-49・FR-94）。対象と移動先を選び、確定の案を組み立てて、
// 記録の処理に渡す。確定するまで記録は変えない。

import { useCallback, useMemo, useRef, useState } from 'react';

import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
  type CommittedResult,
} from '../../domain/consistency/index';
import { buildForest } from '../../domain/hierarchy/forest';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import { createIdGeneratorState, type IdReservation } from '../../domain/id-generator';
import { timePointKey } from '../../domain/anchor-id';
import {
  AFFILIATION_STATUS,
  buildAffiliationProposalForTargets,
  featuresWithDestination,
  gainingParentId,
  isLegalNewParent,
  parentExisting,
  parentNone,
  planMovedTargets,
  type AffiliationProposal,
  type AffiliationRejected,
  type MovedTargetPlan,
  type ParentDecision,
  PARENT_DECISION,
} from '../../domain/affiliation/index';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import {
  toAffiliationEditProposal,
  type AffiliationSnapshot,
} from '../../domain/editing/apply-affiliation-proposal';

import { REPARENT_STRINGS } from './strings';
import {
  PREVIEW_NEEDS_OVERLAP_RESOLUTION,
  structuralKey,
  type PreviewNeedsOverlapResolution,
  type ReparentCommitOptions,
} from './preview-decision';

import type {
  ResolveFeatures,
  ResolveRecordedFeatures,
  ResolveAnchorTime,
  ResolveVertexStore,
} from '../shell/tool-ports';
import { useCarriedWithTargets } from '../shell/useCarriedWithTargets';

/**
 * すべての年で使っている id。確定する年の地物だけを避けると、ほかの年の地物と同じ
 * id を付けてしまう。
 */
export type ResolveReservedIds = () => IdReservation;

/** 記録の処理を始める関数。 */
export type StartAffiliationProcess<S> = (
  proposal: EditProposal<AffiliationSnapshot>,
) => ProcessResult<S>;

export interface ReparentPreviewTrial<S> {
  readonly proposal: EditProposal<AffiliationSnapshot>;
  readonly result: CommittedResult<S>;
}
export interface UseReparentToolOptions<S> {
  readonly resolveFeatures: ResolveFeatures;
  /** その年の記録にあるすべての地物。渡せば、その年に存在しない集約地物も移動先に選べる。 */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  readonly anchorTime: ResolveAnchorTime;
  /**
   * いま見ている年と、確定した記録が変わると変わる値。`resolveFeatures` は関数なので、
   * 中身が変わっても気づけない。
   */
  readonly liveRevision?: unknown;
  /** 確定する年の頂点。 */
  readonly resolveStore: ResolveVertexStore;
  /** すべての年で使っている id。新しい上位領域と直轄領の採番で避ける。 */
  readonly resolveReservedIds: ResolveReservedIds;
  readonly startProcess: StartAffiliationProcess<S>;
  /** いまの記録。確定を試した後で、年と記録が変わっていないかを確かめるのに使う。 */
  readonly readPreviewRoot?: (() => S) | undefined;
  /** 読み込みの間など、確定を断るなら真を返す。理由は、呼ばれた側がステータスバーに出す。 */
  readonly refuseCommit?: () => boolean;
  /** 確定した結果を、ホストに渡す。 */
  readonly onCommitted?: (
    result: ProcessResult<S>,
    snapshot: AffiliationSnapshot,
    source: ReparentTargetSource,
  ) => void;
  /** 記録する前に確認が要るなら、確認を出して真を返す。答えが確定なら `commit` を呼ぶ。 */
  readonly askBeforeCommit?: (result: ProcessResult<S>, commit: () => void) => boolean;
  /**
   * 重なりが見つかったので、解決の画面を開く。`resume` は、解決をやめたときに呼ぶ。
   * 対象と移動先を選んだまま、確定の前へ戻る。
   */
  readonly onConflicts?: (
    result: ProcessResult<S>,
    proposal: EditProposal<AffiliationSnapshot>,
    source: ReparentTargetSource,
    resume: () => void,
  ) => void;
  /**
   * ［キャンセル］が押された。ホストがツールを終える。ツールの切り替えと、選択の解除では
   * 呼ばない。
   */
  readonly onCancelled?: (() => void) | undefined;
}

export const REPARENT_FLOW = {
  /** 使っていない。 */
  Idle: 'idle',
  /** 対象を選ぶのを待っている。 */
  PickTarget: 'pick-target',
  /** 移動先を選ぶのを待っている。 */
  PickParent: 'pick-parent',
  /** 確定が重なりで止まっている。 */
  ConflictPaused: 'conflict-paused',
  /** 確定が断られた。 */
  Rejected: 'rejected',
} as const;

/**
 * 対象をどこから受け取ったか。
 *
 * - `map`: 地図をクリックした。
 * - `marked`: 一覧でチェックした。
 * - `property`: 右サイドバーの上位領域の欄から来た。
 * - `contextMenu`: 右クリックのメニューから来た。
 *
 * 確定の仕方は同じ。`marked` のときは、Escape で対象を外さない。
 */
export const REPARENT_TARGET_SOURCE = {
  Map: 'map',
  Marked: 'marked',
  Property: 'property',
  ContextMenu: 'contextMenu',
} as const;

export type ReparentTargetSource =
  (typeof REPARENT_TARGET_SOURCE)[keyof typeof REPARENT_TARGET_SOURCE];

export type ReparentFlow = (typeof REPARENT_FLOW)[keyof typeof REPARENT_FLOW];

/** 止まった確定に渡していた、ダイアログの選択。もう一度開いたら入れ直す。 */
export interface ReparentCarriedChoice {
  readonly decision: ParentDecision;
  readonly directDomainNameOverride?: string | undefined;
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
}

export interface UseReparentToolState {
  readonly flow: ReparentFlow;
  /** 所属を変える地物。 */
  readonly targetIds: readonly FeatureId[];
  /** 対象をどこから受け取ったか。 */
  readonly targetSource: ReparentTargetSource;
  /** 選んだ地物のうち、実際に移すもの。存在しないものと、一緒に選んだ地物の下にあるものは除く。 */
  readonly plan: MovedTargetPlan;
  /** 先頭の対象。無ければ null。 */
  readonly targetId: FeatureId | null;
  /** 移動先。選んでいないか、いまの年に存在しなければ null。 */
  readonly newParentId: FeatureId | null;
  /** 案内の文。 */
  readonly guide: string;
  /** 断りや知らせの文。無ければ null。 */
  readonly message: string | null;
  /** 対象と移動先が揃い、確定できるか。 */
  readonly canConfirm: boolean;
  /** 最上位にできるか。対象だけがあればよい。 */
  readonly canConfirmNone: boolean;
  /** 持ち越しているダイアログの選択。止まったときの対象が 1 つも残っていなければ null。 */
  readonly carriedChoice: ReparentCarriedChoice | null;
}

export interface UseReparentToolActions<S> {
  /** 始める。 */
  readonly start: () => void;
  /** 対象を入れ替える。空なら、対象を選ぶ所へ戻る。移動先は変えない。 */
  readonly setTargets: (
    featureIds: readonly FeatureId[],
    source?: ReparentTargetSource,
  ) => void;
  /** ツールが切り替わったので、すべて捨てる。 */
  readonly resetForSwitch: () => void;
  /** 地図で地物を押した。対象、移動先の順に選ぶ。 */
  readonly pick: (featureId: FeatureId) => void;
  /** 対象と移動先を外す。 */
  readonly clearSelection: () => void;
  /** 移動先だけを外す。 */
  readonly clearNewParent: () => void;
  /** 所属変更をやめる。 */
  readonly cancel: () => void;
  /** 選んだ移動先へ移す。 */
  readonly confirm: () => void;
  /** 最上位にする。 */
  readonly confirmNone: () => void;
  /**
   * 所属変更を確定する。確定できたら `true`、断られたら `false`。断られたときは、ダイアログを
   * 閉じないこと。
   */
  readonly confirmWith: (
    decision: ParentDecision,
    options?: ReparentCommitOptions,
  ) => boolean;
  /**
   * 確定を試す。重なりの解決で止まれば {@link PREVIEW_NEEDS_OVERLAP_RESOLUTION}、
   * 断られるか試せないなら null。
   */
  readonly previewTrialWith: (
    decision: ParentDecision,
    options?: ReparentCommitOptions,
  ) => ReparentPreviewTrial<S> | PreviewNeedsOverlapResolution | null;
  readonly discardPreview: () => void;
}

export type UseReparentTool<S> = UseReparentToolState & UseReparentToolActions<S>;

/** 対象が 0 件のときの共有の空配列（同一性を保って再レンダーを増やさない）。 */
const EMPTY_TARGETS: readonly FeatureId[] = [];

/** 断りの種類に合わせた文。 */
function rejectionMessage(rejection: AffiliationRejected): string {
  return rejection.message;
}

export function useReparentTool<S>(options: UseReparentToolOptions<S>): UseReparentTool<S> {
  const { resolveFeatures, resolveReservedIds, anchorTime, startProcess, refuseCommit } = options;
  const resolveStore = options.resolveStore;
  const readPreviewRoot = options.readPreviewRoot;
  const resolveRecordedFeatures = options.resolveRecordedFeatures;
  const liveRevision = options.liveRevision;
  const onCommitted = options.onCommitted;
  const askBeforeCommit = options.askBeforeCommit;
  const onConflicts = options.onConflicts;
  const onCancelled = options.onCancelled;

  const previewTrial = useRef<{
    root: S;
    time: ReturnType<ResolveAnchorTime>;
    key: string;
    structuralKey: string;
    mintTime: number;
    proposal: EditProposal<AffiliationSnapshot>;
    result: CommittedResult<S>;
  } | null>(null);
  // 同じ対象の同じ押下を二度実行しない（再描画で対象が空になる前も）。
  const consumedTargets = useRef<readonly FeatureId[] | null>(null);
  const [flow, setFlow] = useState<ReparentFlow>(REPARENT_FLOW.Idle);
  const [targetIds, setTargetIds] = useState<readonly FeatureId[]>(EMPTY_TARGETS);
  const [targetSource, setTargetSource] = useState<ReparentTargetSource>(
    REPARENT_TARGET_SOURCE.Map,
  );
  const [pickedParentId, setPickedParentId] = useState<FeatureId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [carriedChoice, setCarriedChoice] = useCarriedWithTargets<ReparentCarriedChoice>(targetIds);
  const targetId = targetIds[0] ?? null;
  // 移動先がいまの年に存在しなければ、選んでいないものとして扱う。存在する年へ戻れば、また使える。
  const newParentId = useMemo(() => {
    if (pickedParentId === null) return null;
    const here = [...resolveFeatures(), ...(resolveRecordedFeatures?.() ?? [])];
    return here.some((f) => f.id === pickedParentId) ? pickedParentId : null;
  }, [pickedParentId, resolveFeatures, resolveRecordedFeatures, liveRevision]);

  const reset = useCallback((next: ReparentFlow): void => {
    previewTrial.current = null;
    setFlow(next);
    setTargetIds(EMPTY_TARGETS);
    setTargetSource(REPARENT_TARGET_SOURCE.Map);
    setPickedParentId(null);
    setMessage(null);
  }, []);

  const start = useCallback((): void => {
    reset(REPARENT_FLOW.PickTarget);
  }, [reset]);

  const resetForSwitch = useCallback((): void => {
    reset(REPARENT_FLOW.Idle);
  }, [reset]);

  const cancel = useCallback((): void => {
    reset(REPARENT_FLOW.Idle);
    onCancelled?.();
  }, [reset, onCancelled]);

  const clearSelection = useCallback((): void => {
    setTargetIds(EMPTY_TARGETS);
    setTargetSource(REPARENT_TARGET_SOURCE.Map);
    setPickedParentId(null);
    setMessage(null);
    setFlow((f) => (f === REPARENT_FLOW.Idle ? f : REPARENT_FLOW.PickTarget));
  }, []);

  const setTargets = useCallback(
    (featureIds: readonly FeatureId[], source: ReparentTargetSource = REPARENT_TARGET_SOURCE.Map): void => {
      const next = [...new Set(featureIds)];
      setTargetIds(next.length === 0 ? EMPTY_TARGETS : next);
      setTargetSource(source);
      setMessage(null);
      setFlow((f) =>
        f === REPARENT_FLOW.Idle
          ? f
          : next.length === 0
            ? REPARENT_FLOW.PickTarget
            : REPARENT_FLOW.PickParent,
      );
    },
    [],
  );

  const clearNewParent = useCallback((): void => {
    setPickedParentId(null);
    setMessage(null);
    setFlow((f) => (f === REPARENT_FLOW.Idle ? f : REPARENT_FLOW.PickParent));
  }, []);

  // 1 回目で対象を、2 回目で移動先を選ぶ。
  const pick = useCallback((featureId: FeatureId): void => {
    setFlow((f) => {
      if (f === REPARENT_FLOW.Idle) return f;
      // 断られたか止まった後のクリックは、新しい対象を選び直す操作とみなす。
      if (f === REPARENT_FLOW.Rejected || f === REPARENT_FLOW.ConflictPaused) {
        setMessage(null);
        setTargetIds([featureId]);
        setTargetSource(REPARENT_TARGET_SOURCE.Map);
        setPickedParentId(null);
        return REPARENT_FLOW.PickParent;
      }
      if (targetIds.length === 0) {
        setMessage(null);
        setTargetIds([featureId]);
        setTargetSource(REPARENT_TARGET_SOURCE.Map);
        return REPARENT_FLOW.PickParent;
      }
      if (targetIds.includes(featureId)) {
        // 同じ地物をもう一度押しても、対象を外さない。外すのは［選択を解除］か Escape。
        setMessage(REPARENT_STRINGS.samePickNotice);
        return f;
      }
      setMessage(null);
      setPickedParentId(featureId);
      return REPARENT_FLOW.PickParent;
    });
  }, [targetIds]);

  /** 予告に出すための値。確定の直前に、もう一度求める。 */
  const plan = useMemo(
    () => planMovedTargets(displayedFeatures(resolveFeatures()), targetIds, null),
    [resolveFeatures, targetIds, liveRevision],
  );

  // 確定と同じ判定を使う。
  const canConfirm = useMemo(() => {
    if (flow === REPARENT_FLOW.Idle) return false;
    if (targetIds.length === 0 || newParentId === null) return false;
    const forest = buildForest(resolveFeatures());
    // 実際に移す地物だけを確かめる。
    const { movedIds } = planMovedTargets(resolveFeatures(), plan.movedIds, parentExisting(newParentId));
    return movedIds.length > 0 && movedIds.every((id) => isLegalNewParent(forest, id, newParentId).ok);
    // `resolveFeatures` は中身を読むだけなので、ほかの値の変化で計算し直す。
  }, [flow, targetIds, plan, newParentId, resolveFeatures, liveRevision]);

  const canConfirmNone = useMemo(
    () => flow !== REPARENT_FLOW.Idle && targetIds.length > 0,
    [flow, targetIds],
  );

  // 確定の案を組み立てる。確定も、確定を試すのも、ここを通る。複数の対象は、1 つの案にまとめる。
  // 1 件ずつにすると、新しい上位領域が対象の数だけでき、取り消しも分かれる。
  const prepareProposal = useCallback((
    targets: readonly FeatureId[],
    decision: ParentDecision,
    commitOptions?: ReparentCommitOptions,
    mintTime: number = Date.now(),
  ): EditProposal<AffiliationSnapshot> | string => {
      const features = resolveFeatures();
      const at = anchorTime();
      // 選んだ後に、年が動いたり地物が消えたりすることがあるので、もう一度確かめる。
      const fresh = planMovedTargets(displayedFeatures(features), targets, null);
      if (fresh.movedIds.length === 0) {
        return REPARENT_STRINGS.noTargetsLeft;
      }
      const override = commitOptions?.directDomainNameOverride;
      // 移動先がその年に存在しない集約地物なら、それと、その上位の存在しない集約地物を足す。
      const recorded = resolveRecordedFeatures?.();
      const proposalFeatures =
        recorded === undefined ? features : featuresWithDestination(features, recorded, gainingParentId(decision));
      const result = buildAffiliationProposalForTargets(proposalFeatures, fresh.movedIds, decision, {
        idState: createIdGeneratorState(),
        now: () => mintTime,
        reservedIds: resolveReservedIds(),
        vertexStore: resolveStore(),
        ...(override !== undefined && override !== '' ? { directDomainNameOverride: override } : {}),
        ...(commitOptions?.carryAcrossAbsence === undefined
          ? {}
          : { carryAcrossAbsence: commitOptions.carryAcrossAbsence }),
      });
      if (result.status === AFFILIATION_STATUS.Rejected) {
        return rejectionMessage(result);
      }

      const proposal: AffiliationProposal = result.proposal;
      return toAffiliationEditProposal(proposal, at);
  }, [resolveFeatures, anchorTime, resolveRecordedFeatures, resolveReservedIds, resolveStore]);

  const driveProposal = useCallback((
      targets: readonly FeatureId[],
      source: ReparentTargetSource,
      decision: ParentDecision,
      commitOptions?: ReparentCommitOptions,
    ): boolean => {
      if (refuseCommit?.() === true || consumedTargets.current === targets) return false;
      // 記録・年・構造が変わったら、試した結果は使わない。同じなら使い回す。
      const trial = previewTrial.current;
      const valid = trial !== null && readPreviewRoot !== undefined &&
        trial.root === readPreviewRoot() && timePointKey(trial.time) === timePointKey(anchorTime()) &&
        trial.structuralKey === JSON.stringify([targets,structuralKey(decision,commitOptions)]);
      if (trial !== null && !valid) {
        setMessage(REPARENT_STRINGS.previewRecordsStale);
        return false;
      }
      const exact = valid && trial.key === JSON.stringify([targets,decision,commitOptions ?? {}]);
      previewTrial.current = null;
      const editProposal = exact ? trial.proposal
        : prepareProposal(targets, decision, commitOptions, valid ? trial.mintTime : undefined);
      if (typeof editProposal === 'string') {
        setMessage(editProposal);
        setFlow(REPARENT_FLOW.Rejected);
        return false;
      }
      const processResult = exact ? trial.result : startProcess(editProposal);
      const resume = (): void => {
        // 同じ対象を、もう一度確定できるようにする。
        consumedTargets.current = null;
        setFlow(REPARENT_FLOW.PickParent);
        // 移動先を、地図で選んだときと同じ状態に戻す。新しい上位領域を作るときと
        // 最上位にするときは、空にする。
        setPickedParentId(decision.kind === PARENT_DECISION.Existing ? decision.parentId : null);
        setCarriedChoice({ decision, ...commitOptions });
      };
      switch (processResult.status) {
        case PROCESS_STATUS.Committed: {
          const commit = (): void => {
            consumedTargets.current = targets;
            onCommitted?.(processResult, editProposal.snapshot, source);
            reset(REPARENT_FLOW.PickTarget);
          };
          if (askBeforeCommit?.(processResult, commit) === true) resume();
          else commit();
          // この先は確認の画面が受けるので、ダイアログは閉じてよい。
          return true;
        }
        case PROCESS_STATUS.ConflictsPending:
          consumedTargets.current = targets;
          setFlow(REPARENT_FLOW.ConflictPaused);
          onConflicts?.(processResult, editProposal, source, resume);
          // この先は重なりの解決の画面が受けるので、ダイアログは閉じてよい。
          return true;
        case PROCESS_STATUS.Rejected:
          setMessage(processResult.message);
          setFlow(REPARENT_FLOW.Rejected);
          return false;
      }
    },
    [
      prepareProposal,
      readPreviewRoot,
      anchorTime,
      startProcess,
      onCommitted,
      askBeforeCommit,
      onConflicts,
      reset,
      refuseCommit,
      setCarriedChoice,
    ],
  );

  const discardPreview = useCallback(() => { previewTrial.current = null; }, []);
  const previewTrialWith = useCallback((
    decision: ParentDecision,
    commitOptions?: ReparentCommitOptions,
  ): ReparentPreviewTrial<S> | PreviewNeedsOverlapResolution | null => {
    previewTrial.current = null;
    if (targetIds.length === 0) return null;
    const root = readPreviewRoot?.();
    const time = anchorTime();
    const mintTime = Date.now();
    // 例外が起きても、前の結果は使わない。ダイアログには「確かめられない」と出る。
    try {
      const proposal = prepareProposal(targetIds,decision,commitOptions,mintTime);
      if (typeof proposal === 'string') return null;
      const result = startProcess(proposal);
      // 重なりの解決で止まる結果は使い回さない。確定のときに、もう一度重なりを調べる。
      if (result.status === PROCESS_STATUS.ConflictsPending) return PREVIEW_NEEDS_OVERLAP_RESOLUTION;
      if (result.status !== PROCESS_STATUS.Committed) return null;
      if (readPreviewRoot !== undefined && root !== undefined) {
        if (readPreviewRoot() !== root || timePointKey(anchorTime()) !== timePointKey(time)) return null;
        previewTrial.current = { root,time,mintTime,key:JSON.stringify([targetIds,decision,commitOptions ?? {}]),
          structuralKey:JSON.stringify([targetIds,structuralKey(decision,commitOptions)]),proposal,result };
      }
      return {proposal,result};
    } catch {
      return null;
    }
  }, [targetIds,prepareProposal,startProcess,readPreviewRoot,anchorTime]);
  const confirmWith = useCallback(
    (
      decision: ParentDecision,
      commitOptions?: ReparentCommitOptions,
    ): boolean => {
      if (targetIds.length === 0) return false;
      return driveProposal(targetIds, targetSource, decision, commitOptions);
    },
    [targetIds, targetSource, driveProposal],
  );

  const confirm = useCallback((): void => {
    if (newParentId === null) return;
    confirmWith(parentExisting(newParentId));
  }, [newParentId, confirmWith]);

  const confirmNone = useCallback((): void => {
    confirmWith(parentNone);
  }, [confirmWith]);

  const guide = useMemo(
    () =>
      targetIds.length === 0
        ? REPARENT_STRINGS.guidePickTarget
        : newParentId === null && carriedChoice === null
          ? REPARENT_STRINGS.guidePickParent
          : REPARENT_STRINGS.guideConfirm,
    [targetIds, newParentId, carriedChoice],
  );

  return {
    flow,
    targetIds,
    targetSource,
    plan,
    targetId,
    newParentId,
    guide,
    message,
    canConfirm,
    canConfirmNone,
    carriedChoice,
    start,
    setTargets,
    resetForSwitch,
    pick,
    clearSelection,
    clearNewParent,
    cancel,
    confirm,
    confirmNone,
    confirmWith,
    previewTrialWith,
    discardPreview,
  };
}
