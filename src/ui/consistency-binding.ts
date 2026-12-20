// U44 — the LIVE U13 binding (was a type骨格; now the real adapter).
//
// WHY THIS FILE EXISTS (integration-lens honesty, 教訓 5.33):
// The composition root (App.tsx) hands each edit tool a `startProcess` closure.
// Binding the LIVE U13 orchestrator is NOT a「契約越し1行差し替え」: it requires a
// full `ConsistencyPorts<DomainRoot, Snapshot>` adapter that binds U09 (time) /
// U10 (spatial) / U06 (difference) / U12 (single-undo) over the LIVE domain root,
// plus an `applyProposal` that materialises an edit snapshot into that root. The
// snapshot→history domain op is U44's pure {@link applyAddProposal} /
// {@link applySplitProposal} (src/domain/editing/apply-proposal.ts); this module
// is the thin UI adapter that wires those + the four dependency ports so the
// orchestrator's fixed-order pipeline runs over the live project.
//
// The binding READS the current root via getRoot at process-start (not a stale
// capture) and RETURNS a ProcessResult — it never writes the store itself
// (教訓 5.6 / 5.22). The controller's onCommitted performs the single store write.

import {
  startProcess as orchestratorStart,
  applyResolutions as orchestratorApplyResolutions,
  PROCESS_STATUS,
  REJECTION_KIND,
  MSG_INTERNAL_ERROR,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
  type Resolution,
  type TimeCheckResult,
  createEditProposal,
} from '../domain/consistency/index';
import {
  createStateSwapCommand,
  defineCommandKind,
  type Command,
} from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { AnchorId, DomainId, FeatureId, VertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import type { AddSnapshot } from '../domain/add/index';
import type { SplitSnapshot } from '../domain/knife/index';
import type { DrillSnapshot } from '../domain/drill/index';
import type { MergeSnapshot } from '../domain/merge/index';
import type { FeatureSnapshot } from '../domain/editing/index';
import {
  applyAddProposal,
  applyAffiliationProposal,
  applyDrillProposal,
  applyEditProposal,
  applyMergeProposal,
  applySplitProposal,
  type AffiliationSnapshot,
} from '../domain/editing/apply-proposal';
import { settleParentAfterAdd } from '../domain/editing/settle-after-add';
import { createAnchor, createAnchorSnapshot, type Anchor } from '../domain/anchor';
import {
  changeStart,
  setEnd,
  deleteAnchor,
  effectiveEnd,
  type AnchorSeries,
  type SeriesResult,
  resolveAt,
} from '../domain/anchor-series';
import type { AnchorIntervalEditIntent, IntervalRejectReason } from './property/index';
import { ANCHOR_INTERVAL_OP } from './property/index';
import { deleteFeatureFromHistories } from '../domain/deletion/index';
import {
  editFeatureInterval,
  endRunAt,
  endHereSurvivalRefusal,
  type CascadedEnd,
  type RestoredChild,
  type TimeInterval,
} from '../domain/affiliation/interval-edit';
import type { LeafPeriod } from '../domain/affiliation/aggregate-leaf-period';
import { AffiliationDirectDomainError } from '../domain/affiliation/direct-domain-refusal';
import { AffiliationParentCycleError } from '../domain/affiliation/parent-cycle-refusal';
import {
  msgAffiliationCommitYearDirectDomain,
  msgAffiliationLaterDirectDomain,
  msgAffiliationMidEdgeVertex,
  msgAffiliationParentCycle,
  msgNewFeatureStaysDirectDomain,
} from '../domain/affiliation/messages';
import { msgMergeParentCycle } from '../domain/merge/messages';
import { MergeParentCycleError } from '../domain/merge/parent-cycle-refusal';
import { validate as validateTimePoint } from '../domain/time/validate';
import { featureByIdAt, featureExistsAt, liveExistenceIndex } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { createTerminalShapeCache, type TerminalShapeCache } from '../domain/spatial/index';
import { quantizedEqual } from '../domain/geometry/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  referencedVertexIds,
  withAggregateChildIds,
  withKindLabel,
  normalizeKindLabel,
  type Feature,
} from '../domain/feature';
import { getVertex, type Vertex } from '../domain/vertex';
import { compare as compareTime } from '../domain/time/normalized';
import { existingSliceAt } from '../domain/hierarchy/existence';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import { projectsEqual } from '../domain/persistence/serialize';
import {
  EDIT_OPERATION,
  editRejectionMessage,
  isRingHierarchyRejection,
  ringHierarchyViolationsIntroduced,
  ringShapeViolationsIntroduced,
  tagRejectionOperation,
} from './ring-hierarchy-gate';
import { CONSISTENCY_BINDING_TEXT } from './strings';
import { formatTimePoint } from './timeline/time-display';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';
import { labelledMakeCommand, changedHistoryFeatureIds } from './consistency-command';
import { type SpatialDetectorFor, detectAllOverlaps, introducedOverlapsDetector } from './consistency-overlap-detector';
import { applyResolutionAt, type StopOf } from './consistency-resolution';

/** The per-tool live binding the composition root injects as `startProcess`. */
export interface LiveConsistencyBinding<Snapshot> {
  readonly ports: ConsistencyPorts<DomainRoot, Snapshot>;
  readonly startProcess: (proposal: EditProposal<Snapshot>) => ProcessResult<DomainRoot>;
  /**
   * Build the U35 `applyResolutions` adapter for ONE paused proposal (FR-62 /
   * 受け入れ基準 5). The conflict-resolution modal collects policies and calls the
   * returned closure ONCE with all of them; it re-runs U13's fixed-order pipeline
   * + U06 differences over the LIVE root (read at call time, never a stale
   * capture — 教訓 5.6) bound to the SAME per-process ports `startProcess` uses
   * (detectSpatial / applyResolution rebound to the proposal time), so the public
   * no-op ports are never exercised. Returns a {@link ProcessResult}; it never
   * writes the store (the modal's onCommitted owns the single write).
   */
  readonly applyResolutionsFor: (
    proposal: EditProposal<Snapshot>,
  ) => (resolutions: readonly Resolution[]) => ProcessResult<DomainRoot>;
}

export type CreateLiveAddBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<AddSnapshot>;

export type CreateLiveKnifeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<SplitSnapshot>;

export type CreateLiveDrillBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<DrillSnapshot>;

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
) => LiveConsistencyBinding<FeatureSnapshot>;

export type CreateLiveMergeBinding = (
  access: DomainRootAccess,
) => LiveConsistencyBinding<MergeSnapshot>;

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
 * (apply-proposal.ts) is the one place that can still THROW on a degenerate
 * domain root (a split inheritor that is absent / not a leaf / missing from its
 * effective snapshot — only reachable from stale or repaired data, never from a
 * clean knife assembly). If that throw escaped `startProcess` it would unwind
 * through the controller's `save` (useAddTool.ts) BEFORE the discriminated-result
 * switch, so NO Japanese rejection would show and the transient session/draft
 * would not be cleaned up. We pin the contract here at the live seam: any
 * unexpected throw becomes the documented internal-error rejection the UI already
 * handles, carrying the original error as machine-readable `detail`.
 */
function runGuarded<S, Snapshot>(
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
 * 確定の口が投げた例外を断りに変える（{@link runGuarded} と {@link runResolutionsGuarded} の 2 か所が
 * 同じ 1 本を使う。片方だけ直すと、競合を解決したあとの確定だけ別の文になる）。
 *
 * 所属変更が後の年の形から直轄領を作れないとき・結合の結果地物の置き場から直轄領を作れないとき
 * （`AffiliationDirectDomainError`）と、結合の結果地物を置く
 * 上位領域が後の年に結果地物の下へ入って所属が輪になるとき（`MergeParentCycleError`。B217）・所属変更の行き先が
 * 後の年に移す地物の下へ入るとき（`AffiliationParentCycleError`）は、利用者が
 * 直せる入力の問題なので、年と地物の名前を入れた文で「制約に反する」断りにする。直轄領を作れない原因が、
 * 面情報の頂点が別の面情報の辺の途中に乗っている形（B198）なら、その 2 つの名前と直し方を言う。作れなかった年が
 * 確定の年（画面に出ている年）なら、どちらの文も年を言わず「○年へ行って」とも言わない（B198 の (2)。確定の年かは
 * 投げる側が持たせる `atCommitYear`）。ほかは想定外なので、今までどおり「内部エラー」の断り（開発者へ報告の案内）にする。
 */
export function rejectionOfThrow(error: unknown): RejectedResult {
  if (error instanceof AffiliationDirectDomainError) {
    const year = error.atCommitYear ? undefined : formatTimePoint(error.at);
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message:
        error.midEdge !== undefined
          ? msgAffiliationMidEdgeVertex(error.midEdge.vertexOwnerName, error.midEdge.edgeOwnerName, year, error.operation)
          : year === undefined
            ? msgAffiliationCommitYearDirectDomain(error.featureName, error.operation)
            : error.newFeatureStays
              ? msgNewFeatureStaysDirectDomain(year, error.featureName, error.operation)
              : msgAffiliationLaterDirectDomain(year, error.featureName, error.operation),
      detail: error.message,
    };
  }
  if (error instanceof AffiliationParentCycleError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgAffiliationParentCycle(formatTimePoint(error.at), error.targetName, error.destinationName),
      detail: error.message,
    };
  }
  if (error instanceof MergeParentCycleError) {
    return {
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgMergeParentCycle(formatTimePoint(error.at), error.parentName),
      detail: error.message,
    };
  }
  return {
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.Internal,
    message: MSG_INTERNAL_ERROR,
    detail: error instanceof Error ? error.message : String(error),
  };
}

const DELETE_COMMIT_KIND = defineCommandKind('u44-delete-commit');
const INTERVAL_COMMIT_KIND = defineCommandKind('u44-interval-commit');
/** 一括編集（まとめての種別付け）の識別子（増分 7 の中身 8）。 */
const BULK_EDIT_COMMIT_KIND = defineCommandKind('u44-bulk-edit-commit');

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
function checkTimeOver<Snapshot>(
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
    reason: { code: 'featureNotEffectiveAtTime', featureId: String(proposal.featureId) },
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
 * path (applyResolutionsFor) uses the SAME bound set so a confirm and a later
 * apply-resolutions over the same proposal see identical spatial detection (no
 * 二重真実源). The public `applyResolution` no-op is thus never reached.
 */
function bindPortsToProposal<Snapshot>(
  access: DomainRootAccess,
  base: ConsistencyPorts<DomainRoot, Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache?: TerminalShapeCache,
  detector: SpatialDetectorFor = detectAllOverlaps,
  stopOf?: StopOf,
): ConsistencyPorts<DomainRoot, Snapshot> {
  return {
    ...base,
    detectSpatial: detector(access, proposal, spatialCache),
    applyResolution: applyResolutionAt(access, proposal.anchorTime, stopOf),
  };
}

/**
 * Run U13's `applyResolutions` over the live root + the proposal-bound ports,
 * converting an unexpected port throw into a typed internal-error rejection
 * (same guard discipline as {@link runGuarded}; 教訓 5.26).
 */
function runResolutionsGuarded<Snapshot>(
  access: DomainRootAccess,
  base: ConsistencyPorts<DomainRoot, Snapshot>,
  proposal: EditProposal<Snapshot>,
  resolutions: readonly Resolution[],
  spatialCache?: TerminalShapeCache,
  detector?: SpatialDetectorFor,
  stopOf?: StopOf,
): ProcessResult<DomainRoot> {
  try {
    return orchestratorApplyResolutions(
      access.getRoot(),
      proposal,
      resolutions,
      bindPortsToProposal(access, base, proposal, spatialCache, detector, stopOf),
    );
  } catch (error) {
    return rejectionOfThrow(error);
  }
}

/**
 * Build the per-proposal `applyResolutions` closure that ACCUMULATES policies by
 * conflict id across successive modal rounds (the stopping-property fix, 教訓 5.2 /
 * 5.5 / 受け入れ基準 7).
 *
 * WHY (re-競合 oscillation): the U13 orchestrator re-runs the WHOLE fixed-order
 * pipeline from the LIVE baseline on every `applyResolutions` call (nothing is
 * committed mid-flow — 教訓 5.22). If resolving c1 introduces a new conflict c2,
 * the modal's next apply sends ONLY c2's policy; the orchestrator re-applies the
 * proposal to the baseline, re-detects c1 (unchanged baseline geometry), and —
 * with no policy for c1 — returns c1 as still-unresolved AGAIN. The two rounds
 * would then oscillate (c1 ⇄ c2) without ever converging.
 *
 * The fix is to remember every policy the user has chosen for THIS paused
 * proposal and pass the CUMULATIVE set on each retry, so an earlier-resolved
 * conflict stays resolved while the new round adds the fresh policy. A later
 * choice for the same conflict id replaces the earlier one (選び直し, FR-63). The
 * accumulator is private to one paused proposal and is dropped with the closure
 * when the modal commits / cancels (no cross-edit leak).
 */
function createAccumulatingApply<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  proposal: EditProposal<Snapshot>,
  spatialCache?: TerminalShapeCache,
  detector?: SpatialDetectorFor,
  stopOf?: StopOf,
): (resolutions: readonly Resolution[]) => ProcessResult<DomainRoot> {
  const accumulated = new Map<string, Resolution>();
  return (resolutions) => {
    for (const r of resolutions) accumulated.set(r.conflictId, r);
    const all = [...accumulated.values()];
    const result = runResolutionsGuarded(access, ports, proposal, all, spatialCache, detector, stopOf);
    // 板の中で断られたときも、どの面のどの年の形かを言う（板は `message` をそのまま出す）。
    return result.status === PROCESS_STATUS.Rejected ? { ...result, message: editRejectionMessage(result) } : result;
  };
}

/** 道具ごとの束ねが {@link assembleLiveBinding} に渡す切り替え。 */
interface LiveBindingOptions<Snapshot> {
  /**
   * 重なりの検出。既定は {@link introducedOverlapsDetector}（形の変わった面の、増えた重なりだけ）。
   * 編集の束ねだけが `'all'` を渡し、既定の検出（{@link detectAllOverlaps}）で動く。
   */
  readonly detection?: 'introduced' | 'all';
  /**
   * 提案ごとの口（分割・穴あけは、分けた片だけを見る形の関門を提案から作る）。省略すると束ねの口のまま。
   * 返す `ports` は束ねの口のまま。
   */
  readonly portsFor?: (proposal: EditProposal<Snapshot>) => ConsistencyPorts<DomainRoot, Snapshot>;
  /** 確定と解決の両方の断りを「この形を確定しませんでした…」にする（追加・分割・穴あけ。{@link withCreateRefusalMessage}）。 */
  readonly createRefusal?: boolean;
}

/**
 * 道具ごとの束ねの組み立て（追加・編集・形を変える編集・分割・穴あけ・結合・所属変更の 7 つが同じ手順で使う）。
 * 確定（`startProcess`）は確定の時点の根を読み（教訓 5.6）、提案に結び付けた口で U13 を走らせる。解決
 * （`applyResolutionsFor`）は同じ口・同じ検出で方針を積み重ねる（{@link createAccumulatingApply}）。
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
  const portsFor = options.portsFor ?? (() => ports);
  const spatialCache = createTerminalShapeCache();
  const detector = options.detection === 'all' ? undefined : introducedOverlapsDetector(createTerminalShapeCache());
  const finish = options.createRefusal === true ? withCreateRefusalMessage : undefined;
  return {
    ports,
    startProcess: (proposal) => {
      const result = runGuarded(
        access.getRoot(),
        proposal,
        bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector),
      );
      return finish === undefined ? result : finish(result);
    },
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(access, portsFor(proposal), proposal, spatialCache, detector);
      return finish === undefined ? apply : (resolutions) => finish(apply(resolutions));
    },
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
      settleParentAfterAdd(
        applyAddProposal(current, proposal, calendar),
        proposal.featureId,
        proposal.anchorTime,
        calendar,
      ),
    checkTime: checkTimeOver,
    checkConstraints,
    detectSpatial: (resultState) => {
      // detectSpatial needs the proposal time; the orchestrator only passes the
      // result state, so we re-derive the time from the latest add (the only
      // committed time is the anchor). We bind per-process below instead.
      void resultState;
      return [];
    },
    // 吸着した頂点が後の年に吸着先と一緒に動く（所有者の裁定 2026-11-08）ので、描いた年には正しい輪が
    // 後の年で自分と交わることがある。形を変える編集と同じ関門で、確定する形の新しい自己交差・長さ 0 の
    // 辺を断る（先に吸着してから吸着先を動かす順では編集の関門が断るので、順番によらず同じ）。
    checkBeforeCommit: (finalState) => ringShapeViolationsIntroduced(access.getRoot(), finalState),
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Add),
  };
  // 足した面の重なりを、その面が効く後の年まで見る（B129）。形を変える編集と同じ検出。
  return assembleLiveBinding(access, ports, { createRefusal: true });
};

/**
 * 追加・分けるの確定が形の関門（`checkBeforeCommit`）で断られたとき、文を「この形を確定しませんでした…」にする。
 * 道具は `message` をそのまま出すので、ここで決める（「動かした形を…」は頂点の道具の文）。関門の違反でなければ
 * そのまま返す。
 */
function withCreateRefusalMessage(result: ProcessResult<DomainRoot>): ProcessResult<DomainRoot> {
  if (result.status !== PROCESS_STATUS.Rejected || !isRingHierarchyRejection(result)) return result;
  const tagged = tagRejectionOperation(result, EDIT_OPERATION.Create);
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
): ConsistencyPorts<DomainRoot, FeatureSnapshot> {
  return {
    applyProposal: (current, proposal) => applyEditProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    // 増分 8E（G-14）: 穴・飛び地の形を **この編集で新しく壊した** なら確定させない。
    // 頂点のドラッグ・辺からの頂点の追加・頂点の削除・面の移動は、どれもこの束ねを通る。
    // 以前は空を返していたので、穴の頂点を隣の穴の中へ入れた形がそのまま記録された。
    checkConstraints: (resultState) => {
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
    // 1 本の輪の自己交差と長さ 0 の辺（FR-32。集約地物の移動で、不動の頂点を挟んで動く頂点が向こう側へ
    // 越えると自己交差する）。新しくできたものだけを止める。**確定する形にだけ掛ける**（B127。所有者の
    // 決定）: 重なりの板が出る引きでは解決のあとの形を見る。共有頂点を引かれた隣の輪郭が交わる形は
    // 解決で消えることが多いので、板の前で断ると利用者は解決を選べない。解決のあとに残れば断る。
    checkBeforeCommit: (finalState) => ringShapeViolationsIntroduced(access.getRoot(), finalState),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    // **確定経路ごとに違う label**（増分 2）。素性欄の保存は「その年の錨を上書き」と
    // 「その年に錨を新設」で意味がまるで違うのに、状態行にはどちらも「素性の変更を
    // 行いました」としか出なかった。**何が起きたのか読み取れない**ので、呼び出し側が
    // 行き先に合わせて label を渡す（既定は従来どおり素性の変更）。
    makeCommand: labelledMakeCommand(label ?? UI_COMMAND_LABEL.Edit),
  };
}

export const createLiveEditBinding: CreateLiveEditBinding = (access, label) =>
  assembleLiveBinding(access, editPorts(access, label), { detection: 'all' });

/**
 * 形を変える編集の束ね（B97 の輪郭の道具、B98 の頂点のドラッグ・面の移動・辺からの頂点の追加）。
 * 編集の束ねと同じ手順で、検出だけ {@link introducedOverlapsDetector}（形の変わった面の、増えた
 * 重なりだけ）。板を出す確定と板の適用が同じ検出を見る（FR-29 / FR-62）。
 */
export const createLiveShapeEditBinding: CreateLiveShapeEditBinding = (access, label) =>
  assembleLiveBinding(access, editPorts(access, label));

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
 * Build the live knife/split binding (U26 → U13). `applyProposal` is U44's
 * {@link applySplitProposal} (inheritor update + new feature) bound to the active
 * calendar; the other ports mirror the add binding.
 */
export const createLiveKnifeBinding: CreateLiveKnifeBinding = (access) => {
  const ports: ConsistencyPorts<DomainRoot, SplitSnapshot> = {
    applyProposal: (current, proposal) => applySplitProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Split),
  };
  // 新しい片が使い回した頂点は後の年に隣と一緒に動く（B154。所有者の裁定 2026-11-08）ので、追加と同じ
  // 関門で、確定する形の新しい自己交差・長さ 0 の辺を断る。見るのは **分けた片（継承先と新しい片）だけ**。
  // もとから自分の辺に頂点が触れている隣の面では、
  // 切り口で辺が 2 つに割れて「触れている辺の組」が増え、関門が交差が増えたと読んで断った（GPT の審査）。
  const portsFor = (proposal: EditProposal<SplitSnapshot>): ConsistencyPorts<DomainRoot, SplitSnapshot> => {
    const pieces = new Set<FeatureId>([
      proposal.snapshot.inheritorFeatureId,
      ...(proposal.snapshot.newFeatures ?? [proposal.snapshot.newFeature]).map((f) => f.id),
    ]);
    return {
      ...ports,
      checkBeforeCommit: (finalState) => {
        const before = access.getRoot();
        const brokenShapes = ringShapeViolationsIntroduced(before, finalState).filter((v) => pieces.has(v.featureId));
        if (brokenShapes.length > 0) return brokenShapes;
        // B85: 共有辺の切り口を丸めると、隣の面や過去の錨でも外周がずれて穴がはみ出すことがある。
        // 分けた片に限らず、変わった錨だけを既存の関門で比べ、新しくできた違反だけを断る。
        return ringHierarchyViolationsIntroduced(before, finalState, pieces);
      },
    };
  };
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true });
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
  const ports: ConsistencyPorts<DomainRoot, DrillSnapshot> = {
    applyProposal: (current, proposal) => applyDrillProposal(current, proposal, calendar),
    checkTime: checkTimeOverExisting,
    checkConstraints,
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Drill),
  };
  // 新しくできた地物が、範囲に重なった元の外周の角を使い回すと、その角は後の年に隣と一緒に動く（分割の新しい片と
  // 同じ。B154）。分割と同じ関門で、確定する形の新しい自己交差・長さ 0 の辺を断る。見るのは、穴をあけた元の地物と
  // 新しくできた地物だけ（隣の面は、共有辺の途中に頂点が入るだけで形は変わらない）。
  const portsFor = (proposal: EditProposal<DrillSnapshot>): ConsistencyPorts<DomainRoot, DrillSnapshot> => {
    const pieces = new Set<FeatureId>([proposal.snapshot.originalFeatureId, proposal.snapshot.newFeature.id]);
    return {
      ...ports,
      checkBeforeCommit: (finalState) =>
        ringShapeViolationsIntroduced(access.getRoot(), finalState).filter((v) => pieces.has(v.featureId)),
    };
  };
  return assembleLiveBinding(access, ports, { portsFor, createRefusal: true });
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
  const ports: ConsistencyPorts<DomainRoot, MergeSnapshot> = {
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
  return assembleLiveBinding(access, ports);
};

/**
 * Build the live 所属変更 (reparent / affiliation-change) binding (U28 → U13).
 * `applyProposal` is U44's {@link applyAffiliationProposal} (reparent the targets +
 * create新上位領域 + auto-prune emptied aggregates over the project's histories at the
 * anchor time) bound to the active calendar; the other ports mirror the merge binding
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
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: labelledMakeCommand(UI_COMMAND_LABEL.Affiliation),
  };
  return assembleLiveBinding(access, ports);
};

// --- U31 全錨削除 → DomainRoot whole-state-swap (FR-41 / FR-73 / FR-85) -------
//
// WHY THIS FILE (integration honesty, 教訓 5.7「ロジックがあっても UI から呼ばれず
// 機能しない状態を作らない」): U31 (src/domain/deletion) implements the indivisible
// 全錨 delete (sweep 全時間軸 + 双方向参照掃除 + 空集約の連鎖剪定, FR-41 / FR-35) as a
// pure {@link createDeleteFeatureCommand} over a flat {@link DeletionState} (an ordered
// anchor list). The LIVE truth root is U14's {@link DomainProject} (per-feature
// histories, each its own anchor series). This adapter is the ONE place that maps
// between the two so the 編集→削除 menu / Delete キー / (future) プロパティ削除ボタン all
// drive the SAME pure U31 logic — a single truth source for deletion (§4 / 教訓 5.30),
// never a second hand-rolled removal path.
//
// The map is positional: every anchor across every history is flattened in a stable
// (history, entry) order into the DeletionState; U31 rewrites each anchor in place
// (same id, same order) and may PRUNE features out of a snapshot; the swept anchors
// are folded back into their originating entries (start/end preserved), and a history
// whose every anchor snapshot is left empty is dropped wholesale (its feature ceased
// to exist across the whole timeline — 教訓 5.6 集約の連鎖消滅 / no幽霊 history).
// 2026-10-03: この写像と「束」（その時刻に全系列で効いている地物）への載せ方は
// ドメインの `deletion/bundle.ts`（deleteFeatureFromHistories）へ移した。ここは命令に
// 包むだけである。

/**
 * Build the indivisible 全錨 delete command for `targetId` over the live root, or
 * `null` when the feature is absent everywhere (a no-op the caller must NOT push —
 * 教訓 5.24 no幽霊 undo entry). The returned command is the SAME whole-state-swap
 * shape that {@link makeCommand} uses for add / knife / edit commits, so it records as
 * ONE undo unit and its CommandResult drives selection re-resolution identically
 * (教訓 5.11 / 5.23): the deleted ids drop out of selection, undo brings them back.
 */
export function createDeleteFeatureCommandForRoot(
  root: DomainRoot,
  targetId: FeatureId,
): Command<DomainRoot> | null {
  // 「その時刻の全系列の束」での掃除（所有者の裁定 2026-09-07）は、ドメインの {@link deleteFeatureFromHistories} が
  // 1 か所で持つ（子・孫の記録はそれぞれ自分の歴史の錨にあるので、対象の歴史を落としても一緒には消えない。B58）:
  //   1. 消える親を指す子の parentId は同じ操作の掃除が外す（裁定「子は最上位へ」）。
  //   2. 錨ごとに、その錨を「その時刻に全系列で効いている地物の束」に載せて U31 の
  //      掃除＋連鎖剪定を走らせる。錨 1 枚だけを見ると、子が自分の系列を持つ集約地物
  //      （外へ移した子の行き先・連邦化で作った集約地物）が「下位領域を全部失った」と
  //      読まれて消えていた。
  //   3. 掃除した錨を元の系列・元の位置へ書き戻し、全部の錨が空になった系列は落とす。
  // 取り消しは構築時の root をそのまま戻す。
  const planned = deleteFeatureFromHistories(root.histories, targetId, calendar);
  if (planned === null) return null;
  const histories = planned.histories;

  // SPREAD to preserve ALL of root's fields — including the optional
  // DomainProject.uiSettings (FR-109/110). A `{ histories, settings, baseMap }` literal
  // silently DROPS uiSettings, so a 全錨削除 on a loaded project carrying a persisted
  // palette would lose it — paletteFromRoot then falls back to DEFAULT and the delete's
  // own auto-recolor (and every later one) paints with the wrong palette (Codex F1).
  const finalState: DomainRoot = { ...root, histories };

  // 全部の年の削除は、対象と連鎖で消えた集約地物を選択から外すため、掃除が返す deleted を使う。
  // 掃除の survived は残った系列の持ち主すべて。命令の通知には makeCommand と同じく、記録が
  // 変わった地物だけを含める（B387）。削除の対象自身は deleted に入る。
  const { deleted } = planned;
  const changed = changedHistoryFeatureIds(root, finalState);
  const survived = new Set<DomainId>();
  for (const id of changed) {
    if (planned.survived.has(id)) survived.add(id);
  }
  // 取り消しは消えた地物を生まれた地物として言うので、選択の洗い直しが選び直せる。
  const forward: CommandResult = createCommandResult({ deleted, survived });
  return createStateSwapCommand(DELETE_COMMIT_KIND, UI_COMMAND_LABEL.Delete, root, finalState, forward);
}

// --- HB3-12 存続期間編集 → DomainRoot whole-state-swap (FR-54〜FR-59 / FR-73) -----
//
// WHY THIS EXISTS (integration honesty, 教訓 5.7「ロジックがあっても UI から呼ばれず
// 機能しない状態を作らない」): U09 (src/domain/anchor-series) implements changeStart /
// setEnd / deleteAnchor — moving WHEN a feature appears / disappears on the time axis —
// as pure, unit-tested ops, but NOTHING called them. The property panel showed存続期間
// bars (FR-84) read-only; editing 開始年/終了年 in 基本情報 only stored cosmetic
// attributes and never drove the actual anchor interval (the BasicAttributes are part of
// the SNAPSHOT, which applyEditProposal rewrites; the existence interval is the
// AnchorEntry start/end, which only these three U09 ops touch). This adapter is the ONE
// place that maps a UI {@link AnchorIntervalEditIntent} onto the right U09 op over the
// LIVE root, mirroring {@link createDeleteFeatureCommandForRoot}: a whole-state-swap
// command recorded as ONE undo unit whose CommandResult drives selection re-resolution.

/** The outcome of building an存続期間 command: a swap command, or a typed rejection. */
export type AnchorIntervalCommandResult =
  | {
      readonly ok: true;
      readonly command: Command<DomainRoot>;
      /**
       * 下位領域を全て失ったので、その年から一緒に終わった集約地物（手直し 3 回目 1-1）。
       * 呼び手は黙らずに状態行へ出す（締め D）。
       */
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域（5 回目の 1-1）。 */
      readonly restored: readonly RestoredChild[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason };

/** 同じ時刻か（粒度まで同じ。500年 と 500年1月 は別の値として扱う＝粒度を落とす・上げる編集は変更）。 */
function sameTimePoint(a: TimePoint | null, b: TimePoint | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.granularity !== b.granularity || a.year !== b.year) return false;
  if (a.granularity === 'year' || b.granularity === 'year') return true;
  if (a.month !== b.month) return false;
  return a.granularity !== 'yearMonthDay' || b.granularity !== 'yearMonthDay' || a.day === b.day;
}

/**
 * 開始・終了を **今と同じ値に置き直す**編集か（バグ狩り 2026-11-08-5 の 1-2）。もう継続中の錨で
 * ［継続中にする］を押す、開始の欄をそのまま［反映］する、が当たる。何も変わらない手を取り消しの
 * 1 手として積まず、未保存の印も付けない（教訓 5.24。素性欄の保存の `isNoOpEdit` と同じ関門）。
 * 錨が見つからなければ false（組み立てが `anchorNotFound` で断る）。
 */
function intervalIntentChangesNothing(root: DomainRoot, intent: AnchorIntervalEditIntent): boolean {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd && intent.op !== ANCHOR_INTERVAL_OP.ChangeStart) return false;
  const entry = root.histories
    .find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  if (entry === undefined) return false;
  return intent.op === ANCHOR_INTERVAL_OP.SetEnd
    ? sameTimePoint(entry.end, intent.newEnd)
    : sameTimePoint(entry.start, intent.newStart);
}

/**
 * Run the U09 op named by `intent` against `series`, returning the new series or the
 * U09 rejection reason verbatim (so the UI surfaces the domain's own testable reason —
 * 教訓 5.26 — rather than a generic failure). The anchor id is the routing key; an
 * unknown id yields U09's `anchorNotFound`.
 */
function runIntervalOp(
  series: AnchorSeries,
  intent: AnchorIntervalEditIntent,
  anchorId: AnchorId,
): SeriesResult {
  switch (intent.op) {
    case ANCHOR_INTERVAL_OP.ChangeStart:
      return changeStart(series, anchorId, intent.newStart, calendar);
    case ANCHOR_INTERVAL_OP.SetEnd:
      return setEnd(series, anchorId, intent.newEnd, calendar);
    case ANCHOR_INTERVAL_OP.EndHere:
      // その年から先の、途切れずに続いている記録をまとめて終わらせる（手直し 3 回目）。
      return endRunAt(series, intent.featureId, anchorId, intent.at, calendar);
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      // 以前の三項の連鎖と同じく、知らない操作は錨を消す側へ落とす（型の上では起きない）。
      return deleteAnchor(series, anchorId, calendar);
  }
}

/**
 * 存続期間の編集を当てた根の空打ち（記録はしない。押す前の板が使う）。確定と同じ 1 本
 * （{@link editIntervalState}）を通すので、板の文と確定の結果が食い違わない（1-3・B78）。
 */
export function previewAnchorIntervalForRoot(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): ReturnType<typeof editIntervalState> {
  return editIntervalState(root, intent);
}

/** 存続期間の編集を当てた根（記録はしない）。組み立てと確定の手続きが同じ 1 本を通る。 */
function editIntervalState(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
):
  | {
      readonly ok: true;
      readonly finalState: DomainRoot;
      /** 書き換えた地物の一覧（確定のコマンドが言う）。編集した地物・所属を外した／戻した下位領域・土地の変わった上位領域と直轄領。 */
      readonly touched: readonly FeatureId[];
      readonly promoted: readonly FeatureId[];
      readonly cascaded: readonly CascadedEnd[];
      readonly restored: readonly RestoredChild[];
      readonly leafPeriods: readonly LeafPeriod[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason } {
  if (intervalIntentChangesNothing(root, intent)) return { ok: false, reason: { code: 'noChange' } };
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) {
    const series = root.histories.find((h) => h.featureId === intent.featureId)?.series;
    if (series !== undefined) {
      const refusal = endHereSurvivalRefusal(
        series, intent.featureId, intent.at, calendar, () => liveExistenceIndex(root, calendar), root.histories, intent.anchorId,
      );
      if (refusal === 'endHereNoSurvivingPeriod') return { ok: false, reason: { code: refusal } };
    }
  }
  const edited = editFeatureInterval(
    root.histories,
    intent.featureId,
    (series) => runIntervalOp(series, intent, intent.anchorId),
    calendar,
    // 延ばした期間を末端地物にするときの頂点・輪の採番で、吸着の書き置きが指す頂点 id も避ける（記録には無い id。
    // 同じ id を別の頂点に振ると、書き置きがその頂点を指してしまう。B213。B74 の審査）。
    { avoidIds: collectRawIds(root) },
  );
  if (!edited.ok) {
    return { ok: false, reason: edited.reason ?? { code: 'anchorNotFound', id: intent.anchorId } };
  }
  // **編集の結果の記録が、編集の前と同じなら断る**（教訓 5.24。何も変わらない手を取り消しの 1 手として積まない）。
  // 集約地物の、下位領域の一覧だけが 1 つ前と違う歴史の錨（所属変更が一覧を変えるために作った歴史の錨）を消すと、
  // 1 つ前の歴史の錨が延びるが、その年からの一覧を実際の所属に揃える（B255）ので、同じ年に同じ中身の歴史の錨が
  // またでき、記録は消す前と同じになる。押す前の空打ちも確定もこの 1 本を通るので、予告と確定が同じ答えを出す。
  if (sameRecords(root, edited.histories)) {
    if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) {
      return { ok: false, reason: { code: 'startLeavesRecordsUnchanged' } };
    }
    return {
      ok: false,
      reason: { code: intent.op === ANCHOR_INTERVAL_OP.Delete ? 'deleteChangesNothing' : 'noChange' },
    };
  }
  return {
    ok: true,
    finalState: { ...root, histories: edited.histories },
    touched: [intent.featureId, ...edited.promoted, ...edited.restored.map((r) => r.featureId), ...edited.landRewritten],
    promoted: edited.promoted,
    cascaded: edited.cascaded,
    restored: edited.restored,
    leafPeriods: edited.leafPeriods,
  };
}

/**
 * 存続期間の編集の前後の記録が同じか（{@link editIntervalState} の「何も変わらない」の関門）。編集が触らなかった歴史は
 * 同じ参照のまま返るので、参照の違う歴史だけを中身で比べる（実データでも、触った数本だけを比べる）。次の 2 つの違いは
 * 「変わった」と数えない（どちらも画面に出ない。画面に出るのは年と中身）。
 * - **歴史の錨の id**: 消した歴史の錨と同じ年に揃え直しでできる歴史の錨は、中身が同じでも id が違うことがある（消した
 *   歴史の錨が、利用者が作って後から一覧だけ変わったものだったとき）。
 * - **下位領域の一覧の並び**: 一覧は下位領域の側の所属の写しで、揃え直しは 1 つ前の歴史の錨の並びに足りない下位領域を
 *   後ろへ足して作る。所属変更が書いた並び（移ってきた下位領域が先頭）とは順が違うことがある。
 */
function sameRecords(root: DomainRoot, after: readonly FeatureHistory[]): boolean {
  const before = root.histories;
  if (before.length !== after.length) return false;
  /** 比べるための形: 歴史の錨の id は `ids` の同じ位置のもの、集約地物の下位領域の一覧は並べ直したもの。 */
  const comparable = (history: FeatureHistory, ids: FeatureHistory): FeatureHistory => ({
    featureId: history.featureId,
    series: {
      entries: history.series.entries.map((entry, k) => ({
        ...entry,
        anchor: createAnchor(
          ids.series.entries[k]!.anchor.id,
          createAnchorSnapshot(
            entry.anchor.snapshot.features.map((f) =>
              f.kind === FEATURE_KIND.Aggregate ? withAggregateChildIds(f, [...f.childIds].sort()) : f,
            ),
            entry.anchor.snapshot.vertices,
          ),
        ),
      })),
    },
  });
  const was: FeatureHistory[] = [];
  const now: FeatureHistory[] = [];
  for (let i = 0; i < after.length; i += 1) {
    const a = before[i]!;
    const b = after[i]!;
    if (a === b) continue;
    if (a.featureId !== b.featureId || a.series.entries.length !== b.series.entries.length) return false;
    was.push(comparable(a, a));
    now.push(comparable(b, a));
  }
  if (was.length === 0) return true;
  const shell = (histories: readonly FeatureHistory[]): DomainRoot => ({ ...root, histories });
  return projectsEqual(shell(was), shell(now));
}

/**
 * Build the存続期間編集 command for `intent` over the live root, or a typed rejection
 * (HB3-12). **記録はこれでなく {@link createLiveIntervalBinding} を通す**（B131）: これは組み立てだけで、
 * 後の年の重なりも頂点の座標の食い違いも見ない。押す前の影響の数え上げ（空打ち）と単体の検査が使う。 The target feature's OWN {@link FeatureHistory} carries its anchor series
 * (U09); we run the matching U09 op (changeStart / setEnd / deleteAnchor) on it and swap
 * the project's histories with the updated series. The feature SURVIVES (its identity is
 * unchanged — only its existence interval moved), so the command reports it as survived,
 * which re-resolves selection without dropping it (教訓 5.11). Recorded as ONE undo unit
 * via the SAME whole-state-swap shape add / knife / edit / delete commits use.
 *
 * A feature whose own history is not found, or whose U09 op is rejected (the sole-anchor
 * delete guard INV-5, start≥end, out-of-range time, …) returns `{ ok: false, reason }`
 * so the host surfaces an honest message and pushes NO command (no幽霊 undo entry,
 * 教訓 5.24). Pure with respect to the root (returns a NEW project).
 */
export function createAnchorIntervalCommandForRoot(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): AnchorIntervalCommandResult {
  // 記録の置き場（司令塔の決定 (2)）と所属の記録（増分 7 の手直し 2 回目）:
  // 存続期間を動かして地物が **居なくなる区間**では、
  //   - その区間の中だけ、この地物を指している直接の子の親を外す（区間の外・別の親を指す
  //     錨は触らない。孫は外さない）、
  //   - この地物の親の子の並びを時刻ごとの実際の所属に揃える（揃えないと、アプリが
  //     書いたファイルを開き直すと `child-parent-mismatch` で修復を聞かれていた）。
  // 押す前の影響の板（`App.endFeatureHere`）も同じ `editFeatureInterval` で数える。
  const edited = editIntervalState(root, intent);
  if (!edited.ok) return edited;

  // The feature's identity is unchanged — only its existence interval moved — so it
  // SURVIVES; report it touched so selection re-resolves against the new interval (a
  // feature whose start moved past the current time will be dropped by the existence
  // re-validation funnel, exactly as a time move would, 教訓 5.11). Symmetric execute /
  // undo (教訓 5.23): the root is immutable so the swap replays deterministically.
  return {
    ok: true,
    command: intervalSwapCommand(root, edited.finalState, edited.touched),
    cascaded: edited.cascaded,
    restored: edited.restored,
  };
}

/**
 * 存続期間の編集の取り消し単位（根を丸ごと入れ替える）。触った地物を生き残りとして言う（選択はその地物の新しい区間で
 * 洗い直す。教訓 5.11）。上位領域の作り替えで生まれる・無くなる直轄領は、生まれた・消えた地物として言い、取り消しでは
 * 逆にする。触った地物が 1 つなら、元に戻す枠がその地物の名前を言える（`soleTouchedFeatureName`）。
 */
function intervalSwapCommand(
  root: DomainRoot,
  finalState: DomainRoot,
  touched: readonly DomainId[],
): Command<DomainRoot> {
  const before = new Set<DomainId>(root.histories.map((h) => h.featureId));
  const after = new Set<DomainId>(finalState.histories.map((h) => h.featureId));
  const created = touched.filter((id) => !before.has(id));
  // 子の錨を消したとき、連鎖で消える上位領域は編集の touched に載らないことがある（B269）。
  // 見ている年から消えるだけの地物とは区別し、歴史そのものがなくなった地物を通知する。
  const deleted = [...before].filter((id) => !after.has(id));
  const survived = touched.filter((id) => before.has(id) && after.has(id));
  const forward: CommandResult = createCommandResult({ survived, created, deleted });
  return createStateSwapCommand(INTERVAL_COMMIT_KIND, UI_COMMAND_LABEL.Interval, root, finalState, forward);
}

/**
 * FR-100 — the auto-recolor ANCHOR TIME for a 存続期間編集 commit: the time at which
 * the commit's structural change takes effect on the map (コマンドの anchorTime; NOT
 * store.currentTime — an interval edit's effective time can differ from the view
 * time). The recolor funnel evaluates adjacency at ONE instant, so we pick the
 * boundary the op moved:
 *   - ChangeStart → the NEW start (the feature newly appears / stops appearing there);
 *   - SetEnd(newEnd≠null) → the new end (the feature stops being effective from it);
 *   - SetEnd(null=継続中) / Delete → the target anchor's OWN start, resolved from the
 *     PRE-edit root (the earliest instant the op's effect is observable);
 *   - unresolvable anchor → `fallback` (the caller's current time — the honest
 *     best-effort default; the op itself is rejected upstream in that case anyway).
 * Pure; owned here beside {@link createAnchorIntervalCommandForRoot} so the command
 * and its recolor time share one source (教訓 5.29 / 5.30).
 */
export function anchorIntervalRecolorTime(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
  fallback: TimePoint,
): TimePoint {
  if (intent.op === ANCHOR_INTERVAL_OP.ChangeStart) return intent.newStart;
  if (intent.op === ANCHOR_INTERVAL_OP.SetEnd && intent.newEnd !== null) return intent.newEnd;
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return intent.at;
  const entry = root.histories
    .find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  return entry?.start ?? fallback;
}

/** 末端地物の錨の終了を延ばすときだけ、名前を引く時点を延ばした区間の始まりにする（B392）。 */
export function anchorIntervalUndoLabelTime(
  root: DomainRoot,
  intent: AnchorIntervalEditIntent,
): TimePoint | undefined {
  if (intent.op !== ANCHOR_INTERVAL_OP.SetEnd || intent.newEnd === null) return undefined;
  const entry = root.histories.find((h) => h.featureId === intent.featureId)
    ?.series.entries.find((e) => e.anchor.id === intent.anchorId);
  if (entry === undefined || entry.end === null ||
      compareTime(entry.end, intent.newEnd, calendar) >= 0) return undefined;
  return entry.anchor.snapshot.features.some((f) => f.id === intent.featureId && f.kind === FEATURE_KIND.Leaf)
    ? entry.end
    : undefined;
}

// --- B131 存続期間の編集を、ほかの編集と同じ確定の手続きに通す ------------------------
//
// 存続期間の編集は形を書き換えないが、地物が居る年が変わる。居るようになった年に別の面と重なることも、
// 同じ頂点 id を別の座標で持つ地物と並ぶこともある。以前は組み立て（`createAnchorIntervalCommandForRoot`）を
// そのまま記録していたので、どちらも確定して、開き直すと読み込みの検査が言っていた。
//
// - 重なりは、形を変える編集と同じ検出（`introducedOverlapsDetector`。増えた重なりだけを、その編集が効く
//   後の年まで）で板を出す。解決の削りは、ほかの編集と同じく重なりを見つけた切れ目の年に掛ける
//   （`applyResolutionAt`。その年に錨が無ければ錨を作り、重なりの終わる年で錨を割って止める）。伸ばした地物の
//   前の年の形は変わらない。
// - 座標の食い違いは板では解けない（どちらの座標を正とするかは重なりの優先と別の話で、片方を書き換えると
//   利用者が触っていない年の形が変わる）。ほかの確定は書き込むときに食い違いを作らない作りで避けているが
//   （吸着と板の溶接の後追い `followCitedVerticesAt`・座標の引き継ぎ）、存続期間の編集は形を書かないので
//   避けようが無い。
//   だから断って、どの地物のどの年かを状態行で言う。

/** 存続期間の編集の提案の中身。組み立ては先に済ませ（U09 の断りを型のまま返すため）、結果の根を運ぶ。 */
export interface IntervalSnapshot {
  readonly intent: AnchorIntervalEditIntent;
  /** 組み立てた時の根と、その結果。板の適用のときに根が変わっていれば組み立て直す。 */
  readonly base: DomainRoot;
  readonly finalState: DomainRoot;
  /** 確定で生き残りとして言う地物（対象と、最上位になった子・上位領域の下へ戻った子）。 */
  readonly touched: readonly FeatureId[];
}

/** 存続期間の編集を確定の手続きに掛けた結果。組み立てが断ったら U09 の理由をそのまま返す。 */
export type IntervalProcessStart =
  | { readonly ok: false; readonly reason: IntervalRejectReason }
  | {
      readonly ok: true;
      /** 確定した・板で止まった・断った（断りの `message` はそのまま状態行へ出せる文）。 */
      readonly result: ProcessResult<DomainRoot>;
      /** 止まったときに、板の適用の口（{@link LiveIntervalBinding.applyResolutionsFor}）へ渡す提案。 */
      readonly proposal: EditProposal<IntervalSnapshot>;
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻した下位領域（5 回目の 1-1）。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 編集した集約地物の、延ばした期間のうち下位領域の居ない区間を末端地物にしたもの（B74。古い順）。画面の一番下の
       * 行が言う。
       */
      readonly leafPeriods: readonly LeafPeriod[];
    };

export interface LiveIntervalBinding {
  readonly start: (intent: AnchorIntervalEditIntent) => IntervalProcessStart;
  readonly applyResolutionsFor: (
    proposal: EditProposal<IntervalSnapshot>,
  ) => (resolutions: readonly Resolution[]) => ProcessResult<DomainRoot>;
}

/**
 * 存続期間の編集が地図に効き始める最初の年（確定の手続きはこの年から後ろの切れ目を見る）。編集の前の根で、
 * 開始・終わりのうち早いほうを取る。終わりを外して伸ばすなら元の終わり（そこから居るようになる）、開始を前へ
 * 動かすなら新しい開始、錨を消すならその錨の開始（そこから前の錨が続く）、終わらせるならその年。
 */
function intervalEffectTime(root: DomainRoot, intent: AnchorIntervalEditIntent): TimePoint {
  if (intent.op === ANCHOR_INTERVAL_OP.EndHere) return intent.at;
  const entries = root.histories.find((h) => h.featureId === intent.featureId)?.series.entries ?? [];
  const i = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const entry = entries[i];
  // 錨が見つからなければ組み立てが断っている。念のため配色の年と同じ年にする。
  if (entry === undefined) return anchorIntervalRecolorTime(root, intent, timePointYear(0));
  const earlier = (a: TimePoint, b: TimePoint): TimePoint => (compareTime(a, b, calendar) <= 0 ? a : b);
  switch (intent.op) {
    case ANCHOR_INTERVAL_OP.ChangeStart:
      return earlier(entry.start, intent.newStart);
    case ANCHOR_INTERVAL_OP.SetEnd: {
      const before = effectiveEnd(entries, i, calendar);
      const after = intent.newEnd ?? entries[i + 1]?.start ?? null;
      if (before === null) return after ?? entry.start;
      return after === null ? before : earlier(before, after);
    }
    case ANCHOR_INTERVAL_OP.Delete:
    default:
      return entry.start;
  }
}

/**
 * 編集の前（`before`）と後（`after`）で、その系列の効いている錨が変わった区間（後で存在する所だけ）。
 * 存続期間の編集で **新しく効くようになった区間**（前へ動かした分・伸ばした分・消した錨の後を前の錨が
 * 埋める分）にあたる。両方の境目で区切った区間ごとに、効いている錨（同じオブジェクトか）を比べる。
 */
function newlyEffectiveSpans(before: FeatureHistory | undefined, after: FeatureHistory): readonly TimeInterval[] {
  const cuts = distinctAnchorTimes(before === undefined ? [after] : [before, after], calendar);
  const spans: { start: TimePoint; end: TimePoint | null }[] = [];
  cuts.forEach((at, i) => {
    const now = resolveAt(after.series, at, calendar);
    if (now.kind !== 'present') return;
    const was = before === undefined ? undefined : resolveAt(before.series, at, calendar);
    if (was?.kind === 'present' && was.entry.anchor === now.entry.anchor) return;
    const end = cuts[i + 1] ?? null;
    const last = spans[spans.length - 1];
    if (last !== undefined && last.end !== null && compareTime(last.end, at, calendar) === 0) last.end = end;
    else spans.push({ start: at, end });
  });
  return spans;
}

/** 存続期間の編集が作った、共有頂点の座標の食い違い（確定で断る理由）。 */
const INTERVAL_VERTEX_DIVERGENCE = 'interval-vertex-divergence';
interface IntervalVertexDivergence {
  readonly kind: typeof INTERVAL_VERTEX_DIVERGENCE;
  readonly vertexId: VertexId;
  /** 利用者が存続期間を変えた地物の名前。 */
  readonly featureName: string;
  /**
   * 食い違う頂点を引いている、存続期間を変えた側の地物が別の地物なら、その名前（集約地物を延ばして、その
   * 下位領域の頂点が食い違う形。B131 の審査 5）。同じ地物なら `null`。
   */
  readonly partName: string | null;
  /** 同じ頂点を別の座標で持っている側の地物の名前。 */
  readonly otherName: string;
  readonly at: TimePoint;
}

function isIntervalVertexDivergence(v: unknown): v is IntervalVertexDivergence {
  return typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === INTERVAL_VERTEX_DIVERGENCE;
}

type AnchorSnapshotOf = Anchor['snapshot'];

/** `id` の頂点を引いている地物（引いている地物が無ければ先頭の地物）。 */
function citingFeature(snapshot: AnchorSnapshotOf, id: VertexId): Feature | undefined {
  return snapshot.features.find((f) => referencedVertexIds(f).includes(id)) ?? snapshot.features[0];
}

/** `at` に効いている `histories` の錨のどれか 2 つが、`id` の頂点を別の座標で持っているか。 */
function divergesAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  id: VertexId,
  existingOwners?: ReadonlySet<FeatureId>,
): boolean {
  let first: Vertex | undefined;
  for (const history of histories) {
    if (existingOwners !== undefined && !existingOwners.has(history.featureId)) continue;
    const r = resolveAt(history.series, at, calendar);
    if (r.kind !== 'present') continue;
    const body = getVertex(r.entry.anchor.snapshot.vertices, id);
    if (body === undefined) continue;
    if (first === undefined) first = body;
    else if (!quantizedEqual(first.coordinate, body.coordinate)) return true;
  }
  return false;
}

/**
 * 書き換えた系列（結果の側で確定済みと別のオブジェクト）と、その系列のどこかの錨と頂点 id を共有する系列。
 * 結果の側と確定済みの側をそれぞれ返す。頂点の表は錨ごとに 1 度だけ見る。
 */
function historiesSharingVertices(
  committed: DomainRoot,
  result: DomainRoot,
): { readonly result: readonly FeatureHistory[]; readonly committed: readonly FeatureHistory[] } {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const rewritten = result.histories.filter((h) => priorById.get(h.featureId) !== h);
  const rewrittenIds = new Set(rewritten.map((h) => h.featureId));
  const ids = new Set<VertexId>();
  const collect = (history: FeatureHistory | undefined): void => {
    for (const entry of history?.series.entries ?? []) {
      for (const id of entry.anchor.snapshot.vertices.byId.keys()) ids.add(id);
    }
  };
  for (const history of rewritten) {
    collect(history);
    collect(priorById.get(history.featureId));
  }
  const seen = new Map<AnchorSnapshotOf, boolean>();
  const snapshotShares = (snapshot: AnchorSnapshotOf): boolean => {
    const known = seen.get(snapshot);
    if (known !== undefined) return known;
    const store = snapshot.vertices.byId;
    let hit = false;
    if (store.size <= ids.size) {
      for (const id of store.keys()) {
        if (ids.has(id)) {
          hit = true;
          break;
        }
      }
    } else {
      for (const id of ids) {
        if (store.has(id)) {
          hit = true;
          break;
        }
      }
    }
    seen.set(snapshot, hit);
    return hit;
  };
  const keep = (history: FeatureHistory): boolean =>
    rewrittenIds.has(history.featureId) || history.series.entries.some((e) => snapshotShares(e.anchor.snapshot));
  return { result: result.histories.filter(keep), committed: committed.histories.filter(keep) };
}

/**
 * 結果の根で、`from` 以後の切れ目に **確定済みには無かった** 共有頂点の座標の食い違いを探す。読み込みの検査
 * （`detectVertexDivergence`）と同じく、その年に効いている錨どうしで同じ id の体を量子化して比べる。
 * 調べるのは、その年に効いている錨が確定済みと違う系列の頂点だけ（ほかの組は確定済みのまま）。
 *
 * 2 つの錨の組で座標の違う頂点の id は、年に依らないので 1 度だけ求めて覚える（切れ目の多くは遠くの地物の
 * 改名で、錨の組はほとんど変わらない）。確定済みにも同じ食い違いがあるかは年で変わるので、年ごとに見る
 * （B131 の審査 3。組ごと覚えて飛ばすと、前からの食い違いが終わった後の年の新しい食い違いを見落とす）。
 * 最初の 1 件で止める。`subjectId` は利用者が存続期間を変えた地物（文はこの地物の名前で言う）。
 *
 * 見るのは、書き換えた系列と、その系列の錨と頂点 id を 1 つでも共有する系列だけ（B131 の GPT の審査 2）。
 * 食い違いは同じ id の体どうしでしか起きないので、ほかの系列は結果に響かない。年もこの系列たちの境目だけを
 * 見る（ほかの系列の境目では、この系列たちの効いている錨は変わらない）。全部の系列を全部の境目で引くと、
 * 関係の無い錨の数に対して二乗で増える。
 */
function vertexDivergencesIntroduced(
  committed: DomainRoot,
  result: DomainRoot,
  from: TimePoint,
  subjectId: FeatureId,
): readonly IntervalVertexDivergence[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const relevant = historiesSharingVertices(committed, result);
  if (relevant.result.length === 0) return [];
  // 直轄領の錨が変わらなくても、上位領域が集約地物になる年から頂点が断面に出る（B410）。
  const domainParents = new Set<FeatureId>();
  const scopedHistories = [...relevant.result, ...relevant.committed];
  for (const h of scopedHistories) for (const e of h.series.entries) {
    for (const feature of e.anchor.snapshot.features) {
      if (isDirectDomainLeaf(feature) && feature.parentId !== undefined) domainParents.add(feature.parentId);
    }
  }
  const extraBoundaries = domainParents.size === 0 ? [] : [...result.histories, ...committed.histories].filter(
    (h) => h.series.entries.some((e) => e.anchor.snapshot.features.some(
      (f) => f.kind === FEATURE_KIND.Aggregate && domainParents.has(f.id),
    )),
  );
  const times = [
    from,
    ...distinctAnchorTimes([...scopedHistories, ...extraBoundaries], calendar).filter(
      (t) => compareTime(t, from, calendar) > 0,
    ),
  ];
  const differing = new Map<AnchorSnapshotOf, Map<AnchorSnapshotOf, readonly VertexId[]>>();
  const differingIds = (mine: AnchorSnapshotOf, other: AnchorSnapshotOf): readonly VertexId[] => {
    let byOther = differing.get(mine);
    if (byOther === undefined) differing.set(mine, (byOther = new Map()));
    const known = byOther.get(other);
    if (known !== undefined) return known;
    const [small, large] = mine.vertices.byId.size <= other.vertices.byId.size ? [mine, other] : [other, mine];
    const ids: VertexId[] = [];
    for (const v of small.vertices.byId.values()) {
      const w = getVertex(large.vertices, v.id);
      if (w !== undefined && !quantizedEqual(v.coordinate, w.coordinate)) ids.push(v.id);
    }
    byOther.set(other, ids);
    return ids;
  };
  for (const at of times) {
    type OwnedSnapshot = { readonly ownerId: FeatureId; readonly snapshot: AnchorSnapshotOf };
    const present: OwnedSnapshot[] = [];
    const changed: OwnedSnapshot[] = [];
    const existingOwnersOf = (root: DomainRoot): ReadonlySet<FeatureId> =>
      new Set(existingSliceAt(root.histories, at, calendar).entries.map((entry) => entry.ownerId));
    let existingResultOwners: ReadonlySet<FeatureId> | undefined;
    let existingCommittedOwners: ReadonlySet<FeatureId> | undefined;
    for (const history of relevant.result) {
      const now = resolveAt(history.series, at, calendar);
      if (now.kind !== 'present') continue;
      const prior = priorById.get(history.featureId);
      const before = prior === undefined ? undefined : resolveAt(prior.series, at, calendar);
      const current = { ownerId: history.featureId, snapshot: now.entry.anchor.snapshot };
      present.push(current);
      if (before?.kind !== 'present' || before.entry.anchor !== now.entry.anchor) changed.push(current);
    }
    for (const current of changed) {
      for (const peer of present) {
        const mine = current.snapshot;
        const other = peer.snapshot;
        if (other === mine) continue;
        const ids = differingIds(mine, other);
        if (ids.length === 0) continue;
        // 普通の編集や記録上の食い違いが無い年には、全体の存在断面を作らない。
        if (domainParents.size > 0) {
          existingResultOwners ??= existingOwnersOf(result);
          if (!existingResultOwners.has(current.ownerId) || !existingResultOwners.has(peer.ownerId)) continue;
          existingCommittedOwners ??= existingOwnersOf(committed);
        }
        for (const id of ids) {
          if (divergesAt(relevant.committed, at, id, existingCommittedOwners)) continue;
          const part = citingFeature(mine, id);
          const subject = featureByIdAt(result, at, subjectId);
          const subjectName = subject?.attributes.name ?? part?.attributes.name ?? '';
          return [
            {
              kind: INTERVAL_VERTEX_DIVERGENCE,
              vertexId: id,
              featureName: subjectName,
              partName: part === undefined || part.id === subjectId ? null : part.attributes.name,
              otherName: citingFeature(other, id)?.attributes.name ?? '',
              at,
            },
          ];
        }
      }
    }
  }
  return [];
}

/**
 * 存続期間の編集の断りを、状態行に出す文にする。座標の食い違いならどの地物のどの年かを言い、それ以外は
 * ほかの確定と同じ文（`editRejectionMessage`）。
 */
export function intervalRejectionText(
  rejected: RejectedResult,
  op?: AnchorIntervalEditIntent['op'],
): string {
  const detail = rejected.detail;
  const divergence = Array.isArray(detail) ? detail.find(isIntervalVertexDivergence) : undefined;
  if (divergence === undefined) return editRejectionMessage(rejected);
  const year = formatTimePoint(divergence.at);
  // 錨を消すのを断るときは、存在する年を変えたときの文（「○年にも存在するようにすると」）と言い分ける
  // （バグ狩り 2026-11-08 の 2 回目 1-4）。
  if (op === ANCHOR_INTERVAL_OP.Delete) {
    return divergence.partName === null
      ? CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergence(divergence.featureName, divergence.otherName, year)
      : CONSISTENCY_BINDING_TEXT.anchorDeleteVertexDivergenceOfPart(
          divergence.featureName,
          divergence.partName,
          divergence.otherName,
          year,
        );
  }
  return divergence.partName === null
    ? CONSISTENCY_BINDING_TEXT.intervalVertexDivergence(divergence.featureName, divergence.otherName, year)
    : CONSISTENCY_BINDING_TEXT.intervalVertexDivergenceOfPart(
        divergence.featureName,
        divergence.partName,
        divergence.otherName,
        year,
      );
}

function withIntervalText(
  result: ProcessResult<DomainRoot>,
  op: AnchorIntervalEditIntent['op'],
): ProcessResult<DomainRoot> {
  return result.status === PROCESS_STATUS.Rejected
    ? { ...result, message: intervalRejectionText(result, op) }
    : result;
}

/**
 * 存続期間の編集の確定の手続き（B131）。素性欄の存続期間の欄・「この年に終わったことにする」・時刻レールの
 * 右クリック（終わらせる・錨を消す）が、記録する前に全部これを通る。組み立ては
 * {@link createAnchorIntervalCommandForRoot} と同じ 1 本（`editIntervalState`）。
 *
 * 時間の関門は暦の正しさだけ（{@link checkTimeOver}）: 伸ばした年には、確定済みの根ではその地物がまだ
 * 存在しないので、存在することを求める関門は通らない。
 */
export function createLiveIntervalBinding(access: DomainRootAccess): LiveIntervalBinding {
  const portsFor = (proposal: EditProposal<IntervalSnapshot>): ConsistencyPorts<DomainRoot, IntervalSnapshot> => ({
    applyProposal: (current, p) => {
      if (current === p.snapshot.base) return p.snapshot.finalState;
      const again = editIntervalState(current, p.snapshot.intent);
      // 投げれば手続きの内部の断りになる（`runGuarded`）。板は本物のモーダルなので、普通は起きない。
      if (!again.ok) throw new Error(`interval edit rejected on re-apply: ${again.reason.code}`);
      return again.finalState;
    },
    checkTime: checkTimeOver,
    checkConstraints: (resultState) =>
      vertexDivergencesIntroduced(access.getRoot(), resultState, proposal.anchorTime, proposal.featureId),
    detectSpatial: () => [],
    applyResolution: () => undefined,
    makeCommand: (baseline, finalState, touched) =>
      intervalSwapCommand(baseline, finalState, [...proposal.snapshot.touched, ...touched]),
  });
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  /**
   * 削りを、その編集で新しく効くようになった区間だけに効かせる（B131 の審査 1）。削りは「その年にちょうど始まる
   * 錨があればその錨を書き換える」ので、開始を前へ動かした錨を削ると、区間の終わりで止めなければ編集の前から
   * あった後の年の形まで削れる。区間は編集の前後の根で系列ごとに求める（板の何回目の適用でも同じ）。削る年は、
   * ほかの編集と同じく重なりを見つけた切れ目の年で、重なりの終わる年が先に来ればそこで止める（B153。
   * `applyResolutionAt`）。区間が終わらない（伸ばした先が最後まで続く）なら、重なりの終わりだけで止める。
   */
  const stopFor = (proposal: EditProposal<IntervalSnapshot>): StopOf => {
    const before = new Map(proposal.snapshot.base.histories.map((h) => [h.featureId, h]));
    const after = new Map(proposal.snapshot.finalState.histories.map((h) => [h.featureId, h]));
    const memo = new Map<FeatureId, readonly TimeInterval[]>();
    const spansOf = (historyId: FeatureId): readonly TimeInterval[] => {
      const known = memo.get(historyId);
      if (known !== undefined) return known;
      const now = after.get(historyId);
      const was = before.get(historyId);
      const spans = now === undefined || now === was ? [] : newlyEffectiveSpans(was, now);
      memo.set(historyId, spans);
      return spans;
    };
    return (historyId, time) =>
      spansOf(historyId).find(
        (sp) => compareTime(sp.start, time, calendar) <= 0 && (sp.end === null || compareTime(time, sp.end, calendar) < 0),
      )?.end ?? null;
  };
  return {
    start: (intent) => {
      const root = access.getRoot();
      const edited = editIntervalState(root, intent);
      if (!edited.ok) return edited;
      const proposal = createEditProposal<IntervalSnapshot>(intent.featureId, intervalEffectTime(root, intent), {
        intent,
        base: root,
        finalState: edited.finalState,
        touched: edited.touched,
      });
      const result = runGuarded(
        root,
        proposal,
        bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector, stopFor(proposal)),
      );
      return {
        ok: true,
        result: withIntervalText(result, intent.op),
        proposal,
        cascaded: edited.cascaded,
        restored: edited.restored,
        leafPeriods: edited.leafPeriods,
      };
    },
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(
        access,
        {
          ...portsFor(proposal),
          // B322: 元の記録からそのまま運んだ形だけは、期間を動かした直後と比べる。
          // 期間の編集で作った形には、従来どおり編集の前から傷が増えていないかも問う。
          checkBeforeCommit: (finalState, trialState) =>
            ringShapeViolationsIntroduced(access.getRoot(), finalState, trialState).map((violation) => ({
              ...violation, operation: EDIT_OPERATION.ResolveInterval,
            })),
        },
        proposal,
        spatialCache,
        detector,
        stopFor(proposal),
      );
      return (resolutions) => withIntervalText(apply(resolutions), proposal.snapshot.intent.op);
    },
  };
}

// --- 増分 7 の中身 8: 一括編集を 1 回の取り消し単位にする（FR-73 / FR-94）-----------
//
// **これが直すもの**: 「335 件へまとめて種別を付ける」を 1 件ずつの保存で回すと、
// 取り消しが 335 手になる（実データで実際にそうなる）。所有者の要件は **1 回の
// Ctrl+Z で戻る**ことなので、まとめて 1 つのコマンドにする。
//
// **写した先**は `src/domain/coloring/recolor-command.ts` の `composeWithRecolor` と、
// `createDeleteFeatureCommandForRoot` の whole-state-swap である。前者は「構造の変更＋
// 自動配色」を 1 単位にする形、後者は「baseline → finalState を 1 回で入れ替える」形で、
// ここは **N 件の素性編集を順に畳んでから 1 回で入れ替える**。
//
// **順に畳む理由**: `applyEditProposal` は「その時刻の錨を書き換える」純関数で、対象が
// 集約地物の下位領域なら **親の系列**へ書く。335 件のうち何件が同じ親の系列に載るかは中身
// 次第なので、1 件ずつ根へ畳み込んでいかないと **後の 1 件が前の 1 件を踏み消す**
// （同じ錨の写しを別々の baseline から作ることになる）。

/**
 * 印を付けた地物へ、いま見ている年に **同じ種別ラベル**を付ける 1 つのコマンドを作る
 * （増分 7 の中身 8）。1 件も変わらなければ `null`（幽霊の取り消しを作らない＝教訓 5.24）。
 *
 * - 対象がその年に居なければ黙って飛ばす（消えた印は結果に響かない）。
 * - 既に同じ種別ラベルなら飛ばす（値が同じ編集を積まない）。
 * - 空文字（空白だけも）は「種別を外す」を意味する（ドメインの `normalizeKindLabel` が absent へ落とす）。
 */
export function createBulkKindLabelCommandForRoot(
  root: DomainRoot,
  featureIds: readonly FeatureId[],
  kindLabel: string,
  at: TimePoint,
): { readonly command: Command<DomainRoot>; readonly changedIds: readonly FeatureId[] } | null {
  const next = normalizeKindLabel(kindLabel);
  let current = root;
  const changed: FeatureId[] = [];
  for (const featureId of featureIds) {
    const feature = featureByIdAt(current, at, featureId);
    if (feature === undefined) continue; // その年に居ない（印の掃除が追いつく前）。
    if ((feature.kindLabel ?? undefined) === next) continue; // 値が同じ（教訓 5.24）。
    const snapshot: FeatureSnapshot = { feature: withKindLabel(feature, next), vertices: [] };
    const proposal = createEditProposal(featureId, at, snapshot);
    const applied = applyEditProposal(current, proposal, calendar);
    if (applied === current) continue; // 書ける系列が無かった（壊れたデータへの防御）。
    current = applied;
    changed.push(featureId);
  }
  if (changed.length === 0) return null;

  const touched: ReadonlySet<DomainId> = new Set<DomainId>(changed);
  const forward: CommandResult = createCommandResult({ survived: touched, touched });
  return {
    command: createStateSwapCommand(BULK_EDIT_COMMIT_KIND, UI_COMMAND_LABEL.BulkKindLabel, root, current, forward),
    changedIds: changed,
  };
}
