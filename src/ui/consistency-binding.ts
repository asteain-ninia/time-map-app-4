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
  type Conflict,
  type Resolution,
  type TimeCheckResult,
  type SpatialCheckResult,
  conflictFromOverlapPair,
  conflictIdFor,
  conflictsFromOverlapPairs,
  createEditProposal,
} from '../domain/consistency/index';
import {
  createCompositeCommand,
  defineCommandKind,
  type Command,
  type CommandOutcome,
} from '../domain/command/index';
import { createCommandResult, type CommandResult } from '../domain/command/result';
import type { AnchorId, DomainId, FeatureId, RingId, VertexId } from '../domain/ids';
import type { DomainProject, FeatureHistory } from '../domain/persistence/index';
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
  applyWeldSnap,
  deriveAnchorId,
  findHistoryContaining,
  followCitedVerticesAt,
  insertVertexIntoAreaEdge,
  type AffiliationSnapshot,
} from '../domain/editing/apply-proposal';
import { breaksRingHierarchy, vertexMovesFrom } from '../domain/editing/edge-insert-guards';
import { settleParentAfterAdd } from '../domain/editing/settle-after-add';
import { createAnchor, createAnchorSnapshot, type Anchor } from '../domain/anchor';
import {
  applyPastEdit,
  changeStart,
  setEnd,
  deleteAnchor,
  type AnchorEntry,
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
  type CascadedEnd,
  type RestoredChild,
} from '../domain/affiliation/interval-edit';
import type { LeafPeriod } from '../domain/affiliation/aggregate-leaf-period';
import { AffiliationDirectDomainError } from '../domain/affiliation/direct-domain-refusal';
import {
  msgAffiliationCommitYearDirectDomain,
  msgAffiliationLaterDirectDomain,
  msgAffiliationMidEdgeVertex,
  msgNewFeatureStaysDirectDomain,
} from '../domain/affiliation/messages';
import { msgMergeParentCycle } from '../domain/merge/messages';
import { MergeParentCycleError } from '../domain/merge/parent-cycle-refusal';
import { getCalendar, type Calendar } from '../domain/time/calendar';
import { validate as validateTimePoint } from '../domain/time/validate';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from './shell/command-result';
import { buildForest, type Forest } from '../domain/hierarchy/forest';
import {
  checkAggregateShapes,
  createAggregateShapeMemo,
  HIERARCHY_VIOLATION,
  type AggregateShapeMemo,
} from '../domain/hierarchy/validate';
import {
  extractTerminalShapes,
  createTerminalShapeCache,
  type TerminalShape,
  type TerminalShapeCache,
} from '../domain/spatial/index';
import { detectTerminalOverlaps, type OverlapPair } from '../domain/spatial/index';
import { alignMultiPolygon, samePointAcrossSeam } from '../domain/geo/seam';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { difference, isOk, quantizedEqual } from '../domain/geometry/index';
import { enclosingDirectDomains, nestRingsByContainment, type RawRing } from '../domain/promotion/direct-domain';
import { dropReleasedDirectDomainVertices } from '../domain/promotion/direct-domain-released';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { midEdgeIndexOnRing } from '../domain/promotion/mid-edge-contact';
import { shapeKeepsArea, subtractAcrossSeam } from '../domain/promotion/subtract-across-seam';
import { isMultiPolygonEmpty, type GeoMultiPolygon } from '../domain/geometry/types';
import {
  FEATURE_KIND,
  pruneVertexStore,
  referencedVertexIds,
  withAggregateChildIds,
  withKindLabel,
  normalizeKindLabel,
  withLeafShape,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { createShape } from '../domain/ring';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../domain/vertex';
import { buildWeldIndex, vertexCoordKey, weldRingVertices, type WeldIndex } from '../domain/vertex-weld';
import { liesMidEdge } from '../domain/knife/split-geometry';
import { compare as compareTime, normalize as normalizeTime } from '../domain/time/normalized';
import { multiPolygonBBox, type BBox } from '../domain/spatial/bbox';
import { coordinatesEqual } from '../domain/coordinate';
import { timePointYear, type TimePoint } from '../domain/time/time-point';
import { distinctAnchorTimes } from '../domain/persistence/consistency';
import { projectsEqual } from '../domain/persistence/serialize';
import {
  PARTICIPANT_NAME_STRINGS,
  createdAtOf,
  participantDisplayName,
} from './conflict/participant-name';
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

/** The live domain truth root the binding threads through every port (U14). */
export type DomainRoot = DomainProject;

/**
 * A reference to the live domain root the composition root owns plus the id ports
 * the conflict-resolution write-back needs. The binding reads the CURRENT root at
 * process-start time (not a stale capture) and never writes it back (教訓 5.6 /
 * 5.22); the host's onCommitted owns the single store-write path.
 */
export interface DomainRootAccess {
  /** Read the current committed domain root (single truth source, 技術方針 2.3). */
  readonly getRoot: () => DomainRoot;
  /** Mint a fresh vertex id (for U06 difference write-back rings). */
  readonly nextVertexId?: () => VertexId;
  /** Mint a fresh ring id (for U06 difference write-back rings). */
  readonly nextRingId?: () => RingId;
}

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

export type MakeSingleUndoCommand = (
  baseline: DomainRoot,
  finalState: DomainRoot,
  touched: readonly FeatureId[],
) => Command<DomainRoot>;

// --- shared port implementations (U09 / U10 / U06 / U12) --------------------

const calendar: Calendar = getCalendar('gregorian');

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
 * 上位領域が後の年に結果地物の下へ入って所属が輪になるとき（`MergeParentCycleError`。B217）は、利用者が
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

const LIVE_COMMIT_KIND = defineCommandKind('u44-live-commit');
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
  const effective = featuresAt(current, proposal.anchorTime).some(
    (f) => f.id === proposal.featureId,
  );
  if (effective) return { ok: true };
  return {
    ok: false,
    reason: { code: 'featureNotEffectiveAtTime', featureId: String(proposal.featureId) },
  };
}

/** その時刻に見つからない地物を呼ぶ語（「名前のない地物」）。 */
const UNKNOWN_FEATURE_WORD = CONSISTENCY_BINDING_TEXT.unknownFeatureWord;

/**
 * A display-name lookup over the trial state at the anchor time (FR-62).
 *
 * 増分 8E（N-18）: 名前が空の面を **内部 ID で呼ばない**。以前は id へ落としていたので、
 * 重なり解決の行とラジオに `f-5-4 ／ f-b-a` と出ていた（追加の板は名前を空のまま確定
 * できるので、これが既定の見え方だった）。いまは「名前のない面（1500年に作成）」と呼ぶ
 * （規則は `conflict/participant-name.ts` の 1 か所）。その時刻に見つからない id は種類も
 * 分からないので「名前のない地物」と呼ぶ（ここでも id は出さない）。
 */
function displayNamesAt(root: DomainRoot, time: TimePoint): (id: FeatureId) => string {
  const byId = new Map<FeatureId, Feature>();
  for (const f of featuresAt(root, time)) byId.set(f.id, f);
  return (id) => {
    const f = byId.get(id);
    return f !== undefined
      ? participantDisplayName(f, createdAtOf(root.histories, id, calendar))
      : PARTICIPANT_NAME_STRINGS.unnamed(UNKNOWN_FEATURE_WORD);
  };
}

/**
 * U10 — terminal-vs-terminal spatial overlap detection over the trial result
 * state at the proposal's anchor time. Builds the forest from the features
 * effective at that time, extracts terminal shapes (aggregates excluded by
 * U10's adapter), runs the exclusion detector, and maps the raw overlap pairs to
 * structured U13 {@link Conflict}s with the conflict time pinned to the anchor.
 */
function detectSpatialAt<Snapshot>(
  proposal: EditProposal<Snapshot>,
  cache?: TerminalShapeCache,
): (resultState: DomainRoot) => SpatialCheckResult {
  return (resultState) => {
    const time = proposal.anchorTime;
    const features = featuresAt(resultState, time);
    const vertices = verticesAt(resultState, time);
    const forest = buildForest(features);
    // bughunt3: thread the binding's long-lived cache so an edit confirm re-resolves
    // ONLY the touched terminal(s); the other 5,000-scale terminals reuse their prior
    // shape (immutable features/vertices ⇒ reference identity proves no change).
    const terminals = extractTerminalShapes(forest, vertices, cache);
    const pairs = detectTerminalOverlaps(terminals);
    const names = displayNamesAt(resultState, time);
    return conflictsFromOverlapPairs(pairs, names, () => ({ kind: 'point', at: time }));
  };
}

/** 提案に結び直す検出の作り方。 */
type SpatialDetectorFor = <Snapshot>(
  access: DomainRootAccess,
  proposal: EditProposal<Snapshot>,
  cache?: TerminalShapeCache,
) => (resultState: DomainRoot) => SpatialCheckResult;

const detectAllOverlaps: SpatialDetectorFor = (_access, proposal, cache) =>
  detectSpatialAt(proposal, cache);

/**
 * `time` に居る地物のうち、`before` と比べて **形が変わりうるもの** の id。地物の記録そのものか、
 * 引いている頂点の本体のどれかが別のオブジェクトなら「変わった」と見る（末端の形の覚え
 * `TerminalShapeCache` と同じ、参照の同一性による判定）。
 *
 * 経路（どの道具が何を掴んだか）ではなく結果の状態から決める（教訓 5.6）: 共有頂点を動かせば
 * 掴んでいない隣の面も入り、面を消す提案なら何も入らない。子が全部去って末端に戻った面も入る。
 */
function changedFeatureIdsAt(
  before: DomainRoot,
  after: DomainRoot,
  time: TimePoint,
): ReadonlySet<FeatureId> {
  const beforeById = new Map<FeatureId, Feature>();
  for (const f of featuresAt(before, time)) beforeById.set(f.id, f);
  const beforeStore = verticesAt(before, time);
  const afterStore = verticesAt(after, time);
  const parentsOf = (features: readonly Feature[]): ReadonlySet<FeatureId | undefined> =>
    new Set(features.map((f) => f.parentId));
  const parentsBefore = parentsOf(featuresAt(before, time));
  const afterFeatures = featuresAt(after, time);
  const parentsAfter = parentsOf(afterFeatures);
  const changed = new Set<FeatureId>();
  for (const feature of afterFeatures) {
    // 子が全部去った面は、記録が同じでも末端に戻り、その形で重なるようになる。
    if (beforeById.get(feature.id) !== feature || (parentsBefore.has(feature.id) && !parentsAfter.has(feature.id))) {
      changed.add(feature.id);
      continue;
    }
    for (const vid of referencedVertexIds(feature)) {
      if (getVertex(beforeStore, vid) !== getVertex(afterStore, vid)) {
        changed.add(feature.id);
        break;
      }
    }
  }
  return changed;
}

/**
 * 押した年より後の時刻の切れ目（読み込みの検査と同じ {@link distinctAnchorTimes}）と、その切れ目で
 * その編集の結果が効いているか（`reached`）。書き換えた錨の開始年だけでは足りない: 外の地物が後の年に
 * 現れるだけなら、押した年の錨がその年まで続いて重なる。効いていない切れ目では、どの履歴も確定済みと同じ
 * 錨を見ているので調べない。増えた重なりはそこで終わる。
 *
 * 切れ目には、書き換えた履歴の **確定済みの側の** 境目も入れる（B131 の審査 4）。存続期間の編集で終わりを
 * 外すと、元の終わりの年は結果の側の境目から消えるが、形の変わった面の顔ぶれはその年で変わる。そこを
 * 調べないと、調べ始める年がその年より前のとき、形の変わった面が 0 件の切れ目のまま後の年を「静か」と
 * 読んで飛ばす。この 2 つで、調べ始める年が最初に変わる年より前でも正しく動く。
 */
function laterSlices(
  committed: DomainRoot,
  result: DomainRoot,
  time: TimePoint,
): readonly { readonly at: TimePoint; readonly reached: boolean }[] {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const reach: { readonly from: TimePoint; readonly to: TimePoint | null }[] = [];
  for (const history of result.histories) {
    const prior = priorById.get(history.featureId);
    if (prior === history) continue;
    // 錨そのものが同じでも、効いている区間が動いていれば、その区間は確定済みと違う（B131。存続期間の
    // 編集は錨を作らず、開始・終わり・次の錨を動かすだけ）。区間まで同じ錨だけを飛ばす。
    const priorSpans = new Map<Anchor, EntrySpan>();
    prior?.series.entries.forEach((entry, i, entries) => priorSpans.set(entry.anchor, entrySpan(entries, i)));
    const kept = new Set<Anchor>();
    history.series.entries.forEach((entry, i, entries) => {
      const span = entrySpan(entries, i);
      const before = priorSpans.get(entry.anchor);
      if (before !== undefined && sameSpan(before, span)) {
        kept.add(entry.anchor);
        return;
      }
      reach.push(span);
    });
    // 確定済みの側で効いていた区間のうち、結果に同じ形で残らなかったものも見る（B131 の GPT の審査 1）。
    // 地物が存在しなくなる区間では、その地物は形の変わった面に入らないが、子が居なくなった上位領域が末端に
    // 戻り（`changedFeatureIdsAt`）、その上位領域が後の年に重なることがある。
    for (const [anchor, span] of priorSpans) if (!kept.has(anchor)) reach.push(span);
  }
  if (reach.length === 0) return [];
  const resultById = new Map(result.histories.map((h) => [h.featureId, h]));
  const rewrittenPriors = committed.histories.filter((h) => resultById.get(h.featureId) !== h);
  return distinctAnchorTimes([...result.histories, ...rewrittenPriors], calendar)
    .filter((t) => compareTime(t, time, calendar) > 0)
    .map((at) => ({
      at,
      reached: reach.some(
        (r) => compareTime(at, r.from, calendar) >= 0 && (r.to === null || compareTime(at, r.to, calendar) < 0),
      ),
    }));
}

/** 錨が効いている区間。`to` の年からは効かない（`null` は終わりが無い）。 */
interface EntrySpan {
  readonly from: TimePoint;
  readonly to: TimePoint | null;
}

/** 系列の `i` 番目の錨が効いている区間（終わりが無ければ次の錨の始まりまで）。 */
function entrySpan(entries: readonly AnchorEntry[], i: number): EntrySpan {
  const entry = entries[i]!;
  return { from: entry.start, to: entry.end ?? entries[i + 1]?.start ?? null };
}

function sameSpan(a: EntrySpan, b: EntrySpan): boolean {
  if (compareTime(a.from, b.from, calendar) !== 0) return false;
  if (a.to === null || b.to === null) return a.to === b.to;
  return compareTime(a.to, b.to, calendar) === 0;
}

/**
 * 形を変える編集（輪郭の道具・頂点のドラッグ・面の移動・辺からの頂点の追加）の検出。
 * **形の変わった面の重なりが、確定済みの形より増えた組だけ** を競合にする（B97 / B98）。
 *
 * 形の変わらない面どうしの組は調べない（他の組の古い重なりで普通の穴あけやドラッグを止めない）。
 * 「形の変わった面」は結果の状態から決める（{@link changedFeatureIdsAt}）ので、共有頂点を動かして
 * 掴んでいない隣の面の辺が第三の面を横切る形も見る。増えたかどうかは組ごとに重なりの形を比べる:
 * 前からあった組でも、同じ相手へ別の所で重なったら止める（教訓 5.97。1 ビットの例外にしない）。
 * 全部の組を調べないので、実データでも確定が固まらない。
 *
 * `committedCache` は確定済みの形の覚え。試しの状態の覚え（`cache`）と分けるのは、1 つの覚えを
 * 交互に使うと毎回入れ替わって効かないため。確定済みの根はドラッグのあいだ変わらないので、
 * 2 回目からは全部当たる。
 */
function introducedOverlapsDetector(committedCache: TerminalShapeCache): SpatialDetectorFor {
  return (access, proposal, cache) => (resultState) => {
    const anchor = proposal.anchorTime;
    const committed = access.getRoot();
    const found = new Map<string, FoundOverlap>();
    /** `keep` に無い組の、続いている期間をこの切れ目で閉じる。 */
    const closeExcept = (keep: ReadonlySet<string>, time: TimePoint): void => {
      for (const [id, overlap] of found) {
        const last = overlap.spans[overlap.spans.length - 1]!;
        if (last.until === null && !keep.has(id)) last.until = time;
      }
    };
    // 前の切れ目の形と重なり。どちらの形も変わっていない組は調べ直さない（実データの切れ目はほとんどが
    // 遠くの地物の改名なので、切れ目ごとに全部の組を調べると確定が固まる）。
    let previous: SliceOverlaps | undefined;
    let previousTime = anchor;
    const later = laterSlices(committed, resultState, anchor);
    const quiet = later.length === 0 ? undefined : quietSliceTest(committed, resultState);
    for (const { at: time, reached } of [{ at: anchor, reached: true }, ...later]) {
      if (!reached) {
        // 次に効く切れ目は書き換えた履歴の錨の始まりなので、静かな切れ目とは読まれず、全部を調べ直す。
        closeExcept(new Set(), time);
        continue;
      }
      // 重なりが変わりえない切れ目は、全部の地物を組み立てない。前の切れ目の重なりが続いている。
      if (previous !== undefined && quiet?.(time, previousTime, previous) === true) {
        previousTime = time;
        continue;
      }
      previousTime = time;
      const involved = changedFeatureIdsAt(committed, resultState, time);
      const terminals = extractTerminalShapes(
        buildForest(featuresAt(resultState, time)),
        verticesAt(resultState, time),
        cache,
      );
      const slice = overlapsAtSlice(terminals, involved, previous);
      previous = slice;
      // ふつうは重なりが無い。そのときは確定済みの形を調べない。
      if (slice.pairs.length === 0) {
        closeExcept(new Set(), time);
        continue;
      }
      const before = detectTerminalOverlaps(
        extractTerminalShapes(buildForest(featuresAt(committed, time)), verticesAt(committed, time), committedCache),
        { onlyInvolving: involved },
      );
      const introduced = slice.pairs.filter((pair) => {
        const prior = before.find((p) => p.a === pair.a && p.b === pair.b);
        if (prior === undefined) return true;
        const grown = difference(pair.overlap, prior.overlap);
        // 比べられないなら止める側へ倒す（重なりを黙って通さない）。
        return !isOk(grown) || !isMultiPolygonEmpty(grown.result);
      });
      closeExcept(new Set(introduced.map((pair) => conflictIdFor(pair.a, pair.b))), time);
      for (const pair of introduced) {
        const id = conflictIdFor(pair.a, pair.b);
        const known = found.get(id);
        if (known === undefined) {
          found.set(id, {
            pair,
            names: displayNamesAt(resultState, time),
            spans: [{ from: time, until: null }],
            slices: [time],
          });
          continue;
        }
        if (known.spans[known.spans.length - 1]!.until !== null) {
          // いったん終わった重なりがまた始まった。
          known.spans.push({ from: time, until: null });
          known.slices.push(time);
        } else if (slice.fresh.has(id)) {
          known.slices.push(time);
        }
      }
    }
    return [...found.values()].map(({ pair, names, spans, slices }) => ({
      ...conflictFromOverlapPair(pair, names, () => ({ kind: 'range', from: spans[0]!.from, spans })),
      slices,
    }));
  };
}

/** 検出の途中の、組ごとの覚え。最初の年の重なりと名前を板に見せる。 */
interface FoundOverlap {
  readonly pair: OverlapPair;
  readonly names: (id: FeatureId) => string;
  /** 重なりが増えている期間（途切れたら次の期間）。`until` はその年から重ならない。 */
  readonly spans: { readonly from: TimePoint; until: TimePoint | null }[];
  readonly slices: TimePoint[];
}

/** 1 つの切れ目の末端の形と、形の変わった面の重なり。 */
interface SliceOverlaps {
  readonly shapes: ReadonlyMap<FeatureId, GeoMultiPolygon>;
  readonly involved: ReadonlySet<FeatureId>;
  /** 形の変わった面の全部を囲む矩形。 */
  readonly involvedBox: BBox | undefined;
  readonly pairs: readonly OverlapPair[];
  /** この切れ目で調べ直した組（前の切れ目からそのまま続く組は入らない）。 */
  readonly fresh: ReadonlySet<string>;
}

/**
 * 静かな切れ目の判定（{@link quietSliceTest}）が前の切れ目から読むもの。`involved` の地物とその子が変わる・
 * `involvedBox` に届く面の形が変わる切れ目は静かでない。矩形が無ければ、形の変わる面の位置は問わない。
 */
type QuietSliceBasis = Pick<SliceOverlaps, 'involved' | 'involvedBox'>;

function sameIds(a: ReadonlySet<FeatureId>, b: ReadonlySet<FeatureId>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

/**
 * 切れ目 1 つの重なり（形の変わった面 `involved` を含む組）。形は覚え（`TerminalShapeCache`）から同じ
 * オブジェクトで返るので、前の切れ目と同一なら形も同じ。どちらの形も変わっていない組は前の結果を使う。
 */
function overlapsAtSlice(
  terminals: readonly TerminalShape[],
  involved: ReadonlySet<FeatureId>,
  previous: SliceOverlaps | undefined,
): SliceOverlaps {
  const shapes = new Map(terminals.map((t) => [t.id, t.shape]));
  const changed = new Set<FeatureId>();
  if (previous !== undefined) {
    for (const [id, shape] of shapes) if (previous.shapes.get(id) !== shape) changed.add(id);
    for (const id of previous.shapes.keys()) if (!shapes.has(id)) changed.add(id);
  }
  if (involved.size === 0) return { shapes, involved, involvedBox: undefined, pairs: [], fresh: new Set() };
  let involvedBox: BBox | undefined;
  for (const id of involved) {
    const shape = shapes.get(id);
    const box = shape === undefined ? undefined : continuousBox(shape);
    if (box === undefined) continue;
    involvedBox =
      involvedBox === undefined
        ? box
        : {
            minX: Math.min(involvedBox.minX, box.minX),
            minY: Math.min(involvedBox.minY, box.minY),
            maxX: Math.max(involvedBox.maxX, box.maxX),
            maxY: Math.max(involvedBox.maxY, box.maxY),
          };
  }
  const movedShapeChanged = [...involved].some((id) => changed.has(id));
  const reusable =
    previous !== undefined && !movedShapeChanged && sameIds(involved, previous.involved);
  const checked = detectTerminalOverlaps(
    reusable ? terminals.filter((t) => involved.has(t.id) || changed.has(t.id)) : terminals,
    { onlyInvolving: involved },
  );
  const fresh = new Set(checked.map((p) => conflictIdFor(p.a, p.b)));
  const kept = reusable
    ? previous.pairs.filter(
        (p) => !changed.has(p.a) && !changed.has(p.b) && !fresh.has(conflictIdFor(p.a, p.b)),
      )
    : [];
  return { shapes, involved, involvedBox, pairs: [...kept, ...checked], fresh };
}

/** 経度は周回するので、周の写しのどれかで届くかを見る（どちらも連続の経度の囲み）。 */
function boxesMayTouch(a: BBox, b: BBox): boolean {
  if (a.maxY < b.minY || b.maxY < a.minY) return false;
  // a を k 周ずらして b に届く整数 k があるか。
  return Math.ceil((b.minX - a.maxX) / 360) <= Math.floor((b.maxX - a.minX) / 360);
}

/**
 * 形を囲む矩形。重なりの検出（`spatial/overlap.ts`）と同じ {@link alignMultiPolygon} で連続の経度に開いて
 * から囲む（§5.107）。保存の座標をそのまま囲むと、継ぎ目をまたぐ面は反対側の半周を囲んでしまい、
 * その面の本当の場所を「遠い」と読む。
 */
function continuousBox(shape: GeoMultiPolygon): BBox | undefined {
  return multiPolygonBBox(alignMultiPolygon(shape));
}

/** 面の形を囲む矩形（解決できなければ undefined。解決できない面は末端の形にならない）。 */
function leafBox(leaf: LeafFeature, store: VertexStore): BBox | undefined {
  const shape = resolveLeafShape(leaf.shape, store);
  return shape === undefined ? undefined : continuousBox(shape);
}

/**
 * 2 つの錨の同じ地物が、**形と所属** で同じか。形は面の輪（輪の種類・入れ子・引く頂点の並び）と、その頂点の
 * 座標。所属は上位領域（`parentId`）と、集約地物なら下位領域の並び（`childIds`）。名前や色だけを変えた記録は真。
 * 重なり（末端の形と、どれが末端か）も集約地物の隙間（下位領域の形）も、これが真の地物では変わらない。
 * 点と線は偽（呼ぶ側が種類ごとに扱う）。
 */
function sameShapeAndAffiliation(a: Feature, b: Feature, aStore: VertexStore, bStore: VertexStore): boolean {
  if (a.parentId !== b.parentId) return false;
  if (a.kind === FEATURE_KIND.Aggregate) {
    return b.kind === FEATURE_KIND.Aggregate && sameIdList(a.childIds, b.childIds);
  }
  if (a.kind !== FEATURE_KIND.Leaf || b.kind !== FEATURE_KIND.Leaf || !sameRings(a.shape.rings, b.shape.rings)) {
    return false;
  }
  for (const id of referencedVertexIds(a)) {
    const av = getVertex(aStore, id);
    const bv = getVertex(bStore, id);
    if (av !== bv && (av === undefined || bv === undefined || !coordinatesEqual(av.coordinate, bv.coordinate))) {
      return false;
    }
  }
  return true;
}

function sameIdList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
}

/** 輪の並びが、種類・id・入れ子・頂点の並びで同じか（記録のオブジェクトが別でもよい）。 */
function sameRings(a: LeafFeature['shape']['rings'], b: LeafFeature['shape']['rings']): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((r, i) => {
    const s = b[i]!;
    return r.kind === s.kind && r.id === s.id && r.parentRingId === s.parentRingId && sameIdList(r.vertexIds, s.vertexIds);
  });
}

/**
 * 切れ目が、形の変わった面の重なりを変えないかを、全部の地物を組み立てずに決める口を作る。実データで
 * 切れ目を増やすのはほとんどが遠くの地物の改名なので、切れ目ごとに全部を組み立てると、後の年が 50 あれば
 * 確定 1 回が約 3.5 秒になる（実測）。真を返してよいのは、その切れ目で錨の変わる履歴がどれも
 *   - この編集で書き換えた履歴ではなく（書き換えたなら形の変わった面そのものが変わりうる）、
 *   - 形と所属が前の切れ目と同じか（{@link sameShapeAndAffiliation}。名前だけ変えた記録）、そうでなければ、
 *     変わった面が形の変わった面を囲む矩形に届かず、形の変わった面そのものでもその子でもない
 * ときだけ。迷ったら偽（全部を組み立てて調べる）。
 *
 * 競合解決の削りの隙間の関門（{@link trimGapsIntroduced}）も、見張る地物（削られた地物と上位領域の下の木）を
 * `involved` に、矩形を無しにして使う。
 */
function quietSliceTest(
  committed: DomainRoot,
  result: DomainRoot,
): (time: TimePoint, previousTime: TimePoint, previous: QuietSliceBasis) => boolean {
  const priorById = new Map(committed.histories.map((h) => [h.featureId, h]));
  const byBoundary = new Map<number, FeatureHistory[]>();
  const add = (time: TimePoint, history: FeatureHistory): void => {
    const key = normalizeTime(time, calendar) as unknown as number;
    const list = byBoundary.get(key);
    if (list === undefined) byBoundary.set(key, [history]);
    else if (list[list.length - 1] !== history) list.push(history);
  };
  for (const history of result.histories) {
    for (const entry of history.series.entries) {
      add(entry.start, history);
      if (entry.end !== null) add(entry.end, history);
    }
    // 書き換えた履歴の確定済みの側の境目でも、形の変わった面の顔ぶれが変わりうる（`laterSlices` の注記）。
    const prior = priorById.get(history.featureId);
    if (prior === undefined || prior === history) continue;
    for (const entry of prior.series.entries) {
      add(entry.start, history);
      if (entry.end !== null) add(entry.end, history);
    }
  }
  return (time, previousTime, previous) => {
    const box = previous.involvedBox;
    const key = normalizeTime(time, calendar) as unknown as number;
    for (const history of byBoundary.get(key) ?? []) {
      if (priorById.get(history.featureId) !== history) return false;
      const before = resolveAt(history.series, previousTime, calendar);
      const now = resolveAt(history.series, time, calendar);
      const beforeSnap = before.kind === 'present' ? before.entry.anchor.snapshot : undefined;
      const nowSnap = now.kind === 'present' ? now.entry.anchor.snapshot : undefined;
      if (beforeSnap === nowSnap) continue;
      const beforeFeatures = beforeSnap?.features ?? [];
      const nowFeatures = nowSnap?.features ?? [];
      const beforeById = new Map<FeatureId, Feature>(beforeFeatures.map((f) => [f.id, f]));
      const nowById = new Map<FeatureId, Feature>(nowFeatures.map((f) => [f.id, f]));
      const emptyStore = createVertexStore([]);
      const beforeStore = beforeSnap?.vertices ?? emptyStore;
      const nowStore = nowSnap?.vertices ?? emptyStore;
      for (const feature of [...beforeFeatures, ...nowFeatures]) {
        const a = beforeById.get(feature.id);
        const b = nowById.get(feature.id);
        // 形と所属が前の切れ目と同じ地物（名前だけ変えた記録など）は、見張る地物でも重なりも隙間も変えない。
        if (a !== undefined && b !== undefined && sameShapeAndAffiliation(a, b, beforeStore, nowStore)) continue;
        if (previous.involved.has(feature.id)) return false;
        if (feature.parentId !== undefined && previous.involved.has(feature.parentId)) return false;
        // 子が来る・去ると親が末端かどうかが変わり、親の形の重なりが消える・現れる（子は遠くてもよい）。
        if (a?.parentId !== b?.parentId) return false;
        // 面でないものは面積を持たない。
        if (a?.kind !== 'leaf' && b?.kind !== 'leaf') {
          if (a !== undefined && b !== undefined) continue;
          if (feature.kind !== 'aggregate') continue;
          return false;
        }
        if (box === undefined) continue;
        const aBox = a?.kind === 'leaf' ? leafBox(a, beforeStore) : undefined;
        const bBox = b?.kind === 'leaf' ? leafBox(b, nowStore) : undefined;
        if ((aBox !== undefined && boxesMayTouch(aBox, box)) || (bBox !== undefined && boxesMayTouch(bBox, box))) {
          return false;
        }
      }
    }
    return true;
  };
}

/**
 * 確定経路ごとの `makeCommand` を作る。ポートの形（baseline / finalState / touched）は
 * U13 の契約なので変えず、label だけを束ねの側で固定する。
 */
function labelledMakeCommand(
  label: string,
): (baseline: DomainRoot, finalState: DomainRoot, touched: readonly FeatureId[]) => Command<DomainRoot> {
  return (baseline, finalState, touched) => makeCommand(baseline, finalState, touched, label);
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

/**
 * U12 — wrap the net change (baseline → finalState) as ONE indivisible command
 * (single undo unit, FR-73 / FR-94). The orchestrator hands the baseline and
 * final state plus the touched feature ids; the command is a whole-state swap
 * (the domain root is immutable, so execute returns the captured final and undo
 * restores the captured baseline — a deterministic replay, 教訓 5.20).
 *
 * `label` は **確定経路ごとに違う**（{@link labelledMakeCommand}）。以前はこの関数を
 * 共有する 6 つの束ね（追加・素性の変更・分割・穴あけ・結合・所属変更）が揃って
 * `'edit'` を入れていたため、面を 1 つ追加しただけで状態行に「素性の変更を行いました」と
 * 出て、**何をしたのかが読み取れなかった**（実データで確認）。値は
 * `shell/command-result.ts` の {@link UI_COMMAND_LABEL} が唯一の定義箇所で、同じ
 * module の写像表が画面へ出す日本語を決める（教訓 5.51 出口 1 か所で写像する）。
 */
/**
 * どこかの年の錨に居る地物の id（系列の持ち主と、錨に載っている地物）。
 *
 * **地物の増減は地物の id で数える**（増分 7 の手直し 2 回目 / 設計適合 指摘 2）。旧版は系列の id の差で数えて
 * いたので、系列の数と地物の数がずれる形（下位領域の記録が上位領域の錨の中にあった頃の、所属変更で系列が 1 本
 * 増える形）で、取り消しのたびに選択が外れていた。母集合は `App` の `liveFeatureIds`（決定 (10)）と同じ
 * 「どこかの年に居る地物」。
 */
function featureIdsInHistories(root: DomainRoot): Set<FeatureId> {
  const ids = new Set<FeatureId>();
  for (const history of root.histories) {
    ids.add(history.featureId);
    for (const entry of history.series.entries) {
      for (const f of entry.anchor.snapshot.features) ids.add(f.id);
    }
  }
  return ids;
}

function makeCommand(
  baseline: DomainRoot,
  finalState: DomainRoot,
  touched: readonly FeatureId[],
  label: string,
): Command<DomainRoot> {
  const baselineIds = featureIdsInHistories(baseline);
  const finalIds = featureIdsInHistories(finalState);
  const created = new Set<DomainId>();
  const survived = new Set<DomainId>();
  const deleted = new Set<DomainId>();
  // finding5 — derive created/survived from the ACTUAL history-id delta, not only
  // the orchestrator-supplied `touched`. For a split, the inheritor is the
  // proposal.featureId (in `touched`) but the NON-inherited new feature is born
  // INSIDE applyProposal and never appears in `touched` (touchedFeatureIds only
  // unions the proposal id + resolution participants). Diffing baseline↔final
  // histories captures that new feature as `created`, so undo/redo's selection
  // re-resolution promotes / drops it correctly (教訓 5.11 / FR-94). The supplied
  // `touched` is unioned in so resolution-participant edits stay accounted for.
  for (const id of finalIds) {
    if (baselineIds.has(id)) survived.add(id);
    else created.add(id);
  }
  // ring-edit deletion-ghost fix (整合レビュー): report ids that were in the baseline
  // histories but are GONE from the final histories as `deleted`, symmetric to the
  // created delta above. This shared command path is also the ring-edit confirm path,
  // where a last-territory delete removes the leaf's history wholesale; without a
  // `deleted` set reresolveAfterStructureChange Step 1 could not drop the removed leaf
  // from the selection and it lingered as a ghost activeFeature (createDeleteFeature
  // CommandForRoot already warned about exactly this omission). merge (N→1 folds the
  // N targets away) / split / reparent see the SAME derivation: an id gone from the
  // final histories is genuinely deleted, so reporting it is correct for every path —
  // merge still promotes its resultFeatureId via the caller's `preference` (Step 2),
  // which runs AFTER the deleted-prune (Step 1), so the merged result stays selected.
  for (const id of baselineIds) {
    if (!finalIds.has(id)) deleted.add(id);
  }
  for (const id of touched) {
    if (!created.has(id) && !deleted.has(id) && finalIds.has(id)) survived.add(id);
  }
  // The full touched set = every id that participated (created ∪ survived ∪ deleted).
  const touchedSet: ReadonlySet<DomainId> = new Set<DomainId>([
    ...created,
    ...survived,
    ...deleted,
  ]);
  const forward: CommandResult = createCommandResult({
    created,
    survived,
    deleted,
    touched: touchedSet,
  });
  // backward (undo) is symmetric (教訓 5.23): what forward created is now deleted, and
  // what forward deleted is brought back = created, so undo's selection re-resolution
  // drops the re-removed ids and can re-promote the restored ones.
  const backward: CommandResult = createCommandResult({
    created: deleted,
    deleted: created,
    survived,
    touched: touchedSet,
  });
  // A whole-state-swap command: the domain root is immutable, so execute/redo
  // return the captured final state and undo restores the captured baseline,
  // ignoring the live `state` argument (a deterministic replay, 教訓 5.20). The
  // `state` arg is part of the U12 Command contract; we reference it via `void`
  // so the swap intent is explicit and the contract signature stays exact.
  const cmd: Command<DomainRoot> = {
    kind: LIVE_COMMIT_KIND,
    label,
    execute(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
    undo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: baseline, result: backward };
    },
    redo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
  };
  // Wrap in a composite so it is recorded as ONE undo unit consistently with the
  // rest of the system (isCompositeCommand-friendly; FR-94).
  return createCompositeCommand(label, [cmd]);
}

// --- U06 difference write-back (applyResolution) ----------------------------

/**
 * The vertex BODIES a feature's shape cites, resolved against `store`. Ids the
 * store cannot resolve are skipped (they cannot be weld candidates — a body-less id
 * would dangle in the write-back snapshot); an aggregate cites none.
 */
function vertexBodiesOf(feature: Feature, store: VertexStore): Vertex[] {
  const out: Vertex[] = [];
  for (const id of referencedVertexIds(feature)) {
    const vertex = getVertex(store, id);
    if (vertex !== undefined) out.push(vertex);
  }
  return out;
}

/**
 * Rebuild a leaf shape from a GeoMultiPolygon, minting ids via the access ports —
 * EXCEPT where a boundary coordinate WELDS onto an existing vertex of `weld`, in
 * which case that vertex's id is cited and its body carried along (HB3-10).
 *
 * The weld decision (coordinate-identity key, the same-ring participation guard,
 * body carry-forward) lives entirely in the pure domain module `vertex-weld.ts`;
 * this adapter only supplies the candidates and stores the result, so the rule
 * cannot drift from the knife / merge / drill id-reuse convention (単一真実源).
 */
function shapeFromMultiPolygon(
  mp: GeoMultiPolygon,
  nextVertexId: () => VertexId,
  nextRingId: () => RingId,
  weld: WeldIndex,
): { shape: ReturnType<typeof createShape>; vertices: Vertex[] } | undefined {
  const vertices: Vertex[] = [];
  const raws: RawRing[] = [];

  // Materialise ONE GeoJSON ring into its vertex run + ids: each coordinate is
  // either welded onto an existing vertex or minted fresh. Returns undefined for a
  // degenerate ring (<3 vertices) so the caller can skip it.
  const buildRing = (coords: GeoMultiPolygon[number][number]): VertexId[] | undefined => {
    const vertexIds: VertexId[] = [];
    // The welded bodies MUST be pushed alongside the minted ones: rewriteFeatureAtTime
    // prunes the written-back snapshot store to what its features cite, and an id with
    // no body in THAT snapshot is silently dropped (feature.ts pruneVertexStore) —
    // which would make the whole adjust feature unresolvable (教訓 5.31 / FR-106(a),
    // whose missing-vertex check is per-SNAPSHOT, not over the cross-history concat).
    for (const v of weldRingVertices(coords, weld, nextVertexId)) {
      vertices.push(v);
      vertexIds.push(v.id);
    }
    return vertexIds.length >= 3 ? vertexIds : undefined;
  };

  for (const poly of mp) {
    // poly[0] is the outer ring; poly[1..] are HOLES (a difference can carve a
    // priority feature out of the interior of the adjust feature, yielding an
    // outer ring + hole). Dropping the holes would re-create the very overlap the
    // resolution removed, so U13 would re-detect it and never converge — carry
    // every hole (FR-26 / 教訓 5.20).
    const outer = poly[0];
    if (outer === undefined) continue;
    const outerIds = buildRing(outer);
    if (outerIds === undefined) continue;
    raws.push({ id: nextRingId(), vertexIds: outerIds, coords: outer, isOuter: true });
    for (let h = 1; h < poly.length; h += 1) {
      const holeCoords = poly[h];
      if (holeCoords === undefined) continue;
      const holeIds = buildRing(holeCoords);
      if (holeIds === undefined) continue;
      raws.push({ id: nextRingId(), vertexIds: holeIds, coords: holeCoords, isOuter: false });
    }
  }
  if (raws.length === 0) return undefined;
  // 輪の親は包含で決める。穴の中の飛び地は差分では独立の片になるので、片の順のまま組むと最上位の
  // 領土が穴の中に重なる形で確定する（分け残しと同じ組み立て）。
  return { shape: createShape(nestRingsByContainment(raws)), vertices };
}

/** 削りで戻さない頂点が無いこと（{@link applyResolutionAt} の B310）。 */
const NOTHING_WITHHELD: ReadonlySet<VertexId> = new Set();

/**
 * U06 — apply one resolution: subtract the priority feature's overlap from the
 * adjust feature, writing the trimmed shape back into the trial state. Returns
 * the new state, or `undefined` when the boolean op was rejected / the adjust
 * feature is not a resolvable leaf (so the orchestrator refuses rather than
 * commit a broken shape, 教訓 5.22 + R2). The adjust feature's history anchor at
 * the anchor time is rebuilt with the trimmed shape.
 */
function applyResolutionAt(
  access: DomainRootAccess,
  anchorTime: TimePoint,
  stopOf?: StopOf,
): (state: DomainRoot, conflict: Conflict, resolution: Resolution) => DomainRoot | undefined {
  const nextVertexId = access.nextVertexId;
  const nextRingId = access.nextRingId;
  const trimAt = (
    state: DomainRoot,
    time: TimePoint,
    resolution: Resolution,
    onlyIfStillOverlapping: boolean,
    /** 期間の途中の錨を削るとき（下の注記）。どちらかがその年に面として居なければ、何もしない。 */
    optional = false,
    /** 戻さない優先した面の頂点（下の B310 の注記）。 */
    withheld: ReadonlySet<VertexId> = NOTHING_WITHHELD,
    /** 戻して辺の途中に入り、後の年に別の座標を持つ頂点を、ここへ集める（下の B310 の注記）。 */
    sliding?: Set<VertexId>,
  ): DomainRoot | undefined => {
    if (nextVertexId === undefined || nextRingId === undefined) return undefined;
    const adjustId = resolution.adjustFeatureId;
    const features = featuresAt(state, time);
    const vertices = verticesAt(state, time);
    // Index the effective-feature list ONCE into a Map for O(1) lookups: this
    // closure is invoked up to maxRounds × #conflicts times in the convergence
    // loop (orchestrator U06), and the previous two Array.find scans were each
    // O(n) over the full (5,000-scale) feature list — O(rounds × conflicts × n)
    // redundant work. Mirrors the displayNamesAt byId pattern (bughunt-t2).
    const byId = new Map<FeatureId, Feature>();
    for (const f of features) byId.set(f.id, f);
    const adjust = byId.get(adjustId);
    const priority = byId.get(resolution.priorityFeatureId);
    if (adjust === undefined || priority === undefined) return optional ? state : undefined;
    if (adjust.kind !== 'leaf' || priority.kind !== 'leaf') return optional ? state : undefined;

    const adjustArea = resolveLeafShape(adjust.shape, vertices);
    const priorityArea = resolveLeafShape(priority.shape, vertices);
    if (adjustArea === undefined || priorityArea === undefined) return undefined;
    // 前の年の解決で削った形がこの年まで続いているなら、もう重なっていない（錨を増やさない）。
    if (
      onlyIfStillOverlapping &&
      detectTerminalOverlaps([
        { id: adjustId, shape: adjustArea },
        { id: priority.id, shape: priorityArea },
      ]).length === 0
    ) {
      return state;
    }

    // 面の全部の周で引き、引けたことを確かめ、集合演算が消した点を打ち直す（B108・B105）。処理は
    // 分け残しと同じ 1 本（開発ガイド §5.44）。引いた結果を整列し直さない（1 つの連続の枠にある）。
    // 全部覆われたら何も残らないので断り、利用者に別の優先を選んでもらう（地物を黙って消さない）。
    // 打ち直す点には、優先した面の頂点のうち削る前の削る面の輪の上に無いものも足す（B282）。削った面の新しい辺は
    // 優先した面の辺そのものなので、その上の一直線上の頂点（辺に足しただけで曲げていない頂点）も削った面の頂点に
    // なるはずだが、集合演算は一直線上の点を消す。戻した点は下の溶接の (A) で優先した面の id に当たり、共有頂点に
    // なる（後の年にその頂点を動かすと削った面も付いて来る）。削る前の削る面の輪の上にある優先した面の頂点は、
    // 削りと関係なく外から触れているだけの点なので戻さない（入れると、利用者が頼んでいない共有ができる。
    // 逆向きの `shareTrimmedCorners` と同じ線）。
    //
    // 戻した頂点が後の年に動き、削った面がそれに付いて行くと、その年の削った面の領土リングが自分と交わる・長さ 0 の
    // 辺ができる・領土リングの検査に新しく違反することがある（B310: 一直線上の頂点が後の年に同じ辺の上を削った面の
    // 角の外まで滑ると、削った面の辺が折り返す）。そのときは、戻して辺の途中に入った頂点のうち後の年に別の座標を
    // 持つものを全部、戻さずに削り直す（それらの頂点は共有しない。B282 の前と同じ形）。判定は解決の全部の年を削り
    // 終えてから（下の `resolveWith` の呼び手）。後の年でも削る面と優先した面が重なるなら、同じ解決がその年を削り直し、
    // 途中の折り返しは残らない。溶接で置き換わった角の付け替え（`snapWeldedCorners`）と、削った面の角を優先した面に
    // 入れる処理（`shareTrimmedCorners`）が、同じときに共有をやめるのと同じ線（技術方針 §6.13）。存続期間の編集の
    // 確定は確定する形の輪の検査を通らないので、ここで見る。
    const restorable = offRings(vertexBodiesOf(priority, vertices), adjust, vertices).filter(
      (v) => !withheld.has(v.id),
    );
    const adjustPoints = [
      ...vertexBodiesOf(adjust, vertices).map((v) => v.coordinate),
      ...restorable.map((v) => v.coordinate),
    ];
    const subtracted = subtractAcrossSeam(adjustArea, priorityArea, adjustPoints);
    if (subtracted.kind !== 'ok') return undefined;
    // HB3-10 — WELD the trimmed boundary onto the vertices that are already there,
    // instead of re-minting the whole ring. The candidate order IS the precedence:
    //   (A) the PRIORITY leaf — the requirement itself. Its boundary is what the
    //       adjust feature was cut back to, so every difference-output coordinate
    //       lying on it is literally the priority's own vertex; citing the SAME
    //       VertexId is what makes the new common edge a real 共有頂点 (FR-30 琥珀 /
    //       FR-31 連動移動) rather than two coincident-but-independent runs that a
    //       later drag would tear apart (and re-open the resolved overlap).
    //   (B) the ADJUST leaf ITSELF — its untouched corners must keep their identity.
    //       The convergence loop trims the SAME adjust against several priorities in
    //       one apply (orchestrator U13), so without (B) round 2 would re-mint the
    //       whole ring and DESTROY round 1's weld, along with any pre-existing share
    //       the adjust already had (the FR-95 継続規則, extended to resolution).
    //   (C) the 直轄領 of the adjust leaf's 上位領域 (nearest first). Not an unrelated
    //       neighbour: a 直轄領 cites its descendants' boundary vertices by id (B192), and
    //       the add settle carved it with the adjust's UNTRIMMED shape, so the corners
    //       where the trim now cuts (a 2 人目 crossing the 1 人目's edge off its
    //       vertices) already exist there as the 直轄領's own vertices. Without (C) the
    //       trim mints a second id at the same coordinate and the 直轄領 stops following
    //       the child (B198 — the B152/B194 hole/overlap again, through the board).
    // 溶接の候補はこの 3 つだけにする。結果にたまたま触れているだけの無関係の隣へ溶接すると、利用者が頼んで
    // いない共有を作る。ただし、削った面が前から引いていた角 d が (A) で相手の角 e に置き換わったなら、d を
    // 引いていたほかの面情報は、溶接の後で吸着と同じく e へ付け替える（下の `snapWeldedCorners`）。
    //
    // 相手の頂点が後の年に動く・別の頂点へ付け替えられるなら、削った面も **その年から一緒に動く**（所有者の
    // 裁定 2026-11-08 午後。利用者が自分で吸着したのと同じ扱い）。溶接は相手の id をそのまま共有し、書いた
    // あとで `followCitedVerticesAt` が後の年の錨を相手の動いた先の座標で挿す（吸着の後追いと同じ 1 本）。
    // 以前は、後の年に動く相手の頂点は溶接せず別の id で同じ場所に置いていたので、後の年に隙間か重なりが
    // できた。一緒に動いた結果、後の年で別の面と重なる・自分の輪が交わるなら、板のやり直しと形の関門が見る。
    const weld = buildWeldIndex([
      vertexBodiesOf(priority, vertices),
      vertexBodiesOf(adjust, vertices),
      ...enclosingDirectDomains(byId, adjustId).map((dd) => vertexBodiesOf(dd, vertices)),
    ]);
    const built = shapeFromMultiPolygon(subtracted.shape, nextVertexId, nextRingId, weld);
    if (built === undefined) return undefined;
    // 保存して読み直した形の面積を確かめる。崩れた形を書くと偽の重なりが出て、やめるしかなくなる。
    if (!shapeKeepsArea(built.shape, built.vertices, subtracted.area)) return undefined;

    const trimmed: LeafFeature = withLeafShape(adjust, built.shape);
    const written = rewriteFeatureAtTime(state, adjustId, time, trimmed, built.vertices);
    if (written === undefined) return undefined;
    const followed = followCitedVerticesAt(state, written, adjustId, time, calendar);
    const pairs = weldedCorners(adjust, vertices, trimmed, built.vertices, priority);
    // 後追いが後の年の錨を書いていなければ、戻した頂点は後の年に動かない（速さのため、まずこれだけを見る）。
    if (sliding !== undefined && followed !== written) {
      for (const id of restoredMidEdgeMovingLater(state, time, trimmed, built.vertices, restorable)) sliding.add(id);
    }
    return snapWeldedCorners(state, followed, pairs, time);
  };
  // 重なりが見つかった年に掛ける。後の年にだけ重なる相手は押した年に居ないので、押した年では削れない。
  // 削る前に、削る面の系列をその重なりの終わる年で割る（B153）。削りは次の錨まで効くので、割らなければ
  // もう重ならない後の年まで削れたままになる。終わる年は確定の検査が見つけた期間（`ConflictSpan.until`）で、
  // ここで計算し直さない。`stopOf` はその年より早く止める年（存続期間の編集の、新しく効くようになった区間の
  // 終わり）。早いほうで割る。
  //
  // 期間の途中に始まる削る面の錨も、同じ解決で全部削る（B153 の GPT の審査）。検出の切れ目に無い錨が期間の
  // 途中にあることがある: 同じ面を別の相手で先に削った解決が、その相手の重なりの終わりに挿した戻しの錨。
  // 切れ目の年だけを削ると、削りはその錨で途切れ、検出のやり直しのたびに 1 つずつしか進まない（終わる年の
  // 違う相手が 9 つあれば、やり直しの上限を超えて編集ごと断る）。期間の途中の錨は、まだ重なっているときだけ
  // 削る（重なっていなければ錨を書き換えない）。
  const resolveWith = (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    withheld: ReadonlySet<VertexId>,
    sliding?: Set<VertexId>,
  ): DomainRoot | undefined => {
    const adjustId = resolution.adjustFeatureId;
    const times = conflict.slices ?? [anchorTime];
    const stopAt: StopOf = (historyId, time) =>
      earlierStop(spanUntil(conflict.time, time), stopOf?.(historyId, time) ?? null);
    let work: DomainRoot = splitAtStops(state, adjustId, times, stopAt);
    for (const { time, inside } of withAnchorsInside(work, adjustId, times, stopAt)) {
      const next = trimAt(work, time, resolution, inside || times.length > 1, inside, withheld, sliding);
      if (next === undefined) return undefined;
      // 削った面の角が優先した面の辺の途中に乗ったら、優先した面にも同じ頂点を入れて共有頂点にする（B198）。
      // 年ごとに入れるので、同じ解決で後の錨を削るときは、優先した面に入った頂点へ溶接する。
      if (next === work) continue;
      const shared = shareTrimmedCorners(work, next, adjustId, resolution.priorityFeatureId, time);
      // 削った面が引かなくなった頂点が、直轄領だけに一直線上の頂点として残るなら、直轄領からも落とす（B324 の C-2）。
      work = dropReleasedDirectDomainVertices(work, shared, adjustId, resolution.priorityFeatureId, time, calendar);
    }
    return work;
  };
  // B310 の判定（`trimAt` の注記）。削った結果の輪が壊れていて、後の年に滑る戻した頂点があるなら、それを戻さずに
  // 削り直した結果を返す（仮決定 9: その頂点はどの年でも共有しない）。削り直しても別の理由で輪が壊れるときも同じ。
  // 戻すと、その別の壊れに折り返しが重なって記録に入る（存続期間の編集の確定には輪の形の関門が無い。B322）。
  // 面の追加では、どちらでも形の関門が断る。削り直しができない（面が崩れる）ときだけ、元の結果を返す。
  return (state, conflict, resolution) => {
    const sliding = new Set<VertexId>();
    const work = resolveWith(state, conflict, resolution, NOTHING_WITHHELD, sliding);
    if (work === undefined || sliding.size === 0 || !breaksTrimmedRings(state, work)) return work;
    return resolveWith(state, conflict, resolution, sliding) ?? work;
  };
}

/** {@link offRings} が辺を緯度の帯で先に落とすときの余白（度）。`liesMidEdge` の幅（目盛り 2 つ）より十分広い。 */
const OFF_RINGS_LAT_SLACK = 1e-4;

/**
 * `candidates` のうち、`feature` の輪の上（輪の頂点と同じ点、または辺の途中）に無いもの（B282。削りの戻す点の
 * 絞り込み）。同じ点かは溶接と同じ量子化の鍵で、辺の途中かは `liesMidEdge`（経度 ±180 をまたぐ辺も見る）で見る。
 * 頂点の多い面どうしの削りを遅くしないよう、輪の座標は 1 度だけ引き、辺を緯度 1 度ごとの帯に分けて、点と同じ帯の
 * 辺だけを見る（緯度は周をまたがない）。
 */
function offRings(candidates: readonly Vertex[], feature: LeafFeature, store: VertexStore): Vertex[] {
  const corners = new Set<string>();
  const bands = new Map<number, { a: Vertex['coordinate']; b: Vertex['coordinate'] }[]>();
  for (const ring of feature.shape.rings) {
    const coords = ring.vertexIds.map((id) => getVertex(store, id)?.coordinate);
    coords.forEach((a, i) => {
      if (a === undefined) return;
      corners.add(vertexCoordKey(a));
      const b = coords[(i + 1) % coords.length];
      if (b === undefined) return;
      const last = Math.floor(Math.max(a.lat, b.lat) + OFF_RINGS_LAT_SLACK);
      for (let band = Math.floor(Math.min(a.lat, b.lat) - OFF_RINGS_LAT_SLACK); band <= last; band += 1) {
        const list = bands.get(band);
        if (list === undefined) bands.set(band, [{ a, b }]);
        else list.push({ a, b });
      }
    });
  }
  return candidates.filter((v) => {
    if (corners.has(vertexCoordKey(v.coordinate))) return false;
    const edges = bands.get(Math.floor(v.coordinate.lat)) ?? [];
    return !edges.some((e) => liesMidEdge(v.coordinate, e.a, e.b));
  });
}

/** 削る前の削る面の角 1 つ（id・座標・輪の前後の頂点）。 */
interface CornerBefore {
  readonly id: VertexId;
  readonly coordinate: Vertex['coordinate'];
  readonly sides: readonly Vertex[];
}

/**
 * 削りの溶接で、削る面が削る前に引いていた角 d が、同じ座標にある優先した面の頂点 e に置き換わった組（d → e）。
 * 溶接は優先した面の頂点を先に当てる（{@link applyResolutionAt} の (A)）ので、削った形の角が d と同じ座標にあると
 * e を引く。
 *
 * 組にするのは、削った形の e の角が d の角の続きであるものだけ: その角の輪の隣の頂点の少なくとも 1 つが、削る前の
 * d の辺の上にある（d の前後の頂点そのもの、同じ点、またはその辺の途中）。同じ点かは、角を引く鍵（`vertexCoordKey`）と
 * 同じく継ぎ目をまたいで読む（`samePointAcrossSeam`。削る面の記録が経度 180 をそのまま持ち、相手の頂点が -180 に
 * 畳まれている形がある。開発ガイド §5.107）。同じ座標の d があっても、d の輪が削りで
 * 丸ごと消え、e の角が別の輪の続きなら組にしない（GPT の審査の指摘 5: 2 つの輪が 1 点で接し、その点を別々の id で
 * 持つ形）。1 つの角に当てはまる d が 2 つ以上あって決められないときも組にしない。
 *
 * 削った形の e の角が、削る前から e だった角の続き（削る前の e の角の隣の頂点の上に、今の角の隣の頂点がある）なら、
 * 置き換わったのではないので組にしない。これは角ごとに見る: 削る面の別の輪が前から e を引いていても、d を e に
 * 置き換えた輪の角は組にする（GPT の審査の指摘: 原点で点で接する飛び地の輪が e を引き、もう 1 つの輪の d が削りで e に
 * 置き換わる形。面情報全体で「前から e を引いていたか」を見ると、d を使うほかの面情報が付け替わらなかった）。
 * d が削る前の記録に居た頂点か、同じダイアログで前の相手を削ったときに入った頂点かは問わない（どちらも、その年に
 * d を使っている面情報がある）。
 */
function weldedCorners(
  adjust: LeafFeature,
  store: VertexStore,
  trimmed: LeafFeature,
  trimmedBodies: readonly Vertex[],
  priority: LeafFeature,
): readonly { readonly dragged: VertexId; readonly target: VertexId }[] {
  const bodyOf = new Map(trimmedBodies.map((v) => [v.id, v]));
  const now = new Set(referencedVertexIds(trimmed));
  const partner = new Set(referencedVertexIds(priority));
  // 削る前の角を座標の鍵で引けるようにする。削った形から消えた角（d の候補）と、相手の頂点で削る前から引いていた角
  // （e が前から e だったかを見る）の両方。
  const cornersByKey = new Map<string, CornerBefore[]>();
  for (const ring of adjust.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((id, j) => {
      if (now.has(id) && !partner.has(id)) return;
      const body = getVertex(store, id);
      if (body === undefined) return;
      const sides = [ids[(j - 1 + ids.length) % ids.length]!, ids[(j + 1) % ids.length]!]
        .map((s) => getVertex(store, s))
        .filter((s): s is Vertex => s !== undefined);
      const key = vertexCoordKey(body.coordinate);
      cornersByKey.set(key, [...(cornersByKey.get(key) ?? []), { id, coordinate: body.coordinate, sides }]);
    });
  }
  const continues = (corner: CornerBefore, next: Vertex): boolean =>
    corner.sides.some(
      (s) =>
        s.id === next.id ||
        samePointAcrossSeam(s.coordinate, next.coordinate) ||
        liesMidEdge(next.coordinate, corner.coordinate, s.coordinate),
    );
  const out = new Map<VertexId, VertexId>();
  for (const ring of trimmed.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((target, i) => {
      if (!partner.has(target)) return;
      const body = bodyOf.get(target);
      if (body === undefined) return;
      const corners = cornersByKey.get(vertexCoordKey(body.coordinate));
      if (corners === undefined) return;
      const neighbours = [ids[(i - 1 + ids.length) % ids.length]!, ids[(i + 1) % ids.length]!]
        .map((n) => bodyOf.get(n))
        .filter((n): n is Vertex => n !== undefined);
      const continuing = corners.filter((c) => neighbours.some((n) => continues(c, n)));
      if (continuing.some((c) => c.id === target)) return;
      const matched = new Set(continuing.filter((c) => !now.has(c.id)).map((c) => c.id));
      if (matched.size === 1) out.set([...matched][0]!, target);
    });
  }
  return [...out].map(([dragged, target]) => ({ dragged, target }));
}

/**
 * 削りの溶接で置き換わった角の組（{@link weldedCorners}）ごとに、利用者が d を e へ吸着したのと同じ確定にする
 * （所有者の答え 2026-12-10: 吸着と同じく、d を使っている全部の面情報を e に付け替える）。中身は「頂点」の道具の
 * 吸着の確定と同じ 1 本（`applyWeldSnap`。開発ガイド §5.44）で、その年に d を引く面情報を e へ付け替え、後ろの錨へ
 * 持ち込み、e の後の年の動きに追わせ、吸着したことの記録を残す。`before` は削る前の根（e の後の年の動きを採る）。
 *
 * 付け替えた面情報が e と一緒に後の年に動いた結果、どこかの錨の面情報の領土リングが新しく領土リングの検査に
 * 違反する、または輪が自分と交わる・長さ 0 の辺ができるなら、その組は付け替えない（d のまま残す。上の B198 の
 * 角の共有と同じ扱い）。存続期間の編集の確定は、確定する形の輪の検査を通らないので、ここで見る（GPT の審査の
 * 指摘 6）。
 */
function snapWeldedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  pairs: readonly { readonly dragged: VertexId; readonly target: VertexId }[],
  time: TimePoint,
): DomainRoot {
  let work = trimmed;
  for (const pair of pairs) {
    const next = applyWeldSnap(before, work, pair, time, calendar);
    if (next === work) continue;
    if (breaksRingHierarchy(work.histories, next.histories, calendar)) continue;
    if (ringShapeViolationsIntroduced(work, next).length > 0) continue;
    work = next;
  }
  return work;
}

/**
 * 重なりのダイアログで `adjustId` を削った年 `time` に、**その削りで新しくできた**頂点（削る前の `before` のその年の
 * 削る面が引いていなかった頂点）のうち、優先した面（`priorityId`）の輪の辺の途中に乗っているものを、その辺にも
 * 入れて共有頂点にする（B198。所有者の答え 2026-11-23「根本の直しに進める」）。削りと関係の無い頂点（離れた飛び地の、
 * 前から優先した面に 1 点で触れているだけの角など）は入れない。入れると、その頂点を動かしたとき優先した面の境まで
 * 付いてくる（GPT の審査の指摘 2）。
 *
 * 削りは優先した面の境まで引くので、削った面の新しい角は優先した面の辺の上に生まれる。優先した面の頂点に当たる
 * 角は溶接（上の `buildWeldIndex`）で同じ id になるが、辺の途中の角は優先した面に頂点が無く T 字のまま残っていた。
 * そのままだと、その角を動かしても優先した面の辺は動かず、どの地物の土地でもない隙間ができる。目盛りへ丸めた角は
 * 相手の辺からわずかに外れるので、あとで削った面を優先した面の下位領域にする所属変更が、直轄領の面積の検算で断る。
 *
 * 入れ方は辺に頂点を足す確定と同じ 1 本（`insertVertexIntoAreaEdge`。開発ガイド §5.44）で、同じ辺を引くほかの
 * 面情報（上位領域の直轄領など）にも入る。線情報には入れない。同じ辺に角が 2 つ乗ることがあるので、1 つ入れる
 * たびに辺を探し直す。
 *
 * その年より後に別の座標を持つ頂点（削る前から削った面が持っていて、後の年の錨で動く角など）は入れない。入れた
 * 錨はその座標のまま続くので、後の年に同じ id が 2 つの座標を持ち、読み込みの検査が食い違いを言う。そういう角は
 * 削る前からの T 字のまま残る（優先した面を後の年に動く角へ付いて行かせるかは、所有者の裁定が無い）。
 *
 * 入れた結果、入れた面情報の領土リングどうしが重なる・穴が外へはみ出すなど、領土リングの検査
 * （`validateRingHierarchy`。読み込みの検査と同じ 1 本）が新しく違反を言うなら、その頂点は入れない（T 字のまま
 * 残す）。削りの切り口は目盛りへ丸めるので優先した面の辺からわずかに外へ出ることがあり、入れると辺が膨らんで、
 * 同じ面の飛び地と重なる（GPT の審査の指摘 1）。後ろの錨へ引き継いだ分も見る。
 */
function shareTrimmedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
): DomainRoot {
  const adjustBefore = featuresAt(before, time).find((f) => f.id === adjustId);
  const old = new Set<VertexId>(adjustBefore === undefined ? [] : referencedVertexIds(adjustBefore));
  let work = trimmed;
  // 入れても優先した面に入らなかった頂点・入れない頂点は、もう試さない（同じ所を回らない）。
  const tried = new Set<VertexId>(old);
  for (;;) {
    const features = featuresAt(work, time);
    const adjust = features.find((f) => f.id === adjustId);
    const priority = features.find((f) => f.id === priorityId);
    if (adjust?.kind !== 'leaf' || priority?.kind !== 'leaf') return work;
    const store = verticesAt(work, time);
    const cited = new Set<VertexId>(priority.shape.rings.flatMap((ring) => ring.vertexIds));
    let found: { readonly start: VertexId; readonly end: VertexId; readonly vertex: Vertex } | undefined;
    search: for (const ring of adjust.shape.rings) {
      for (const id of ring.vertexIds) {
        if (cited.has(id) || tried.has(id)) continue;
        const vertex = getVertex(store, id);
        if (vertex === undefined) continue;
        if (vertexMovesFrom(work.histories, vertex, time, calendar)) {
          tried.add(id);
          continue;
        }
        for (const edgeRing of priority.shape.rings) {
          const i = midEdgeIndexOnRing(vertex.coordinate, edgeRing, store);
          if (i < 0) continue;
          const ids = edgeRing.vertexIds;
          found = { start: ids[i]!, end: ids[(i + 1) % ids.length]!, vertex };
          break search;
        }
      }
    }
    if (found === undefined) return work;
    tried.add(found.vertex.id);
    const histories = insertVertexIntoAreaEdge(
      work.histories,
      { startVertexId: found.start, endVertexId: found.end },
      found.vertex,
      time,
      calendar,
    );
    if (breaksRingHierarchy(work.histories, histories, calendar)) continue;
    work = { ...work, histories };
  }
}

/**
 * 削った形 `trimmed`（頂点の体は `bodies`）に、戻す点 `restore` から一直線上の途中に入った頂点（輪の前後の頂点を
 * 結ぶ辺の上にある。集合演算が消していた点で、B282 で入るようになったもの）のうち、`time` より後の年に別の座標を
 * 持つもの（B310）。角に入った頂点は B282 の前から溶接で共有していたので数えない。輪の検査は頂点の多い面で重いので、
 * これが空でないときだけ回す。
 */
function restoredMidEdgeMovingLater(
  state: DomainRoot,
  time: TimePoint,
  trimmed: LeafFeature,
  bodies: readonly Vertex[],
  restore: readonly Vertex[],
): ReadonlySet<VertexId> {
  const restored = new Map(restore.map((v) => [v.id, v]));
  const bodyOf = new Map(bodies.map((v) => [v.id, v.coordinate]));
  const out = new Set<VertexId>();
  for (const ring of trimmed.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((id, i) => {
      const vertex = restored.get(id);
      const at = bodyOf.get(id);
      const prev = bodyOf.get(ids[(i - 1 + ids.length) % ids.length]!);
      const next = bodyOf.get(ids[(i + 1) % ids.length]!);
      if (vertex === undefined || at === undefined || prev === undefined || next === undefined) return;
      if (liesMidEdge(at, prev, next) && vertexMovesFrom(state.histories, vertex, time, calendar)) out.add(id);
    });
  }
  return out;
}

/**
 * 削りの書き込み（`before` から `after`）で、どこかの錨の面情報の領土リングが、新しく自分と交わる・長さ 0 の辺を
 * 持つ・領土リングの検査に違反するようになったか（B310）。見方は {@link snapWeldedCorners} と同じ 2 つの検査。
 */
function breaksTrimmedRings(before: DomainRoot, after: DomainRoot): boolean {
  return (
    ringShapeViolationsIntroduced(before, after).length > 0 ||
    breaksRingHierarchy(before.histories, after.histories, calendar)
  );
}

/** 削りを止める年を、削る面の系列（持ち主の id）と削る年から決める口。止めないなら null。 */
type StopOf = (historyId: FeatureId, time: TimePoint) => TimePoint | null;

/**
 * 削る年の並び（古い順）。切れ目の年 `times` と、それぞれの切れ目から止める年（`stopAt`。無ければ記録の終わり）
 * までの間に始まる、削る面の系列の錨の年（`inside`）。同じ年は 1 度だけ。
 */
function withAnchorsInside(
  state: DomainRoot,
  adjustId: FeatureId,
  times: readonly TimePoint[],
  stopAt: StopOf,
): readonly { readonly time: TimePoint; readonly inside: boolean }[] {
  const byKey = new Map<number, { time: TimePoint; inside: boolean }>();
  const keyOf = (t: TimePoint): number => normalizeTime(t, calendar) as unknown as number;
  for (const time of times) byKey.set(keyOf(time), { time, inside: false });
  for (const time of times) {
    const found = findHistoryContaining(state, adjustId, time, calendar);
    if (found === undefined) continue;
    const stop = stopAt(found.history.featureId, time);
    for (const entry of found.history.series.entries) {
      if (compareTime(entry.start, time, calendar) <= 0) continue;
      if (stop !== null && compareTime(entry.start, stop, calendar) >= 0) continue;
      const key = keyOf(entry.start);
      if (!byKey.has(key)) byKey.set(key, { time: entry.start, inside: true });
    }
  }
  return [...byKey.values()].sort((a, b) => compareTime(a.time, b.time, calendar));
}

/** `time` を含む重なりの期間の終わり（その年からは重ならない）。終わらない・期間を言わない検出なら null。 */
function spanUntil(conflictTime: Conflict['time'], time: TimePoint): TimePoint | null {
  if (conflictTime.kind !== 'range') return null;
  const span = conflictTime.spans.find(
    (sp) => compareTime(sp.from, time, calendar) <= 0 && (sp.until === null || compareTime(time, sp.until, calendar) < 0),
  );
  return span?.until ?? null;
}

function earlierStop(a: TimePoint | null, b: TimePoint | null): TimePoint | null {
  if (a === null) return b;
  if (b === null) return a;
  return compareTime(a, b, calendar) <= 0 ? a : b;
}

/**
 * 解決で `adjustId` を `times` の年に削る前に、削りを止める年（`stopOf`）で、削る面の系列の錨を割る（その年に
 * 効いている錨と同じ中身の錨を挿す。開発ガイド §5.89: 区間の境目で割り、意図した区間の外を触らない）。
 * 削りは「その年にちょうど始まる錨があればその錨を書き換え、無ければ錨を挿す」ので、どちらでも次の錨まで
 * 効く。割れば、止める年から先は削る前の形のまま残る。挿す中身は **いまの作業中の状態** の錨なので、同じ面を
 * 別の組で先に削っていれば、その削りは残る。止める年が無い・既にその年に錨がある・その年に存在しないなら
 * 割らない。
 */
function splitAtStops(state: DomainRoot, adjustId: FeatureId, times: readonly TimePoint[], stopOf: StopOf): DomainRoot {
  let work = state;
  for (const time of times) {
    const found = findHistoryContaining(work, adjustId, time, calendar);
    if (found === undefined) continue;
    const end = stopOf(found.history.featureId, time);
    if (end === null) continue;
    const series = found.history.series;
    if (series.entries.some((e) => compareTime(e.start, end, calendar) === 0)) continue;
    const effective = resolveAt(series, end, calendar);
    if (effective.kind !== 'present') continue;
    const copy = createAnchor(deriveAnchorId(found.history.featureId, end), effective.entry.anchor.snapshot);
    const split = applyPastEdit(series, end, () => copy, calendar);
    const history: FeatureHistory = { featureId: found.history.featureId, series: split };
    work = { ...work, histories: work.histories.map((h, i) => (i === found.index ? history : h)) };
  }
  return work;
}

/**
 * Write the trimmed `feature` (carrying its new vertices) into `featureId`'s
 * history AT the resolution `anchorTime`, returning a new project.
 *
 * WHY applyPastEdit, NOT an in-place effective-entry swap (temporal-correctness
 * fix): a resolution at year 200 must change the adjust feature only FROM year
 * 200 onward. The previous in-place rewrite replaced the entry effective at the
 * conflict time, so a feature anchored at year 100 (still effective at 200) had
 * its year-100 anchor overwritten — silently mutating its shape for years
 * 100–199 too. `applyPastEdit` instead UPDATES the anchor when one already starts
 * exactly at `anchorTime`, or INSERTS a new anchor at `anchorTime` inheriting the
 * effective state otherwise (U09 §5.7), so earlier slots are untouched (FR-55).
 * The anchor id is derived deterministically (deriveAnchorId) so a redo replays
 * the same identity (教訓 5.20), consistent with apply-proposal.ts.
 */
function rewriteFeatureAtTime(
  state: DomainRoot,
  featureId: FeatureId,
  anchorTime: TimePoint,
  feature: Feature,
  newVertices: readonly Vertex[],
): DomainRoot | undefined {
  // 削る面の自分の歴史へ書く（持ち主が重複した壊れたファイルでは、その年に効いている方。確定と同じ探し方
  // `findHistoryContaining`。記録の置き場は自分の歴史の錨の 1 通り。B58）。
  const found = findHistoryContaining(state, featureId, anchorTime, calendar);
  if (found === undefined) return undefined;
  const { index, history } = found;
  // 削る面はその年に面として居る（呼び手の `trimAt` が同じ状態・同じ年で確かめた）ので、自分の歴史のその年に効く錨に
  // 載っている（持ち主が重複した壊れたファイルでも、探し方はその年に載せている方を返す）。載っていないのは、その地物の
  // 記録がほかの地物の歴史の錨の中にある揃っていない記録だけで、そのときは削らずに断る（投げない。確定の口は時刻の
  // 関門より前に試しの確定を作る。B58-5）。
  const current = resolveAt(history.series, anchorTime, calendar);
  if (current.kind !== 'present' || !current.entry.anchor.snapshot.features.some((f) => f.id === featureId)) {
    return undefined;
  }
  // Base the new anchor on the state effective at anchorTime (`current`: the anchor that
  // applyPastEdit updates when one starts exactly there, or inherits from when it inserts):
  // swap only the adjust feature for its trimmed form and carry the difference's new
  // vertices alongside the inherited ones (the whole snapshot is one unit).
  const base = current.entry.anchor.snapshot;

  const newSeries = applyPastEdit(
    history.series,
    anchorTime,
    (): Anchor => {
      const features = base.features.map((f) => (f.id === featureId ? feature : f));
      // Prune to what the NEW snapshot's features actually reference: the trim
      // replaces the adjust feature's shape with a smaller one, so its former
      // (now-unreferenced) boundary vertices would otherwise linger as orphans in
      // the write-back store and accrue across successive conflict-convergence
      // rounds — leaking into the shared cross-history store and later raising a
      // spurious divergence (第7波 データ整合 LOW). Vertices any surviving feature
      // still cites (shared boundaries, untouched siblings) are retained.
      const vertices = pruneVertexStore(
        createVertexStore([...base.vertices.byId.values(), ...newVertices]),
        features,
      );
      return createAnchor(
        deriveAnchorId(featureId, anchorTime),
        createAnchorSnapshot(features, vertices),
      );
    },
    calendar,
  );

  // Preserve the OWNING history's id; only the feature inside the snapshot was trimmed.
  const newHistory: FeatureHistory = { featureId: history.featureId, series: newSeries };
  const histories = state.histories.map((h, i) => (i === index ? newHistory : h));
  // SPREAD to preserve ALL of state's fields — including the optional
  // DomainProject.uiSettings (FR-109/110). Rebuilding as a `{ histories, settings,
  // baseMap }` literal silently DROPS uiSettings, so a conflict-resolution difference
  // write-back on a loaded project carrying a persisted palette would lose it — then
  // paletteFromRoot falls back to DEFAULT and a later auto-recolor paints with the
  // wrong palette (Codex F1; mirrors apply-proposal's withHistories spread).
  return { ...state, histories };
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
    const result = runResolutionsGuarded(
      access,
      withTrimGapGuard(access, ports, proposal.anchorTime, all),
      proposal,
      all,
      spatialCache,
      detector,
      stopOf,
    );
    // 板の中で断られたときも、どの面のどの年の形かを言う（板は `message` をそのまま出す）。
    return result.status === PROCESS_STATUS.Rejected
      ? { ...result, message: trimGapRejectionMessage(result) ?? editRejectionMessage(result) }
      : result;
  };
}

// --- 競合解決の削りで、集約地物の中に隙間を作らない（B348）-----------------------------------
//
// 競合解決で集約地物の下位領域を削ると、削った所に下位領域でない面が入り、集約地物の外形の中に、どの
// 下位領域でもない所ができることがある（例: 上位領域なしの面を 2 つの下位領域の境をまたいで描き、描いた
// 面を優先する）。読み込みの検査（`checkAggregateShapes`）はこれを「下位領域どうしのあいだに隙間があります」
// と言い、集約地物は内部に隙間を作らない（FR-39）ので、確定でも同じ判定で断る。
//
// 見るのは **削られた地物（解決の `adjustFeatureId`）の上位領域だけ** で、確定済みの形でも隙間があった
// 集約地物では断らない（前からの隙間で、ほかの編集を止めない）。競合の無い確定（削りが無い）には掛けない:
// 分割や終わらせる操作で隙間ができる形（B283・B286）は、所有者の答えを待っている。
// 削った形は後の錨まで続くので、押した年だけでなく、重なりの検出と同じ後の切れ目（`laterSlices`）でも見る。

/** 競合解決の削りで、集約地物の下位領域どうしのあいだに隙間ができる（確定の前の関門の違反）。 */
const TRIM_GAP_KIND = 'trim-aggregate-gap' as const;

interface TrimGapViolation {
  readonly kind: typeof TRIM_GAP_KIND;
  readonly aggregateId: FeatureId;
  /** 隙間ができる集約地物の名前（その年の記録の名前）。 */
  readonly aggregateName: string;
  /** 隙間ができる最初の年。 */
  readonly at: TimePoint;
}

function isTrimGapViolation(v: unknown): v is TrimGapViolation {
  return typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === TRIM_GAP_KIND;
}

/** 断られた結果がこの関門のものなら、その文。違えば undefined。 */
function trimGapRejectionMessage(rejected: RejectedResult): string | undefined {
  const detail = rejected.detail;
  const first = Array.isArray(detail) ? detail.find(isTrimGapViolation) : undefined;
  if (first === undefined) return undefined;
  return CONSISTENCY_BINDING_TEXT.trimAggregateGap(first.aggregateName, formatTimePoint(first.at));
}

/** `ids` の上位領域を、その年の森で親をたどって全部集める（輪になっていても止まる）。 */
function ancestorsInForest(forest: Forest, ids: ReadonlySet<FeatureId>): Set<FeatureId> {
  const parentOf = new Map<FeatureId, FeatureId>();
  for (const [parent, children] of forest.childrenOf) for (const child of children) parentOf.set(child, parent);
  const out = new Set<FeatureId>();
  for (const id of ids) {
    let parent = parentOf.get(id);
    while (parent !== undefined && !out.has(parent)) {
      out.add(parent);
      parent = parentOf.get(parent);
    }
  }
  return out;
}

/** `ids` の下の木の地物を、その年の森で全部集める（`ids` 自身は入れない。輪になっていても止まる）。 */
function descendantsInForest(forest: Forest, ids: ReadonlySet<FeatureId>): Set<FeatureId> {
  const out = new Set<FeatureId>();
  const stack = [...ids];
  while (stack.length > 0) {
    for (const child of forest.childrenOf.get(stack.pop()!) ?? []) {
      if (out.has(child) || ids.has(child)) continue;
      out.add(child);
      stack.push(child);
    }
  }
  return out;
}

/** 隙間のある集約地物の id（`onlyFor` の中だけ）。 */
function gappedAggregates(
  root: DomainRoot,
  time: TimePoint,
  onlyFor: ReadonlySet<FeatureId>,
  memo: AggregateShapeMemo,
  forest: Forest = buildForest(featuresAt(root, time)),
): Set<FeatureId> {
  const out = new Set<FeatureId>();
  for (const v of checkAggregateShapes(forest, verticesAt(root, time), onlyFor, memo)) {
    // 先頭は集約地物自身（`checkAggregateShapes` の約束）。解決できない形は隙間と読まない。
    if (v.kind === HIERARCHY_VIOLATION.AggregateShapeMismatch) out.add(v.featureIds[0]!);
  }
  return out;
}

/**
 * 競合解決で削られた地物 `adjusted` の上位領域に、確定済みの形には無かった隙間ができたか。できたなら最初の
 * 1 件を違反にして返す。
 */
function trimGapsIntroduced(
  committed: DomainRoot,
  finalState: DomainRoot,
  adjusted: ReadonlySet<FeatureId>,
  anchorTime: TimePoint,
): readonly TrimGapViolation[] {
  if (adjusted.size === 0) return [];
  const afterMemo = createAggregateShapeMemo();
  const beforeMemo = createAggregateShapeMemo();
  const later = laterSlices(committed, finalState, anchorTime);
  // 見張る地物（削られた地物・その上位領域・上位領域の下の木）の形と所属が変わらない切れ目は、前の切れ目と同じ
  // 判定なので組み立てない（重なりの検出と同じ口。名前だけ変えた記録も飛ばす。後の年が 50 あれば、全部を
  // 組み立てると確定 1 回が約 0.4 秒延びた）。
  const quiet = later.length === 0 ? undefined : quietSliceTest(committed, finalState);
  let watched: QuietSliceBasis | undefined;
  let previousTime = anchorTime;
  for (const { at: time, reached } of [{ at: anchorTime, reached: true }, ...later]) {
    if (!reached) {
      watched = undefined;
      continue;
    }
    if (watched !== undefined && quiet?.(time, previousTime, watched) === true) {
      previousTime = time;
      continue;
    }
    previousTime = time;
    const forest = buildForest(featuresAt(finalState, time));
    const ancestors = ancestorsInForest(forest, adjusted);
    watched = { involved: new Set([...adjusted, ...ancestors, ...descendantsInForest(forest, ancestors)]), involvedBox: undefined };
    if (ancestors.size === 0) continue;
    const after = gappedAggregates(finalState, time, ancestors, afterMemo, forest);
    if (after.size === 0) continue;
    const before = gappedAggregates(committed, time, after, beforeMemo);
    for (const id of after) {
      if (before.has(id)) continue;
      return [
        {
          kind: TRIM_GAP_KIND,
          aggregateId: id,
          aggregateName: forest.byId.get(id)?.attributes.name ?? '',
          at: time,
        },
      ];
    }
  }
  return [];
}

/**
 * 競合解決の確定の関門に、{@link trimGapsIntroduced} を重ねる。束ねの関門（輪の形）が先に断れば、その違反だけを
 * 返す（文はそちらで言う）。
 */
function withTrimGapGuard<Snapshot>(
  access: DomainRootAccess,
  ports: ConsistencyPorts<DomainRoot, Snapshot>,
  anchorTime: TimePoint,
  resolutions: readonly Resolution[],
): ConsistencyPorts<DomainRoot, Snapshot> {
  const adjusted = new Set(resolutions.map((r) => r.adjustFeatureId));
  return {
    ...ports,
    checkBeforeCommit: (finalState) => {
      const first = ports.checkBeforeCommit?.(finalState) ?? [];
      if (first.length > 0) return first;
      return trimGapsIntroduced(access.getRoot(), finalState, adjusted, anchorTime);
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
  // bughunt3: one incremental terminal-shape cache per binding, threaded through
  // every confirm / apply-resolutions over this binding so an edit re-resolves
  // only the touched terminals (NFR 5.x — 5,000-terminal scale stays O(touched)).
  const spatialCache = createTerminalShapeCache();
  // 足した面の重なりを、その面が効く後の年まで見る（B129）。形を変える編集と同じ検出。
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      withCreateRefusalMessage(
        runGuarded(
          access.getRoot(),
          proposal,
          bindPortsToProposal(access, ports, proposal, spatialCache, detector),
        ),
      ),
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(access, ports, proposal, spatialCache, detector);
      return (resolutions) => withCreateRefusalMessage(apply(resolutions));
    },
  };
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

export const createLiveEditBinding: CreateLiveEditBinding = (access, label) => {
  const ports = editPorts(access, label);
  const spatialCache = createTerminalShapeCache();
  return {
    ports,
    startProcess: (proposal) =>
      runGuarded(
        access.getRoot(),
        proposal,
        bindPortsToProposal(access, ports, proposal, spatialCache),
      ),
    applyResolutionsFor: (proposal) =>
      createAccumulatingApply(access, ports, proposal, spatialCache),
  };
};

/**
 * 形を変える編集の束ね（B97 の輪郭の道具、B98 の頂点のドラッグ・面の移動・辺からの頂点の追加）。
 * 編集の束ねと同じ手順で、検出だけ {@link introducedOverlapsDetector}（形の変わった面の、増えた
 * 重なりだけ）。板を出す確定と板の適用が同じ検出を見る（FR-29 / FR-62）。
 */
export const createLiveShapeEditBinding: CreateLiveShapeEditBinding = (access, label) => {
  const ports = editPorts(access, label);
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      runGuarded(
        access.getRoot(),
        proposal,
        bindPortsToProposal(access, ports, proposal, spatialCache, detector),
      ),
    applyResolutionsFor: (proposal) =>
      createAccumulatingApply(access, ports, proposal, spatialCache, detector),
  };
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
  // 隣の面は共有辺の途中に切り口が入るだけで形は変わらないが、もとから自分の辺に頂点が触れている隣では、
  // 切り口で辺が 2 つに割れて「触れている辺の組」が増え、関門が交差が増えたと読んで断った（GPT の審査）。
  const portsFor = (proposal: EditProposal<SplitSnapshot>): ConsistencyPorts<DomainRoot, SplitSnapshot> => {
    const pieces = new Set<FeatureId>([
      proposal.snapshot.inheritorFeatureId,
      ...(proposal.snapshot.newFeatures ?? [proposal.snapshot.newFeature]).map((f) => f.id),
    ]);
    return {
      ...ports,
      checkBeforeCommit: (finalState) =>
        ringShapeViolationsIntroduced(access.getRoot(), finalState).filter((v) => pieces.has(v.featureId)),
    };
  };
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      withCreateRefusalMessage(
        runGuarded(
          access.getRoot(),
          proposal,
          bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector),
        ),
      ),
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(access, portsFor(proposal), proposal, spatialCache, detector);
      return (resolutions) => withCreateRefusalMessage(apply(resolutions));
    },
  };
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
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      withCreateRefusalMessage(
        runGuarded(
          access.getRoot(),
          proposal,
          bindPortsToProposal(access, portsFor(proposal), proposal, spatialCache, detector),
        ),
      ),
    applyResolutionsFor: (proposal) => {
      const apply = createAccumulatingApply(access, portsFor(proposal), proposal, spatialCache, detector);
      return (resolutions) => withCreateRefusalMessage(apply(resolutions));
    },
  };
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
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      runGuarded(
        access.getRoot(),
        proposal,
        bindPortsToProposal(access, ports, proposal, spatialCache, detector),
      ),
    applyResolutionsFor: (proposal) =>
      createAccumulatingApply(access, ports, proposal, spatialCache, detector),
  };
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
  const spatialCache = createTerminalShapeCache();
  const detector = introducedOverlapsDetector(createTerminalShapeCache());
  return {
    ports,
    startProcess: (proposal) =>
      runGuarded(
        access.getRoot(),
        proposal,
        bindPortsToProposal(access, ports, proposal, spatialCache, detector),
      ),
    applyResolutionsFor: (proposal) =>
      createAccumulatingApply(access, ports, proposal, spatialCache, detector),
  };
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
 * shape add / knife / edit commits use (via {@link makeCommand}), so it records as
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

  // The lifecycle delta drives selection re-resolution (教訓 5.11): a feature
  // present in the baseline histories but absent from the final ones was DELETED
  // (the target plus any 連鎖-pruned aggregate, FR-35); everything still present
  // SURVIVED. NOTE: the shared {@link makeCommand} cannot be reused here — it only
  // ever reports `created` in the forward result (its lifecycle model is add/split,
  // where nothing disappears), so a deletion would silently report no `deleted`
  // ids and selection would keep the gone feature. We build the swap command with
  // the correct delete result directly (教訓 5.23 symmetric execute/undo).
  const { deleted, survived } = planned;
  const forward: CommandResult = createCommandResult({ deleted, survived });
  // Undo brings the deleted features back: report them as created so selection
  // re-resolution can promote them again, mirroring the forward touched set.
  const backward: CommandResult = createCommandResult({
    created: deleted,
    survived,
    touched: forward.touched,
  });

  const swap: Command<DomainRoot> = {
    kind: DELETE_COMMIT_KIND,
    label: UI_COMMAND_LABEL.Delete,
    execute(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
    undo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: root, result: backward };
    },
    redo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
  };
  // Wrap in a composite so it records as ONE indivisible undo unit, consistent with
  // every other commit (isCompositeCommand-friendly; FR-73 / FR-94).
  return createCompositeCommand(UI_COMMAND_LABEL.Delete, [swap]);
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
      readonly promoted: readonly FeatureId[];
      readonly cascaded: readonly CascadedEnd[];
      readonly restored: readonly RestoredChild[];
      readonly leafPeriods: readonly LeafPeriod[];
    }
  | { readonly ok: false; readonly reason: IntervalRejectReason } {
  if (intervalIntentChangesNothing(root, intent)) return { ok: false, reason: { code: 'noChange' } };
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
    return {
      ok: false,
      reason: { code: intent.op === ANCHOR_INTERVAL_OP.Delete ? 'deleteChangesNothing' : 'noChange' },
    };
  }
  return {
    ok: true,
    finalState: { ...root, histories: edited.histories },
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
  const { finalState, promoted } = edited;

  // The feature's identity is unchanged — only its existence interval moved — so it
  // SURVIVES; report it touched so selection re-resolves against the new interval (a
  // feature whose start moved past the current time will be dropped by the existence
  // re-validation funnel, exactly as a time move would, 教訓 5.11). Symmetric execute /
  // undo (教訓 5.23): the root is immutable so the swap replays deterministically.
  return {
    ok: true,
    command: intervalSwapCommand(root, finalState, [intent.featureId, ...promoted, ...edited.restored.map((r) => r.featureId)]),
    cascaded: edited.cascaded,
    restored: edited.restored,
  };
}

/**
 * 存続期間の編集の取り消し単位（根を丸ごと入れ替える）。地物は消えも生まれもしないので、触った地物を
 * 生き残りとして言う（選択はその地物の新しい区間で洗い直す。教訓 5.11）。触った地物を絞るので、
 * 元に戻す枠がその地物の名前を言える（`soleTouchedFeatureName`）。
 */
function intervalSwapCommand(
  root: DomainRoot,
  finalState: DomainRoot,
  touched: readonly DomainId[],
): Command<DomainRoot> {
  const survived: ReadonlySet<DomainId> = new Set<DomainId>(touched);
  const forward: CommandResult = createCommandResult({ survived });
  const backward: CommandResult = createCommandResult({ survived });

  const swap: Command<DomainRoot> = {
    kind: INTERVAL_COMMIT_KIND,
    label: UI_COMMAND_LABEL.Interval,
    execute(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
    undo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: root, result: backward };
    },
    redo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
  };
  // Wrap in a composite so it records as ONE indivisible undo unit (FR-73 / FR-94).
  return createCompositeCommand(UI_COMMAND_LABEL.Interval, [swap]);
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
      const before = entrySpan(entries, i).to;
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
function newlyEffectiveSpans(before: FeatureHistory | undefined, after: FeatureHistory): readonly EntrySpan[] {
  const cuts = distinctAnchorTimes(before === undefined ? [after] : [before, after], calendar);
  const spans: { from: TimePoint; to: TimePoint | null }[] = [];
  cuts.forEach((at, i) => {
    const now = resolveAt(after.series, at, calendar);
    if (now.kind !== 'present') return;
    const was = before === undefined ? undefined : resolveAt(before.series, at, calendar);
    if (was?.kind === 'present' && was.entry.anchor === now.entry.anchor) return;
    const to = cuts[i + 1] ?? null;
    const last = spans[spans.length - 1];
    if (last !== undefined && last.to !== null && compareTime(last.to, at, calendar) === 0) last.to = to;
    else spans.push({ from: at, to });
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
function divergesAt(histories: readonly FeatureHistory[], at: TimePoint, id: VertexId): boolean {
  let first: Vertex | undefined;
  for (const history of histories) {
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
  const times = [
    from,
    ...distinctAnchorTimes([...relevant.result, ...relevant.committed], calendar).filter(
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
    const present: AnchorSnapshotOf[] = [];
    const changed: AnchorSnapshotOf[] = [];
    for (const history of relevant.result) {
      const now = resolveAt(history.series, at, calendar);
      if (now.kind !== 'present') continue;
      const prior = priorById.get(history.featureId);
      const before = prior === undefined ? undefined : resolveAt(prior.series, at, calendar);
      present.push(now.entry.anchor.snapshot);
      if (before?.kind !== 'present' || before.entry.anchor !== now.entry.anchor) {
        changed.push(now.entry.anchor.snapshot);
      }
    }
    for (const mine of changed) {
      for (const other of present) {
        if (other === mine) continue;
        for (const id of differingIds(mine, other)) {
          if (divergesAt(relevant.committed, at, id)) continue;
          const part = citingFeature(mine, id);
          const subject = featuresAt(result, at).find((f) => f.id === subjectId);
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
    const memo = new Map<FeatureId, readonly EntrySpan[]>();
    const spansOf = (historyId: FeatureId): readonly EntrySpan[] => {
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
        (sp) => compareTime(sp.from, time, calendar) <= 0 && (sp.to === null || compareTime(time, sp.to, calendar) < 0),
      )?.to ?? null;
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
        touched: [intent.featureId, ...edited.promoted, ...edited.restored.map((r) => r.featureId)],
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
        portsFor(proposal),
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
    const feature = featuresAt(current, at).find((f) => f.id === featureId);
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

  const finalState = current;
  const touched: ReadonlySet<DomainId> = new Set<DomainId>(changed);
  const forward: CommandResult = createCommandResult({ survived: touched, touched });
  const backward: CommandResult = createCommandResult({ survived: touched, touched });
  const swap: Command<DomainRoot> = {
    kind: BULK_EDIT_COMMIT_KIND,
    label: UI_COMMAND_LABEL.BulkKindLabel,
    execute(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
    undo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: root, result: backward };
    },
    redo(state: DomainRoot): CommandOutcome<DomainRoot> {
      void state;
      return { state: finalState, result: forward };
    },
  };
  // ほかの確定と同じく複合で包む（1 つの不可分な取り消し単位＝ FR-73 / FR-94）。
  return {
    command: createCompositeCommand(UI_COMMAND_LABEL.BulkKindLabel, [swap]),
    changedIds: changed,
  };
}
