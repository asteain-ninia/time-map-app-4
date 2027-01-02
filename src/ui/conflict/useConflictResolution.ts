// 重なりの解決の画面の状態。選んだ残し方を持ち、適用・キャンセル・一覧の入れ替えを扱う。
// 形の計算と記録は、渡された関数が行う。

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
  type ConflictListVM,
} from './model';
import { REJECTION_TEXT } from './strings';
import { choicesKey, draftsOfChoices, nearestUntried, rowChoices, type RowChoice } from './retry-choices';
import { withReportHint } from '../strings';
import type { ProgressRequest } from '../shell/process-progress';
import { PROCESS_PROGRESS_STRINGS } from '../shell/strings';
import { useProcessRun } from '../shell/useProcessRun';

/**
 * 選んだ残し方をすべてまとめて適用し、再検証する関数。内部の状態 `S` は参照しない。結果は
 * `request.onFinished` へ 1 回だけ渡る。途中で画面へ処理を返すことがある。
 */
export type ApplyResolutionsWithProgress<S> = (
  resolutions: readonly Resolution[], request: ProgressRequest<S>,
) => void;

export const MODAL_PHASE = {
  /** 残す側を選んでいる。 */
  Resolving: 'resolving',
  /** 断られた。理由を出している。 */
  Rejected: 'rejected',
  /** 確定した。画面を閉じてよい。 */
  Committed: 'committed',
} as const;

export type ModalPhase = (typeof MODAL_PHASE)[keyof typeof MODAL_PHASE];

export interface ConflictResolutionState<S> {
  readonly phase: ModalPhase;
  /** 今の重なりの一覧。 */
  readonly conflicts: readonly Conflict[];
  /** 現在の重なりを見つけた時点の、途中の状態。小さい地図はここから形を取り出す。 */
  readonly trialState: S;
  readonly drafts: ResolutionDrafts;
  /** 一覧の中身。 */
  readonly listVM: ConflictListVM;
  /** ［適用］を押せるか。重なりがあり、全部選んだときだけ。 */
  readonly canApply: boolean;
  readonly busy: boolean;
  readonly progress: ProcessProgress | null;
  /** 断られた理由（`phase === Rejected` のとき）。 */
  readonly rejectionMessage: string | null;
  /** 断られた後に次に試す案。断られた選び方を記録しない場面（修復・行が変わった後など）は null。 */
  readonly retrySuggestion: RetrySuggestion | null;
  /** ［まだ試していない選び方を表示］で、利用者の選び方から変わった行（重なりの id）。 */
  readonly suggestedChanges: ReadonlySet<string>;
  /**
   * 記録する前に見せる文（{@link UseConflictResolutionOptions.noticeBeforeCommit}）。無ければ
   * null。
   */
  readonly commitNotice: readonly string[] | null;
}

/** 断られた後の次の手。 */
export interface RetrySuggestion {
  /**
   * まだ拒否されていない残し方のうち、利用者の選択から変更する行がいちばん少ないもの。すべて
   * 拒否されていれば null。
   */
  readonly drafts: ResolutionDrafts | null;
  /** `drafts` が、利用者の選び方から変える行（重なりの id。行の順）。 */
  readonly changed: readonly string[];
}

export interface ConflictResolutionActions {
  /** 残す側を選ぶ。 */
  choosePriority(conflictId: string, priorityFeatureId: FeatureId): void;
  /** 選んだ残し方を全部使う（`canApply` のときだけ）。 */
  apply(): void;
  /** 断られた後、選び直しに戻る。重なりの一覧は残し、`onCancel` は呼ばない。 */
  resetToResolving(): void;
  /** 未試行案を選択欄に置くのみ。確定は利用者の［適用］で行う。 */
  chooseUntried(): void;
  /** `commitNotice` を見て確定する（止めていた結果を渡す）。 */
  acceptCommit(): void;
  /** `commitNotice` を見て選び直す。何も渡さず、選んだ残し方は残る。 */
  reviseChoices(): void;
  /** キャンセルする。選んだ内容を捨て、記録は変えない。 */
  cancel(): void;
}

export type UseConflictResolution<S> = ConflictResolutionState<S> &
  ConflictResolutionActions;

export interface UseConflictResolutionOptions<S> {
  /** この画面を開いた、確定の結果。 */
  readonly pending: ConflictsPendingResult<S>;
  readonly initialDrafts?: ResolutionDrafts | undefined;
  /** 読み込み時の修復は、選ぶ規則が異なるので探索に含めない。 */
  readonly allowRetryAlternatives?: boolean | undefined;
  /** 選んだ残し方を使い、もう一度調べる関数。 */
  readonly applyResolutionsWithProgress: ApplyResolutionsWithProgress<S>;
  /** 適用を押した時点で基準を捕捉する関数。返された判定が偽なら結果を渡さない。 */
  readonly captureCurrent?: (() => () => boolean) | undefined;
  /** 記録する前に見せる文（無ければ空）。あれば、`acceptCommit` まで `onCommitted` を呼ばない。 */
  readonly noticeBeforeCommit?: ((result: ProcessResult<S>) => readonly string[]) | undefined;
  /** キャンセルした。 */
  readonly onCancel?: (() => void) | undefined;
  /**
   * 確定した。`answered` は、利用者が答えた全部の組（最初に出た順）。`pending.conflicts` には
   * 1 回目の組しか無い。
   */
  readonly onCommitted?: ((result: ProcessResult<S>, answered: readonly Conflict[]) => void) | undefined;
}

/**
 * 拒否されたときの文言を返す。形が作れないときは、地物の名前を含める。`guided` なら、次に取る手順を
 * 別の文で示すため、何が起きたかだけを記す。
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
 * 断られた残し方 `choices` を `rejected` に足し、次の案を返す。基準は、利用者が自分で選んだ残し
 * 方 `own`（理由は `retry-choices.ts`）。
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
 * 重なりの解決の状態を持つ。適用の結果は次のとおり。
 * - `committed`: 画面を閉じ、1 回分として記録する。
 * - `conflicts-pending`: 新しい一覧に替える。残っている重なりの選択は残す。
 * - `rejected`: 選んだ内容を捨て、理由を出す。
 */
export function useConflictResolution<S>(
  options: UseConflictResolutionOptions<S>,
): UseConflictResolution<S> {
  const { pending, applyResolutionsWithProgress, captureCurrent, noticeBeforeCommit, onCancel, onCommitted } = options;

  const [phase, setPhase] = useState<ModalPhase>(MODAL_PHASE.Resolving);
  const [conflicts, setConflicts] = useState<readonly Conflict[]>(pending.conflicts);
  // 新しい重なりが出るたびに替える。替えないと、小さい地図に削る前の形が出る。
  const [trialState, setTrialState] = useState<S>(pending.trialState);
  const [drafts, setDrafts] = useState<ResolutionDrafts>(() => options.initialDrafts ?? EMPTY_DRAFTS);
  const [rejectionMessage, setRejectionMessage] = useState<string | null>(null);
  const [retrySuggestion, setRetrySuggestion] = useState<ConflictResolutionState<S>['retrySuggestion']>(null);
  // 試した選択は下書きとは別の観測。最初の行だけが続き、同じ書類・提案である場合に限る。
  const retryHistory = useRef<{
    readonly pending: ConflictsPendingResult<S>;
    /** 断られた残し方（`choicesKey`）。 */
    readonly rejected: Set<string>;
    readonly isCurrent: () => boolean;
    available: boolean;
    /** 利用者が自分で選んで［適用］した、いちばん新しい残し方。案の基準。 */
    own: readonly RowChoice[] | null;
    /** 案を置いてから、利用者が選び直していないか。そのまま［適用］されたら、`own` は変えない。 */
    suggestionPlaced: boolean;
  } | null>(null);
  // 残す地物を選んで［適用］した組（id ごとに最初に出た行。同じ一時停止中の確定の間だけ保持する）。
  const answered = useRef<{ readonly pending: ConflictsPendingResult<S>; readonly rows: Map<string, Conflict> } | null>(null);
  // 置いた案。行の印は、案のとおりに選ばれている間だけ出す。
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
      // 断られた後に［選択し直す］を押さず選び直したら、その時点で選び直しに戻る。
      // 戻さないと、全部の行を選んでも断られた状態のまま［適用］が押せない（B1537）。
      if (phaseRef.current === MODAL_PHASE.Rejected) {
        setRejectionMessage(null);
        setRetrySuggestion(null);
        phaseRef.current = MODAL_PHASE.Resolving;
        setPhase(MODAL_PHASE.Resolving);
      }
      setDrafts((d) => setDraftPriority(d, conflictId, priorityFeatureId));
      // 利用者が 1 行でも選び直したら、次の［適用］は利用者の選び方として扱う。
      if (retryHistory.current !== null) retryHistory.current.suggestionPlaced = false;
    },
    [run],
  );

  const cancel = useCallback(() => {
    // 確定した後は取り消せない。両方が届くと、確定した編集を捨ててしまう。
    if (phaseRef.current === MODAL_PHASE.Committed) return;
    // 適用が進んでいる間もやめられる。遅れて届いた結果は受け取らない。
    run.cancel();
    setHeld(null);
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
    // 断られたときだけ、選び直しに戻る。選んだ内容は、断られたときに捨ててある。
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

  /** 計算している間や確認に答える間に、一時停止していた編集の前提が変わった。 */
  const rejectAsStale = useCallback((): void => {
    setRetrySuggestion(null);
    setRejectionMessage(PROCESS_PROGRESS_STRINGS.staleResolve);
    phaseRef.current = MODAL_PHASE.Rejected;
    setPhase(MODAL_PHASE.Rejected);
  }, []);

  const apply = useCallback(() => {
    // 選んでいる最中で、全部選んだときだけ進む。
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
      phaseRef.current = MODAL_PHASE.Committed;
      setPhase(MODAL_PHASE.Committed);
      answered.current = null;
      onCommitted?.(result, [...answeredRows.values()]);
    };
    const isCurrent = (): boolean => pendingRef.current === pending && (capturedCurrent?.() ?? true);
    const accept = (result: ProcessResult<S>): void => {
      // 結果が出たら、案が変えた行の印を消す（断られたら、次の案が変える行を示し直す）。
      setPlacedSuggestion(null);
      switch (result.status) {
        case PROCESS_STATUS.Committed: {
          const notice = noticeBeforeCommit?.(result) ?? [];
          if (notice.length === 0) commit(result);
          else setHeld({ notice, isCurrent, commit: () => { commit(result); } });
          break;
        }
        case PROCESS_STATUS.ConflictsPending:
          // 途中で新しい行が出たら、最初の行だけの組とはみなせない。
          history.available = false;
          setRetrySuggestion(null);
          // 残っている重なりの選択は維持し、新しい重なりだけを選択させる。呼び出し側も、
          // 回をまたいで選択を保持している
          // （consistency-binding.createAccumulatingApplyWithProgress）。
          conflictsRef.current = result.conflicts;
          setConflicts(result.conflicts);
          // 小さい地図も、削った後の形にする。
          setTrialState(result.trialState);
          setDrafts((d) => pruneDrafts(d, result.conflicts));
          setRejectionMessage(null);
          setPhase(MODAL_PHASE.Resolving);
          break;
        case PROCESS_STATUS.Rejected: {
          // 断られた選び方のまま、もう一度［適用］できないようにする。
          setDrafts(EMPTY_DRAFTS);
          // 時間切れや古い結果は「断られた」に含めない。内部エラーは含める。含めないと、同じ選択を
          // 再び案に出してしまう。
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
        // 古い結果なので、選んだ内容は残す。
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
    canApply,
    busy,
    progress,
    rejectionMessage,
    retrySuggestion,
    suggestedChanges,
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
