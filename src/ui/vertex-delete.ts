// FR-87 / FR-88 頂点削除 — the pure PLAN builder that turns a live vertex selection
// into ONE complete-state edit (single undo unit) or a below-threshold feature
// deletion, WITHOUT writing any state. It is the wiring rule the composition root
// (App.tsx) drives through the SAME confirm seam ring-edit / attribute-edit use.
//
// WHY THIS FILE EXISTS (単一真実源 5.29 / testable seam 5.34):
// The 頂点削除 導線 (Delete キー・編集メニュー・FR-96 右クリック「削除」) all dispatch the
// ONE COMMAND_ID.EditDelete command (5.13). When a vertex is selected that command
// must delete the vertex(es) rather than the whole feature. Folding a multi-vertex
// selection into ONE FeatureSnapshot, resolving each leaf vertex's ring against the
// EVOLVING feature, and short-circuiting to a below-threshold feature deletion is a
// non-trivial rule that must be ONE testable place — not inlined in the App effect.
//
// It NEVER re-implements the削除 thresholds: it chains the domain's SINGLE
// {@link deleteVertex} over the evolving in-memory feature (2点未満で線削除 /
// 3点未満でリード削除 U07 / 領土0で面削除 / 点は点情報削除 — all decided by deleteVertex,
// edit-ops.ts). Pure: the caller passes the live root + time + selection.

import { planVanishEmptiedParents } from '../domain/affiliation/emptied-parents';
import { intersectIntervals } from '../domain/affiliation/interval-edit';
import { deleteVertex, type FeatureEditResult } from '../domain/editing/index';
import { buildSnapshot, type FeatureSnapshot } from '../domain/editing/index';
import { FEATURE_KIND, featureDisplayName, type Feature } from '../domain/feature';
import { existenceIntervals } from '../domain/hierarchy/existence';
import type { FeatureId, RingId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import type { TimePoint } from '../domain/time/time-point';
import type { Calendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import { findJunctionVertexDelete, releaseSharedCollinearVertices } from '../domain/editing/shared-vertex-delete';
import { getCalendar } from '../domain/time/calendar';
import { featureByIdAt, featuresAt, liveExistenceIndex } from './live-lookup';
import { APP_STRINGS } from './shell/strings';
import { cascadedImpactLines, type CascadedImpact } from './property/end-here-impact';
import { PROPERTY_STRINGS } from './property/messages';
import { emptiedReturnLines } from './reparent/carry-notice';
import { REPARENT_STRINGS, REPARENT_TEXT } from './reparent/strings';
import { formatTimePoint } from './timeline/time-display';
import {
  createEditProposal,
  PROCESS_STATUS,
  REJECTION_KIND,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
  type Resolution,
} from '../domain/consistency/index';
import type { NextTargetPreference } from '../domain/selection/index';
import { EDIT_OPERATION, tagRejectionOperation } from './ring-hierarchy-gate';

/** The proposal-bound U35 apply-resolutions adapter (matches ApplyResolutions<S>). */
type ApplyResolutionsFn<S> = (resolutions: readonly Resolution[]) => ProcessResult<S>;

/**
 * The live domain context a plan is built against (read fresh — never a stale
 * capture, 教訓 5.6). Mirrors {@link EditSnapshotContext} but this module only reads
 * the root at the anchor time.
 */
export interface VertexDeleteContext {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
}

/** The vertex selection a delete acts on (= SelectionState.vertexOwner + vertexIds). */
export interface VertexSelection {
  readonly ownerFeatureId: FeatureId;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * The computed outcome of a vertex-delete request:
 *   - `null` … no-op: no owner/vertices, an aggregate (shapeless FR-35), a stale
 *      target, or every deleteVertex step returned undefined → NO command, NO
 *      ghost history entry (教訓 5.24).
 *   - `delete-feature` … a threshold drop (line<2 / leaf no-territory / point):
 *      the caller delegates to the SINGLE all-anchor delete truth source
 *      (createDeleteFeatureCommandForRoot) — NO: see below. It is a TIME-SLICE
 *      delete through the SAME FeatureSnapshot(deletedFeatureId) confirm path, so
 *      the feature is dropped ONLY at the anchor time (belowThreshold study result).
 *   - `survive` … the feature continues with vertices removed: the caller confirms
 *      the snapshot through the integrity pipeline and records ONE undo unit.
 */
export type VertexDeletePlan =
  | {
      readonly kind: 'survive';
      readonly featureId: FeatureId;
      readonly snapshot: FeatureSnapshot;
    }
  | {
      readonly kind: 'delete-feature';
      readonly featureId: FeatureId;
      readonly snapshot: FeatureSnapshot;
    }
  | {
      /**
       * 断る（B-2 の仮決定 28）: 選んだ面情報では一直線上の途中の頂点が、ほかの面情報の角になっている年がある（3 つ以上の
       * 面情報が集まる点）。`message` を状態行に出し、何も確定しない。
       */
      readonly kind: 'refused';
      readonly featureId: FeatureId;
      readonly message: string;
    };

/**
 * The ring that owns `vertexId` on THIS feature instance (for a leaf), scanning the
 * feature's own rings — NOT the live root — so a chained delete that reorganized the
 * ring set resolves against the EVOLVING feature (multiVertex study warning). The
 * FIRST ring citing the vertex, matching the rule {@link deleteLeafVertex} uses. For
 * a point / line the ring is irrelevant (deleteVertex ignores it). Pure.
 */
export function ringIdForVertexInFeature(
  feature: Feature,
  vertexId: VertexId,
): RingId | undefined {
  if (feature.kind !== FEATURE_KIND.Leaf) return undefined;
  for (const ring of feature.shape.rings) {
    if (ring.vertexIds.includes(vertexId)) return ring.id;
  }
  return undefined;
}

/**
 * **形が成り立たなくなってその年から地物が消えるとき、後の年の記録で再び現れる年**（バグ狩り
 * 2026-11-08 の 4 回目 1-8）。
 *
 * 頂点を減らしすぎた削除（{@link buildVertexDeletePlan} の `delete-feature`）と最後の外周の削除は、
 * どちらも「その年の写しから地物を外す」確定（`deletedFeatureId` の写し → `applyEditProposal` →
 * `applyPastEdit`）で、効くのはその年から **次の錨の前まで** である。後の錨は書き換えないので、
 * 後の年に錨があれば地物はその年から再び現れる（その年に編集した形が次の錨まで効くのと同じ作り）。
 * 板は「この年からこの地物そのものが消えます」とだけ言っていたので、後の年に現れることを言わなかった。
 *
 * 確定が書き換えるのは `at` の時点でこの地物を載せている、この地物自身の歴史の錨（下位領域も自分の歴史の錨を
 * 持つ。開くときに揃える。B58）だけで、**後の錨は残る**。だから、残る記録の始まりは、自分の歴史の錨のうち、
 * この地物を載せていて `at` より後に始まる錨のいちばん早い開始（記録を引く。確定の前の記録では、地物はその錨まで
 * 続けて存在するので、存在する区間の始まりからは引けない）。無ければ null（その年から先は存在しない）。
 *
 * 「再び現れる」のは、その年から先で **最初に存在する年**（地図・一覧と同じ読み取り。`existenceIntervals`）。残る
 * 記録の始まりの年に存在しない地物（上位領域がその年に集約地物として存在しない直轄領）は、存在するようになる年を
 * 言い、残る記録のどの年にも存在しなければ null。純粋。
 */
export function reappearsAfterSliceDelete(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  let kept: TimePoint | null = null;
  for (const entry of root.histories.find((h) => h.featureId === featureId)?.series.entries ?? []) {
    if (compare(entry.start, at, calendar) <= 0) continue;
    if (kept !== null && compare(entry.start, kept, calendar) >= 0) continue;
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) continue;
    kept = entry.start;
  }
  if (kept === null) return null;
  const later = intersectIntervals(
    existenceIntervals(liveExistenceIndex(root, calendar), featureId),
    [{ start: kept, end: null }],
    calendar,
  );
  return later[0]?.start ?? null;
}

/**
 * **形が成り立たなくなってその年から地物が消えるとき、下位領域を全て失って自動で消える上位領域の予告**（バグ狩り
 * 6 回目の H2）。頂点の削除と穴・飛び地の道具の最後の外周の削除の確認が、「一緒に消えるもの」の後に出す。文は
 * 所属変更・結ぶの板と同じ 2 つ（「…は下位領域を全て失うので、この年から自動で消えます。」と、後の年に下位領域が
 * 戻るなら「自動で消える…は、○年から再び現れます。」）。確定の年には消えず、後の年に下位領域を全て失う上位領域
 * （兄弟が先に居なくなっている形。審査の指摘）は、「この年に終わったことにする」の板と同じ文で、その年と、戻る年を
 * 言う（`cascadedImpactLines`）。数え方は確定と同じ `planVanishEmptiedParents` を、確定の前の記録に当てる
 * （教訓 5.26）。消える上位領域が無ければ空。純粋。
 */
export function sliceDeleteEmptiedNotice(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  const plans = planVanishEmptiedParents(root.histories, featureId, at, calendar);
  const features = featuresAt(root, at);
  const names = plans.flatMap((p) => {
    if (!p.emptiedAtStart) return [];
    const feature = features.find((f) => f.id === p.featureId);
    return feature === undefined ? [] : [featureDisplayName(feature)];
  });
  // 後の年にだけ居なくなる上位領域。名前はその区間の始まりの年の姿、戻る年は区間の終わりに編集の前の記録で居る年。
  const later: CascadedImpact[] = plans.flatMap((p) =>
    p.emptiedAtStart
      ? []
      : p.lost.flatMap((iv) => {
          const feature = featureByIdAt(root, iv.start, p.featureId);
          if (feature === undefined) return [];
          const back = iv.end === null ? undefined : featureByIdAt(root, iv.end, p.featureId);
          return [
            {
              name: featureDisplayName(feature),
              yearLabel: formatTimePoint(iv.start),
              ...(iv.end === null || back === undefined
                ? {}
                : { returnsAt: iv.end, returnsAsLeaf: back.kind !== FEATURE_KIND.Aggregate }),
            },
          ];
        }),
  );
  return [
    ...(names.length === 0
      ? []
      : [
          REPARENT_STRINGS.previewAutoRemoved(names.join(REPARENT_TEXT.nameSeparator)),
          ...emptiedReturnLines(plans, features, calendar),
        ]),
    ...cascadedImpactLines(later),
  ];
}

/**
 * Build the ONE-undo-unit plan for deleting the selected vertices of a single
 * feature (FR-81 guarantees ONE owner). Chains {@link deleteVertex} over the
 * EVOLVING in-memory feature so a multi-vertex selection folds into ONE
 * FeatureSnapshot; a step that drops the feature below threshold short-circuits to a
 * single `deletedFeatureId` snapshot (the remaining deletes are moot). Returns
 * `null` for a no-op (aggregate / stale / all-undefined) so the caller records no
 * ghost history (教訓 5.24). Pure — reads the live root at the anchor time only.
 */
export function buildVertexDeletePlan(
  ctx: VertexDeleteContext,
  selection: VertexSelection,
): VertexDeletePlan | null {
  if (selection.vertexIds.size === 0) return null;
  const root = ctx.getRoot();
  const time = ctx.getTime();
  const feature0 = featureByIdAt(root, time, selection.ownerFeatureId);
  if (feature0 === undefined) return null; // owner absent at this time → no-op.

  // Deterministic order so a redo replays identically: iterate the feature's own
  // vertex-id order, deleting only those actually selected. (A selected id absent
  // from the feature is a stale target → deleteVertex returns undefined → skipped.)
  const orderedTargets = orderedSelectedVertexIds(feature0, selection.vertexIds);
  if (orderedTargets.length === 0) return null; // nothing on this feature is selected.

  let current: Feature = feature0;
  const deleted: VertexId[] = [];
  for (const vertexId of orderedTargets) {
    // The ring is resolved against the EVOLVING feature (a chained delete may have
    // reorganized the ring set). exactOptionalPropertyTypes: only set `ringId` when
    // resolved so an undefined never masquerades as a supplied ring (point/line ignore it).
    const ringId = ringIdForVertexInFeature(current, vertexId);
    const result: FeatureEditResult | undefined = deleteVertex(
      ringId === undefined
        ? { feature: current, vertexId }
        : { feature: current, vertexId, ringId },
    );
    if (result === undefined) continue; // stale / aggregate for this step → skip.
    deleted.push(vertexId);
    if (result.kind === 'delete-feature') {
      // Below threshold: the feature is gone; remaining deletes are moot. This is a
      // TIME-SLICE removal (deletedFeatureId snapshot) — NOT an all-anchor delete —
      // so the feature drops only at the anchor time (belowThreshold study result).
      return {
        kind: 'delete-feature',
        featureId: result.featureId,
        snapshot: buildSnapshot({ vertices: [], deletedFeatureId: result.featureId }),
      };
    }
    current = result.feature; // carry the survived feature forward.
  }

  if (deleted.length === 0) return null; // every step was a no-op → no command (教訓 5.24).

  // 選んだ面情報では途中・ほかの面情報では角の点は、選んだ面情報からだけ消すと境が共有頂点でつながらなくなるので断る
  // （仮決定 28）。面情報ごと消す削除（上の delete-feature）は境を残さないので、ここまで来たときだけ見る（再審査の低い指摘 1 の (b)）。
  const junction = findJunctionVertexDelete(root.histories, feature0.id, deleted, time, getCalendar(root.settings.calendarId));
  if (junction !== undefined) {
    return {
      kind: 'refused',
      featureId: feature0.id,
      message: APP_STRINGS.vertexDeleteRefusedJunction(formatTimePoint(junction.at)),
    };
  }

  // The feature survived every delete. Build ONE snapshot from the FINAL feature; no
  // vertex bodies move (a delete only removes id references), so `vertices: []`.
  // 引かれなくなった頂点の体は、確定（`applyEditProposal`）がその年の錨の頂点表から落とす（B204）。
  // NOTE: every SELECTED vertex was deleted, so none of the originally-selected
  // vertices survive on the final feature — the caller clears the vertex selection
  // (keeping the feature active). makeCommand reports deletion at feature-history
  // level only, so reresolve cannot prune the deleted vertex ids on its own.
  // 削除した頂点を添える。隣の面情報と共有する境の途中の一直線上の頂点なら、確定が共有している全部の面情報から、
  // 歴史の錨を増やさずに前後の年の記録も含めて消す（問 22・B368。`domain/editing/shared-vertex-delete.ts`）。
  return {
    kind: 'survive',
    featureId: current.id,
    snapshot: buildSnapshot({ feature: current, vertices: [], vertexDelete: { vertexIds: deleted } }),
  };
}

/**
 * 頂点の削除で地物が残るとき、消す前の確認の板に出す文（形が変わるか・ほかの面情報とほかの年からも消えるか）。境の途中の
 * 一直線上の共有頂点は、どの年からどう消えるかを確定と同じ 1 本（`releaseSharedCollinearVertices`）に聞く（教訓 5.26）。純粋。
 */
export function survivingDeleteLines(
  root: DomainProject,
  plan: Extract<VertexDeletePlan, { readonly kind: 'survive' }>,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  const { released, rest, blocked } = releaseSharedCollinearVertices(
    root.histories,
    plan.featureId,
    plan.snapshot.vertexDelete?.vertexIds ?? [],
    at,
    calendar,
  );
  const shapeKept = released.length + blocked.length > 0 && rest.length === blocked.length;
  return [
    shapeKept ? PROPERTY_STRINGS.vertexDeleteLineShapeKept : PROPERTY_STRINGS.vertexDeleteLineSurvives,
    ...(released.length === 0 ? [] : [PROPERTY_STRINGS.vertexDeleteLineReleased(released.length)]),
    ...(blocked.length === 0 ? [] : [PROPERTY_STRINGS.vertexDeleteLineBlocked(blocked.length)]),
  ];
}

/** The selected vertex ids in the feature's own reference order (deterministic). */
function orderedSelectedVertexIds(
  feature: Feature,
  selected: ReadonlySet<VertexId>,
): VertexId[] {
  const out: VertexId[] = [];
  for (const vertexId of featureVertexOrder(feature)) {
    if (selected.has(vertexId)) out.push(vertexId);
  }
  return out;
}

/** Every vertex id the feature references, in a stable order (point/line/leaf). */
function featureVertexOrder(feature: Feature): VertexId[] {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return [feature.vertexId];
    case FEATURE_KIND.Line:
      return feature.vertexIds.slice();
    case FEATURE_KIND.Leaf: {
      const out: VertexId[] = [];
      for (const ring of feature.shape.rings) for (const v of ring.vertexIds) out.push(v);
      return out;
    }
    default:
      return []; // aggregate has no own vertices (FR-35).
  }
}

// --- the EditDelete run orchestration (single funnel, 教訓 5.13) --------------

/** The live selection the EditDelete command reads (= SelectionState subset). */
export interface EditDeleteSelection {
  readonly activeFeature: FeatureId | null;
  readonly vertexOwner: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * The host ports the vertex-delete branch drives (injected so the branch is ONE
 * testable place — the same shape the App composition root supplies). Generic over
 * the domain root `S` so the U13 binding threads the real DomainRoot.
 */
export interface EditDeletePorts<S> {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  /** Run the confirm through the SAME U13 pipeline add/knife/move/ring-edit use. */
  readonly startProcess: (proposal: EditProposal<FeatureSnapshot>) => ProcessResult<S>;
  /** Build the U35 apply-resolutions adapter for ONE paused proposal. */
  readonly applyResolutionsFor: (proposal: EditProposal<FeatureSnapshot>) => ApplyResolutionsFn<S>;
  /** Record a Committed result as ONE undo unit with the re-resolution preference. */
  readonly recordCommit: (result: ProcessResult<S>, preference?: NextTargetPreference) => void;
  /**
   * Surface a paused conflict through the SAME modal add/knife use (honest failure).
   * `clearVertexOwner` (survive only) is the vertex-owner whose selection MUST be
   * cleared once the conflict commit lands: the deleted vertex ids cannot be pruned by
   * reresolve (makeCommand reports deletion at feature-history level, so `result.deleted`
   * never lists a vertex id — reresolve.ts:83-88), so the host stashes this owner on the
   * paused conflict and clears it in the SAME order the DIRECT commit does
   * (recordCommit → clearVertexSelection), keeping the feature active. Omitted for a
   * below-threshold delete (no surviving feature — the deleted feature id drops on its own).
   */
  readonly openConflict: (
    result: ProcessResult<S>,
    apply: ApplyResolutionsFn<S>,
    preference?: NextTargetPreference,
    clearVertexOwner?: FeatureId,
  ) => void;
  /** Clear the vertex selection (keep the feature active) — for the all-deleted case. */
  readonly clearVertexSelection: (ownerFeatureId: FeatureId) => void;
  /** The UNCHANGED U31 全錨 feature delete (no vertex selected). */
  readonly deleteFeatureAllAnchors: (featureId: FeatureId) => void;
  /**
   * 頂点の削除が確定の前に断られたとき、その理由を利用者へ知らせる口（増分 8E の手直し。
   * 設計適合 S2-1・反証 2-1）。穴・飛び地の関門（`ring-hierarchy-gate`）が削除を断っても、
   * 以前は結果を黙って捨てていたので、確認で［消す］を押したのに何も起きず理由も出なかった。
   * 渡される結果には「頂点の削除だった」印が付いている（文の動詞を「消すと」にするため）。
   * 渡されない宿主（単体試験の一部）では知らせない。
   */
  readonly onRejected?: (rejected: RejectedResult) => void;
}

/**
 * Run COMMAND_ID.EditDelete against the LIVE selection (the ONE handler the Delete
 * key / 編集メニュー / FR-96 右クリック「削除」 share, 教訓 5.13):
 *   • a non-empty vertex selection → delete those vertices (FR-88) through the U13
 *     pipeline (survive → ONE undo unit + selection re-resolution; 閾値割れ → a
 *     TIME-SLICE feature deletion; ConflictsPending → the conflict modal; Rejected →
 *     keep selection, no commit — honest, never silent corruption);
 *   • otherwise (only an activeFeature) → the UNCHANGED U31 全錨 delete (FR-79/85).
 * A no-op plan (aggregate / stale / all-undefined) records nothing (no幽霊, 教訓 5.24).
 */
export function runEditDelete<S>(
  selection: EditDeleteSelection,
  ports: EditDeletePorts<S>,
): void {
  // --- FR-88 vertex-delete branch (a vertex is selected) ----------------------
  if (selection.vertexIds.size > 0 && selection.vertexOwner !== null) {
    const plan = buildVertexDeletePlan(
      { getRoot: ports.getRoot, getTime: ports.getTime },
      { ownerFeatureId: selection.vertexOwner, vertexIds: selection.vertexIds },
    );
    if (plan === null) return; // no-op (aggregate / stale / all-undefined): no幽霊.
    if (plan.kind === 'refused') {
      ports.onRejected?.({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: plan.message });
      return;
    }

    const proposal = createEditProposal(plan.featureId, ports.getTime(), plan.snapshot);
    const result = ports.startProcess(proposal);

    if (result.status === PROCESS_STATUS.ConflictsPending) {
      // A surviving delete promotes the feature AND must clear the (all-deleted) vertex
      // selection once the modal commits — the SAME reconciliation the DIRECT survive
      // commit does (recordCommit + clearVertexSelection), because reresolve cannot prune
      // the deleted vertex ids (deletion is reported only at feature-history level). A
      // below-threshold delete has no surviving feature, so no preference and no clear
      // (the deleted feature id drops from selection via reresolve Step-1).
      ports.openConflict(
        result,
        ports.applyResolutionsFor(proposal),
        plan.kind === 'survive' ? { featureId: plan.featureId } : undefined,
        plan.kind === 'survive' ? plan.featureId : undefined,
      );
      return;
    }
    if (result.status === PROCESS_STATUS.Rejected) {
      // Rejected: keep selection, no commit — and SAY WHY (増分 8E の手直し).
      ports.onRejected?.(
        tagRejectionOperation(result, EDIT_OPERATION.DeleteVertex, selection.vertexIds.size),
      );
      return;
    }
    if (result.status !== PROCESS_STATUS.Committed) return;

    if (plan.kind === 'delete-feature') {
      // TIME-SLICE deletion: no preference (mirrors ring-edit onRingEditCommitted) —
      // the deleted feature id drops from selection via reresolve Step-1.
      ports.recordCommit(result);
      return;
    }

    // survive: keep the feature ACTIVE (preference.featureId) but the deleted vertex
    // ids must drop from the vertex selection. reresolve reports deletion only at
    // feature-history level (makeCommand), NOT per vertex, so it can neither prune the
    // deleted ids (Step-1) nor is any originally-selected vertex a survivor to promote
    // (Step-2) — we deleted them all. So we clear the vertex selection explicitly,
    // keeping the feature active (withVertexSet drops the owner on an empty set).
    ports.recordCommit(result, { featureId: plan.featureId });
    ports.clearVertexSelection(plan.featureId);
    return;
  }

  // --- UNCHANGED U31 全錨 feature-delete branch (no vertex selection) ----------
  if (selection.activeFeature === null) return;
  ports.deleteFeatureAllAnchors(selection.activeFeature);
}
