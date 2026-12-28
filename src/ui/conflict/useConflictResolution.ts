// UI layer (U35 / conflict): the draft-state + apply/cancel hook.
//
// Holds the TRANSIENT draft state (per-conflict priority choice) and drives the
// three exit paths — apply / cancel / re-構成 — discarding the draft on every one
// (教訓 5.2 全経路で破棄). The DOMAIN work (difference / re-detect / single-undo
// commit) is delegated to an injected U13 adapter (`ApplyResolutionsWithProgress`):
// this hook never mutates shared domain state nor splits the apply (教訓 5.22 / 受け入れ基準 5).
//
// The input that opens the modal is ONLY the U13 process result (a
// `ConflictsPendingResult`); the UI never re-scans a data source to invent
// conflicts (教訓 5.3 / 5.6 / 受け入れ基準 1).

import { useCallback, useMemo, useRef, useState } from 'react';

import type { FeatureId } from '../../domain/ids';
import type {
  Conflict,
  ConflictsPendingResult,
  ProcessResult,
  ProcessProgress,
  RejectedResult,
  Resolution,
} from '../../domain/consistency/index';
import { PROCESS_STATUS, REJECTION_KIND, untrimmableConflictOf } from '../../domain/consistency/index';

import {
  type ResolutionDrafts,
  EMPTY_DRAFTS,
  allConflictsResolved,
  buildConflictListVM,
  pruneDrafts,
  setDraftPriority,
  toResolutions,
  unresolvedConflictIds,
  type ConflictListVM,
} from './model';
import { REJECTION_TEXT } from './strings';
import { choicesKey, draftsOfChoices, nearestUntried, rowChoices, type RowChoice } from './retry-choices';
import { withReportHint } from '../strings';
import type { ProgressRequest } from '../shell/process-progress';
import { PROCESS_PROGRESS_STRINGS } from '../shell/strings';
import { useProcessRun } from '../shell/useProcessRun';

// --- the U13 apply adapter (the layer-crossing contract, 教訓 5.33) ----------

/**
 * Apply ALL resolutions in one request and re-evaluate (U13「方針適用と再評価」).
 * Generic over the opaque domain state `S`: U35 never inspects `S`. The host
 * binds this to U13's `applyResolutionSteps(current, proposal, resolutions, ports)`
 * via a thin closure; U35 depends only on this signature, fixed by both-side
 * tests when wired (spec §依存: 未確定時はアダプタ越し). The result goes to
 * `request.onFinished`, once, possibly after yielding to the screen.
 */
export type ApplyResolutionsWithProgress<S> = (
  resolutions: readonly Resolution[], request: ProgressRequest<S>,
) => void;

// --- modal phase (型経由の分岐, 教訓 5.19) ----------------------------------

export const MODAL_PHASE = {
  /** Showing conflicts; the user is choosing policies. */
  Resolving: 'resolving',
  /** U13 returned a rejection; the Japanese message is shown. */
  Rejected: 'rejected',
  /** The edit + every resolution committed as one undo unit (modal can close). */
  Committed: 'committed',
} as const;

export type ModalPhase = (typeof MODAL_PHASE)[keyof typeof MODAL_PHASE];

export interface ConflictResolutionState<S> {
  readonly phase: ModalPhase;
  /** The current conflict list (re-構成 on再競合, 教訓 5.5). */
  readonly conflicts: readonly Conflict[];
  /**
   * The intermediate trial state the CURRENT conflicts were detected against
   * (proposal applied + any difference adjustments from the latest round). The
   * preview resolves participant geometry from here so it tracks the live trial,
   * never the committed root — updated on every再競合 round (教訓 5.6 / 5.29).
   */
  readonly trialState: S;
  readonly drafts: ResolutionDrafts;
  /** The derived list view-model (受け入れ基準 2). */
  readonly listVM: ConflictListVM;
  /** Ids still unresolved (全件評価由来, 教訓 5.10). */
  readonly unresolved: readonly string[];
  /** Apply-enable gate: all conflicts resolved AND there is at least one (受け入れ基準 5). */
  readonly canApply: boolean;
  readonly busy: boolean;
  readonly progress: ProcessProgress | null;
  /** The Japanese rejection message when `phase === Rejected` (FR-115). */
  readonly rejectionMessage: string | null;
  /** 断られた後の次の手（B468）。断られた選び方を覚えない場面（修復・行が変わった後など）は null。 */
  readonly retrySuggestion: RetrySuggestion | null;
  /**
   * ［まだ試していない選び方を表示］によって、利用者が自分で選んだ残し方から残す地物が変更された行（重なりの
   * id）。
   */
  readonly suggestedChanges: ReadonlySet<string>;
  /** The committed result when `phase === Committed` (the host closes + records). */
  readonly committed: ProcessResult<S> | null;
  /** 確定の結果は出たが、記録する前に利用者へ見せる文（{@link UseConflictResolutionOptions.noticeBeforeCommit}）。無ければ null。 */
  readonly commitNotice: readonly string[] | null;
}

/** 断られた後の次の手（B468）。 */
export interface RetrySuggestion {
  /**
   * まだ断られていない選び方のうち、利用者が自分で選んだ残し方から変更する行が最少のもの。すべての選び方が
   * 断られた場合は null。
   */
  readonly drafts: ResolutionDrafts | null;
  /** `drafts` が、利用者が自分で選んだ残し方から残す地物を変える行（重なりの id。行の順）。 */
  readonly changed: readonly string[];
}

export interface ConflictResolutionActions {
  /** Choose / change the priority feature for one conflict (FR-63). */
  choosePriority(conflictId: string, priorityFeatureId: FeatureId): void;
  /** Apply all policies via the U13 adapter (only when `canApply`). */
  apply(): void;
  /**
   * Re-enter the Resolving phase from Rejected so the user can pick different
   * policies and apply again — WITHOUT discarding the conflict set / calling
   * `onCancel` (FR-115 行き止まり解消). The rejected drafts are already spent
   * (cleared on rejection, 教訓 5.2 全経路で破棄), so the user re-picks fresh; the
   * conflict list is untouched. No-op outside the Rejected phase (型経由の分岐).
   */
  resetToResolving(): void;
  /** 未試行案を選択欄に置くのみ。確定は利用者の［適用］で行う。 */
  chooseUntried(): void;
  /** `commitNotice` を見て確定する（止めていた結果を渡す）。 */
  acceptCommit(): void;
  /** `commitNotice` を見て選び直す。何も渡さず、選んだ残し方は残る。 */
  reviseChoices(): void;
  /** Cancel: discard ALL draft state; no domain change (教訓 5.2 / 受け入れ基準 7). */
  cancel(): void;
}

export type UseConflictResolution<S> = ConflictResolutionState<S> &
  ConflictResolutionActions;

export interface UseConflictResolutionOptions<S> {
  /** The U13 process result that opened the modal (唯一の入力, 教訓 5.3). */
  readonly pending: ConflictsPendingResult<S>;
  readonly initialDrafts?: ResolutionDrafts | undefined;
  /** 読み込み時の修復は、選ぶ規則が異なるので探索に含めない。 */
  readonly allowRetryAlternatives?: boolean | undefined;
  /** The U13 apply-and-reevaluate adapter. */
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<S>;
  /** 適用を押した時点で基準を捕捉する口。返った判定が偽なら結果を渡さない。 */
  readonly captureCurrent?: (() => () => boolean) | undefined;
  /** 確定の結果を渡す前に利用者へ見せる文（無ければ空）。あれば、`acceptCommit` まで `onCommitted` を呼ばない（B576）。 */
  readonly noticeBeforeCommit?: ((result: ProcessResult<S>) => readonly string[]) | undefined;
  /** Called when the user cancels (host abandons the paused edit). */
  readonly onCancel?: (() => void) | undefined;
  /**
   * Called when U13 commits (host closes modal + records the single undo unit).
   * `answered` は、確定までに利用者が残す地物を選んで［適用］した全部の組（最初に出た順）。2 回目からの質問で
   * 答えた組も入る。開いたときの一覧（`pending.conflicts`）は 1 回目の組しか持たない（B662）。
   */
  readonly onCommitted?: ((result: ProcessResult<S>, answered: readonly Conflict[]) => void) | undefined;
}

/**
 * 断られたときにダイアログへ出す文。削った形が作れないときは、どの地物かを名前で示す（B130）。`guided` は、
 * 次にどうするかを別の文で案内する場面（{@link RetrySuggestion}）。そのときは何が起きたかだけを表示する。
 */
function rejectionText(rejected: RejectedResult, rowCount: number, guided: boolean): string {
  if (rejected.kind === REJECTION_KIND.Internal) return withReportHint(rejected.message);
  const untrimmable = untrimmableConflictOf(rejected);
  if (untrimmable === undefined) return rejected.message;
  const { a, b } = untrimmable.conflict;
  const [trimmed, kept] = untrimmable.adjustFeatureId === a.featureId ? [a, b] : [b, a];
  return guided
    ? REJECTION_TEXT.untrimmableFact(kept.displayName, trimmed.displayName)
    : REJECTION_TEXT.untrimmable(kept.displayName, trimmed.displayName, rowCount);
}

/**
 * 断られた選び方 `choices` を覚え（`rejected` に足す）、次の手を返す。
 *
 * 次の案は、利用者が自分で選んだ残し方 `own` から変える行が最少の組にする。案は変える行の少ない順に出るので、
 * 最初に確定できる組は、確定できる組のうち `own` から変える行が最少の組になる。直前に断られた組を基準にすると、
 * 案を重ねるうちに利用者の選び方から離れる（`retry-choices.ts` の冒頭）。
 */
function suggestAfterRejection(
  conflicts: readonly Conflict[],
  choices: readonly RowChoice[],
  own: readonly RowChoice[],
  rejected: Set<string>,
): RetrySuggestion {
  rejected.add(choicesKey(choices));
  const next = nearestUntried(own, rejected);
  if (next === null) return { drafts: null, changed: [] };
  return {
    drafts: draftsOfChoices(conflicts, next),
    changed: conflicts.filter((_, i) => next[i] !== own[i]).map((c) => c.id),
  };
}

/**
 * The conflict-resolution hook. Initialises FROM the U13 pending result only;
 * every exit path resets the draft (教訓 5.2). On apply: when U13 returns…
 *   - `committed` ⇒ phase Committed, host closes + records ONE undo unit;
 *   - `conflicts-pending` ⇒ re-構成 with the UPDATED list, drafts pruned to the
 *     surviving conflicts (stale choices discarded, 教訓 5.2 / 5.5);
 *   - `rejected` ⇒ phase Rejected, the Japanese message shown (FR-115 / 117).
 */
export function useConflictResolution<S>(
  options: UseConflictResolutionOptions<S>,
): UseConflictResolution<S> {
  const { pending, applyResolutionsWithProgress, captureCurrent, noticeBeforeCommit, onCancel, onCommitted } = options;

  const [phase, setPhase] = useState<ModalPhase>(MODAL_PHASE.Resolving);
  const [conflicts, setConflicts] = useState<readonly Conflict[]>(pending.conflicts);
  // The trial state the CURRENT conflicts were detected against; seeded from the
  // opening pending result and re-set on every再競合 round so the preview reads
  // the live trial geometry (the re-conflict stale-minimap fix, 教訓 5.6 / 5.29).
  const [trialState, setTrialState] = useState<S>(pending.trialState);
  const [drafts, setDrafts] = useState<ResolutionDrafts>(() => options.initialDrafts ?? EMPTY_DRAFTS);
  const [rejectionMessage, setRejectionMessage] = useState<string | null>(null);
  const [committed, setCommitted] = useState<ProcessResult<S> | null>(null);
  const [retrySuggestion, setRetrySuggestion] = useState<ConflictResolutionState<S>['retrySuggestion']>(null);
  // 試した選択は下書きとは別の観測。最初の行だけが続き、同じ書類・提案である場合に限る。
  const retryHistory = useRef<{
    readonly pending: ConflictsPendingResult<S>;
    /** 断られた選び方（`choicesKey`）。 */
    readonly rejected: Set<string>;
    readonly isCurrent: () => boolean;
    available: boolean;
    /** 利用者が自分で選んで［適用］した、いちばん新しい残し方。案の基準。 */
    own: readonly RowChoice[] | null;
    /**
     * 案を選択欄に表示してから、利用者が行を選び直していないか。そのまま［適用］されたら `own` は変更しない
     * （案は利用者の選び方ではない）。
     */
    suggestionPlaced: boolean;
  } | null>(null);
  // 残す地物を選んで［適用］した組（id ごとに最初に出た行。同じ止まった確定の間だけ持つ）。
  const answered = useRef<{ readonly pending: ConflictsPendingResult<S>; readonly rows: Map<string, Conflict> } | null>(null);
  // 選択欄に反映した案。案が変更した行の印は、その行がまだ案のとおりに選ばれている間だけ表示する（下の
  // `suggestedChanges`）。
  const [placedSuggestion, setPlacedSuggestion] = useState<RetrySuggestion | null>(null);
  // 記録する前の確認に答えるまで止めている結果。
  const [held, setHeld] = useState<{
    readonly notice: readonly string[];
    readonly isCurrent: () => boolean;
    readonly commit: () => void;
  } | null>(null);
  const { busy, progress, run } = useProcessRun<S>();
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const conflictsRef = useRef(conflicts);
  conflictsRef.current = conflicts;

  const choosePriority = useCallback(
    (conflictId: string, priorityFeatureId: FeatureId) => {
      if (run.current !== null) return;
      setDrafts((d) => setDraftPriority(d, conflictId, priorityFeatureId));
      // 利用者が 1 行でも選び直したら、次の［適用］は利用者の選び方として扱う。
      if (retryHistory.current !== null) retryHistory.current.suggestionPlaced = false;
    },
    [run],
  );

  const cancel = useCallback(() => {
    // 確定した後は取り消せない（宿主が閉じる）。確定と取消しが両方届くと、確定した編集を宿主が
    // 破棄してしまうおそれがある。
    if (phaseRef.current === MODAL_PHASE.Committed) return;
    // 適用が進んでいる間もやめられる（B490）。遅れて届いた結果は受け取らない。
    run.cancel();
    setHeld(null);
    // Discard ALL transient state (教訓 5.2). No domain change (受け入れ基準 7).
    setDrafts(EMPTY_DRAFTS);
    setRetrySuggestion(null);
    retryHistory.current = null;
    answered.current = null;
    setRejectionMessage(null);
    phaseRef.current = MODAL_PHASE.Resolving;
    setPhase(MODAL_PHASE.Resolving);
    onCancel?.();
  }, [onCancel, run]);

  const resetToResolving = useCallback(() => {
    if (run.current !== null) return;
    // Re-arm the resolving phase from Rejected (FR-115 行き止まり解消). ONLY the
    // Rejected phase has a path here: never re-open a Committed modal, and a
    // no-op while already Resolving (型経由の分岐, 教訓 5.19). The drafts were
    // already cleared on rejection (教訓 5.2), so we keep them empty here — the
    // user re-picks fresh, and `canApply` re-arms once every conflict has a
    // policy again. The conflict set is left intact: this is NOT a cancel
    // (onCancel is NOT called, no domain change).
    setPhase((p) => {
      if (p !== MODAL_PHASE.Rejected) return p;
      setRejectionMessage(null);
      setRetrySuggestion(null);
      return MODAL_PHASE.Resolving;
    });
  }, [run]);

  const chooseUntried = useCallback(() => {
    if (run.current !== null || phaseRef.current !== MODAL_PHASE.Rejected) return;
    const history = retryHistory.current;
    if (retrySuggestion === null || retrySuggestion.drafts === null) return;
    if (history === null || !history.available || history.pending !== pending || !history.isCurrent()) {
      setRetrySuggestion(null);
      setRejectionMessage(PROCESS_PROGRESS_STRINGS.staleResolve);
      return;
    }
    setDrafts(retrySuggestion.drafts);
    history.suggestionPlaced = true;
    setPlacedSuggestion(retrySuggestion);
    setRetrySuggestion(null);
    setRejectionMessage(null);
    phaseRef.current = MODAL_PHASE.Resolving;
    setPhase(MODAL_PHASE.Resolving);
  }, [retrySuggestion, pending, run]);

  /** 計算している間・確認に答える間に、止まっていた編集の前提が変わった。 */
  const rejectAsStale = useCallback((): void => {
    setRetrySuggestion(null);
    setRejectionMessage(PROCESS_PROGRESS_STRINGS.staleResolve);
    phaseRef.current = MODAL_PHASE.Rejected;
    setPhase(MODAL_PHASE.Rejected);
  }, []);

  const apply = useCallback(() => {
    // Hard gate: never split the apply; only fire while RESOLVING and when全件
    // resolved (受け入れ基準 5). Gating on phase stops a re-apply after the modal has
    // already committed / been rejected (the drafts are spent — 教訓 5.2).
    if (phase !== MODAL_PHASE.Resolving || phaseRef.current !== MODAL_PHASE.Resolving ||
      conflictsRef.current !== conflicts || run.current !== null || held !== null) return;
    if (!allConflictsResolved(conflicts, drafts) || conflicts.length === 0) return;
    const resolutions = toResolutions(conflicts, drafts);
    if (answered.current?.pending !== pending) answered.current = { pending, rows: new Map() };
    const answeredRows = answered.current.rows;
    for (const conflict of conflicts) if (!answeredRows.has(conflict.id)) answeredRows.set(conflict.id, conflict);
    const capturedCurrent = captureCurrent?.();
    if (retryHistory.current === null) {
      retryHistory.current = {
        pending, rejected: new Set(),
        available: options.allowRetryAlternatives !== false && capturedCurrent !== undefined,
        isCurrent: capturedCurrent ?? (() => true),
        own: null, suggestionPlaced: false,
      };
    }
    const history = retryHistory.current;
    const choices = history.available && history.pending === pending && history.isCurrent() &&
      conflicts === pending.conflicts ? rowChoices(conflicts, drafts) : undefined;
    // 置いた案をそのまま［適用］したのでなければ、これが利用者の選び方。
    if (choices !== undefined && (history.own === null || !history.suggestionPlaced)) history.own = choices;
    history.suggestionPlaced = false;
    const commit = (result: ProcessResult<S>): void => {
      setRetrySuggestion(null);
      retryHistory.current = null;
      setDrafts(EMPTY_DRAFTS);
      setRejectionMessage(null);
      setCommitted(result);
      phaseRef.current = MODAL_PHASE.Committed;
      setPhase(MODAL_PHASE.Committed);
      answered.current = null;
      onCommitted?.(result, [...answeredRows.values()]);
    };
    const isCurrent = (): boolean => pendingRef.current === pending && (capturedCurrent?.() ?? true);
    const accept = (result: ProcessResult<S>): void => {
      // 結果が出たら、案が変えた行の印は役目を終える（断られたら、次の案が変える行を言い直す）。
      setPlacedSuggestion(null);
      switch (result.status) {
        case PROCESS_STATUS.Committed: {
          const notice = noticeBeforeCommit?.(result) ?? [];
          if (notice.length === 0) commit(result);
          else setHeld({ notice, isCurrent, commit: () => { commit(result); } });
          break;
        }
        case PROCESS_STATUS.ConflictsPending:
          // 以前の行が蓄積される局面は、初期の行だけの組合せとして扱えない。
          history.available = false;
          setRetrySuggestion(null);
          // 再競合: re-構成 with the updated list, PRUNING drafts to the surviving
          // conflicts (教訓 5.2 / 5.5 / 受け入れ基準 7). A departed conflict's choice is
          // dropped (it cannot leak), but a STILL-PRESENT conflict keeps its chosen
          // priority so the user only picks policies for the genuinely-new conflicts.
          // This matches the live adapter, which ACCUMULATES policies by conflict id
          // across rounds (consistency-binding.createAccumulatingApplyWithProgress): discarding a
          // surviving choice here would force a needless re-pick and could oscillate.
          conflictsRef.current = result.conflicts;
          setConflicts(result.conflicts);
          // Advance the preview to the difference-adjusted trial state of this round
          // so the minimap shows the current (trimmed) trial geometry, not the stale
          // pre-resolution shapes (the re-conflict stale-minimap fix, 教訓 5.6).
          setTrialState(result.trialState);
          setDrafts((d) => pruneDrafts(d, result.conflicts));
          setRejectionMessage(null);
          setPhase(MODAL_PHASE.Resolving);
          break;
        case PROCESS_STATUS.Rejected: {
          // Discard the transient drafts on rejection too (教訓 5.2 全経路で破棄): the
          // policy set that produced the rejection is spent, so the Rejected modal
          // must not stay immediately re-applicable with the same (rejected) choices.
          setDrafts(EMPTY_DRAFTS);
          // 時刻による拒否や古い状況に対する結果は「選び方で断られた」とは数えない。内部
          // エラーになった選び方は、試したものとして記録する。記録しないと、その選び方が「まだ
          // 試していない」として再び選択欄に置かれる。
          const guided = choices !== undefined && history.isCurrent() &&
            ((result.kind === REJECTION_KIND.ConstraintViolation && result.detail !== undefined) ||
              result.kind === REJECTION_KIND.ConvergenceFailure ||
              result.kind === REJECTION_KIND.Internal);
          setRetrySuggestion(
            guided ? suggestAfterRejection(conflicts, choices, history.own ?? choices, history.rejected) : null,
          );
          setRejectionMessage(rejectionText(result, conflictsRef.current.length, guided));
          phaseRef.current = MODAL_PHASE.Rejected;
          setPhase(MODAL_PHASE.Rejected);
          break;
        }
      }
    };
    run.start((request) => applyResolutionsWithProgress(resolutions, request), {
      isCurrent,
      onFinished: (result) => {
        if (result !== undefined) {
          accept(result);
          return;
        }
        // A stale result is not a resolution rejection. Keep the choices and trial
        // intact; leave the user in control of abandoning the paused edit.
        history.available = false;
        rejectAsStale();
      },
    });
  }, [phase, conflicts, drafts, applyResolutionsWithProgress, pending, captureCurrent, noticeBeforeCommit, onCommitted, options.allowRetryAlternatives, run, held, rejectAsStale]);

  const acceptCommit = useCallback(() => {
    if (held === null) return;
    setHeld(null);
    if (held.isCurrent()) held.commit();
    else rejectAsStale();
  }, [held, rejectAsStale]);
  const reviseChoices = useCallback(() => { setHeld(null); }, []);

  const listVM = useMemo(() => buildConflictListVM(conflicts, drafts), [conflicts, drafts]);
  const suggestedChanges = useMemo((): ReadonlySet<string> => {
    const placed = placedSuggestion?.drafts ?? null;
    if (placedSuggestion === null || placed === null) return new Set();
    return new Set(placedSuggestion.changed.filter((id) => drafts.has(id) && drafts.get(id) === placed.get(id)));
  }, [placedSuggestion, drafts]);
  const unresolved = useMemo(
    () => unresolvedConflictIds(conflicts, drafts),
    [conflicts, drafts],
  );
  // Apply-enable mirror of the `apply` gate: only while resolving, and全件揃ったとき
  // (受け入れ基準 5). A committed / rejected modal is never re-applicable (教訓 5.2).
  const canApply =
    !busy && held === null && phase === MODAL_PHASE.Resolving &&
    conflicts.length > 0 &&
    allConflictsResolved(conflicts, drafts);

  return {
    phase,
    conflicts,
    trialState,
    drafts,
    listVM,
    unresolved,
    canApply,
    busy,
    progress,
    rejectionMessage,
    retrySuggestion,
    suggestedChanges,
    committed,
    commitNotice: held?.notice ?? null,
    choosePriority,
    apply,
    resetToResolving,
    chooseUntried,
    acceptCommit,
    reviseChoices,
    cancel,
  };
}
