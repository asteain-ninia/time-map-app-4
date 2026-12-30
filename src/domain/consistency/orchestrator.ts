// 編集を確定する手続き。決まった順に検査を呼び、どこかで断られるか重なりが見つかれば、
// そこで止まる。形や時刻の計算はせず、{@link ConsistencyPorts} に任せる。
//
// 1. 編集案を当てた試しの状態を作る
// 2. 時刻の検査
// 3. 編集の制約の検査
// 4. 末端地物の重なりの検出
// 5. 重なりがあれば、選ばれた残す側に合わせて削り、3 と 4 をやり直す
// 6. 確定の前の検査（{@link commitOrReject}）を通し、1 回で元に戻せる操作にする
//
// 重なりが無くなるまで、確定しない。

import { finishProcessSteps } from '../finish-steps';
import type { FeatureId } from '../ids';
import {
  MSG_CONSTRAINT_VIOLATION,
  MSG_CONVERGENCE_FAILED,
  MSG_INTERNAL_ERROR,
  timeRejectionMessage,
} from './messages';
import {
  PROCESS_STATUS,
  REJECTION_KIND,
  UNTRIMMABLE_CONFLICT_KIND,
  type ConsistencyPorts,
  type Conflict,
  type ConflictsPendingResult,
  type EditProposal,
  type ProcessProgress,
  type ProcessResult,
  type ProcessSteps,
  type SpatialCheckResult,
  type RejectedResult,
  type Resolution,
  type ResolutionRow,
  type UntrimmableConflict,
} from './types';

/**
 * 削って検出し直す回数の上限の既定値。削ることで新しい重なりができることがあるので繰り返し、
 * 超えたら断る。
 */
export const DEFAULT_MAX_CONVERGENCE_ROUNDS = 8;

export interface ProcessOptions {
  readonly maxRounds?: number;
}

function pending<S>(conflicts: readonly Conflict[], trialState: S): ConflictsPendingResult<S> {
  return {
    status: PROCESS_STATUS.ConflictsPending,
    conflicts,
    unresolvedConflictIds: conflicts.map((c) => c.id),
    trialState,
  };
}

function pendingWithUnresolved<S>(
  conflicts: readonly Conflict[],
  unresolvedConflictIds: readonly string[],
  trialState: S,
): ConflictsPendingResult<S> {
  return {
    status: PROCESS_STATUS.ConflictsPending,
    conflicts,
    unresolvedConflictIds,
    trialState,
  };
}

function reject(
  kind: RejectedResult['kind'],
  message: string,
  detail?: unknown,
): RejectedResult {
  return detail === undefined
    ? { status: PROCESS_STATUS.Rejected, kind, message }
    : { status: PROCESS_STATUS.Rejected, kind, message, detail };
}

type PipelineOutcome =
  | { readonly status: typeof PROCESS_STATUS.Rejected; readonly rejection: RejectedResult }
  | { readonly status: 'detected'; readonly conflicts: readonly Conflict[] };

/** 時刻の検査・制約の検査・重なりの検出を、この順に行う。どこかで断られれば、そこで止まる。 */
function* validatePipeline<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  trialState: S,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessSteps<PipelineOutcome> {
  yield { stage: 'time' };
  const time = ports.checkTime(current, proposal);
  if (!time.ok) {
    return {
      status: PROCESS_STATUS.Rejected,
      rejection: reject(
        REJECTION_KIND.TimeViolation,
        timeRejectionMessage(time.reason),
        time.reason,
      ),
    };
  }

  yield { stage: 'constraints' };
  const violations = ports.checkConstraints(trialState);
  if (violations.length > 0) {
    return {
      status: PROCESS_STATUS.Rejected,
      rejection: reject(
        REJECTION_KIND.ConstraintViolation,
        MSG_CONSTRAINT_VIOLATION,
        violations,
      ),
    };
  }

  const conflicts = yield* detectSteps(ports, trialState);
  return { status: 'detected', conflicts };
}

/**
 * 確定の直前の処理。後始末（{@link ConsistencyPorts.settleBeforeCommit}）をしてから
 * {@link ConsistencyPorts.checkBeforeCommit} を通し、違反があれば断る。確定する所はすべてここを
 * 通る。
 */
function* commitOrReject<S, Snapshot>(
  current: S,
  resolvedState: S,
  trialState: S,
  touched: readonly FeatureId[],
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessSteps<ProcessResult<S>> {
  yield { stage: 'final-check' };
  const finalState = ports.settleBeforeCommit === undefined
    ? resolvedState
    : yield* withProgress(ports.settleBeforeCommit(current, resolvedState), { stage: 'final-check' });
  // 後始末も検査も長いことがあるので、間で画面へ譲る。
  yield { stage: 'final-check' };
  const violations = ports.checkBeforeCommit?.(finalState, trialState) ?? [];
  if (violations.length > 0) {
    return reject(REJECTION_KIND.ConstraintViolation, MSG_CONSTRAINT_VIOLATION, violations);
  }
  yield { stage: 'command' };
  const command = ports.makeCommand(current, finalState, touched);
  return { status: PROCESS_STATUS.Committed, state: finalState, command };
}

/** 編集案と重なりの解決が触った、すべての地物。 */
function touchedFeatureIds<Snapshot>(
  proposal: EditProposal<Snapshot>,
  resolutions: readonly Resolution[],
): FeatureId[] {
  const set = new Set<FeatureId>();
  set.add(proposal.featureId);
  for (const r of resolutions) {
    set.add(r.priorityFeatureId);
    set.add(r.adjustFeatureId);
  }
  return [...set];
}

/** 検出器自身の区切りがあれば、その実際の進みを返す。 */
function* detectSteps<S, Snapshot>(ports: ConsistencyPorts<S, Snapshot>, state: S): ProcessSteps<SpatialCheckResult> {
  yield { stage: 'detect' };
  return ports.detectSpatialSteps === undefined
    ? ports.detectSpatial(state)
    : yield* ports.detectSpatialSteps(state);
}

/** `steps` を進め、区切りごとに `progress` を返す。 */
function* withProgress<T>(steps: Generator<void, T, void>, progress: ProcessProgress): ProcessSteps<T> {
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    yield progress;
  }
}

/**
 * 重なりを削る。削る処理に自分の区切りがあれば、区切りごとに進み `progress` を返す。`rows` は、
 * 同じ回に削る全部の行。
 */
function* trimSteps<S, Snapshot>(
  ports: ConsistencyPorts<S, Snapshot>,
  state: S,
  { conflict, resolution }: ResolutionRow,
  rows: readonly ResolutionRow[],
  progress: ProcessProgress,
): ProcessSteps<S | undefined> {
  if (ports.applyResolutionSteps === undefined) return ports.applyResolution(state, conflict, resolution, rows);
  return yield* withProgress(ports.applyResolutionSteps(state, conflict, resolution, rows), progress);
}

/**
 * 編集の確定を始める。重なりが無ければ確定し、あれば `conflicts-pending` を返して止まる。
 * `current` は変えない。
 */
export function startProcess<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessResult<S> {
  return finishProcessSteps(startProcessSteps(current, proposal, ports));
}

export function* startProcessSteps<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessSteps<ProcessResult<S>> {
  yield { stage: 'prepare' };
  const trialState = ports.applyProposal(current, proposal);

  const validated = yield* validatePipeline(current, proposal, trialState, ports);
  if (validated.status === PROCESS_STATUS.Rejected) return validated.rejection;

  const { conflicts } = validated;
  if (conflicts.length === 0) {
    return yield* commitOrReject(current, trialState, trialState, touchedFeatureIds(proposal, []), ports);
  }

  // 試しの状態も渡す。画面は、重なりの図をここから描く。
  return pending(conflicts, trialState);
}

/**
 * 選ばれた解決を当てて、確定を続ける。全部の重なりに解決が選ばれていなければ、残りを付けて
 * `conflicts-pending` を返す。削って新しい重なりができたら繰り返し、上限を超えたら断る。
 */
export function* applyResolutionSteps<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  resolutions: readonly Resolution[],
  ports: ConsistencyPorts<S, Snapshot>,
  options: ProcessOptions = {},
): ProcessSteps<ProcessResult<S>> {
  // 数でない値や無限を渡されても、必ず終わるようにする。
  const requested = options.maxRounds ?? DEFAULT_MAX_CONVERGENCE_ROUNDS;
  const maxRounds = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : DEFAULT_MAX_CONVERGENCE_ROUNDS;

  yield { stage: 'prepare' };
  const trialState = ports.applyProposal(current, proposal);
  const validated = yield* validatePipeline(current, proposal, trialState, ports);
  if (validated.status === PROCESS_STATUS.Rejected) return validated.rejection;

  let conflicts = validated.conflicts;
  if (conflicts.length === 0) {
    return yield* commitOrReject(current, trialState, trialState, touchedFeatureIds(proposal, []), ports);
  }

  // 解決を、対象の重なりの id で引けるようにする。
  const byConflict = indexResolutions(resolutions);

  const unresolved = conflicts.filter((c) => !isResolvedBy(c, byConflict.get(c.id)));
  if (unresolved.length > 0) {
    return pendingWithUnresolved(
      conflicts,
      unresolved.map((c) => c.id),
      trialState,
    );
  }

  let workState = trialState;
  const appliedResolutions: Resolution[] = [];

  for (let round = 0; round < maxRounds; round += 1) {
    // 並べ替えるのは、新しい年に形が変わる行があるときだけにする。どの行も 1 つの年の形だけなら、
    // どの順でも空白はできず、順を変えると共有になる角が変わるだけである。
    const trimOrder = conflicts.some((c) => (c.slices?.length ?? 1) > 1)
      ? orderByPriority(conflicts, (c) => byConflict.get(c.id)).order
      : conflicts;
    // 同じ回に削る全部の行。同じ地物を削る行はまとめて見る。別々に見ると、その地物が全部覆われる
    // 年を、一部ずつ削ってしまう。
    const rows: ResolutionRow[] = [];
    for (const conflict of trimOrder) {
      const resolution = byConflict.get(conflict.id);
      if (resolution === undefined) {
        // 上で全部に解決があると確かめたので、ここには来ない。
        return reject(REJECTION_KIND.Internal, MSG_INTERNAL_ERROR, { conflictId: conflict.id });
      }
      rows.push({ conflict, resolution });
    }
    for (let i = 0; i < rows.length; i += 1) {
      const progress = { stage: 'trim', round: round + 1, current: i + 1, total: rows.length } as const;
      yield progress;
      const { conflict, resolution } = rows[i]!;
      const next = yield* trimSteps(ports, workState, rows[i]!, rows, progress);
      if (next === undefined) {
        // 削った形が作れない。
        const detail: UntrimmableConflict = {
          kind: UNTRIMMABLE_CONFLICT_KIND,
          conflict,
          adjustFeatureId: resolution.adjustFeatureId,
        };
        return reject(REJECTION_KIND.ConstraintViolation, MSG_CONSTRAINT_VIOLATION, detail);
      }
      workState = next;
      appliedResolutions.push(resolution);
    }

    // 削った形が制約に反することもあるので、もう一度確かめる。
    yield { stage: 'constraints' };
    const residualViolations = ports.checkConstraints(workState);
    if (residualViolations.length > 0) {
      return reject(REJECTION_KIND.ConstraintViolation, MSG_CONSTRAINT_VIOLATION, residualViolations);
    }

    const residual = yield* detectSteps(ports, workState);
    if (residual.length === 0) {
      return yield* commitOrReject(current, workState, trialState, touchedFeatureIds(proposal, appliedResolutions), ports);
    }

    // 残った重なりに解決が選ばれていれば、もう一度削る。無ければ、選んでもらう。
    const stillUnresolved = residual.filter((c) => !isResolvedBy(c, byConflict.get(c.id)));
    if (stillUnresolved.length > 0) {
      // 削った後の状態を渡す。重なりの図に、削る前の形を出さないため。
      return pendingWithUnresolved(
        residual,
        stillUnresolved.map((c) => c.id),
        workState,
      );
    }
    conflicts = residual;
  }

  // 残ったのが座標の目盛りより細い重なりだけなら、確定する。丸めで残るので、削っても消えない。
  // 上限までは削る。編集でできた細い重なりは消えることが多く、残したまま確定すると、
  // 輪の検査で断られる組がある。
  if (conflicts.every((c) => c.belowGrid === true)) {
    return yield* commitOrReject(current, workState, trialState, touchedFeatureIds(proposal, appliedResolutions), ports);
  }
  return reject(REJECTION_KIND.ConvergenceFailure, MSG_CONVERGENCE_FAILED);
}

/**
 * 重なりの解決を当てる順。残す側の面が別の行で削られるなら、その行を先に当てる。先に当てないと、
 * 「B を残して A を削る」「C を残して B を削る」の 2 行で、A が削られる前の B の形で削られ、
 * C が先に無くなる年に、A でも B でもない所が残る。それ以外は、渡された順のままにする。
 *
 * 輪になっていて順が決まらなければ、残りの先頭から当てて `cyclic` を真にする。断るかどうかは
 * 呼び出し側が決める（編集の確定では断らず、読み込みの修復では断る）。
 */
export function orderByPriority<T>(
  rows: readonly T[],
  resolutionOf: (row: T) => Resolution | undefined,
): { readonly order: readonly T[]; readonly cyclic: boolean } {
  const pending = [...rows];
  const order: T[] = [];
  let cyclic = false;
  while (pending.length > 0) {
    const trimmed = new Set(pending.map((row) => resolutionOf(row)?.adjustFeatureId));
    const index = pending.findIndex((row) => {
      const priority = resolutionOf(row)?.priorityFeatureId;
      return priority === undefined || !trimmed.has(priority);
    });
    if (index < 0) cyclic = true;
    order.push(...pending.splice(Math.max(index, 0), 1));
  }
  return { order, cyclic };
}

function indexResolutions(
  resolutions: readonly Resolution[],
): Map<string, Resolution> {
  const map = new Map<string, Resolution>();
  for (const r of resolutions) map.set(r.conflictId, r);
  return map;
}

/** `resolution` が、この重なりの 2 つの地物についての解決か。 */
function isResolvedBy(conflict: Conflict, resolution: Resolution | undefined): boolean {
  if (resolution === undefined) return false;
  if (resolution.conflictId !== conflict.id) return false;
  const ids = new Set<FeatureId>([conflict.a.featureId, conflict.b.featureId]);
  if (resolution.priorityFeatureId === resolution.adjustFeatureId) return false;
  return ids.has(resolution.priorityFeatureId) && ids.has(resolution.adjustFeatureId);
}
