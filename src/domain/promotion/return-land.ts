// 下位領域が、編集で**前の側の年**に上位領域の下から居なくなったら、その年の土地を上位領域へ返す（問 2 の段 Q2-12b）。
//
// **決まり**（問 2 の段 Q2-12b。原則 3「最初からそう描いたのと
// 同じ結果」から導いた進め役の決めごと）:
//   - 下位領域 X が上位領域 P の下に居た年のうち、編集の後に P の下に居なくなった年で、X が編集の後に初めて P の下に
//     居る年より前の年（前の側）だけを見る。開始年を後ろへ動かすのは「その年には州を描かなかった」と書き直すことで、
//     最初から後の年に描いたのと同じにする。後ろの側（終わりを早める・終わりの側の歴史の錨を削除する）は、州が無く
//     なった出来事なので、空いた所は国の中の空いた所として残す（問 6・「記録が何を持つか」の問 3 の案 1）。編集の後に
//     X が一度も P の下に居ない編集のうち、X の記録が無くなる年（州の記録が 1 年も残らない）は、全部の年からの削除の側の
//     仕事（計画 §7.5）なので、ここでは触らない。X の土地が全部、P の外にそのまま残る年は、所属を移した歴史の錨を削除した
//     年で、最初から移さなかったのと同じにする（B259）。ただし、X がよそへ移るか終了した後に、P が直轄領だけを持つ
//     国として残る記録では触らない（その国の残し方が決まっていない。`docs/現状.md` の B259）。P の直轄領がその年に P の
//     下に居ない（別の国の下か最上位へ移した）年も、P の元の土地は外にあるので触らない。
//   - **上位領域の下に居る年**は、集約地物の下位領域では、記録が上位領域を指す年のうち、その集約地物が存在する年で数える
//     （開発ガイド §5.114）。国のただ 1 つの州の開始年を後ろへ動かすと、国の記録は切られずに残るが、その年に国は存在
//     しないので、連合の下から居なくなったと数える。記録で数えると、連合がその年に 1 枚の面へ戻らず、連合も国も州も
//     存在しない年ができる。上位領域は下の段から 1 つずつ書き、書くたびに数え直す（国が 1 枚の面に戻れば国は存在する
//     ので、連合は国を失わない）。
//   - **返す土地**は、その年に X とその下で記録が無くなった末端地物の形のうち、**P の、その年より前のいちばん遅い
//     1 枚の面の記録の中にある所**。州が国の外へはみ出していた所（B193。国もその分広がっていた）は、州を描かなかった
//     なら国ではなかったので返さない。所属変更で外から入れた州は国の土地を取っていないので、何も返らない。X の土地が
//     その年もほかの地物として残る所（X は居て所属だけが変わった・X の下位領域が最上位として残る。仮決定 19）は、
//     空いていないので返さない。P が前の年に 1 枚の面の記録を持たない（最初から集約地物）なら、返さない。
//   - その年に P の下位領域が直轄領だけになるなら、P をその年から 1 枚の面に戻し、直轄領のその年の記録を落とす。
//     州が全域を覆っていて直轄領が無く、ほかの州も残らない年も、基準の 1 枚の面へ戻す（B380。戻さないと国が消える）。
//     1 枚の面の形は、直轄領の形と返した土地を合わせたもの。直轄領が年によって形を変えていれば、P の歴史の錨として
//     写す。合わせた形が基準の 1 枚の面と同じ土地なら、その記録の形（頂点・輪の id ごと）を使う。ただし境の頂点は、
//     その年に残る直轄領と隣が引くものに合わせる（足された頂点を入れ、別の位置へ動いた id を使わない。
//     `year-fitted-shape.ts`）。隣の頂点だけが変わった年でも合うように、隣の記録の境でも割る。
//   - P を 1 枚の面に戻した年は、P を指す、**この編集で存在しなくなった**集約地物の記録を切る（その下の、この編集で存在
//     しなくなった集約地物の記録も）。1 枚の面は下位領域に指されない（指したまま残すと、データ整合性チェックが「1 枚の面が
//     下位領域を持つ」と指摘する）。最初から後の年に描いたのと同じ記録になる。
//   - 編集の前から存在しなかった集約地物の記録（下位領域の無い国の記録など）は、この編集が触っていない記録なので切らない
//     （所有者の原則「触っていない歴史の錨に影響を与えない」）。そういう記録がその年に P を指して残っているなら、その年の
//     P は 1 枚の面に戻さない。ほかの下位領域が残る年と同じに、P は集約地物のまま、直轄領があれば返した土地の分だけ
//     広げる。直轄領が無ければ、その年の P は存在しない（記録は残り、下位領域が戻れば P も戻る）。
//   - ほかの下位領域が残る年は、P は集約地物のまま、直轄領が返した土地の分だけ広がる。下位領域が全域を覆っていて直轄領が
//     無い年は、返した土地が直轄領になる（P がほかの年に持つ直轄領があれば、その記録を足す。直轄領は 1 つに保つ。B380）。
//   - 編集の前から直轄領だけを持つ集約地物だった年には触らない。
//   - 編集の前に P が解散していた年（P の集約地物の記録が終わった後の年）には触らない。その年の X は最上位と読まれていて
//     P の下に居なかった。P の直轄領だった面も、ふつうの最上位の地物として存在している（B656）。
//   - 割った片がすぐ前と同じ中身になっても、ここではまとめない。存続期間の編集の最後の段
//     （`affiliation/absorb-repeated-anchors.ts`）が、編集の全体の前後を見てまとめる。
//
// 書く記録は、編集の前後の記録の差と、前の側か後ろの側かだけで決まる。「この形は前の確定が作り替えたから戻す」という、
// 書いた理由は覚えない（計画 §4.2 と同じ考え）。
//
// 頂点は元の id を保つ（直轄領・返す土地・基準の 1 枚の面の頂点を座標で照合する）。新しく生まれる角だけを、`mint` で
// 採番する（決定的。押す前の予告と確定が同じ記録になる）。集合演算が断る・面積が合わない年は、その上位領域を今のまま
// にする。
//
// 存続期間の編集に依らない引数（編集の前後の記録）にしてある。全部の年からの削除の跡を描く前の 1 枚に戻す仕事
// （計画 §7.5）が、同じ 1 本を呼ぶ見込み。純粋。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, normalizeSeries, withUniqueAnchorId, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import { withName } from '../attributes';
import type { WorldCoordinate } from '../coordinate';
import { recordInSeriesAt } from '../editing/containing-history';
import {
  commonOptionalOf,
  createLeafFeature,
  FEATURE_KIND,
  isDirectDomainLeaf,
  pruneVertexStore,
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
import { defaultDirectDomainName, type BuiltDirectDomainShape } from './direct-domain';
import { shareDirectDomainCrossings } from './direct-domain-crossings';
import { syncDirectDomainLooks } from './direct-domain-follow';
import { directDomainToReuse, lazyMint, reusedDirectDomainRecordAt } from './materialize-over-time';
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
  buildLandShape,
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

type HistoryIndex = ReadonlyMap<FeatureId, FeatureHistory>;

/** 持ち主ごとの自分の系列（持ち主が同じ系列が 2 本ある壊れた記録では、`findHistoryIn` と同じく最初の 1 本）。 */
function indexOf(histories: readonly FeatureHistory[]): HistoryIndex {
  const index = new Map<FeatureId, FeatureHistory>();
  for (const h of histories) if (!index.has(h.featureId)) index.set(h.featureId, h);
  return index;
}

/** `t` に効いている `id` の自分の系列の錨と、その錨の `id` の記録（無ければ undefined）。 */
function recordAt(
  index: HistoryIndex,
  id: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const own = index.get(id);
  return own === undefined ? undefined : recordInSeriesAt(own.series, id, t, calendar);
}

/**
 * `t` の年に、記録 `feature` を上位領域の下に居る下位領域に数えるか。集約地物の記録は、その地物がその年に存在するときだけ
 * 数える（下位領域が全部居ない年の集約地物は、記録が上位領域を指して残っていても、その下に居ない。存続期間の編集は
 * その記録を切らない。開発ガイド §5.114）。ほかの記録は、記録があれば数える。`existence` は、その記録の存在の索引。
 */
function countsAsChildAt(existence: ExistenceIndex, feature: Feature, t: TimePoint): boolean {
  return feature.kind !== FEATURE_KIND.Aggregate || insideAny(t, existenceIntervals(existence, feature.id), existence.calendar);
}

/**
 * 地物 `id` の自分の系列で、直轄領でない記録が上位領域ごとに指している区間。集約地物の記録は、その地物が存在する年だけを
 * 数える（{@link countsAsChildAt} と同じ数え方）。`existence` は、`history` を含む記録の存在の索引。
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

/** 前の側で、上位領域の下に居る年が変わった下位領域と、その区間（居なくなった区間か、延びた区間）。 */
interface FrontChange {
  readonly childId: FeatureId;
  readonly intervals: readonly TimeInterval[];
  /** 比べた先の記録で、一度もその上位領域の下に居ないか。 */
  readonly neverUnder: boolean;
}

/**
 * 地物 `owners` ごとに、`from` の記録では上位領域の下に居て `to` の記録では居ない区間のうち、`to` の
 * 記録で初めてその上位領域の下に居る年より前の分（前の側）を、上位領域ごとに集める。`to` の記録で一度もその上位領域の
 * 下に居ない地物は、居た区間の全部を `neverUnder` の印を付けて集める。`from` を編集の前・`to` を後にすると前の側で居なくなった区間、逆にすると前の側へ延びた区間
 * （編集の前に初めて上位領域の下に居た年より前へ延びた分）になる。
 *
 * `owners` は、編集で入れ替わった系列の持ち主と、その上位領域（{@link changedWithAncestors}）。集約地物は、自分の記録が
 * 変わらなくても、下位領域の居る年が変わると、上位領域の下に居る年が変わる（{@link underIntervals}）。`fromExistence`・
 * `toExistence` は、それぞれの記録の存在の索引。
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
 * 編集の前後 `before`・`after` で入れ替わった系列の持ち主と、その上位領域（どちらの記録でも、上へたどれる全部）。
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
interface LandPiece extends RecordedShape {
  readonly land: Land;
}

function landPieceOf(feature: LeafFeature, store: VertexStore): LandPiece | undefined {
  const land = landOfShape(feature.shape, store);
  return land === undefined ? undefined : { shape: feature.shape, store, land };
}

/**
 * `t` の年に `id`（`index` の記録。`existence` はその存在の索引）とその下にある末端地物の土地。`leafStays` を渡すと、それが真の末端地物は入れない
 * （編集の前の記録を辿って、編集の後に居なくなったものだけを集める。居る末端地物は、所属だけが変わったか最上位として
 * 残るもので、土地は空いていない）。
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
    // 同じ座標に別の頂点が 2 つあるときは、先にたどった側（記録の並びで先の下位領域）の id が直轄領の境に残る。
    for (const c of recordedChildrenAt(existence, id, t)) landUnder(c, t, index, existence, seen, out, leafStays);
    return;
  }
  if (r.feature.kind !== FEATURE_KIND.Leaf) return;
  if (leafStays?.(id) === true) return;
  const piece = landPieceOf(r.feature, r.entry.anchor.snapshot.vertices);
  if (piece !== undefined) out.push(piece);
}

/** 基準の 1 枚の面: `parentId` の、`t` より前に始まるいちばん遅い末端地物の記録。 */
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
type SpanPlan =
  | {
      readonly kind: 'leaf';
      readonly span: TimeInterval;
      /** 落とす直轄領。州が全域を覆っていて直轄領が無い年は無い（B380）。 */
      readonly directDomainId?: FeatureId;
      /**
       * その年に上位領域の記録が無い（空になった集約地物の錨が先に切られた）とき、
       * 差し込む 1 枚の面の記録そのもの（B380）。記録がある年は無い。
       */
      readonly insertFeature?: LeafFeature;
      readonly shape: Shape;
      readonly vertices: readonly Vertex[];
    }
  | {
      /** 直轄領の形を書き換える（返した土地で広げる・延びてきた下位領域の所を引く）。 */
      readonly kind: 'widen';
      readonly span: TimeInterval;
      readonly directDomainId: FeatureId;
      /** その年に直轄領の記録が無いとき、差し込む直轄領の記録そのもの（B380）。記録がある年は無い。 */
      readonly insertFeature?: LeafFeature;
      readonly shape: Shape;
      readonly vertices: readonly Vertex[];
    }
  | {
      /** 直轄領の記録を落とす（延びてきた下位領域が直轄領を覆い尽くす。上位領域は集約地物のまま）。 */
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

/** `roots` とその下の地物（`existence` の記録で、区間 `span` のどこかで束ねていたもの）。所属の輪でも止まる。 */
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

/** 区間 `span` のうち `parentId` が集約地物の記録を持つ年のどこかで、`parentId` を上位領域に指している地物。 */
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
 * `t` の年に上位領域 `parentId` が束ねる下位領域を、直轄領とそれ以外に分ける（{@link pointingAt}）。上位領域がその年に
 * 集約地物でなければ undefined。`existence` は、記録 `index` の存在の索引。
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
 * `t` の年に `parentId` を上位領域に書いている集約地物の記録のうち、編集の後に存在せず、編集の前にも存在しなかったもの
 * （この編集が触っていない記録）があるか。あれば、その年の `parentId` は 1 枚の面に戻さない（先頭の注記）。この編集で
 * 存在しなくなった集約地物の記録は数えない（1 枚の面に戻すときに切る。{@link cutAbsentAggregatesUnder}）。
 * `existedBefore`・`existence` は、編集の前と後の記録の存在の索引。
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

/** 区間 `span` の中のどこかの年に、`parentId` を上位領域に書いている集約地物の記録を持つ地物。 */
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

/** `directDomains` がちょうど 1 つで、その `t` の年の形が解けるなら、その記録（無い・2 つある・解けないなら undefined）。 */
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
 * `t` の年に `parentId` を上位領域として指す記録を、直轄領とそれ以外に分ける（上位領域の記録が無い年も答える）。その年に
 * 存在しない集約地物（{@link countsAsChildAt}）は入れない。`existence` は、記録 `index` の存在の索引。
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
interface AbsentDirectDomain {
  /** その id（上位領域がほかの年に持つ直轄領。無ければ新しく採番する）。 */
  readonly id: () => FeatureId;
  /** {@link id} を引いたか（記録を足したか）。 */
  readonly taken: () => boolean;
  /** `t` の年に足す記録。`parent` は、その年の上位領域の記録。 */
  readonly featureAt: (parent: Feature, shape: Shape, t: TimePoint) => LeafFeature;
}

/** 記録 `histories` で上位領域 `parentId` に足す直轄領。名前・色などは、使い回す直轄領か、その年の上位領域から取る。 */
function absentDirectDomainOf(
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
const NO_DIRECT_DOMAIN: LandPiece = { shape: createShape([]), store: createVertexStore([]), land: EMPTY_LAND };

/** 上位領域 `parentId` の 1 つの片で書く記録を決める（書かないなら undefined）。 */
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
  // 編集の前に上位領域が解散していた年（集約地物の記録が終わった後の年）には触らない。その年の下位領域は最上位と読まれて
  // いて、上位領域の下に居なかった。直轄領だった面も、ふつうの最上位の地物として存在している（`hierarchy/existence.ts` の
  // 決まり 3 の (c)）。触ると、その面の記録を落とし、終わらせた上位領域の記録を差し込む（B656）。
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
    // 末端地物の記録は、直轄領の記録で存在しない年のほかは、記録があれば居る（`hierarchy/existence.ts` の決まり 1・3）。
    landUnder(loss.childId, t, before, existedBefore, seen, freed, (id) =>
      recordAt(after, id, t, calendar) !== undefined && !insideAny(t, directDomainReading(existence, id).absent, calendar));
    if (!loss.neverUnder) {
      onlyNeverUnder = false;
      continue;
    }
    // 一度も上位領域の下に居なくなった下位領域は、土地が全部ほかの所に残り、離れた後の上位領域が直轄領だけの国として
    // 残らないときだけ扱う（先頭の注記）。
    if (freed.length > known) return undefined;
    if (interval.end !== null && kidsAt(before, parentId, interval.end, existedBefore)?.others.length === 0) return undefined;
  }
  // 返す土地が無く、直轄領もその年に上位領域の下に居ない（ほかの上位領域の下や最上位へ移した）なら、元の土地は外にあるので、
  // 上位領域を 1 枚の面に戻さない（戻すと重なる）。
  if (onlyNeverUnder && now?.directDomains.length !== 1) return undefined;
  const recordedDomain = soleDirectDomainAt(after, now?.directDomains ?? [], t, calendar);
  // 下位領域が全域を覆っていて直轄領が無く、ほかの下位領域が残る年は、返す土地を新しい直轄領にする。
  const insertsDomain = now?.directDomains.length === 0 && others.length > 0;
  if (recordedDomain === undefined && !insertsDomain) {
    // 州が国の全域を覆っていて直轄領が無い年（B380）: ほかの州も残らなければ、
    // 国を基準の 1 枚の面（この年の頂点に合わせたもの）へ戻す。戻さないと、
    // その年は国も州も存在しない記録になる。国の記録がその年に無い（州より
    // 新しい年に始まる）なら、記録そのものを
    // 差し込む。基準の面が無い年と、直轄領が 2 つある年は
    // 今のまま触らない。その年に上位領域の記録が無く、上位領域を指す下位領域が
    // 残る年も触らない（作り替え Q2-12a の側の仕事）。
    if ((now?.directDomains.length ?? 0) !== 0 || others.length !== 0) return undefined;
    // この編集が触っていない集約地物の記録が上位領域を指して残る年も、1 枚の面に戻さない（その記録を切らない）。
    if (untouchedAggregatePointsAt(after, parentId, t, existedBefore, existence)) return undefined;
    // 上位領域の記録が無い年に、上位領域を指す直轄領の記録だけが残るなら、その記録は落とす（残すと、後で上位領域を
    // その年へ延ばしたときに、直轄領だけを持つ集約地物になって州の所が空く）。
    const pointing = now === undefined ? pointingAt(after, parentId, t, existence) : undefined;
    if (pointing !== undefined && (pointing.others.length > 0 || pointing.directDomains.length > 1)) return undefined;
    const unused = pointing?.directDomains[0];
    const lossStart = lossStartOf(losses, t, calendar);
    const recorded = lossStart === undefined ? undefined : latestLeafBefore(after, parentId, lossStart, calendar);
    if (recorded === undefined) return unused === undefined ? undefined : { kind: 'drop', span, directDomainId: unused };
    const year: YearRecords = {
      directDomain: citedVertices([]),
      neighbours: citedVertices(recordedShapesAt(neighbourIds, parentId, t, after, calendar)),
      leaving: citedVertices(freed),
    };
    const base = fitShapeToYear(recorded, year, minted.at);
    if (landOfShape(base.shape, base.store) === undefined) return undefined;
    if (now !== undefined) return { kind: 'leaf', span, shape: base.shape, vertices: verticesOfShape(base) };
    // 名前・色などは編集の前のその年の記録（集約地物）から引き継ぐ。
    const beforeSelf = recordAt(before, parentId, t, calendar)?.feature ?? recorded.feature;
    return {
      kind: 'leaf',
      span,
      ...(unused === undefined ? {} : { directDomainId: unused }),
      shape: base.shape,
      vertices: verticesOfShape(base),
      insertFeature: createLeafFeature(
        parentId,
        beforeSelf.attributes,
        beforeSelf.color,
        base.shape,
        commonOptionalOf(beforeSelf),
      ),
    };
  }
  const directDomain = recordedDomain ?? NO_DIRECT_DOMAIN;
  const { land: ddLand } = directDomain;
  const year: YearRecords = {
    directDomain: citedVertices([directDomain]),
    neighbours: citedVertices(recordedShapesAt(neighbourIds, recordedDomain?.id, t, after, calendar)),
    leaving: citedVertices(freed),
  };
  // 基準は、この年を含む居なくなった続きの始まりより前の 1 枚の面を、この年の頂点に合わせたもの。
  const lossStart = lossStartOf(losses, t, calendar);
  const recorded = lossStart === undefined ? undefined : latestLeafBefore(after, parentId, lossStart, calendar);
  const base = recorded === undefined ? undefined : fitShapeToYear(recorded, year, minted.at);
  const baseLand = base === undefined ? undefined : landOfShape(base.shape, base.store);
  if (base !== undefined && baseLand === undefined) return undefined;
  let freedLand = EMPTY_LAND;
  if (base !== undefined) {
    const united = uniteLands(freed.map((p) => p.land), recordedDomain === undefined ? baseLand! : ddLand);
    if (united === undefined) return undefined;
    freedLand = united;
  }
  // 空いた土地のうち、その年に残るほかの下位領域（とその下の面）が占める所は返さない（州どうしが重なっていた記録で、
  // 返した土地が残る州と重なっていた。前の版との比べの 1 手）。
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
  // この編集が触っていない集約地物の記録が上位領域を指して残る年は、ほかの下位領域が残る年と同じに、集約地物のままにする。
  const toLeaf = others.length === 0 && !untouchedAggregatePointsAt(after, parentId, t, existedBefore, existence);
  if (!toLeaf && !returning) return undefined;

  const ddVertices = [...year.directDomain.byId.values()];
  const baseVertices = base === undefined ? [] : verticesOfShape(base);
  let land = ddLand;
  if (returning) {
    // 集合演算が消しても辺へ戻す頂点: 基準の頂点（位置を合わせるために作ったものを除く）と、この年に外周に残るもの。
    const kept = [
      ...baseVertices.filter((v) => base?.created.has(v.id) !== true),
      ...[...ddVertices, ...year.neighbours.byId.values()].filter((v) => belongsOnOutline(v, year)),
    ];
    const merged = mergeLand(ddLand, freedLand, baseLand, kept.map((v): WorldCoordinate => v.coordinate));
    if (merged.kind !== 'ok') return undefined;
    land = merged.land;
  }
  // 居なくなった州の土地が基準の面の中に無いか、境の丸めでできた細い片だけなら、直轄領を足さない。
  if (recordedDomain === undefined && sameLand(land, EMPTY_LAND)) return undefined;
  const directDomainId = recordedDomain?.id ?? absentDirectDomain.id();
  const leafOf = ({ shape, store }: RecordedShape): SpanPlan => ({
    kind: 'leaf',
    span,
    directDomainId,
    shape,
    vertices: verticesOfShape({ shape, store }),
  });
  if (toLeaf) {
    // 基準の 1 枚の面と同じ土地なら、その形を使う（頂点が変わっていなければ、描いたときの記録に戻る）。
    if (base !== undefined && baseLand !== undefined && sameLand(land, baseLand)) return leafOf(base);
    if (!returning) return leafOf(directDomain);
  }
  // 使い回す頂点: 基準の 1 枚の面の頂点を先に置く（国の元の角が州の頂点の id にならず、隣との共有を保つ）。基準の外周との
  // 交点（州がはみ出していた所の境）は、新しく採番する（B193 の交点と同じ）。
  const reuse = [
    ...baseVertices,
    ...ddVertices,
    ...[...year.leaving.byId.values()].filter((v) => !citedElsewhere(year.neighbours, v)),
    // 返す土地から残る州を引いた結果、その角が現れることがある。採番より先にその体を使う。
    ...occupied.flatMap(verticesOfShape).filter((v) => !citedElsewhere(year.neighbours, v)),
  ];
  const built = minted.build(land, reuse, { ownerId: toLeaf ? parentId : directDomainId, at: t, directDomain: { ...directDomain, id: directDomainId }, index: after, calendar });
  if (built === undefined || !shapeKeepsLand(built, land)) return undefined;
  const shared = shareNeighbourVertices(
    { shape: built.shape, store: createVertexStore(built.vertices) },
    year.neighbours,
    directDomain,
    minted.at,
  );
  const plan = { span, directDomainId, shape: shared.shape, vertices: verticesOfShape(shared) };
  if (toLeaf) return { kind: 'leaf', ...plan };
  const parent = recordedDomain === undefined ? recordAt(after, parentId, t, calendar)?.feature : undefined;
  return { kind: 'widen', ...plan, ...(parent === undefined ? {} : { insertFeature: absentDirectDomain.featureAt(parent, shared.shape, t) }) };
}

/** `t` を含む、居なくなった続き（下位領域ごとの区間をつないだもの）の始まり。 */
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

/**
 * `vertexIds` のどれかを区間 `span` に引く末端地物（上位領域 `parentId` を除く）。上位領域の隣と、上位領域の中の面が入る。
 */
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

/** 地物 `id` の、区間 `span` に重なる末端地物の記録が引く頂点を `out` に足す。 */
function addCitedIds(index: HistoryIndex, id: FeatureId, span: TimeInterval, calendar: Calendar, out: Set<VertexId>): void {
  const entries = index.get(id)?.series.entries ?? [];
  entries.forEach((entry, i) => {
    if (!intervalsOverlap(entry.start, effectiveEnd(entries, i, calendar), span.start, span.end, calendar)) return;
    const self = entry.anchor.snapshot.features.find((f) => f.id === id);
    if (self?.kind === FEATURE_KIND.Leaf) for (const ring of self.shape.rings) for (const v of ring.vertexIds) out.add(v);
  });
}

/** 1 つの上位領域に書く形で、新しく採番した頂点。同じ位置には同じ頂点を使う（年ごとに別の id を振らない）。 */
interface MintedVertices {
  readonly ids: ReadonlySet<VertexId>;
  readonly at: (place: WorldCoordinate) => Vertex;
  /**
   * 地物 `ownerId`（`index` の記録を持つ）の `at` の年の形を組む。輪の id は、直轄領の形を書き換えるとき
   * （`directDomain` がその地物）は、その年の輪のものを先に、次に、その地物がほかの年に持つ輪のものを使う。上位領域を
   * 1 枚の面に戻すときは、上位領域がほかの年に持つ輪のものを先に、次に直轄領のものを使う（B683。頂点の削除は同じ地物の
   * 記録の間だけで反映するので、書く先の地物の輪が先）。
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
    at: (place) => {
      const key = vertexCoordKey(place);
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

/** 系列の錨のうち、`planAt` が記録を返すものの `ownerId` の記録を `rewrite` の結果に替える。 */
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
      return {
        anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruneVertexStore(vertices, features))),
        start: entry.start,
        end: entry.end,
      };
    }),
    calendar,
  );
}

/**
 * 地物 `parentId` を区間 `spans` の中で上位領域に書いている集約地物の記録のうち、その集約地物が**この編集で存在しなく
 * なった**年の分（編集の前は存在し、後は存在しない年）を切る。切った集約地物を指す集約地物の記録も、同じ区間のうち
 * この編集で存在しなくなった年の分を切る。持ち主の載る錨が残らなければ歴史ごと落とす。
 *
 * 1 枚の面に戻した上位領域を、存在しない集約地物の記録が指したまま残さないために使う。残すと、その記録は「1 枚の面が
 * 下位領域を持つ」形で、データ整合性チェックと保存の前の確認が指摘し、後でその集約地物へ下位領域を入れると、1 枚の面の
 * 下に存在する下位領域ができる。存在する集約地物の記録は切らない。
 * 編集の前から存在しなかった集約地物の記録（この編集が触っていない記録）も切らない。その記録が `parentId` を指す年は、
 * 呼び手が 1 枚の面に戻さない（{@link untouchedAggregatePointsAt}）。切った集約地物を指す、触っていない記録は、指したまま
 * 残る（指す先の記録がその年に無いだけで、読む側は最上位と読む）。
 * `existence` は、記録 `histories` を書く前の存在の索引（切る集約地物の存在する年は、この書き換えで変わらない）。
 * `existedBefore` は、編集の前の記録の存在の索引。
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
  // 同じ集約地物を、別の年の記録で別の上位領域からもう一度たどることがある。切った区間は次から見つからないので、必ず終わる。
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

/** 地物 `ownerId` の記録がその年に無かった片（B380）へ、`plans` の記録 `insertFeature` を持つ歴史の錨を差し込む。 */
function insertRecords(series: AnchorSeries, ownerId: FeatureId, plans: readonly SpanPlan[], calendar: Calendar): AnchorSeries {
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
    out = normalizeSeries([...out.entries, { anchor, start: span.start, end: span.end }], calendar);
  }
  return out;
}

/**
 * 上位領域 `parentId` の系列と直轄領の系列に、片ごとの記録を書く。上位領域を 1 枚の面に戻した片では、その上位領域を指す、
 * この編集で存在しなくなった集約地物の記録を切る（{@link cutAbsentAggregatesUnder}）。`existence` は、記録 `histories` の
 * 存在の索引、`existedBefore` は、編集の前の記録の存在の索引。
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
          splitSeriesAtTimes(series, parentId, timesOf(leafPlans), calendar),
          parentId,
          calendar,
          (t) => planAt(leafPlans, t),
          (self, plan) =>
            self.kind === FEATURE_KIND.Aggregate
              ? createLeafFeature(self.id, self.attributes, self.color, plan.shape, commonOptionalOf(self))
              : undefined,
        );
        series = insertRecords(series, parentId, leafPlans, calendar);
      }
    } else {
      const widens = ddPlans.flatMap((p) => (p.kind === 'widen' ? [p] : []));
      if (widens.length > 0) {
        series = rewriteEntries(
          splitSeriesAtTimes(series, h.featureId, timesOf(widens), calendar),
          h.featureId,
          calendar,
          (t) => planAt(widens, t),
          (self, plan) => (self.kind === FEATURE_KIND.Leaf ? { ...self, shape: plan.shape } : undefined),
        );
        series = insertRecords(series, h.featureId, widens, calendar);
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
  const newId = newDomains[0]?.directDomainId;
  if (newId !== undefined) out.push({ featureId: newId, series: insertRecords({ entries: [] }, newId, newDomains, calendar) });
  return leafPlans.length === 0
    ? out
    : cutAbsentAggregatesUnder(out, parentId, mergeIntervals(leafPlans.map((p) => p.span), calendar), existence, existedBefore);
}

/**
 * 編集の前 `before` と後 `after` の記録を比べ、前の側の年に上位領域の下から居なくなった下位領域の土地を上位領域へ
 * 返す（先頭の注記）。何も無ければ `after` をそのまま返す。`avoidIds` は新しく生まれる角の採番で避ける、記録には無い id
 * （吸着の書き置きが指す頂点。B213）。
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
  // 上位領域を 1 つずつ、下の段から書く。国を 1 枚の面に戻すと、その国はその年に存在するので、その上の連合は国を失わない。
  // 記録を書いたら、その記録で居なくなった区間を数え直す。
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
      // 上位領域を指す集約地物の記録の境と、その集約地物が編集の前後に存在する年の境でも割る（1 枚の面に戻すかを、片の
      // 始まりの年で決めるので。{@link untouchedAggregatePointsAt}）。
      for (const id of aggregatesPointingWithin(afterIndex, parentId, span, calendar)) {
        front.cutAt(afterIndex.get(id)?.series);
        front.cutAtEnds(existenceIntervals(existedBefore, id));
        front.cutAtEnds(existenceIntervals(existence, id));
      }
      const outlineIds = new Set<VertexId>();
      for (const id of front.moved) addCitedIds(beforeIndex, id, span, calendar, outlineIds);
      for (const c of front.kids) addCitedIds(afterIndex, c, span, calendar, outlineIds);
      // 境の頂点を引く隣の記録の境でも割る（隣の角が動いた・境に頂点が足された年から別の記録にする）。
      const recorded = latestLeafBefore(afterIndex, parentId, span.start, calendar);
      for (const ring of recorded?.shape.rings ?? []) for (const v of ring.vertexIds) outlineIds.add(v);
      const neighbourIds = leavesCitingWithin(outlineIds, span, parentId, afterIndex, calendar);
      for (const id of neighbourIds) front.cutAt(afterIndex.get(id)?.series);
      return (piece) =>
        planSpan(parentId, piece, front.changes, beforeIndex, afterIndex, existedBefore, existence, neighbourIds, front.minted, absentDirectDomain);
    });
    crossings.push(...written.crossings);
    if (written.histories === current) continue;
    // 足した直轄領の名前・色を、上位領域のその年の名前・色に揃える（B303。利用者が付けた名前・直した色は守る）。
    current = absentDirectDomain.taken() ? syncDirectDomainLooks(written.histories, [parentId], before, calendar) : written.histories;
    read = undefined;
  }
  return shareCrossings(current, crossings, calendar);
}

/** `ids` のうち、記録 `index` で上位領域をいちばん多くたどれる地物（いちばん下の段。無ければ undefined）。 */
function deepestOf(ids: readonly FeatureId[], index: ExistenceIndex): FeatureId | undefined {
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
 * 書いた形が引く、新しく採番した交点だけを、残る面の辺の途中にも入れる（技術方針 §6.24）。もとから片側だけが引いていた
 * 頂点は対象にしない。ほかの上位領域の形も全部書いてから入れる（後の記録が細分を上書きしないようにする）。
 */
function shareCrossings(histories: readonly FeatureHistory[], crossings: readonly Crossing[], calendar: Calendar): readonly FeatureHistory[] {
  let out = histories;
  for (const { owner, ids } of crossings) out = shareDirectDomainCrossings({ histories: out }, owner, ids, calendar).histories;
  return out;
}

/** 1 つの上位領域の、前の側の 1 つの区間（記録の境で割る前）。 */
interface FrontSpan {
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
 * 上位領域ごと・前の側の区間ごとに、区間を記録の境で割り、片ごとに `planner` が決めた記録を書く（土地を返す側と引く側の
 * 共通の骨格）。何も書かなければ `after` をそのまま返す。書いた形が引く、新しく採番した交点も返す（呼び手が、全部の
 * 形を書いた後に {@link shareCrossings} で残る面へ入れる）。
 *
 * 割る境は、錨の始まりと効く終わり。上位領域（編集の後の記録）、動いた下位領域とその下の地物（`movedRecords` と編集の
 * 後の記録。空いた土地・延びた土地は年ごとに変わる）、上位領域が束ねる下位領域（編集の後の記録。直轄領が途中で形を
 * 変えた年から別の記録にする。集約地物の下位領域は、存在する年の境でも割る）の順に足す。同じ時刻は先に足したものが片の
 * 境になる（`sortUniqueTimes`）。`planner` は区間ごとに 1 度呼ばれ、ほかに要る境を `cutAt` で足してから、片の記録を決める
 * 関数を返す。`movedRecords` は、動いた下位領域の下を辿る記録（居なくなった側は編集の前、延びた側は編集の後）、
 * `movedExistence` はその存在の索引。
 * `existence` は、記録 `after` の存在の索引、`existedBefore` は、編集の前の記録の存在の索引。
 */
function rewriteFrontSpans(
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
        // 集約地物の下位領域が存在する年は、その下の地物の記録で決まり、自分の記録の境と一致するとは限らない。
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

/** 上位領域 `parentId` の 1 つの片で、延びてきた下位領域の所を直轄領から引く記録を決める（書かないなら undefined）。 */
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
  // 上位領域の記録が無い年も、直轄領の記録から引く（上位領域が戻ったときに、延びてきた下位領域と重ならない）。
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
  // 直轄領のすぐ前・すぐ後の記録と同じ土地で、境の頂点もこの年と同じなら、その形（頂点・輪の id ごと）を使う（往復で
  // 元の記録に戻る）。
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
 * 直轄領の別の年の形 `recorded` の頂点が、この年の直轄領 `directDomain` と延びてきた面 `pieces`（`present` はその全部の
 * 頂点）に合うか。合わないのは、同じ id を別の位置で持つとき、この年の直轄領に無い頂点を境に持つとき、この年の直轄領の
 * 境の頂点が無いとき（どれも、隣との共有がこの年だけ切れる）。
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

/** `t` より前に始まり、`t` の直前まで途切れずに続く `id` の記録（無ければ undefined）。 */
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
 * 編集の前 `before` と後 `after` の記録を比べ、下位領域が**前の側へ**上位領域の下に延びた年（開始年を前へ動かした）に、
 * その下位領域の土地を上位領域の直轄領から引く（進め役の仮決定 2026-12-11。面の中に下位領域を描いたときと同じ扱い。
 * 原則 3）。上位領域がその年に 1 枚の面なら引かない（Q2-12a の作り替えが、上位領域の形から下位領域を引いた直轄領を作る）。
 * 直轄領が無い・2 つある・集合演算が断る年は今のまま（下位領域と直轄領の重なりは確定の重なりの確認が聞く）。
 * 直轄領を覆い尽くす年は、直轄領のその年の記録を落とす。何も無ければ `after` をそのまま返す。
 */
export function carveLandFromParents(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): readonly FeatureHistory[] {
  // 消えた系列も数に入るが、編集の後に上位領域の下に居ないので、引く土地を作らない。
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
