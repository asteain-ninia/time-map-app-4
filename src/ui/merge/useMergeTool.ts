// U30 — the merge-tool (合体 / 結合) interaction hook (FR-50 / FR-52 / FR-94,
// 教訓 5.2 / 5.7 / 5.11 / 5.22 / 5.26).
//
// UI layer: holds the TRANSIENT merge state (the set of chosen target ids) and
// DRIVES the whole interaction by delegating every decision to the pure U30 domain
// logic — start → toggle targets → confirm (= buildMergeProposal → U13). It never
// re-implements geometry / hierarchy / precondition rules and never mutates shared
// domain state before confirm (教訓 5.22 確定までの非破壊).
//
// This hook is exactly the消費する ui コンシューマ the integration lens flagged as
// missing for merge: src/domain/merge (buildMergeProposal / MergeProposal / the
// precondition + decision + command units) was fully unit-tested but UNREACHABLE —
// no UI subscribed to or drove it, so the 結合 toolbar button armed yet did nothing
// (教訓 5.7「ロジック側に関数があっても UI からの呼び出しがなければ機能しない」). Every
// completion trigger (confirm) is wired here to real logic, and the SINGLE `reset`
// 契約 runs on every exit path (cancel / commit / tool switch / mode switch / Escape)
// so the transient target set never leaks (教訓 5.2).

import { useCallback, useMemo, useState } from 'react';

import {
  PROCESS_STATUS,
  type EditProposal,
  type ProcessResult,
} from '../../domain/consistency/index';
import type { Feature } from '../../domain/feature';
import { absentAggregates } from '../../domain/hierarchy/existence';
import type { FeatureId, ShapeToolIdPorts } from '../../domain/ids';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { VertexReuseCheck } from '../../domain/vertex-reuse';
import { createColorInfo, createBasicAttributes, envelopeOfPeriods } from '../../domain/attributes';
import { featuresWithDestination } from '../../domain/affiliation/index';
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

// --- Layer-crossing ports (the contracts; 教訓 5.33 / 5.34) ------------------

/** The U13 process-start adapter the host injects (createLiveMergeBinding). */
export type StartMergeProcess<S> = (
  proposal: EditProposal<MergeProposal>,
) => ProcessResult<S>;

export interface UseMergeToolOptions<S> {
  readonly resolveFeatures: ResolveFeatures;
  /**
   * その年の記録上の地物。渡すと、その年に存在しない集約地物が結果地物の配置先の候補に現れ、選択して確定できる。
   * 渡さないホスト（単体の検査環境）では、配置先は存在する地物だけになる。
   */
  readonly resolveRecordedFeatures?: ResolveRecordedFeatures | undefined;
  readonly resolveStore: ResolveVertexStore;
  readonly anchorTime: ResolveAnchorTime;
  /**
   * `resolveFeatures` / `anchorTime` の結果が変わりうるときに変化する値（いま見ている時刻と
   * 確定済みの記録）。取得用の口は関数なので同一性では変化を検知できない。時刻を動かして対象の 1
   * つが存在しなくなったとき、確定の可否と理由を取り直すためにこれを依存に加える (B135)。省略すると
   * 対象の集合が変わったときだけ取り直す。
   */
  readonly liveRevision?: unknown;
  readonly ids: ShapeToolIdPorts;
  /**
   * 元の頂点を結んだ国が使い回してよいかの判定を、確定の時点で作って返す（`createMergeVertexReuseCheck`）。
   * 省略時は常に使い回す。
   */
  readonly reusableVertex?: () => VertexReuseCheck;
  /**
   * 断られた和を組み直してよいかを判定するための、主体の隣接する地物との境界（`createNeighbourBorders`）。省略時は
   * 組み直さずに断る。
   */
  readonly neighbourBorders?: (targetIds: readonly FeatureId[]) => NeighbourBorders;
  readonly startProcess: StartMergeProcess<S>;
  /** 確定を局面ごと断るなら真を返す（読み込みの間。理由は呼ばれた側が状態行へ出す）。 */
  readonly refuseCommit?: () => boolean;
  /** Host commit handler (教訓 5.11): swap state + re-resolve selection to the result. */
  readonly onCommitted?: (result: ProcessResult<S>, snapshot: MergeProposal) => void;
  /**
   * 記録する前に確認が要るなら、確認を出して真を返す（B655）。真なら対象を選んだまま確定を押す前へ戻り、答えが
   * 確定なら `commit` が走る。
   */
  readonly askBeforeCommit?: (result: ProcessResult<S>, commit: () => void) => boolean;
  /**
   * Host conflict handler (FR-62): open the conflict-resolution flow. `resume` は、重なりの解決を
   * やめたときに宿主が呼ぶ口（B491）。結合のダイアログの［キャンセル］（{@link UseMergeToolActions.cancelChoose}）
   * と同じ所、つまり対象を選んだままダイアログを開く前へ戻る。
   */
  readonly onConflicts?: (
    result: ProcessResult<S>,
    proposal: EditProposal<MergeProposal>,
    resume: () => void,
  ) => void;
  /**
   * Run the host's EXPLICIT-CANCEL contract (Escape / キャンセルボタン) — the composition
   * root releases `activeTool` here, exactly as knife / drill / ring-edit do (W3-AB).
   * Without it the toolbar button stayed `aria-pressed=true` while the session was
   * disarmed, so pressing the SAME button again ran the store's press-toggle
   * (tool → null) and「何も起きない」= a dead button until another tool was visited.
   * NOT called on `resetForSwitch` (tool/mode switch already cleared) nor on
   * `cancelChoose` (the FR-52 dialog's step-back keeps the session and its targets).
   */
  readonly onCancelled?: (() => void) | undefined;
}

// --- The transient flow state (discriminated; 技術方針 2.1) -------------------

export const MERGE_FLOW = {
  /** Not armed — no merge session. */
  Idle: 'idle',
  /** Armed and collecting targets (the only interactive phase). */
  Selecting: 'selecting',
  /**
   * Targets are chosen and validated; the FR-52 options dialog is open so the user
   * can choose the result's 上位領域 (parent) + プロパティ inheritance source before
   * the proposal is built. The seeded defaults (親なし + inherit-first) let a plain
   * 確定 still work.
   */
  Choosing: 'choosing',
  /** A confirm paused on conflicts (the modal owns the next step, FR-62). */
  ConflictPaused: 'conflict-paused',
  /** A confirm was rejected (the domain refused — show why, 教訓 5.12). */
  Rejected: 'rejected',
} as const;

export type MergeFlow = (typeof MERGE_FLOW)[keyof typeof MERGE_FLOW];

/**
 * 重なりで止まった結合に渡された、ダイアログの選択（B491）。重なりの解決をやめて対象を選ぶ所へ戻った後、もう一度
 * ダイアログを開いたら入れ直す。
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
  /** 存在しない期間の後の扱い（B389）。選択を出していなければ渡さない。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /** 下位領域ごと終わる予定の結合対象の下位領域を、予定どおり終わらせるか（B730）。選択を出していなければ渡さない。 */
  readonly endWithChildren?: boolean;
}

export interface UseMergeToolState {
  readonly flow: MergeFlow;
  /** The chosen target ids, in click order (the toggle keeps it stable). */
  readonly targetIds: readonly FeatureId[];
  /** ツールを選ぶ前から選択していた地物で、いまも対象のもの。無ければ null。 */
  readonly initialTargetId: FeatureId | null;
  /** The per-state Japanese guide (FR-92). */
  readonly guide: string;
  /**
   * A rejection / info message kept until a meaningful event (教訓 5.12). null = none.
   * 2 件以上選んであるのに前提を満たさず確定が押せないときは、その理由がここに出る
   * (B135: 黙って無効にしない)。
   */
  readonly message: string | null;
  /** Whether confirm is allowed (≥2 valid, non-vertically-related targets exist). */
  readonly canConfirm: boolean;
  /**
   * FR-52 親候補: the existing面情報 the result can be re-parented under, at the anchor
   * time (循環・包含整合を満たすもののみ; allowedMergeParentCandidates). Empty unless the
   * options dialog is open (Choosing). The dialog renders the「既存から選ぶ」picker over it.
   * その年に存在しない集約地物は、存在する地物の後ろに `absent` の印付きで並ぶ。
   */
  readonly parentCandidates: readonly MergeParentCandidate[];
  /**
   * FR-52 プロパティ引き継ぎ元候補: which merged target's properties can be inherited
   * (propertyInheritCandidates). Empty unless Choosing. The first is the seeded default.
   */
  readonly propertyCandidates: readonly MergeCandidate[];
  /** 持ち越しているダイアログの選択（B491）。止まったときの対象が 1 つも残っていなければ null。 */
  readonly carriedChoice: MergeCarriedChoice | null;
}

export interface UseMergeToolActions {
  /** Arm the tool (idempotent; clears any stale transient, 教訓 5.2). */
  readonly start: () => void;
  /** Discard the session on a tool / mode switch (the single reset 契約, 教訓 5.2). */
  readonly resetForSwitch: () => void;
  /** Toggle a clicked feature in / out of the target set. */
  readonly toggleTarget: (featureId: FeatureId) => void;
  /** Drop every chosen target (stay armed). */
  readonly clearTargets: () => void;
  /**
   * 対象の集合を外から入れ替える（一覧の印を引き継ぐ。増分 7 の手直し F）。空配列なら「選び直し」の
   * 先頭へ戻る。所属変更の `setTargets` と同じ形。
   */
  readonly setTargets: (featureIds: readonly FeatureId[]) => void;
  /**
   * ツールを選ぶ前から選択していた地物を、1 つ目の対象にする（B590）。対象を入れ替える・離すまでは
   * {@link UseMergeToolState.initialTargetId} がこの地物を指す。
   */
  readonly startWith: (featureId: FeatureId) => void;
  /** Cancel the session (Escape / cancel button) → idle transient cleared. */
  readonly cancel: () => void;
  /**
   * Open the FR-52 options dialog (re-validates first, 教訓 5.26). On a valid target
   * set this enters {@link MERGE_FLOW.Choosing} so the user can pick a 上位領域 +
   * プロパティ source; on an invalid one it rejects with the reason (same as confirmWith).
   */
  readonly confirm: () => void;
  /** Close the options dialog without merging → back to Selecting (the targets persist). */
  readonly cancelChoose: () => void;
  /**
   * Build the merge proposal with the CHOSEN decisions and drive U13 (the COMPLETE
   * trigger, 教訓 5.7). The seeded defaults (親なし + inherit-first) reproduce the prior
   * behaviour when the user just confirms without changing anything (FR-52).
   */
  readonly confirmWith: (
    parentDecision: ParentDecision,
    propertyDecision: PropertyDecision,
    options?: MergeConfirmOptions,
  ) => void;
  /**
   * Build a「新規プロパティ」decision from a name only (FR-52 新規入力). The dialog stays
   * presentational: color is seeded from the first target (or an auto default) and the
   * existence period from the target envelope, so a bare name yields a valid
   * {@link PropertyDecision} the domain assembler consumes.
   */
  readonly buildNewProperties: (name: string) => PropertyDecision;
}

export type UseMergeTool = UseMergeToolState & UseMergeToolActions;

/**
 * Map a domain {@link MergeRejected} to a user-facing message (教訓 5.12). Every
 * rejection — precondition kinds AND the assembly-stage kinds (union-rejected /
 * hierarchy / internal / inherit-source) — already carries its message inline.
 */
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
  const [carriedChoice, setCarriedChoice] = useCarriedWithTargets<MergeCarriedChoice>(targetIds);

  const reset = useCallback((next: MergeFlow): void => {
    setFlow(next);
    setTargetIds([]);
    setInitialTargetId(null);
    setMessage(null);
  }, []);

  const start = useCallback((): void => {
    reset(MERGE_FLOW.Selecting);
  }, [reset]);

  const resetForSwitch = useCallback((): void => {
    reset(MERGE_FLOW.Idle);
  }, [reset]);

  // W3-AB: an EXPLICIT cancel also leaves the tool (the host releases `activeTool`), so
  // the toolbar's pressed state and the session's armed state stay ONE truth and the next
  // press of the SAME button re-arms (教訓 5.2 全経路で破棄 + 単一の真実源). Same規約 as
  // knife / drill / ring-edit; `resetForSwitch` deliberately does NOT run it.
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
    // A toggle leaves a rejected / paused / choosing state back to plain selecting:
    // the target set changed, so any open options dialog or stale verdict is stale
    // (教訓 5.12). Idle stays idle (a toggle before arming is a no-op transition).
    setFlow((f) => (f === MERGE_FLOW.Idle ? f : MERGE_FLOW.Selecting));
    setTargetIds((prev) =>
      prev.includes(featureId)
        ? prev.filter((id) => id !== featureId)
        : [...prev, featureId],
    );
  }, []);

  // The precondition verdict over the LIVE features at the anchor time (教訓 5.26:
  // the SAME single predicate buildMergeProposal re-runs at confirm). Recomputed from
  // the current target set; drives canConfirm so the button is honest about whether a
  // confirm would be accepted (≥2 targets, present at time, non-vertically-related).
  //
  // `resolveFeatures()` は錨を引いた「いま見ている年の切り口」なので、時間を動かして対象の
  // 1 つが居なくなれば、述語がそれを「その年に存在しない」と言う (B135)。地図に出ない直轄領も同じに扱う。
  const verdict = useMemo(() => {
    if (flow === MERGE_FLOW.Idle) return null;
    if (targetIds.length < 2) return null;
    return validateMergePreconditions(displayedFeatures(resolveFeatures()), targetIds);
    // resolveFeatures reads live; targetIds is the reactive driver. flow is included so a
    // post-commit re-arm recomputes; liveRevision so a time move / commit recomputes.
  }, [flow, targetIds, resolveFeatures, liveRevision]);
  const canConfirm = verdict !== null && verdict.ok;
  // **確定が押せない理由を案内に出す**（B135）。2 件以上選んであるのに前提を満たさない
  // とき、ボタンを黙って無効にするだけだと、利用者は何が悪いのか分からない。ほかの
  // 道具と同じく理由を言う。文は結合の拒否の文言の表（domain/merge/messages.ts）から引く。
  const blockedReason = useMemo(
    () => (verdict !== null && !verdict.ok ? mergeRejectMessage(verdict.reason) : null),
    [verdict],
  );

  // FR-52 候補集合: the parent + property-inheritance choices the options dialog renders.
  // Computed only while the dialog is open (Choosing) over the LIVE features at the anchor
  // time, by the SAME pure functions the domain unit-tests cover (allowedMergeParentCandidates
  // / propertyInheritCandidates). Empty otherwise so the dialog binds nothing while selecting.
  const parentCandidates = useMemo<readonly MergeParentCandidate[]>(() => {
    if (flow !== MERGE_FLOW.Choosing) return [];
    const recorded = resolveRecordedFeatures?.();
    return allowedMergeParentCandidates(
      resolveFeatures(),
      targetIds,
      recorded === undefined ? [] : absentAggregates(recorded),
    );
  }, [flow, targetIds, resolveFeatures, resolveRecordedFeatures, liveRevision]);

  const propertyCandidates = useMemo<readonly MergeCandidate[]>(() => {
    if (flow !== MERGE_FLOW.Choosing) return [];
    return propertyInheritCandidates(resolveFeatures(), targetIds);
  }, [flow, targetIds, resolveFeatures]);

  // confirm = open the FR-52 options dialog. Re-validate first (教訓 5.26 確定前検証) so a
  // stale selection (a target dropped by a time move) is refused with the right reason
  // BEFORE the dialog opens, and the dialog never renders over an invalid set.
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
    setMessage(null);
    setFlow(MERGE_FLOW.Selecting); // keep the targets; the user re-opens via 確定.
  }, []);

  // Build a「新規プロパティ」decision from just a name (FR-52 新規入力). Color is seeded
  // from the first target (carry its style) or an auto default; the existence period is
  // the target envelope so the result地物 spans all merged targets. The dialog only owns
  // the name, keeping it presentational (教訓 5.19 no inline domain literals there).
  const buildNewProperties = useCallback(
    (name: string): PropertyDecision => {
      const features = resolveFeatures();
      const byId = new Map(features.map((f) => [f.id, f] as const));
      const chosen = targetIds.map((id) => byId.get(id)).filter((f): f is Feature => f !== undefined);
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

  // confirmWith = build the indivisible merge proposal (FR-94) with the CHOSEN decisions
  // (FR-52) and drive U13. The seeded defaults (親なし + inherit-first) reproduce the prior
  // hardcoded behaviour when the user just confirms; the geometry (末端のみ論理和 / 集約のみ
  // 平坦化 / 混在) is decided inside buildMergeProposal. Re-validates again (教訓 5.26).
  const confirmWith = useCallback(
    (
      parentDecision: ParentDecision,
      propertyDecision: PropertyDecision,
      options?: MergeConfirmOptions,
    ): void => {
      // 読み込みの間は局面を変えない（確定の手続きで断ると断りの画面へ移り、選んだ対象を捨てることになる）。
      if (refuseCommit?.() === true) return;
      const features = resolveFeatures();
      const at = anchorTime();
      const verdict = validateMergePreconditions(displayedFeatures(features), targetIds);
      if (!verdict.ok) {
        setMessage(mergeRejectMessage(verdict.reason));
        setFlow(MERGE_FLOW.Rejected);
        return;
      }
      // 置き場がその年に存在しない集約地物なら、提案が読む地物に、その置き場と上の存在しない集約地物を足す
      // （押す前の予告と同じ 1 本。`affiliation/candidates.ts` の注記）。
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
        setMessage(rejectionMessage(result));
        setFlow(MERGE_FLOW.Rejected);
        return;
      }

      const proposal: MergeProposal = result.proposal;
      const editProposal = toMergeEditProposal(proposal, at);
      const processResult = startProcess(editProposal);
      // 確定を押す前へ戻る。対象とダイアログの選択は残す。
      const resume = (): void => {
        setFlow(MERGE_FLOW.Selecting);
        setCarriedChoice({
          parentDecision,
          propertyDecision,
          directDomainNameOverride: options?.directDomainNameOverride,
          carryAcrossAbsence: options?.carryAcrossAbsence,
          endWithChildren: options?.endWithChildren,
        });
      };
      switch (processResult.status) {
        case PROCESS_STATUS.Committed: {
          const commit = (): void => {
            onCommitted?.(processResult, editProposal.snapshot);
            reset(MERGE_FLOW.Selecting); // re-arm fresh for another merge (教訓 5.2).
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
          setMessage(processResult.message);
          setFlow(MERGE_FLOW.Rejected);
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
      setCarriedChoice,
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
