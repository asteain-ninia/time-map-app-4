// 結合のツールの状態（選んだ地物と段階）と操作。判定と案の組み立ては `src/domain/merge` に任せ、
// 確定するまで記録は変更しない。やめるときも、ツールやモードを切り替えたときも、確定したときも、
// 同じ `reset` で状態を初期化する。

import { useCallback, useMemo, useState } from 'react';

import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import { isAreaFeature, type AreaFeature } from '../../domain/feature';
import { absentAggregates } from '../../domain/hierarchy/existence';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import { createColorInfo, createBasicAttributes, envelopeOfPeriods } from '../../domain/attributes';
import { affiliationRejectMessage, destinationCandidateFeatures, featuresWithDestination } from '../../domain/affiliation/index';
import { buildForest, descendantIds } from '../../domain/hierarchy/forest';
import { mergeParentVerdict } from '../../domain/merge/candidates';
import type { ParentTreePickerProps } from '../reparent/ParentTreePicker';
import { displayedFeatures } from '../../domain/hierarchy/sole-direct-domain';
import {
  MERGE_STATUS,
  allowedMergeParentCandidates,
  buildMergeProposal,
  mergeGainingParentId,
  mergeRejectMessage,
  propertyNew,
  propertyInheritCandidates,
  toMergeEditProposal,
  validateMergePreconditions,
  type MergeCandidate,
  type MergeParentCandidate,
  type ParentDecision,
  type PropertyDecision,
  type MergeProposal,
  type MergeRejected,
  type NeighbourBorders,
} from '../../domain/merge/index';

import { MERGE_STRINGS } from './strings';

import type {
  ResolveFeatures,
  ResolveRecordedFeatures,
  ResolveVertexStore,
  ResolveAnchorTime,
} from '../shell/tool-ports';
import { useCarriedWithTargets } from '../shell/useCarriedWithTargets';

/** 確定の手続きを始める（createLiveMergeBinding）。 */
export type StartMergeProcess<S> = (
  proposal: EditProposal<MergeProposal>,
) => ProcessResult<S>;

export interface UseMergeToolOptions<S> {
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その年の、記録上の地物。渡すと、その年に存在しない集約地物も上位領域の候補になる。
   * 省略すると、存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  readonly resolveStore: ResolveVertexStore;
  readonly anchorTime: ResolveAnchorTime;
  /**
   * 表示中の年か記録が変わると変わる値。取得関数の参照は変わらないため、確定できるかとその理由を
   * 再計算するために依存配列に入れる。省略すると、対象が変わったときだけ再計算する。
   */
  readonly liveRevision?: unknown;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点の番号を使い回してよいかの判定を作る（`createMergeVertexReuseCheck`）。省略すると、
   * いつも使い回す。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /**
   * 組み直した形を使ってよいかを決める、隣の地物との境（`createNeighbourBorders`）。省略すると、
   * 組み直さずに断る。
   */
  readonly neighbourBorders?: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  readonly startProcess: StartMergeProcess<S>;
  /** 確定を断るなら真を返す（読み込みの間）。理由は、呼ばれた側がステータスバーへ出す。 */
  readonly refuseCommit?: () => boolean;
  /** 確定した後の処理（記録の入れ替えと、結果地物の選択）。 */
  readonly onCommitted: (result: ProcessResult<S>, snapshot: MergeProposal) => void;
  /**
   * 記録する前に確認が要るなら、確認を出して真を返す。真なら、対象を選んだまま確定ボタンを押す前の
   * 状態に戻り、確定すると答えたら `commit` を呼ぶ。
   */
  readonly askBeforeCommit?: (result: ProcessResult<S>, commit: () => void) => boolean;
  /**
   * 重なりの解決を開く。`resume` は、重なりの解決をやめたときに呼び出し元が呼び出すと、対象を
   * 選んだままダイアログを開く前の状態に戻る。
   */
  readonly onConflicts?: (
    result: ProcessResult<S>,
    proposal: EditProposal<MergeProposal>,
    resume: () => void,
  ) => void;
  /**
   * やめたとき（［キャンセル］）に、呼び出し元がツールの選択を解除する。解除しないと、
   * ツールバーでは選ばれたままに見える。`resetForSwitch` と `cancelChoose` では呼ばない。
   */
  readonly onCancelled?: (() => void) | undefined;
}

export const MERGE_FLOW = {
  /** ツールが選ばれていない。 */
  Idle: 'idle',
  /** 地物を選んでいる。 */
  Selecting: 'selecting',
  /** 上位領域とプロパティを選ぶダイアログを開いている。 */
  Choosing: 'choosing',
  /** 重なりの解決で止まっている。 */
  ConflictPaused: 'conflict-paused',
  /** 断られた。理由を出す。 */
  Rejected: 'rejected',
} as const;

export type MergeFlow = (typeof MERGE_FLOW)[keyof typeof MERGE_FLOW];

/**
 * 重なりで止まった、または断られた結合のダイアログの選択。開き直したら入れ直す。
 */
export interface MergeCarriedChoice {
  readonly parentDecision: ParentDecision;
  readonly propertyDecision: PropertyDecision;
  readonly directDomainNameOverride?: string | undefined;
  readonly carryAcrossAbsence?: CarryAcrossAbsence | undefined;
  readonly endWithChildren?: boolean | undefined;
}

/** 結合のダイアログの確定が、上位領域とプロパティのほかに渡すもの。 */
export interface MergeConfirmOptions {
  readonly directDomainNameOverride?: string;
  /** 存在しない期間の後の扱い。選択を出していなければ渡さない。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /**
   * 下位領域ごと終わる予定の地物の下位領域を、予定どおり終わらせるか。選択を出していなければ
   * 渡さない。
   */
  readonly endWithChildren?: boolean;
}

export type MergeParentTree = Pick<ParentTreePickerProps, 'features' | 'absentIds' | 'eligibility'>;

const EMPTY_PARENT_TREE: MergeParentTree = { features: [], absentIds: new Set(), eligibility: () => null };

export interface UseMergeToolState {
  readonly flow: MergeFlow;
  readonly targetIds: readonly FeatureId[];
  /** ツールを選ぶ前から選択していた地物で、いまも対象のもの。無ければ null。 */
  readonly initialTargetId: FeatureId | null;
  readonly guide: string;
  /** 断りか知らせの文。無ければ null。2 件以上選んでいるのに確定できないときは、その理由を出す。 */
  readonly message: string | null;
  /** 確定できるか。 */
  readonly canConfirm: boolean;
  /**
   * 上位領域の候補。ダイアログを開いているときだけ入る。その年に存在しない集約地物は、
   * `absent` を付けて後ろに並べる。
   */
  readonly parentCandidates: readonly MergeParentCandidate[];
  readonly parentTree: MergeParentTree;
  /** プロパティを引き継ぐ地物の候補。ダイアログを開いているときだけ入る。 */
  readonly propertyCandidates: readonly MergeCandidate[];
  /** 持ち越しているダイアログの選択。重なりの解決から戻った場合は対象がすべて替わるまで。 */
  readonly carriedChoice: MergeCarriedChoice | null;
}

export interface UseMergeToolActions {
  readonly start: () => void;
  /** ツールかモードを替えたときに、状態を捨てる。 */
  readonly resetForSwitch: () => void;
  readonly toggleTarget: (featureId: FeatureId) => void;
  /** 対象を全部外す。ツールは選んだまま。 */
  readonly clearTargets: () => void;
  /** 対象を入れ替える（一覧の印を引き継ぐとき）。空なら、選び始めに戻る。 */
  readonly setTargets: (featureIds: readonly FeatureId[]) => void;
  /**
   * ツールを選ぶ前から選んでいた地物を、最初の対象にする。対象を入れ替えるか外すまで、
   * {@link UseMergeToolState.initialTargetId} がこの地物を指す。
   */
  readonly startWith: (featureId: FeatureId) => void;
  /** やめて、状態を捨てる。 */
  readonly cancel: () => void;
  /** 結合できるかを調べ直し、できればダイアログを開く。できなければ理由を出す。 */
  readonly confirm: () => void;
  /** ダイアログを閉じ、対象を残して選ぶ所へ戻る。 */
  readonly cancelChoose: () => void;
  /** 選んだ内容で案を作り、確定の手続きを始める。 */
  readonly confirmWith: (
    parentDecision: ParentDecision,
    propertyDecision: PropertyDecision,
    options?: MergeConfirmOptions,
  ) => void;
  /** 名前から、新しいプロパティを作る。色は最初の対象から取る。 */
  readonly buildNewProperties: (name: string) => PropertyDecision;
}

export type UseMergeTool = UseMergeToolState & UseMergeToolActions;

function rejectionMessage(rejection: MergeRejected): string {
  return rejection.message;
}

export function useMergeTool<S>(options: UseMergeToolOptions<S>): UseMergeTool {
  const { resolveFeatures, resolveStore, anchorTime, ids, reusableVertex, neighbourBorders, startProcess, refuseCommit } =
    options;
  const liveRevision = options.liveRevision;
  const resolveRecordedFeatures = options.resolveRecordedFeatures;
  const onCommitted = options.onCommitted;
  const askBeforeCommit = options.askBeforeCommit;
  const onConflicts = options.onConflicts;
  const onCancelled = options.onCancelled;

  const [flow, setFlow] = useState<MergeFlow>(MERGE_FLOW.Idle);
  const [targetIds, setTargetIds] = useState<readonly FeatureId[]>([]);
  const [initialTargetId, setInitialTargetId] = useState<FeatureId | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [conflictChoice, setConflictChoice] = useCarriedWithTargets<MergeCarriedChoice | null>(targetIds);
  // 断られても別の対象で再試行できる。候補に無い選択だけをダイアログの初期化で戻す。
  const [rejectedChoice, setRejectedChoice] = useState<MergeCarriedChoice | null>(null);
  const carriedChoice = rejectedChoice ?? conflictChoice;

  const reset = useCallback((next: MergeFlow): void => {
    setFlow(next);
    setTargetIds([]);
    setInitialTargetId(null);
    setMessage(null);
    setRejectedChoice(null);
  }, []);

  const start = useCallback((): void => {
    reset(MERGE_FLOW.Selecting);
  }, [reset]);

  const resetForSwitch = useCallback((): void => {
    reset(MERGE_FLOW.Idle);
  }, [reset]);

  // ［キャンセル］のときだけ、呼び手がツールを外す。`resetForSwitch` では外さない。
  const cancel = useCallback((): void => {
    reset(MERGE_FLOW.Idle);
    onCancelled?.();
  }, [reset, onCancelled]);

  const clearTargets = useCallback((): void => {
    setTargetIds([]);
    setInitialTargetId(null);
    setMessage(null);
  }, []);

  const startWith = useCallback((featureId: FeatureId): void => {
    setTargetIds([featureId]);
    setInitialTargetId(featureId);
  }, []);

  const setTargets = useCallback((featureIds: readonly FeatureId[]): void => {
    setMessage(null);
    setFlow((f) => (f === MERGE_FLOW.Idle ? f : MERGE_FLOW.Selecting));
    setTargetIds([...new Set(featureIds)]);
    setInitialTargetId(null);
  }, []);

  const toggleTarget = useCallback((featureId: FeatureId): void => {
    setMessage(null);
    // 対象が変わったので、開いていたダイアログや断りは捨てて、選ぶ所へ戻る。
    // ツールが選ばれていなければ何もしない。
    setFlow((f) => (f === MERGE_FLOW.Idle ? f : MERGE_FLOW.Selecting));
    setTargetIds((prev) =>
      prev.includes(featureId)
        ? prev.filter((id) => id !== featureId)
        : [...prev, featureId],
    );
  }, []);

  // 結合できるか。確定のときと同じ関数で調べる。`resolveFeatures()` は見ている年の地物なので、
  // 年を動かして対象が存在しなくなれば、ここで分かる。
  const verdict = useMemo(() => {
    if (flow === MERGE_FLOW.Idle) return null;
    if (targetIds.length < 2) return null;
    return validateMergePreconditions(displayedFeatures(resolveFeatures()), targetIds);
    // `resolveFeatures` は呼ぶたびに最新の値を返すため、変更を検知できるように `liveRevision` を
    // 依存配列に入れる。確定した後に選び直すときのために `flow` も入れる。
  }, [flow, targetIds, resolveFeatures, liveRevision]);
  const canConfirm = verdict !== null && verdict.ok;
  // 2 件以上選んでいるのに確定できないとき、ボタンを無効にするだけでなく理由を出す。
  const blockedReason = useMemo(
    () => (verdict !== null && !verdict.ok ? mergeRejectMessage(verdict.reason) : null),
    [verdict],
  );

  // ダイアログに出す候補。開いているときだけ求める。
  const { parentCandidates, parentTree } = useMemo(() => {
    if (flow !== MERGE_FLOW.Choosing) return { parentCandidates: [], parentTree: EMPTY_PARENT_TREE };
    const recorded = resolveRecordedFeatures?.();
    const absent = recorded === undefined ? [] : absentAggregates(recorded);
    const features = resolveFeatures();
    const candidateFeatures = destinationCandidateFeatures(features, absent);
    const forest = buildForest(candidateFeatures);
    const descendants = new Map(targetIds.map(id => [id, new Set(descendantIds(forest, id))] as const));
    const tree: MergeParentTree = {
      features: candidateFeatures,
      absentIds: new Set(absent.map(f => f.id)),
      eligibility: id => {
        const verdict = mergeParentVerdict(forest, targetIds, id, descendants);
        return verdict.ok ? null : affiliationRejectMessage(verdict.reason);
      },
    };
    return { parentCandidates: allowedMergeParentCandidates(features, targetIds, absent), parentTree: tree };
  }, [flow, targetIds, resolveFeatures, resolveRecordedFeatures, liveRevision]);

  const propertyCandidates = useMemo<readonly MergeCandidate[]>(() => {
    if (flow !== MERGE_FLOW.Choosing) return [];
    return propertyInheritCandidates(resolveFeatures(), targetIds);
  }, [flow, targetIds, resolveFeatures]);

  // ダイアログを開く前に調べ直す。年を動かして対象が存在しなくなっていれば、開かずに理由を出す。
  const confirm = useCallback((): void => {
    const features = resolveFeatures();
    const verdict = validateMergePreconditions(displayedFeatures(features), targetIds);
    if (!verdict.ok) {
      setMessage(mergeRejectMessage(verdict.reason));
      setFlow(MERGE_FLOW.Rejected);
      return;
    }
    setMessage(null);
    setFlow(MERGE_FLOW.Choosing);
  }, [resolveFeatures, targetIds]);

  const cancelChoose = useCallback((): void => {
    setRejectedChoice(null);
    setMessage(null);
    setFlow(MERGE_FLOW.Selecting);
  }, []);

  // 色は最初の対象から、無ければ自動配色にする。
  const buildNewProperties = useCallback(
    (name: string): PropertyDecision => {
      const features = resolveFeatures();
      const byId = new Map(features.map((f) => [f.id, f] as const));
      const chosen = targetIds.map((id) => byId.get(id)).filter((f): f is AreaFeature => f !== undefined && isAreaFeature(f));
      const { startYear, endYear } = envelopeOfPeriods(chosen.map((f) => f.attributes));
      const first = chosen[0];
      const color = first?.color ?? createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
      return propertyNew({
        attributes: createBasicAttributes(name, startYear, endYear),
        color,
      });
    },
    [resolveFeatures, targetIds],
  );

  // 結合できるかをもう一度調べてから案を作る。
  const confirmWith = useCallback(
    (
      parentDecision: ParentDecision,
      propertyDecision: PropertyDecision,
      options?: MergeConfirmOptions,
    ): void => {
      // 読み込みの間は段階を変えない。確定処理まで進めて断られると、選んだ対象が失われてしまう。
      if (refuseCommit?.() === true) return;
      const choice: MergeCarriedChoice = {
        parentDecision,
        propertyDecision,
        directDomainNameOverride: options?.directDomainNameOverride,
        carryAcrossAbsence: options?.carryAcrossAbsence,
        endWithChildren: options?.endWithChildren,
      };
      const reject = (reason: string): void => {
        setConflictChoice(null);
        setRejectedChoice(choice);
        setMessage(reason);
        setFlow(MERGE_FLOW.Rejected);
      };
      const features = resolveFeatures();
      const at = anchorTime();
      const verdict = validateMergePreconditions(displayedFeatures(features), targetIds);
      if (!verdict.ok) {
        reject(mergeRejectMessage(verdict.reason));
        return;
      }
      // 選んだ上位領域がその年に存在しない集約地物なら、案の生成で参照する地物に、その地物と、
      // さらに上位の存在しない集約地物を加える。
      const recorded = resolveRecordedFeatures?.();
      const result = buildMergeProposal({
        features:
          recorded === undefined
            ? features
            : featuresWithDestination(features, recorded, mergeGainingParentId(parentDecision)),
        vertices: resolveStore(),
        targetIds,
        parentDecision,
        propertyDecision,
        ids,
        ...(reusableVertex === undefined ? {} : { reusable: reusableVertex() }),
        ...(neighbourBorders === undefined ? {} : { neighbours: neighbourBorders(targetIds) }),
        ...(options?.directDomainNameOverride === undefined
          ? {}
          : { directDomainNameOverride: options.directDomainNameOverride }),
        ...(options?.carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence: options.carryAcrossAbsence }),
        ...(options?.endWithChildren === undefined ? {} : { endWithChildren: options.endWithChildren }),
      });
      if (result.status === MERGE_STATUS.Rejected) {
        reject(rejectionMessage(result));
        return;
      }

      const proposal: MergeProposal = result.proposal;
      const editProposal = toMergeEditProposal(proposal, at);
      const processResult = startProcess(editProposal);
      // 確定を押す前へ戻る。対象とダイアログの選択は残す。
      const resume = (): void => {
        setFlow(MERGE_FLOW.Selecting);
        setRejectedChoice(null);
        setConflictChoice(choice);
      };
      switch (processResult.status) {
        case PROCESS_STATUS.Committed: {
          const commit = (): void => {
            onCommitted(processResult, editProposal.snapshot);
            reset(MERGE_FLOW.Selecting);
          };
          if (askBeforeCommit?.(processResult, commit) === true) resume();
          else commit();
          return;
        }
        case PROCESS_STATUS.ConflictsPending:
          setFlow(MERGE_FLOW.ConflictPaused);
          onConflicts?.(processResult, editProposal, resume);
          return;
        case PROCESS_STATUS.Rejected:
          reject(processResult.message);
          return;
      }
    },
    [
      resolveFeatures,
      resolveRecordedFeatures,
      resolveStore,
      anchorTime,
      targetIds,
      ids,
      reusableVertex,
      neighbourBorders,
      startProcess,
      onCommitted,
      askBeforeCommit,
      onConflicts,
      reset,
      refuseCommit,
      setConflictChoice,
    ],
  );

  const guide = useMemo(
    () => (targetIds.length < 2 ? MERGE_STRINGS.guideSelect : MERGE_STRINGS.guideReady),
    [targetIds],
  );

  return {
    flow,
    targetIds,
    initialTargetId,
    guide,
    message: message ?? blockedReason,
    canConfirm,
    parentCandidates,
    parentTree,
    propertyCandidates,
    carriedChoice,
    start,
    resetForSwitch,
    toggleTarget,
    clearTargets,
    setTargets,
    startWith,
    cancel,
    confirm,
    cancelChoose,
    confirmWith,
    buildNewProperties,
  };
}
