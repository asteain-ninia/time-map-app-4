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
import { finishProcessSteps } from '../domain/finish-steps';
import { asVertexId, type FeatureId, type VertexId } from '../domain/ids';
import { lazyMint } from '../domain/promotion/materialize-over-time';
import type { VertexRemap } from '../domain/shared-vertex';
import { dissolvedStayAt, keptFrom, type CornerStay, type DissolvedStay } from '../domain/affiliation/dissolved-direct-domain';
import { absorbAddedAnchors } from '../domain/affiliation/absorb-repeated-anchors';
import { keepEndedRecords } from '../domain/affiliation/ended-records';
import { settleReturnedLeafParents } from '../domain/affiliation/leaf-parent-settle';
import { settleVacatedAggregates } from '../domain/affiliation/vacated-aggregates';
import type { AddSnapshot } from '../domain/add/index';
import type { SplitEditProposal } from '../domain/knife/index';
import type { DrillEditProposal } from '../domain/drill/index';
import type { MergeProposal } from '../domain/merge/index';
import type { FeatureSnapshot } from '../domain/editing/index';
import { referencedVertexIds } from '../domain/feature';
import { applyByMovePeriod, applyByMovePeriodSteps, applyEditProposal, editStayOf } from '../domain/editing/apply-proposal';
import { withoutLostCorners } from '../domain/add/crop';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { alignPoleCorners } from '../domain/editing/align-pole-corners';
import { shapeOwnerAt } from '../domain/hierarchy/sole-direct-domain';
import { anchorEditTable } from '../domain/editing/anchor-edit';
import { applyAnchorEdit, type AnchorEditSnapshot } from '../domain/editing/apply-anchor-edit';
import { citedAnywhere, followHoldersByYear, newlyCited, shareResolvedCorners, vertexIdsAtSpots } from '../domain/editing/connect-new-borders';
import { followRenumbered } from '../domain/editing/follow-renumbered';
import { joinPlacedCorners } from '../domain/editing/join-placed-corners';
import { existsDuring, newlyPlacedVertices, shareOnBorders } from '../domain/editing/share-on-borders';
import { applyDrillProposal, applySplitProposal, carveTarget } from '../domain/editing/apply-carve-proposal';
import { applyMergeProposal } from '../domain/editing/apply-merge-proposal';
import {
  applyAffiliationProposal,
  type AffiliationSnapshot,
} from '../domain/editing/apply-affiliation-proposal';
import { fillReleasedLand } from '../domain/promotion/fill-released-land';
import { refuseUnsettledParent, settleParentAfterAdd, settleParentAfterResolution } from '../domain/editing/settle-after-add';
import { compare as compareTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { validate as validateTimePoint } from '../domain/time/validate';
import { FEATURE_KIND } from '../domain/feature';
import { existingFeaturesAt, featureByIdAt, featureExistsAt } from './live-lookup';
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
 * 形を変える編集のバインディング（{@link createLiveShapeEditBinding}）。**操作名は省略できない**
 * （B138）。省略できた頃は、頂点の移動・面の移動・辺からの頂点の追加・頂点の削除が既定の「素性の
 * 変更」になってしまい、確定と取り消しの文面に何の操作をしたかが示されなかった。形を変える編集は
 * 素性の変更ではない。
 */
export type CreateLiveShapeEditBinding = (
  access: DomainRootAccess,
  label: UiCommandLabel,
  /**
   * 輪郭を作り替える確定か（穴・飛び地の追加と削除、一周の輪郭の変換と反転）。真なら、確定を拒否する文言を追加・
   * 分割と同じ「この形を確定しませんでした（「○○」の△年の形）…」にする。吸着した頂点はより新しい年に吸着先と同じ
   * 位置になるため、表示中の年には正しい輪がより新しい年で壊れることがある。どの年の形かを示さないと修正できない
   * （B671）。
   */
  createRefusal?: boolean,
  /**
   * 置いた頂点を隣の境界にも追加するか（既定は真。B198）。輪郭の変換と土地の側の入れ替えは、利用者ではなくアプリが
   * 頂点を追加するため偽。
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
 * すべてのバインディングが確定処理に入る前に通すゲート。拒否する場合は理由のメッセージを返す。読み込み中の編集を
 * 拒否するのに使う（`docs/現状.md` の B120 の修正）。**断りを「手続きが断った」として返す**ため、ツールは通常の
 * 拒否と同じ扱いで下書きを保持したままメッセージを表示する。確定まで進めて `App.recordCommand` で拒否すると、
 * ツールは成功したとみなして下書きを破棄する。バインディングはツールごとに作られて合成ルートの外にもあるため、
 * 渡し漏れが起きないようここに 1 つだけ置く。戻り値は解除用の関数。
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

/** 削り直しで共有を見送った頂点は、同じ確定の中でだけ、面ごとに覚えておく。 */
type WithheldByFace = ReadonlyMap<FeatureId, ReadonlySet<VertexId>>;
type ProposalPorts<Snapshot> = ConsistencyPorts<DomainRoot, Snapshot> & {
  readonly connectBorders?: (before: DomainRoot, after: DomainRoot, withheld: WithheldByFace) => Generator<void, DomainRoot, void>;
  readonly checkConstraints: (state: DomainRoot, joinedRingAt?: LongEdgeHints['joinedRingAt']) => readonly unknown[];
};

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
  base: ProposalPorts<Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache: TerminalShapeCache | undefined,
  detector: SpatialDetectorFor,
  stopOf?: StopOf,
  /** この年から先の記録を、後始末の後にも確定の前のとおりに戻す（{@link keptFrom}）。 */
  keepsFrom?: TimePoint | null,
): ConsistencyPorts<DomainRoot, Snapshot> {
  const detectSpatial = detector(access, proposal, spatialCache);
  const followedRings = new FollowedRingChecks(calendar);
  const withheld = new Map<FeatureId, Set<VertexId>>();
  const trim = applyResolutionAt(access, proposal.anchorTime, stopOf, followedRings, withheld);
  const aligned = (state: DomainRoot): DomainRoot => alignPoleCorners(access.getRoot(), state, calendar);
  const withoutEnded = (before: DomainRoot, state: DomainRoot): DomainRoot => {
    const histories = settleReturnedLeafParents(
      before.histories, keepEndedRecords(before.histories, state.histories, calendar), calendar,
    );
    return histories === state.histories ? state : { ...state, histories };
  };
  // 削りを止める年に足した歴史の錨も、その年に終わったままの地物なら取り除く。
  const trimmed = (state: DomainRoot | undefined): DomainRoot | undefined =>
    (state === undefined ? undefined : aligned(withoutEnded(access.getRoot(), state)));
  let cornersAligned = false;
  let trial: DomainRoot | undefined;
  return {
    ...base,
    applyProposal: (current, p) => {
      withheld.clear();
      const applied = withoutEnded(current, base.applyProposal(current, p));
      const state = aligned(applied);
      cornersAligned = state !== applied;
      trial = state;
      return state;
    },
    checkConstraints: (state) => {
      const violations = base.checkConstraints(state, trim.joinedRingAt);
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
    settleBeforeCommit: function* (baseline, finalState) {
      const settled = base.settleBeforeCommit === undefined ? finalState : yield* base.settleBeforeCommit(baseline, finalState);
      const filled = trial === undefined || trial === finalState ? settled : yield* fillReleased(baseline, trial, settled);
      const joined = base.connectBorders === undefined ? filled : yield* base.connectBorders(baseline, filled, withheld);
      const connected = trial === undefined || trial === finalState
        ? joined
        : yield* connectAfterResolution(baseline, trial, joined, proposal.anchorTime, withheld);
      // 隣とつなぐ操作では、試し当てで隣の頂点に替えたときに分けた歴史の錨も見る。
      const since = base.connectBorders === undefined ? finalState : baseline;
      const entries = absorbAddedAnchors(since.histories, connected.histories, proposal.anchorTime, calendar);
      const tidied = entries === connected.histories ? connected : { ...connected, histories: entries };
      const kept = keepsFrom === undefined || keepsFrom === null || tidied === trial
        ? tidied
        : keptFrom(baseline, tidied, keepsFrom, calendar);
      const histories = settleVacatedAggregates(
        baseline.histories, keepEndedRecords(baseline.histories, kept.histories, calendar), calendar,
      );
      return histories === kept.histories ? kept : { ...kept, histories };
    },
  };
}

/** 重なりの解決で空いた国の土地を、直轄領に入れる（{@link fillReleasedLand}）。境をつなぐ前に当てる。 */
function* fillReleased(before: DomainRoot, trial: DomainRoot, after: DomainRoot): Generator<void, DomainRoot, void> {
  const histories = yield* fillReleasedLand({ before: before.histories, trial: trial.histories, after: after.histories }, after, calendar);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 重なりの解決で新しくできた境界を、両側の面情報が同じ頂点で共有するようにする（B815）。解決で面に付いた
 * 角は、別の面情報の境界にも追加する。削った面の新しい境界には、隣が以前から持つ頂点を、隣が持つ年だけ
 * 追加する。
 */
function* connectAfterResolution(
  before: DomainRoot, trial: DomainRoot, after: DomainRoot, at: TimePoint, withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  const mint = lazyMint(after);
  const exists = existsDuring(after.histories, calendar);
  let histories = yield* shareResolvedCorners(
    after.histories, newlyCited(trial.histories, after.histories), at, calendar, () => asVertexId(mint('v')), exists, after.snapMarks,
  );
  const tried = new Map(trial.histories.map((h) => [h.featureId, h] as const));
  const shared = histories;
  for (const { featureId } of after.histories.filter((h) => tried.get(h.featureId) !== h)) {
    yield;
    histories = followHoldersByYear(before.histories, histories, featureId, at, calendar, exists, { marks: after.snapMarks, withheld: withheld.get(featureId) });
  }
  histories = followRenumbered(before.histories, histories, new Set(newlyCited(shared, histories).keys()), at, calendar, exists, after.snapMarks);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 描いた面情報の境界を、接している隣と同じ頂点で共有するようにする（B815）。描いた頂点は隣にも描いた年から追加し、
 * 隣が以前から持つ頂点は隣が持つ年だけ描いた面に追加する。描いた角のうち、同じ位置に角を持つ面と重なっていたために
 * 重なりの解決前にはつながなかったもの（{@link settleJoined}）は、解決後もそこに残る隣の角とつなぐ。
 */
function* connectDrawnFace(
  before: DomainRoot, resolved: DomainRoot, { featureId, anchorTime, snapshot }: EditProposal<AddSnapshot>, withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  if (snapshot.feature.kind !== 'leaf') return resolved;
  const cited = new Set(referencedVertexIds(snapshot.feature));
  const after = joinPlacedCorners(before, resolved, cited, anchorTime, calendar);
  const drawn = vertexIdsAtSpots(after.histories, featureId, snapshot.vertices.filter((v) => cited.has(v.id)));
  const placed = newlyPlacedVertices(before.histories, after.histories, drawn, anchorTime, calendar, featureId);
  const shared = yield* shareVerticesOnBorders(after, placed, anchorTime);
  const known = citedAnywhere(before.histories);
  const borrowed = new Set(shared.histories.filter((h) => h.featureId === featureId)
    .flatMap((h) => [...citedAnywhere([h])].filter((id) => known.has(id) && !drawn.has(id))));
  const exists = existsDuring(after.histories, calendar);
  const followed = followHoldersByYear(before.histories, shared.histories, featureId, anchorTime, calendar, exists, {
    droppable: borrowed, marks: after.snapMarks, withheld: withheld.get(featureId),
  });
  const entered = new Set([...drawn, ...borrowed, ...newlyCited(shared.histories, followed).keys()]);
  const histories = followRenumbered(before.histories, followed, entered, anchorTime, calendar, exists, after.snapMarks);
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
  ports: ProposalPorts<Snapshot>,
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
   * 提案ごとのポート（分割・穴あけでは、分けた片だけを対象とする形状チェックを提案から作る）。省略すると
   * バインディングのポートをそのまま使う。返す `ports` はバインディングのポートのまま。
   */
  readonly portsFor?: (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined) => ProposalPorts<Snapshot>;
  /**
   * 確定を拒否する文言を「この形を確定しませんでした…」にする（追加・分割・穴あけ・結合・錨編集・輪の追加と削除。
   * {@link withRefusalMessage}）。解決画面での拒否文言は、どの道具でも {@link resolutionRejectionMessage} の文を
   * 使う。
   */
  readonly createRefusal?: boolean;
  /** 確定の断りを「所属を変更しませんでした…」にする（所属変更）。 */
  readonly affiliationRefusal?: boolean;
  /**
   * 確定処理において、編集した地物（提案の `featureId`）の止まる年から先の記録を確定前のまま残す設定。対象は編集・
   * 形を変える編集・分割・穴あけ、および上位領域が終わったより新しい年の直轄領を直す確定
   * （`domain/affiliation/dissolved-direct-domain.ts` の `editDissolvedAt`）。重なりの解決の削りも同じ年で止める。
   * 止めないと、編集した地物は止まる年から元の形に戻るのに、削った隣の面だけが削れたまま残り、間の土地が空く。追加・
   * 結合・所属変更は渡さない（描いた面と結果地物は止まる年より先へ続くので、削りも続ける。所属変更は形を変えない）。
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
  // どの確定でも、この確定で新しく生まれる共有頂点の座標の食い違いは通さない（B426。吸着を年の逆の
  // 順で確定すると、より新しい年に同じ頂点を別の座標で持つ記録ができ、開き直したときの検査が
  // 検出する）。存続期間の編集のチェック（B131）と同じ判定を、確定する形にだけ掛ける（重なりの
  // 解決のあとの形を見る。形のチェックが先に拒否する形では、そちらの理由を出す）。
  const portsFor = (proposal: EditProposal<Snapshot>, stay: CornerStay | undefined): ProposalPorts<Snapshot> => {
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
  // 拒否時のメッセージは、どのバインディングでも `message` に入れて返す。画面の入口の多くは `message`
  // をそのまま表示するため、ここで入れないと一般的な制約違反の文だけになり、どの地物のどの年の何が理由かが
  // 伝わらない（B426 の審査）。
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
  /** 提案ごとの、切り取りの角を隣へ入れた直後の記録（{@link withoutLostCorners}）。 */
  const cropShared = new WeakMap<EditProposal<AddSnapshot>, DomainRoot['histories']>();
  const ports: ConsistencyPorts<DomainRoot, AddSnapshot> = {
    // **面の中に下位領域を描いたら、上位領域をこの場で整える**（B39。所有者の裁定 2026-11-03「直轄領を 1 つに
    // 保つ。2 つ目以降は既存の直轄領から削って作る」）。試し当ての中で整えるので、重なりの検出・板を通った
    // 確定・取り消しの単位が、整えた後の 1 つの状態を見る（`settleParentAfterAdd` の冒頭）。
    // 追加そのもの（`applyAddProposal`）が、吸着先が後の年に動く所で新しい地物の錨を割る（B154）のは
    // 整える前に済む。整える側は、その割れた錨ごとに直轄領を作り直す。
    applyProposal: (current, proposal) => {
      const { featureId, anchorTime, snapshot } = proposal;
      const drawn = new Set(referencedVertexIds(snapshot.feature));
      let added = applyAddProposal(current, proposal, calendar);
      // 国の土地で切り取った面の角は、国の境との交点を目盛りに丸めた位置にある。直轄領の作成と重なりの検出より前に、
      // その境を持つ全部の面へ入れる。入れないと、丸めのずれが隣国との重なりになり、直轄領も別の位置に交点を作る。
      if (snapshot.cropped === true) {
        const placed = newlyPlacedVertices(current.histories, added.histories, drawn, anchorTime, calendar, featureId);
        added = finishProcessSteps(shareVerticesOnBorders(added, placed, anchorTime));
        cropShared.set(proposal, added.histories);
      }
      return settleJoined(
        access,
        current,
        added,
        proposal,
        drawn,
        // 直轄領を、記録する形（極に触れる角をそろえた形）から作る。
        (joined) => settleParentAfterAdd(alignPoleCorners(current, joined, calendar), featureId, anchorTime, calendar),
      );
    },
    checkTime: checkTimeOver,
    // 吸着した頂点は、より新しい年に吸着先と一緒に動く。吸着先がその年に遠くにあると、描いた年には正しい輪の辺が
    // 経度の差 180 度以上になり、世界を一周する輪として解釈される。編集と同じ検証で、重なりの検出より前に
    // 拒否する（技術方針 §6.8。重なりの検出はその輪を実際には無い重なりと判定するため）。
    checkConstraints: (resultState, joinedRingAt?: LongEdgeHints['joinedRingAt']) =>
      longEdgeViolationsIntroduced(access.getRoot(), resultState, { joinedRingAt }),
    detectSpatial: (resultState) => {
      // detectSpatial needs the proposal time; the orchestrator only passes the
      // result state, so we re-derive the time from the latest add (the only
      // committed time is the anchor). We bind per-process below instead.
      void resultState;
      return [];
    },
    // 吸着した頂点はより新しい年に吸着先と一緒に動く（所有者の裁定 2026-11-08）ため、描いた年には正しい
    // 輪がより新しい年で自己交差することがある。形を変える編集と同じ検証で、確定する形に新しく生じる
    // 自己交差や長さ 0 の辺を拒否する（先に吸着してから吸着先を動かす順では編集時の検証が拒否するため、
    // 順番によらず同じ結果になる）。線も同様で、吸着した 2 つの頂点がより新しい年に同じ点になる線はここで
    // 拒否する（B420 の残り。描いた年に隣り合う同じ点は`confirmShape` が先に拒否する）。既存の線に
    // 元からある長さ 0 の辺は、編集時の検証と同じく引き継いで通す。国の土地で切り取った面は飛び地を持てるので、
    // より新しい年に飛び地どうしが重なる形も拒否する（B1049）。重なりの解決で削られて重ならなくなる形は通す。
    checkBeforeCommit: (finalState) => {
      const shape = editedShapeViolationsIntroduced(access.getRoot(), finalState);
      return shape.length > 0 ? shape : ringHierarchyViolationsIntroduced(access.getRoot(), finalState);
    },
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Add),
  };
  // 足した面の重なりを、その面が効く後の年まで見る（B129）。形を変える編集と同じ検出。
  return assembleLiveBinding(access, ports, {
    createRefusal: true,
    portsFor: (proposal) => ({
      ...ports,
      // 仮適用で上位領域を整合させられなくても、整合しない年から新しい面が重なりの解決でなくなれば、残った年では
      // 整合する。整合していない形が残る場合だけ、解決後の記録でもう一度整合させる（B930）。それでも整合していない
      // 年をこの確定が新しく作る場合は拒否する（要件定義書の原則 10）。
      // eslint-disable-next-line require-yield -- 親の付け替えは短いので区切らない。
      settleBeforeCommit: function* (current, finalState) {
        const settled = settleParentAfterResolution(finalState, proposal.featureId, proposal.anchorTime, calendar);
        refuseUnsettledParent(current, settled, proposal.featureId, proposal.anchorTime, calendar, proposal.snapshot.vertices);
        const histories = withoutLostCorners(
          current.histories, cropShared.get(proposal) ?? [], settled.histories, proposal.featureId, proposal.anchorTime, calendar,
        );
        return histories === settled.histories ? settled : { ...settled, histories };
      },
      connectBorders: (before, after, withheld) => connectDrawnFace(before, after, proposal, withheld),
    }),
  });
};

/**
 * 各道具をまとめた処理が、重なりの解決の画面へ返す結果（進み具合つきの適用と、そうでない適用の両方が通る）。拒否の
 * メッセージは、どの道具でも同じ結び（残す地物の選び方を変えるか、キャンセルして形を直す）の文にする
 * （{@link resolutionRejectionMessage}。B468）。確定の側の言い換え（追加・分割の「この形を確定しませんでした…」）は
 * 通さない。
 */
function forResolutionScreen(result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> {
  return result.status === PROCESS_STATUS.Rejected ? { ...result, message: resolutionRejectionMessage(result) } : result;
}

/**
 * 確定の拒否時の `message` を、理由と地物と年を示す文にする（{@link editRejectionMessage}）。`operation` を渡すと、
 * 形のチェックの文をその確定の言い方にする（追加・分ける・錨編集は「この形を確定しませんでした…」、所属変更は
 * 「所属を変更しませんでした…」）。渡さなければ、頂点・地物の移動の言い方になる。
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
    checkConstraints: (resultState, joinedRingAt?: LongEdgeHints['joinedRingAt']) => {
      // 経度の差が 180 度以上の辺を新しく作る確定は、ほかの検査より先に拒否する（B625・B626。技術方針 §6.8）。その
      // 辺は反対回りの辺として解釈されるため、後続の検査は実際には無い交差や重なりを検出してしまう。重なりの
      // 検出より前のこの段階で拒否すれば、競合解決の画面は表示されない。操作していない隣の地物も、
      // より新しい年の歴史の錨も、確定結果を編集前と比較して確認する。
      const long = longEdgeViolationsIntroduced(access.getRoot(), resultState, { ...longEdgeHints, joinedRingAt });
      if (long.length > 0) return long;
      // 追加した輪が参照する既存の頂点は、より新しい年に吸着先と同じ位置になる。吸着先がその年に遠くにあると、
      // 追加した輪の辺が 180 度以上になる。上の検査は編集前に無かった輪を対象外とするため、追加した地物と同じ方法で
      // 追加した輪を検査する。
      if (ringAddedTo !== undefined) {
        const born = bornRingLongEdgeViolations(access.getRoot(), resultState, ringAddedTo);
        if (born.length > 0) return born;
      }
      const broken = ringHierarchyViolationsIntroduced(access.getRoot(), resultState);
      if (broken.length === 0) return [];
      // 同じ面の輪そのものが交差しているなら、そちらを先に報告する（穴がはみ出すのはその
      // 結果なので、直すべきなのは輪のほう）。ここで止まるので、形の検査はこの面だけ先に行う。
      const faces = new Set(broken.map((v) => v.featureId));
      return [
        ...ringShapeViolationsIntroduced(access.getRoot(), resultState).filter((v) => faces.has(v.featureId)),
        ...broken,
      ];
    },
    // 1 本の輪の自己交差と、輪や線の長さ 0 の辺（FR-32。集約地物の移動で、動かない頂点を挟んで移動した頂点が
    // 向こう側へ越えると自己交差する）。新しく生じたものだけを止める。**確定する形にだけ適用する**（B127。
    // 所有者の決定）: 重なりの解決画面が出るドラッグでは解決後の形を検査する。共有頂点を引っ張られた隣の輪郭が
    // 交わる形は解決で解消されることが多いため、解決画面の前に拒否すると利用者は解決を選べなくなる。解決後にも
    // 残る場合は拒否する。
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
 *
 * `owner` は形の記録を持つ地物。直轄領だけの国を編集する提案では、国ではなく直轄領。
 */
function longEdgeHintsOf(snapshot: FeatureSnapshot, owner: FeatureId): LongEdgeHints {
  const previousIdOf = new Map<VertexId, VertexId>();
  for (const [from, to] of snapshot.movedVertexRenames ?? []) previousIdOf.set(to, from);
  const pair = snapshot.sharePair;
  const landing = pair === undefined ? undefined : snapshot.vertices.find((v) => v.id === pair.dragged)?.coordinate;
  return {
    previousIdOf,
    ...(snapshot.movedLonDeg === undefined ? {} : { movedLonDeg: snapshot.movedLonDeg }),
    ...(snapshot.landFlipped === true ? { flipped: owner } : {}),
    ...(pair === undefined || landing === undefined
      ? {}
      : { snapped: { id: pair.target, previousId: pair.dragged, landing } }),
  };
}

/**
 * この確定で面情報に新しく配置された頂点のうち、ほかの面情報の境界の途中に位置するものを、編集した
 * 年からその面情報にも追加する（B198・B690）。重なりの解決で消えた頂点を隣に残さないよう、解決後の記録に対して
 * 適用する。
 */
function* shareVerticesOnBorders(
  after: DomainRoot,
  placed: ReadonlyMap<VertexId, ReadonlySet<FeatureId>>,
  anchorTime: TimePoint,
  until?: TimePoint | null,
): Generator<void, DomainRoot, void> {
  if (placed.size === 0) return after;
  const mint = lazyMint(after);
  const histories = yield* shareOnBorders(after.histories, placed, anchorTime, calendar, () => asVertexId(mint('v')), undefined, until, after.snapMarks);
  return histories === after.histories ? after : { ...after, histories };
}

/**
 * 提案 `applied` を仮適用の形に整え（`settle`）、利用者が配置した頂点のうち隣の角とちょうど同じ位置になったものを、
 * その角と同じ頂点に統合する（原則 9）。提案の年に重なる面情報どうしの角は、重なりの解決に任せる
 * （{@link joinPlacedCorners}）。より新しい年だけの重なりでは解決が付け替える角とは限らないため、ここでつなぐ。つなぐ
 * 角が無ければ、重なりは調べない。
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

/**
 * 形の編集の提案で、利用者が配置した頂点の番号（動かした頂点は付け替え前の番号も、吸着した頂点は吸着先の番号も
 * 含む）。
 */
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
function* connectMovedFaces(
  before: DomainRoot, resolved: DomainRoot, { anchorTime, snapshot }: EditProposal<FeatureSnapshot>, until: TimePoint | null,
  withheld: WithheldByFace,
): Generator<void, DomainRoot, void> {
  const after = joinPlacedCorners(before, resolved, new Set(placedVertexIdsOf(snapshot)), anchorTime, calendar);
  // 隣の角とちょうど同じ位置に置いた頂点は、隣の頂点に替わっている（`joinPlacedCorners`）ので、位置でも探す。
  const was = new Map(before.histories.map((h) => [h.featureId, h] as const));
  const changed = after.histories.filter((h) => was.get(h.featureId) !== h);
  const spots = [...snapshot.vertices, ...(snapshot.reusedVertices ?? [])];
  const atSpots = changed.flatMap((h) => [...vertexIdsAtSpots([h], h.featureId, spots)]);
  const candidates = new Set([...placedVertexIdsOf(snapshot), ...atSpots]);
  const placed = newlyPlacedVertices(before.histories, after.histories, candidates, anchorTime, calendar);
  const deleted = snapshot.vertexDelete !== undefined;
  if (placed.size === 0 && !deleted) return after;
  const shared = yield* shareVerticesOnBorders(after, placed, anchorTime, until);
  const exists = existsDuring(after.histories, calendar);
  let histories = shared.histories;
  for (const h of shared.histories) {
    if (was.get(h.featureId) === h || (!deleted && ![...citedAnywhere([h])].some((id) => placed.has(id)))) continue;
    histories = followHoldersByYear(before.histories, histories, h.featureId, anchorTime, calendar, exists, {
      marks: after.snapMarks, withheld: withheld.get(h.featureId),
    });
  }
  // 隣の角が離れた後は元の番号に戻る。描いた角と同じく、その位置に置いたすべての番号を追う。
  const entered = new Set([...placed.keys(), ...atSpots, ...newlyCited(shared.histories, histories).keys()]);
  histories = followRenumbered(before.histories, histories, entered, anchorTime, calendar, exists, after.snapMarks);
  return histories === shared.histories ? shared : { ...shared, histories };
}

/**
 * 編集バインディングの提案ごとのポート。長い辺のチェックにその提案のヒントを渡し（{@link longEdgeHintsOf}）、
 * `sharesOnBorders` なら、配置した頂点を隣接する境界にも入れる（{@link shareVerticesOnBorders}）。
 */
const editPortsFor =
  (access: DomainRootAccess, label: string | undefined, sharesOnBorders = true) =>
  (proposal: EditProposal<FeatureSnapshot>, stay: CornerStay | undefined): ProposalPorts<FeatureSnapshot> => {
    const owner = shapeOwnerAt(access.getRoot().histories, proposal.featureId, proposal.anchorTime, calendar);
    return {
      ...editPorts(
        access,
        label,
        longEdgeHintsOf(proposal.snapshot, owner),
        (proposal.snapshot.reusedVertices ?? []).length > 0 ? owner : undefined,
      ),
      ...(sharesOnBorders
        ? {
            applyProposal: (current: DomainRoot, p: EditProposal<FeatureSnapshot>): DomainRoot =>
              applyByMovePeriod(applyEditProposal(current, p, calendar), p, stay, calendar, (state, part) =>
                settleJoined(access, current, state, p, new Set(placedVertexIdsOf(part.snapshot)))),
            connectBorders: (before: DomainRoot, finalState: DomainRoot, withheld: WithheldByFace) =>
              applyByMovePeriodSteps(finalState, proposal, stay, calendar, (state, part, until) => connectMovedFaces(before, state, part, until, withheld)),
          }
        : {}),
    };
  };

/** 直した中身が止まる年。確定が使う 1 本と同じものを、確定の前の根に当てて引く。 */
const editStay = (root: DomainRoot, proposal: EditProposal<FeatureSnapshot>): CornerStay | undefined => editStayOf(root, proposal, calendar);
const ownStay = (root: DomainRoot, proposal: Pick<EditProposal<unknown>, 'featureId' | 'anchorTime'>): DissolvedStay | undefined =>
  dissolvedStayAt(root.histories, proposal.featureId, proposal.anchorTime, calendar);
const carveStay: typeof ownStay = (root, proposal) => carveTarget(root, proposal.featureId, proposal.anchorTime, calendar).stay;

export const createLiveEditBinding: CreateLiveEditBinding = (access, label) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label), stopsWhereEditedStays: editStay,
  });

/**
 * 形を変える編集のバインディング（B97 の輪郭のツール、B98 の頂点のドラッグ・面の移動・辺からの
 * 頂点の追加）。手順と検出は編集バインディングと同じ。
 */
export const createLiveShapeEditBinding: CreateLiveShapeEditBinding = (access, label, createRefusal = false, sharesOnBorders = true) =>
  assembleLiveBinding(access, editPorts(access, label), {
    portsFor: editPortsFor(access, label, sharesOnBorders), stopsWhereEditedStays: editStay, ...(createRefusal ? { createRefusal } : {}),
  });

/**
 * 錨編集のバインディング（歴史の錨の項目を隣の錨から写す）。形を変える編集と同じチェック・同じ検出で、書き込みだけが
 * `applyAnchorEdit`（選んだ錨の期間だけを書き換える）。上位領域を写すと直轄領ができることがあるので、所属変更の
 * チェックも通す。
 */
export const createLiveAnchorEditBinding = (access: DomainRootAccess): LiveConsistencyBinding<AnchorEditSnapshot> => {
  const shape = editPorts(access, UI_COMMAND_LABEL.AnchorEdit);
  const ports: ConsistencyPorts<DomainRoot, AnchorEditSnapshot> = {
    ...shape,
    applyProposal: (current, proposal) => applyAnchorEdit(current, proposal, calendar),
    checkTime: (current, proposal) => {
      // 州のある年に選んだ直轄領の錨は、国と一枚で表示する年にも編集できる。
      const checked = checkTimeOver(current, proposal);
      if (!checked.ok || existingFeaturesAt(current, proposal.anchorTime)
        .some(f => f.id === proposal.featureId)) return checked;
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
      // 形を写した位置だけを隣の境に入れる。国の形の持ち主は年ごとに異なる。
      settleBeforeCommit: function* (before, finalState) {
        const { featureId, anchorTime, snapshot } = proposal;
        const series = before.histories.find(h => h.featureId === featureId)?.series;
        if (!series || !snapshot.choices.shape) return finalState;
        const table = anchorEditTable(series, featureId, snapshot.anchorId, { histories: before.histories, calendar });
        const source = table?.sources[snapshot.choices.shape];
        if (!source) return finalState;
        const owner = shapeOwnerAt(before.histories, featureId, anchorTime, calendar);
        const spots = [...source.entry.anchor.snapshot.vertices.byId.values()];
        const candidates = vertexIdsAtSpots(finalState.histories, owner, spots);
        const placed = newlyPlacedVertices(before.histories, finalState.histories, candidates, anchorTime, calendar, owner);
        return yield* shareVerticesOnBorders(finalState, placed, anchorTime);
      },
    }),
  });
};

/**
 * 頂点の削除のバインディング。App の `vertexDeleteBinding` と単体テストが **この同じ関数** を使う（検証の
 * 指摘 A1: App だけがバインディングを選んでいると、App が別のバインディングへ戻っても単体テストは
 * 成功のままだった）。頂点を消すと形が広がることがある（凹みを埋める）ので、形を変える編集と同じ
 * バインディング（{@link createLiveShapeEditBinding}）で、その編集が影響するより新しい年の重なりまで
 * 確認する。
 */
export const createVertexDeleteBinding = (
  access: DomainRootAccess,
): LiveConsistencyBinding<FeatureSnapshot> =>
  // 確定と取り消しの文は「頂点の削除」（B138。以前は既定の「素性の変更」に落ちていた）。
  createLiveShapeEditBinding(access, UI_COMMAND_LABEL.VertexDelete);


/**
 * 分割・穴あけ・結合の提案ごとのポート（B364・B85）。違いは片の id の集め方と、長い辺のチェックを組み
 * 込むかどうかだけなので、その部分だけを呼び出し元から受け取って 1 つの関数にまとめる。チェックは 3 つある。(1)
 * 新しい片が使い回した頂点がより新しい年に隣と一緒に動く場合（B154）も、切り口の丸めで隣の輪が折り返す場合（B855）
 * も、確定する形で輪の破損が増えていないかを調べる。(2) 穴・飛び地のチェック（B85）。共有辺の切り口を丸めると、隣の
 * 面やより古い年の錨でも外周がずれて穴がはみ出すことがあるため、片に限らず、変更された錨だけを比べて新しくできた
 * 違反だけを拒否する。穴あけは範囲の頂点が格子の上にある分だけ丸めのずれは小さいが、共有辺へ頂点を入れる処理やより
 * 新しい年の錨へ反映する経路は分割と同じなので、同じチェックを適用する。(3) 長い辺のチェック（B658。`remapOf` を渡す
 * 分割・穴あけだけ）。新しくできた地物が使い回した元の頂点は、より新しい年に吸着先と一緒に動く（B154）。吸着先がその
 * 年に遠くにあると、分けた年には正しかった輪の辺が経度差 180 度以上になり、世界を一周する輪として解釈される。地物の
 * 追加と同じチェックで、重なりの検出より前に拒否する（技術方針 §6.8）。隣の面情報の輪は、形を変えずに切り口が入り
 * 角の番号が付け替わるので、番号の対応をチェックへ渡す（{@link carveLongEdgeHints}）。結合には適用しない。
 * 結果地物のより新しい年の形は、その年の主体の記録の形を合わせたもので、頂点の追従では作らないためである。合わせた
 * 形の長い辺は、形状を組み立てる処理が拒否する（`domain/merge/leaf-union.ts`）。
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
            checkConstraints: (resultState: DomainRoot, joinedRingAt?: LongEdgeHints['joinedRingAt']) =>
              longEdgeViolationsIntroduced(access.getRoot(), resultState, {
                ...carveLongEdgeHints(remapOf(proposal)),
                // 直轄領だけの国を切ると、形が変わるのは直轄領の記録。
                carved: carveTarget(access.getRoot(), proposal.featureId, proposal.anchorTime, calendar).owner,
                joinedRingAt,
              }),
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
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: carveStay });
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
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true, stopsWhereEditedStays: carveStay });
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
  // B85 第1項: 結合にも分割・穴あけと同じ検証を行う。和そのものは不変条件検査で守られているが、
  // 競合解決の削りや隣への頂点付け替えで壊れた面は、検証が無いとそのまま確定されてしまう。
  // 検査対象の片は結果地物だけとする（対象が元から持っていた違反が結果に残れば、新しく壊したと
  // 数える。分割片と同じ扱い）。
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
    // 同じ頂点の重複だけを調べ、元の面の自己交差を新しい直轄領の傷に数えない。
    checkBeforeCommit: (finalState) => vertexRevisitViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Affiliation),
  };
  return assembleLiveBinding(access, ports, { affiliationRefusal: true });
};
