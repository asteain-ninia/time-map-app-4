// 合体（結合。`MergeProposal`）の確定。結合で終わる地物の区間を切り、結果地物の歴史を作り、頂点の付け替え・上位領域の
// 後始末・結果地物と置き場の直轄領を扱う。
//
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）・頂点の付け替え（`vertex-remap-snap.ts`）・上位領域の
// 後始末（`parent-settle.ts`）。純粋。

import { pruneSelectionRenames } from '../selection/selection-renames';
import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import { dissolvedStayAt, releaseDissolvedAt } from '../affiliation/dissolved-direct-domain';
import {
  createAnchorEntry,
  effectiveEnd,
  normalizeSeries,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { asFeatureId, asRingId, asVertexId, idToString, type FeatureId, type VertexId } from '../ids';
import { FEATURE_KIND, featureDisplayName, isDirectDomainLeaf, pruneVertexStore, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { createVertexStore, getVertex, type Vertex } from '../vertex';
import type { EditProposal } from '../consistency/types';
import { MSG_MERGE_OPERATION_NAME } from '../merge/messages';
import { MergeParentCycleError } from '../merge/parent-cycle-refusal';
import type { MergeProposal } from '../merge/proposal';
import { MergeLaterShapeError } from '../merge/later-shape-refusal';
import { planMergeDirectDomain, type MergeDirectDomainPlan } from '../merge/result-direct-domain';
import { planMergeResultSeries, shapeKey, type MergeSeriesPlan, type MergeSeriesRemap } from '../merge/result-series';
import { planMergeLater, type MergeTargetFate } from '../merge/later-anchors';
import { mergeResultEndAt } from '../merge/result-period';
import {
  childrenToResyncAfterCut,
  emptiedIdsOf,
  parentsWithin,
  planMergeEmptiedParents,
  recordWindowAt,
} from '../affiliation/emptied-parents';
import { dropVacatedAggregates } from '../affiliation/vacated-aggregates';
import {
  cutDirectDomainsOf,
  cutDormantDirectDomainRecords,
  cutDormantRecordsOfMoved,
  cutDirectDomainWithin,
} from '../affiliation/direct-domain-records';
import {
  editFeatureInterval,
  emptyAggregateIntervals,
  endEmptiedTails,
  newlyEmptyAggregateIntervals,
  repointParentWithin,
} from '../affiliation/interval-edit';
import {
  cutSeries,
  intersectIntervals,
  mergeIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { scrubReferencesToVanished } from '../affiliation/vanished-references';
import { applyParentCarry, firstTimeUnder } from '../affiliation/parent-carry';
import { storeHoldsAny } from './shape-neutral-vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { collectRawIds, deterministicMint } from '../promotion/materialize-over-time';
import { syncDirectDomainLooks } from '../promotion/direct-domain-follow';
import { featureDisplayNameIn, featureRecordAtIn } from './containing-history';
import { seriesCarriesOwner } from './ownerless-history';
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
  cutEmptiedParents,
  materializeDestinationDirectDomain,
  syncChildIdsPartly,
} from './parent-settle';
import { withVertexRenameMarks, type VertexRename } from './rename-marks';
import { vertexGroupsMovingTogether } from './vertex-track-follow';

// --- merge slice (U30 MergeProposal → fold targets into one result) ---------

/**
 * 結合の「共有頂点の付け替え」を、**その年 `at` より後ろの錨**へ引き継ぐ（GPT の再審査 2）。`at` の時点の付け替え
 * （{@link applyVertexRemapToHistories}）だけだと、隣が後ろに錨（名前だけ変えた錨など）を
 * 持つとき、そこから隣は旧 id に戻って結んだ国との共有が切れる（結んだ国の頂点を動かしても隣が
 * 付いてこない）。分割の手順 5 の (a) と同じく、錨ごとに座標が同じ id だけを付け替える。その頂点を
 * 引かない錨・座標が違う錨は触らずに先へ進む（B144 とその審査の指摘 3。以前は何も付け替えなかった錨で
 * 履歴ごと打ち切っていた）。結んだ国そのもの（`skip`）は、同じ決まりで付け替えた番号で書いてある
 * （`merge/result-series.ts`）ので触らない。
 * 結んだ元の国（`deletedIds`）も隣と同じ付け替えを受ける（B290・B291）。居なくなる区間の錨は手順 1 で
 * 切ってあるので、ここで触るのは区間の外に残る錨（時間的飛び地を挟んで戻る錨）と、
 * ほかの系列の写しに残る記録だけである。飛ばすと、戻った元の国は旧 id、隣は新しい id を引いて、
 * 同じ座標の別の頂点になり共有が切れる。付け替えは結果地物の終わりでも打ち切らない（分割の B278 と
 * 同じく、1 つの頂点は結合した年から先、どの年も同じ id で引く。終わりで打ち切っても、その前に始まる
 * 隣の錨は新しい id のまま終わりの先まで延びる一方、終わりの後に始まる隣の錨は旧 id のまま残るので、
 * 戻る元の国をどちらに揃えても共有が保てない）。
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

/** 主体の土地を合わせた形を作れない時点の断り。年と、主体の名前（合体した年の表示名）を持たせて投げる。 */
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
 * 結果地物（末端地物）の、合体した年より新しい年の計画（`merge/result-series.ts`）。合わせた形を作れない時点があれば断る。
 * 新しい番号は、記録と提案にある番号を避けて決定的に採番する（確定の試し当てが何度呼ばれても同じ番号になる。
 * `materialize-over-time.ts` と同じ口）。
 */
function planResultSeries(
  root: DomainProject,
  snapshot: MergeProposal,
  created: LeafFeature,
  mergeVertices: readonly Vertex[],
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
  });
  return plan.kind === 'ok' ? plan : refuseLaterShape(root, plan, anchorTime, calendar);
}

/**
 * 結果地物（集約地物）の直轄領を 1 つにまとめる計画（`merge/result-direct-domain.ts`）。まとめなくてよければ undefined。
 * 作れない時点の断りと番号の採番は {@link planResultSeries} と同じ。
 */
function planResultDirectDomain(
  root: DomainProject,
  snapshot: MergeProposal,
  result: Feature,
  anchorTime: TimePoint,
  calendar: Calendar,
): Extract<MergeDirectDomainPlan, { readonly kind: 'ok' }> | undefined {
  let minted: ((prefix: string) => string) | undefined;
  const mint = (prefix: string): string =>
    (minted ??= deterministicMint(root, new Set(snapshot.createdIds.map(idToString))))(prefix);
  const plan = planMergeDirectDomain({
    histories: root.histories,
    endingIds: snapshot.deletedIds,
    propertySourceId: snapshot.propertySourceId,
    result,
    at: anchorTime,
    calendar,
    ids: () => ({ nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) }),
    nextFeatureId: () => asFeatureId(mint('f')),
  });
  return plan?.kind === 'refused' ? refuseLaterShape(root, plan, anchorTime, calendar) : plan;
}

/**
 * 主体の直轄領の、結果地物の下に居る間の記録を、計画の 1 つの直轄領に替えた記録。番号が続く直轄領は、残る記録
 * （合体した年より前と、時間的飛び地の後）と同じ歴史に入れる。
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
    entries.push(createAnchorEntry(withUniqueAnchorId(entries, anchorFor([feature], store, plan.id, start)), start, end));
  }
  const history: FeatureHistory = { featureId: plan.id, series: normalizeSeries(entries, calendar) };
  return index < 0 ? [...out, history] : out.map((h, i) => (i === index ? history : h));
}

/** 計画の時点ごとに結果地物 `created` の歴史の錨を作った系列（名前・色・所属は合体した年のまま。形だけが変わる）。 */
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
 * 集約地物に作り替えた結果地物と、その新しい直轄領の、**前の錨と中身が同じ歴史の錨** を前の錨につなぐ。結果地物の錨は
 * 主体の土地が変わる時点ごとにあるが、作り替えた後の土地の変化は直轄領の記録にあり、結果地物の中身（下位領域の並び）は
 * 変わらない。どちらもこの確定で新しく作る歴史なので、利用者が書いた錨は消えない（`before` に歴史のある
 * 地物には触らない）。純粋。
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
      if (joined) entries[entries.length - 1] = createAnchorEntry(last.anchor, last.start, entry.end);
      else entries.push(entry);
    });
    return entries.length === series.entries.length ? history : { featureId, series: { entries } };
  });
}

/**
 * Apply a merge (合体 / 結合) proposal to the project at the anchor time (FR-50 /
 * FR-94, 教訓 5.11 / 5.20 / 5.23). U30's {@link MergeProposal} carries the COMPLETE
 * after-state effective set (`nextFeatures` / `nextVertices`) plus the lifecycle ID
 * partitions the domain already computed:
 *   - `createdIds`: the new result feature (+ any new上位領域) — born here, get a
 *     fresh {@link FeatureHistory} starting at `anchorTime`: one entry, except that a
 *     末端地物 result also gets one entry per later time its shape changes
 *     ({@link planResultSeries});
 *   - `deletedIds`: the targets whose identity ended (folded into the result) — removed
 *     from their containing anchor snapshot at `anchorTime` (their own history dropped
 *     when emptied, 片落とし禁止);
 *   - `survivedTouchedIds`: features that continue but had references repointed (a
 *     reparented child / an existing parent's childIds) — rewritten in place at
 *     `anchorTime` with their after-state.
 *
 * Each created / survived feature's after-state is taken from `snapshot.nextFeatures`
 * (the single source of truth the proposal assembled, 教訓 5.29); the merge's new
 * vertices (`nextVertices`, non-empty for末端のみ結合 which re-mints the union boundary)
 * ride into every rewritten / created anchor so no reference dangles (教訓 5.31).
 *
 * Mirrors {@link applySplitProposal}'s temporal discipline: a past-edit UPDATES the
 * anchor that already starts at `anchorTime`, else INSERTS one inheriting the effective
 * state — earlier slots are untouched (FR-55). Pure: returns a NEW project.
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

  // 0. **結合で消える地物の後の年の錨**（B218。`merge/later-anchors.ts`）。結合で消える地物（`deletedIds`）は、
  // 結合した年から途切れずに続く記録の終わりまで（`fates` の `gone`）居なくなる。
  // 居なくなる区間は、ダイアログの一覧と同じ計画を確定の前の記録に当てて取る（教訓 5.26）。直す前は結合した年の
  // 錨からだけ外していたので、後の年の錨の年から、消えた地物が下位領域と一緒にまた現れていた。
  // **結ぶ対象を失って下位領域を全て失う上位領域**（`snapshot.emptiedIds`）と、消える地物の元の上位領域（B243）は、
  // 所属変更と同じく、下位領域が居ない間だけ居なくする（`affiliation/emptied-parents.ts`）。居ない区間は押す前の
  // 板の予告と同じ計画から取る。結果の地物は確定の年からずっと行き先の下に居る。
  // 結合の後も続く結ぶ対象（混在の結合の末端）が、後の年に、結合で消える地物だけを下位領域に持つ年も同じに居なくする
  // （それだけを下位領域に持つ上位領域も）。計画から外すのは、手順 1 が自分で区間を切る、結合で消える地物だけ。
  const createdSet = new Set<FeatureId>(snapshot.createdIds);
  let gainingId = afterById.get(snapshot.resultFeatureId)?.parentId;
  // 結果地物と、新しく作る上位領域のうち、いちばん上のもの（既にある上位領域 `gainingId` のすぐ下。手順 8）。
  let topCreatedId = snapshot.resultFeatureId;
  const walked = new Set<FeatureId>();
  while (gainingId !== undefined && createdSet.has(gainingId) && !walked.has(gainingId)) {
    walked.add(gainingId);
    topCreatedId = gainingId;
    gainingId = afterById.get(gainingId)?.parentId;
  }
  // 結ぶ対象が直轄領なら、存在しなかった年の記録は結果地物の下に現れないように先に切る。
  // 結合の後も続く結ぶ対象が解散の年の直轄領なら、その年の記録をふつうの地物にしてから書く（所属変更と同じ）。
  // 結果地物の置き場 `gainingId` が解散の年の直轄領のときも同じ。解かずに下位領域を持たせると、終わった上位領域を指す
  // 集約地物の記録になる。置き場がまた直轄領の記録で存在する年 `gainingReturnsAt` からは上位領域になれないので、
  // 結果地物（新しく作る上位領域があれば、そのいちばん上）は、その年から最上位で続ける（手順 3 の後）。
  const ending = new Set<FeatureId>(snapshot.deletedIds);
  const gainingReturnsAt =
    gainingId === undefined ? null : (dissolvedStayAt(current.histories, gainingId, anchorTime, calendar)?.stopsAt ?? null);
  const root = withHistories(current, releaseDissolvedAt(
    cutDormantRecordsOfMoved(current.histories, snapshot.targetIds, anchorTime, calendar),
    [...snapshot.targetIds.filter((id) => !ending.has(id)), ...(gainingId === undefined ? [] : [gainingId])], anchorTime, calendar,
  ));

  let histories: readonly FeatureHistory[] = root.histories;
  // 0b. **結合の後も続く結ぶ対象（混在の結合の末端）の後の年の錨も、上位領域を結果地物に変える**（所属変更の引き継ぎと
  // 同じ規則。`affiliation/parent-carry.ts`）。後の年の錨の所属が移る前のままなら結果地物へ書き換え、所属が本当に変わって
  // いる錨・時間的飛び地の後の錨で止める。引き継ぎは記録の始まりの年で相手を引き当てるので、区間を切る前に書く（所属変更の
  // 手順 0b と同じ順）。
  const later = planMergeLater(
    root.histories,
    snapshot.targetIds,
    snapshot.deletedIds,
    gainingId,
    anchorTime,
    calendar,
  );
  const emptiedParents = planMergeEmptiedParents(
    root.histories,
    snapshot.emptiedIds,
    snapshot.targetIds,
    snapshot.deletedIds,
    gainingId,
    anchorTime,
    calendar,
    later.leaving,
  );
  histories = applyParentCarry(histories, later.carryPlans, (id) => afterById.get(id)?.parentId, calendar);
  // 0c. **消える地物を上位領域に指す記録を、その地物が居なくなる区間の中だけ結果地物へ付け替える**（所有者の答え
  // 2026-12-11。B262・B77 の州 P。決まりは `merge/later-anchors.ts` の先頭）。区間の境で下位領域の錨を割り、区間の外は
  // 書かれたまま残す: 消える地物が先に終わっていた年は結合の前の記録のまま（上位領域が存在しない年は読む側で最上位と
  // 読む。B191）、消える地物が戻る年（時間的飛び地の後）は元の上位領域の下。結合した年より後に加わる
  // 下位領域も、その年から結果地物の下に入る。結合した年の下位領域の、確定の年の記録（ここで結合した年に割った錨）は、
  // 手順 2 が提案の姿で書き直す。
  for (const { fromId, during, childIds } of later.adoptions) {
    histories = repointParentWithin(histories, childIds, fromId, snapshot.resultFeatureId, [during], calendar);
  }

  // 1. 結合で消える地物を、居なくなる区間だけ自分の系列から切る（結果地物がそれを吸収する）。区間の外の錨
  // （時間的飛び地を挟んで後に戻る錨）は残る。
  histories = cutMergeEndingTargets(histories, later.fates, calendar);
  histories = cutEmptiedParents(histories, emptiedParents, anchorTime, calendar);

  // 2. Survived-but-touched features: rewrite each in place with its after-state
  // (parentId / childIds repointed by the proposal), carrying the merge's vertices.
  for (const survivedId of snapshot.survivedTouchedIds) {
    const after = afterById.get(survivedId);
    if (after === undefined) continue; // defensive: lifecycle set out of sync.
    histories = rewriteFeatureSnapshotAtTime(
      histories,
      survivedId,
      after,
      mergeVertices,
      anchorTime,
      calendar,
    );
  }

  // 2c. **結合で消える地物の直轄領は、その地物が居なくなる区間では一緒に無くす**（B345）。消える地物が結合した年より
  // 後の年に集約地物になって直轄領を持つと、その直轄領は結合した年の下位領域ではないので結果地物へ移さず（手順 0c）、
  // ここで切る。切らないと、上位領域の居ない直轄領として残る（読み込みの検査が言い、結果地物とも重なる）。結合した年に
  // 消える地物の直轄領だったものは、手順 0c の付け替えで居なくなる区間の間は結果地物を指すので切られない。
  // 居なくなる区間の外（時間的飛び地を挟んで戻る年）の直轄領は残る。
  histories = cutDirectDomainsOfMergeEndingTargets(root.histories, histories, later.fates, calendar);

  // 3. Created features (result feature + any new上位領域): a fresh history each, starting
  // at the anchor time (replacing defensively if the id exists).
  // **結果地物は、結合の主体のうち最も遅い終わりで終わる**（B77。`merge/result-period.ts`。確定の前の記録で、確定の
  // 年から途切れずに居続ける期間の終わりを数える）。新しく作る上位領域には終わりを書かない（結果地物が終わって下位領域を
  // 全て失えば、手順 7b でその年から自動で消える）。
  // **末端地物の結果地物は、主体のより新しい年の形の変化と終わりを引き継ぐ**（`merge/result-series.ts`）。その時点に続いて
  // いる主体の形を合わせた形で、歴史の錨を作る。計画は確定の前の記録から作る（主体の後の年の錨は手順 1 で切ってある）。
  // **集約地物の結果地物の直轄領は 1 つ**（所有者の答え 2026-12-24。`merge/result-direct-domain.ts`）。主体が末端地物へ戻って
  // いる年の土地もここに入る（同 2026-12-23。B358）。主体の直轄領は、手順 0c・2 で結果地物の下へ移っているか、手順 2c で
  // 切ってあるので、移った分をここで置き換える。
  const resultEnd = mergeResultEndAt(root.histories, snapshot.targetIds, anchorTime, calendar);
  // 頂点の番号の付け替え（結果地物の形・結果地物の直轄領の和が出したもの。古い順。手順 4・5 と書き置きで使う）。
  let laterRemaps: readonly MergeSeriesRemap[] = [];
  for (const createdId of snapshot.createdIds) {
    const created = afterById.get(createdId);
    if (created === undefined) continue;
    // The created feature gets a FRESH single-feature history, so its snapshot store
    // must carry ONLY the vertices this one feature cites — never the whole merge
    // store (`mergeVertices`), which also holds unrelated features' private vertices.
    // Dumping the full store here would seed the result history with an orphan COPY of
    // an unrelated feature N's vertex; a later move of N (updating N's own history) then
    // diverges from this stale copy, raising a spurious VertexCoordinateDivergence
    // (第7波 データ整合 HIGH). Pruning to the created feature's own refs keeps the
    // union-boundary / aggregate-child vertices it genuinely cites (単一真実源 剪定).
    const vertexStore = pruneVertexStore(createVertexStore(mergeVertices), [created]);
    const anchor = anchorFor([created], vertexStore, createdId, anchorTime);
    let series = singleAnchorSeries(anchor, anchorTime, createdId === snapshot.resultFeatureId ? resultEnd : null);
    if (createdId === snapshot.resultFeatureId && created.kind === FEATURE_KIND.Leaf) {
      const plan = planResultSeries(root, snapshot, created, mergeVertices, anchorTime, calendar);
      series = resultSeriesOf(created, plan, mergeVertices, anchorTime);
      laterRemaps = plan.remaps;
    }
    const newHistory: FeatureHistory = { featureId: createdId, series };
    const existing = histories.findIndex((h) => h.featureId === createdId);
    histories =
      existing >= 0
        ? histories.map((h, i) => (i === existing ? newHistory : h))
        : [...histories, newHistory];
    if (createdId === snapshot.resultFeatureId && created.kind === FEATURE_KIND.Aggregate) {
      const plan = planResultDirectDomain(root, snapshot, created, anchorTime, calendar);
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

  // 4. 共有頂点継続 (FR-95): 末端のみ結合は union 境界を NEW な
  // VertexId へ作り直す (piece-vertices.ts の buildPieceShape)。結合対象でも結果地物でもない NEIGHBOUR
  // が旧境界頂点 id を共有していた場合、その引用を新 id へ張り替えねば旧頂点が孤立し
  // NEIGHBOUR のリングがぶら下がり参照を抱える (次の移動/解決でシームが裂ける)。split 経路
  // (applySplitProposal の本ステップ, applyVertexRemapToHistories) と同型に、結合の
  // vertexRemap + 作り直した頂点 body を全 history の対象時刻アンカーへ適用する。集約系
  // (vertexRemap 空) では恒等 = 無操作、共有 NEIGHBOUR が無い末端結合でも no-op
  // (citesRemapped で素通り; 既存 merge テストが回帰しない)。純粋。
  // 5. **その年より後ろの錨へも付け替えを引き継ぐ**（GPT の再審査 2）。4 はその時点で効いている錨しか
  // 触らないので、隣が後ろに錨を持つと、そこで旧 id に戻って共有が切れていた。
  // より新しい時点に初めて同じ点に重なる主体の角は、その時点の和が付け替えを出す。4 と 5 を、その時点からも行う。
  const remaps: readonly MergeSeriesRemap[] = [
    { at: anchorTime, remap: snapshot.vertexRemap, vertices: mergeVertices },
    ...laterRemaps,
  ];
  for (const step of remaps) {
    histories = applyVertexRemapToHistories(histories, step.remap, step.vertices, step.at, calendar);
    histories = carryMergeRemapIntoLaterAnchors(histories, step, createdSet, calendar);
  }

  // 6. 結果の地物・新しい上位領域・時間的飛び地の後に戻る結合の主体・消える地物を指して残る記録は、指す上位領域が
  // その年に存在しなくても所属を外さない。その年は読む側で最上位と読み、上位領域が戻る年からまたその下位領域と読む
  // （B191。所有者の答え 2026-12-10「上位領域が存在しない年は、読む側で最上位と読む。錨は増やさない」）。
  // ただし、消える地物が**どの年にも残らない**（確定の年に始まった地物を結んだ）なら、それを指す記録は壊れた参照に
  // なる（読み込みの検査の dangling-parent。保存も止まる）。それは最後の掃除（`scrubReferencesToVanished`）が、
  // 確定の年の前後を問わず外す。

  // 7. **子の並びを、年ごとの実際の所属に揃える**（B160・B244 と同じ形）。
  // - 結果地物と新しく作る上位領域、結果地物の上位領域は、確定の年以後、全部の子を揃える。確定の年より前の
  //   一覧は書かれたまま残す（B359）。結果地物は主体のうち最も遅い終わりまで
  //   続く新しい系列なので、下位領域がそれより前に終わる・所属が変わる年からその下位領域を外す（B244）。
  // - 手順 0 で居ない区間を切った上位領域の、切った区間にその上位領域だったものは、**切った下位領域の出入りだけ**
  //   を揃える（居ない年の分を外し、戻る年の分を載せる）。切った上位領域自身の子の並びも、切った下位領域の分だけ。
  // - 結ぶ対象の元の上位領域（確定の年の所属）は、結ぶ対象の出入りだけを揃える。範囲は、結ぶ対象が元の上位領域の
  //   下に居なくなる区間（手順 0。結合で消える地物なら居なくなる区間。B243）と、確定の前に確定の年に効いていた元の
  //   上位領域の記録の範囲（手順 2 が書き換えた範囲。区間を切る前の記録から取る）を合わせたもの。範囲の中で後の記録
  //   から戻る年には載せ直す。
  // ほかの子は書かれたまま残す（全部の子を揃えると、確定と関係の無い前からの食い違いまで書き換える）。
  const resynced = new Set<FeatureId>();
  const createdAggregates = new Set<FeatureId>();
  for (const createdId of snapshot.createdIds) {
    const created = afterById.get(createdId);
    if (created?.kind === FEATURE_KIND.Aggregate) {
      resynced.add(createdId);
      createdAggregates.add(createdId);
    }
    if (created?.parentId !== undefined) resynced.add(created.parentId);
  }
  const partial = new Map<FeatureId, Map<FeatureId, readonly TimeInterval[] | null>>();
  // 結合で消える地物は、結合の後も居る年（時間的飛び地を挟んで戻る錨。計画の `returning`）だけ、ほかの
  // 上位領域と同じに揃える（居なくなる年の記録は手順 1 で切ってある）。結合の後も続く結ぶ対象（混在の結合の末端）は、
  // 後の年に集約地物になって、結合で消える地物を下位領域に持つことがあるので、ほかの上位領域と同じに揃える。
  const remainingOf = new Map<FeatureId, readonly TimeInterval[]>(
    later.fates.map((fate) => [fate.featureId, later.returning.get(fate.featureId) ?? []]),
  );
  const syncChild = (parentId: FeatureId, childId: FeatureId, within: readonly TimeInterval[] | null): void => {
    if (resynced.has(parentId)) return;
    let range = within;
    const remaining = remainingOf.get(parentId);
    if (remaining !== undefined) {
      range = within === null ? remaining : intersectIntervals(within, remaining, calendar);
      if (range.length === 0) return;
    }
    const children = partial.get(parentId) ?? new Map<FeatureId, readonly TimeInterval[] | null>();
    // 結合の後も続く結ぶ対象は、下位領域を全て失って切られる下位領域（全部の年を揃える）としても、結ぶ対象（元の上位領域の
    // 下に居なくなる区間を揃える）としても来る。範囲は合わせる。後から来た狭い範囲で置き換えると、切った年の一覧に残る。
    const known = children.get(childId);
    children.set(
      childId,
      range === null || known === null ? null : known === undefined ? range : mergeIntervals([...known, ...range], calendar),
    );
    partial.set(parentId, children);
  };
  for (const [parentId, children] of childrenToResyncAfterCut(root.histories, emptiedParents, calendar)) {
    for (const childId of children) syncChild(parentId, childId, null);
  }
  for (const targetId of snapshot.targetIds) {
    const oldParentId = featureRecordAtIn(root.histories, targetId, anchorTime, calendar)?.parentId;
    if (oldParentId === undefined) continue;
    // 手順 2 が書き換えた元の上位領域の記録の範囲（確定の前に確定の年に効いていた記録）と、結ぶ対象が居なくなる
    // 区間を合わせる（時間的飛び地の後に戻る結ぶ対象は、その範囲の中で戻る年に載せ直す）。
    const window = recordWindowAt(root.histories, oldParentId, anchorTime, calendar);
    const within = mergeIntervals(
      [...(later.leaving.get(targetId) ?? []), ...(window === undefined ? [] : [window])],
      calendar,
    );
    if (within.length > 0) syncChild(oldParentId, targetId, within);
  }
  // 結ぶ対象が、居なくなる区間の中の後の年の錨で指していた上位領域（3400 年に上位領域 Q の下へ入る郡 X）も、その区間の
  // 分だけ結ぶ対象の出入りを揃える（計画の起点と同じ `parentsWithin`）。
  for (const targetId of snapshot.targetIds) {
    const planned = later.leaving.get(targetId);
    if (planned === undefined) continue;
    for (const laterParentId of parentsWithin(root.histories, targetId, planned, calendar)) {
      if (!partial.get(laterParentId)?.has(targetId)) syncChild(laterParentId, targetId, planned);
    }
  }
  histories = syncChildIdsPartly(histories, resynced, partial, calendar, { notBefore: anchorTime });
  // 7b. **下位領域が 1 つも居なくなった年から、結果地物（と新しく作った上位領域）は自動で消える**（B244。所属変更で
  // 新しく作った上位領域と同じ `endEmptiedTails`。結果地物の上位領域も、それで空になればその年から消える）。
  // 後の年に消える地物の下へ加わる下位領域も結果地物の下へ移る（手順 0c）ので、途中の年だけ下位領域が 1 つも居ない
  // こともある（消える地物の下位領域が途中の年だけ全部終わる形）。その間は、存続期間の編集と
  // 同じ 1 本（`editFeatureInterval`）で切り、下位領域が加わる年に戻す（所有者の答え 2026-11-22「下位領域が戻る年に、
  // 消えた上位領域も戻す」と同じ向き）。それで下位領域が居なくなる上位領域の記録は切らない。
  const cutChildlessYears = (featureId: FeatureId, gaps: readonly TimeInterval[]): void => {
    if (gaps.length === 0) return;
    const cut = editFeatureInterval(
      histories,
      featureId,
      (series) => ({ ok: true, series: cutSeries(series, featureId, gaps, calendar) }),
      calendar,
      { avoidIds: collectRawIds(root) },
    );
    if (!cut.ok) {
      throw new Error(`U44: could not cut the childless years after the merge: ${idToString(featureId)}`);
    }
    histories = cut.histories;
  };
  if (createdAggregates.size > 0) {
    histories = endEmptiedTails(histories, createdAggregates, calendar, root.histories, createdSet).histories;
    for (const createdId of createdAggregates) {
      cutChildlessYears(createdId, emptyAggregateIntervals(histories, createdId, calendar));
    }
  }
  // 結合で消える地物が後の年に戻るはずでも、その年の下位領域が、一緒に結合して居なくなった地物だけだったなら戻らない
  // （国 R に、後の年に国 N が加わる記録があり、その前の年に R と N を結合した形）。結合の前から下位領域の居ない年には
  // 触らない。
  for (const [featureId, returning] of later.returning) {
    if (returning.length === 0) continue;
    const emptied = newlyEmptyAggregateIntervals(root.histories, histories, featureId, calendar);
    cutChildlessYears(featureId, intersectIntervals(emptied, returning, calendar));
  }

  // 7b'. **末端地物どうしの結合で、結果地物が後の年に下位領域を得るなら、その年から集約地物 ＋ 直轄領に作り替える**
  // （B262。手順 0c が、結合した年より後に消える地物の下へ加わる下位領域を結果地物の下へ移す）。置き場の作り替え
  // （手順 7c）と同じ 1 本 `materializeDestinationDirectDomain` を通す。結果地物は確定の年には末端地物なので、確定の年から
  // 後に始まる錨のうち下位領域を持つ末端の錨を作り替える。消える地物の直轄領は手順 2c で無くしてあるので、直轄領は結果地物の
  // 形から新しく作る（名前・色は結果地物から）。作り替えられなければ、置き場と同じく、その年と名前を入れた文で断る。
  // 置き場の作り替え（手順 7c）は置き場の下位領域の形を読むので、それより前に行う。
  // B301: 作り替え（手順 7b'・7c）が面積の検算で止まった時点で、置き場が結果地物の下にも入っていれば、
  // 形の検算だけでなく所属の輪が確実にある。輪の案内へ言い換える。別の時点の輪や、辺の途中に頂点が
  // あるなど原因の分かる形の断りは、もとの案内を保つ。
  const refuseCycleInsteadOfShape = (error: unknown, failedId: FeatureId): never => {
    if (
      gainingId !== undefined &&
      error instanceof AffiliationDirectDomainError &&
      error.featureId === failedId && error.stage === 'area-mismatch' && error.midEdge === undefined &&
      compareTime(error.at, anchorTime, calendar) >= 0 &&
      firstTimeUnder(histories, gainingId, topCreatedId, error.at, null, calendar, []) !== null
    ) {
      const cycleAt = firstTimeUnder(histories, gainingId, topCreatedId, anchorTime, null, calendar);
      refuseMergeParentCycle(histories, gainingId, afterById.get(gainingId), cycleAt ?? error.at, calendar);
    }
    throw error;
  };
  const resultAfter = afterById.get(snapshot.resultFeatureId);
  if (resultAfter?.kind === FEATURE_KIND.Leaf && later.adoptions.some((a) => a.childIds.length > 0)) {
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

  // 7c. **結果地物の置き場が形を持つ末端なら、所属変更と同じく集約地物 ＋ 直轄領に作り替える**（所属変更の確定と同じ 1 本
  // `materializeDestinationDirectDomain`。直轄領は、置き場が編集の前から持っていたものがあれば使い回す。B219。作れない年が
  // あれば、その年と名前を入れた文で断る）。直す前は、置き場が下位領域を持つ末端地物になり、開き直すと修復を聞かれた。
  // - 置き場が確定の年に末端なら（B249。所有者の答え 2026-12-10「所属変更フローと同じにする」）、結果地物（と新しく作る
  //   上位領域）を下位領域に持つ全部の錨を作り替える（所属変更の手順 3c と同じ）。
  // - 確定の年に集約地物でも、後の年に末端へ戻るなら（B250。進め役の決定 2026-12-10）、確定の年から後に始まる錨のうち
  //   下位領域を持つ末端の錨を作り替える（所属変更の「後の年に末端へ戻る行き先」と同じ）。結果地物は結合の主体のうち
  //   最も遅い終わりまで続く（手順 3。B77）ので、それより前に置き場が末端へ戻る年からも下位領域を持つ。
  // どちらも、結果地物の終わりが全部決まった **後** に行う。終わりは手順 3（結合の主体の終わり）と手順 7b（集約地物の結果地物
  // の下位領域が後の年に全部終わる年）で決まる。先に作り替えると、結果地物が終わった年から先の置き場が直轄領だけを下位領域
  // に持つ集約地物のまま残る（所属変更では、移す地物の終わりが作り替えの前から記録にあるので、置き場はその年から末端に戻る）。
  // 手順 7 は置き場を全部の年で揃えるが、末端のままの錨には触らない。
  // ダイアログの欄で付けた直轄領の名前は、置き場が確定の年に末端のときだけ渡す（欄はそのときだけ出る。所属変更の手順 3c と
  // 同じく、この作り替えが新しく書く直轄領の区間のうち確定の年から後のものに付く。B219）。
  // 新しく作る直轄領の名前・色は、所属変更と同じく区間ごとのその年の置き場から作り、名前は置き場の後の年の改名に
  // 付いて行く（B303。所有者の答え 2026-12-11。`promotion/direct-domain-follow.ts`）。ダイアログで付けた名前は守る。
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

  // 8. **置き場の上位領域が、確定の年かその後の年に結果地物の下へ入るなら確定しない**（B217。所有者の答え:
  // 輪になる置き場への確定を断る）。結果地物は確定の年から続く新しい系列なので、置き場がその後の年に結果地物の
  // 下位領域（またはその下）になる記録を持つと、その年に互いを上位領域にする輪ができる。確かめるのは確定した
  // 後の記録そのもの（結果地物へ移った下位領域の後の記録も、置き場が居なくなって所属を外した年も入っている）。
  // 新しく作る上位領域を挟むときは、そのいちばん上を見る（輪はかならずそこと置き場を通る）。判定は所属変更の
  // 引き継ぎを止める記録と同じ 1 本（`firstTimeUnder`。教訓 §5.44）。確定の年の輪は結合のダイアログの候補に
  // もともと出ないが、ダイアログを通らない呼び出しもここで止める。
  if (gainingId !== undefined) {
    const cycleAt = firstTimeUnder(histories, gainingId, topCreatedId, anchorTime, null, calendar);
    if (cycleAt !== null) {
      refuseMergeParentCycle(histories, gainingId, afterById.get(gainingId), cycleAt, calendar);
    }
  }

  // 9. **結果地物の下へ移った直轄領の名前・色を、結果地物に揃える**（B303 の残り）。合体した年に消える地物の
  // 直轄領だったものは印を持ったまま結果地物の下へ移る（手順 0c・2）が、名前・色は元の上位領域のまま残り、
  // 後の編集で揃える 1 本が通ったときに編集の効く年より前まで黙って揃っていた。直轄領を作る確定・右の欄の
  // 保存・存続期間の編集と同じ 1 本を、全部の付け替えと作り替えの後に当てる。編集の前の記録を渡すので、
  // 自動の塗り分けの色も元の上位領域の色のまま残らず結果地物の色に揃う。合体した年より前と、消える地物が
  // 戻る年の記録は元の上位領域を指したままなので触らない。利用者が付けた名前・直した色の印のある側は守る。
  histories = syncDirectDomainLooks(histories, [snapshot.resultFeatureId], root.histories, calendar);

  // 結合で後の年の下位領域も失い、以前から下位領域の居なかった錨だけが残る上位領域を片付ける（B381）。
  histories = dropVacatedAggregates(root.histories, histories, emptiedIdsOf(emptiedParents), calendar);
  // 空になってどの年からも消えた上位領域・結んで消えた地物を、ほかの年の記録が指して残らないようにする（B191-3a）。
  histories = scrubReferencesToVanished(root.histories, histories, calendar);
  // 作り直した角の番号の付け替えを、書き置きにも残す。残さないと、後の年に動かした角の書き置きが元の番号を指した
  // まま残り、結果地物をさらに結合する・その角へ吸着するときに、その年の動きを読めない（B461）。
  const renamed = remaps.reduce(
    (marked, step) =>
      withVertexRenameMarks(marked, mergeRenames(root, step, histories, calendar), step.at, calendar, histories),
    root,
  );
  return pruneSelectionRenames(withHistories(renamed, histories));
}

/**
 * 結合が作り直した角の番号の付け替えのうち、書き置きに残すもの（`vertexRemap` の旧→新）。次は残さない:
 * - 旧番号を、その年より後ろの錨がまだ引いている角（付け替えられずに残った記録の呼び名は旧番号のまま）。
 * - 同じ点の 2 つ以上の角を 1 つに畳み、それらの後の年の動きが揃っていない角（{@link vertexGroupsMovingTogether}）。
 *   書き置きを揃えると、どちらか一方の動きを追ってしまう。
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
  // 新しい番号 → そこへ寄る元の番号（新しい番号が元の頂点の使い回しなら、それ自身も入れる）。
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

/** どの段で所属の輪を見つけても、同じ置き場の名前と最初の時刻を案内する。確定の年に居る
 * 地物はその年の呼び方（名前が無ければ id）だけで呼び、輪になる年の名前へ進まない。
 * 確定の年に居なければ記録から引いて所有者が付けた名前を出す（B432・仮決定 74）。 */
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
 * 結合で消える地物を、行く末（`merge/later-anchors.ts`）の居なくなる区間だけ自分の系列から切る（区間の外の錨は残る）。
 * 地物の記録は自分の系列にある（記録の置き場は 1 通り。B58）。持ち主の載る錨が残らなければ（中身の無い錨だけが
 * 残る形も。`ownerless-history.ts`、B270）系列ごと落とす。純粋。
 */
function cutMergeEndingTargets(
  histories: readonly FeatureHistory[],
  fates: readonly MergeTargetFate[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId, gone } of fates) {
    const index = out.findIndex((h) => h.featureId === featureId);
    const own = index >= 0 ? out[index] : undefined;
    if (own === undefined) continue;
    const series = cutSeries(own.series, featureId, [gone], calendar);
    out =
      !seriesCarriesOwner(series, featureId)
        ? out.filter((_, i) => i !== index)
        : out.map((h, i) => (i === index ? { featureId, series } : h));
  }
  return out;
}

/**
 * 結合で消える地物の直轄領（自分の系列を持ち、消える地物を上位領域に指す印のある末端地物）を、消える地物の居なくなる
 * 区間（行き先 `fates` の `gone`）と、消える地物が集約地物でない年（直轄領の存在しない年）だけ無くす（手順 2c。B345）。純粋。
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
