// 下位領域が、編集で**前の側の年**に上位領域の下から居なくなったら、その年の土地を上位領域へ返す（問 2 の段 Q2-12b）。
//
// **決まり**（実装計画 `docs/ui-redesign/案/実装計画-2026-12-11-問2.md` §7.3 の段 Q2-12b。原則 3「最初からそう描いたのと
// 同じ結果」から導いた進め役の決めごと）:
//   - 下位領域 X が上位領域 P の下に居た年のうち、編集の後に P の下に居なくなった年で、X が編集の後に初めて P の下に
//     居る年より前の年（前の側）だけを見る。開始年を後ろへ動かすのは「その年には州を描かなかった」と書き直すことで、
//     最初から後の年に描いたのと同じにする。後ろの側（終わりを早める・終わりの側の歴史の錨を削除する）は、州が無く
//     なった出来事なので、空いた所は国の中の空いた所として残す（問 6・「記録が何を持つか」の問 3 の案 1）。編集の後に
//     X が一度も P の下に居ない編集（州の記録が 1 年も残らない・所属を全部外した）は、全部の年からの削除の側の仕事
//     （計画 §7.5）なので、ここでは触らない。
//   - **返す土地**は、その年に X とその下で記録が無くなった末端地物の形のうち、**P の、その年より前のいちばん遅い
//     1 枚の面の記録の中にある所**。州が国の外へはみ出していた所（B193。国もその分広がっていた）は、州を描かなかった
//     なら国ではなかったので返さない。所属変更で外から入れた州は国の土地を取っていないので、何も返らない。X の土地が
//     その年もほかの地物として残る所（X は居て所属だけが変わった・X の下位領域が最上位として残る。仮決定 19）は、
//     空いていないので返さない。P が前の年に 1 枚の面の記録を持たない（最初から集約地物）なら、返さない。
//   - その年に P の下位領域が直轄領だけになるなら、P をその年から 1 枚の面に戻し、直轄領のその年の記録を落とす。
//     1 枚の面の形は、直轄領の形と返した土地を合わせたもの。直轄領が年によって形を変えていれば、P の歴史の錨として
//     写す。合わせた形が基準の 1 枚の面と同じ土地なら、その記録の形（頂点・輪の id ごと）を使う。ただし境の頂点は、
//     その年に残る直轄領と隣が引くものに合わせる（足された頂点を入れ、別の位置へ動いた id を使わない。
//     `year-fitted-shape.ts`）。隣の頂点だけが変わった年でも合うように、隣の記録の境でも割る。
//   - ほかの下位領域が残る年は、P は集約地物のまま、直轄領が返した土地の分だけ広がる。直轄領が無い年は今のまま。
//   - 編集の前から直轄領だけを持つ集約地物だった年には触らない。
//   - 書いた記録が、すぐ前の歴史の錨と同じ中身なら、その歴史の錨を落として前の錨に覆わせる（歴史の錨を増やさない。
//     原則 1。開始年を往復させると、記録が丸ごと元に戻る）。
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
import { createAnchorEntry, normalizeSeries, resolveAt, withUniqueAnchorId, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import type { WorldCoordinate } from '../coordinate';
import {
  commonOptionalOf,
  createLeafFeature,
  FEATURE_KIND,
  isDirectDomainLeaf,
  pruneVertexStore,
  type Feature,
  type LeafFeature,
} from '../feature';
import { referenceLonForMultiPolygon } from '../geo/index';
import { isMultiPolygonEmpty, EMPTY_MULTI_POLYGON, type GeoMultiPolygon } from '../geometry/index';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { asRingId, asVertexId, idToString, type AnchorId, type FeatureId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Shape } from '../ring';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { vertexCoordKey } from '../vertex-weld';

import {
  cutSeries,
  effectiveEnd,
  syncAggregateChildIds,
  mergeIntervals,
  splitSeriesAt,
  subtractIntervals,
  type TimeInterval,
} from '../affiliation/interval-edit';
import { buildDirectDomainShape } from './direct-domain';
import { deterministicMint } from './materialize-over-time';
import { mergeAcrossSeam, sameLandAcrossSeam, shapeKeepsArea, subtractAcrossSeam, uniteAcrossSeam } from './subtract-across-seam';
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

type HistoryIndex = ReadonlyMap<FeatureId, FeatureHistory>;

function indexOf(histories: readonly FeatureHistory[]): HistoryIndex {
  return new Map(histories.map((h) => [h.featureId, h]));
}

/** `t` に効いている `id` の自分の系列の錨と、その錨の `id` の記録（無ければ undefined）。 */
function recordAt(
  index: HistoryIndex,
  id: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const own = index.get(id);
  if (own === undefined) return undefined;
  const r = resolveAt(own.series, t, calendar);
  if (r.kind !== 'present') return undefined;
  const feature = r.entry.anchor.snapshot.features.find((f) => f.id === id);
  return feature === undefined ? undefined : { entry: r.entry, feature };
}

/** 地物 `id` の自分の系列で、直轄領でない記録が上位領域ごとに指している区間。 */
function underIntervals(history: FeatureHistory | undefined, calendar: Calendar): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, TimeInterval[]>();
  if (history === undefined) return out;
  const entries = history.series.entries;
  entries.forEach((entry, i) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
    if (self?.parentId === undefined || self.parentId === self.id || isDirectDomainLeaf(self)) return;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    const list = out.get(self.parentId) ?? [];
    list.push({ start: entry.start, end });
    out.set(self.parentId, list);
  });
  const merged = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, list] of out) merged.set(id, mergeIntervals(list, calendar));
  return merged;
}

/** 前の側で上位領域の下から居なくなった下位領域と、その区間。 */
interface FrontLoss {
  readonly childId: FeatureId;
  readonly intervals: readonly TimeInterval[];
}

/** 編集で入れ替わった系列の持ち主ごとに、前の側で上位領域の下から居なくなった区間を上位領域ごとに集める。 */
function frontLossesByParent(
  before: HistoryIndex,
  after: HistoryIndex,
  changedOwners: readonly FeatureId[],
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly FrontLoss[]> {
  const out = new Map<FeatureId, FrontLoss[]>();
  for (const childId of changedOwners) {
    const was = underIntervals(before.get(childId), calendar);
    if (was.size === 0) continue;
    const now = underIntervals(after.get(childId), calendar);
    for (const [parentId, intervals] of was) {
      const kept = now.get(parentId) ?? [];
      const firstAfter = kept[0]?.start;
      if (firstAfter === undefined) continue;
      const lost = subtractIntervals(intervals, kept, calendar);
      const front = subtractIntervals(lost, [{ start: firstAfter, end: null }], calendar);
      if (front.length === 0) continue;
      const list = out.get(parentId) ?? [];
      list.push({ childId, intervals: front });
      out.set(parentId, list);
    }
  }
  return out;
}

/** 記録の形の土地（解けなければ undefined）。 */
function landOf(feature: LeafFeature, store: VertexStore): GeoMultiPolygon | undefined {
  return resolveLeafShape(feature.shape, store);
}

/** 土地の片（記録の形と、それを解いた土地）。 */
interface LandPiece extends RecordedShape {
  readonly land: GeoMultiPolygon;
}

function landPieceOf(feature: LeafFeature, store: VertexStore): LandPiece | undefined {
  const land = landOf(feature, store);
  return land === undefined ? undefined : { shape: feature.shape, store, land };
}

/**
 * `t` の年に、`id`（編集の前の記録）とその下の末端地物のうち、編集の後にその年の記録が無くなったものの土地。
 * 記録が残る末端地物（所属だけが変わった・最上位として残る）の土地は空いていないので入れない。
 */
function freedUnder(
  id: FeatureId,
  t: TimePoint,
  before: HistoryIndex,
  after: HistoryIndex,
  calendar: Calendar,
  seen: Set<FeatureId>,
  out: LandPiece[],
): void {
  if (seen.has(id)) return;
  seen.add(id);
  const was = recordAt(before, id, t, calendar);
  if (was === undefined) return;
  if (was.feature.kind === FEATURE_KIND.Aggregate) {
    for (const c of was.feature.childIds) freedUnder(c, t, before, after, calendar, seen, out);
    return;
  }
  if (was.feature.kind !== FEATURE_KIND.Leaf || recordAt(after, id, t, calendar) !== undefined) return;
  const piece = landPieceOf(was.feature, was.entry.anchor.snapshot.vertices);
  if (piece !== undefined) out.push(piece);
}

/** 基準の 1 枚の面: `parentId` の、`t` より前に始まるいちばん遅い末端地物の記録。 */
function latestLeafBefore(
  index: HistoryIndex,
  parentId: FeatureId,
  t: TimePoint,
  calendar: Calendar,
): RecordedShape | undefined {
  const entries = index.get(parentId)?.series.entries ?? [];
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]!;
    if (compare(e.start, t, calendar) >= 0) continue;
    const self = e.anchor.snapshot.features.find((f) => f.id === parentId);
    if (self?.kind !== FEATURE_KIND.Leaf) continue;
    return { shape: self.shape, store: e.anchor.snapshot.vertices };
  }
  return undefined;
}

/** 1 つの年の区間で書く記録。 */
type SpanPlan =
  | {
      readonly kind: 'leaf';
      readonly span: TimeInterval;
      readonly directDomainId: FeatureId;
      readonly shape: Shape;
      readonly vertices: readonly Vertex[];
    }
  | {
      /** 直轄領の形を書き換える（返した土地で広げる・延びてきた下位領域の所を引く）。 */
      readonly kind: 'widen';
      readonly span: TimeInterval;
      readonly directDomainId: FeatureId;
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

/** `roots` とその下の地物（編集の前の記録で、区間 `span` のどこかで束ねていたもの）。所属の輪でも止まる。 */
function descendantsWithin(
  roots: readonly FeatureId[],
  span: TimeInterval,
  index: HistoryIndex,
  calendar: Calendar,
): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  const stack = [...roots];
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    const entries = index.get(id)?.series.entries ?? [];
    entries.forEach((entry, i) => {
      if (!overlaps(entry, effectiveEnd(entries, i, calendar), span, calendar)) return;
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      if (self?.kind === FEATURE_KIND.Aggregate) stack.push(...self.childIds);
    });
  }
  return out;
}

/** 区間を `times` で割った片（古い順）。 */
function piecesOf(span: TimeInterval, times: readonly TimePoint[], calendar: Calendar): TimeInterval[] {
  const sorted = [...times].sort((x, y) => compare(x, y, calendar));
  const cuts: TimePoint[] = [];
  for (const t of sorted) if (cuts.length === 0 || compare(cuts[cuts.length - 1]!, t, calendar) !== 0) cuts.push(t);
  const out: TimeInterval[] = [];
  let start = span.start;
  for (const t of cuts) {
    out.push({ start, end: t });
    start = t;
  }
  out.push({ start, end: span.end });
  return out;
}

/** 上位領域 `parentId` の 1 つの片で書く記録を決める（書かないなら undefined）。 */
function planSpan(
  parentId: FeatureId,
  span: TimeInterval,
  losses: readonly FrontLoss[],
  before: HistoryIndex,
  after: HistoryIndex,
  calendar: Calendar,
  neighbourIds: ReadonlySet<FeatureId>,
  minted: MintedVertices,
): SpanPlan | undefined {
  const t = span.start;
  const now = recordAt(after, parentId, t, calendar);
  if (now?.feature.kind !== FEATURE_KIND.Aggregate) return undefined;
  const isDirectDomainOf = (index: HistoryIndex, id: FeatureId): boolean | undefined => {
    const r = recordAt(index, id, t, calendar);
    if (r === undefined || r.feature.parentId !== parentId) return undefined;
    return isDirectDomainLeaf(r.feature);
  };
  // 編集の前から直轄領だけを持つ集約地物だった年には触らない。
  const was = recordAt(before, parentId, t, calendar);
  if (was?.feature.kind === FEATURE_KIND.Aggregate && !was.feature.childIds.some((c) => isDirectDomainOf(before, c) === false)) {
    return undefined;
  }
  const kids = now.feature.childIds.map((c) => ({ id: c, directDomain: isDirectDomainOf(after, c) }));
  const directDomains = kids.filter((k) => k.directDomain === true);
  const others = kids.filter((k) => k.directDomain === false);
  if (directDomains.length !== 1) return undefined;
  const directDomainId = directDomains[0]!.id;
  const dd = recordAt(after, directDomainId, t, calendar);
  if (dd?.feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const ddStore = dd.entry.anchor.snapshot.vertices;
  const ddLand = landOf(dd.feature, ddStore);
  if (ddLand === undefined) return undefined;

  // 空いた土地（この年に P の下から居なくなった下位領域の分）と、基準の 1 枚の面。
  const freed: LandPiece[] = [];
  const seen = new Set<FeatureId>();
  for (const loss of losses) {
    if (!loss.intervals.some((iv) => inside(t, iv, calendar))) continue;
    freedUnder(loss.childId, t, before, after, calendar, seen, freed);
  }
  const directDomain: RecordedShape = { shape: dd.feature.shape, store: ddStore };
  const year: YearRecords = {
    directDomain: citedVertices([directDomain]),
    neighbours: citedVertices(recordedShapesAt(neighbourIds, directDomainId, t, after, calendar)),
    leaving: citedVertices(freed),
  };
  // 基準は、この年を含む居なくなった続きの始まりより前の 1 枚の面を、この年の頂点に合わせたもの。
  const lossStart = lossStartOf(losses, t, calendar);
  const recorded = lossStart === undefined ? undefined : latestLeafBefore(after, parentId, lossStart, calendar);
  const base = recorded === undefined ? undefined : fitShapeToYear(recorded, year, minted.at);
  const baseLand = base === undefined ? undefined : resolveLeafShape(base.shape, base.store);
  if (base !== undefined && baseLand === undefined) return undefined;
  let freedLand: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
  if (base !== undefined) {
    const united = uniteAcrossSeam(
      freed.map((p) => p.land),
      referenceLonForMultiPolygon(ddLand),
    );
    if (united === undefined) return undefined;
    freedLand = united;
  }
  // 空いた土地のうち、その年に残るほかの下位領域（とその下の面）が占める所は返さない（州どうしが重なっていた記録で、
  // 返した土地が残る州と重なっていた。前の版との比べの 1 手）。
  if (!isMultiPolygonEmpty(freedLand) && others.length > 0) {
    const occupied: LandPiece[] = [];
    const seenOthers = new Set<FeatureId>();
    for (const o of others) landUnder(o.id, t, after, calendar, seenOthers, occupied);
    for (const piece of occupied) {
      const rest = subtractAcrossSeam(freedLand, piece.land, []);
      if (rest.kind === 'rejected') return undefined;
      freedLand = rest.kind === 'empty' ? EMPTY_MULTI_POLYGON : rest.shape;
      if (isMultiPolygonEmpty(freedLand)) break;
    }
  }
  const returning = !isMultiPolygonEmpty(freedLand);
  const toLeaf = others.length === 0;
  if (!toLeaf && !returning) return undefined;

  const leafOf = ({ shape, store }: RecordedShape): SpanPlan => ({
    kind: 'leaf',
    span,
    directDomainId,
    shape,
    vertices: verticesOfShape({ shape, store }),
  });
  const ddVertices = [...year.directDomain.byId.values()];
  const baseVertices = base === undefined ? [] : verticesOfShape(base);
  let land = ddLand;
  let area: number | undefined;
  if (returning) {
    // 集合演算が消しても辺へ戻す頂点: 基準の頂点（位置を合わせるために作ったものを除く）と、この年に外周に残るもの。
    const kept = [
      ...baseVertices.filter((v) => base?.created.has(v.id) !== true),
      ...[...ddVertices, ...year.neighbours.byId.values()].filter((v) => belongsOnOutline(v, year)),
    ];
    const merged = mergeAcrossSeam(ddLand, freedLand, baseLand, kept.map((v): WorldCoordinate => v.coordinate));
    if (merged.kind === 'rejected') return undefined;
    land = merged.shape;
    area = merged.area;
  }
  if (toLeaf) {
    // 基準の 1 枚の面と同じ土地なら、その形を使う（頂点が変わっていなければ、描いたときの記録に戻る）。
    if (base !== undefined && baseLand !== undefined && sameLandAcrossSeam(land, baseLand)) return leafOf(base);
    if (!returning) return leafOf(directDomain);
  }
  // 使い回す頂点: 基準の 1 枚の面の頂点を先に置く（国の元の角が州の頂点の id にならず、隣との共有を保つ）。基準の外周との
  // 交点（州がはみ出していた所の境）は、新しく採番する（B193 の交点と同じ）。
  const reuse = [...baseVertices, ...ddVertices, ...[...year.leaving.byId.values()].filter((v) => !citedElsewhere(year.neighbours, v))];
  const built = minted.build(land, reuse);
  if (built === undefined || area === undefined || !shapeKeepsArea(built.shape, built.vertices, area)) return undefined;
  const shared = shareNeighbourVertices(
    { shape: built.shape, store: createVertexStore(built.vertices) },
    year.neighbours,
    directDomain,
  );
  return { kind: toLeaf ? 'leaf' : 'widen', span, directDomainId, shape: shared.shape, vertices: verticesOfShape(shared) };
}

/** `t` を含む、居なくなった続き（下位領域ごとの区間をつないだもの）の始まり。 */
function lossStartOf(losses: readonly FrontLoss[], t: TimePoint, calendar: Calendar): TimePoint | undefined {
  return mergeIntervals(
    losses.flatMap((l) => l.intervals),
    calendar,
  ).find((iv) => inside(t, iv, calendar))?.start;
}

/** `ids` のうち `except` でないものの、`t` に効いている末端地物の記録。 */
function recordedShapesAt(
  ids: ReadonlySet<FeatureId>,
  except: FeatureId,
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
      if (!overlaps(entry, effectiveEnd(entries, i, calendar), span, calendar)) return false;
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      return self?.kind === FEATURE_KIND.Leaf && self.shape.rings.some((r) => r.vertexIds.some((v) => vertexIds.has(v)));
    });
    if (cites) out.add(id);
  }
  return out;
}

/** 歴史の錨（始まりは `entry.start`、効く終わりは `end`）が区間 `span` に重なるか。 */
function overlaps(entry: AnchorEntry, end: TimePoint | null, span: TimeInterval, calendar: Calendar): boolean {
  if (span.end !== null && compare(entry.start, span.end, calendar) >= 0) return false;
  return end === null || compare(end, span.start, calendar) > 0;
}

/** 地物 `id` の、区間 `span` に重なる末端地物の記録が引く頂点を `out` に足す。 */
function addCitedIds(index: HistoryIndex, id: FeatureId, span: TimeInterval, calendar: Calendar, out: Set<VertexId>): void {
  const entries = index.get(id)?.series.entries ?? [];
  entries.forEach((entry, i) => {
    if (!overlaps(entry, effectiveEnd(entries, i, calendar), span, calendar)) return;
    const self = entry.anchor.snapshot.features.find((f) => f.id === id);
    if (self?.kind === FEATURE_KIND.Leaf) for (const ring of self.shape.rings) for (const v of ring.vertexIds) out.add(v);
  });
}

/** 1 つの上位領域に書く形で、新しく採番した頂点。同じ位置には同じ頂点を使う（年ごとに別の id を振らない）。 */
interface MintedVertices {
  readonly at: (place: WorldCoordinate) => Vertex;
  readonly build: (land: GeoMultiPolygon, reuse: readonly Vertex[]) => ReturnType<typeof buildDirectDomainShape>;
}

function mintedVertices(mint: (prefix: string) => string): MintedVertices {
  const byPlace = new Map<string, Vertex>();
  return {
    at: (place) => {
      const key = vertexCoordKey(place);
      const known = byPlace.get(key);
      if (known !== undefined) return known;
      const fresh = createVertex(asVertexId(mint('v')), place);
      byPlace.set(key, fresh);
      return fresh;
    },
    build: (land, reuse) => {
      const known = [...reuse, ...byPlace.values()];
      const knownIds = new Set(known.map((v) => v.id));
      const built = buildDirectDomainShape(
        land,
        { nextVertexId: () => asVertexId(mint('v')), nextRingId: () => asRingId(mint('r')) },
        known,
      );
      for (const v of built?.vertices ?? []) if (!knownIds.has(v.id)) byPlace.set(vertexCoordKey(v.coordinate), v);
      return built;
    },
  };
}

/**
 * 系列を `times` の全部で割る。`t` をまたぐ錨の id は、ふつうは前の片に残る（`splitSeriesAt`）。`keepTail(前の片の始まり, t)`
 * が真なら後ろの片に残し、前の片に新しい id を振る（前の片を書き換えて前の錨へまとめるとき、残る片が元の錨の id を保つ）。
 */
function splitAll(
  series: AnchorSeries,
  ownerId: FeatureId,
  times: readonly TimePoint[],
  calendar: Calendar,
  keepTail: (headStart: TimePoint, t: TimePoint) => boolean = () => false,
): AnchorSeries {
  let out = series;
  for (const t of times) {
    const r = resolveAt(out, t, calendar);
    if (r.kind !== 'present' || compare(r.entry.start, t, calendar) === 0) continue;
    if (!keepTail(r.entry.start, t)) {
      out = splitSeriesAt(out, ownerId, t, calendar);
      continue;
    }
    const straddling = r.entry;
    const head = withUniqueAnchorId(out.entries, createAnchor(deriveAnchorId(ownerId, straddling.start), straddling.anchor.snapshot));
    out = normalizeSeries(
      out.entries.flatMap((e) =>
        e === straddling ? [createAnchorEntry(head, e.start, null), createAnchorEntry(e.anchor, t, e.end)] : [e],
      ),
      calendar,
    );
  }
  return out;
}

function inside(t: TimePoint, span: TimeInterval, calendar: Calendar): boolean {
  return compare(span.start, t, calendar) <= 0 && (span.end === null || compare(t, span.end, calendar) < 0);
}

/** 記録の中身の鍵（輪の id と、輪の始まりの点に依らない。頂点は id と座標で見る）。 */
function recordKey(feature: Feature, store: VertexStore): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
      );
    }
    return value;
  };
  if (feature.kind === FEATURE_KIND.Leaf) {
    const ringIndex = new Map(feature.shape.rings.map((r, i) => [r.id, i]));
    const rings = feature.shape.rings.map((r) => {
      const points = r.vertexIds.map((id) => {
        const c = getVertex(store, id)?.coordinate;
        return `${idToString(id)}@${String(c?.lon)},${String(c?.lat)}`;
      });
      let start = 0;
      points.forEach((p, i) => {
        if (p < points[start]!) start = i;
      });
      return {
        kind: r.kind,
        parent: r.parentRingId === undefined ? null : (ringIndex.get(r.parentRingId) ?? null),
        points: [...points.slice(start), ...points.slice(0, start)],
      };
    });
    return JSON.stringify(canonical({ ...feature, shape: rings }));
  }
  const sorted = feature.kind === FEATURE_KIND.Aggregate ? { ...feature, childIds: [...feature.childIds].map(String).sort() } : feature;
  return JSON.stringify(canonical(sorted));
}

const NO_ANCHOR_IDS: ReadonlySet<AnchorId> = new Set();

/**
 * `ownerId` の系列で、`touched` の区間に始まる錨（区間の終わりで始まる錨も）が、すぐ前の途切れない錨と同じ中身なら、
 * その錨を落として前の錨に覆わせる（歴史の錨を増やさない。原則 1）。中身は輪の id と輪の始まりに依らず、頂点は id と
 * 座標で比べる。`keep` の錨（この編集で利用者が開始年を動かした錨）は落とさない。まとめた錨の id は、`prefer`（編集の前から
 * ある錨）に入る方を残す。存続期間の編集の作り替え
 * （`affiliation/leaf-parent-settle.ts`）も、作り替えた区間にこの 1 本を当てる。純粋。
 */
export function absorbRepeatedAnchors(
  series: AnchorSeries,
  ownerId: FeatureId,
  touched: readonly TimeInterval[],
  calendar: Calendar,
  keep: ReadonlySet<AnchorId> = NO_ANCHOR_IDS,
  prefer: ReadonlySet<AnchorId> = NO_ANCHOR_IDS,
): AnchorSeries {
  const out: AnchorEntry[] = [];
  const hits = (t: TimePoint): boolean =>
    touched.some((span) => inside(t, span, calendar) || (span.end !== null && compare(t, span.end, calendar) === 0));
  for (const entry of series.entries) {
    const prev = out[out.length - 1];
    if (prev !== undefined && !keep.has(entry.anchor.id) && hits(entry.start)) {
      const prevEnd = prev.end ?? entry.start;
      const a = prev.anchor.snapshot.features.find((f) => f.id === ownerId);
      const b = entry.anchor.snapshot.features.find((f) => f.id === ownerId);
      if (
        compare(prevEnd, entry.start, calendar) === 0 &&
        a !== undefined &&
        b !== undefined &&
        recordKey(a, prev.anchor.snapshot.vertices) === recordKey(b, entry.anchor.snapshot.vertices)
      ) {
        // 前の錨がこの編集で新しく割ったもので、後の錨が前からあったものなら、後の錨の id を残す（往復で元の id に戻る）。
        const anchor = !prefer.has(prev.anchor.id) && prefer.has(entry.anchor.id) ? entry.anchor : prev.anchor;
        out[out.length - 1] = { anchor, start: prev.start, end: entry.end };
        continue;
      }
    }
    out.push(entry);
  }
  return out.length === series.entries.length ? series : normalizeSeries(out, calendar);
}

/** 上位領域 `parentId` の系列と直轄領の系列に、片ごとの記録を書く。 */
function applyPlans(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  plans: readonly SpanPlan[],
  calendar: Calendar,
  existing: ReadonlySet<AnchorId>,
): readonly FeatureHistory[] {
  const times = plans.flatMap((p) => (p.span.end === null ? [p.span.start] : [p.span.start, p.span.end]));
  const byDirectDomain = new Map<FeatureId, SpanPlan[]>();
  for (const p of plans) {
    const list = byDirectDomain.get(p.directDomainId) ?? [];
    list.push(p);
    byDirectDomain.set(p.directDomainId, list);
  }
  const planAt = <P extends SpanPlan>(list: readonly P[], t: TimePoint): P | undefined => list.find((p) => inside(t, p.span, calendar));
  const touched = mergeIntervals(
    plans.map((p) => p.span),
    calendar,
  );
  const leafPlans = plans.flatMap((p) => (p.kind === 'leaf' ? [p] : []));

  const out: FeatureHistory[] = [];
  for (const h of histories) {
    if (h.featureId === parentId && leafPlans.length === 0) {
      // 上位領域は書き換えないが、下位領域の一覧を揃えたときに割れた同じ中身の錨をまとめる。
      out.push({ featureId: parentId, series: absorbRepeatedAnchors(h.series, parentId, touched, calendar, NO_ANCHOR_IDS, existing) });
      continue;
    }
    if (h.featureId === parentId) {
      // 1 枚の面に戻す片の後ろが集約地物のまま残るなら、元の錨の id は後ろの片に残す。
      const split = splitAll(
        h.series,
        parentId,
        times,
        calendar,
        (headStart, t) => planAt(leafPlans, headStart) !== undefined && planAt(leafPlans, t) === undefined,
      );
      // 1 枚の面に戻す片が編集の前からある錨の id を持ち、すぐ後ろの集約地物の片がこの編集で割った新しい id なら、id を
      // 入れ替える（所属の揃えが先に割ると、元の id は前の片に残る。前の片は前の錨へまとまって消えるので、元の id を後ろの
      // 片に残す）。
      const ids = split.entries.map((e) => e.anchor.id);
      split.entries.forEach((entry, i) => {
        const next = split.entries[i + 1];
        if (next === undefined || planAt(leafPlans, entry.start) === undefined || planAt(leafPlans, next.start) !== undefined) return;
        if (!existing.has(entry.anchor.id) || existing.has(next.anchor.id)) return;
        const end = effectiveEnd(split.entries, i, calendar);
        if (end === null || compare(end, next.start, calendar) !== 0) return;
        ids[i] = next.anchor.id;
        ids[i + 1] = entry.anchor.id;
      });
      const entries = split.entries.map((raw, i): AnchorEntry => {
        const entry: AnchorEntry =
          ids[i] === raw.anchor.id ? raw : { anchor: createAnchor(ids[i]!, raw.anchor.snapshot), start: raw.start, end: raw.end };
        const plan = planAt(leafPlans, entry.start);
        const self = entry.anchor.snapshot.features.find((f) => f.id === parentId);
        if (plan === undefined || self?.kind !== FEATURE_KIND.Aggregate) return entry;
        const leaf = createLeafFeature(self.id, self.attributes, self.color, plan.shape, commonOptionalOf(self));
        const features = entry.anchor.snapshot.features.map((f) => (f.id === parentId ? leaf : f));
        const vertices = createVertexStore([...entry.anchor.snapshot.vertices.byId.values(), ...plan.vertices]);
        return {
          anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruneVertexStore(vertices, features))),
          start: entry.start,
          end: entry.end,
        };
      });
      out.push({ featureId: parentId, series: absorbRepeatedAnchors(normalizeSeries(entries, calendar), parentId, touched, calendar, NO_ANCHOR_IDS, existing) });
      continue;
    }
    const ddPlans = byDirectDomain.get(h.featureId);
    if (ddPlans === undefined) {
      out.push(h);
      continue;
    }
    const drops = ddPlans.filter((p) => p.kind === 'leaf' || p.kind === 'drop').map((p) => p.span);
    const widens = ddPlans.flatMap((p) => (p.kind === 'widen' ? [p] : []));
    // 落とす片の後ろが残るなら、元の錨の id は後ろの片に残す。
    let series = splitAll(
      h.series,
      h.featureId,
      times,
      calendar,
      (headStart, t) => drops.some((span) => inside(headStart, span, calendar)) && !drops.some((span) => inside(t, span, calendar)),
    );
    if (widens.length > 0) {
      series = normalizeSeries(
        series.entries.map((entry): AnchorEntry => {
          const plan = planAt(widens, entry.start);
          const self = entry.anchor.snapshot.features.find((f) => f.id === h.featureId);
          if (plan === undefined || self?.kind !== FEATURE_KIND.Leaf) return entry;
          const widened: Feature = { ...self, shape: plan.shape };
          const features = entry.anchor.snapshot.features.map((f) => (f.id === h.featureId ? widened : f));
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
    if (drops.length > 0) series = cutSeries(series, h.featureId, drops, calendar);
    series = absorbRepeatedAnchors(series, h.featureId, touched, calendar, NO_ANCHOR_IDS, existing);
    if (series.entries.length > 0) out.push({ featureId: h.featureId, series });
  }
  // 直轄領の記録を落とした片では、上位領域の下位領域の一覧からも外す。
  return plans.some((p) => p.kind === 'drop') ? syncAggregateChildIds(out, [parentId], calendar) : out;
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
  const beforeIndex = indexOf(before);
  const afterIndex = indexOf(after);
  const changed: FeatureId[] = [];
  for (const h of after) if (beforeIndex.get(h.featureId) !== h) changed.push(h.featureId);
  for (const h of before) if (!afterIndex.has(h.featureId)) changed.push(h.featureId);
  if (changed.length === 0) return after;
  const losses = frontLossesByParent(beforeIndex, afterIndex, changed, calendar);
  if (losses.size === 0) return after;

  // 採番は要るときに 1 度だけ作る（記録の全部の id を集めるので、何も返さない編集では作らない）。
  let minted: ((prefix: string) => string) | undefined;
  const mint = (prefix: string): string => {
    minted ??= deterministicMint({ histories: after }, avoidIds);
    return minted(prefix);
  };
  let existing: ReadonlySet<AnchorId> | undefined;
  let histories = after;
  for (const [parentId, list] of losses) {
    const parent = afterIndex.get(parentId);
    if (parent === undefined) continue;
    const plans: SpanPlan[] = [];
    const minted = mintedVertices(mint);
    for (const span of mergeIntervals(
      list.flatMap((l) => l.intervals),
      calendar,
    )) {
      const times: TimePoint[] = [];
      const outlineIds = new Set<VertexId>();
      boundariesWithin(parent.series, span, calendar, times);
      // 居なくなった下位領域と、その下の地物（郡・州の直轄領）の、編集の前と後の記録の境でも割る（空いた土地は年ごとに変わる）。
      for (const id of descendantsWithin(
        list.map((l) => l.childId),
        span,
        beforeIndex,
        calendar,
      )) {
        addCitedIds(beforeIndex, id, span, calendar, outlineIds);
        boundariesWithin(beforeIndex.get(id)?.series, span, calendar, times);
        boundariesWithin(afterIndex.get(id)?.series, span, calendar, times);
      }
      // 区間の中で上位領域が束ねる下位領域（直轄領も）の記録の境でも割る（直轄領が途中で形を変えた年から別の記録にする）。
      const kids = new Set<FeatureId>();
      parent.series.entries.forEach((entry, i) => {
        if (!overlaps(entry, effectiveEnd(parent.series.entries, i, calendar), span, calendar)) return;
        const self = entry.anchor.snapshot.features.find((f) => f.id === parentId);
        if (self?.kind === FEATURE_KIND.Aggregate) for (const c of self.childIds) kids.add(c);
      });
      for (const c of kids) {
        addCitedIds(afterIndex, c, span, calendar, outlineIds);
        boundariesWithin(afterIndex.get(c)?.series, span, calendar, times);
      }
      // 境の頂点を引く隣の記録の境でも割る（隣の角が動いた・境に頂点が足された年から別の記録にする）。
      const recorded = latestLeafBefore(afterIndex, parentId, span.start, calendar);
      for (const ring of recorded?.shape.rings ?? []) for (const v of ring.vertexIds) outlineIds.add(v);
      const neighbourIds = leavesCitingWithin(outlineIds, span, parentId, afterIndex, calendar);
      for (const id of neighbourIds) boundariesWithin(afterIndex.get(id)?.series, span, calendar, times);
      for (const piece of piecesOf(span, times, calendar)) {
        const plan = planSpan(parentId, piece, list, beforeIndex, afterIndex, calendar, neighbourIds, minted);
        if (plan !== undefined) plans.push(plan);
      }
    }
    if (plans.length > 0) {
      existing ??= new Set(before.flatMap((h) => h.series.entries.map((e) => e.anchor.id)));
      histories = applyPlans(histories, parentId, plans, calendar, existing);
    }
  }
  return histories;
}

/**
 * 編集で入れ替わった系列の持ち主ごとに、**前の側で新しく上位領域の下に居るようになった区間**（編集の前に初めて上位領域の
 * 下に居た年より前へ延びた分）を、上位領域ごとに集める。編集の前に一度も上位領域の下に居なかった地物は数えない。
 */
function frontGainsByParent(
  before: HistoryIndex,
  after: HistoryIndex,
  changedOwners: readonly FeatureId[],
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly FrontLoss[]> {
  const out = new Map<FeatureId, FrontLoss[]>();
  for (const childId of changedOwners) {
    const now = underIntervals(after.get(childId), calendar);
    if (now.size === 0) continue;
    const was = underIntervals(before.get(childId), calendar);
    for (const [parentId, intervals] of now) {
      const kept = was.get(parentId) ?? [];
      const firstBefore = kept[0]?.start;
      if (firstBefore === undefined) continue;
      const gained = subtractIntervals(intervals, kept, calendar);
      const front = subtractIntervals(gained, [{ start: firstBefore, end: null }], calendar);
      if (front.length === 0) continue;
      const list = out.get(parentId) ?? [];
      list.push({ childId, intervals: front });
      out.set(parentId, list);
    }
  }
  return out;
}

/** `t` の年に `id`（`index` の記録）とその下にある末端地物の土地。 */
function landUnder(
  id: FeatureId,
  t: TimePoint,
  index: HistoryIndex,
  calendar: Calendar,
  seen: Set<FeatureId>,
  out: LandPiece[],
): void {
  if (seen.has(id)) return;
  seen.add(id);
  const r = recordAt(index, id, t, calendar);
  if (r === undefined) return;
  if (r.feature.kind === FEATURE_KIND.Aggregate) {
    for (const c of r.feature.childIds) landUnder(c, t, index, calendar, seen, out);
    return;
  }
  if (r.feature.kind !== FEATURE_KIND.Leaf) return;
  const piece = landPieceOf(r.feature, r.entry.anchor.snapshot.vertices);
  if (piece !== undefined) out.push(piece);
}

/** 上位領域 `parentId` の 1 つの片で、延びてきた下位領域の所を直轄領から引く記録を決める（書かないなら undefined）。 */
function planCarve(
  parentId: FeatureId,
  span: TimeInterval,
  gains: readonly FrontLoss[],
  after: HistoryIndex,
  calendar: Calendar,
  minted: MintedVertices,
): SpanPlan | undefined {
  const t = span.start;
  const now = recordAt(after, parentId, t, calendar);
  if (now?.feature.kind !== FEATURE_KIND.Aggregate) return undefined;
  const directDomains = now.feature.childIds.filter((c) => {
    const r = recordAt(after, c, t, calendar);
    return r !== undefined && r.feature.parentId === parentId && isDirectDomainLeaf(r.feature);
  });
  if (directDomains.length !== 1) return undefined;
  const directDomainId = directDomains[0]!;
  const dd = recordAt(after, directDomainId, t, calendar);
  if (dd?.feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const ddStore = dd.entry.anchor.snapshot.vertices;
  const ddLand = landOf(dd.feature, ddStore);
  if (ddLand === undefined) return undefined;

  const pieces: LandPiece[] = [];
  const seen = new Set<FeatureId>();
  for (const gain of gains) {
    if (gain.intervals.some((iv) => inside(t, iv, calendar))) landUnder(gain.childId, t, after, calendar, seen, pieces);
  }
  if (pieces.length === 0) return undefined;
  const clip = uniteAcrossSeam(
    pieces.map((p) => p.land),
    referenceLonForMultiPolygon(ddLand),
  );
  if (clip === undefined) return undefined;
  const directDomain: RecordedShape = { shape: dd.feature.shape, store: ddStore };
  const present = citedVertices([directDomain, ...pieces]);
  const reuse = [...present.byId.values()];
  const carved = subtractAcrossSeam(
    ddLand,
    clip,
    reuse.map((v): WorldCoordinate => v.coordinate),
  );
  if (carved.kind === 'rejected') return undefined;
  if (carved.kind === 'empty') return { kind: 'drop', span, directDomainId };
  if (sameLandAcrossSeam(carved.shape, ddLand)) return undefined;
  // 直轄領のすぐ前・すぐ後の記録と同じ土地で、境の頂点もこの年と同じなら、その形（頂点・輪の id ごと）を使う（往復で
  // 元の記録に戻る）。
  const neighbours = [
    span.end === null ? undefined : recordAt(after, directDomainId, span.end, calendar),
    latestRecordBefore(after, directDomainId, t, calendar),
  ];
  for (const n of neighbours) {
    if (n?.feature.kind !== FEATURE_KIND.Leaf || !isDirectDomainLeaf(n.feature)) continue;
    const recorded = landPieceOf(n.feature, n.entry.anchor.snapshot.vertices);
    if (recorded === undefined || !sameLandAcrossSeam(carved.shape, recorded.land)) continue;
    if (!fitsYear(recorded, directDomain, pieces, present)) continue;
    return { kind: 'widen', span, directDomainId, shape: recorded.shape, vertices: verticesOfShape(recorded) };
  }
  const built = minted.build(carved.shape, reuse);
  if (built === undefined || !shapeKeepsArea(built.shape, built.vertices, carved.area)) return undefined;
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
  const beforeIndex = indexOf(before);
  const afterIndex = indexOf(after);
  const changed: FeatureId[] = [];
  for (const h of after) if (beforeIndex.get(h.featureId) !== h) changed.push(h.featureId);
  if (changed.length === 0) return after;
  const gains = frontGainsByParent(beforeIndex, afterIndex, changed, calendar);
  if (gains.size === 0) return after;

  let minted: ((prefix: string) => string) | undefined;
  const mint = (prefix: string): string => {
    minted ??= deterministicMint({ histories: after }, avoidIds);
    return minted(prefix);
  };
  let existing: ReadonlySet<AnchorId> | undefined;
  let histories = after;
  for (const [parentId, list] of gains) {
    const parent = afterIndex.get(parentId);
    if (parent === undefined) continue;
    const plans: SpanPlan[] = [];
    const minted = mintedVertices(mint);
    for (const span of mergeIntervals(
      list.flatMap((l) => l.intervals),
      calendar,
    )) {
      const times: TimePoint[] = [];
      boundariesWithin(parent.series, span, calendar, times);
      for (const id of descendantsWithin(
        list.map((l) => l.childId),
        span,
        afterIndex,
        calendar,
      )) {
        boundariesWithin(afterIndex.get(id)?.series, span, calendar, times);
      }
      const kids = new Set<FeatureId>();
      parent.series.entries.forEach((entry, i) => {
        if (!overlaps(entry, effectiveEnd(parent.series.entries, i, calendar), span, calendar)) return;
        const self = entry.anchor.snapshot.features.find((f) => f.id === parentId);
        if (self?.kind === FEATURE_KIND.Aggregate) for (const c of self.childIds) kids.add(c);
      });
      for (const c of kids) boundariesWithin(afterIndex.get(c)?.series, span, calendar, times);
      for (const piece of piecesOf(span, times, calendar)) {
        const plan = planCarve(parentId, piece, list, afterIndex, calendar, minted);
        if (plan !== undefined) plans.push(plan);
      }
    }
    if (plans.length > 0) {
      existing ??= new Set(before.flatMap((h) => h.series.entries.map((e) => e.anchor.id)));
      histories = applyPlans(histories, parentId, plans, calendar, existing);
    }
  }
  return histories;
}
