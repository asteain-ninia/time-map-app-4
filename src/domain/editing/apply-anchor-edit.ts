// 「錨編集」の確定。選んだ歴史の錨 1 つに、隣の錨の項目を写す（`anchor-edit.ts`）。
//
// 書き換えるのは、選んだ錨が効いている期間だけ。右サイドバーの保存（`carry-forward.ts`）と違い、
// より新しい錨へは引き継がない。1 つ古い錨の値を写して引き継ぐと、触っていない錨の値まで変わる。
//
// - 形: 隣と接する角は隣の頂点を使う。より新しい年に隣が動くなら、その年から一緒に動く。
//   期間の途中なら、その年で錨が分かれる。
// - 上位領域: 所属変更の確定と同じ処理を使い、引き継ぎだけを選んだ錨の期間で止める。
// - 写した後に隣の錨と中身が同じになっても、錨は消さない。

import { pointIconOf, pointSizeOf } from '../point-appearance';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, withUniqueAnchorId, copyAnchorEntry, withWriteMark, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { splitSeriesAt } from '../affiliation/series-intervals';
import { soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { featuresWithDestination } from '../affiliation/candidates';
import { parentExisting, parentNone } from '../affiliation/decision';
import { editDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { AFFILIATION_STATUS, buildAffiliationProposalForTargets } from '../affiliation/proposal';
import type { EditProposal } from '../consistency/types';
import {
  FEATURE_KIND,
  isAreaFeature,
  pruneVertexStore,
  referencedVertexIds,
  withAttributes,
  withColor,
  withColorValues,
  withDetailDocument,
  withKindLabel,
  withLeafShape,
  withLineVertexIds,
  withPointAppearance,
  withPointVertexId,
  withReferenceName,
  type Feature,
} from '../feature';
import { withName } from '../attributes';
import { existingSlice, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { createIdGeneratorState } from '../id-generator';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { DomainProject } from '../persistence/serialize';
import { directDomainParentsIn, markDirectDomainEdits, syncDirectDomainLooks } from '../promotion/direct-domain-follow';
import { collectRawIds } from '../project-ids';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { WorldCoordinate } from '../coordinate';
import { createVertexStore, getVertex, type Vertex } from '../vertex';

import {
  ANCHOR_EDIT_ITEM,
  anchorEditTable,
  effectiveAnchorEditChoices,
  type AnchorEditChoices,
  type AnchorEditItem,
  type AnchorEditRecord,
  type AnchorEditTable,
} from './anchor-edit';
import { withHistories } from './anchor-write';
import { withNeighbourVerticesOnSnappedEdges } from './apply-add-proposal';
import { applyAffiliationProposal, toAffiliationEditProposal, toAffiliationSnapshot } from './apply-affiliation-proposal';
import { copiedCornerTargets } from './extended-span-corners';
import { repointThroughRemap } from './vertex-repoint';
import { followReusedVertices } from './vertex-track-follow';

/** 錨編集の提案。値は確定のときに記録から引く。提案の `anchorTime` は、選んだ錨の開始。 */
export interface AnchorEditSnapshot {
  readonly anchorId: AnchorId;
  readonly choices: AnchorEditChoices;
  /** 直轄領を新しく作るときの採番に使う時刻。同じ提案を当て直しても同じ番号になる。 */
  readonly mintTime: number;
}

/**
 * 上位領域を写せないとき（その年に存在しない・下位領域の下に入る・面の下位領域が無い）の例外。
 * `message` は画面に表示する文。
 */
export class AnchorEditParentRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AnchorEditParentRefusedError';
  }
}

/** 形のほかの項目を 1 つ写した地物。所属は確定の道が別なので、ここでは写さない。 */
function withCopiedItem(feature: Feature, item: AnchorEditItem, from: Feature): Feature {
  switch (item) {
    case ANCHOR_EDIT_ITEM.Name:
      return withAttributes(feature, withName(feature.attributes, from.attributes.name));
    case ANCHOR_EDIT_ITEM.KindLabel:
      return withKindLabel(feature, from.kindLabel);
    case ANCHOR_EDIT_ITEM.ReferenceName:
      return withReferenceName(feature, from.referenceName);
    case ANCHOR_EDIT_ITEM.DetailDocument:
      return withDetailDocument(feature, from.detailDocument);
    case ANCHOR_EDIT_ITEM.Color:
      // 同じ種類の色なら参照も引き継ぐ。異なる種類なら写し先に無い欄を足したり消したりしない。
      return isAreaFeature(feature) === isAreaFeature(from) ? withColor(feature, from.color)
        : withColorValues(feature, from.color);
    case ANCHOR_EDIT_ITEM.PointIcon:
      return feature.kind === FEATURE_KIND.Point && from.kind === FEATURE_KIND.Point
        ? withPointAppearance(feature, pointIconOf(from), pointSizeOf(feature)) : feature;
    case ANCHOR_EDIT_ITEM.PointSize:
      return feature.kind === FEATURE_KIND.Point && from.kind === FEATURE_KIND.Point
        ? withPointAppearance(feature, pointIconOf(feature), pointSizeOf(from)) : feature;
    case ANCHOR_EDIT_ITEM.Shape:
      if (feature.kind === FEATURE_KIND.Leaf && from.kind === FEATURE_KIND.Leaf) return withLeafShape(feature, from.shape);
      if (feature.kind === FEATURE_KIND.Line && from.kind === FEATURE_KIND.Line) return withLineVertexIds(feature, from.vertexIds);
      if (feature.kind === FEATURE_KIND.Point && from.kind === FEATURE_KIND.Point) return withPointVertexId(feature, from.vertexId);
      return feature;
    case ANCHOR_EDIT_ITEM.Parent:
      return feature;
  }
}

function chosenSource(table: AnchorEditTable, choices: AnchorEditChoices, item: AnchorEditItem): AnchorEditRecord | undefined {
  const source = choices[item];
  return source === undefined ? undefined : table.sources[source];
}

function seriesOf(root: DomainProject, id: FeatureId): AnchorSeries | undefined {
  return root.histories.find((h) => h.featureId === id)?.series;
}

function withSeries(root: DomainProject, id: FeatureId, series: AnchorSeries): DomainProject {
  return withHistories(root, root.histories.map((h) => (h.featureId === id ? { featureId: id, series } : h)));
}

/** 写し元の頂点を足し、引かなくなった頂点を外した錨の記録。 */
function snapshotWith(entry: AnchorEntry, feature: Feature, bodies: readonly Vertex[]): AnchorEntry['anchor']['snapshot'] {
  const features = entry.anchor.snapshot.features.map((f) => (f.id === feature.id ? feature : f));
  return createAnchorSnapshot(
    features,
    pruneVertexStore(createVertexStore([...entry.anchor.snapshot.vertices.byId.values(), ...bodies]), features),
  );
}

/** 所属以外の項目を、`at` に始まる錨へ書く。隣の頂点の動きに追従すると、錨が分かれることがある。 */
function writeOwnItems(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  table: AnchorEditTable,
  choices: AnchorEditChoices,
  calendar: Calendar,
): DomainProject {
  const before = seriesOf(root, featureId);
  const index = before?.entries.findIndex((e) => compare(e.start, at, calendar) === 0) ?? -1;
  const entry = before?.entries[index];
  const own = entry?.anchor.snapshot.features.find((f) => f.id === featureId);
  if (before === undefined || entry === undefined || own === undefined) return root;

  let feature = own;
  for (const item of Object.keys(choices) as AnchorEditItem[]) {
    const source = chosenSource(table, choices, item);
    if (source !== undefined) feature = withCopiedItem(feature, item, source.feature);
  }
  let bodies: readonly Vertex[] = [];
  const shapeSource = chosenSource(table, choices, ANCHOR_EDIT_ITEM.Shape);
  const end = effectiveEnd(before.entries, index, calendar);
  if (shapeSource !== undefined) {
    const corners = copiedCornerTargets(root.histories, root.snapMarks ?? [], featureId, shapeSource.entry, at, end, calendar);
    feature = repointThroughRemap(feature, new Map([...corners].map(([from, to]) => [from, to.id])));
    const cited = referencedVertexIds(shapeSource.feature)
      .map((id) => corners.get(id) ?? getVertex(shapeSource.entry.anchor.snapshot.vertices, id))
      .filter((v): v is Vertex => v !== undefined);
    const others = root.histories.filter((h) => h.featureId !== featureId);
    ({ feature, vertices: bodies } = withNeighbourVerticesOnSnappedEdges(feature, cited, others, at, calendar));
  }
  const written = createAnchor(entry.anchor.id, snapshotWith(entry, feature, bodies));

  // 選んだ錨の期間だけを切り出して、隣の頂点の動きに付いて行かせる。
  const citedBefore = new Set(referencedVertexIds(own));
  const joined = new Map<VertexId, WorldCoordinate>(
    bodies.filter((v) => !citedBefore.has(v.id)).map((v) => [v.id, v.coordinate]),
  );
  // 選んだ錨は、ユーザーが編集した記録なので、歴史の錨にする。
  const pieces = followReusedVertices(
    { entries: [withWriteMark(copyAnchorEntry(entry, written, entry.start, end), 'userEdit')] },
    featureId, joined, root.histories, root.snapMarks ?? [], at, calendar,
  ).entries;
  const rest = before.entries.filter((e) => e !== entry);
  const spliced = pieces.map((piece, i) => copyAnchorEntry(
    piece,
    i === 0 ? createAnchor(entry.anchor.id, piece.anchor.snapshot) : withUniqueAnchorId(rest, piece.anchor),
    piece.start,
    i === pieces.length - 1 ? entry.end : null,
  ));

  // 直轄領の名前や色を写したなら、利用者が決めた値かどうかを、写した値と上位領域の値から決め直す。
  // 選んだ錨だけに当てる。
  const marked = markDirectDomainEdits(before, { entries: spliced }, featureId, root.histories, at, calendar, 'anchorCopy').entries;
  const series = { entries: [...before.entries.slice(0, index), ...marked, ...before.entries.slice(index + 1)] };
  const next = withSeries(root, featureId, series);
  if (choices.name === undefined && choices.color === undefined) return next;
  // 直轄領の名前・色は、上位領域のその年の名前・色に付いて行く（ほかの確定と同じ 1 本）。
  return withHistories(next, syncDirectDomainLooks(
    next.histories, [featureId, ...directDomainParentsIn(series, featureId)], root.histories, calendar,
  ));
}

/** 上位領域を写す。所属変更の確定と同じ処理を使い、`until`（次の錨の開始）で引き継ぎを止める。 */
function writeParent(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  until: TimePoint | null,
  parentId: FeatureId | undefined,
  mintTime: number,
  calendar: Calendar,
): DomainProject {
  const recorded = recordedSliceAt(root.histories, at, calendar);
  const existing = existingSlice(recorded);
  const built = buildAffiliationProposalForTargets(
    featuresWithDestination(existing.features, recorded.features, parentId),
    [featureId],
    parentId === undefined ? parentNone : parentExisting(parentId),
    {
      idState: createIdGeneratorState(),
      now: () => mintTime,
      reservedIds: collectRawIds(root),
      vertexStore: sliceVertexStore(existing),
    },
  );
  if (built.status === AFFILIATION_STATUS.Rejected) throw new AnchorEditParentRefusedError(built.message);
  const proposal = toAffiliationEditProposal(built.proposal, at);
  return applyAffiliationProposal(
    root,
    { ...proposal, snapshot: { ...toAffiliationSnapshot(built.proposal), onlyUntil: { until } } },
    calendar,
  );
}

/**
 * 錨編集を適用した記録。選んだ錨が無いか、写す項目が残っていなければ、そのまま返す。同じ
 * 地物のほかの錨は変えない。
 */
export function applyAnchorEdit(
  root: DomainProject,
  proposal: EditProposal<AnchorEditSnapshot>,
  calendar: Calendar,
): DomainProject {
  const { featureId, snapshot } = proposal;
  const before = seriesOf(root, featureId);
  const table = before === undefined ? undefined : anchorEditTable(before, featureId, snapshot.anchorId, { histories: root.histories, calendar });
  if (before === undefined || table === undefined) return root;
  const choices = effectiveAnchorEditChoices(table, snapshot.choices);
  if (Object.keys(choices).length === 0) return root;
  const index = before.entries.findIndex(e => e.anchor.id === snapshot.anchorId);
  const at = table.target.entry.start;
  const until = effectiveEnd(before.entries, index, calendar);

  const { shape, ...attributes } = choices;
  const sole = shape === undefined ? undefined : soleDirectDomainAt(root.histories, featureId, at, calendar);
  let next = root;
  if (sole && shape !== undefined) {
    // 直轄領の錨が国の錨をまたぐときだけ区切る。直轄領自身の次の錨も変更しない。
    const id = sole.domain.id;
    // 選んだ年の割り目は、ユーザーが形を写す記録。止まる年の割り目は、直轄領の記録を国の錨で区切るもの。
    const fromAt = splitSeriesAt(seriesOf(root, id)!, id, at, calendar, 'userEdit');
    const split = sole.stopsAt === null ? fromAt : splitSeriesAt(fromAt, id, sole.stopsAt, calendar, 'directDomainRecord');
    next = writeOwnItems(withSeries(root, id, split), id, at, table, { shape }, calendar);
  }
  next = editDissolvedAt(next, featureId, at, calendar, (r) =>
    writeOwnItems(r, featureId, at, table, sole ? attributes : choices, calendar));
  const parentSource = chosenSource(table, choices, ANCHOR_EDIT_ITEM.Parent);
  if (parentSource !== undefined) {
    next = writeParent(next, featureId, at, until, parentSource.feature.parentId, snapshot.mintTime, calendar);
  }
  return withOtherAnchorsKept(next, featureId, before, index, calendar);
}

/** 選んだ錨の期間の外を、確定の前の錨のままにする。選んだ錨の番号と終わりも保つ。 */
function withOtherAnchorsKept(
  root: DomainProject,
  featureId: FeatureId,
  before: AnchorSeries,
  index: number,
  calendar: Calendar,
): DomainProject {
  const after = seriesOf(root, featureId);
  if (after === undefined) return root;
  const target = before.entries[index]!;
  const until = effectiveEnd(before.entries, index, calendar);
  const rest = before.entries.filter((e) => e !== target);
  const within = after.entries.filter((e) =>
    compare(e.start, target.start, calendar) >= 0 && (until === null || compare(e.start, until, calendar) < 0));
  const kept = within.map((e, i) => copyAnchorEntry(
    e,
    i === 0 ? createAnchor(target.anchor.id, e.anchor.snapshot) : withUniqueAnchorId(rest, e.anchor),
    e.start,
    i === within.length - 1 ? target.end : null,
  ));
  return withSeries(root, featureId, {
    entries: [...before.entries.slice(0, index), ...kept, ...before.entries.slice(index + 1)],
  });
}
