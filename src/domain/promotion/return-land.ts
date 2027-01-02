// 下位領域が、古い年から上位領域の下に居なくなったら、その年の土地を上位領域へ返す。
// 前の年へ延びたときは、逆に直轄領から引く（{@link carveLandFromParents}）。
//
// 以下、上位領域を国、下位領域を州と書く。
//
// **どの年を見るか**
//   - 編集の前は州が国の下に居て、編集の後は居ない年のうち、州が編集の後に初めて国の下に居る年より
//     古い年だけ。開始年を新しい年へ動かすのは「その年には州を描かなかった」と書き直すことなので、
//     最初から新しい年に描いたのと同じ結果にする。終わりを早めたときは、州が無くなった
//     出来事なので、空いた所をそのまま残す。
//   - 州が編集の後に一度も国の下に居ないときは、州の土地が全部、国の外に残る年だけを扱う（所属を
//     移した歴史の錨の削除）。国が直轄領だけの国として残る記録には触らない。
//   - 集約地物の州は、記録があっても、その州が存在しない年は国の下に居ないと数える。
//     記録だけで数えると、連合も国も州も存在しない年ができる。国は下の段から 1 つずつ書き、
//     書くたびに数え直す。
//   - 編集の前から直轄領だけを持つ集約地物だった年と、国が解散していた年には触らない。
//
// **返す土地**
//   - 州とその配下で記録が無くなった末端の形のうち、国の、その年より古い 1 枚の面の記録（いちばん
//     新しいもの）の中にある所。国の外へはみ出していた所は、州を描かなければ国ではなかったので
//     返さない。ほかの地物として土地が残る所も返さない。
//
// **国の記録**
//   - 残る下位領域が直轄領だけなら、国を 1 枚の面に戻し、直轄領のその年の記録を落とす。
//     直轄領も無ければ、返した土地だけの 1 枚の面にする。返す土地も無ければ、国はその年に
//     存在しない。
//   - 1 枚の面の形は、直轄領と返した土地を合わせたもの。古い 1 枚の面と同じ土地なら、その記録の形を
//     使う。境の頂点は、その年に残る面に合わせる（`year-fitted-shape.ts`）。
//   - 国を 1 枚の面に戻した年は、国を指す集約地物の記録のうち、この編集で存在しなくなったものを
//     切る。残すと、データ整合性チェックが「1 枚の面が下位領域を持つ」と指摘する。
//   - 編集の前から存在しなかった集約地物の記録は、触っていない記録なので切らない。それが国を指して
//     残る年は、国を 1 枚の面に戻さない。
//   - ほかの下位領域が残る年は、国は集約地物のまま、直轄領を返した土地の分だけ広げる。
//     直轄領が無ければ、返した土地を直轄領にする。
//
// 書く記録は、編集の前後の記録の違いだけで決める。頂点は元の id を保ち、新しく生まれる角だけを
// 決定的に採番する。集合演算が失敗するか面積が合わない年は、その国を変えない。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, normalizeSeries, withUniqueAnchorId, createEntryFor, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import type { WriteReason } from '../anchor-write-reason';
import { withName } from '../attributes';
import type { WorldCoordinate } from '../coordinate';
import { recordInSeriesAt } from '../editing/containing-history';
import {
  commonOptionalOf,
  createLeafFeature,
  FEATURE_KIND,
  isDirectDomainLeaf,
  pruneVertexStore,
  isAreaFeature,
  type AreaFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, type Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, isWithin, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';

import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import {
  changedHistoryIds,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAtTimes,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/series-intervals';
import { withAncestors } from '../affiliation/vacated-aggregates';
import {
  aggregateRecordIntervals,
  directDomainReading,
  dissolvedIntervalsOf,
  existenceIndexOf,
  existenceIntervals,
  recordedChildrenAt,
  recordedChildrenWithin,
  type ExistenceIndex,
} from '../hierarchy/existence';
import { buildLandShape, defaultDirectDomainName, type BuiltDirectDomainShape } from './direct-domain';
import { shareDirectDomainCrossings } from './direct-domain-crossings';
import { syncDirectDomainLooks } from './direct-domain-follow';
import { directDomainToReuse, reusedDirectDomainRecordAt } from './materialize-over-time';
import { lazyMint } from '../project-ids';
import { ownRingsAround, ownRingsOf, priorRingsOf, ringsAt, ringsInOrder, type PriorRing, type RingsAt } from './ring-identity';
import {
  belongsOnOutline,
  citedElsewhere,
  citedVertices,
  fitShapeToYear,
  liesMidEdgeOfAny,
  shareNeighbourVertices,
  verticesOfShape,
  type CitedVertices,
  type RecordedShape,
  type YearRecords,
} from './year-fitted-shape';
import {
  EMPTY_LAND,
  isEmptyLand,
  landOfShape,
  mergeLand,
  sameLand,
  shapeKeepsLand,
  subtractLand,
  uniteLands,
  type Land,
} from './land';

export type HistoryIndex = ReadonlyMap<FeatureId, FeatureHistory>;

/** 持ち主ごとの系列。同じ持ち主の系列が 2 本ある壊れた記録では、最初の 1 本。 */
export function indexOf(histories: readonly FeatureHistory[]): HistoryIndex {
  const index = new Map<FeatureId, FeatureHistory>();
  for (const h of histories) if (!index.has(h.featureId)) index.set(h.featureId, h);
  return index;
}

/** `t` に効いている `id` の歴史の錨と、その中の `id` の記録。無ければ undefined。 */
export function recordAt(
  index: HistoryIndex,
  id: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const own = index.get(id);
  return own === undefined ? undefined : recordInSeriesAt(own.series, id, t, calendar);
}

/**
 * `t` の年に、記録 `feature` を上位領域の下にあると数えるか。集約地物は、その年に存在するときだけ
 * 数える。下位領域がすべて存在しない年にも、記録は上位領域を指したまま残るためである。
 */
function countsAsChildAt(existence: ExistenceIndex, feature: Feature, t: TimePoint): boolean {
  return feature.kind !== FEATURE_KIND.Aggregate || insideAny(t, existenceIntervals(existence, feature.id), existence.calendar);
}

/**
 * 地物 `id` の、直轄領でない記録が、上位領域ごとに指している区間。集約地物は、存在する年だけを
 * 数える（{@link countsAsChildAt}）。`existence` は、`history` を含む記録の存在の索引。
 */
function underIntervals(history: FeatureHistory | undefined, existence: ExistenceIndex): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const { calendar } = existence;
  const out = new Map<FeatureId, TimeInterval[]>();
  if (history === undefined) return out;
  const entries = history.series.entries;
  let exists: readonly TimeInterval[] | undefined;
  entries.forEach((entry, i) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
    if (self?.parentId === undefined || self.parentId === self.id || isDirectDomainLeaf(self)) return;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    const recorded: TimeInterval = { start: entry.start, end };
    const counted =
      self.kind === FEATURE_KIND.Aggregate
        ? intersectIntervals([recorded], (exists ??= existenceIntervals(existence, history.featureId)), calendar)
        : [recorded];
    if (counted.length === 0) return;
    const list = out.get(self.parentId) ?? [];
    list.push(...counted);
    out.set(self.parentId, list);
  });
  const merged = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, list] of out) merged.set(id, mergeIntervals(list, calendar));
  return merged;
}

/** 上位領域の下に居る年が変わった下位領域と、その区間。 */
interface FrontChange {
  readonly childId: FeatureId;
  readonly intervals: readonly TimeInterval[];
  /** 比べた先の記録で、一度もその上位領域の下に居ないか。 */
  readonly neverUnder: boolean;
}

/**
 * 地物 `owners` ごとに、`from` の記録では上位領域の下に居て、`to` の記録では居ない区間を、
 * 上位領域ごとに集める。`to` の記録で初めてその下に居る年より古い分だけ。`to` で一度もその下に
 * 居ない地物は、居た区間の全部を `neverUnder` の印を付けて集める。
 *
 * `from` を編集の前、`to` を後にすると居なくなった区間、逆にすると延びた区間になる。
 * `fromExistence`・`toExistence` は、それぞれの記録の存在の索引。
 */
function frontOnlyIn(
  from: HistoryIndex,
  to: HistoryIndex,
  owners: Iterable<FeatureId>,
  fromExistence: ExistenceIndex,
  toExistence: ExistenceIndex,
): ReadonlyMap<FeatureId, readonly FrontChange[]> {
  const { calendar } = toExistence;
  const out = new Map<FeatureId, FrontChange[]>();
  for (const childId of owners) {
    const there = underIntervals(from.get(childId), fromExistence);
    if (there.size === 0) continue;
    const here = underIntervals(to.get(childId), toExistence);
    for (const [parentId, intervals] of there) {
      const kept = here.get(parentId) ?? [];
      const firstKept = kept[0]?.start;
      const only = subtractIntervals(intervals, kept, calendar);
      const front = firstKept === undefined ? only : subtractIntervals(only, [{ start: firstKept, end: null }], calendar);
      if (front.length === 0) continue;
      const list = out.get(parentId) ?? [];
      list.push({ childId, intervals: front, neverUnder: firstKept === undefined });
      out.set(parentId, list);
    }
  }
  return out;
}

/**
 * 編集で入れ替わった系列の持ち主と、その上位領域（上へたどれるすべて）。集約地物は、自分の記録が
 * 変わらなくても、下位領域が存在する年が変わると、存在する年が変わる。
 */
function changedWithAncestors(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  existedBefore: ExistenceIndex,
  existence: ExistenceIndex,
): ReadonlySet<FeatureId> {
  return withAncestors(existence, withAncestors(existedBefore, changedHistoryIds(before, after)));
}

/** 土地の片（記録の形と、それを解いた土地）。 */
export interface LandPiece extends RecordedShape {
  readonly land: Land;
}

export function landPieceOf(feature: LeafFeature, store: VertexStore): LandPiece | undefined {
  const land = landOfShape(feature.shape, store);
  return land === undefined ? undefined : { shape: feature.shape, store, land };
}

/**
 * `t` の年の、`id` とその下にある末端地物の土地。`leafStays` が真を返す末端は含めない（編集の
 * 後も残っていて、土地が空いていないもの）。
 */
function landUnder(
  id: FeatureId,
  t: TimePoint,
  index: HistoryIndex,
  existence: ExistenceIndex,
  seen: Set<FeatureId>,
  out: LandPiece[],
  leafStays?: (id: FeatureId) => boolean,
): void {
  if (seen.has(id)) return;
  seen.add(id);
  const r = recordAt(index, id, t, existence.calendar);
  if (r === undefined) return;
  if (r.feature.kind === FEATURE_KIND.Aggregate) {
    // 同じ座標に別の頂点が 2 つあれば、先にたどった側の id が残る。
    for (const c of recordedChildrenAt(existence, id, t)) landUnder(c, t, index, existence, seen, out, leafStays);
    return;
  }
  if (r.feature.kind !== FEATURE_KIND.Leaf) return;
  if (leafStays?.(id) === true) return;
  const piece = landPieceOf(r.feature, r.entry.anchor.snapshot.vertices);
  if (piece !== undefined) out.push(piece);
}

/** `parentId` の、`t` より古い年に始まる、いちばん新しい末端地物の記録。 */
function latestLeafBefore(
  index: HistoryIndex,
  parentId: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): (RecordedShape & { readonly feature: LeafFeature }) | undefined {
  const entries = index.get(parentId)?.series.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]!;
    if (compare(e.start, t, calendar) >= 0) continue;
    const self = e.anchor.snapshot.features.find((f) => f.id === parentId);
    if (self?.kind !== FEATURE_KIND.Leaf) continue;
    return { shape: self.shape, store: e.anchor.snapshot.vertices, feature: self };
  }
  return undefined;
}

/** 1 つの年の区間で書く記録。 */
export type SpanPlan =
  | {
      readonly kind: 'leaf';
      readonly span: TimeInterval;
      /** 落とす直轄領。州が全域を覆っていて直轄領が無い年は無い。 */
      readonly directDomainId?: FeatureId;
      /** その年に上位領域の記録が無いときに差し込む、1 枚の面の記録。 */
      readonly insertFeature?: LeafFeature;
      readonly shape: Shape;
      readonly vertices: readonly Vertex[];
    }
  | {
      /** 直轄領の形を書き換える（返した土地で広げる・広がってきた下位領域の部分を差し引く）。 */
      readonly kind: 'widen';
      readonly span: TimeInterval;
      readonly directDomainId: FeatureId;
      /** その年に直轄領の記録が無いとき、差し込む直轄領の記録そのもの。記録がある年には設定しない。 */
      readonly insertFeature?: LeafFeature;
      readonly shape: Shape;
      readonly vertices: readonly Vertex[];
    }
  | {
      /**
       * 直轄領の記録を落とす（延びてきた下位領域が直轄領を覆い尽くす場合）。
       * 上位領域は集約地物のまま。
       */
      readonly kind: 'drop';
      readonly span: TimeInterval;
      readonly directDomainId: FeatureId;
    };

/** 区間 `[a, b)` の中にある、系列の錨の始まりと効く終わり。 */
function boundariesWithin(series: AnchorSeries | undefined, span: TimeInterval, calendar: Calendar, out: TimePoint[]): void {
  if (series === undefined) return;
  series.entries.forEach((entry, i) => {
    for (const t of [entry.start, effectiveEnd(series.entries, i, calendar)]) {
      if (t === null) continue;
      if (compare(t, span.start, calendar) <= 0) continue;
      if (span.end !== null && compare(t, span.end, calendar) >= 0) continue;
      out.push(t);
    }
  });
}

/** `roots` と、区間 `span` のどこかでその下に居た地物。所属の輪でも止まる。 */
function descendantsWithin(roots: readonly FeatureId[], span: TimeInterval, existence: ExistenceIndex): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    for (const c of childrenBundledWithin(id, span, existence)) stack.push(c);
  }
  return out;
}

/**
 * 区間 `span` のうち `parentId` が集約地物である年のどこかで、`parentId` を上位領域に指定している
 * 地物。
 */
function childrenBundledWithin(parentId: FeatureId, span: TimeInterval, existence: ExistenceIndex): readonly FeatureId[] {
  const asAggregate = intersectIntervals(aggregateRecordIntervals(existence, parentId), [span], existence.calendar);
  return asAggregate.length === 0 ? [] : recordedChildrenWithin(existence, parentId, asAggregate);
}

/** 区間を `times` で割った片（古い順）。 */
function piecesOf(span: TimeInterval, times: readonly TimePoint[], calendar: Calendar): TimeInterval[] {
  const cuts = sortUniqueTimes(times, calendar);
  const out: TimeInterval[] = [];
  let start = span.start;
  for (const t of cuts) {
    out.push({ start, end: t });
    start = t;
  }
  out.push({ start, end: span.end });
  return out;
}

/**
 * `t` の年に `parentId` の下に属する地物を、直轄領とそれ以外に分ける。`parentId` がその年に
 * 集約地物でなければ undefined。
 */
function kidsAt(
  index: HistoryIndex,
  parentId: FeatureId,
  t: TimePoint,
  existence: ExistenceIndex,
): { readonly directDomains: readonly FeatureId[]; readonly others: readonly FeatureId[] } | undefined {
  if (recordAt(index, parentId, t, existence.calendar)?.feature.kind !== FEATURE_KIND.Aggregate) return undefined;
  return pointingAt(index, parentId, t, existence);
}

/**
 * `t` の年に `parentId` を指す集約地物の記録のうち、編集の前にも後にも存在しないものがあるか。
 * あれば、その年の `parentId` を 1 枚の面に戻さない。`existedBefore` と `existence` は、
 * 編集の前と後の記録の存在の索引。
 */
function untouchedAggregatePointsAt(
  index: HistoryIndex,
  parentId: FeatureId,
  t: TimePoint,
  existedBefore: ExistenceIndex,
  existence: ExistenceIndex,
): boolean {
  const { calendar } = existence;
  for (const id of index.keys()) {
    if (id === parentId) continue;
    const r = recordAt(index, id, t, calendar);
    if (r?.feature.kind !== FEATURE_KIND.Aggregate || r.feature.parentId !== parentId) continue;
    if (insideAny(t, existenceIntervals(existence, id), calendar)) continue;
    if (!insideAny(t, existenceIntervals(existedBefore, id), calendar)) return true;
  }
  return false;
}

/** 区間 `span` のどこかで `parentId` を指す、集約地物の記録を持つ地物。 */
function aggregatesPointingWithin(index: HistoryIndex, parentId: FeatureId, span: TimeInterval, calendar: Calendar): FeatureId[] {
  const out: FeatureId[] = [];
  for (const [id, { series }] of index) {
    if (id === parentId) continue;
    const points = series.entries.some((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      return self?.kind === FEATURE_KIND.Aggregate && self.parentId === parentId &&
        intervalsOverlap(entry.start, effectiveEnd(series.entries, i, calendar), span.start, span.end, calendar);
    });
    if (points) out.push(id);
  }
  return out;
}

/** 上位領域のただ 1 つの直轄領の、`t` の年の記録と土地。 */
interface DirectDomainRecord extends LandPiece {
  readonly id: FeatureId;
}

/** `directDomains` がちょうど 1 つで、`t` の年の形を計算できるなら、その記録。 */
function soleDirectDomainAt(
  index: HistoryIndex,
  directDomains: readonly FeatureId[],
  t: TimePoint,
  calendar: Calendar,
): DirectDomainRecord | undefined {
  const id = directDomains[0];
  if (id === undefined || directDomains.length !== 1) return undefined;
  const r = recordAt(index, id, t, calendar);
  const piece = r?.feature.kind === FEATURE_KIND.Leaf ? landPieceOf(r.feature, r.entry.anchor.snapshot.vertices) : undefined;
  return piece === undefined ? undefined : { id, ...piece };
}

/**
 * `t` の年に `parentId` を指す記録を、直轄領とそれ以外に分ける。`parentId` の記録が無い年も
 * 返す。その年に存在しない集約地物は含めない。
 */
function pointingAt(
  index: HistoryIndex,
  parentId: FeatureId,
  t: TimePoint,
  existence: ExistenceIndex,
): { readonly directDomains: readonly FeatureId[]; readonly others: readonly FeatureId[] } {
  const directDomains: FeatureId[] = [];
  const others: FeatureId[] = [];
  for (const id of recordedChildrenAt(existence, parentId, t)) {
    const r = id === parentId ? undefined : recordAt(index, id, t, existence.calendar);
    if (r?.feature.parentId !== parentId || !countsAsChildAt(existence, r.feature, t)) continue;
    (isDirectDomainLeaf(r.feature) ? directDomains : others).push(id);
  }
  return { directDomains, others };
}

/** 直轄領の記録が無い年に足す直轄領。 */
export interface AbsentDirectDomain {
  /** その id（上位領域がほかの年に持つ直轄領。無ければ新しく採番する）。 */
  readonly id: () => FeatureId;
  /** {@link id} を引いたか（記録を足したか）。 */
  readonly taken: () => boolean;
  /** `t` の年に足す記録。`parent` は、その年の上位領域の記録。 */
  readonly featureAt: (parent: AreaFeature, shape: Shape, t: TimePoint) => LeafFeature;
}

/** 上位領域 `parentId` に足す直轄領。名前・色などは、使い回す直轄領か、その年の上位領域から取る。 */
export function absentDirectDomainOf(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  mint: (prefix: string) => string,
  calendar: Calendar,
): AbsentDirectDomain {
  const reused = directDomainToReuse(histories, parentId, new Set());
  let own = reused?.featureId;
  let taken = false;
  const id = (): FeatureId => {
    taken = true;
    return (own ??= asFeatureId(mint('f')));
  };
  return {
    id,
    taken: () => taken,
    featureAt: (parent, shape, t) => {
      const template = reused === undefined ? undefined : reusedDirectDomainRecordAt(reused, parentId, t, calendar);
      if (template !== undefined) return { ...template, shape };
      const attributes = withName(parent.attributes, defaultDirectDomainName(parent.attributes.name));
      return createLeafFeature(id(), attributes, parent.color, shape, { parentId, directDomain: true });
    },
  };
}

/** 記録の無い直轄領（土地を持たない）。 */
export const NO_DIRECT_DOMAIN: LandPiece = { shape: createShape([]), store: createVertexStore([]), land: EMPTY_LAND };

/** 上位領域 `parentId` の 1 つの区間で書く記録を決める。書かなければ undefined。 */
function planSpan(
  parentId: FeatureId,
  span: TimeInterval,
  losses: readonly FrontChange[],
  before: HistoryIndex,
  after: HistoryIndex,
  existedBefore: ExistenceIndex,
  existence: ExistenceIndex,
  neighbourIds: ReadonlySet<FeatureId>,
  minted: MintedVertices,
  absentDirectDomain: AbsentDirectDomain,
): SpanPlan | undefined {
  const { calendar } = existence;
  const t = span.start;
  // 上位領域が解散していた年は扱わない。扱うと、ふつうの最上位の地物になった、元の直轄領の記録を
  // 消してしまう。
  if (insideAny(t, dissolvedIntervalsOf(existedBefore, parentId), calendar)) return undefined;
  const now = kidsAt(after, parentId, t, existence);
  // 編集の前から直轄領だけを持つ集約地物だった年には触らない。
  if (kidsAt(before, parentId, t, existedBefore)?.others.length === 0) return undefined;
  const others = now?.others ?? [];
  // 空いた土地（この年に P の下から居なくなった下位領域の分）。
  const freed: LandPiece[] = [];
  const seen = new Set<FeatureId>();
  let onlyNeverUnder = true;
  for (const loss of losses) {
    const interval = loss.intervals.find((iv) => isWithin(t, iv.start, iv.end, calendar));
    if (interval === undefined) continue;
    const known = freed.length;
    // 末端地物は、直轄領のほかは、記録があれば存在する。
    landUnder(loss.childId, t, before, existedBefore, seen, freed, (id) =>
      recordAt(after, id, t, calendar) !== undefined && !insideAny(t, directDomainReading(existence, id).absent, calendar));
    if (!loss.neverUnder) {
      onlyNeverUnder = false;
      continue;
    }
    if (freed.length > known) return undefined;
    if (interval.end !== null && kidsAt(before, parentId, interval.end, existedBefore)?.others.length === 0) return undefined;
  }
  // 返す土地が無く、直轄領もその年に上位領域の下になければ、元の土地は外にある。1 枚の面に戻すと
  // 重なる。
  if (onlyNeverUnder && now?.directDomains.length !== 1) return undefined;
  let recordedDomain = soleDirectDomainAt(after, now?.directDomains ?? [], t, calendar);
  // 直轄領が無く、ほかの下位領域が残る年は、返す土地を新しい直轄領にする。
  const insertsDomain = now?.directDomains.length === 0 && others.length > 0;
  // 直轄領もほかの下位領域も無い年は、国を 1 枚の面に戻す。戻さないと、国も州も存在しない年になる。
  const restoresLeaf = recordedDomain === undefined && !insertsDomain;
  if (restoresLeaf) {
    // 直轄領が 2 つある年は今のまま触らない。
    if ((now?.directDomains.length ?? 0) !== 0) return undefined;
    if (untouchedAggregatePointsAt(after, parentId, t, existedBefore, existence)) return undefined;
    // 上位領域の記録が無い年に、それを指す直轄領の記録だけが残るなら、その土地を 1 枚の面に
    // 合わせて、記録は落とす。残すと、後で上位領域をその年へ延ばしたときに、州の所が空く。ほかの
    // 下位領域が残る年は、`affiliation/leaf-parent-settle.ts` が扱う。
    const pointing = now === undefined ? pointingAt(after, parentId, t, existence) : undefined;
    if (pointing !== undefined && (pointing.others.length > 0 || pointing.directDomains.length > 1)) return undefined;
    if (pointing?.directDomains.length === 1) {
      recordedDomain = soleDirectDomainAt(after, pointing.directDomains, t, calendar);
      if (recordedDomain === undefined) return undefined;
    }
  }
  const directDomain = recordedDomain ?? NO_DIRECT_DOMAIN;
  const { land: ddLand } = directDomain;
  const year: YearRecords = {
    directDomain: citedVertices([directDomain]),
    neighbours: citedVertices(recordedShapesAt(neighbourIds, recordedDomain?.id, t, after, calendar)),
    leaving: citedVertices(freed),
  };
  // 基準は、存在しなくなった区間の始まりより古い 1 枚の面を、この年の頂点に合わせたもの。
  const lossStart = lossStartOf(losses, t, calendar);
  const recorded = lossStart === undefined ? undefined : latestLeafBefore(after, parentId, lossStart, calendar);
  const base = recorded === undefined ? undefined : fitShapeToYear(recorded, year, minted.at);
  const baseLand = base === undefined ? undefined : landOfShape(base.shape, base.store);
  if (base !== undefined && baseLand === undefined) return undefined;
  if (restoresLeaf && base === undefined) return recordedDomain === undefined ? undefined : { kind: 'drop', span, directDomainId: recordedDomain.id };
  let freedLand = EMPTY_LAND;
  if (base !== undefined) {
    const united = uniteLands(freed.map((p) => p.land), recordedDomain === undefined ? baseLand! : ddLand);
    if (united === undefined) return undefined;
    freedLand = united;
  }
  // 空いた土地のうち、残るほかの下位領域が占める所は返さない。
  const occupied: LandPiece[] = [];
  if (!isEmptyLand(freedLand) && others.length > 0) {
    const seenOthers = new Set<FeatureId>();
    for (const o of others) landUnder(o, t, after, existence, seenOthers, occupied);
    for (const piece of occupied) {
      const rest = subtractLand(freedLand, piece.land, []);
      if (rest.kind === 'rejected') return undefined;
      freedLand = rest.kind === 'empty' ? EMPTY_LAND : rest.land;
      if (isEmptyLand(freedLand)) break;
    }
  }
  const returning = !isEmptyLand(freedLand);
  const toLeaf = others.length === 0 && !untouchedAggregatePointsAt(after, parentId, t, existedBefore, existence);
  if (!returning && (!toLeaf || recordedDomain === undefined)) return undefined;

  const ddVertices = [...year.directDomain.byId.values()];
  const baseVertices = base === undefined ? [] : verticesOfShape(base);
  let land = ddLand;
  if (returning) {
    // 集合演算が消しても、辺へ戻す頂点。
    const kept = [
      ...baseVertices.filter((v) => base?.created.has(v.id) !== true),
      ...[...ddVertices, ...year.neighbours.byId.values()].filter((v) => belongsOnOutline(v, year)),
    ];
    const merged = mergeLand(ddLand, freedLand, baseLand, kept.map((v): WorldCoordinate => v.coordinate));
    if (merged.kind !== 'ok') return undefined;
    land = merged.land;
  }
  // 返す土地が無いか、丸めでできた細い片だけなら、何も書かない。
  if (recordedDomain === undefined && sameLand(land, EMPTY_LAND)) return undefined;
  const leafOf = ({ shape, store }: RecordedShape): SpanPlan => {
    const plan = { kind: 'leaf' as const, span, ...(recordedDomain === undefined ? {} : { directDomainId: recordedDomain.id }), shape, vertices: verticesOfShape({ shape, store }) };
    if (now !== undefined || recorded === undefined) return plan;
    // 国の記録がその年に無ければ、記録を差し込む。名前・色などは、編集の前のその年の記録から
    // 引き継ぐ。
    const held = recordAt(before, parentId, t, calendar)?.feature;
    const self = held !== undefined && isAreaFeature(held) ? held : recorded.feature;
    return { ...plan, insertFeature: createLeafFeature(parentId, self.attributes, self.color, shape, commonOptionalOf(self)) };
  };
  if (toLeaf) {
    // 基準の 1 枚の面と同じ土地なら、その形を使う。
    if (base !== undefined && baseLand !== undefined && sameLand(land, baseLand)) return leafOf(base);
    if (!returning) return leafOf(directDomain);
  }
  // 使い回す頂点。基準の 1 枚の面の頂点を優先し、国の元の角と隣との共有を保つ。
  const reuse = [
    ...baseVertices,
    ...ddVertices,
    ...[...year.leaving.byId.values()].filter((v) => !citedElsewhere(year.neighbours, v)),
    // 返す土地から残る州を引いた結果、その角が現れることがある。採番より先にその体を使う。
    ...occupied.flatMap(verticesOfShape).filter((v) => !citedElsewhere(year.neighbours, v)),
  ];
  const ownerId = toLeaf ? parentId : (recordedDomain?.id ?? absentDirectDomain.id());
  const built = minted.build(land, reuse, { ownerId, at: t, directDomain: { ...directDomain, id: recordedDomain?.id ?? ownerId }, index: after, calendar });
  if (built === undefined || !shapeKeepsLand(built, land)) return undefined;
  const shared = shareNeighbourVertices(
    { shape: built.shape, store: createVertexStore(built.vertices) },
    year.neighbours,
    directDomain,
    minted.at,
  );
  if (toLeaf) return leafOf(shared);
  const parent = recordedDomain === undefined ? recordAt(after, parentId, t, calendar)?.feature : undefined;
  return { kind: 'widen', span, directDomainId: ownerId, shape: shared.shape, vertices: verticesOfShape(shared), ...(parent === undefined || !isAreaFeature(parent) ? {} : { insertFeature: absentDirectDomain.featureAt(parent, shared.shape, t) }) };
}

/** `t` を含む、存在しなくなった連続区間（下位領域ごとの区間をつないだもの）の始まり。 */
function lossStartOf(losses: readonly FrontChange[], t: TimePoint, calendar: Calendar): TimePoint | undefined {
  return mergeIntervals(
    losses.flatMap((l) => l.intervals),
    calendar,
  ).find((iv) => isWithin(t, iv.start, iv.end, calendar))?.start;
}

/** `ids` のうち `except` でないものの、`t` に効いている末端地物の記録。 */
function recordedShapesAt(
  ids: ReadonlySet<FeatureId>,
  except: FeatureId | undefined,
  t: TimePoint,
  index: HistoryIndex,
  calendar: Calendar,
): RecordedShape[] {
  return [...ids].flatMap((id) => {
    const r = id === except ? undefined : recordAt(index, id, t, calendar);
    return r?.feature.kind === FEATURE_KIND.Leaf ? [{ shape: r.feature.shape, store: r.entry.anchor.snapshot.vertices }] : [];
  });
}

/** 区間 `span` で `vertexIds` のどれかを使う末端地物（`parentId` を除く）。 */
function leavesCitingWithin(
  vertexIds: ReadonlySet<VertexId>,
  span: TimeInterval,
  parentId: FeatureId,
  index: HistoryIndex,
  calendar: Calendar,
): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const [id, history] of index) {
    if (id === parentId) continue;
    const entries = history.series.entries;
    const cites = entries.some((entry, i) => {
      if (!intervalsOverlap(entry.start, effectiveEnd(entries, i, calendar), span.start, span.end, calendar)) return false;
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      return self?.kind === FEATURE_KIND.Leaf && self.shape.rings.some((r) => r.vertexIds.some((v) => vertexIds.has(v)));
    });
    if (cites) out.add(id);
  }
  return out;
}

/** 地物 `id` の、区間 `span` に重なる末端の記録が使う頂点を `out` に足す。 */
function addCitedIds(index: HistoryIndex, id: FeatureId, span: TimeInterval, calendar: Calendar, out: Set<VertexId>): void {
  const entries = index.get(id)?.series.entries ?? [];
  entries.forEach((entry, i) => {
    if (!intervalsOverlap(entry.start, effectiveEnd(entries, i, calendar), span.start, span.end, calendar)) return;
    const self = entry.anchor.snapshot.features.find((f) => f.id === id);
    if (self?.kind === FEATURE_KIND.Leaf) for (const ring of self.shape.rings) for (const v of ring.vertexIds) out.add(v);
  });
}

/** 同じ位置には年をまたいで同じ頂点を使う。普通の輪の東西の端だけは、元の頂点ごとに分ける。 */
interface MintedVertices {
  readonly ids: ReadonlySet<VertexId>;
  readonly at: (place: WorldCoordinate, end?: VertexId) => Vertex;
  /**
   * 地物 `ownerId` の、`at` の年の形を組み立てる。輪の id は、書き込み先の地物の輪のものを
   * 優先する。頂点の削除は、同じ地物の記録の間だけで反映されるため。
   */
  readonly build: (
    land: Land,
    reuse: readonly Vertex[],
    rings: { readonly ownerId: FeatureId; readonly at: TimePoint; readonly directDomain: DirectDomainRecord; readonly index: HistoryIndex; readonly calendar: Calendar },
  ) => BuiltDirectDomainShape | undefined;
}

function mintedVertices(mint: (prefix: string) => string): MintedVertices {
  const byPlace = new Map<string, Vertex>();
  const ids = new Set<VertexId>();
  /** 地物ごとの、ほかの年の輪（ここで組んだものも）。 */
  const ringsOf = new Map<FeatureId, RingsAt[]>();
  return {
    ids,
    at: (place, end) => {
      const key = end === undefined ? vertexCoordKey(place) : `${vertexCoordKey(place)}/${end}`;
      const known = byPlace.get(key);
      if (known !== undefined) return known;
      const fresh = createVertex(asVertexId(mint('v')), place);
      byPlace.set(key, fresh);
      ids.add(fresh.id);
      return fresh;
    },
    build: (land, reuse, { ownerId, at, directDomain, index, calendar }) => {
      const own = ringsOf.get(ownerId) ?? [...ownRingsOf(index.get(ownerId)?.series.entries ?? [], ownerId)];
      ringsOf.set(ownerId, own);
      const otherYears = ownRingsAround(own, at, calendar);
      const thisYear: readonly PriorRing[] = priorRingsOf(directDomain.shape, directDomain.store.byId);
      const known = [...reuse, ...byPlace.values()];
      const knownIds = new Set(known.map((v) => v.id));
      const built = buildLandShape(
        land,
        { nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) },
        known,
        ownerId === directDomain.id ? ringsInOrder(thisYear, otherYears) : ringsInOrder(otherYears, thisYear),
      );
      if (built !== undefined) own.push(ringsAt(at, built.shape, createVertexStore([...built.vertices]).byId));
      for (const v of built?.vertices ?? []) {
        if (knownIds.has(v.id)) continue;
        byPlace.set(vertexCoordKey(v.coordinate), v);
        ids.add(v.id);
      }
      return built;
    },
  };
}

/** 片の境の年。 */
function timesOf(plans: readonly SpanPlan[]): TimePoint[] {
  return plans.flatMap((p) => (p.span.end === null ? [p.span.start] : [p.span.start, p.span.end]));
}

/**
 * 系列の歴史の錨のうち、`planAt` が記録を返すものについて、`ownerId` の記録を `rewrite` の結果に
 * 置き換える。
 */
function rewriteEntries<P extends { readonly vertices: readonly Vertex[] }>(
  series: AnchorSeries,
  ownerId: FeatureId,
  calendar: Calendar,
  planAt: (t: TimePoint) => P | undefined,
  rewrite: (self: Feature, plan: P) => Feature | undefined,
): AnchorSeries {
  return normalizeSeries(
    series.entries.map((entry): AnchorEntry => {
      const plan = planAt(entry.start);
      const self = entry.anchor.snapshot.features.find((f) => f.id === ownerId);
      const next = plan === undefined || self === undefined ? undefined : rewrite(self, plan);
      if (plan === undefined || next === undefined) return entry;
      const features = entry.anchor.snapshot.features.map((f) => (f.id === ownerId ? next : f));
      const vertices = createVertexStore([...entry.anchor.snapshot.vertices.byId.values(), ...plan.vertices]);
      return withEntrySnapshot(entry, createAnchorSnapshot(features, pruneVertexStore(vertices, features)));
    }),
    calendar,
  );
}

/**
 * 区間 `spans` で `parentId` を指す集約地物の記録のうち、この編集で存在しなくなった年の分を
 * 切る。切った集約地物を指す集約地物の記録も、同じように切る。記録が残らなければ、
 * 歴史ごと落とす。
 *
 * 存在する集約地物の記録と、編集の前から存在しなかった集約地物の記録は切らない。
 *
 * `existence` は `histories` を書く前の記録の、`existedBefore` は編集の前の記録の存在の索引。
 */
function cutAbsentAggregatesUnder(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  spans: readonly TimeInterval[],
  existence: ExistenceIndex,
  existedBefore: ExistenceIndex,
): readonly FeatureHistory[] {
  const { calendar } = existence;
  let out = histories;
  // 同じ集約地物に、別の年の記録でもう一度たどり着くことがある。切った区間は次から
  // 見つからないので、必ず終わる。
  const queue: { readonly id: FeatureId; readonly within: readonly TimeInterval[] }[] = [{ id: parentId, within: spans }];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { id, within } = next;
    out = out.flatMap((h) => {
      if (h.featureId === parentId) return [h];
      const entries = h.series.entries;
      const pointing: TimeInterval[] = [];
      entries.forEach((entry, i) => {
        const self = entry.anchor.snapshot.features.find((f) => f.id === h.featureId);
        if (self?.kind !== FEATURE_KIND.Aggregate || self.parentId !== id) return;
        pointing.push({ start: entry.start, end: effectiveEnd(entries, i, calendar) });
      });
      const cuts = intersectIntervals(
        subtractIntervals(
          intersectIntervals(mergeIntervals(pointing, calendar), within, calendar),
          existenceIntervals(existence, h.featureId),
          calendar,
        ),
        existenceIntervals(existedBefore, h.featureId),
        calendar,
      );
      if (cuts.length === 0) return [h];
      queue.push({ id: h.featureId, within: cuts });
      const series = cutOwnedSeries(h.series, h.featureId, cuts, calendar);
      return series === undefined ? [] : [{ featureId: h.featureId, series }];
    });
  }
  return out;
}

/** 地物 `ownerId` の記録が無かった区間へ、`plans` の `insertFeature` を持つ歴史の錨を差し込む。 */
function insertRecords(
  series: AnchorSeries, ownerId: FeatureId, plans: readonly SpanPlan[], calendar: Calendar, reason: WriteReason,
): AnchorSeries {
  let out = series;
  for (const plan of plans) {
    if (plan.kind === 'drop' || plan.insertFeature === undefined) continue;
    const { span, insertFeature } = plan;
    const covered = out.entries.some(
      (entry, i) =>
        isWithin(span.start, entry.start, effectiveEnd(out.entries, i, calendar), calendar) &&
        entry.anchor.snapshot.features.some((f) => f.id === ownerId),
    );
    if (covered) continue;
    const anchor = withUniqueAnchorId(
      out.entries,
      createAnchor(
        deriveAnchorId(ownerId, span.start),
        createAnchorSnapshot([insertFeature], pruneVertexStore(createVertexStore(plan.vertices), [insertFeature])),
      ),
    );
    out = normalizeSeries([...out.entries, createEntryFor(reason, anchor, span.start, span.end)], calendar);
  }
  return out;
}

/**
 * 上位領域 `parentId` と直轄領の系列に、区間ごとの記録を書く。上位領域を 1 枚の面に戻した区間では、
 * それを指す集約地物の記録も切る（{@link cutAbsentAggregatesUnder}）。`existence` は `histories`
 * の、`existedBefore` は編集の前の記録の存在の索引。
 */
function applyPlans(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  plans: readonly SpanPlan[],
  existence: ExistenceIndex,
  existedBefore: ExistenceIndex,
): readonly FeatureHistory[] {
  const { calendar } = existence;
  const planAt = <P extends SpanPlan>(list: readonly P[], t: TimePoint): P | undefined => list.find((p) => isWithin(t, p.span.start, p.span.end, calendar));
  const leafPlans = plans.flatMap((p) => (p.kind === 'leaf' ? [p] : []));

  const out: FeatureHistory[] = [];
  for (const h of histories) {
    const ddPlans = plans.filter((p) => p.directDomainId === h.featureId);
    if (h.featureId !== parentId && ddPlans.length === 0) {
      out.push(h);
      continue;
    }
    let series = h.series;
    if (h.featureId === parentId) {
      if (leafPlans.length > 0) {
        series = rewriteEntries(
          splitSeriesAtTimes(series, parentId, timesOf(leafPlans), calendar, 'parentChildrenChanged'),
          parentId,
          calendar,
          (t) => planAt(leafPlans, t),
          (self, plan) =>
            self.kind === FEATURE_KIND.Aggregate
              ? createLeafFeature(self.id, self.attributes, self.color, plan.shape, commonOptionalOf(self))
              : undefined,
        );
        series = insertRecords(series, parentId, leafPlans, calendar, 'parentChildrenChanged');
      }
    } else {
      const widens = ddPlans.flatMap((p) => (p.kind === 'widen' ? [p] : []));
      if (widens.length > 0) {
        series = rewriteEntries(
          splitSeriesAtTimes(series, h.featureId, timesOf(widens), calendar, 'directDomainRecord'),
          h.featureId,
          calendar,
          (t) => planAt(widens, t),
          (self, plan) => (self.kind === FEATURE_KIND.Leaf ? { ...self, shape: plan.shape } : undefined),
        );
        series = insertRecords(series, h.featureId, widens, calendar, 'directDomainRecord');
      }
      const drops = ddPlans.filter((p) => p.kind !== 'widen').map((p) => p.span);
      if (drops.length > 0) {
        const cut = cutOwnedSeries(series, h.featureId, drops, calendar);
        if (cut === undefined) continue;
        series = cut;
      }
    }
    if (series.entries.length > 0) out.push(series === h.series ? h : { featureId: h.featureId, series });
  }
  // どの年にも記録の無かった直轄領。
  const newDomains = plans.filter((p) => p.kind === 'widen' && p.insertFeature !== undefined && !histories.some((h) => h.featureId === p.directDomainId));
  for (const newId of new Set(newDomains.flatMap((p) => p.directDomainId ?? []))) {
    out.push({ featureId: newId, series: insertRecords({ entries: [] }, newId, newDomains.filter((p) => p.directDomainId === newId), calendar, 'directDomainRecord') });
  }
  return leafPlans.length === 0
    ? out
    : cutAbsentAggregatesUnder(out, parentId, mergeIntervals(leafPlans.map((p) => p.span), calendar), existence, existedBefore);
}

/**
 * 編集の前 `before` と後 `after` の記録を比べ、古い年から上位領域の下になくなった下位領域の土地を、
 * 上位領域へ返す。何も無ければ `after` をそのまま返す。`avoidIds` は、記録には無いが採番で避ける id
 * （吸着マークが指す頂点）。
 */
export function returnLandToParents(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): readonly FeatureHistory[] {
  if (changedHistoryIds(before, after).length === 0) return after;
  const beforeIndex = indexOf(before);
  const existedBefore = existenceIndexOf(before, calendar);
  const mint = lazyMint({ histories: after }, avoidIds);
  const crossings: Crossing[] = [];
  const done = new Set<FeatureId>();
  // 上位領域を、下の段から 1 つずつ書く。国を 1 枚の面に戻すと、国がその年に存在するようになり、
  // 連合は国を失わない。書いたら、居なくなった区間を数え直す。
  let current = after;
  let read: { readonly index: HistoryIndex; readonly existence: ExistenceIndex; readonly losses: ReadonlyMap<FeatureId, readonly FrontChange[]> } | undefined;
  for (;;) {
    if (read === undefined) {
      const index = indexOf(current);
      const existence = existenceIndexOf(current, calendar);
      const owners = changedWithAncestors(before, current, existedBefore, existence);
      read = { index, existence, losses: frontOnlyIn(beforeIndex, index, owners, existedBefore, existence) };
    }
    const { index: afterIndex, existence, losses } = read;
    const parentId = deepestOf([...losses.keys()].filter((id) => !done.has(id)), existedBefore);
    if (parentId === undefined) break;
    done.add(parentId);
    const absentDirectDomain = absentDirectDomainOf(current, parentId, mint, calendar);
    const written = rewriteFrontSpans(current, afterIndex, new Map([[parentId, losses.get(parentId)!]]), beforeIndex, existedBefore, existence, existedBefore, mint, (front) => {
      const { span } = front;
      // 1 枚の面に戻すかは、区間の始まりの年で決める。そのため、上位領域を指す集約地物の記録の
      // 境と、その存在が変わる年でも区切る。
      for (const id of aggregatesPointingWithin(afterIndex, parentId, span, calendar)) {
        front.cutAt(afterIndex.get(id)?.series);
        front.cutAtEnds(existenceIntervals(existedBefore, id));
        front.cutAtEnds(existenceIntervals(existence, id));
      }
      const outlineIds = new Set<VertexId>();
      for (const id of front.moved) addCitedIds(beforeIndex, id, span, calendar, outlineIds);
      for (const c of front.kids) addCitedIds(afterIndex, c, span, calendar, outlineIds);
      // 隣の角が動いた年や、境に頂点が足された年でも区切る。
      const recorded = latestLeafBefore(afterIndex, parentId, span.start, calendar);
      for (const ring of recorded?.shape.rings ?? []) for (const v of ring.vertexIds) outlineIds.add(v);
      const neighbourIds = leavesCitingWithin(outlineIds, span, parentId, afterIndex, calendar);
      for (const id of neighbourIds) front.cutAt(afterIndex.get(id)?.series);
      return (piece) =>
        planSpan(parentId, piece, front.changes, beforeIndex, afterIndex, existedBefore, existence, neighbourIds, front.minted, absentDirectDomain);
    });
    crossings.push(...written.crossings);
    if (written.histories === current) continue;
    // 足した直轄領の名前・色を、上位領域のその年の名前・色に揃える。
    current = absentDirectDomain.taken() ? syncDirectDomainLooks(written.histories, [parentId], before, calendar) : written.histories;
    read = undefined;
  }
  return shareCrossings(current, crossings, calendar);
}

/** `ids` のうち、上位領域をいちばん多くたどれる地物（いちばん下の段）。 */
export function deepestOf(ids: readonly FeatureId[], index: ExistenceIndex): FeatureId | undefined {
  const depthOf = (id: FeatureId): number => {
    const seen = new Set<FeatureId>([id]);
    let level: FeatureId[] = [id];
    let depth = 0;
    while (level.length > 0) {
      const above: FeatureId[] = [];
      for (const at of level) {
        for (const { parentId } of index.spansOf.get(at) ?? []) {
          if (parentId === undefined || seen.has(parentId)) continue;
          seen.add(parentId);
          above.push(parentId);
        }
      }
      if (above.length > 0) depth += 1;
      level = above;
    }
    return depth;
  };
  let best: { readonly id: FeatureId; readonly depth: number } | undefined;
  for (const id of ids) {
    const depth = ids.length === 1 ? 0 : depthOf(id);
    if (best === undefined || depth > best.depth) best = { id, depth };
  }
  return best?.id;
}

/** 書いた形 `owner` が引く、新しく採番した交点 `ids`。 */
interface Crossing {
  readonly owner: FeatureId;
  readonly ids: ReadonlySet<VertexId>;
}

/**
 * 新しく採番した交点だけを、残る面の辺の途中にも入れる。もとから片側だけが使っていた頂点は
 * 入れない。すべての上位領域の形を書いてから呼ぶ。先に入れると、後の書き込みが上書きする。
 */
export function shareCrossings(histories: readonly FeatureHistory[], crossings: readonly Crossing[], calendar: Calendar): readonly FeatureHistory[] {
  let out = histories;
  for (const { owner, ids } of crossings) out = shareDirectDomainCrossings({ histories: out }, owner, ids, calendar).histories;
  return out;
}

/** 1 つの上位領域の、前の側の 1 つの区間（記録の境で割る前）。 */
export interface FrontSpan {
  readonly parentId: FeatureId;
  readonly span: TimeInterval;
  /** この上位領域の下で、前の側の居る年が変わった下位領域。 */
  readonly changes: readonly FrontChange[];
  /** 区間の中の、その下位領域とその下の地物。 */
  readonly moved: ReadonlySet<FeatureId>;
  /** 区間の中で上位領域が束ねる下位領域と、上位領域の直轄領（上位領域の記録が無い年のものも）。 */
  readonly kids: ReadonlySet<FeatureId>;
  /** 区間を割る年を足す（系列の錨の始まりと効く終わり）。 */
  readonly cutAt: (series: AnchorSeries | undefined) => void;
  /** 区間を割る年を足す（`intervals` の始まりと終わりのうち、区間の中にあるもの）。 */
  readonly cutAtEnds: (intervals: readonly TimeInterval[]) => void;
  readonly minted: MintedVertices;
}

/**
 * 上位領域ごと・区間ごとに、記録の境で分け、`planner` が決めた記録を書く。土地を返すときと
 * 引くときの共通の骨組み。何も書かなければ `after` をそのまま返す。新しく採番した交点も
 * 返すので、呼び出し側が最後に {@link shareCrossings} で残る面へ入れる。
 *
 * - 分ける境は、上位領域・動いた下位領域とその子孫・ほかの下位領域の記録が始まる年と、
 *   実際に効く終わりの年。集約地物の下位領域は、存在が変わる年も入れる。
 * - `planner` は区間ごとに 1 度呼ばれ、ほかに要る境を `cutAt` で足してから、記録を決める関数を
 *   返す。
 * - `movedRecords` は、動いた下位領域の子孫をたどる記録（居なくなったときは編集の前、
 *   延びたときは編集の後）。`movedExistence` はその存在の索引。
 * - `existence` は `after` の、`existedBefore` は編集の前の記録の存在の索引。
 */
export function rewriteFrontSpans(
  after: readonly FeatureHistory[],
  afterIndex: HistoryIndex,
  fronts: ReadonlyMap<FeatureId, readonly FrontChange[]>,
  movedRecords: HistoryIndex,
  movedExistence: ExistenceIndex,
  existence: ExistenceIndex,
  existedBefore: ExistenceIndex,
  mint: (prefix: string) => string,
  planner: (front: FrontSpan) => (piece: TimeInterval) => SpanPlan | undefined,
): { readonly histories: readonly FeatureHistory[]; readonly crossings: readonly Crossing[] } {
  const { calendar } = existence;
  let histories = after;
  const crossings: Crossing[] = [];
  for (const [parentId, changes] of fronts) {
    const parent = afterIndex.get(parentId);
    if (parent === undefined) continue;
    const plans: SpanPlan[] = [];
    const mintedHere = mintedVertices(mint);
    for (const span of mergeIntervals(
      changes.flatMap((c) => c.intervals),
      calendar,
    )) {
      const times: TimePoint[] = [];
      const cutAt = (series: AnchorSeries | undefined): void => boundariesWithin(series, span, calendar, times);
      const cutAtEnds = (intervals: readonly TimeInterval[]): void => {
        for (const { start, end } of intervals) {
          for (const t of [start, end]) {
            if (t === null || compare(t, span.start, calendar) <= 0) continue;
            if (span.end === null || compare(t, span.end, calendar) < 0) times.push(t);
          }
        }
      };
      cutAt(parent.series);
      const moved = descendantsWithin(
        changes.map((c) => c.childId),
        span,
        movedExistence,
      );
      for (const id of moved) {
        if (movedRecords !== afterIndex) cutAt(movedRecords.get(id)?.series);
        cutAt(afterIndex.get(id)?.series);
      }
      const kids = new Set<FeatureId>(childrenBundledWithin(parentId, span, existence));
      // 上位領域の記録が無い年の直轄領は、上位領域が束ねる下位領域に入らない。
      for (const [id, { series }] of afterIndex) {
        if (series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === id && f.parentId === parentId && isDirectDomainLeaf(f)))) kids.add(id);
      }
      for (const c of kids) {
        cutAt(afterIndex.get(c)?.series);
        // 集約地物の下位領域が存在する年は、自分の記録の境と一致するとは限らない。
        if (existence.spansOf.get(c)?.some((s) => s.kind === FEATURE_KIND.Aggregate) !== true) continue;
        cutAtEnds(existenceIntervals(existence, c));
      }
      const planPiece = planner({ parentId, span, changes, moved, kids, cutAt, cutAtEnds, minted: mintedHere });
      for (const piece of piecesOf(span, times, calendar)) {
        const plan = planPiece(piece);
        if (plan !== undefined) plans.push(plan);
      }
    }
    if (plans.length > 0) {
      histories = applyPlans(histories, parentId, plans, existence, existedBefore);
      const owners = new Set(plans.flatMap((plan) =>
        plan.kind === 'leaf' ? [parentId] : plan.kind === 'widen' ? [plan.directDomainId] : []));
      if (mintedHere.ids.size > 0) {
        for (const owner of owners) crossings.push({ owner, ids: mintedHere.ids });
      }
    }
  }
  return { histories, crossings };
}

/**
 * 上位領域 `parentId` の 1 つの区間で、延びてきた下位領域の部分を直轄領から引く記録を決める。
 * 書かなければ undefined。
 */
function planCarve(
  parentId: FeatureId,
  span: TimeInterval,
  gains: readonly FrontChange[],
  after: HistoryIndex,
  existence: ExistenceIndex,
  minted: MintedVertices,
): SpanPlan | undefined {
  const { calendar } = existence;
  const t = span.start;
  // 上位領域の記録が無い年も、直轄領の記録から引く。後で上位領域が戻ったときに、
  // 下位領域と重ならないようにするため。
  const kids = recordAt(after, parentId, t, calendar) === undefined
    ? pointingAt(after, parentId, t, existence)
    : kidsAt(after, parentId, t, existence);
  const directDomain = soleDirectDomainAt(after, kids?.directDomains ?? [], t, calendar);
  if (directDomain === undefined) return undefined;
  const { id: directDomainId, land: ddLand } = directDomain;

  const pieces: LandPiece[] = [];
  const seen = new Set<FeatureId>();
  for (const gain of gains) {
    if (gain.intervals.some((iv) => isWithin(t, iv.start, iv.end, calendar))) landUnder(gain.childId, t, after, existence, seen, pieces);
  }
  if (pieces.length === 0) return undefined;
  const clip = uniteLands(pieces.map((p) => p.land), ddLand);
  if (clip === undefined) return undefined;
  const present = citedVertices([directDomain, ...pieces]);
  const reuse = [...present.byId.values()];
  const carved = subtractLand(
    ddLand,
    clip,
    reuse.map((v): WorldCoordinate => v.coordinate),
  );
  if (carved.kind === 'rejected') return undefined;
  if (carved.kind === 'empty') return { kind: 'drop', span, directDomainId };
  if (sameLand(carved.land, ddLand)) return undefined;
  // 直轄領のすぐ古い・すぐ新しい記録と同じ土地で、境の頂点も合うなら、その形を使う。
  // 動かして戻したときに、元の記録に戻る。
  const neighbours = [
    span.end === null ? undefined : recordAt(after, directDomainId, span.end, calendar),
    latestRecordBefore(after, directDomainId, t, calendar),
  ];
  for (const n of neighbours) {
    if (n?.feature.kind !== FEATURE_KIND.Leaf || !isDirectDomainLeaf(n.feature)) continue;
    const recorded = landPieceOf(n.feature, n.entry.anchor.snapshot.vertices);
    if (recorded === undefined || !sameLand(carved.land, recorded.land)) continue;
    if (!fitsYear(recorded, directDomain, pieces, present)) continue;
    return { kind: 'widen', span, directDomainId, shape: recorded.shape, vertices: verticesOfShape(recorded) };
  }
  const built = minted.build(carved.land, reuse, { ownerId: directDomainId, at: t, directDomain, index: after, calendar });
  if (built === undefined || !shapeKeepsLand(built, carved.land)) return undefined;
  return { kind: 'widen', span, directDomainId, shape: built.shape, vertices: built.vertices };
}

/**
 * 直轄領の別の年の形 `recorded` の頂点が、この年の直轄領 `directDomain` と延びてきた面 `pieces` に
 * 合うか。`present` は、そのすべての頂点。同じ id の位置が違うか、境の頂点に過不足があれば
 * 合わない。
 */
function fitsYear(
  recorded: RecordedShape,
  directDomain: RecordedShape,
  pieces: readonly RecordedShape[],
  present: CitedVertices,
): boolean {
  const own = verticesOfShape(recorded);
  const ownIds = new Set(own.map((v) => v.id));
  for (const v of own) {
    if (citedElsewhere(present, v)) return false;
    if (present.byId.has(v.id)) continue;
    if (present.byPlace.has(vertexCoordKey(v.coordinate))) return false;
    if (liesMidEdgeOfAny(v.coordinate, [directDomain]) && !liesMidEdgeOfAny(v.coordinate, pieces)) return false;
  }
  return verticesOfShape(directDomain).every((v) => ownIds.has(v.id) || !liesMidEdgeOfAny(v.coordinate, [recorded]));
}

/** `t` より古い年に始まり、`t` の直前まで途切れずに続く `id` の記録。無ければ undefined。 */
function latestRecordBefore(
  index: HistoryIndex,
  id: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const entries = index.get(id)?.series.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]!;
    if (compare(e.start, t, calendar) >= 0) continue;
    const end = effectiveEnd(entries, i, calendar);
    if (end === null || compare(end, t, calendar) < 0) return undefined;
    const feature = e.anchor.snapshot.features.find((f) => f.id === id);
    return feature === undefined ? undefined : { entry: e, feature };
  }
  return undefined;
}

/**
 * 編集の前 `before` と後 `after` の記録を比べ、下位領域が古い年へ延びた分の土地を、
 * 上位領域の直轄領から引く。
 *
 * - 上位領域がその年に 1 枚の面なら引かない。`affiliation/leaf-parent-settle.ts` が、
 *   下位領域を引いた直轄領を作る。
 * - 直轄領が無い年、2 つある年、集合演算が失敗する年は変えない。
 * - 直轄領を覆い尽くす年は、直轄領のその年の記録を落とす。
 *
 * 何も無ければ `after` をそのまま返す。
 */
export function carveLandFromParents(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): readonly FeatureHistory[] {
  // 消えた系列も数に含まれるが、編集の後に上位領域の下に属さないので、差し引く土地を作らない。
  if (changedHistoryIds(before, after).length === 0) return after;
  const afterIndex = indexOf(after);
  const existedBefore = existenceIndexOf(before, calendar);
  const existence = existenceIndexOf(after, calendar);
  const owners = changedWithAncestors(before, after, existedBefore, existence);
  const gains = new Map([...frontOnlyIn(afterIndex, indexOf(before), owners, existence, existedBefore)].flatMap(([id, changes]) => {
    const extended = changes.filter((c) => !c.neverUnder);
    return extended.length === 0 ? [] : [[id, extended] as const];
  }));
  const written = rewriteFrontSpans(
    after,
    afterIndex,
    gains,
    afterIndex,
    existence,
    existence,
    existedBefore,
    lazyMint({ histories: after }, avoidIds),
    (front) => (piece) => planCarve(front.parentId, piece, front.changes, afterIndex, existence, front.minted),
  );
  return shareCrossings(written.histories, written.crossings, calendar);
}
