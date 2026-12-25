// 所属変更（`AffiliationProposal`）の確定と、その提案と写し（`AffiliationSnapshot`）の変換。循環の断り・後の年への
// 所属の引き継ぎ・行き先の直轄領を扱う。下位領域を全て失った上位領域の記録は切らない（その年に存在しないことは読む側が
// 決める。問 2 の段 Q2-8）。どの年にも存在しなくなった上位領域だけを、最後に記録ごと落とす。
//
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）と上位領域の後始末（`parent-settle.ts`）。純粋。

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
import { cutDormantRecordsOfMoved, cutOwnedSeries } from '../affiliation/direct-domain-records';
import { mergeIntervals, subtractIntervals } from '../affiliation/series-intervals';
import { syncAggregateChildIds as syncAggregateChildIdsInHistories } from '../affiliation/interval-edit';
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
import { collectRawIds } from '../promotion/materialize-over-time';
import { featureDisplayNameIn, featureRecordAtIn } from './containing-history';
import { releaseMovedDirectDomains } from '../promotion/direct-domain-follow';
import { anchorFor, withHistories, rewriteFeatureSnapshotAtTime } from './anchor-write';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { materializeDestinationDirectDomain } from './parent-settle';

// --- affiliation slice (U28 所属変更 → reparent + auto-prune over histories) --

/**
 * The opaque snapshot U13's {@link EditProposal} carries for an 所属変更 (reparent /
 * affiliation-change, U28). It mirrors the merge snapshot's lifecycle-partition shape
 * so the SAME apply discipline (drop deleted / rewrite survived / create new, all by
 * time-correct containment past-edits) folds it into the live project. U28's domain
 * core ({@link buildAffiliationProposal}) already assembled the complete after-state
 * (`nextFeatures`) plus the lifecycle id partitions. Aggregates are shapeless (FR-35), so the
 * snapshot carries no vertices: the FR-37 直轄領 (a 形状持ち末端 gaining children) in
 * `nextFeatures` is only the TEMPLATE (id / name / colour) — apply rebuilds its shape year by
 * year from the parent's own records (手順 3c, B199), so the proposal's minted vertices are
 * not carried.
 */
export interface AffiliationSnapshot {
  /** 移す地物（所属を書き換える地物。集約地物なら、その下位領域は載らない。FR-48）。 */
  readonly targetIds: readonly FeatureId[];
  /** The complete after-state effective feature set (new aggregates / 直轄領 appended). */
  readonly nextFeatures: readonly Feature[];
  /** New上位領域 (aggregate) + FR-37 直轄領 ids born here — each gets a fresh history. */
  readonly createdIds: readonly FeatureId[];
  /** Continuing features whose parentId / childIds were repointed — rewritten in place. */
  readonly survivedTouchedIds: readonly FeatureId[];
  /**
   * 利用者が所属変更のダイアログで付けた直轄領の名前（空欄なら無い。{@link AffiliationProposal.directDomainNameOverride}）。
   * 手順 3c の作り替えが新しく書く直轄領の区間のうち、確定の年から後のものの名前にする（B219）。
   */
  readonly directDomainNameOverride?: string;
  /** 形だけ無い期間を越える引き継ぎの選択（B389）。無ければ従来どおり越える。 */
  readonly carryAcrossAbsence?: CarryAcrossAbsence;
}

/** Pack an {@link AffiliationProposal} into the U13 snapshot value. Pure. */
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
 * Map an {@link AffiliationProposal} to a U13 {@link EditProposal} (FR-94). The anchor
 * feature is the FIRST moved target (a continuing feature effective at the
 * time), so the time gate ({@link checkTimeOverExisting} in the live binding) finds it.
 * `anchorTime` is the confirm time the caller supplies. Pure.
 */
export function toAffiliationEditProposal(
  proposal: AffiliationProposal,
  anchorTime: TimePoint,
): EditProposal<AffiliationSnapshot> {
  const first = proposal.targetIds[0];
  if (first === undefined) {
    // buildAffiliationProposal rejects an empty target set, so this is unreachable;
    // guarded for the type (mirrors the merge / U28 adapter discipline).
    throw new Error('U44: affiliation proposal has no target');
  }
  return createEditProposal(first, anchorTime, toAffiliationSnapshot(proposal));
}

/**
 * 新しく作った上位領域 `freshIds` の記録のうち、置き場 `underId` の記録が末端地物で、その上位領域が存在しない年の分を
 * 切る（末端地物を、存在しない集約地物の記録が指して残らないように）。切るものが無ければ `histories` を返す。
 */
function cutAbsentYearsUnderLeaf(
  histories: readonly FeatureHistory[],
  freshIds: readonly FeatureId[],
  underId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const index = existenceIndexOf(histories, calendar);
  const leafYears = mergeIntervals(
    (index.spansOf.get(underId) ?? []).flatMap((s) => (s.kind === FEATURE_KIND.Leaf ? [s.interval] : [])),
    calendar,
  );
  if (leafYears.length === 0) return histories;
  let out = histories;
  for (const id of freshIds) {
    const cuts = subtractIntervals(leafYears, existenceIntervals(index, id), calendar);
    const at = out.findIndex((h) => h.featureId === id);
    const own = at >= 0 ? out[at] : undefined;
    if (cuts.length === 0 || own === undefined) continue;
    const series = cutOwnedSeries(own.series, id, cuts, calendar);
    out = series === undefined ? out.filter((_, i) => i !== at) : out.map((h, i) => (i === at ? { featureId: id, series } : h));
  }
  return out;
}

/** 引き継ぎの計画に、輪になる年（{@link ParentCarryPlan.cycleAt}）があれば、年と名前を持たせて投げる。 */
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
    // 確定の年に居る地物は、その年の呼び方（名前が無ければ id）だけで呼ぶ（B432・仮決定 74）。
    // 輪になる年の名前へ進まない。予告（`carry-notice.ts`）と同じ引き方で、
    // 予告と確定の断りが同じ名前で呼ぶ。記録から引くのは確定の年に居ない地物だけ。
    const name =
      feature !== undefined
        ? featureDisplayName(feature)
        : (featureDisplayNameIn(histories, id, cycle.at, calendar) ?? idToString(id));
    return { id, name };
  };
  throw new AffiliationParentCycleError(named(cycle.targetId), named(destinationId), cycle.at);
}

/**
 * Apply an 所属変更 (reparent / affiliation-change) proposal to the project at the
 * anchor time (FR-46〜FR-49 / FR-94, 教訓 5.11 / 5.20 / 5.23). It mirrors
 * {@link applyMergeProposal}'s lifecycle discipline against the SAME time-correct
 * containment helpers (past-edit only the anchor at the time, preserve siblings):
 *   - `survivedTouchedIds`: targets + existing parents whose parentId / childIds were
 *     repointed — rewritten in place with their after-state. An aggregate emptied of all
 *     下位領域 keeps its record (only its childIds change); that it does not exist in those
 *     years is read from the records (`hierarchy/existence.ts`), so it is back in the year a
 *     下位領域 points to it again (B229 / B259);
 *   - `createdIds`: new上位領域 born by a `create` decision (帰属 / 連邦化 / 自治化) —
 *     each gets a fresh single-entry history anchored at the anchor time.
 *
 * Each touched feature's after-state is taken from `snapshot.nextFeatures` (the single
 * source of truth the proposal assembled, 教訓 5.29). Aggregates are shapeless (FR-35) so
 * they carry no vertices. A 形状持ち末端 that gains children (FR-37) is NOT rewritten from
 * its after-state: 手順 3c turns it into 集約地物 ＋ 直轄領 in every record that has children,
 * through the same `materializeDirectDomainOverTime` the load repair and the add settle use
 * (the proposal's 直轄領 is the template for its id / name / colour). Pure: returns a NEW
 * project (throws on an internal inconsistency, which U13 turns into a refusal; a 後の年 whose
 * shape yields no 直轄領 throws {@link AffiliationDirectDomainError}, which the live guard turns
 * into a refusal naming the year and the feature).
 */
export function applyAffiliationProposal(
  current: DomainProject,
  proposal: EditProposal<AffiliationSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const afterById = new Map<FeatureId, Feature>();
  for (const f of snapshot.nextFeatures) afterById.set(f.id, f);
  // 後ろの記録への引き継ぎ（手順 3b）は、押す前の板と同じく **確定の前の記録** から数える
  // （教訓 5.26: 予告と確定で数え方を分けない）。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  const firstTarget = snapshot.targetIds[0];
  const newParentOfFirst = firstTarget === undefined ? undefined : afterById.get(firstTarget)?.parentId;
  // 新しく作る上位領域の置き場は、新しく作ったものを上へたどって最初に当たる既にある上位領域（無ければ最上位）。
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
  // 移す直轄領の、存在しなかった年（元の上位領域がまだ始まっていない年など）の記録は、移した先で面として現れないように、
  // 先に切る。
  // 解散の年の直轄領を移すなら、その年の記録をふつうの地物にしてから書く（上位領域が戻る年からは直轄領のまま）。
  // 行き先（新しく作る上位領域なら、その置き場）が解散の年の直轄領のときも同じ。解かずに下位領域を持たせると、終わった上位領域を
  // 指す集約地物の記録になる。行き先がまた直轄領の記録で存在する年からは、引き継ぎが止まる（`planParentCarry`）。
  const destinationId = existingDestinationOf(destination);
  const destinationReturnsAt =
    destinationId === undefined ? null : (dissolvedStayAt(current.histories, destinationId, anchorTime, calendar)?.stopsAt ?? null);
  const root = withHistories(current, releaseDissolvedAt(
    cutDormantRecordsOfMoved(current.histories, snapshot.targetIds, anchorTime, calendar),
    destinationId === undefined ? snapshot.targetIds : [...snapshot.targetIds, destinationId], anchorTime, calendar,
  ));

  let histories: readonly FeatureHistory[] = root.histories;

  // **下位領域を得て集約地物 ＋ 直轄領になる、形を持つ末端**（FR-37）。確定の年の 1 本の錨だけで作り替えると、
  // 直轄領は確定の年からの錨 1 本になり、移した地物の後の年の錨が境の頂点を動かしても（直轄領は同じ id を引く。
  // B192）付いてこず、同じ id の座標が年によって食い違った（B199）。末端の後の年の錨（後の記録へ引き継いだ子を
  // 持つ）も末端のまま残った（B154 の残り）。手順 2・3 ではこの末端と直轄領を書かず、手順 3c で、読み込みの
  // 修復・追加の後始末と同じ 1 本（`materializeDirectDomainOverTime`）に、子の形が変わる年ごとに作り替えさせる。
  // 見分けは種類の変化（確定の前は末端、提案の後は集約地物）。子が覆い尽くして直轄領の要らない形も同じ道を通る。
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
  });
  // 移す地物の確定の年の記録が効いている間に行き先がその下へ入るなら、互いを上位領域にする記録になるので確定しない。
  // 行き先の作り替え（手順 3c）の断りより先に見る。
  refuseParentCycle(root.histories, carryPlans, destination, anchorTime, calendar);

  // 1. 移す地物の後ろの記録へ新しい所属を引き継ぐ（規則と理由は下の手順 3b の注記）。
  histories = applyParentCarry(histories, carryPlans, (id) => afterById.get(id)?.parentId, calendar);

  // 2. Survived-but-touched (reparented targets + re-synced parents): rewrite in place with
  // their after-state (parentId / childIds repointed by the proposal). A 形状持ち末端 that
  // gained children becomes a shapeless aggregate here — it cites no vertices (its 元形状
  // survives as the separate FR-37 直轄領 created in step 3), so its stale shape vertices
  // are pruned; no new vertices ride into a survived feature.
  for (const survivedId of snapshot.survivedTouchedIds) {
    if (promotedLeafIds.has(survivedId)) continue; // 手順 3c で年ごとに作り替える。
    const after = afterById.get(survivedId);
    if (after === undefined) continue; // defensive: lifecycle set out of sync.
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      [],
      anchorTime,
      calendar,
    );
  }

  // 3. Created features (new上位領域 / 中間階層 aggregates): a fresh single-entry history
  // each, with an empty vertex store (aggregates are shapeless). The FR-37 直轄領 is not
  // written here — 手順 3c builds it year by year. 新しく作る集約地物の終わりは子と同じとは
  // 限らないので付けない（B77 の残り）。置き場が解散の年の直轄領で、また直轄領の記録で存在する年があるときだけは、その年を
  // 終わりに書く（移す地物の引き継ぎは全部その年で止まる。書かないと、手順 3c が、その年から先の置き場の記録まで
  // 集約地物に作り替える）。
  // 新しく作る id は、プロジェクトのどの年にも無いこと。提案は確定の年の切り口から組むので、全部の年の id を
  // 渡されずに採番すると、別の年にだけ居る地物と同じ id になりうる。そのまま書くとその地物の系列を置き換えて
  // 記録が消えるので、確定させない（B209。U13 の守りが内部エラーの断りに変える）。
  // 直轄領を作る採番（手順 3c と、その後の「後の年に末端へ戻る行き先」）も、編集の前の全部の id を避ける。どちらも
  // 自動で消える上位領域を消した後の記録から作るので、渡した記録だけを避けると、同じ確定で消えた地物の id を
  // 新しい直轄領に振りうる。
  let idsBefore: ReadonlySet<string> | undefined;
  const idsBeforeEdit = (): ReadonlySet<string> => (idsBefore ??= collectRawIds(root));
  for (const createdId of snapshot.createdIds) {
    if (deferredCreatedIds.has(createdId)) continue; // 手順 3c で年ごとに作る。
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    if (created.kind !== FEATURE_KIND.Aggregate) {
      // 形を持つ地物を作るのは直轄領だけで、直轄領は必ず手順 3c に回る。ここへ来たら提案と食い違っている。
      throw new Error(`U44: affiliation created a shaped feature outside FR-37: ${idToString(createdId)}`);
    }
    if (idsBeforeEdit().has(idToString(createdId))) {
      throw new Error(`U44: affiliation created an id already in the project: ${idToString(createdId)}`);
    }
    const anchor = anchorFor([created], createVertexStore([]), createdId, anchorTime);
    histories = [
      ...histories,
      { featureId: createdId, series: { entries: [createAnchorEntry(anchor, anchorTime, destinationReturnsAt)] } },
    ];
  }

  // 3b. **移す地物の後ろの記録へ新しい所属を引き継ぐ**（B160。`affiliation/parent-carry.ts` の規則）。
  // 手順 2 の書き込みは移す地物の次の記録の手前までしか効かないので、引き継がないと次の記録の年から
  // 黙って元の所属へ戻り、しかも行き先の子の並びには残って食い違っていた。所属が本当に変わる記録で
  // 止める。そのうえで、触った上位領域（元・行き先・新しく作ったもの）の子の並びを確定の年以後、実際の所属に
  // 揃える（確定の年より前の一覧は書かれたまま残す。B359）。下位領域を全部失った上位領域の記録は終わらせない
  // （その年に存在しないことは読む側が決める。新しく作った上位領域も同じ）。引き継ぎの書き込みそのものは手順 1 で
  // 済ませてある。

  // 3c. 手順 3b で子の後の記録が行き先を指すようになってから、行き先の形を持つ末端を、子を持つ全部の錨で
  // 集約地物 ＋ 直轄領に作り替える（上の `promotedLeafIds` の注記）。行き先がほかの年に直轄領を持っていれば、
  // それを使い回す（B219。所有者の裁定 2026-11-03「直轄領を 1 つに保つ」。追加の後始末と同じ決まりで選ぶ
  // `directDomainToReuse`。新しい区間の名前・色はその直轄領の区間の直前の記録から取る）。持ったことが無ければ、
  // 提案が作ったもの（id・名前・色）を型に新しく作る。所属変更のダイアログで名前を付けていれば、この確定が新しく書く
  // 直轄領の区間のうち確定の年から後のもの全部をその名前にする（所有者の答え 2026-11-22「その年からの改名」）。編集の前から
  // ある錨の名前・色は書き換えない（B219 の審査 3 回目の 1・2）。
  // 作り替えられなければ（後の年の形が解けない・面積が保てない）、確定させない（形を持ったまま子を持つ末端を黙って
  // 確定しない）。どの年のどの地物の形かを持たせて投げ、画面の守りがその年と名前を入れた
  // 文の断りに変える（`affiliation/direct-domain-refusal.ts`）。
  const movedIds = new Set<FeatureId>(snapshot.targetIds);
  // 元の上位領域から離れた直轄領（直轄領そのものを選んで移した）は、ふつうの末端地物にする
  // （B-2 の仮決定 30。印を持ったまま行き先の下に入ると、行き先の名前・色に揃えられて元の名前が黙って変わった）。
  // 手順 3c の作り替え（行き先の直轄領の名前・色を揃える）より先に外す。
  histories = releaseMovedDirectDomains(root.histories, histories, movedIds, anchorTime, calendar);
  for (const leafId of promotedLeafIds) {
    const template = directDomainTemplateOf.get(leafId);
    histories = materializeDestinationDirectDomain(root, histories, leafId, movedIds, anchorTime, calendar, {
      promoted: true,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_OPERATION_NAME,
      ...(template === undefined ? {} : { directDomainTemplate: template }),
      ...(snapshot.directDomainNameOverride === undefined
        ? {}
        : { directDomainName: { name: snapshot.directDomainNameOverride, from: anchorTime } }),
    });
  }
  const touchedParents = new Set<FeatureId>();
  /**
   * 移す地物が確定の年に指していた上位領域（この確定で下位領域を失いうる上位領域）。引き継ぎは所属が変わる記録で止まる
   * ので、新しい所属を書く記録が編集の前に指していた上位領域は、これだけ。
   */
  const leftParents = new Set<FeatureId>();
  for (const plan of carryPlans) {
    if (plan.oldParentId === undefined) continue;
    touchedParents.add(plan.oldParentId);
    leftParents.add(plan.oldParentId);
  }
  for (const id of snapshot.targetIds) {
    const parentId = afterById.get(id)?.parentId;
    if (parentId !== undefined) touchedParents.add(parentId);
  }
  const freshAggregates: FeatureId[] = [];
  for (const id of snapshot.createdIds) {
    const created = afterById.get(id);
    if (created?.kind === FEATURE_KIND.Aggregate) {
      touchedParents.add(id);
      freshAggregates.push(id);
    }
    // 新しく作った上位領域の置き場（既存の上位領域）も、後の記録の子の並びを揃える（B160 の審査）。
    if (created?.parentId !== undefined && !createdSet.has(created.parentId)) touchedParents.add(created.parentId);
  }
  if (touchedParents.size > 0) {
    histories = syncAggregateChildIdsInHistories(histories, touchedParents, calendar, undefined, {
      notBefore: anchorTime,
    });
  }

  // 行き先が確定の年には **集約地物** でも、後の年に形を持つ末端へ戻る記録を持つことがある（末端へ地物を移した
  // 後、その地物が去った年から行き先は末端へ戻る。アプリ自身が作る形）。手順 3b で移した地物がその年にも行き先の
  // 下に居るなら、その記録も同じ 1 本で集約地物 ＋ 直轄領に作り替える（作り替えないと「子を持つ末端」が残る）。
  // 直轄領は、行き先が前から持っているものがあれば使い回す（所有者の裁定 2026-11-03「直轄領を 1 つに保つ」）。
  // 末端へ戻る記録が無ければ何もしない。形が解けなければ、手順 3c と同じ断りで確定させない。
  // - 子の並びを揃えた **後** に行う。新しく作った上位領域の記録は終わらせないので、置き場が末端へ戻る年に、下位領域が
  //   先に居なくなって存在しない新しい上位領域の記録が、置き場を指して残る。作り替えは記録で下位領域を数えるので、
  //   その年の置き場を集約地物 ＋ 直轄領にしてしまう。置き場が末端地物の記録の年のうち、新しく作った上位領域が存在
  //   しない年は、先にその記録を切る（存続期間の編集が 1 枚の面に戻した年の、存在しない国の記録を切るのと同じ。
  //   技術方針 §6.23）。置き場は末端のまま残る。
  // - 見る行き先は、移した地物の行き先と、新しく作った上位領域の置き場（どちらも既にある上位領域）。
  // - 触るのは確定の年から後に始まる記録だけ（前の年に「子を持つ末端」の記録が残っていても、今回は直さない）。
  // - 使い回す直轄領は **編集の前から** その行き先の直轄領だったもの。いま移した地物が別の上位領域の直轄領
  //   だった（印を持つ）とき、それを使い回す相手に選ぶと、移した地物の形を行き先の残りの形で書き換えてしまう。
  const laterLeafParents = new Set<FeatureId>();
  for (const id of [...snapshot.targetIds, ...snapshot.createdIds]) {
    const parentId = afterById.get(id)?.parentId;
    if (parentId !== undefined && !createdSet.has(parentId) && !promotedLeafIds.has(parentId)) {
      laterLeafParents.add(parentId);
    }
  }
  if (createdUnder !== undefined && laterLeafParents.has(createdUnder)) {
    histories = cutAbsentYearsUnderLeaf(histories, freshAggregates, createdUnder, calendar);
  }
  for (const parentId of laterLeafParents) {
    histories = materializeDestinationDirectDomain(root, histories, parentId, movedIds, anchorTime, calendar, {
      promoted: false,
      avoidIds: idsBeforeEdit(),
      operation: MSG_AFFILIATION_OPERATION_NAME,
    });
  }

  // 移す地物と新しく作った上位領域の所属は、行き先がその年に存在しなくても外さない（3600 年で終わる親の下へ無期限の
  // 地物を 3500 年に移すと、3600 年からは読む側で最上位と読み、親が戻る年からまたその下位領域と読む。B191。所有者の
  // 答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。戻る年の記録の子の並びは、
  // 上の揃え（全部の年を実際の所属から作り直す）で載る。
  // 下位領域を失ってどの年にも存在しなくなった上位領域（その上も）は、記録ごと落とす（存続期間の編集・形を無くす
  // 確定と同じ 1 本）。見るのは、移す地物が指していた上位領域と、どこかの年にその上位領域である地物だけ。落とした
  // 上位領域を、ほかの年の記録が指して残らないようにする（B191-3a）。
  histories = dropVacatedAggregates(
    root.histories,
    histories,
    withAncestors(existenceIndexOf(root.histories, calendar), leftParents),
    calendar,
  );
  const settled = scrubReferencesToVanished(root.histories, histories, calendar);
  // **書き換えた上位領域・直轄領・移した地物の、すぐ前と中身が同じになった歴史の錨を消す**（B370。存続期間の編集と同じ 1 本）。
  // 前の年に同じ所属変更を重ねると、後の年の記録が、この確定の書いた記録と同じ中身になる。
  return withHistories(root, absorbRepeatedAnchorsAfterEdit(root.histories, settled, calendar));
}
