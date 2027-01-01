// 所属変更の確定。輪になる所属を断り、所属をより新しい年へ引き継ぎ、移動先の直轄領を作る。
//
// 下位領域をすべて失った上位領域の記録は切らない。その年に存在しないことは、読む側が決める。
// どの年にも存在しなくなった上位領域だけを、最後に記録ごと消す。純粋。

import { createAnchorEntry } from '../anchor-series';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { idToString, type FeatureId } from '../ids';
import { dissolvedStayAt, releaseDissolvedAt } from '../affiliation/dissolved-direct-domain';
import {
  FEATURE_KIND,
  featureDisplayName,
  type Feature,
  type LeafFeature,
} from '../feature';
import { createVertexStore } from '../vertex';
import { createEditProposal, type EditProposal } from '../consistency/types';
import { absorbRepeatedAnchorsAfterEdit } from '../affiliation/absorb-repeated-anchors';
import type { AffiliationProposal } from '../affiliation/proposal';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { cutDormantRecordsOfMoved } from '../affiliation/direct-domain-records';
import { sourceReturnsUnder, withReturnAnchors } from '../affiliation/return-anchors';
import { AffiliationParentCycleError } from '../affiliation/parent-cycle-refusal';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import { MSG_AFFILIATION_OPERATION_NAME } from '../affiliation/messages';
import {
  CARRY_DESTINATION,
  applyParentCarry,
  existingDestinationOf,
  firstParentCycle,
  planParentCarry,
  type CarryDestination,
  type CarryAcrossAbsence,
  type ParentCarryPlan,
} from '../affiliation/parent-carry';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { GeneratedDirectDomainNamePeriod } from '../promotion/materialize-over-time';
import { collectRawIds } from '../project-ids';
import { featureDisplayNameIn, featureRecordAtIn } from './containing-history';
import { releaseMovedDirectDomains } from '../promotion/direct-domain-follow';
import { anchorFor, withHistories, rewriteFeatureSnapshotAtTime } from './anchor-write';
import { existenceIndexOf } from '../hierarchy/existence';
import { materializeDestinationDirectDomain } from './parent-settle';
import { shareJoinedEnds } from './share-joined-ends';

/**
 * 所属変更の確定に渡す中身。`buildAffiliationProposalForTargets` が、確定した後の地物と
 * id の分け方を組み立ててある。
 *
 * 集約地物は形を持たないので、頂点は渡さない。`nextFeatures` の直轄領は、id・名前・色の手本に
 * 過ぎない。形は、確定のときに上位領域の記録から年ごとに作る。
 */
export interface AffiliationSnapshot {
  /** 移す地物（所属を書き換える地物。集約地物なら、その下位領域は載らない。FR-48）。 */
  readonly targetIds: readonly FeatureId[];
  /** 確定した後の、その年の地物すべて。 */
  readonly nextFeatures: readonly Feature[];
  /** ここで新しくできる上位領域と直轄領の id。 */
  readonly createdIds: readonly FeatureId[];
  /** もとからあり、所属が変わる地物の id。 */
  readonly survivedTouchedIds: readonly FeatureId[];
  /**
   * 所属変更のダイアログで付けた直轄領の名前。空欄の場合は指定なし。この確定で新しく作成する
   * 直轄領の記録のうち、確定の年から後のものに付ける。
   */
  readonly directDomainNameOverride?: string;
  /** 存在しない期間を越えて引き継ぐか。無ければ越える。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
  /**
   * 錨編集で上位領域を写すときだけ渡す。引き継ぎを、移す地物の次の歴史の錨の手前で止める
   * （`PlanParentCarryOptions.onlyUntil`）。
   */
  readonly onlyUntil?: { readonly until: TimePoint | null };
}

/** 所属変更の案を、確定に渡す中身に直す。 */
export function toAffiliationSnapshot(proposal: AffiliationProposal): AffiliationSnapshot {
  return {
    targetIds: proposal.targetIds,
    nextFeatures: proposal.nextFeatures,
    createdIds: proposal.createdIds,
    survivedTouchedIds: proposal.survivedTouchedIds,
    ...(proposal.directDomainNameOverride === undefined
      ? {}
      : { directDomainNameOverride: proposal.directDomainNameOverride }),
    ...(proposal.carryAcrossAbsence === undefined
      ? {}
      : { carryAcrossAbsence: proposal.carryAcrossAbsence }),
  };
}

/**
 * 所属変更の案を {@link EditProposal} に直す。案の代表の地物は、最初に移す地物にする。
 * その年に存在するので、確定の前の時点の検査で見つけられる。
 */
export function toAffiliationEditProposal(
  proposal: AffiliationProposal,
  anchorTime: TimePoint,
): EditProposal<AffiliationSnapshot> {
  const first = proposal.targetIds[0];
  if (first === undefined) {
    // 対象が空の案は `buildAffiliationProposalForTargets` が断るので、ここには来ない。
    throw new Error('U44: affiliation proposal has no target');
  }
  return createEditProposal(first, anchorTime, toAffiliationSnapshot(proposal));
}

/** 引き継ぐと輪になる年があれば、年と名前を持たせて投げる。 */
function refuseParentCycle(
  histories: readonly FeatureHistory[],
  plans: readonly ParentCarryPlan[],
  destination: CarryDestination,
  anchorTime: TimePoint,
  calendar: Calendar,
): void {
  const destinationId = existingDestinationOf(destination);
  if (destinationId === undefined) return;
  const cycle = firstParentCycle(plans);
  if (cycle === null) return;
  const named = (id: FeatureId): { readonly id: FeatureId; readonly name: string } => {
    const feature = featureRecordAtIn(histories, id, anchorTime, calendar);
    // 確定の年に存在する地物は、その年の名前（無ければ id）で呼ぶ。予告（`carry-notice.ts`）と同じ
    // 呼び方にするため。記録から探すのは、存在しない地物だけ。
    const name =
      feature !== undefined
        ? featureDisplayName(feature)
        : (featureDisplayNameIn(histories, id, cycle.at, calendar) ?? idToString(id));
    return { id, name };
  };
  throw new AffiliationParentCycleError(named(cycle.targetId), named(destinationId), cycle.at);
}

/**
 * 所属変更を、`anchorTime` の年に確定した記録を返す。
 *
 * - 移す地物は、その年の歴史の錨だけを書き換え、より新しい年へは所属を引き継ぐ。
 * - 新しい上位領域は、その年から始まる系列を作る。
 * - 下位領域を得る末端地物は、下位領域がある歴史の錨を、集約地物と直轄領に作り替える。
 *   読み込みの修復・追加と同じ関数を使う。
 * - 下位領域をすべて失った上位領域の記録は、書き換えない。
 *
 * 矛盾があれば投げ、呼び手が断りに変える。より新しい年の直轄領の形を作れなければ
 * `AffiliationDirectDomainError` を投げ、年と地物の名前を断りの文に出す。
 */
export function applyAffiliationProposal(
  current: DomainProject,
  proposal: EditProposal<AffiliationSnapshot>,
  calendar: Calendar,
  reportNamePeriods?: (periods: readonly GeneratedDirectDomainNamePeriod[]) => void,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const afterById = new Map<FeatureId, Feature>();
  for (const f of snapshot.nextFeatures) afterById.set(f.id, f);
  // より新しい年への引き継ぎは、確定の前の記録から数える。画面の予告と同じ数え方にするため。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  const firstTarget = snapshot.targetIds[0];
  const newParentOfFirst = firstTarget === undefined ? undefined : afterById.get(firstTarget)?.parentId;
  // 新しく作る上位領域の配置先。新しく作ったものを上へたどり、最初に見つかる既存の上位領域。
  // 無ければ最上位。
  let createdUnder = newParentOfFirst;
  const walked = new Set<FeatureId>();
  while (createdUnder !== undefined && createdSet.has(createdUnder) && !walked.has(createdUnder)) {
    walked.add(createdUnder);
    createdUnder = afterById.get(createdUnder)?.parentId;
  }
  const destination: CarryDestination =
    newParentOfFirst === undefined
      ? { kind: CARRY_DESTINATION.Top }
      : !createdSet.has(newParentOfFirst)
        ? { kind: CARRY_DESTINATION.Existing, parentId: newParentOfFirst }
        : createdUnder === undefined
          ? { kind: CARRY_DESTINATION.Created }
          : { kind: CARRY_DESTINATION.Created, underId: createdUnder };
  // 移す直轄領の、存在しない年の記録を先に除く。残すと、移動先で面として現れる。上位領域と一緒に
  // 終わった年の直轄領は、ふつうの地物に直してから書く。
  //
  // 移動先が、その年に終わった上位領域の直轄領のときも同じ。直したものは、上位領域が戻る年からは
  // 直轄領のまま残り、引き継ぎはそこで止まる。
  const destinationId = existingDestinationOf(destination);
  const destinationReturnsAt =
    destinationId === undefined ? null : (dissolvedStayAt(current.histories, destinationId, anchorTime, calendar)?.stopsAt ?? null);
  const root = withHistories(current, releaseDissolvedAt(
    cutDormantRecordsOfMoved(current.histories, snapshot.targetIds, anchorTime, calendar),
    destinationId === undefined ? snapshot.targetIds : [...snapshot.targetIds, destinationId], anchorTime, calendar,
  ));

  let histories: readonly FeatureHistory[] = root.histories;

  // 下位領域を得て、集約地物と直轄領になる末端地物。ここではまだ書かず、下位領域の引き継ぎを書いた
  // 後に、年ごとに作り替える。
  //
  // 確定の年の歴史の錨だけを作り替えると、より新しい年に境の頂点が動いたとき、直轄領だけが
  // 付いてこない。同じ頂点の座標が食い違い、より新しい年に下位領域を持つ末端地物も残る。
  // 下位領域が全部を覆い、直轄領が要らないときも同じ。
  const promotedLeafIds = new Set<FeatureId>();
  for (const id of snapshot.survivedTouchedIds) {
    if (afterById.get(id)?.kind !== FEATURE_KIND.Aggregate) continue;
    if (featureRecordAtIn(root.histories, id, anchorTime, calendar)?.kind === FEATURE_KIND.Leaf) promotedLeafIds.add(id);
  }
  const directDomainTemplateOf = new Map<FeatureId, LeafFeature>();
  for (const id of snapshot.createdIds) {
    const created = afterById.get(id);
    if (created?.kind !== FEATURE_KIND.Leaf || created.directDomain !== true) continue;
    if (created.parentId !== undefined && promotedLeafIds.has(created.parentId)) {
      directDomainTemplateOf.set(created.parentId, created);
    }
  }
  const deferredCreatedIds = new Set<FeatureId>([...directDomainTemplateOf.values()].map((f) => f.id));

  const carryPlans = planParentCarry(root.histories, snapshot.targetIds, destination, anchorTime, calendar, undefined, {
    ...(snapshot.carryAcrossAbsence === undefined
      ? {}
      : { carryAcrossAbsence: snapshot.carryAcrossAbsence }),
    ...(snapshot.onlyUntil === undefined ? {} : { onlyUntil: snapshot.onlyUntil }),
  });
  // 移動先が、移す地物の下位に入る年があれば拒否する。直轄領を作り替えるときの拒否より先に調べる。
  refuseParentCycle(root.histories, carryPlans, destination, anchorTime, calendar);

  const movedIds = new Set<FeatureId>(snapshot.targetIds);

  // 1. 移す地物の後ろの記録へ新しい所属を引き継ぐ（規則と理由は下の手順 3b の注記）。
  histories = applyParentCarry(histories, carryPlans, (id) => afterById.get(id)?.parentId, calendar);

  // 移す地物を書き換える。
  for (const survivedId of snapshot.survivedTouchedIds) {
    if (promotedLeafIds.has(survivedId)) continue; // 手順 3c で年ごとに作り替える。
    const after = afterById.get(survivedId);
    if (after === undefined) continue;
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      [],
      anchorTime,
      calendar,
      // 移す地物は、ユーザーが所属を変えた記録。ほかは、下位領域を得て集約地物になった上位領域。
      movedIds.has(survivedId) ? 'userEdit' : 'parentChildrenChanged',
    );
  }

  // 新しい上位領域の系列を作る。直轄領は、後で年ごとに作る。
  //
  // - 終わりは付けない。ただし、置き場がより新しい年に再び直轄領になるなら、その年を終わりにする。
  //   引き継ぎもその年で止まるので、付けないと、そこから先の置き場まで集約地物に作り替えてしまう。
  // - 新しい id がどこかの年にもうあれば、確定しない。その地物の系列を置き換え、
  //   記録を消してしまう。
  // - 直轄領の id も、確定の前にあった全部の id を避ける。この確定で消える地物の id も使わない。
  let idsBefore: ReadonlySet<string> | undefined;
  const idsBeforeEdit = (): ReadonlySet<string> => (idsBefore ??= collectRawIds(root));
  const returns = sourceReturnsUnder(root.histories, destinationId, snapshot.targetIds, anchorTime, calendar, 'all');
  for (const createdId of snapshot.createdIds) {
    if (deferredCreatedIds.has(createdId)) continue; // 手順 3c で年ごとに作る。
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    if (created.kind !== FEATURE_KIND.Aggregate) {
      // ここで形を持つ地物ができるなら、案と食い違っている。形を持つのは直轄領だけで、
      // それは後で作る。
      throw new Error(`U44: affiliation created a shaped feature outside FR-37: ${idToString(createdId)}`);
    }
    if (idsBeforeEdit().has(idToString(createdId))) {
      throw new Error(`U44: affiliation created an id already in the project: ${idToString(createdId)}`);
    }
    const anchor = anchorFor([created], createVertexStore([]), createdId, anchorTime);
    histories = [
      ...histories,
      { featureId: createdId, series: withReturnAnchors(
        { entries: [createAnchorEntry(anchor, anchorTime, destinationReturnsAt)] },
        createdId, returns, calendar,
      ) },
    ];
  }

  // より新しい年の記録へ、新しい所属を引き継ぐ。引き継がないと、移す地物の次の記録の年から、
  // 元の所属に戻る。書き込みは最初に済ませてある。

  // 引き継ぎを書いた後で、移動先の末端地物を、下位領域のある歴史の錨で集約地物と直轄領に
  // 作り替える。
  //
  // - 移動先がほかの年に直轄領を持っていれば、使い回す。無ければ、案が作ったものを手本に作る。
  // - ダイアログで付けた名前は、この確定で新しく書く、確定の年から後の直轄領に付ける。
  //   前からある歴史の錨の名前と色は変えない。
  // - 作り替えられなければ、どの年のどの地物かを持たせて投げる
  //   （`affiliation/direct-domain-refusal.ts`）。
  // 元の上位領域から離れた直轄領は、通常の末端地物にする。直轄領のままだと、移動先の名前と色に
  // 揃えられて、元の名前が変わってしまう。そのため、作り替えより先に行う。
  histories = releaseMovedDirectDomains(root.histories, histories, movedIds, anchorTime, calendar);
  for (const leafId of promotedLeafIds) {
    const template = directDomainTemplateOf.get(leafId);
    histories = materializeDestinationDirectDomain(root, histories, leafId, movedIds, anchorTime, calendar, {
      promoted: true,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_OPERATION_NAME,
      ...(template === undefined ? {} : { directDomainTemplate: template }),
      ...(reportNamePeriods === undefined ? {} : { reportNamePeriods }),
      ...(snapshot.directDomainNameOverride === undefined
        ? {}
        : { directDomainName: { name: snapshot.directDomainNameOverride, from: anchorTime } }),
    });
  }
  /**
   * 移す地物が確定の年に指していた上位領域。この確定で下位領域を失いうるのは、これだけ。
   * 引き継ぎは、所属が変わる記録で止まるためである。
   */
  const leftParents = new Set<FeatureId>();
  for (const plan of carryPlans) {
    if (plan.oldParentId === undefined) continue;
    leftParents.add(plan.oldParentId);
  }
  // 確定の年には集約地物でも、より新しい年に末端地物へ戻る移動先がある。移した地物がその年にも
  // 下位にあるなら、そこも集約地物と直轄領に作り替える。
  //
  // - 見るのは、移動先と、新しい上位領域の置き場。
  // - 変えるのは、確定の年から後に始まる記録だけ。
  // - 使い回す直轄領は、確定の前からその移動先の直轄領だったものだけ。いま移した地物を選ぶと、
  //   その形を書き換えてしまう。
  const laterLeafParents = new Set<FeatureId>();
  for (const id of [...snapshot.targetIds, ...snapshot.createdIds]) {
    const parentId = afterById.get(id)?.parentId;
    if (parentId !== undefined && !createdSet.has(parentId) && !promotedLeafIds.has(parentId)) {
      laterLeafParents.add(parentId);
    }
  }
  for (const parentId of laterLeafParents) {
    histories = materializeDestinationDirectDomain(root, histories, parentId, movedIds, anchorTime, calendar, {
      promoted: false,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_OPERATION_NAME,
    });
  }

  // どの年にも存在しなくなった上位領域を、記録ごと消し、それを指す所属も外す。調べるのは、
  // 移す地物が指していた上位領域と、その上だけ。
  //
  // 移動先がその年に存在しないだけなら、所属は外さない。読む側が最上位として扱い、移動先が再び
  // 存在する年から下位領域に戻る。
  histories = dropVacatedAggregates(
    root.histories,
    histories,
    withAncestors(existenceIndexOf(root.histories, calendar), leftParents),
    calendar,
  );
  const settled = scrubReferencesToVanished(root.histories, histories, calendar);
  // 直前と中身が同じになった歴史の錨を消す。より古い年に同じ所属変更をすると、新しい年の記録が、
  // この確定で書いた記録と同じになる。
  const absorbed = absorbRepeatedAnchorsAfterEdit(
    root.histories, settled, calendar,
    snapshot.onlyUntil === undefined ? undefined : { start: anchorTime, end: snapshot.onlyUntil.until },
  );
  const finish = (records: readonly FeatureHistory[]) =>
    shareJoinedEnds(root, withHistories(root, records), new Set([...promotedLeafIds, ...laterLeafParents]), anchorTime, calendar);
  if (snapshot.onlyUntil === undefined) return finish(absorbed);
  // 錨編集で写した歴史の錨は、直前と同じになっても消さない。
  const own = new Map(settled.filter((h) => movedIds.has(h.featureId)).map((h) => [h.featureId, h] as const));
  return finish(absorbed.map((h) => own.get(h.featureId) ?? h));
}
