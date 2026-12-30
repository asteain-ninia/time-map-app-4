// 錨編集の確定。選んだ歴史の錨 1 つに、1 つ古い錨か 1 つ新しい錨の項目を写す（`anchor-edit.ts`）。
//
// **書き換えるのは、選んだ錨が効いている期間だけ**（所有者の原則 2026-12-24「触っていない錨に影響を与えてはいけない」）。
// 右サイドバーの保存は、直した値を、同じ値の続くより新しい錨へも引き継ぐ（`carry-forward.ts`）。錨編集は引き継がない。
// 1 つ古い錨の値を写したときに引き継ぐと、触っていないより新しい錨の値まで変わる。
//
// - 形: 写し元の輪と位置を入れ、隣と接する角は隣の頂点を使う。写した年より新しい年に、同じ頂点を引く隣の面情報が動くなら、
//   その年から一緒に動く（吸着した頂点と同じ決まり。選んだ錨の期間の途中なら、その年で錨が割れる）。
// - 上位領域: 所属変更の確定と同じ道を通す。引き継ぎだけを、選んだ錨の期間で止める。
// - 写した後に隣の錨と中身が同じになっても、錨は消さない（B580 の決定）。
//
// 純粋。

import { pointIconOf, pointSizeOf } from '../point-appearance';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, effectiveEnd, withUniqueAnchorId, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { splitSeriesAtTimes } from '../affiliation/series-intervals';
import { soleDirectDomainAt } from '../hierarchy/sole-direct-domain';
import { featuresWithDestination } from '../affiliation/candidates';
import { parentExisting, parentNone } from '../affiliation/decision';
import { editDissolvedAt } from '../affiliation/dissolved-direct-domain';
import { AFFILIATION_STATUS, buildAffiliationProposalForTargets } from '../affiliation/proposal';
import type { EditProposal } from '../consistency/types';
import {
  FEATURE_KIND,
  pruneVertexStore,
  referencedVertexIds,
  withAttributes,
  withColor,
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
import { collectRawIds } from '../promotion/materialize-over-time';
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

/** 錨編集の提案の中身。値は確定のときに記録から引く。提案の `anchorTime` は選んだ錨の開始。 */
export interface AnchorEditSnapshot {
  readonly anchorId: AnchorId;
  readonly choices: AnchorEditChoices;
  /** 上位領域をコピーして直轄領を新しく作るときの採番用時刻（同じ提案を再適用しても同じ番号にする）。 */
  readonly mintTime: number;
}

/**
 * 上位領域をコピーできないとき（その年に存在しない・下位領域の配下に入る・面情報の下位領域が無い）に投げるエラー。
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
      return withColor(feature, from.color);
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

/** 写し元の頂点の体を足し、もう引かない頂点の体を落とした錨の写し。 */
function snapshotWith(entry: AnchorEntry, feature: Feature, bodies: readonly Vertex[]): AnchorEntry['anchor']['snapshot'] {
  const features = entry.anchor.snapshot.features.map((f) => (f.id === feature.id ? feature : f));
  return createAnchorSnapshot(
    features,
    pruneVertexStore(createVertexStore([...entry.anchor.snapshot.vertices.byId.values(), ...bodies]), features),
  );
}

/**
 * 所属以外の項目を、`at` に始まる歴史の錨へ書き込む。書き込んだ歴史の錨は、隣の頂点の動きに追従する処理で
 * 分割されることがある。
 */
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
  const pieces = followReusedVertices(
    { entries: [createAnchorEntry(written, entry.start, end)] },
    featureId, joined, root.histories, root.snapMarks ?? [], at, calendar,
  ).entries;
  const rest = before.entries.filter((e) => e !== entry);
  const spliced = pieces.map((piece, i) => createAnchorEntry(
    i === 0 ? createAnchor(entry.anchor.id, piece.anchor.snapshot) : withUniqueAnchorId(rest, piece.anchor),
    piece.start,
    i === pieces.length - 1 ? entry.end : null,
  ));

  // 直轄領の名前・色をコピーしたなら、利用者が設定した値かどうかを、コピーした値と上位領域のその年の値から
  // 判定し直す。対象は選んだ歴史の錨だけとする（ほかの歴史の錨へ値と印を引き継がない）。
  const marked = markDirectDomainEdits(before, { entries: spliced }, featureId, root.histories, at, calendar, 'anchorCopy').entries;
  const series = { entries: [...before.entries.slice(0, index), ...marked, ...before.entries.slice(index + 1)] };
  const next = withSeries(root, featureId, series);
  if (choices.name === undefined && choices.color === undefined) return next;
  // 直轄領の名前・色は、上位領域のその年の名前・色に付いて行く（ほかの確定と同じ 1 本）。
  return withHistories(next, syncDirectDomainLooks(
    next.histories, [featureId, ...directDomainParentsIn(series, featureId)], root.histories, calendar,
  ));
}

/** 上位領域を写す。所属変更の確定と同じ道で、引き継ぎは `until`（次の錨の開始）で止める。 */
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
 * 錨編集を適用した記録。選んだ歴史の錨がもう存在しない、またはコピーする項目が残っていない場合は、
 * 受け取った記録をそのまま返す。選んだ地物のほかの歴史の錨は、確定前と同じまま残す。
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
    const times = sole.stopsAt === null ? [at] : [at, sole.stopsAt];
    const split = splitSeriesAtTimes(seriesOf(root, id)!, id, times, calendar);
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

/**
 * 選んだ地物の系列のうち、選んだ歴史の錨の期間外を確定前の歴史の錨のままにする。選んだ歴史の錨の番号と
 * 終端も保つ。
 */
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
  const kept = within.map((e, i) => createAnchorEntry(
    i === 0 ? createAnchor(target.anchor.id, e.anchor.snapshot) : withUniqueAnchorId(rest, e.anchor),
    e.start,
    i === within.length - 1 ? target.end : null,
  ));
  return withSeries(root, featureId, {
    entries: [...before.entries.slice(0, index), ...kept, ...before.entries.slice(index + 1)],
  });
}
