// 頂点の削除の計画と実行。Delete キー・編集メニュー・右クリックが同じここを通る。
//
// 選んだ頂点を全部まとめて 1 回の取り消しの単位にする。どこまで減らすと形が成り立たなくなるかは
// {@link deleteVertices} が決める。

import { emptiedPlansAfterVanish, type EmptiedParentPlan } from '../domain/affiliation/emptied-parents';
import { intersectIntervals } from '../domain/affiliation/series-intervals';
import { applyEditProposal, reportVertexDeleteCarry } from '../domain/editing/apply-proposal';
import { deleteVertices } from '../domain/editing/index';
import { buildSnapshot, type FeatureSnapshot } from '../domain/editing/index';
import { FEATURE_KIND, featureDisplayName, referencedVertexIds, type Feature } from '../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { shapeOwnerAt, soleDirectDomainAt } from '../domain/hierarchy/sole-direct-domain';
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

/** 計画を作るときの根と年。呼ぶたびに読む。 */
export interface VertexDeleteContext {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
}

export interface VertexSelection {
  readonly ownerFeatureId: FeatureId;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/**
 * 頂点の削除の計画。`null` は何もしない（持ち主か頂点が無い・集約地物・存在しない対象）。
 *
 * - `delete-feature`: 残りの頂点では形が成り立たないので、この年から地物を外す。すべての年からの
 *   削除ではない。
 * - `survive`: 頂点を減らした形で地物が残る。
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
       * 断る。選んだ面では一直線上の途中の頂点が、ほかの面の角になっている年があるか、
       * 世界を一周する輪の頂点を選んでいる。`message` を状態行に出す。
       */
      readonly kind: 'refused';
      readonly featureId: FeatureId;
      readonly message: string;
    };

/** `at` の年の写しから地物を外す確定の提案。 */
const sliceDeleteProposal = (featureId: FeatureId, at: TimePoint): EditProposal<FeatureSnapshot> =>
  createEditProposal(featureId, at, buildSnapshot({ vertices: [], deletedFeatureId: featureId }));

/**
 * この年から地物を外す削除で、地物が再び現れる年。無ければ null。頂点を減らしすぎた削除と、
 * 最後の外周の削除で使う。
 *
 * この削除が効くのは次の歴史の錨の前までで、より新しい錨は残る。だから、`at` より後に始まる
 * 自分の錨のうち最も古いものから先で、最初に存在する年を返す。上位領域が集約地物として存在しない
 * 年の直轄領のように、記録があっても存在しない年があるので、存在は `existenceIntervals` で見る。
 *
 * 直轄領だけになった国では、確定が直轄領の記録を書き換えるので、確定した後の記録から引く。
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
 * この年から地物を外す削除で、下位領域を全部失って存在しなくなる上位領域の予告。確認の画面に
 * 出す。無ければ空。
 *
 * - この年から存在しなくなるものと、再び存在する年を言う。
 * - どの年にも存在しなくなるものは、そのことと、記録が残るかを言う。
 * - より新しい年にだけ存在しなくなるものは、その年と戻る年を言う（`cascadedImpactLines`）。
 *
 * 確定を、確定の前の記録に当てた前後の差から数える（`emptiedPlansAfterVanish`）。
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
  // より新しい年にだけ存在しなくなる上位領域。名前は、その区間の始まりの年のもの。戻る年は計画から
  // 取る。区間の終わりとは限らない。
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
 * 選んだ頂点を消す計画を作る。1 つずつ消した結果に次を重ね、途中で形が成り立たなくなったら、
 * この年から地物を外す計画にする。することが無ければ `null`。
 */
export function buildVertexDeletePlan(
  ctx: VertexDeleteContext,
  selection: VertexSelection,
): VertexDeletePlan | null {
  if (selection.vertexIds.size === 0) return null;
  const root = ctx.getRoot();
  const time = ctx.getTime();
  const feature0 = featureByIdAt(root, time, selection.ownerFeatureId);
  if (feature0 === undefined) return null;

  // やり直しても同じ結果になるよう、地物の頂点の順に消す。
  const orderedTargets = orderedSelectedVertexIds(feature0, selection.vertexIds);
  if (orderedTargets.length === 0) return null;

  // 輪は、消すたびに結果の地物から引き直す。形が成り立たなくなったら止まり、その年から地物を外す。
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

  if (deleted.length === 0) return null;

  // この面では途中、ほかの面では角の頂点を、この面からだけ消すと、境が共有でなくなるので断る。
  // 面ごと消す削除では境が残らないので、ここまで来たときだけ見る。
  const calendar = getCalendar(root.settings.calendarId);
  // 直轄領だけになった国の形は、直轄領の記録にある。
  const holder = shapeOwnerAt(root.histories, feature0.id, time, calendar);
  const junction = findJunctionVertexDelete(root.histories, holder, deleted, time, calendar);
  if (junction !== undefined) {
    return {
      kind: 'refused',
      featureId: feature0.id,
      message: APP_STRINGS.vertexDeleteRefusedJunction(formatTimePoint(junction.at)),
    };
  }

  // 頂点の座標は動かないので `vertices` は空。参照されなくなった頂点は、確定がその年の記録から
  // 落とす。消した頂点を添えると、隣と共有する一直線上の頂点なら、確定が共有している全部の面から
  // 消す（`domain/editing/shared-vertex-delete.ts`）。
  return {
    kind: 'survive',
    featureId: current.id,
    snapshot: buildSnapshot({ feature: current, vertices: [], vertexDelete: { vertexIds: deleted } }),
    shapeKept: planCollinearDelete(root.histories, holder, deleted, time, calendar).length === deleted.length,
  };
}

/** 選んだ頂点の ID を、地物が参照する順（{@link referencedVertexIds}）に並べる。 */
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

/**
 * 削除が、より新しい年の記録にも影響する範囲。影響しなければ undefined（形がなくなる削除も含む）。
 * `root` は記録の前のルート状態。確定を通った提案にだけ使う。
 */
function carriedForwardOf(
  root: DomainProject,
  proposal: EditProposal<FeatureSnapshot>,
  resolved?: DomainProject,
): VertexDeleteCarried | undefined {
  // 重なりの解決で元の形に戻った記録は、削除が効いたと数えない。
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

export interface EditDeleteSelection {
  readonly activeFeature: FeatureId | null;
  readonly vertexOwner: FeatureId | null;
  readonly vertexIds: ReadonlySet<VertexId>;
}

/** 頂点の削除へ進む選択か。削除の入口・処理本体・メニューの説明が同じ判定を使う。 */
export function isVertexDeleteSelection(selection: EditDeleteSelection): selection is EditDeleteSelection & { readonly vertexOwner: FeatureId } {
  return selection.vertexIds.size > 0 && selection.vertexOwner !== null;
}

/**
 * 削除がより新しい年の錨にも効いた範囲。`from` は削除した年、`to` は書き換えた記録のうち最も古い
 * 始まりの年、`anchorCount` は書き換えた記録の数（全部の地物の合計）。
 */
export interface VertexDeleteCarried {
  readonly from: TimePoint;
  readonly to: TimePoint;
  readonly anchorCount: number;
}

/** App から受け取る処理。 */
export interface EditDeletePorts<S> {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  /** 確定処理を始める。 */
  readonly startProcess: (
    proposal: EditProposal<FeatureSnapshot>,
    /** 結果を 1 度だけ受ける。取りやめたときと、前提が変わったときは `undefined`。 */
    onFinished: (result: ProcessResult<S> | undefined) => void,
  ) => void;
  /** 1 回の取り消しの単位として記録する。 */
  readonly recordCommit: (result: ProcessResult<S>, preference?: NextTargetPreference) => void;
  /**
   * 重なりの解決のパネルを開く。`clearVertexOwner` は、確定したら頂点の選択を外す持ち主（形が残る
   * 削除だけ）。`carriedIn` は、解決した結果から、より新しい年の記録にも影響した範囲を返す
   * （無ければ undefined）。
   */
  readonly openConflict: (
    result: ProcessResult<S>,
    proposal: EditProposal<FeatureSnapshot>,
    preference?: NextTargetPreference,
    clearVertexOwner?: FeatureId,
    carriedIn?: (resolved: DomainProject) => VertexDeleteCarried | undefined,
  ) => void;
  /** 頂点の選択を外し、地物の選択は残す。 */
  readonly clearVertexSelection: (ownerFeatureId: FeatureId) => void;
  /** すべての年から地物を削除する（頂点を選んでいないとき）。 */
  readonly deleteFeatureAllAnchors: (featureId: FeatureId) => void;
  /** 頂点の削除が断られた理由を知らせる。結果には、頂点の削除だったことが付いている。 */
  readonly onRejected?: (rejected: RejectedResult) => void;
  /** 削除が、より新しい年の錨にも効いたときに呼ぶ。 */
  readonly onCarriedForward?: (carried: VertexDeleteCarried) => void;
}

/**
 * 削除を実行する。頂点を選んでいれば頂点を、地物だけなら地物をすべての年から削除する。
 * することが無ければ何も記録しない。
 */
export function runEditDelete<S>(
  selection: EditDeleteSelection,
  ports: EditDeletePorts<S>,
): void {
  if (isVertexDeleteSelection(selection)) {
    const plan = buildVertexDeletePlan(
      { getRoot: ports.getRoot, getTime: ports.getTime },
      { ownerFeatureId: selection.vertexOwner, vertexIds: selection.vertexIds },
    );
    if (plan === null) return;
    if (plan.kind === 'refused') {
      ports.onRejected?.({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation, message: plan.message });
      return;
    }

    const root = ports.getRoot();
    const proposal = createEditProposal(plan.featureId, ports.getTime(), plan.snapshot);
    ports.startProcess(proposal, (result) => {
      if (result === undefined) return; // 取りやめた・前提が変わった。選んでいる頂点は残す。
      if (result.status === PROCESS_STATUS.ConflictsPending) {
        // 形が残る削除だけ、確定したら地物を選び、頂点の選択を外す。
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
        // 断られたら選択を残し、理由を知らせる。
        ports.onRejected?.(
          tagRejectionOperation(result, EDIT_OPERATION.DeleteVertex, selection.vertexIds.size),
        );
        return;
      }
      if (result.status !== PROCESS_STATUS.Committed) return;

      if (plan.kind === 'delete-feature') {
        // 地物が消えるので、確定した後の選択は指定しない。
        ports.recordCommit(result);
        return;
      }

      // 地物の選択は残し、頂点の選択を外す。確定の結果には消えた頂点が載らず、選択の見直しでは
      // 外れないため。より新しい年の何件に影響するかは、記録の前のルート状態で数える。
      const carried = carriedForwardOf(ports.getRoot(), proposal);
      ports.recordCommit(result, { featureId: plan.featureId });
      ports.clearVertexSelection(plan.featureId);
      // 記録の文を、どの年まで効いたかを言う文で上書きする。
      if (carried !== undefined) ports.onCarriedForward?.(carried);
    });
    return;
  }

  if (selection.activeFeature === null) return;
  ports.deleteFeatureAllAnchors(selection.activeFeature);
}
