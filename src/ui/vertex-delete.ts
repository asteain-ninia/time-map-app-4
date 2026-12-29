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
// {@link deleteVertices} over the evolving in-memory feature (2点未満で線削除 /
// 最低の点数（普通の輪 3・世界を一周する輪 1）を割るとリング削除 U07 / 領土0で面削除 / 点は点情報削除 — all decided by deleteVertex,
// edit-ops.ts). Pure: the caller passes the live root + time + selection.

import { emptiedPlansAfterVanish, type EmptiedParentPlan } from '../domain/affiliation/emptied-parents';
import { intersectIntervals } from '../domain/affiliation/series-intervals';
import { applyEditProposal, reportVertexDeleteCarry } from '../domain/editing/apply-proposal';
import { deleteVertices } from '../domain/editing/index';
import { buildSnapshot, type FeatureSnapshot } from '../domain/editing/index';
import { FEATURE_KIND, featureDisplayName, referencedVertexIds, type Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { soleDirectDomainAt } from '../domain/hierarchy/sole-direct-domain';
import type { FeatureId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import type { TimePoint } from '../domain/time/time-point';
import type { Calendar } from '../domain/time/calendar';
import { compare } from '../domain/time/normalized';
import { findJunctionVertexDelete, planCollinearDelete } from '../domain/editing/shared-vertex-delete';
import { getCalendar } from '../domain/time/calendar';
import { existingFeaturesAt, featureByIdAt, featuresAt, liveExistenceIndex, verticesAt } from './live-lookup';
import { sameLeafShape } from './same-records';
import { APP_STRINGS } from './shell/strings';
import { cascadedImpactLines, type CascadedImpact } from './property/end-here-impact';
import { emptiedNoticeLines } from './reparent/carry-notice';
import { formatTimePoint } from './timeline/time-display';
import {
  createEditProposal,
  PROCESS_STATUS,
  REJECTION_KIND,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
} from '../domain/consistency/index';
import type { NextTargetPreference } from '../domain/selection/index';
import { EDIT_OPERATION, tagRejectionOperation } from './ring-hierarchy-gate';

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
      readonly shapeKept: boolean;
    }
  | {
      readonly kind: 'delete-feature';
      readonly featureId: FeatureId;
      readonly snapshot: FeatureSnapshot;
    }
  | {
      /**
       * 断る: 選んだ面情報では一直線上の途中の頂点が、ほかの面情報の角になっている年がある（3 つ以上の
       * 面情報が集まる点。B-2 の仮決定 28）か、世界を一周する輪の頂点を選んでいる。`message` を状態行に出し、何も確定しない。
       */
      readonly kind: 'refused';
      readonly featureId: FeatureId;
      readonly message: string;
    };

/** `at` の年の写しから地物を外す確定の提案。 */
const sliceDeleteProposal = (featureId: FeatureId, at: TimePoint): EditProposal<FeatureSnapshot> =>
  createEditProposal(featureId, at, buildSnapshot({ vertices: [], deletedFeatureId: featureId }));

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
 * 言い、残る記録のどの年にも存在しなければ null。直轄領だけになった国では、確定が直轄領の記録を書き換え、国と直轄領の
 * どちらかの次の錨で止まるので、確定した後の記録から国が次に存在する年を引く。純粋。
 */
export function reappearsAfterSliceDelete(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimePoint | null {
  if (soleDirectDomainAt(root.histories, featureId, at, calendar) !== undefined) {
    const { histories } = applyEditProposal(root, sliceDeleteProposal(featureId, at), calendar);
    const rest = existenceIntervals(existenceIndexOf(histories, calendar), featureId);
    return rest.find(({ start }) => compare(start, at, calendar) > 0)?.start ?? null;
  }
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
 * **形が成り立たなくなってその年から地物が消えるとき、下位領域を全て失って存在しなくなる上位領域の予告**（バグ狩り
 * 6 回目の H2）。頂点の削除と穴・飛び地の道具の最後の外周の削除の確認が、「一緒に消えるもの」の後に出す。文は
 * 所属変更・結ぶの板と同じ 2 つ（「…は下位領域をすべて失うため、この年から存在しなくなります。」と、後の年に下位領域が
 * 戻るなら「存在しなくなる…は、○年から再び存在します。」）。どの年にも存在しなくなる上位領域は、代わりにそのことと、
 * 記録が残るかを言う（B576）。より古いどの年にも存在しなくなるものは、始まる年を 1 つの文で言う（B763）。確定の年には存在し続け、後の年に下位領域を全て失う上位領域
 * （兄弟が先に居なくなっている形）は、「この年で終了する」の板と同じ文で、その年と、戻る年を言う
 * （`cascadedImpactLines`）。確定の年に存在しなくなるものが一度戻ってまた存在しなくなる年と、戻る年は全部言う（B339）。
 *
 * 数え方は、確定（`applyEditProposal`）を確定の前の記録に当てた前後の、存在の差（`emptied-parents.ts` の
 * `emptiedPlansAfterVanish`）。確定は上位領域の記録を切らないので、確定の後に画面が読む存在と同じになる（教訓 5.26）。
 * 存在しなくなる上位領域が無ければ空。純粋。
 */
export function sliceDeleteEmptiedNotice(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly string[] {
  const vanish = sliceDeleteProposal(featureId, at);
  const plans = emptiedPlansAfterVanish(
    root.histories,
    () => applyEditProposal(root, vanish, calendar).histories,
    featureId,
    at,
    calendar,
    liveExistenceIndex(root, calendar),
  );
  if (plans.length === 0) return [];
  const features = featuresAt(root, at);
  const saidLater = (p: EmptiedParentPlan): boolean => !p.emptiedAtStart && p.nowhere === undefined && p.startsLater === undefined;
  // 後の年にだけ居なくなる上位領域。名前はその区間の始まりの年の姿、戻る年は計画の戻る年（区間の終わりとは
  // 限らない。編集の前から居ない年を挟んで戻る形・別の地物が下に入って戻る形）。
  const later: CascadedImpact[] = plans.flatMap((p) =>
    !saidLater(p)
      ? []
      : p.lost.flatMap((iv, i) => {
          const feature = featureByIdAt(root, iv.start, p.featureId);
          if (feature === undefined) return [];
          const nextLost = p.lost[i + 1];
          const backAt = p.returns.find(
            (t) => compare(t, iv.start, calendar) > 0 && (nextLost === undefined || compare(t, nextLost.start, calendar) < 0),
          );
          const back = backAt === undefined ? undefined : featureByIdAt(root, backAt, p.featureId);
          return [
            {
              name: featureDisplayName(feature),
              yearLabel: formatTimePoint(iv.start),
              ...(backAt === undefined
                ? {}
                : { returnsAt: backAt, returnsAsLeaf: back !== undefined && back.kind !== FEATURE_KIND.Aggregate }),
            },
          ];
        }),
  );
  return [
    ...emptiedNoticeLines(root.histories, plans.filter((p) => !saidLater(p)), features, at, calendar),
    ...cascadedImpactLines(later),
  ];
}

/**
 * Build the ONE-undo-unit plan for deleting the selected vertices of a single
 * feature (FR-81 guarantees ONE owner). {@link deleteVertices} chains deleteVertex over the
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

  // 削除の繰り返しは中核の 1 本（`deleteVertices`）: 輪は削除のたびに結果の地物から引き直す。閾値を割ったら
  // そこで止まり、その年の写しから地物を外す削除（deletedFeatureId の写し）になる ―― 全部の歴史の錨の削除ではない。
  const chain = deleteVertices(feature0, orderedTargets);
  if (chain.kind === 'delete-feature') {
    return {
      kind: 'delete-feature',
      featureId: chain.featureId,
      snapshot: buildSnapshot({ vertices: [], deletedFeatureId: chain.featureId }),
    };
  }
  const current = chain.feature;
  const deleted = chain.steps.map((step) => step.vertexId);

  if (deleted.length === 0) return null; // every step was a no-op → no command (教訓 5.24).

  // 選んだ面情報では途中・ほかの面情報では角の点は、選んだ面情報からだけ消すと境が共有頂点でつながらなくなるので断る
  // （仮決定 28）。面情報ごと消す削除（上の delete-feature）は境を残さないので、ここまで来たときだけ見る（再審査の低い指摘 1 の (b)）。
  const calendar = getCalendar(root.settings.calendarId);
  // 直轄領だけになった国の形は、直轄領の記録にある。
  const holder = soleDirectDomainAt(root.histories, feature0.id, time, calendar)?.domain.id ?? feature0.id;
  const junction = findJunctionVertexDelete(root.histories, holder, deleted, time, calendar);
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
  // 見ている年から消す（問 22。`domain/editing/shared-vertex-delete.ts`）。
  return {
    kind: 'survive',
    featureId: current.id,
    snapshot: buildSnapshot({ feature: current, vertices: [], vertexDelete: { vertexIds: deleted } }),
    shapeKept: planCollinearDelete(root.histories, holder, deleted, time, calendar).length === deleted.length,
  };
}

/**
 * The selected vertex ids in the feature's own reference order (deterministic): the order
 * {@link referencedVertexIds} cites them (point / line order / leaf rings in order; an aggregate has none).
 */
function orderedSelectedVertexIds(
  feature: Feature,
  selected: ReadonlySet<VertexId>,
): VertexId[] {
  const out: VertexId[] = [];
  for (const vertexId of referencedVertexIds(feature)) {
    if (selected.has(vertexId)) out.push(vertexId);
  }
  return out;
}

// --- the EditDelete run orchestration (single funnel, 教訓 5.13) --------------

/**
 * 削除の提案が、より新しい年の記録にも影響する範囲。影響しなければ undefined（形がなくなる削除も含む）。`root` は
 * 記録前のルート。算出は確定時と同じ処理を通すため、確定処理を通過した提案にだけ使う。
 */
function carriedForwardOf(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  resolved?: DomainProject,
): VertexDeleteCarried | undefined {
  // 重なりの解決で元の形に戻った記録は、削除が効いたと数えない（B580）。
  const stillChanged = (id: FeatureId, at: TimePoint): boolean => {
    if (resolved === undefined) return true;
    const [was, now] = [root, resolved].map((state) => existingFeaturesAt(state, at).find((f) => f.id === id));
    return was?.kind !== FEATURE_KIND.Leaf || now?.kind !== FEATURE_KIND.Leaf ||
      !sameLeafShape(was, verticesAt(root, at), now, verticesAt(resolved, at));
  };
  const report = reportVertexDeleteCarry(root, proposal, getCalendar(root.settings.calendarId), stillChanged);
  return report.anchorCount > 0 && report.firstStart !== null
    ? { from: proposal.anchorTime, to: report.firstStart, anchorCount: report.anchorCount }
    : undefined;
}

/** The live selection the EditDelete command reads (= SelectionState subset). */
export interface EditDeleteSelection {
  readonly activeFeature: FeatureId | null;
  readonly vertexOwner: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * 形が残る頂点の削除が、より新しい年の歴史の錨にも効いた範囲（B654。状態行の知らせの材料）。`from` は削除した年、
 * `to` は書き換えた記録のうちいちばん古い始まりの年、`anchorCount` は書き換えた記録の数（全部の地物の合計）。
 */
export interface VertexDeleteCarried {
  readonly from: TimePoint;
  readonly to: TimePoint;
  readonly anchorCount: number;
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
  readonly startProcess: (
    proposal: EditProposal<FeatureSnapshot>,
    /** 結果を 1 度だけ受ける。計算を取りやめた・前提が変わったときは `undefined`（何も記録しない）。 */
    onFinished: (result: ProcessResult<S> | undefined) => void,
  ) => void;
  /** Record a Committed result as ONE undo unit with the re-resolution preference. */
  readonly recordCommit: (result: ProcessResult<S>, preference?: NextTargetPreference) => void;
  /**
   * Surface a paused conflict through the SAME modal add/knife use (honest failure).
   * `clearVertexOwner` (survive only) is the vertex-owner whose selection MUST be
   * cleared once the conflict commit lands: the deleted vertex ids cannot be pruned by
   * reresolve (makeCommand reports deletion at feature-history level, so `result.deleted`
   * never lists a vertex id — reresolveAfterStructureChange の Step 1), so the
   * host stashes this owner on the paused conflict and clears it in the SAME order the DIRECT commit does
   * (recordCommit → clearVertexSelection), keeping the feature active. Omitted for a
   * below-threshold delete (no surviving feature — the deleted feature id drops on its own).
   * `carriedIn` は、解決した結果を渡すと、削除がより新しい年の記録にも効いた範囲を返す（重なりを解決して確定したときの
   * 文に添える。B654）。効いた記録が無ければ undefined。
   */
  readonly openConflict: (
    result: ProcessResult<S>,
    proposal: EditProposal<FeatureSnapshot>,
    preference?: NextTargetPreference,
    clearVertexOwner?: FeatureId,
    carriedIn?: (resolved: DomainProject) => VertexDeleteCarried | undefined,
  ) => void;
  /** Clear the vertex selection (keep the feature active) — for the all-deleted case. */
  readonly clearVertexSelection: (ownerFeatureId: FeatureId) => void;
  /** The UNCHANGED U31 全錨 feature delete (no vertex selected). */
  readonly deleteFeatureAllAnchors: (featureId: FeatureId) => void;
  /**
   * 頂点の削除が確定前に拒否されたとき、その理由を利用者へ通知するコールバック（増分 8E の手直し。
   * 設計適合 S2-1・反証 2-1）。穴・飛び地の検証（`ring-hierarchy-gate`）で削除が拒否されても、
   * 以前は結果を黙って破棄していたため、確認で［消す］を押したのに何も起きず理由も
   * 表示されなかった。渡される結果には「頂点の削除だった」印が付いている（文の動詞を「消すと」
   * にするため）。渡されないホスト（単体テストの一部）では通知しない。
   */
  readonly onRejected?: (rejected: RejectedResult) => void;
  /**
   * 形が残る削除を記録した後、その削除がより新しい年の歴史の錨にも効いたときに呼ぶ（B654）。頂点の移動の
   * 「○年の頂点の移動を、○年以降の記録 N 件にも反映しました」と同じ知らせを、宿主が状態行に出す。
   */
  readonly onCarriedForward?: (carried: VertexDeleteCarried) => void;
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

    const root = ports.getRoot();
    const proposal = createEditProposal(plan.featureId, ports.getTime(), plan.snapshot);
    ports.startProcess(proposal, (result) => {
      if (result === undefined) return; // 取りやめた・前提が変わった。選んでいる頂点は残す。
      if (result.status === PROCESS_STATUS.ConflictsPending) {
        // A surviving delete promotes the feature AND must clear the (all-deleted) vertex
        // selection once the modal commits — the SAME reconciliation the DIRECT survive
        // commit does (recordCommit + clearVertexSelection), because reresolve cannot prune
        // the deleted vertex ids (deletion is reported only at feature-history level). A
        // below-threshold delete has no surviving feature, so no preference and no clear
        // (the deleted feature id drops from selection via reresolve Step-1).
        ports.openConflict(
          result,
          proposal,
          plan.kind === 'survive' ? { featureId: plan.featureId } : undefined,
          plan.kind === 'survive' ? plan.featureId : undefined,
          (resolved) => carriedForwardOf(root, proposal, resolved),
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
      // **記録する前の**根で、この削除がより新しい年の記録を何件書き換えるかを数える（記録すると根が替わる）。
      const carried = carriedForwardOf(ports.getRoot(), proposal);
      ports.recordCommit(result, { featureId: plan.featureId });
      ports.clearVertexSelection(plan.featureId);
      // 記録後にメッセージを上書きする（「頂点の削除を実行しました」ではなく、どの年まで影響したかを表示する）。0
      // 件なら何も表示しない。
      if (carried !== undefined) ports.onCarriedForward?.(carried);
    });
    return;
  }

  // --- UNCHANGED U31 全錨 feature-delete branch (no vertex selection) ----------
  if (selection.activeFeature === null) return;
  ports.deleteFeatureAllAnchors(selection.activeFeature);
}
