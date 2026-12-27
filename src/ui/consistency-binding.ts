// U44 — the LIVE U13 binding (was a type骨格; now the real adapter).
//
// WHY THIS FILE EXISTS (integration-lens honesty, 教訓 5.33):
// The composition root (App.tsx) hands each edit tool a `startProcess` closure.
// Binding the LIVE U13 orchestrator is NOT a「契約越し1行差し替え」: it requires a
// full `ConsistencyPorts<DomainRoot, Snapshot>` adapter that binds U09 (time) /
// U10 (spatial) / U06 (difference) / U12 (single-undo) over the LIVE domain root,
// plus an `applyProposal` that materialises an edit snapshot into that root. The
// snapshot→history domain op is U44's pure {@link applyAddProposal} /
// {@link applySplitProposal} (src/domain/editing/apply-*-proposal.ts); this module
// is the thin UI adapter that wires those + the four dependency ports so the
// orchestrator's fixed-order pipeline runs over the live project.
//
// The binding READS the current root via getRoot at process-start (not a stale
// capture) and RETURNS a ProcessResult — it never writes the store itself
// (教訓 5.6 / 5.22). The controller's onCommitted performs the single store write.

import {
  startProcess as orchestratorStart,
  startProcessSteps,
  applyResolutionSteps,
  type ProcessSteps,
  PROCESS_STATUS,
  REJECTION_KIND,
  conflictIdFor,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
  type Resolution,
  type TimeCheckResult,
} from '../domain/consistency/index';
import { asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { lazyMint } from '../domain/promotion/materialize-over-time';
import type { VertexRemap } from '../domain/shared-vertex';
import { dissolvedStayAt, keptFrom, type CornerStay, type DissolvedStay } from '../domain/affiliation/dissolved-direct-domain';
import { settleVacatedAggregates } from '../domain/affiliation/vacated-aggregates';
import type { AddSnapshot } from '../domain/add/index';
import type { SplitEditProposal } from '../domain/knife/index';
import type { DrillEditProposal } from '../domain/drill/index';
import type { MergeProposal } from '../domain/merge/index';
import type { FeatureSnapshot } from '../domain/editing/index';
import { referencedVertexIds } from '../domain/feature';
import { applyByMovePeriod, applyEditProposal, editStayOf } from '../domain/editing/apply-proposal';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { alignPoleCorners } from '../domain/editing/align-pole-corners';
import { applyAnchorEdit, type AnchorEditSnapshot } from '../domain/editing/apply-anchor-edit';
import { citedAnywhere, followHoldersByYear, newlyCited, shareResolvedCorners, vertexIdsAtSpots } from '../domain/editing/connect-new-borders';
import { followRenumbered } from '../domain/editing/follow-renumbered';
import { joinPlacedCorners } from '../domain/editing/join-placed-corners';
import { existsDuring, newlyPlacedVertices, shareOnBorders } from '../domain/editing/share-on-borders';
import { applyDrillProposal, applySplitProposal } from '../domain/editing/apply-carve-proposal';
import { applyMergeProposal } from '../domain/editing/apply-merge-proposal';
import {
  applyAffiliationProposal,
  type AffiliationSnapshot,
} from '../domain/editing/apply-affiliation-proposal';
import { refuseUnsettledParent, settleParentAfterAdd, settleParentAfterResolution } from '../domain/editing/settle-after-add';
import { compare as compareTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { validate as validateTimePoint } from '../domain/time/validate';
import { FEATURE_KIND } from '../domain/feature';
import { featureByIdAt, featureExistsAt } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { createTerminalShapeCache, type TerminalShapeCache } from '../domain/spatial/index';
import {
  EDIT_OPERATION,
  editRejectionMessage,
  FEATURE_ABSENT_AT_TIME,
  gateViolation,
  RING_BREAK,
  resolutionRejectionMessage,
  bornRingLongEdgeViolations,
  ringHierarchyViolationsIntroduced,
  editedShapeViolationsIntroduced,
  longEdgeViolationsIntroduced,
  ringShapeViolationsIntroduced,
  tagRejectionOperation,
  unalignedPoleViolations,
  vertexRevisitViolationsIntroduced,
  type EditOperation,
  type LongEdgeHints,
} from './ring-hierarchy-gate';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';
import { labelledMakeCommand } from './consistency-command';
import { type SpatialDetectorFor, introducedOverlapsDetector } from './consistency-overlap-detector';
import { applyResolutionAt, type StopOf } from './consistency-resolution';
import { FollowedRingChecks } from './followed-ring-checks';
import { vertexDivergencesIntroduced } from './vertex-divergence-gate';
import { rejectionOfThrow } from './rejection-of-throw';
import { sameShapes } from './same-records';
import { worldCirclingViolationsIntroduced } from './world-circling-gate';
import { runProcessSteps, type ProgressRequest } from './shell/process-progress';

export { rejectionOfThrow } from './rejection-of-throw';

/** The per-tool live binding the composition root injects as `startProcess`. */
export interface LiveConsistencyBinding<Snapshot> {
  readonly ports: ConsistencyPorts<DomainRoot, Snapshot>;
  readonly startProcess: (proposal: EditProposal<Snapshot>) => ProcessResult<DomainRoot>;
  readonly startProcessWithProgress: (proposal: EditProposal<Snapshot>, request: ProgressRequest<DomainRoot>) => void;
  /**
   * Build the U35 apply adapter for ONE paused proposal (FR-62 / 受け入れ基準 5).
   * The conflict-resolution modal collects policies and calls the returned closure
   * ONCE with all of them; it re-runs U13's fixed-order pipeline + U06 differences
   * over the LIVE root, bound to the SAME per-process ports `startProcess` uses
   * (detectSpatial / applyResolution rebound to the proposal time), so the public
   * no-op ports are never exercised. The {@link ProcessResult} goes to
   * `request.onFinished`; it never writes the store (the modal's onCommitted owns
   * the single write).
   */
  readonly applyResolutionsWithProgressFor: (
    proposal: EditProposal<Snapshot>,
  ) => (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void;
}

export type CreateLiveAddBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<AddSnapshot>;

export type CreateLiveKnifeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<SplitEditProposal>;

export type CreateLiveDrillBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<DrillEditProposal>;

export type CreateLiveEditBinding = (
  access: DomainRootAccess,
  /**
   * 状態行に出す操作名の内部値（{@link UI_COMMAND_LABEL} の値）。省略すると
   * 「素性の変更」。素性欄の保存は行き先（上書き / 新設）で意味が変わるので、
   * 呼び出し側が使い分ける（増分 2 / 設計書 §H.5）。
   */
  label?: string,
) => LiveConsistencyBinding<FeatureSnapshot>;

/**
 * 形を変える編集の束ね（{@link createLiveShapeEditBinding}）。**操作名は省略できない**（B138）。
 * 省略できた頃は、頂点の移動・面の移動・辺からの頂点の追加・頂点の削除が既定の「素性の変更」に
 * 落ち、確定と取り消しの文が何をしたかを言わなかった。形を変える編集は素性の変更ではない。
 */
export type CreateLiveShapeEditBinding = (
  access: DomainRootAccess,
  label: UiCommandLabel,
  /**
   * 輪郭を作り替える確定か（穴・飛び地の追加と削除、一周の輪郭の変換と反転）。真なら、確定の断りを追加・分割と同じ「この形を確定しませんでした
   * （「○○」の△年の形）…」にする。吸着した頂点は、より新しい年に吸着先と同じ位置になるので、表示中の年には正しい輪が
   * より新しい年で壊れることがあり、どの年の形かを言わないと修正できない（B671）。
   */
  createRefusal?: boolean,
  /**
   * 置いた頂点を隣の境にも入れるか（既定は真。B198）。輪郭の変換と土地の側の入れ替えは、利用者でなくアプリが頂点を
   * 足すので偽。
   */
  sharesOnBorders?: boolean,
) => LiveConsistencyBinding<FeatureSnapshot>;

export type CreateLiveMergeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<MergeProposal>;

export type CreateLiveAffiliationBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<AffiliationSnapshot>;

// --- shared port implementations (U09 / U10 / U06 / U12) --------------------

/**
 * Run the orchestrator over the live ports, converting an UNEXPECTED port throw
 * into a typed `Rejected`/internal-error {@link ProcessResult} (教訓 5.26 / 5.22).
 *
 * WHY (error-path honesty, integration-lens): the U13 orchestrator is pure and
 * does NOT wrap its ports in try/catch — by contract a port returns a value, it
 * never throws (types.ts §Dependency ports). U44's `applyProposal` adapter
 * (apply-proposal.ts / apply-*-proposal.ts) is the one place that can still THROW on a degenerate
 * domain root (a split inheritor that is absent / not a leaf / missing from its
 * effective snapshot — only reachable from stale or repaired data, never from a
 * clean knife assembly). If that throw escaped `startProcess` it would unwind
 * through the controller's `save` (useAddTool.ts) BEFORE the discriminated-result
 * switch, so NO Japanese rejection would show and the transient session/draft
 * would not be cleaned up. We pin the contract here at the live seam: any
 * unexpected throw becomes the documented internal-error rejection the UI already
 * handles, carrying the original error as machine-readable `detail`.
 */
export function runGuarded<S, Snapshot>(
  root: S,
  proposal: EditProposal<Snapshot>,
  ports: ConsistencyPorts<S, Snapshot>,
): ProcessResult<S> {
  const refusal = processGate?.() ?? null;
  if (refusal !== null) {
    return { status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: refusal };
  }
  try {
    return orchestratorStart(root, proposal, ports);
  } catch (error) {
    return rejectionOfThrow(error);
  }
}

/**
 * 全部の束ねが確定の手続きへ入る前に通す関門。断るなら理由の文を返す。読み込みの間の編集を断るのに使う
 * （`docs/現状.md` の B120 の直し）。**断りを「手続きが断った」として返す**ので、道具は普段の断りと同じ扱いで
 * 下書きを持ったまま文を出す。確定まで進ませて `App.recordCommand` で断ると、道具は通ったつもりで下書きを捨てる。
 * 束ねは道具ごとに作られて合成ルートの外にもあるので、渡し漏れが起きないようにここへ 1 つだけ置く。
 * 戻り値は取り外す関数。
 */
let processGate: (() => string | null) | null = null;
export function setConsistencyProcessGate(gate: () => string | null): () => void {
  processGate = gate;
  return () => {
    if (processGate === gate) processGate = null;
  };
}

/**
 * U09 — temporal-consistency check. For an add the feature is new (no existing
 * series), so the only temporal validity is that the anchor time is a valid
 * TimePoint on the calendar; for an edit on an existing feature the proposal time
 * must also be resolvable. We delegate to U02 `validate` (single source of the
 * time rule) and never decompose year/month/day here (教訓 5.16).
 */
export function checkTimeOver<Snapshot>(
  _current: DomainRoot,
  proposal: EditProposal<Snapshot>,
): TimeCheckResult {
  const v = validateTimePoint(proposal.anchorTime, calendar);
  return v.ok ? { ok: true } : { ok: false, reason: v.error };
}

/**
 * Like {@link checkTimeOver} but ALSO requires the proposal's existing feature to be
 * EFFECTIVE at the anchor time (for an edit/split on a feature that already exists).
 *
 * WHY (error-path honesty, Codex U44 true-positive): editing / splitting a feature
 * at a time where it is not effective (before its first anchor, past a set end, or
 * inside a temporal enclave) passes the calendar-validity check, then U44's
 * `applyProposal` cannot find the inheritor in the effective snapshot. Without this
 * gate that surfaced as a generic Internal-error rejection; here we reject it as a
 * typed TIME violation so the user sees a time-domain reason. The feature may live
 * inside a multi-feature snapshot (an aggregate's child), so we test the union of
 * features effective at the time, not just same-id histories.
 */
function checkTimeOverExisting<Snapshot>(
  current: DomainRoot,
  proposal: EditProposal<Snapshot>,
): TimeCheckResult {
  const base = checkTimeOver(current, proposal);
  if (!base.ok) return base;
  if (featureExistsAt(current, proposal.anchorTime, proposal.featureId)) return { ok: true };
  return {
    ok: false,
    reason: { code: FEATURE_ABSENT_AT_TIME, featureId: String(proposal.featureId), at: proposal.anchorTime },
  };
}

/**
 * Editing-constraint re-validation over the trial result state. The add / split
 * snapshot constructors already enforce shape validity (ring alternation,
 * positive area) at assembly time (U23 / U26), so there is no separate
 * constraint to re-evaluate here beyond the spatial detection that follows. We
 * return no violations (an empty list ⇒ ok, 教訓 5.18) rather than re-deriving a
 * second constraint source (過少共有 / 二重真実源 を避ける).
 */
function checkConstraints(resultState: DomainRoot): readonly unknown[] {
  void resultState;
  return [];
}

// --- factories --------------------------------------------------------------

/**
 * Rebind the base ports to ONE proposal: detectSpatial / applyResolution need the
 * proposal's anchor time, which the orchestrator does not thread through (it only
 * passes the result state). Every confirm path (startProcess) AND every resolution
 * path (applyResolutionsWithProgressFor) uses the SAME bound set so a confirm and a later
 * apply-resolutions over the same proposal see identical spatial detection (no
 * 二重真実源). The public `applyResolution` no-op is thus never reached.
 *
 * 確定の直前の片付けもここで足す: 確定で上位領域が下位領域を全て失い、どの年にも存在しなくなったら、残った空の記録も
 * 落とす（B374・B572・B574）。比べるのは確定の前の記録（試しの記録と比べると、確定の前から存在しない記録まで落とす）。
 * どの束ねも、重なりの無い確定も［適用］もここを通るので、束ねの側では何も渡さない。
 *
 * 極に触れる角は、案を当てた直後と、重なりの解決で 1 つ削るたびにそろえる（`alignPoleCorners`。技術方針 §6.27）。関門・
 * 重なりの検出・削りは、どれもそろった後の形を見る。そろえても読めない輪が残る確定と、そろえると編集の前と同じ形になる
 * 確定（極の点だけの移動・削除）は断る。
 *
 * 重なりの解決で削った面が、残した面の頂点のより新しい年の移動に追従して輪が壊れ、削り直しても残る確定も断る
 * （{@link FollowedRingChecks}。B626・B991）。
 */
export function bindPortsToProposal<Snapshot>(
  access: DomainRootAccess,
  base: ConsistencyPorts<DomainRoot, Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache: TerminalShapeCache | undefined,
  detector: SpatialDetectorFor,
  stopOf?: StopOf,
  /** この年から先の記録を、後始末の後にも確定の前のとおりに戻す（{@link keptFrom}）。 */
  keepsFrom?: TimePoint | null,
): ConsistencyPorts<DomainRoot, Snapshot> {
  const detectSpatial = detector(access, proposal, spatialCache);
  const followedRings = new FollowedRingChecks(calendar);
  const trim = applyResolutionAt(access, proposal.anchorTime, stopOf, followedRings);
  const aligned = (state: DomainRoot): DomainRoot => alignPoleCorners(access.getRoot(), state, calendar);
  const trimmed = (state: DomainRoot | undefined): DomainRoot | undefined => (state === undefined ? undefined : aligned(state));
  let cornersAligned = false;
  let trial: DomainRoot | undefined;
  return {
    ...base,
    applyProposal: (current, p) => {
      const applied = base.applyProposal(current, p);
      const state = aligned(applied);
      cornersAligned = state !== applied;
      trial = state;
      return state;
    },
    checkConstraints: (state) => {
      const violations = base.checkConstraints(state);
      return violations.length > 0 ? violations : unalignedPoleViolations(access.getRoot(), state);
    },
    checkBeforeCommit: (finalState, trialState) => {
      const root = access.getRoot();
      const violations = base.checkBeforeCommit?.(finalState, trialState) ?? [];
      if (violations.length > 0) return violations;
      const followed = followedRings.violations(finalState);
      if (followed.length > 0) return followed;
      const unaligned = unalignedPoleViolations(root, finalState);
      if (unaligned.length > 0 || !cornersAligned || !sameShapes(root, finalState)) return unaligned;
      const edited = featureByIdAt(root, proposal.anchorTime, proposal.featureId);
      return edited === undefined
        ? []
        : [gateViolation(edited, proposal.anchorTime, [], RING_BREAK.PoleUnchanged, root.histories, calendar)];
    },
    detectSpatial,
    ...(detectSpatial.steps === undefined ? {} : { detectSpatialSteps: detectSpatial.steps }),
    applyResolution: (...args) => trimmed(trim(...args)),
    applyResolutionSteps: function* (...args) {
      return trimmed(yield* trim.steps(...args));
    },
    settleBeforeCommit: (baseline, finalState) => {
      const settled = base.settleBeforeCommit?.(baseline, finalState) ?? finalState;
      const connected = trial === undefined || trial === finalState
        ? settled
        : connectAfterResolution(baseline, trial, settled, proposal.anchorTime);
      const kept = keepsFrom === undefined || keepsFrom === null || connected === trial
        ? connected
        : keptFrom(baseline, connected, keepsFrom, calendar);
      const histories = settleVacatedAggregates(baseline.histories, kept.histories, calendar);
      return histories === kept.histories ? kept : { ...kept, histories };
    },
  };
}

/**
 * 重なりの解決で新しくできた境を、両側の面情報が同じ頂点で持つようにする（B815）。解決で面に付いた角は、別の
 * 面情報の境にも入れ、削った面の新しい境には、隣が前から持つ頂点を、隣が持つ年だけ入れる。
 */
function connectAfterResolution(before: DomainRoot, trial: DomainRoot, after: DomainRoot, at: TimePoint): DomainRoot {
  const mint = lazyMint(after);
  const exists = existsDuring(after.histories, calendar);
  let histories = shareResolvedCorners(
    after.histories, newlyCited(trial.histories, after.histories), at, calendar, () => asVertexId(mint('v')), exists,
  );
  const tried = new Map(trial.histories.map((h) => [h.featureId, h] as const));
  const shared = histories;
  for (const { featureId } of after.histories.filter((h) => tried.get(h.featureId) !== h)) {
    histories = followHoldersByYear(before.histories, histories, featureId, at, calendar, exists);
  }
  histories = followRenumbered(before.histories, histories, new Set(newlyCited(shared, histories).keys()), at, calendar, exists);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 描いた面情報の境を、接している隣と同じ頂点で持つようにする（B815）。描いた頂点は、隣にも描いた年から入れ、隣が前から持つ
 * 頂点は、隣が持つ年だけ描いた面に入れる。描いた角のうち、同じ位置に角を持つ面と重なっていたので、重なりの解決の前には
 * つながなかったもの（{@link settleJoined}）は、解決の後もそこに残る隣の角とつなぐ。
 */
function connectDrawnFace(before: DomainRoot, resolved: DomainRoot, { featureId, anchorTime, snapshot }: EditProposal<AddSnapshot>): DomainRoot {
  if (snapshot.feature.kind !== 'leaf') return resolved;
  const cited = new Set(referencedVertexIds(snapshot.feature));
  const after = joinPlacedCorners(before, resolved, cited, anchorTime, calendar);
  const drawn = vertexIdsAtSpots(after.histories, featureId, snapshot.vertices.filter((v) => cited.has(v.id)));
  const shared = shareVerticesOnBorders(before, after, drawn, anchorTime, featureId);
  const known = citedAnywhere(before.histories);
  const borrowed = new Set(shared.histories.filter((h) => h.featureId === featureId)
    .flatMap((h) => [...citedAnywhere([h])].filter((id) => known.has(id) && !drawn.has(id))));
  const exists = existsDuring(after.histories, calendar);
  const followed = followHoldersByYear(before.histories, shared.histories, featureId, anchorTime, calendar, exists, borrowed);
  const entered = new Set([...drawn, ...borrowed, ...newlyCited(shared.histories, followed).keys()]);
  const histories = followRenumbered(before.histories, followed, entered, anchorTime, calendar, exists);
  return histories === shared.histories ? shared : { ...shared, histories };
}

/**
 * 確定の手続きを、区切りごとに画面へ譲りながら進める（{@link runProcessSteps}）。途中で根が入れ替わるか読み込みが
 * 始まったら、結果を渡さずに止まる。想定外の例外は {@link runGuarded} と同じく内部の断りにする。
 */
export function runStepped(
  access: DomainRootAccess,
  steps: (root: DomainRoot) => ProcessSteps<ProcessResult<DomainRoot>>,
  request: ProgressRequest<DomainRoot>,
  format: (result: ProcessResult<DomainRoot>) => ProcessResult<DomainRoot>,
): void {
  const refusal = processGate?.() ?? null;
  if (refusal !== null) {
    request.onFinished({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: refusal });
    return;
  }
  const root = access.getRoot();
  const isCurrent = (): boolean =>
    request.isCurrent() && access.getRoot() === root && (processGate?.() ?? null) === null;
  let sequence: ProcessSteps<ProcessResult<DomainRoot>>;
  try {
    sequence = steps(root);
  } catch (error) {
    request.onFinished(isCurrent() ? format(rejectionOfThrow(error)) : undefined);
    return;
  }
  runProcessSteps(sequence, {
    isCurrent,
    onProgress: request.onProgress,
    onFinished: (result) => request.onFinished(result === undefined ? undefined : format(result)),
    onError: (error) => request.onFinished(format(rejectionOfThrow(error))),
  });
}

/**
 * 重なりの解決の［適用］。どの操作もこの 1 本で、区切りごとに画面へ譲りながら進む。
 * 途中で止まった回の方針は覚えない。`format` は断りの文の仕上げ（束ねごとの違い）。
 *
 * It ACCUMULATES policies by conflict id across successive modal rounds (the
 * stopping-property fix, 教訓 5.2 / 5.5 / 受け入れ基準 7).
 *
 * WHY (re-競合 oscillation): the U13 orchestrator re-runs the WHOLE fixed-order
 * pipeline from the LIVE baseline on every apply (nothing is committed mid-flow —
 * 教訓 5.22). If resolving c1 introduces a new conflict c2, the modal's next apply
 * sends ONLY c2's policy; the orchestrator re-applies the proposal to the baseline,
 * re-detects c1 (unchanged baseline geometry), and — with no policy for c1 —
 * returns c1 as still-unresolved AGAIN. The two rounds would then oscillate
 * (c1 ⇄ c2) without ever converging.
 *
 * The fix is to remember every policy the user has chosen for THIS paused
 * proposal and pass the CUMULATIVE set on each retry, so an earlier-resolved
 * conflict stays resolved while the new round adds the fresh policy. A later
 * choice for the same conflict id replaces the earlier one (選び直し, FR-63). The
 * accumulator is private to one paused proposal and is dropped with the closure
 * when the modal commits / cancels (no cross-edit leak).
 *
 * 作った時点の根を基準に持ち、［適用］で根が違えば結果を渡さない。どの操作も、重なりで止まった結果を受けた実行の中で
 * ここを呼ぶので、基準は重なりを調べた根になる。別の根へ同じ提案を当てると、無い頂点を引く記録ができても手続きは
 * 気付かない。
 */
export function createAccumulatingApplyWithProgress<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache: TerminalShapeCache | undefined,
  detector: SpatialDetectorFor,
  stopOf: StopOf | undefined,
  format: (result: ProcessResult<DomainRoot>) => ProcessResult<DomainRoot>,
  keepsFrom?: TimePoint | null,
): (resolutions: readonly Resolution[], request: ProgressRequest<DomainRoot>) => void {
  const accumulated = new Map<string, Resolution>();
  const examined = access.getRoot();
  return (resolutions, request) => {
    if (access.getRoot() !== examined) {
      request.onFinished(undefined);
      return;
    }
    const proposed = new Map(accumulated);
    for (const r of resolutions) proposed.set(r.conflictId, r);
    runStepped(access, (root) => applyResolutionSteps(
      root, proposal, [...proposed.values()],
      bindPortsToProposal(access, ports, proposal, spatialCache, detector, stopOf, keepsFrom),
    ), {
      ...request,
      onFinished: (result) => {
        if (result !== undefined) {
          accumulated.clear();
          for (const r of proposed.values()) accumulated.set(r.conflictId, r);
        }
        request.onFinished(result);
      },
    // 板の中で断られたときも、どの面のどの年の形かを言う（板は `message` をそのまま出す）。
    }, (result) => format(result.status === PROCESS_STATUS.Rejected
      ? { ...result, message: editRejectionMessage(result) }
      : result));
  };
}

/** 道具ごとの束ねが {@link assembleLiveBinding} に渡す切り替え。 */
interface LiveBindingOptions<Snapshot> {
  /**
   * 提案ごとの口（分割・穴あけは、分けた片だけを見る形の関門を提案から作る）。省略すると束ねの口のまま。
   * 返す `ports` は束ねの口のまま。
   */
  readonly portsFor?: (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined) => ConsistencyPorts<DomainRoot, Snapshot>;
  /**
   * 確定の断りを「この形を確定しませんでした…」にする（追加・分割・穴あけ・結合・錨編集・輪の追加と削除。{@link withRefusalMessage}）。
   * 解決の画面の断りは、どの道具でも {@link resolutionRejectionMessage} の文。
   */
  readonly createRefusal?: boolean;
  /** 確定の断りを「所属を変更しませんでした…」にする（所属変更）。 */
  readonly affiliationRefusal?: boolean;
  /**
   * 確定が、直した地物（提案の `featureId`）の止まる年から先の記録を確定の前のまま残す束ね（編集・形を変える編集・分割・穴あけ。
   * 上位領域が終わった後の年の直轄領を直す確定。`domain/affiliation/dissolved-direct-domain.ts` の `editDissolvedAt`）。
   * 重なりの解決の削りも、同じ年で止める。止めないと、直した地物は止まる年から元の形に戻るのに、削った隣の面だけが削れたまま
   * 残り、間の土地が空く。追加・結合・所属変更は渡さない（描いた面と結果地物は止まる年より先へ続くので、削りも続ける。
   * 所属変更は形を変えない）。
   */
  readonly stopsWhereEditedStays?: (root: DomainRoot, proposal: EditProposal<Snapshot>) => CornerStay | undefined;
}

/** 直した中身が `stopsAt` の年で止まるなら、削りも同じ年で止める口。止まらなければ undefined。 */
function stopWhereEditedStays(stopsAt: TimePoint | null): StopOf | undefined {
  if (stopsAt === null) return undefined;
  return (_historyId, time) => (compareTime(time, stopsAt, calendar) < 0 ? stopsAt : null);
}

/**
 * 道具ごとの束ねの組み立て（追加・編集・形を変える編集・分割・穴あけ・結合・所属変更の 7 つが同じ手順で使う）。
 * 確定（`startProcess`）は確定の時点の根を読み（教訓 5.6）、提案に結び付けた口で U13 を走らせる。解決
 * （`applyResolutionsWithProgressFor`）は同じ口・同じ検出で方針を積み重ねる（{@link createAccumulatingApplyWithProgress}）。
 *
 * 覚え（`createTerminalShapeCache()`）は束ねを作るたびに作る。確定済みの形の覚えと試しの形の覚えは分ける
 * （{@link introducedOverlapsDetector}。1 つを使い回すと毎回入れ替わって効かない）。bughunt3: 1 つの束ねの確定と
 * 解決が同じ覚えを使うので、触った末端だけを解き直す（NFR 5.x。5,000 末端でも触った数に比例）。
 */
function assembleLiveBinding<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  options: LiveBindingOptions<Snapshot> = {},
): LiveConsistencyBinding<Snapshot> {
  const basePortsFor = options.portsFor ?? (() => ports);
  // どの確定でも、この確定で新しく生まれる共有頂点の座標の食い違いは通さない（B426。
  // 吸着を年の逆の順で確定すると、後の年に同じ頂点を別の座標で持つ記録ができ、開き直した
  // ときの検査が言う）。存続期間の編集の関門（B131）と同じ判定を、確定する形にだけ掛ける
  // （重なりの解決のあとの形を見る。形の関門が先に断る形では、そちらの理由を出す）。
  const portsFor = (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined): ConsistencyPorts<DomainRoot, Snapshot> => {
    const bound = basePortsFor(proposal, stay);
    return {
      ...bound,
      checkBeforeCommit: (finalState, trialState) => {
        const shape = bound.checkBeforeCommit?.(finalState, trialState) ?? [];
        if (shape.length > 0) return shape;
        const circling = worldCirclingViolationsIntroduced(access.getRoot(), finalState);
        if (circling.length > 0) return circling;
        return vertexDivergencesIntroduced(access.getRoot(), finalState, proposal.anchorTime, proposal.featureId);
      },
    };
  };
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  // 断りの文は、どの束ねでも `message` に入れて返す。画面の入口の多くは `message` をそのまま出すので、ここで
  // 入れないと一般の制約違反の文だけになり、どの地物のどの年の何が理由かが伝わらない（B426 の審査）。
  const refusal =
    options.createRefusal === true ? EDIT_OPERATION.Create
    : options.affiliationRefusal === true ? EDIT_OPERATION.Affiliation
    : undefined;
  const finish = (result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> => withRefusalMessage(result, refusal);
  // 年が違う移動の削りは各競合の期間で止める。全体の期限を設けると、続く地物の削りまで戻ってしまう。
  const staysOf = (proposal: EditProposal<Snapshot>): CornerStay | undefined =>
    options.stopsWhereEditedStays?.(access.getRoot(), proposal);
  const boundTo = (proposal: EditProposal<Snapshot>): ConsistencyPorts<DomainRoot, Snapshot> => {
    const stay = staysOf(proposal);
    const stopsAt = stay?.stopsAt ?? null;
    return bindPortsToProposal(access, portsFor(proposal, stay), proposal, spatialCache, detector, stopWhereEditedStays(stopsAt), stopsAt);
  };
  return {
    ports,
    startProcessWithProgress: (proposal, request) =>
      runStepped(access, (root) => startProcessSteps(root, proposal, boundTo(proposal)), request, finish),
    applyResolutionsWithProgressFor: (proposal) => {
      const stay = staysOf(proposal);
      const stopsAt = stay?.stopsAt ?? null;
      return createAccumulatingApplyWithProgress(
        access, portsFor(proposal, stay), proposal, spatialCache, detector, stopWhereEditedStays(stopsAt), forResolutionScreen, stopsAt,
      );
    },
    startProcess: (proposal) => finish(runGuarded(access.getRoot(), proposal, boundTo(proposal))),
  };
}

/**
 * Build the live add binding (U23 → U13). The `applyProposal` port is U44's pure
 * {@link applyAddProposal}; the other ports are the shared U09/U10/U06/U12
 * adapters above bound over the live root read at process-start.
 */
export const createLiveAddBinding: CreateLiveAddBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, AddSnapshot> = {
    // **面の中に下位領域を描いたら、上位領域をこの場で整える**（B39。所有者の裁定 2026-11-03「直轄領を 1 つに
    // 保つ。2 つ目以降は既存の直轄領から削って作る」）。試し当ての中で整えるので、重なりの検出・板を通った
    // 確定・取り消しの単位が、整えた後の 1 つの状態を見る（`settleParentAfterAdd` の冒頭）。
    // 追加そのもの（`applyAddProposal`）が、吸着先が後の年に動く所で新しい地物の錨を割る（B154）のは
    // 整える前に済む。整える側は、その割れた錨ごとに直轄領を作り直す。
    applyProposal: (current, proposal) =>
      settleJoined(
        access,
        current,
        applyAddProposal(current, proposal, calendar),
        proposal,
        new Set(referencedVertexIds(proposal.snapshot.feature)),
        // 直轄領を、記録する形（極に触れる角をそろえた形）から作る。
        (added) => settleParentAfterAdd(alignPoleCorners(current, added, calendar), proposal.featureId, proposal.anchorTime, calendar),
      ),
    checkTime: checkTimeOver,
    // 吸着した頂点は、より新しい年に吸着先と一緒に動く。吸着先がその年に遠くにあると、描いた年には正しい輪の辺が
    // 経度の差 180 度以上になり、世界を一周する輪として読まれる。編集と同じ関門で、重なりの検出より前に断る
    // （技術方針 §6.8。重なりの検出はその輪を実際には無い重なりと読む）。
    checkConstraints: (resultState) => longEdgeViolationsIntroduced(access.getRoot(), resultState),
    detectSpatial: (resultState) => {
      // detectSpatial needs the proposal time; the orchestrator only passes the
      // result state, so we re-derive the time from the latest add (the only
      // committed time is the anchor). We bind per-process below instead.
      void resultState;
      return [];
    },
    // 吸着した頂点が後の年に吸着先と一緒に動く（所有者の裁定 2026-11-08）ので、描いた年には正しい輪が
    // 後の年で自分と交わることがある。形を変える編集と同じ関門で、確定する形の新しい自己交差・長さ 0 の
    // 辺を断る（先に吸着してから吸着先を動かす順では編集の関門が断るので、順番によらず同じ）。線も同じで、
    // 吸着した 2 つの頂点が後の年に同じ点になる線はここで断る（B420 の残り。描いた年の隣の同じ点は
    // `confirmShape` が先に断る）。既存の線の古い長さ 0 の辺は、編集の関門と同じく引き継いで通す。
    checkBeforeCommit: (finalState) => editedShapeViolationsIntroduced(access.getRoot(), finalState),
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Add),
  };
  // 足した面の重なりを、その面が効く後の年まで見る（B129）。形を変える編集と同じ検出。
  return assembleLiveBinding(access, ports, {
    createRefusal: true,
    portsFor: (proposal) => ({
      ...ports,
      // 試し当てで上位領域を整えられなくても、整えられない年から新しい面が重なりの解決で居なくなると、残った年では整う。
      // 整っていない形が残るときだけ、解決の後の記録でもう一度整える（B930）。
      // それでも、整っていない年をこの確定が新しく作るなら断る（要件定義書の原則 10）。
      settleBeforeCommit: (current, finalState) => {
        const settled = settleParentAfterResolution(finalState, proposal.featureId, proposal.anchorTime, calendar);
        refuseUnsettledParent(current, settled, proposal.featureId, proposal.anchorTime, calendar);
        return connectDrawnFace(current, settled, proposal);
      },
    }),
  });
};

/**
 * 道具の束ねが重なりの解決の画面へ返す結果（進み具合つきの適用と、そうでない適用の両方が通す）。断りは、どの道具でも
 * 同じ結び（残す地物の選び方を変えるか、キャンセルして形を直す）の文にする（{@link resolutionRejectionMessage}。B468）。
 * 確定の側の言い換え（追加・分割の「この形を確定しませんでした…」）は通さない。
 */
function forResolutionScreen(result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> {
  return result.status === PROCESS_STATUS.Rejected ? { ...result, message: resolutionRejectionMessage(result) } : result;
}

/**
 * 確定の断りの `message` を、理由と地物と年を言う文にする（{@link editRejectionMessage}）。`operation` を渡すと、形の関門の
 * 文をその確定の言い方にする（追加・分ける・錨編集は「この形を確定しませんでした…」、所属変更は「所属を変更しませんでした…」）。
 * 渡さなければ、頂点・地物の移動の言い方。
 */
function withRefusalMessage(result: ProcessResult<DomainRoot>, operation?: EditOperation): ProcessResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.Rejected) return result;
  const tagged = operation === undefined ? result : tagRejectionOperation(result, operation);
  return { ...tagged, message: editRejectionMessage(tagged) };
}

/**
 * Build the live EDIT binding (U24 vertex-move / feature-move → U13). This is the
 * binding the composition root hands the {@link createEditSessionPort} adapter so a
 * real edit-mode handle drag's `confirmRelease` reaches the SAME fixed-order U13
 * pipeline an add / split goes through (受け入れ基準9 / 教訓5.7「ロジックがあっても UI
 * から呼ばれず機能しない状態を作らない」).
 *
 * `applyProposal` is U44's pure {@link applyEditProposal} (in-place anchor rewrite /
 * deletion over the live root); the temporal gate is {@link checkTimeOverExisting}
 * (the edited feature must be EFFECTIVE at the anchor time — editing it where it does
 * not exist is a typed TIME rejection, never a generic internal error); the spatial
 * detection / U06 difference write-back / U12 single-undo ports are the SAME shared
 * adapters the add / split bindings use, bound per-proposal so a confirm and any
 * later apply-resolutions over the same proposal see identical detection (no 二重
 * 真実源). The binding reads the current root via getRoot at process-start (never a
 * stale capture, 教訓 5.6) and never writes the store — the host's onCommitted owns
 * the single store-write path.
 */
function editPorts(
  access: DomainRootAccess,
  label: string | undefined,
  longEdgeHints?: LongEdgeHints,
  /** 足した輪が既存の頂点を参照する確定（穴・飛び地の追加で吸着した頂点。B671）の、対象の地物。 */
  ringAddedTo?: FeatureId,
): ConsistencyPorts<DomainRoot, FeatureSnapshot> {
  return {
    applyProposal: (current, proposal) => applyEditProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    // 増分 8E（G-14）: 穴・飛び地の形を **この編集で新しく壊した** なら確定させない。
    // 頂点のドラッグ・辺からの頂点の追加・頂点の削除・面の移動は、どれもこの束ねを通る。
    // 以前は空を返していたので、穴の頂点を隣の穴の中へ入れた形がそのまま記録された。
    checkConstraints: (resultState) => {
      // 経度の差が 180 度以上の辺を新しく作る確定は、ほかの検査より先に断る（B625・B626。技術方針 §6.8）。その辺は
      // 反対回りの辺として読まれるので、後の検査は実際には無い交差や重なりを見る。重なりの検出より前のこの段で
      // 断れば、重なりの解決の画面は出ない。掴んでいない隣の地物も、より新しい年の歴史の錨も、確定の結果を
      // 編集の前と比べて見る。
      const long = longEdgeViolationsIntroduced(access.getRoot(), resultState, longEdgeHints);
      if (long.length > 0) return long;
      // 足した輪が参照する既存の頂点は、より新しい年に吸着先と同じ位置になる。吸着先がその年に遠くにあると、足した輪の
      // 辺が 180 度以上になる。上の検査は編集の前に無かった輪を見ないので、追加した地物と同じ測り方で、足した輪を見る。
      if (ringAddedTo !== undefined) {
        const born = bornRingLongEdgeViolations(access.getRoot(), resultState, ringAddedTo);
        if (born.length > 0) return born;
      }
      const broken = ringHierarchyViolationsIntroduced(access.getRoot(), resultState);
      if (broken.length === 0) return [];
      // 同じ面の輪そのものが交わっているなら、そちらを先に言う（穴がはみ出すのはその結果なので、
      // 直すべきことは輪のほう）。ここで止まるので、形の検査はこの面のぶんだけ前に回す。
      const faces = new Set(broken.map((v) => v.featureId));
      return [
        ...ringShapeViolationsIntroduced(access.getRoot(), resultState).filter((v) => faces.has(v.featureId)),
        ...broken,
      ];
    },
    // 1 本の輪の自己交差と、輪や線の長さ 0 の辺（FR-32。集約地物の移動で、不動の頂点を挟んで動く頂点が向こう側へ
    // 越えると自己交差する）。新しくできたものだけを止める。**確定する形にだけ掛ける**（B127。所有者の
    // 決定）: 重なりの板が出る引きでは解決のあとの形を見る。共有頂点を引かれた隣の輪郭が交わる形は
    // 解決で消えることが多いので、板の前で断ると利用者は解決を選べない。解決のあとに残れば断る。
    checkBeforeCommit: (finalState) => editedShapeViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    // **確定経路ごとに違う label**（増分 2）。素性欄の保存は「その年の錨を上書き」と
    // 「その年に錨を新設」で意味がまるで違うのに、状態行にはどちらも「素性の変更を
    // 行いました」としか出なかった。**何が起きたのか読み取れない**ので、呼び出し側が
    // 行き先に合わせて label を渡す（既定は従来どおり素性の変更）。
    makeCommand: labelledMakeCommand(label ?? UI_COMMAND_LABEL.Edit),
  };
}

/**
 * 編集の提案から、長い辺の関門が読む手がかりを取る: 動いた頂点の番号の付け替え（後の番号 → 前の番号）、
 * 利用者が動かした経度の量、吸着で吸着先の番号になった頂点。
 *
 * 吸着で吸着先の番号になった頂点は、番号の付け替えには入れず、離した座標（提案が運ぶ、掴んだ頂点の体）と一緒に
 * 別に渡す。関門は、吸着先が離した座標にある歴史の錨でだけ、掴んだ頂点が前の位置から動いたものとして測る（B650。
 * 掴んでいない隣の地物の、両側の辺がどちらも 180 度以上になる形を見つける）。吸着先が違う位置にある、より新しい年の
 * 歴史の錨では、吸着した頂点は利用者が動かした量と関係のない所へ移るので、1 つ前の頂点から短いほうでつながる所に
 * 置き、輪が世界を一周する形だけを断る（`geo/long-edge.ts` の `IntroducedLongEdgeHints.snapped`）。
 */
function longEdgeHintsOf(snapshot: FeatureSnapshot): LongEdgeHints {
  const previousIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of snapshot.movedVertexRenames ?? []) previousIdOf.set(to, from);
  const pair = snapshot.sharePair;
  const landing = pair === undefined ? undefined : snapshot.vertices.find((v) => v.id === pair.dragged)?.coordinate;
  return {
    previousIdOf,
    ...(snapshot.movedLonDeg === undefined ? {} : { movedLonDeg: snapshot.movedLonDeg }),
    ...(snapshot.landFlipped === true && snapshot.feature !== undefined ? { flipped: snapshot.feature.id } : {}),
    ...(pair === undefined || landing === undefined
      ? {}
      : { snapped: { id: pair.target, previousId: pair.dragged, landing } }),
  };
}

/**
 * 頂点 `candidates` のうち、この確定で面情報に新しく置かれ、ほかの面情報の境の途中に乗ったものを、編集した年から、その
 * 面情報にも入れる（B198・B690）。重なりの解決で居なくなった頂点を隣に残さないように、解決の後の記録に当てる。
 */
function shareVerticesOnBorders(
  before: DomainRoot,
  after: DomainRoot,
  candidates: Iterable<VertexId>,
  anchorTime: TimePoint,
  only?: FeatureId,
  until?: TimePoint | null,
): DomainRoot {
  const placed = newlyPlacedVertices(before.histories, after.histories, new Set(candidates), anchorTime, calendar, only);
  if (placed.length === 0) return after;
  const mint = lazyMint(after);
  const histories = shareOnBorders(after.histories, placed, anchorTime, calendar, () => asVertexId(mint('v')), undefined, until);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 案 `applied` を試し当ての形に整え（`settle`）、利用者が置いた頂点のうち、隣の角とちょうど同じ位置に来たものを、その角と
 * 同じ頂点にする（原則 9）。提案の年に重なる面情報どうしの角は、重なりの解決に任せる（{@link joinPlacedCorners}）。
 * より新しい年だけの重なりでは、解決が付け替える角とは限らないので、つなぐ。
 * つなぐ角が無ければ、重なりは調べない。
 */
function settleJoined<Snapshot>(
  access: DomainRootAccess,
  current: DomainRoot,
  applied: DomainRoot,
  proposal: EditProposal<Snapshot>,
  placed: ReadonlySet<VertexId>,
  settle: (state: DomainRoot) => DomainRoot = (state) => state,
): DomainRoot {
  const { anchorTime } = proposal;
  const trial = settle(applied);
  if (joinPlacedCorners(current, applied, placed, anchorTime, calendar) === applied) return trial;
  const pairs = new Set(
    introducedOverlapsDetector(createTerminalShapeCache())(access, proposal)(trial)
      .filter(({ time }) => compareTime(time.kind === 'point' ? time.at : time.from, anchorTime, calendar) === 0)
      .flatMap(({ a, b }) => [conflictIdFor(a.featureId, b.featureId), conflictIdFor(b.featureId, a.featureId)]),
  );
  const joined = joinPlacedCorners(
    current, applied, placed, anchorTime, calendar, (a, b) => pairs.has(conflictIdFor(a, b)),
  );
  return joined === applied ? trial : settle(joined);
}

/** 形の編集の提案で、利用者が置いた頂点の番号（動かした頂点は付け替えの前の番号も、吸着した頂点は吸着先の番号も）。 */
const placedVertexIdsOf = ({ vertices, movedVertexRenames, reusedVertices, sharePair }: FeatureSnapshot): readonly VertexId[] => [
  ...vertices.map((v) => v.id),
  ...(movedVertexRenames?.keys() ?? []),
  ...(reusedVertices ?? []).map((v) => v.id),
  ...(sharePair === undefined ? [] : [sharePair.target]),
];

/**
 * 利用者が置いた頂点でできた境を、両側の面情報が同じ頂点で持つようにする。置いた頂点は、編集した年から隣にも入れ（B198）、
 * 置いた頂点を引く面の新しい境には、隣が前から持つ頂点を、隣が持つ年だけ入れる（B973）。重なりの解決の後に残る隣の角とも
 * つなぐ（{@link connectDrawnFace} と同じ）。
 *
 * 頂点の削除は、頂点を置かずに新しい境を作るので、形の変わった面の全部を見る。
 */
function connectMovedFaces(
  before: DomainRoot, resolved: DomainRoot, { anchorTime, snapshot }: EditProposal<FeatureSnapshot>, until: TimePoint | null,
): DomainRoot {
  const after = joinPlacedCorners(before, resolved, new Set(placedVertexIdsOf(snapshot)), anchorTime, calendar);
  // 隣の角とちょうど同じ位置に置いた頂点は、隣の頂点に替わっている（`joinPlacedCorners`）ので、位置でも探す。
  const was = new Map(before.histories.map((h) => [h.featureId, h] as const));
  const changed = after.histories.filter((h) => was.get(h.featureId) !== h);
  const spots = [...snapshot.vertices, ...(snapshot.reusedVertices ?? [])];
  const candidates = new Set([...placedVertexIdsOf(snapshot), ...changed.flatMap((h) => [...vertexIdsAtSpots([h], h.featureId, spots)])]);
  const placed = new Set(newlyPlacedVertices(before.histories, after.histories, candidates, anchorTime, calendar));
  const deleted = snapshot.vertexDelete !== undefined;
  if (placed.size === 0 && !deleted) return after;
  const shared = shareVerticesOnBorders(before, after, candidates, anchorTime, undefined, until);
  const exists = existsDuring(after.histories, calendar);
  let histories = shared.histories;
  for (const h of shared.histories) {
    if (was.get(h.featureId) === h || (!deleted && ![...citedAnywhere([h])].some((id) => placed.has(id)))) continue;
    histories = followHoldersByYear(before.histories, histories, h.featureId, anchorTime, calendar, exists);
  }
  const entered = new Set([...placed, ...newlyCited(shared.histories, histories).keys()]);
  histories = followRenumbered(before.histories, histories, entered, anchorTime, calendar, exists);
  return histories === shared.histories ? shared : { ...shared, histories };
}

/**
 * 編集の束ねの、提案ごとの口。長い辺の関門へ、その提案の手がかりを渡し（{@link longEdgeHintsOf}）、`sharesOnBorders` なら、
 * 置いた頂点を隣の境にも入れる（{@link shareVerticesOnBorders}）。
 */
const editPortsFor =
  (access: DomainRootAccess, label: string | undefined, sharesOnBorders = true) =>
  (proposal: EditProposal<FeatureSnapshot>, stay: CornerStay | undefined): ConsistencyPorts<DomainRoot, FeatureSnapshot> => ({
    ...editPorts(
      access,
      label,
      longEdgeHintsOf(proposal.snapshot),
      (proposal.snapshot.reusedVertices ?? []).length > 0 ? proposal.featureId : undefined,
    ),
    ...(sharesOnBorders
      ? {
          applyProposal: (current: DomainRoot, p: EditProposal<FeatureSnapshot>): DomainRoot =>
            applyByMovePeriod(applyEditProposal(current, p, calendar), p, stay, calendar, (state, part) =>
              settleJoined(access, current, state, p, new Set(placedVertexIdsOf(part.snapshot)))),
          settleBeforeCommit: (before: DomainRoot, finalState: DomainRoot) =>
            applyByMovePeriod(finalState, proposal, stay, calendar, (state, part, until) => connectMovedFaces(before, state, part, until)),
        }
      : {}),
  });

/** 直した中身が止まる年。確定が使う 1 本と同じものを、確定の前の根に当てて引く。 */
const editStay = (root: DomainRoot, proposal: EditProposal<FeatureSnapshot>): CornerStay | undefined => editStayOf(root, proposal, calendar);
const ownStay = (root: DomainRoot, proposal: Pick<EditProposal<unknown>, 'featureId' | 'anchorTime'>): DissolvedStay | undefined =>
  dissolvedStayAt(root.histories, proposal.featureId, proposal.anchorTime, calendar);

export const createLiveEditBinding: CreateLiveEditBinding = (access, label) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label), stopsWhereEditedStays: editStay,
  });

/**
 * 形を変える編集の束ね（B97 の輪郭の道具、B98 の頂点のドラッグ・面の移動・辺からの頂点の追加）。
 * 手順と検出は編集の束ねと同じ。
 */
export const createLiveShapeEditBinding: CreateLiveShapeEditBinding = (access, label, createRefusal = false, sharesOnBorders = true) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label, sharesOnBorders), stopsWhereEditedStays: editStay, ...(createRefusal ? { createRefusal } : {}),
  });

/**
 * 錨編集の束ね（歴史の錨の項目を隣の錨から写す）。形を変える編集と同じ関門・同じ検出で、書き込みだけが
 * `applyAnchorEdit`（選んだ錨の期間だけを書き換える）。上位領域を写すと直轄領ができることがあるので、所属変更の関門も通す。
 */
export const createLiveAnchorEditBinding = (access: DomainRootAccess): LiveConsistencyBinding<AnchorEditSnapshot> => {
  const shape = editPorts(access, UI_COMMAND_LABEL.AnchorEdit);
  const ports: ConsistencyPorts<DomainRoot, AnchorEditSnapshot> = {
    ...shape,
    applyProposal: (current, proposal) => applyAnchorEdit(current, proposal, calendar),
    checkTime: (current, proposal) => {
      const checked = checkTimeOverExisting(current, proposal);
      if (checked.ok || featureExistsAt(current, proposal.anchorTime, proposal.featureId)) return checked;
      // 存在しない年の地物は、存在する地物の一覧からは引けないので、選んだ歴史の錨の記録から引く。
      const entry = current.histories.find((h) => h.featureId === proposal.featureId)?.series.entries
        .find((e) => e.anchor.id === proposal.snapshot.anchorId);
      const recorded = entry?.anchor.snapshot.features.find((f) => f.id === proposal.featureId);
      const anchorEdit = { aggregate: recorded?.kind === FEATURE_KIND.Aggregate };
      return { ok: false, reason: { code: FEATURE_ABSENT_AT_TIME, at: proposal.anchorTime, anchorEdit } };
    },
    checkBeforeCommit: (finalState) => [
      ...editedShapeViolationsIntroduced(access.getRoot(), finalState),
      ...vertexRevisitViolationsIntroduced(access.getRoot(), finalState),
    ],
  };
  return assembleLiveBinding(access, ports, {
    stopsWhereEditedStays: ownStay,
    createRefusal: true,
    portsFor: (proposal) => ({
      ...ports,
      // 写した形の頂点だけを見る。隣と同じ位置の角は隣の頂点に替わっているので、番号でなく、この地物のどれかの歴史の錨が
      // 頂点を持つ位置で選ぶ。重なりの解決で足した角は入らない。編集の前からその年に同じ位置にあった角も入らない。
      settleBeforeCommit: (before, finalState) => {
        const own = before.histories.find((h) => h.featureId === proposal.featureId)?.series.entries ?? [];
        const spots = own.flatMap(({ anchor }) => [...anchor.snapshot.vertices.byId.values()]);
        const candidates = [...vertexIdsAtSpots(finalState.histories, proposal.featureId, spots)];
        return shareVerticesOnBorders(before, finalState, candidates, proposal.anchorTime, proposal.featureId);
      },
    }),
  });
};

/**
 * 頂点の削除の束ね。App の `vertexDeleteBinding` と単体テストが **同じこの 1 本** を使う（検証の指摘 A1:
 * App だけが束ねを選んでいると、App が別の束ねへ戻っても単体テストは緑のままだった）。頂点を消すと形が
 * 広がることがある（凹みを埋める）ので、形を変える編集と同じ束ね（{@link createLiveShapeEditBinding}）で、
 * その編集が効く後の年の重なりまで見る。
 */
export const createVertexDeleteBinding = (
  access: DomainRootAccess,
): LiveConsistencyBinding<FeatureSnapshot> =>
  // 確定と取り消しの文は「頂点の削除」（B138。以前は既定の「素性の変更」に落ちていた）。
  createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexDelete);


/**
 * 分割・穴あけ・結合の提案ごとの口（B364・B85）。違うのは片の id の集め方と、長い辺の関門を結ぶかどうかなので、
 * そこだけを呼び手から受けて 1 本にする。関門は 3 つ:
 * (1) 新しい片が使い回した頂点がより新しい年に隣と一緒に動く場合（B154）も、切り口の
 *     丸めで隣の輪が折り返す場合（B855）も、確定する形で輪の傷の増加を調べる。
 * (2) 穴・飛び地の関門（B85）。共有辺の切り口を丸めると、隣の面や過去の錨でも外周が
 *     ずれて穴がはみ出すことがあるので、片に限らず、変わった錨だけを比べ、新しく
 *     できた違反だけを断る。穴あけは範囲の頂点が格子の上にある分だけ丸めのずれは
 *     小さいが、共有辺へ頂点を入れる・後の錨へ配る経路は分割と同じなので、同じ関門を掛ける。
 * (3) 長い辺の関門（B658。`remapOf` を渡す分割・穴あけだけ）。新しくできた地物が使い回した元の頂点は、より新しい年に
 *     吸着先と一緒に動く（B154）。吸着先がその年に遠くにあると、分けた年には正しい輪の辺が経度の差 180 度以上になり、
 *     世界を一周する輪として読まれる。地物の追加と同じ関門で、重なりの検出より前に断る（技術方針 §6.8）。隣の面情報の
 *     輪は、形を変えずに切り口が入り、角の番号が付け替わるので、番号の対応を関門へ渡す（{@link carveLongEdgeHints}）。
 *     結合には結ばない: 結果地物のより新しい年の形は、その年の主体の記録の形を合わせたもので、頂点の後追いでは
 *     作らない。合わせた形の長い辺は、形を組む所が断る（`domain/merge/leaf-union.ts`）。
 */
function carvePortsFor<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  pieceIdsOf: (proposal: EditProposal<Snapshot>) => Iterable<FeatureId>,
  remapOf?: (proposal: EditProposal<Snapshot>) => VertexRemap,
): (proposal: EditProposal<Snapshot>) => ConsistencyPorts<DomainRoot, Snapshot> {
  return (proposal) => {
    const pieces = new Set<FeatureId>(pieceIdsOf(proposal));
    return {
      ...ports,
      ...(remapOf === undefined
        ? {}
        : {
            checkConstraints: (resultState: DomainRoot) =>
              longEdgeViolationsIntroduced(access.getRoot(), resultState, carveLongEdgeHints(remapOf(proposal))),
          }),
      checkBeforeCommit: (finalState) => {
        const before = access.getRoot();
        const brokenShapes = ringShapeViolationsIntroduced(before, finalState, undefined, pieces);
        if (brokenShapes.length > 0) return brokenShapes;
        return ringHierarchyViolationsIntroduced(before, finalState, pieces);
      },
    };
  };
}

/**
 * 分割・穴あけの提案から、長い辺の関門が読む手がかりを取る: 付け替えた頂点の番号（後の番号 → 前の番号）。
 *
 * 関門は、形の変わった輪（切り口が入った隣の面情報の輪）を、編集の前の同じ輪と頂点の番号で突き合わせて測る。番号の
 * 対応が無いと、同じ輪で番号が付け替わった角は前に無かった頂点として読まれ、その角がもとからちょうど 180 度の辺の端に
 * あると、変えていないその辺を新しくできた長い辺と数える。
 */
function carveLongEdgeHints(remap: VertexRemap): LongEdgeHints {
  const previousIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of remap) if (from !== to) previousIdOf.set(to, from);
  return { previousIdOf };
}

/**
 * Build the live knife/split binding (U26 → U13). `applyProposal` is U44's
 * {@link applySplitProposal} (inheritor update + new feature) bound to the active
 * calendar; the other ports mirror the add binding.
 */
export const createLiveKnifeBinding: CreateLiveKnifeBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, SplitEditProposal> = {
    applyProposal: (current, proposal) => applySplitProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Split),
  };
  const portsFor = carvePortsFor(
    access,
    ports,
    (proposal) => [proposal.snapshot.inheritorFeatureId, ...proposal.snapshot.newFeatures.map((f) => f.id)],
    (proposal) => proposal.snapshot.vertexRemap,
  );
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: ownStay });
};

/**
 * Build the live drill binding (U27 穴あけによる新地物生成 → U13). `applyProposal` is
 * U44's {@link applyDrillProposal} (原末端への穴形成 + 新地物生成; the original末端
 * plays the split inheritor's role) bound to the active calendar; the other ports mirror
 * the knife binding.
 *
 * WHY checkTimeOverExisting (like split/edit, NOT merge): the proposal anchors on the
 * ORIGINAL末端 (proposal.featureId = originalFeatureId), an EXISTING feature that must
 * be effective at the anchor time — editing it where it is not effective is a typed
 * TIME rejection, not a generic internal error. The NEW feature is born INSIDE
 * applyProposal (never the proposal's anchor), so the not-yet-born-anchor problem the
 * merge binding avoids does not arise here. The new feature is nonetheless promoted to
 * `created` by {@link makeCommand}'s baseline↔final history-id delta (finding5), so its
 * selection re-resolution is correct even though it is not in touchedFeatureIds.
 */
export const createLiveDrillBinding: CreateLiveDrillBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, DrillEditProposal> = {
    applyProposal: (current, proposal) => applyDrillProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Drill),
  };
  const portsFor = carvePortsFor(
    access,
    ports,
    (proposal) => [proposal.snapshot.originalFeatureId, proposal.snapshot.newFeature.id],
    (proposal) => proposal.snapshot.vertexRemap,
  );
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: ownStay });
};

/**
 * Build the live MERGE binding (U30 → U13). `applyProposal` is U44's
 * {@link applyMergeProposal} (fold targets into one result feature over the project's
 * histories at the anchor time) bound to the active calendar; the other ports mirror
 * the add / knife bindings (temporal validity, spatial detection over the trial state,
 * U06 difference write-back, U12 single-undo). The merge proposal's preconditions
 * (≥2 targets / 対象時間に存在 / 非縦方向) are validated INSIDE the domain
 * `buildMergeProposal` the controller calls before this binding runs, so the result
 * feature handed here is already a valid assembly (教訓 5.26). The binding reads the
 * current root via getRoot at process-start (never a stale capture, 教訓 5.6) and never
 * writes the store — the host's onCommitted owns the single store-write path.
 */
export const createLiveMergeBinding: CreateLiveMergeBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, MergeProposal> = {
    applyProposal: (current, proposal) => applyMergeProposal(current, proposal, calendar),
    // The proposal anchors on the NEW result feature (createdIds), which is not yet
    // effective at the anchor time — so the time gate is calendar-validity only (like
    // the add binding), NOT checkTimeOverExisting (which would reject the not-yet-born
    // result as featureNotEffectiveAtTime). The targets' presence at the time is already
    // enforced by buildMergeProposal's validateMergePreconditions (教訓 5.26).
    checkTime: checkTimeOver,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Merge),
  };
  // B85 第1項: 結合にも分割・穴あけと同じ関門を掛ける。和そのものは不変条件検査で
  // 守られているが、重なり解決の削り・隣への頂点付け替えで壊れた面が確定へ届く道は
  // 関門が無いと素通りする。片は結果地物だけ（対象が元から持っていた違反が結果に
  // 残れば新しく壊したと数える。分割片と同じ扱い）。
  const portsFor = carvePortsFor(access, ports, (proposal) => [proposal.snapshot.resultFeatureId]);
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true });
};

/**
 * Build the live 所属変更 (reparent / affiliation-change) binding (U28 → U13).
 * `applyProposal` is U44's {@link applyAffiliationProposal} (reparent the targets +
 * create新上位領域 over the project's histories at the anchor time; 下位領域を全て失った集約地物の
 * 記録は切らず、どの年にも存在しなくなったものだけ落とす) bound to the active calendar; the other ports mirror the merge binding
 * (calendar-validity time gate, spatial detection over the trial state, U06 difference
 * write-back, U12 single-undo). The reparent's preconditions (循環 / 存在期間 / 対象
 * 種別 / 確定後階層整合) are validated INSIDE the domain {@link buildAffiliationProposal}
 * the controller calls before this binding runs, so the after-state handed here is
 * already a valid assembly (教訓 5.26).
 *
 * WHY checkTime (not checkTimeOverExisting): the proposal anchors on a continuing leaf
 * target that IS effective at the time, but a `create`-decision may also introduce a
 * not-yet-born aggregate; the targets' presence at the time is already enforced by
 * buildAffiliationProposal, so the live gate is calendar-validity only (like merge),
 * avoiding a spurious featureNotEffectiveAtTime on the new aggregate. The binding reads
 * the current root via getRoot at process-start (never a stale capture, 教訓 5.6) and
 * never writes the store — the host's onCommitted owns the single store-write path.
 */
export const createLiveAffiliationBinding: CreateLiveAffiliationBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, AffiliationSnapshot> = {
    applyProposal: (current, proposal) => applyAffiliationProposal(current, proposal, calendar),
    checkTime: checkTimeOver,
    checkConstraints,
    // 上位領域にする面の東の端と西の端が同じ位置で重なっていると、直轄領の外周が同じ頂点を 2 回参照する（B665）。
    // 輪の傷の検査は通さない（もとから自己交差している面を上位領域にできなくなる）。
    checkBeforeCommit: (finalState) => vertexRevisitViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Affiliation),
  };
  return assembleLiveBinding(access, ports, { affiliationRefusal: true });
};
