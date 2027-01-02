// 合体（結合）の確定。消える地物の記録を切り、結果地物の歴史を作り、頂点の番号・上位領域・直轄領を
// 直す。

import { pruneSelectionRenames } from '../selection/selection-renames';
import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  createEntryFor,
  effectiveEnd,
  normalizeSeries,
  withUniqueAnchorId,
  withEntryEnd,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { asFeatureId, asRingId, asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, pruneVertexStore, withLeafShape, type AreaFeature, type Feature, type LeafFeature } from '../feature';
import { createVertexStore, getVertex, type Vertex } from '../vertex';
import type { EditProposal } from '../consistency/types';
import { MSG_MERGE_OPERATION_NAME } from '../merge/messages';
import { MergeParentCycleError } from '../merge/parent-cycle-refusal';
import type { MergeProposal } from '../merge/proposal';
import { MergeLaterShapeError } from '../merge/later-shape-refusal';
import { directDomainTargetRuns, planMergeDirectDomain, type MergeDirectDomainPlan } from '../merge/result-direct-domain';
import { planMergeResultSeries, shapeKey, type MergeSeriesPlan, type MergeSeriesRemap } from '../merge/result-series';
import { mergeAggregateResultEndAt, type MergeLaterPlan, type MergeTargetFate } from '../merge/later-anchors';
import { endWrittenChildren, markResultEndsWithChildren, planMergeEndWithChildren } from '../merge/end-with-children';
import { dropParentsVacatedByMerge, moveMergeRecords } from '../merge/moved-records';
import {
  cutDirectDomainsOf,
  cutDormantDirectDomainRecords,
  cutDirectDomainWithin,
} from '../affiliation/direct-domain-records';
import { repointParentWithin } from '../affiliation/interval-edit';
import { sourceReturnsUnder, withReturnAnchors, type SourceReturns } from '../affiliation/return-anchors';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import { firstTimeUnder } from '../affiliation/parent-carry';
import { storeHoldsAny } from './shape-neutral-vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds, deterministicMint } from '../project-ids';
import { ORIGIN_KIND, withOrigins } from '../feature-origin';
import { syncDirectDomainLooks } from '../promotion/direct-domain-follow';
import { featureDisplayNameIn, featureRecordAtIn } from './containing-history';
import {
  anchorFor,
  singleAnchorSeries,
  withHistories,
  rewriteFeatureSnapshotAtTime,
  carryIntoLaterAnchors,
} from './anchor-write';
import {
  remappedOldIds,
  repointSnapshotWhereUnmoved,
  applyVertexRemapToHistories,
} from './vertex-remap-snap';
import {
  materializeDestinationDirectDomain,
} from './parent-settle';
import { withVertexRenameMarks, type VertexRename } from './rename-marks';
import { vertexGroupsMovingTogether } from './vertex-track-follow';

/**
 * 共有頂点の番号の付け替えを、`at` より新しい歴史の錨にも当てる。`at` だけに当てると、
 * 隣の地物がより新しい年に歴史の錨を持つとき、そこから番号が元に戻り、共有が切れる。
 *
 * - 歴史の錨ごとに、座標が同じ頂点だけを付け替える。その頂点を使わないものや、座標が違うものは、
 *   変えずに先へ進む。途中で打ち切らない。
 * - 結果地物（`skip`）は、同じ規則の番号でもう書いてある。
 * - 合体で消える地物（`deletedIds`）も、時間的飛び地の後に戻る記録が残るので、隣と同じように
 *   付け替える。
 * - 結果地物の終わりでも止めない。止めると、その前後に歴史の錨を持つ隣どうしで番号が食い違う。
 */
function carryMergeRemapIntoLaterAnchors(
  histories: readonly FeatureHistory[],
  { at, remap, vertices }: MergeSeriesRemap,
  skip: ReadonlySet<FeatureId>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (remap.size === 0) return histories;
  const newBodies = new Map<VertexId, Vertex>(vertices.map((v) => [v.id, v]));
  const relevant = new Set<VertexId>(remappedOldIds(remap));
  const rewrite = (snap: AnchorSnapshot): AnchorSnapshot | null => {
    if (!storeHoldsAny(snap.vertices, relevant)) return null;
    const repointed = repointSnapshotWhereUnmoved(snap, remap, newBodies, vertices, skip);
    return repointed.touched ? createAnchorSnapshot(repointed.features, repointed.store) : null;
  };
  return histories.map((history) => {
    const series = carryIntoLaterAnchors(history.series, at, null, calendar, rewrite);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}

/**
 * 主体の土地を合わせた形を作れない年があるときの断り。年と、合体した年の主体の名前を持たせて
 * 投げる。
 */
function refuseLaterShape(
  root: DomainProject,
  refused: Extract<MergeSeriesPlan, { readonly kind: 'refused' }>,
  anchorTime: TimePoint,
  calendar: Calendar,
): never {
  throw new MergeLaterShapeError(
    refused.at,
    refused.featureIds.map((id) => featureDisplayNameIn(root.histories, id, anchorTime, calendar) ?? idToString(id)),
  );
}

/**
 * 末端地物の結果地物について、合体した年より新しい年の形を計画する（`merge/result-series.ts`）。
 * 合わせた形を作れない年があれば拒否する。新しい番号は、記録と案にある番号を避けて、何度呼んでも
 * 同じになるように作る。
 */
function planResultSeries(
  root: DomainProject,
  snapshot: MergeProposal,
  created: LeafFeature,
  mergeVertices: readonly Vertex[],
  returns: SourceReturns | undefined,
  anchorTime: TimePoint,
  calendar: Calendar,
): Extract<MergeSeriesPlan, { readonly kind: 'ok' }> {
  const plan = planMergeResultSeries({
    histories: root.histories,
    targetIds: snapshot.targetIds,
    at: anchorTime,
    calendar,
    first: { shape: created.shape, vertices: mergeVertices, remap: snapshot.vertexRemap },
    ids: () => {
      const proposed = new Set<string>([
        ...mergeVertices.map((v) => idToString(v.id)),
        ...created.shape.rings.map((r) => idToString(r.id)),
      ]);
      const mint = deterministicMint(root, proposed);
      return { nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) };
    },
    carryAcrossAbsence: snapshot.carryAcrossAbsence,
    returns,
  });
  return plan.kind === 'ok' ? plan : refuseLaterShape(root, plan, anchorTime, calendar);
}

/**
 * 集約地物の結果地物の直轄領を、1 つにまとめる計画（`merge/result-direct-domain.ts`）。まとめる
 * 必要が無ければ undefined。拒否の仕方と番号の作り方は {@link planResultSeries} と同じ。
 */
function planResultDirectDomain(
  root: DomainProject,
  snapshot: MergeProposal,
  result: AreaFeature,
  later: MergeLaterPlan,
  returns: SourceReturns | undefined,
  anchorTime: TimePoint,
  calendar: Calendar,
): Extract<MergeDirectDomainPlan, { readonly kind: 'ok' }> | undefined {
  let minted: ((prefix: string) => string) | undefined;
  const mint = (prefix: string): string =>
    (minted ??= deterministicMint(root, new Set(snapshot.createdIds.map(idToString))))(prefix);
  const plan = planMergeDirectDomain({
    histories: root.histories,
    endingIds: snapshot.deletedIds,
    directDomainTargets: directDomainTargetRuns(root.histories, later.carryPlans, anchorTime, calendar),
    propertySourceId: snapshot.propertySourceId,
    result,
    at: anchorTime,
    calendar,
    ids: () => ({ nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) }),
    nextFeatureId: () => asFeatureId(mint('f')),
    carryAcrossAbsence: snapshot.carryAcrossAbsence,
    returns,
  });
  return plan?.kind === 'refused' ? refuseLaterShape(root, plan, anchorTime, calendar) : plan;
}

/**
 * 主体の直轄領の、結果地物の下にある間の記録を、計画した 1 つの直轄領に替える。
 * 番号の続く直轄領は、残る記録と同じ系列に入れる。
 */
function writeResultDirectDomain(
  histories: readonly FeatureHistory[],
  plan: Extract<MergeDirectDomainPlan, { readonly kind: 'ok' }>,
  resultId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const id of plan.foldedIds) {
    out = cutDirectDomainWithin(out, id, resultId, [{ start: anchorTime, end: null }], calendar);
  }
  const index = out.findIndex((h) => h.featureId === plan.id);
  const entries: AnchorEntry[] = [...(out[index]?.series.entries ?? [])];
  for (const { start, end, feature, vertices } of plan.pieces) {
    const store = pruneVertexStore(createVertexStore(vertices), [feature]);
    entries.push(createEntryFor('directDomainRecord', withUniqueAnchorId(entries, anchorFor([feature], store, plan.id, start)), start, end));
  }
  const history: FeatureHistory = { featureId: plan.id, series: normalizeSeries(entries, calendar) };
  return index < 0 ? [...out, history] : out.map((h, i) => (i === index ? history : h));
}

/**
 * 計画の時点ごとに、結果地物 `created` の歴史の錨を作る。名前・色・所属は合体した年のままで、
 * 形だけが変わる。
 */
function resultSeriesOf(
  created: LeafFeature,
  plan: Extract<MergeSeriesPlan, { readonly kind: 'ok' }>,
  mergeVertices: readonly Vertex[],
  anchorTime: TimePoint,
): AnchorSeries {
  const steps = [{ at: anchorTime, land: { shape: created.shape, vertices: mergeVertices } }, ...plan.steps];
  const entries = steps.flatMap(({ at, land }, i): AnchorEntry[] => {
    if (land === undefined) return [];
    const feature = withLeafShape(created, land.shape);
    const store = pruneVertexStore(createVertexStore(land.vertices), [feature]);
    const next = steps[i + 1];
    const end = next === undefined ? plan.end : next.land === undefined ? next.at : null;
    return [createAnchorEntry(anchorFor([feature], store, created.id, at), at, end)];
  });
  return { entries };
}

/**
 * 集約地物に作り替えた結果地物と新しい直轄領で、1 つ前と内容が同じ歴史の錨をつなぐ。土地の変化は
 * 直轄領の記録に入るので、結果地物の歴史の錨は同じ内容で並ぶ。どちらもこの確定で作る歴史なので、
 * 利用者の書いた歴史の錨は消えない。`before` に歴史のある地物には触らない。
 */
function joinRepeatedResultEntries(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  resultId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const known = new Set<FeatureId>(before.map((h) => h.featureId));
  const contentOf = ({ anchor }: AnchorEntry): string =>
    JSON.stringify(
      anchor.snapshot.features.map((f) =>
        f.kind === FEATURE_KIND.Leaf ? { ...f, shape: shapeKey(f.shape, anchor.snapshot.vertices) } : f,
      ),
    );
  return histories.map((history) => {
    const { featureId, series } = history;
    const ownDirectDomain = series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === featureId && isDirectDomainLeaf(f) && f.parentId === resultId),
    );
    if (known.has(featureId) || (featureId !== resultId && !ownDirectDomain)) return history;
    const entries: AnchorEntry[] = [];
    series.entries.forEach((entry, i) => {
      const last = entries[entries.length - 1];
      const previousEnd = i === 0 ? null : effectiveEnd(series.entries, i - 1, calendar);
      const joined =
        last !== undefined &&
        previousEnd !== null &&
        compareTime(previousEnd, entry.start, calendar) === 0 &&
        contentOf(last) === contentOf(entry);
      if (joined) entries[entries.length - 1] = withEntryEnd(last, entry.end);
      else entries.push(entry);
    });
    return entries.length === series.entries.length ? history : { featureId, series: { entries } };
  });
}

/**
 * 合体（結合）の案を、`anchorTime` に確定する。新しい記録を返し、元の記録は変えない。
 *
 * 案は、合体した後の地物と頂点の全部（`nextFeatures`・`nextVertices`）と、地物の id の
 * 3 つの組を持つ。
 *
 * - `createdIds`: 結果地物と、新しく作る上位領域。`anchorTime` に始まる歴史を作る。
 *   末端地物の結果地物には、より新しい年に形が変わる時点の歴史の錨も作る
 *   （{@link planResultSeries}）。
 * - `deletedIds`: 結果地物に入って消える地物。
 * - `survivedTouchedIds`: 続くが、上位領域が変わる地物。
 *
 * `anchorTime` より古い年の記録は変えない。
 */
export function applyMergeProposal(
  current: DomainProject,
  proposal: EditProposal<MergeProposal>,
  calendar: Calendar,
): DomainProject {
  const { snapshot, anchorTime } = proposal;
  const afterById = new Map<FeatureId, Feature>();
  for (const f of snapshot.nextFeatures) afterById.set(f.id, f);
  const mergeVertices = [...snapshot.nextVertices.byId.values()];

  // 消える地物は、合体した年から途切れずに続く記録の終わりまで、存在しなくなる（`fates` の
  // `gone`）。合体した年の歴史の錨からだけ外すと、より新しい歴史の錨の年からまた現れる。
  //
  // 下位領域を全て失う上位領域の記録は切らない。その年に存在しないことは、読む側が決める
  // （`hierarchy/existence.ts`）。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  let gainingId = afterById.get(snapshot.resultFeatureId)?.parentId;
  // 結果地物か、新しく作る上位領域のうち、いちばん上のもの。既にある上位領域 `gainingId` のすぐ下に
  // 入る。
  let topCreatedId = snapshot.resultFeatureId;
  const walked = new Set<FeatureId>();
  while (gainingId !== undefined && createdSet.has(gainingId) && !walked.has(gainingId)) {
    walked.add(gainingId);
    topCreatedId = gainingId;
    gainingId = afterById.get(gainingId)?.parentId;
  }
  // 主体とその下位領域の記録を動かす。結合のダイアログの予告（`planMergeParentChanges`）と同じ
  // 処理。合体した年の記録は、次の手順で案の内容に書き直す。
  const moved = moveMergeRecords(
    current.histories,
    {
      targetIds: snapshot.targetIds,
      endingIds: snapshot.deletedIds,
      gainingId,
      resultId: snapshot.resultFeatureId,
      carryAcrossAbsence: snapshot.carryAcrossAbsence,
    },
    anchorTime,
    calendar,
  );
  const { later, gainingReturnsAt } = moved;
  const ending =
    snapshot.endWithChildren === true
      ? planMergeEndWithChildren(moved.before, snapshot.targetIds, later, anchorTime, calendar, snapshot.carryAcrossAbsence)
      : undefined;
  const root = withHistories(current, moved.before);
  let histories: readonly FeatureHistory[] = moved.after;

  // 続く地物の記録を、案の内容で書き直す。
  for (const survivedId of snapshot.survivedTouchedIds) {
    const after = afterById.get(survivedId);
    if (after === undefined) continue;
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      mergeVertices,
      anchorTime,
      calendar,
      'affiliationRewritten',
    );
  }

  // 消える地物が、合体した年より新しい年に集約地物になって持つ直轄領を、存在しなくなる期間の分だけ
  // 除く。合体した年の下位領域ではないので、結果地物の下へは移っていない。除かないと、
  // 上位領域の無い直轄領として残り、結果地物とも重なる。
  histories = cutDirectDomainsOfMergeEndingTargets(root.histories, histories, later.fates, calendar);
  // 結果地物と一緒に終わる直轄領のうち、結果地物の下へ移らないもの。終わった後の年の土地は、
  // 結果地物の直轄領が持つ。
  for (const { featureId, fromId, ended } of ending?.marked?.children ?? []) {
    histories = cutDirectDomainWithin(histories, featureId, fromId, [ended], calendar);
  }

  // 結果地物と新しい上位領域に、合体した年に始まる歴史を作る。
  //
  // - 終わり: 主体のうち、最も遅い終わりに合わせる（末端地物は `merge/result-period.ts`、集約地物は
  //   `mergeAggregateResultEndAt`）。新しい上位領域には終わりを書かない。
  // - 末端地物の結果地物: 主体のより新しい年の形の変化を引き継ぐ（`merge/result-series.ts`）。
  //   計画は確定の前の記録から作る。主体の新しい年の歴史の錨は、もう切ってある。
  // - 集約地物の結果地物: 直轄領を 1 つにまとめる。主体が末端地物に戻っている年の土地も入る。
  //
  // `laterRemaps` は、より新しい年の形を合わせたときに出た、頂点の番号の付け替え（古い順）。
  let laterRemaps: readonly MergeSeriesRemap[] = [];
  const returns = sourceReturnsUnder(root.histories, gainingId, snapshot.targetIds, anchorTime, calendar);
  for (const createdId of snapshot.createdIds) {
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    // この地物が使う頂点だけを入れる。`mergeVertices` にはほかの地物の頂点もあり、全部入れると古い
    // 座標の写しが残る。その頂点が後で動いたときに、座標の食い違いになる。
    const vertexStore = pruneVertexStore(createVertexStore(mergeVertices), [created]);
    const anchor = anchorFor([created], vertexStore, createdId, anchorTime);
    const end =
      createdId === snapshot.resultFeatureId && created.kind === FEATURE_KIND.Aggregate
        ? mergeAggregateResultEndAt(root.histories, snapshot.targetIds, later, anchorTime, calendar, snapshot.carryAcrossAbsence)
        : null;
    let series = singleAnchorSeries(anchor, anchorTime, end);
    if (createdId === snapshot.resultFeatureId && created.kind === FEATURE_KIND.Leaf) {
      const plan = planResultSeries(root, snapshot, created, mergeVertices, returns, anchorTime, calendar);
      series = resultSeriesOf(created, plan, mergeVertices, anchorTime);
      laterRemaps = plan.remaps;
    }
    const newHistory: FeatureHistory = { featureId: createdId, series: withReturnAnchors(series, createdId, returns, calendar) };
    const existing = histories.findIndex((h) => h.featureId === createdId);
    histories =
      existing >= 0
        ? histories.map((h, i) => (i === existing ? newHistory : h))
        : [...histories, newHistory];
    if (createdId === snapshot.resultFeatureId && created.kind === FEATURE_KIND.Aggregate) {
      const plan = planResultDirectDomain(root, snapshot, created, later, returns, anchorTime, calendar);
      if (plan !== undefined) {
        histories = writeResultDirectDomain(histories, plan, createdId, anchorTime, calendar);
        laterRemaps = plan.remaps;
      }
    }
  }
  if (gainingId !== undefined && gainingReturnsAt !== null) {
    histories = repointParentWithin(
      histories, [topCreatedId], gainingId, undefined, [{ start: gainingReturnsAt, end: null }], calendar,
    );
  }

  // 末端地物どうしの合体では、境の頂点の番号が変わることがある。その頂点を使う隣の地物も、
  // 合体した年と、より新しい年の歴史の錨で付け替える。より新しい時点に初めて同じ点に重なる頂点は、
  // その時点から付け替える。
  const remaps: readonly MergeSeriesRemap[] = [
    { at: anchorTime, remap: snapshot.vertexRemap, vertices: mergeVertices },
    ...laterRemaps,
  ];
  for (const step of remaps) {
    histories = applyVertexRemapToHistories(histories, step.remap, step.vertices, step.at, calendar, 'mergeCornerRepointed');
    histories = carryMergeRemapIntoLaterAnchors(histories, step, createdSet, calendar);
  }

  // 指している上位領域がその年に存在しなくても、所属は外さない。その年は最上位と読まれ、
  // 上位領域が戻る年からまた下位領域になる。
  //
  // 消える地物がどの年にも残らないときだけは、壊れた参照になるので、最後の
  // `scrubReferencesToVanished` が全部の年から外す。

  // 末端地物の結果地物が、より新しい年に下位領域を得るなら、その年から直轄領を持つ集約地物に
  // 作り替える。上位領域の作り替えと同じ `materializeDestinationDirectDomain` を使う。
  // 上位領域の作り替えはその下位領域の形を読むので、こちらを先に行う。
  //
  // この作り替えか上位領域の作り替えが面積の検査で止まり、その年に上位領域が結果地物の下にも
  // 入っているなら、断りを所属の循環の案内に替える。辺の途中に頂点があるなど、原因の分かる断りは
  // 替えない。
  const refuseCycleInsteadOfShape = (error: unknown, failedId: FeatureId): never => {
    if (
      gainingId !== undefined &&
      error instanceof AffiliationDirectDomainError &&
      error.featureId === failedId && error.stage === 'area-mismatch' && error.midEdge === undefined &&
      compareTime(error.at, anchorTime, calendar) >= 0 &&
      firstTimeUnder(histories, gainingId, topCreatedId, error.at, error.at, calendar) !== null
    ) {
      const cycleAt = firstTimeUnder(histories, gainingId, topCreatedId, anchorTime, null, calendar);
      refuseMergeParentCycle(histories, gainingId, afterById.get(gainingId), cycleAt ?? error.at, calendar);
    }
    throw error;
  };
  const resultAfter = afterById.get(snapshot.resultFeatureId);
  if (resultAfter?.kind === FEATURE_KIND.Leaf && later.adoptions.some((a) => a.childIds.length > 0)) {
    // 主体の下位領域だった集約地物が存在しない年は、結果地物の下位領域に数えない。
    try {
      histories = materializeDestinationDirectDomain(
        root,
        histories,
        snapshot.resultFeatureId,
        new Set<FeatureId>(snapshot.targetIds),
        anchorTime,
        calendar,
        { promoted: false, avoidIds: collectRawIds(root), operation: MSG_MERGE_OPERATION_NAME },
      );
    } catch (error) {
      refuseCycleInsteadOfShape(error, snapshot.resultFeatureId);
    }
    histories = joinRepeatedResultEntries(root.histories, histories, snapshot.resultFeatureId, calendar);
  }

  // 結果地物の上位領域が形を持つ末端地物なら、所属変更と同じ処理で、直轄領を持つ集約地物に
  // 作り替える。作れない年があれば断る。
  //
  // - 合体した年に末端地物なら、その年から後を作り替える。
  // - 合体した年には集約地物でも、より新しい年に末端地物へ戻るなら、その年を作り替える。
  // - 結果地物が存在しない年は、末端地物のまま残す。
  //
  // ダイアログで付けた直轄領の名前は、合体した年に末端地物のときだけ使う。それ以外は、
  // その年の上位領域から名前と色を取る。
  if (gainingId !== undefined) {
    const atAnchor = featureRecordAtIn(root.histories, gainingId, anchorTime, calendar);
    const promoted = atAnchor?.kind === FEATURE_KIND.Leaf;
    try {
      histories = materializeDestinationDirectDomain(
        root,
        histories,
        gainingId,
        new Set<FeatureId>(snapshot.targetIds),
        anchorTime,
        calendar,
        {
          promoted,
          avoidIds: collectRawIds(root),
          operation: MSG_MERGE_OPERATION_NAME,
          ...(promoted && snapshot.directDomainNameOverride !== undefined
            ? { directDomainName: { name: snapshot.directDomainNameOverride, from: anchorTime } }
            : {}),
        },
      );
    } catch (error) {
      refuseCycleInsteadOfShape(error, gainingId);
    }
  }

  // 上位領域が、合体した年かより新しい年に結果地物の下へ入るなら断る。互いを上位領域にする
  // 循環ができる。確定した後の記録で調べる。新しい上位領域を挟むときは、そのいちばん上で調べる。
  // 合体した年に循環になるものはダイアログの候補に出ないが、ほかからの呼び出しもここで止める。
  if (gainingId !== undefined) {
    const cycleAt = firstTimeUnder(histories, gainingId, topCreatedId, anchorTime, null, calendar);
    if (cycleAt !== null) {
      refuseMergeParentCycle(histories, gainingId, afterById.get(gainingId), cycleAt, calendar);
    }
  }

  if (ending !== undefined) histories = endWrittenChildren(histories, ending, calendar);
  if (ending?.marked !== undefined) histories = markResultEndsWithChildren(histories, snapshot.resultFeatureId, ending.marked, calendar);

  // 結果地物の下へ移った直轄領の名前と色を、結果地物に合わせる。残すと、その後に行う別の編集で、
  // その年より古い記録まで変わる。確定前の記録を渡すので、自動配色の色も結果地物の色になる。
  // 合体した年より古い記録と、利用者が付けた名前・色は変えない。
  histories = syncDirectDomainLooks(histories, [snapshot.resultFeatureId], root.histories, calendar);

  // 下位領域を失って、どの年にも存在しなくなった上位領域（さらに上位の領域も含む）は、記録ごと
  // 削除する。
  histories = dropParentsVacatedByMerge(root.histories, histories, snapshot.targetIds, calendar);
  // どの年にも無くなった地物への参照を外す。
  histories = scrubReferencesToVanished(root.histories, histories, calendar);
  // 頂点の番号の付け替えを、吸着の控えにも適用する。適用しないと、控えが元の番号を
  // 指したままになり、結果地物をさらに合体するときや、その頂点に吸着するときに、より新しい年の
  // 動きを読めない。
  const renamed = remaps.reduce(
    (marked, step) =>
      withVertexRenameMarks(marked, mergeRenames(root, step, histories, calendar), step.at, calendar, histories),
    root,
  );
  // 新しく作る上位領域は結合でできた地物ではないので、元の地物を記録するのは結果地物だけ。
  return withOrigins(
    current,
    pruneSelectionRenames(withHistories(renamed, histories)),
    { kind: ORIGIN_KIND.Merge, featureIds: [snapshot.resultFeatureId], sourceIds: [...new Set(snapshot.targetIds)] },
    anchorTime,
    calendar,
  );
}

/**
 * 番号の付け替えのうち、吸着の控えにも当てるもの。次は除く。
 *
 * - 元の番号を、より新しい年の歴史の錨がまだ使っている頂点。
 * - 同じ点の 2 つ以上の頂点を 1 つにしたが、より新しい年の動きがそろっていないもの
 *   （{@link vertexGroupsMovingTogether}）。そろえると、片方の動きだけを追ってしまう。
 */
function mergeRenames(
  root: DomainProject,
  { at: anchorTime, remap, vertices }: MergeSeriesRemap,
  historiesAfter: readonly FeatureHistory[],
  calendar: Calendar,
): readonly VertexRename[] {
  const oldIds = new Set<VertexId>(remappedOldIds(remap));
  if (oldIds.size === 0) return [];
  const keptLater = new Set<VertexId>();
  for (const { series } of historiesAfter) {
    for (const entry of series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      for (const id of entry.anchor.snapshot.vertices.byId.keys()) if (oldIds.has(id)) keptLater.add(id);
    }
  }
  const markedLater = new Set<VertexId>();
  for (const mark of root.snapMarks ?? []) {
    if (compareTime(mark.at, anchorTime, calendar) > 0) markedLater.add(mark.from);
  }
  // 新しい番号から、そこへまとめた元の番号を引く。元の番号を使い回したものは、それ自身も入れる。
  const originsOf = new Map<VertexId, VertexId[]>();
  const newIds = new Set<VertexId>(remap.values());
  for (const { series } of root.histories) {
    for (const { anchor } of series.entries) {
      for (const id of anchor.snapshot.vertices.byId.keys()) if (newIds.has(id)) originsOf.set(id, [id]);
    }
  }
  for (const [from, to] of remap) {
    const origins = originsOf.get(to);
    if (origins === undefined) originsOf.set(to, [from]);
    else origins.push(from);
  }
  const bodies = createVertexStore(vertices);
  const folded = new Map<VertexId, { readonly origins: readonly VertexId[]; readonly coordinate: Vertex['coordinate'] }>();
  for (const [to, origins] of originsOf) {
    const body = getVertex(bodies, to);
    if (body !== undefined && origins.length > 1 && origins.some((id) => markedLater.has(id))) {
      folded.set(to, { origins, coordinate: body.coordinate });
    }
  }
  const together = vertexGroupsMovingTogether(root.histories, root.snapMarks ?? [], folded, anchorTime, calendar);
  const renames: VertexRename[] = [];
  for (const [to, origins] of originsOf) {
    if (folded.has(to) && !together.has(to)) continue;
    for (const from of origins) {
      if (from !== to && !keptLater.has(from)) renames.push({ from, to, until: undefined, resumeAt: undefined });
    }
  }
  return renames;
}

/**
 * 所属の循環の断り。どの段階で見つけても、同じ上位領域の名前と、循環になる最初の時点を示す。名前は
 * 合体した年のもので、その年に存在しなければ記録から引く。
 */
function refuseMergeParentCycle(
  histories: readonly FeatureHistory[],
  destinationId: FeatureId,
  parent: Feature | undefined,
  cycleAt: TimePoint,
  calendar: Calendar,
): never {
  throw new MergeParentCycleError(
    destinationId,
    parent !== undefined
      ? featureDisplayName(parent)
      : (featureDisplayNameIn(histories, destinationId, cycleAt, calendar) ?? idToString(destinationId)),
    cycleAt,
  );
}

/**
 * 消える地物の直轄領を、消える地物が存在しなくなる期間（`fates` の `gone`）と、集約地物でない
 * 年だけ切る。
 */
function cutDirectDomainsOfMergeEndingTargets(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) {
    out = cutDormantDirectDomainRecords(before, out, featureId, calendar);
    out = cutDirectDomainsOf(out, featureId, [gone], calendar);
  }
  return out;
}
