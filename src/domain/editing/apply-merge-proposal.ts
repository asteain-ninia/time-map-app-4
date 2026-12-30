// 合体（結合。`MergeProposal`）の確定。結合で終わる地物の区間を切り、結果地物の歴史を作り、頂点の付け替え・上位領域の
// 後始末・結果地物と置き場の直轄領を扱う。
//
// 確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）・頂点の付け替え（`vertex-remap-snap.ts`）・上位領域の
// 後始末（`parent-settle.ts`）。純粋。

import { pruneSelectionRenames } from '../selection/selection-renames';
import { createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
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
import { collectRawIds, deterministicMint } from '../promotion/materialize-over-time';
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

// --- merge slice (U30 MergeProposal → fold targets into one result) ---------

/**
 * 結合の「共有頂点の付け替え」を、**その年 `at` より新しい年の歴史の錨**へ引き継ぐ（GPT の再審査 2）。`at` の
 * 時点の付け替え（{@link applyVertexRemapToHistories}）だけだと、隣接地物がより新しい年に歴史の錨（名前だけ
 * 変えたものなど）を持つとき、そこから隣接地物は旧 id に戻って結合後の国との共有が切れる（結合後の国の頂点を
 * 動かしても隣接地物が追従しない）。分割の手順 5 の (a) と同じく、歴史の錨ごとに座標が同じ id だけを付け替える。
 * その頂点を参照しない歴史の錨や座標が違う歴史の錨は変更せずに先へ進む（B144 とその審査の指摘 3。以前は何も付け
 * 替えなかった歴史の錨で履歴ごと打ち切っていた）。結合後の国そのもの（`skip`）は、同じ規則で付け替えた番号で
 * 書いてある（`merge/result-series.ts`）ため変更しない。結合元の国（`deletedIds`）も隣接地物と同じ付け替えを
 * 受ける（B290・B291）。存在しなくなる区間の歴史の錨は手順 1 で除いてあるため、ここで変更するのは区間の外に残る
 * 歴史の錨（時間的飛び地を挟んで戻るもの）と、ほかの系列のコピーに残る記録だけである。これを飛ばすと、戻った
 * 結合元の国は旧 id、隣接地物は新しい id を参照して同じ座標の別頂点となり、共有が切れる。付け替えは結果地物の
 * 終了時でも打ち切らない（分割の B278 と同じく、1 つの頂点は結合した年以降、どの年も同じ id で参照する。終了時で
 * 打ち切っても、その終了前に始まる隣接地物の歴史の錨は新しい id のまま終了先まで延びる一方、終了後に始まる
 * 隣接地物の歴史の錨は旧 id のまま残るため、戻る結合元の国をどちらに揃えても共有を保てない）。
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

/** 主体の土地を合わせた形を作れない時点での拒否。年と、主体の名前（合体した年の表示名）を持たせて投げる。 */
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
 * 結果地物（末端地物）の、合体した年より新しい年の計画（`merge/result-series.ts`）。結合した形を作れない時点があれば
 * 拒否する。新しい番号は、記録と提案にある番号を避けて決定的に採番する（確定の試行が何度呼ばれても同じ番号になる。
 * `materialize-over-time.ts` と同じ方式）。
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
 * 結果地物（集約地物）の直轄領を 1 つにまとめる計画（`merge/result-direct-domain.ts`）。まとめる必要がなければ
 * undefined を返す。作成できない場合の拒否処理と採番は {@link planResultSeries} と同じ。
 */
function planResultDirectDomain(
  root: DomainProject,
  snapshot: MergeProposal,
  result: Feature,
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
 * 主体の直轄領の、結果地物の下にある間の記録を、計画の 1 つの直轄領に替えた記録。番号が続く直轄領は、残る記録
 * （合体した年より古い年と、時間的飛び地のより新しい年）と同じ履歴に入れる。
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
 * 集約地物に作り替えた結果地物と、その新しい直轄領の、**前の錨と内容が同じ歴史の錨** を前の錨につなぐ。結果地物の
 * 歴史の錨は主体の土地が変わる時点ごとにあるが、作り替えた後の土地の変化は直轄領の記録にあり、結果地物の内容
 * （下位領域の並び）は変わらない。どちらもこの確定で新しく作る歴史なので、利用者が書いた歴史の錨は消えない（`before`
 * に歴史のある地物には触らない）。純粋関数。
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
 *     reparented child) — rewritten in place at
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
  // **下位領域を全て失う上位領域** の記録は、所属変更と同じく切らない。その年に存在しないことは読む側が決める
  // （`hierarchy/existence.ts`）。後の編集で下位領域がその年にまた居れば、上位領域もその年に存在する。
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
  // 0b・0c・1. 主体・その下位領域の記録を動かす。ダイアログの予告（`planMergeParentChanges`）と同じ処理。結合した年の
  // 下位領域と続く結ぶ対象の、確定の年の記録（ここで結合した年に分割した歴史の錨）は、手順 2 が提案の内容で書き直す。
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

  // 2. Survived-but-touched features: rewrite each in place with its after-state
  // (parentId repointed by the proposal), carrying the merge's vertices.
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

  // 2c. **結合で消える地物の直轄領は、その地物が存在しなくなる区間ではあわせて除く**（B345）。消える地物が結合した
  // 年より新しい年に集約地物となって直轄領を持つ場合、その直轄領は結合した年の下位領域ではないため結果地物へ移さず
  // （手順 0c）、ここで除く。除かないと、上位領域のない直轄領として残る（読み込み時の検査で検出され、結果地物とも
  // 重なる）。結合した年に消える地物の直轄領だったものは、手順 0c の付け替えによって存在しなくなる区間の間は
  // 結果地物を指すため除かれない。存在しなくなる区間の外（時間的飛び地を挟んで戻る年）の直轄領は残る。
  histories = cutDirectDomainsOfMergeEndingTargets(root.histories, histories, later.fates, calendar);
  // 結果地物と一緒に終わる直轄領のうち、結果地物の下へ移らないもの。終わったままの間の土地は、結果地物の直轄領が持つ。
  for (const { featureId, fromId, ended } of ending?.marked?.children ?? []) {
    histories = cutDirectDomainWithin(histories, featureId, fromId, [ended], calendar);
  }

  // 3. Created features (result feature + any new上位領域): a fresh history each, starting
  // at the anchor time (replacing defensively if the id exists).
  // **結果地物は、結合の主体のうち最も遅い終わりで終わる**（B77。末端地物は `merge/result-period.ts`、集約地物は
  // `merge/later-anchors.ts` の `mergeAggregateResultEndAt`。確定の前の記録で、確定の年から途切れずに居続ける期間の終わりを
  // 数える）。新しく作る上位領域には終わりを書かない。下位領域の居ない年に存在しないことは、読む側が決める。
  // **末端地物の結果地物は、主体のより新しい年の形の変化と終わりを引き継ぐ**（`merge/result-series.ts`）。その時点に続いて
  // いる主体の形を合わせた形で、歴史の錨を作る。計画は確定の前の記録から作る（主体の後の年の錨は手順 1 で切ってある）。
  // **集約地物の結果地物の直轄領は 1 つ**（所有者の答え 2026-12-24。`merge/result-direct-domain.ts`）。主体が末端地物へ戻って
  // いる年の土地もここに入る（同 2026-12-23。B358）。主体の直轄領は、手順 0c・2 で結果地物の下へ移っているか、手順 2c で
  // 切ってあるので、移った分をここで置き換える。
  // 頂点の番号の付け替え（結果地物の形・結果地物の直轄領の和が出したもの。古い順。手順 4・5 と書き置きで使う）。
  let laterRemaps: readonly MergeSeriesRemap[] = [];
  const returns = sourceReturnsUnder(root.histories, gainingId, snapshot.targetIds, anchorTime, calendar);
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

  // 7b. **末端地物どうしの結合で、結果地物が後の年に下位領域を得るなら、その年から集約地物 ＋ 直轄領に作り替える**
  // （B262。手順 0c が、結合した年より後に消える地物の下へ加わる下位領域を結果地物の下へ移す）。置き場の作り替え
  // （手順 7c）と同じ 1 本 `materializeDestinationDirectDomain` を通す。結果地物は確定の年には末端地物なので、確定の年から
  // 後に始まる錨のうち下位領域を持つ末端の錨を作り替える。消える地物の直轄領は手順 2c で無くしてあるので、直轄領は結果地物の
  // 形から新しく作る（名前・色は結果地物から）。作り替えられなければ、置き場と同じく、その年と名前を入れた文で断る。
  // 置き場の作り替え（手順 7c）は置き場の下位領域の形を読むので、それより前に行う。
  // B301: 作り替え（手順 7b・7c）が面積の検算で止まった時点で、置き場が結果地物の下にも入っていれば、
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
    // 主体の下位領域だった集約地物が存在しない年は、結果地物の下位領域に数えない（置き場と同じ。技術方針 §6.19）。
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
  //   上位領域）を下位領域に持つ、確定の年から後の錨を作り替える（所属変更の手順 3c と同じ）。
  // - 確定の年に集約地物でも、後の年に末端へ戻るなら（B250。進め役の決定 2026-12-10）、確定の年から後に始まる錨のうち
  //   下位領域を持つ末端の錨を作り替える（所属変更の「後の年に末端へ戻る行き先」と同じ）。結果地物は結合の主体のうち
  //   最も遅い終わりまで続く（手順 3。B77）ので、それより前に置き場が末端へ戻る年からも下位領域を持つ。
  // どちらも、結果地物（と新しく作る上位領域）が下位領域を失って存在しない年の置き場は、末端のまま残す（作り替えの 1 本が、
  // その年の記録を先に切る。技術方針 §6.19）。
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

  if (ending !== undefined) histories = endWrittenChildren(histories, ending, calendar);
  if (ending?.marked !== undefined) histories = markResultEndsWithChildren(histories, snapshot.resultFeatureId, ending.marked, calendar);

  // 9. **結果地物の下へ移った直轄領の名前・色を、結果地物に揃える**（B303 の残り）。合体した年に消える地物の
  // 直轄領だったものは印を持ったまま結果地物の下へ移る（手順 0c・2）が、名前・色は元の上位領域のまま残り、
  // 後の編集で揃える 1 本が通ったときに編集の効く年より前まで黙って揃っていた。直轄領を作る確定・右の欄の
  // 保存・存続期間の編集と同じ 1 本を、全部の付け替えと作り替えの後に当てる。編集の前の記録を渡すので、
  // 自動の塗り分けの色も元の上位領域の色のまま残らず結果地物の色に揃う。合体した年より前と、消える地物が
  // 戻る年の記録は元の上位領域を指したままなので触らない。利用者が付けた名前・直した色の印のある側は守る。
  histories = syncDirectDomainLooks(histories, [snapshot.resultFeatureId], root.histories, calendar);

  // 下位領域を失って、どの年にも存在しなくなった上位領域（その上も）は、記録ごと落とす（B381）。
  histories = dropParentsVacatedByMerge(root.histories, histories, snapshot.targetIds, calendar);
  // どの年からも消えた上位領域と、結合で消えた地物を、ほかの年の記録が参照したまま残らないようにする
  // （B191-3a）。
  histories = scrubReferencesToVanished(root.histories, histories, calendar);
  // 作り直した角の番号の付け替えを、書き置きにも残す。残さないと、より新しい年に動かした角の書き置きが元の番号を
  // 指したまま残り、結果地物をさらに結合するときやその角へ吸着するときに、その年の動きを読み取れない（B461）。
  const renamed = remaps.reduce(
    (marked, step) =>
      withVertexRenameMarks(marked, mergeRenames(root, step, histories, calendar), step.at, calendar, histories),
    root,
  );
  // 新しく作る上位領域は結合でできた地物ではないので、元を記録するのは結果地物だけ。
  return withOrigins(
    current,
    pruneSelectionRenames(withHistories(renamed, histories)),
    { kind: ORIGIN_KIND.Merge, featureIds: [snapshot.resultFeatureId], sourceIds: [...new Set(snapshot.targetIds)] },
    anchorTime,
    calendar,
  );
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

/**
 * どの段階で所属関係の循環を見つけても、同じ置き場の名前と最初の時刻を案内する。確定の年に存在する
 * 地物はその年の呼び方（名前が無ければ id）だけを使い、循環が生じる年の名前は使わない。確定の年に
 * 存在しなければ、記録から所有者が付けた名前を取得して表示する（B432・仮決定 74）。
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
 * 結合で消える地物の直轄領（自分の系列を持ち、消える地物を上位領域として指す印のある末端地物）を、消える地物が
 * 存在しなくなる区間（行き先 `fates` の `gone`）と、消える地物が集約地物でない年（直轄領の存在しない年）だけ削除する
 * （手順 2c。B345）。純粋関数。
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
