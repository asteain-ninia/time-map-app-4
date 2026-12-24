// U13 — the consistency-maintenance orchestrator (FR-61 fixed-order pipeline).
//
// This module is the調停役: it calls the right dependency port, in the right
// order, with the right input, and stops the moment a step rejects or finds
// conflicts (early return). It implements NO geometry / time / spatial
// algorithm itself — every domain decision is delegated to a port (spec §目的).
//
// Fixed order (FR-61, never reordered; pinned by 受け入れ基準1):
//   1. edit-proposal assembly (the caller hands one EditProposal; the trial
//      result state is built via applyProposal),
//   2. temporal-consistency check (U09 port) — early return on failure,
//   3. spatial-overlap detection (U10 port),
//   4. conflict resolution (collect policies → U06 difference per port),
//   5. apply + single-undo-unit commit (U12 port).
//
// 確定の前の関門（{@link commitOrReject}）: 確定する形にだけ掛ける検査（ports.checkBeforeCommit）は、
// 確定する 3 か所すべてがここを通る。重なりの解決の選び方によって素通りする経路を作らない。
//
// Purity (技術方針 R9 / 教訓5.22): every function here is pure — same input
// yields same output, no shared-state mutation before commit, no I/O, no clock.
// The trial states it threads are produced by the ports' pure applyProposal /
// applyResolution. Nothing is committed until every conflict is resolved AND a
// re-detection over the adjusted state finds zero residual conflicts.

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
  type UntrimmableConflict,
} from './types';

/**
 * Default cap on the resolution→re-detection loop (spec §収束の上限). A
 * difference adjustment can introduce a new overlap, so re-detection repeats;
 * exceeding this many rounds without reaching zero residual conflicts is a
 * convergence failure (受け入れ基準7), not an infinite loop.
 */
export const DEFAULT_MAX_CONVERGENCE_ROUNDS = 8;

export interface ProcessOptions {
  /** Override the convergence round cap (≥1). */
  readonly maxRounds?: number;
}

// --- result constructors (factories, never bare literals — 教訓5.19) --------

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

// --- shared pre-commit validation (steps 2 + 3; 教訓5.26) -------------------

/**
 * Run the mandatory pre-commit checks over a trial result state, in fixed order
 * (FR-61): U09 temporal → editing-constraints → U10 spatial. Returns either a
 * rejection, or the detected conflict list (empty ⇒ clean). This is the SINGLE
 * place the order is encoded, so `startProcess` and the re-detection loop share
 * it and can never diverge (教訓5.26: same service, same order, before commit).
 */
type PipelineOutcome =
  | { readonly status: typeof PROCESS_STATUS.Rejected; readonly rejection: RejectedResult }
  | { readonly status: 'detected'; readonly conflicts: readonly Conflict[] };

function* validatePipeline<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  trialState: S,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessSteps<PipelineOutcome> {
  yield { stage: 'time' };
  // Step 2 — temporal consistency (U09). Early return on failure: spatial
  // detection must NOT run when time validation rejects (受け入れ基準1).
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

  // Editing-constraint re-validation before commit (教訓5.26, 受け入れ基準5):
  // self-intersection / whole overlap / hierarchy break / forbidden conditions.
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

  // Step 3 — spatial overlap detection (U10) over the trial result state.
  const conflicts = yield* detectSteps(ports, trialState);
  return { status: 'detected', conflicts };
}

/**
 * 確定の最後の関門: 後始末（{@link ConsistencyPorts.settleBeforeCommit}）を済ませた形に
 * {@link ConsistencyPorts.checkBeforeCommit} を掛け、
 * 違反があれば断る（記録しない）。通れば 1 つの取り消し単位にして返す。確定はかならずこれを通る。
 */
function* commitOrReject<S, Snapshot>(
  current: S,
  resolvedState: S,
  trialState: S,
  touched: readonly FeatureId[],
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessSteps<ProcessResult<S>> {
  yield { stage: 'final-check' };
  const finalState = ports.settleBeforeCommit?.(current, resolvedState) ?? resolvedState;
  const violations = ports.checkBeforeCommit?.(finalState, trialState) ?? [];
  if (violations.length > 0) {
    return reject(REJECTION_KIND.ConstraintViolation, MSG_CONSTRAINT_VIOLATION, violations);
  }
  yield { stage: 'command' };
  const command = ports.makeCommand(current, finalState, touched);
  return { status: PROCESS_STATUS.Committed, state: finalState, command };
}

/** Collect every feature id the proposal + resolutions touched (for U12 notify). */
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

/** 削り自身の区切りがあれば、区切りごとに今の行の進み `progress` を返す。 */
function* trimSteps<S, Snapshot>(
  ports: ConsistencyPorts<S, Snapshot>,
  state: S,
  conflict: Conflict,
  resolution: Resolution,
  progress: ProcessProgress,
): ProcessSteps<S | undefined> {
  if (ports.applyResolutionSteps === undefined) return ports.applyResolution(state, conflict, resolution);
  const steps = ports.applyResolutionSteps(state, conflict, resolution);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
    yield progress;
  }
}

/** 同期の呼び手も、同じ段の列を最後まで走らせる。 */
export function finishProcessSteps<T>(steps: Generator<unknown, T, void>): T {
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

// --- public API: step entry points (spec §公開する主関数) -------------------

/**
 * Start the process for an added / edited anchor (spec §公開する主関数 1):
 * build the trial result state, run U09 → constraints → U10 in fixed order, and
 * commit immediately when there is no conflict, else return `conflicts-pending`.
 *
 * Pure: returns a {@link ProcessResult}; nothing is recorded and `current` is
 * never mutated (教訓5.22). Commit happens only through `ports.makeCommand`.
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
  // Step 1 — assemble the trial result state from the (indivisible) proposal.
  const trialState = ports.applyProposal(current, proposal);

  const validated = yield* validatePipeline(current, proposal, trialState, ports);
  if (validated.status === PROCESS_STATUS.Rejected) return validated.rejection;

  const { conflicts } = validated;
  if (conflicts.length === 0) {
    // No conflict: commit the proposal as one undo unit (FR-73 / FR-94).
    return yield* commitOrReject(current, trialState, trialState, touchedFeatureIds(proposal, []), ports);
  }

  // Conflicts found: pause confirmation, surface the full structured list +
  // the trial state they were detected against (the UI preview reads geometry
  // from here, never the committed root — 教訓 5.6 / 5.29).
  return pending(conflicts, trialState);
}

/**
 * Apply resolution policies and re-evaluate (spec §公開する主関数 2). Only when
 * EVERY current conflict has a policy does the orchestrator proceed to apply the
 * U06 differences, re-detect, and (on zero residual conflicts) commit as a
 * single undo unit. A partly-specified policy set returns `conflicts-pending`
 * with the still-unresolved ids (受け入れ基準4: 部分確定の禁止). A difference
 * that introduces new overlaps loops up to the round cap, then rejects with a
 * convergence failure (受け入れ基準7).
 */
export function applyResolutions<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  resolutions: readonly Resolution[],
  ports: ConsistencyPorts<S, Snapshot>,
  options: ProcessOptions = {},
): ProcessResult<S> {
  return finishProcessSteps(applyResolutionSteps(current, proposal, resolutions, ports, options));
}

export function* applyResolutionSteps<S, Snapshot>(
  current: S,
  proposal: EditProposal<Snapshot>,
  resolutions: readonly Resolution[],
  ports: ConsistencyPorts<S, Snapshot>,
  options: ProcessOptions = {},
): ProcessSteps<ProcessResult<S>> {
  // Stopping property (spec §収束の上限): the cap MUST be a finite positive
  // integer or the for-loop below loses its bound. A caller passing Infinity /
  // NaN (e.g. an "unbounded" intent) would defeat termination — clamp those to
  // the default cap rather than spin forever (受け入れ基準7 / 教訓 5.22).
  const requested = options.maxRounds ?? DEFAULT_MAX_CONVERGENCE_ROUNDS;
  const maxRounds = Number.isFinite(requested)
    ? Math.max(1, Math.floor(requested))
    : DEFAULT_MAX_CONVERGENCE_ROUNDS;

  // Re-run the fixed-order pipeline first (FR-61: 確定前に必ず U09 → U10 を通す,
  // even from a direct call / undo-redo path — 教訓5.26).
  yield { stage: 'prepare' };
  const trialState = ports.applyProposal(current, proposal);
  const validated = yield* validatePipeline(current, proposal, trialState, ports);
  if (validated.status === PROCESS_STATUS.Rejected) return validated.rejection;

  let conflicts = validated.conflicts;
  if (conflicts.length === 0) {
    // Nothing to resolve — commit the proposal alone (consistent with start).
    return yield* commitOrReject(current, trialState, trialState, touchedFeatureIds(proposal, []), ports);
  }

  // Index resolutions by their target conflict id. A resolution only counts
  // when it matches a CURRENT conflict and names that conflict's two features.
  const byConflict = indexResolutions(resolutions);

  // Step 4 (全競合解決の強制, 受け入れ基準4): every current conflict must have a
  // valid policy. Decide by length / membership, never a falsy short-circuit
  // (教訓5.18).
  const unresolved = conflicts.filter((c) => !isResolvedBy(c, byConflict.get(c.id)));
  if (unresolved.length > 0) {
    // No difference applied yet — the preview state is the proposal trial state.
    return pendingWithUnresolved(
      conflicts,
      unresolved.map((c) => c.id),
      trialState,
    );
  }

  // All conflicts have a policy. Apply each difference over the trial state, then
  // re-detect; repeat until residual conflicts are zero or the cap is hit.
  let workState = trialState;
  const appliedResolutions: Resolution[] = [];

  for (let round = 0; round < maxRounds; round += 1) {
    // 順を直すのは、後の年に形の変わる行があるときだけ。どの行も 1 つの年の形だけなら、先に当てた行で削られた所は
    // その相手の土地なので、どの順でも空かない（順を変えると、溶接で共有になる角が変わるだけ）。
    const trimOrder = conflicts.some((c) => (c.slices?.length ?? 1) > 1)
      ? orderByPriority(conflicts, (c) => byConflict.get(c.id)).order
      : conflicts;
    for (let i = 0; i < trimOrder.length; i += 1) {
      const progress = { stage: 'trim', round: round + 1, current: i + 1, total: trimOrder.length } as const;
      yield progress;
      const conflict = trimOrder[i]!;
      const resolution = byConflict.get(conflict.id);
      if (resolution === undefined) {
        // Unreachable: we verified every conflict is resolved above. Treat a
        // missing policy here as an internal inconsistency rather than committing.
        return reject(REJECTION_KIND.Internal, MSG_INTERNAL_ERROR, { conflictId: conflict.id });
      }
      const next = yield* trimSteps(ports, workState, conflict, resolution, progress);
      if (next === undefined) {
        // U06 rejected the difference (degenerate shape): refuse, never commit a
        // broken result (教訓5.22 + R2 defense).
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

    // Editing-constraint re-validation over the ADJUSTED state (FR-61 / 教訓5.26):
    // a U06 difference can produce a constraint-invalid shape (e.g. a degenerate
    // ring) that carries zero spatial overlap. Re-running checkConstraints here —
    // the SAME order as the pre-commit pipeline — stops such a state committing
    // (受け入れ基準5: 確定前に必ず制約再検証).
    yield { stage: 'constraints' };
    const residualViolations = ports.checkConstraints(workState);
    if (residualViolations.length > 0) {
      return reject(REJECTION_KIND.ConstraintViolation, MSG_CONSTRAINT_VIOLATION, residualViolations);
    }

    // Step 3 again — re-detect over the adjusted state (FR-61 order preserved).
    const residual = yield* detectSteps(ports, workState);
    if (residual.length === 0) {
      // Step 5 — commit edit + all adjustments as ONE indivisible undo unit.
      return yield* commitOrReject(current, workState, trialState, touchedFeatureIds(proposal, appliedResolutions), ports);
    }

    // New / residual conflicts. If they are all still covered by existing
    // policies we loop again (the next round re-applies differences over the
    // newly-adjusted state); otherwise surface them for fresh policies.
    const stillUnresolved = residual.filter((c) => !isResolvedBy(c, byConflict.get(c.id)));
    if (stillUnresolved.length > 0) {
      // The differences for THIS round are already applied to workState, so the
      // preview reflects the current trial geometry (trimmed shapes), not the
      // stale pre-resolution shapes (the re-conflict stale-minimap fix).
      return pendingWithUnresolved(
        residual,
        stillUnresolved.map((c) => c.id),
        workState,
      );
    }
    conflicts = residual;
  }

  // 上限まで削って残ったのが座標の目盛りより細い重なり（`Conflict.belowGrid`）だけなら、確定する（B457 の残り）。
  // 座標は目盛りより細かく表せないので、その重なりは削っても丸めで残る。読み込みの検査も、この重なりを挙げない。
  // 上限までは、太い重なりと同じに聞き、削る（編集が作った細い重なりは、削れば消える形が多い。消さずに確定すると
  // 輪の形の関門に落ちる組がある）。
  if (conflicts.every((c) => c.belowGrid === true)) {
    return yield* commitOrReject(current, workState, trialState, touchedFeatureIds(proposal, appliedResolutions), ports);
  }
  // Cap reached without converging (受け入れ基準7).
  return reject(REJECTION_KIND.ConvergenceFailure, MSG_CONVERGENCE_FAILED);
}

// --- helpers ----------------------------------------------------------------

/**
 * 重なりの解決を当てる順（B481）。残す側の面が、別の行でまだ削られるなら、その行を先に当てる。先に当てないと、
 * 「B を残して A を削る」「C を残して B を削る」の 2 行で A が削られる前の B の形で削られ、C が B より早く
 * 居なくなる・小さくなる年に、A と B のどちらの土地でもない所が残る。それ以外の行は渡された順のまま。
 * 優先が輪になる（どの行の残す側も別の行で削られる）ときは、残りの先頭から当てて順を進め、`cyclic` を真にする。
 * 断るかどうかは呼ぶ側が決める（編集の確定は断らず、読み込みの修復は断る）。純粋。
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

/**
 * A conflict is resolved by `resolution` only when the resolution targets this
 * conflict id AND its priority / adjust features are exactly the conflict's two
 * participants (in either assignment). A mismatched policy does NOT count as
 * resolved (it cannot be applied meaningfully).
 */
function isResolvedBy(conflict: Conflict, resolution: Resolution | undefined): boolean {
  if (resolution === undefined) return false;
  if (resolution.conflictId !== conflict.id) return false;
  const ids = new Set<FeatureId>([conflict.a.featureId, conflict.b.featureId]);
  if (resolution.priorityFeatureId === resolution.adjustFeatureId) return false;
  return ids.has(resolution.priorityFeatureId) && ids.has(resolution.adjustFeatureId);
}
