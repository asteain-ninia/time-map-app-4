// 重なりの解決で、確定の前は国の土地だったのにどの面情報のものでもなくなった所を、国の直轄領に入れる。
//
// 重なりの解決で削る形は、残す面のその年の形に沿う。残す面の境がより新しい年に動くと、削られた面は古い年の境で切られた
// まま残り、間の土地が空くことがある。直轄領は、描いた面を解決の前の形のまま差し引いて作ってあるので、その土地を
// 持っていない。直轄領は上位領域の土地の残りなので（要件定義書の原則 7）、空いた所は直轄領になる。
//
// **決まり**
//   - 入れるのは、解決が削った所のうち、確定の前の国の土地で、解決の後に効いている面が 1 つも無い所だけ。描いた形・動かした
//     形そのものが空けた所、もとから空いていた所、残した隣国が占める所には触らない。
//   - 座標の丸めだけでできる細い片は入れない。
//   - 直轄領の無い年に直轄領を足すのは、確定の前のその年に、国が 1 枚の面だったか、直轄領を持っていたときだけ。州だけで
//     全域を覆っていた国には、直轄領を新しく作らない。その国を束ねる連合の直轄領にも入れない。
//   - 足す直轄領は、確定の前のその年に居た直轄領にする（番号・名前・色・利用者が付けた印）。国は年ごとに別の番号の
//     直轄領を持てるので、ほかの年の直轄領を延ばさない。その番号の記録が解決の後のその年にあれば、足さない。
//   - 直轄領の歴史の錨は、入れる土地がある年の境だけで分け、1 つ古い歴史の錨と中身が同じになればまとめる。
//
// 集合演算が断る年は、今の記録のままにする。純粋。

import type { AnchorEntry } from '../anchor-series';
import { collapseRecords } from '../affiliation/own-series';
import { boundariesOf, changedHistoryIds, presenceOf, type TimeInterval } from '../affiliation/series-intervals';
import { withAncestors } from '../affiliation/vacated-aggregates';
import type { WorldCoordinate } from '../coordinate';
import { FEATURE_KIND, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { restoreDroppedPoints } from '../geo/long-edge';
import { alignMultiPolygon, LONGITUDE_PERIOD, referenceLonForMultiPolygon, unwrapRingClosed } from '../geo/seam';
import { QUANTIZE_SCALE, quantizedEqual, toCell } from '../geometry/quantize';
import { existenceIndexOf, existingSliceAt, type ExistenceIndex, type Slice } from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { shapeCirclesWorld } from '../ring';
import { sameRecordedShape } from '../shape-record';
import type { Calendar } from '../time/calendar';
import { compare, sortUniqueTimes } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { syncDirectDomainLooks } from './direct-domain-follow';
import { EMPTY_LAND, isEmptyLand, mergeLand, sameLand, shapeKeepsLand, subtractLand, uniteLands, type Land, type LandResult } from './land';
import { collectRawIds, deterministicMint, directDomainToReuse, type HistoriesHolder } from './materialize-over-time';
import {
  absentDirectDomainOf,
  deepestOf,
  indexOf,
  landPieceOf,
  NO_DIRECT_DOMAIN,
  recordAt,
  rewriteFrontSpans,
  shareCrossings,
  type AbsentDirectDomain,
  type FrontSpan,
  type HistoryIndex,
  type LandPiece,
  type SpanPlan,
} from './return-land';
import { subtractAcrossSeam } from './subtract-across-seam';
import { belongsOnOutline, citedElsewhere, citedVertices, shareNeighbourVertices, verticesOfShape, type RecordedShape, type YearRecords } from './year-fitted-shape';

/** 重なりの解決の前後の記録。 */
export interface ResolvedRecords {
  /** 確定の前。 */
  readonly before: readonly FeatureHistory[];
  /** 案を当てた直後（解決の前）。 */
  readonly trial: readonly FeatureHistory[];
  /** 解決の後。 */
  readonly after: readonly FeatureHistory[];
}

/** 緯度の範囲と、連続の経度の範囲。`everywhere` は、世界を一周する輪を持つ面（経度では絞らない）。 */
interface Extent {
  readonly south: number;
  readonly north: number;
  readonly west: number;
  readonly east: number;
  readonly everywhere: boolean;
}

/** 接する面を落とさないための余白（度）。 */
const EXTENT_MARGIN = 1e-6;

function extentsOf(leaf: LeafFeature, store: VertexStore): Extent[] {
  const everywhere = shapeCirclesWorld(leaf.shape);
  return leaf.shape.rings.flatMap((ring) => {
    const at = unwrapRingClosed(ring.vertexIds.flatMap((id) => store.byId.get(id)?.coordinate ?? []));
    if (at.length === 0) return [];
    let [south, north, west, east] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { lon, lat } of at) {
      south = Math.min(south, lat);
      north = Math.max(north, lat);
      west = Math.min(west, lon);
      east = Math.max(east, lon);
    }
    // 一周の輪は、極までの全部を覆うことがある。
    return [everywhere ? { south: -90, north: 90, west, east, everywhere } : { south, north, west, east, everywhere }];
  });
}

function extentsTouch(a: Extent, b: Extent): boolean {
  if (a.south > b.north + EXTENT_MARGIN || b.south > a.north + EXTENT_MARGIN) return false;
  if (a.everywhere || b.everywhere) return true;
  // b の西端を、a の東端から西へ 1 周の中へ寄せる。
  const shift = Math.floor((a.east + EXTENT_MARGIN - b.west) / LONGITUDE_PERIOD) * LONGITUDE_PERIOD;
  return b.east + shift >= a.west - EXTENT_MARGIN;
}

const leafIn = (entry: AnchorEntry, id: FeatureId): LeafFeature | undefined => {
  const f = entry.anchor.snapshot.features.find((x) => x.id === id);
  return f?.kind === FEATURE_KIND.Leaf ? f : undefined;
};

/** 解決で形が変わった（または無くなった）面 1 つの、その区間。 */
interface Trimmed {
  readonly id: FeatureId;
  readonly intervals: readonly TimeInterval[];
}

function trimmedFaces(trial: HistoryIndex, after: HistoryIndex, ids: readonly FeatureId[], calendar: Calendar): Trimmed[] {
  return ids.flatMap((id) => {
    const tried = trial.get(id);
    if (tried === undefined) return [];
    const times = sortUniqueTimes(
      [tried.series, ...(after.get(id) === undefined ? [] : [after.get(id)!.series])].flatMap((series) =>
        [...series.entries.map((e) => e.start), ...boundariesOf(presenceOf(series, calendar))]),
      calendar,
    );
    const intervals = times.flatMap((start, i): TimeInterval[] => {
      const was = recordAt(trial, id, start, calendar);
      if (was?.feature.kind !== FEATURE_KIND.Leaf) return [];
      const now = recordAt(after, id, start, calendar);
      const same = now?.feature.kind === FEATURE_KIND.Leaf &&
        sameRecordedShape(was.feature, was.entry.anchor.snapshot.vertices, now.feature, now.entry.anchor.snapshot.vertices);
      return same ? [] : [{ start, end: times[i + 1] ?? null }];
    });
    return intervals.length === 0 ? [] : [{ id, intervals }];
  });
}

/** 1 つの年の断面で、地物の上位領域を下から順にたどる。 */
function chainOf(slice: ReadonlyMap<FeatureId, Feature>, id: FeatureId): readonly FeatureId[] {
  const out: FeatureId[] = [];
  for (let at: FeatureId | undefined = id; at !== undefined && !out.includes(at); at = slice.get(at)?.parentId) out.push(at);
  return out;
}

/** 断面の末端地物と、その歴史の錨の頂点。 */
interface LeafAt {
  readonly leaf: LeafFeature;
  readonly store: VertexStore;
}

const leavesOf = (slice: Slice): LeafAt[] =>
  slice.entries.flatMap(({ features, vertices }) =>
    features.flatMap((f) => (f.kind === FEATURE_KIND.Leaf ? [{ leaf: f, store: vertices }] : [])));
const byIdOf = (slice: Slice): ReadonlyMap<FeatureId, Feature> => new Map(slice.features.map((f) => [f.id, f] as const));

/** 土地から、座標の丸めだけでできる細い片を除く。 */
function withoutSlivers(land: Land): Land {
  if (land.kind === 'planar') {
    const shape = land.shape.filter((piece) => !sameLand({ kind: 'planar', shape: [piece] }, EMPTY_LAND));
    return shape.length === land.shape.length ? land : { kind: 'planar', shape };
  }
  const shape = land.shape.filter((piece) => !sameLand({ kind: 'world', shape: [piece] }, EMPTY_LAND));
  return shape.length === land.shape.length ? land : { kind: 'world', shape };
}

/** 交点を丸めた角が、もとの角から離れうる目盛りの数。 */
const ROUNDED_CORNER_CELLS = 2;

/**
 * 空いた所の角のうち、まわりの面の頂点から丸めの分だけ離れたものを、その頂点に重ねる。細くとがった先は、差の計算で
 * もとの角の 1 目盛り隣に角ができる。そのまま境に入れると、隣の輪郭が自分自身と交わる。
 */
function onKnownCorners(land: Land, known: readonly Vertex[]): Land {
  if (land.kind !== 'planar') return land;
  const cells = known.map((v) => ({ x: toCell(v.coordinate.lon), y: toCell(v.coordinate.lat) }));
  const turn = toCell(LONGITUDE_PERIOD);
  const settle = (c: WorldCoordinate): WorldCoordinate => {
    const [x, y] = [toCell(c.lon), toCell(c.lat)];
    let best: { readonly dx: number; readonly dy: number; readonly far: number } | undefined;
    for (const k of cells) {
      const dy = k.y - y;
      if (Math.abs(dy) > ROUNDED_CORNER_CELLS) continue;
      const dx = k.x - x - Math.round((k.x - x) / turn) * turn;
      const far = Math.max(Math.abs(dx), Math.abs(dy));
      if (far <= ROUNDED_CORNER_CELLS && (best === undefined || far < best.far)) best = { dx, dy, far };
    }
    return best === undefined || best.far === 0 ? c : { lon: (x + best.dx) / QUANTIZE_SCALE, lat: (y + best.dy) / QUANTIZE_SCALE };
  };
  const shape = land.shape.flatMap((piece) => {
    const rings = piece.flatMap((ring, i) => {
      const moved = ring.map(settle).filter((c, k, all) => !quantizedEqual(c, all[(k + all.length - 1) % all.length]!));
      return moved.length < 3 ? (i === 0 ? [[]] : []) : [moved];
    });
    return rings[0]!.length === 0 ? [] : [rings];
  });
  return { kind: 'planar', shape };
}

/**
 * `land` に `fill` を足す。接する辺の角は、丸めの分だけ相手の辺から離れていることがある。そのまま足すと、辺に沿った針が
 * できて計算が断られるので、先に両方の辺へ相手の角を入れておく。
 */
function addTouching(land: Land, fill: Land, keep: readonly WorldCoordinate[]): LandResult {
  if (land.kind !== 'planar' || fill.kind !== 'planar' || isEmptyLand(land)) return mergeLand(land, fill, undefined, keep);
  const near = alignMultiPolygon(fill.shape, referenceLonForMultiPolygon(land.shape));
  const tolerance = { toleranceCells: ROUNDED_CORNER_CELLS };
  const [base, added] = [
    restoreDroppedPoints(land.shape, near.flat(2), tolerance),
    restoreDroppedPoints(near, land.shape.flat(2), tolerance),
  ];
  return mergeLand({ kind: 'planar', shape: base }, { kind: 'planar', shape: added }, undefined, keep);
}

/** `land` から `clips` を順に引く。集合演算が断れば undefined。 */
function subtractAll(land: Land, clips: readonly LandPiece[]): Land | undefined {
  let rest = land;
  for (const clip of clips) {
    if (isEmptyLand(rest)) return EMPTY_LAND;
    if (rest.kind === 'planar' && clip.land.kind === 'planar') {
      // 接するだけの面との差も丸めで壊れることがあるので、重なりの解決の削りと同じ組み直しを使う。
      const cut = subtractAcrossSeam(rest.shape, clip.land.shape, [], undefined, { allowCollapsedTrimTriangle: true });
      if (cut.kind === 'rejected') return undefined;
      rest = cut.kind === 'empty' ? EMPTY_LAND : { kind: 'planar', shape: cut.shape };
      continue;
    }
    const cut = subtractLand(rest, clip.land, []);
    if (cut.kind === 'rejected') return undefined;
    rest = cut.kind === 'empty' ? EMPTY_LAND : cut.land;
  }
  return withoutSlivers(rest);
}

/** 全部の年の計画で変わらない入力。 */
interface FillContext {
  readonly records: ResolvedRecords;
  readonly trial: HistoryIndex;
  readonly current: readonly FeatureHistory[];
  readonly index: HistoryIndex;
  readonly calendar: Calendar;
}

/** 1 つの年に、空いた土地と直轄領の形を決める材料。 */
interface FillYear {
  /** 解決で形が変わった面の、解決の前と後（後に無ければ undefined）。 */
  readonly trimmed: readonly { readonly was: LeafAt; readonly now: LeafAt | undefined }[];
  /** 解決の後に効いている、近くの面。 */
  readonly present: readonly LeafAt[];
  /** 確定の前の国の土地を持っていた、近くの面。 */
  readonly own: readonly LeafAt[];
  readonly directDomain: LeafAt | undefined;
  /** 直轄領が無い年に戻す、この編集で居なくなった直轄領の記録（国が 1 枚の面だった年は undefined）。 */
  readonly removed: LeafFeature | undefined;
}

const leafAt = (index: HistoryIndex, id: FeatureId, t: TimePoint, calendar: Calendar): LeafAt | undefined => {
  const r = recordAt(index, id, t, calendar);
  return r?.feature.kind === FEATURE_KIND.Leaf ? { leaf: r.feature, store: r.entry.anchor.snapshot.vertices } : undefined;
};

/** 上位領域 `parentId` の年 `t` の材料を集める。直轄領に入れない年なら undefined。 */
function fillYearAt({ records, trial, current, index, calendar }: FillContext, { parentId, changes }: FrontSpan, t: TimePoint): FillYear | undefined {
  const slice = existingSliceAt(current, t, calendar);
  const now = byIdOf(slice);
  if (now.get(parentId)?.kind !== FEATURE_KIND.Aggregate) return undefined;
  const sliceBefore = existingSliceAt(records.before, t, calendar);
  const before = byIdOf(sliceBefore);
  const domains = slice.features.filter((f) => isDirectDomainLeaf(f) && f.parentId === parentId);
  if (domains.length > 1) return undefined;
  const tried = byIdOf(existingSliceAt(records.trial, t, calendar));
  let removed: LeafFeature | undefined;
  if (domains.length === 0) {
    const ownDomains = (features: Iterable<Feature>): LeafFeature[] =>
      [...features].filter((f): f is LeafFeature => isDirectDomainLeaf(f) && f.parentId === parentId);
    const had = ownDomains(before.values());
    if (had.length > 1 || (had.length === 0 && before.get(parentId)?.kind !== FEATURE_KIND.Leaf)) return undefined;
    // 国が 1 枚の面だった年は、案を当てたときにできた直轄領を使う。
    removed = had[0] ?? ownDomains(tried.values())[0];
    if (removed !== undefined && recordAt(index, removed.id, t, calendar) !== undefined) return undefined;
  }
  const directDomain = domains[0] === undefined ? undefined : leafAt(index, domains[0].id, t, calendar);
  if (domains.length > 0 && directDomain === undefined) return undefined;

  const trimmed = changes.flatMap(({ childId, intervals }) => {
    if (!intervals.some((iv) => compare(iv.start, t, calendar) <= 0 && (iv.end === null || compare(t, iv.end, calendar) < 0))) return [];
    const was = leafAt(trial, childId, t, calendar);
    return was === undefined ? [] : [{ was, now: leafAt(index, childId, t, calendar) }];
  });
  if (trimmed.length === 0) return undefined;
  const near = trimmed.flatMap(({ was }) => extentsOf(was.leaf, was.store));
  const nearby = ({ leaf, store }: LeafAt): boolean => extentsOf(leaf, store).some((a) => near.some((b) => extentsTouch(a, b)));

  // 確定で所属の変わった面は、変わった後の国の土地と数える。土地は、いちばん下の段の国のものと数える（国の土地を、
  // その国を束ねる連合の直轄領に移さない）。
  const belonged = ({ leaf }: LeafAt): boolean => {
    const owners = chainOf(tried.has(leaf.id) ? tried : before, leaf.id);
    const owner = owners.find((id) => now.get(id)?.kind === FEATURE_KIND.Aggregate);
    return owner === undefined ? !owners.some((id) => tried.has(id)) : owner === parentId;
  };
  return {
    trimmed,
    present: leavesOf(slice).filter(nearby),
    own: leavesOf(sliceBefore).filter((at) => belonged(at) && nearby(at)),
    directDomain,
    removed,
  };
}

const sameLeafAt = (a: LeafAt | undefined, b: LeafAt | undefined): boolean =>
  a === undefined || b === undefined ? a === b : a.leaf.id === b.leaf.id && sameRecordedShape(a.leaf, a.store, b.leaf, b.store);
const sameLeaves = (a: readonly LeafAt[], b: readonly LeafAt[]): boolean => a.length === b.length && a.every((x, i) => sameLeafAt(x, b[i]));
const sameFillYear = (a: FillYear, b: FillYear): boolean =>
  sameLeafAt(a.directDomain, b.directDomain) &&
  a.removed?.id === b.removed?.id &&
  sameLeaves(a.present, b.present) &&
  sameLeaves(a.own, b.own) &&
  a.trimmed.length === b.trimmed.length &&
  a.trimmed.every((x, i) => sameLeafAt(x.was, b.trimmed[i]!.was) && sameLeafAt(x.now, b.trimmed[i]!.now));

const landPiecesOf = (leaves: readonly LeafAt[]): LandPiece[] => leaves.flatMap(({ leaf, store }) => landPieceOf(leaf, store) ?? []);

/** 空いた土地を入れた直轄領の形を決める（入れる土地が無ければ undefined）。 */
function filledDirectDomain(year: FillYear, t: TimePoint, directDomainId: () => FeatureId, minted: FrontSpan['minted'], { index, calendar }: FillContext): RecordedShape | undefined {
  // 解決が削った所。
  const lost: LandPiece[] = [];
  const released: Land[] = [];
  for (const { was, now } of year.trimmed) {
    const piece = landPieceOf(was.leaf, was.store);
    if (piece === undefined) continue;
    const rest = subtractAll(piece.land, now === undefined ? [] : landPiecesOf([now]));
    if (rest === undefined) return undefined;
    if (isEmptyLand(rest)) continue;
    lost.push(piece);
    released.push(rest);
  }
  if (released.length === 0) return undefined;

  // そのうち、解決の後に効いている面が 1 つも無い所。
  const united = uniteLands(released, released[0]!);
  if (united === undefined) return undefined;
  const empty = subtractAll(united, landPiecesOf(year.present));
  if (empty === undefined || isEmptyLand(empty)) return undefined;

  // そのうち、確定の前の国の土地。
  const own = landPiecesOf(year.own);
  if (own.length === 0) return undefined;
  const land = uniteLands(own.map((p) => p.land), own[0]!.land);
  if (land === undefined) return undefined;
  const within = mergeLand(EMPTY_LAND, empty, land, []);
  if (within.kind !== 'ok') return undefined;
  const around = [...citedVertices(year.present.map(({ leaf, store }) => ({ shape: leaf.shape, store }))).byId.values()];
  const fill = withoutSlivers(onKnownCorners(within.land, around));
  if (isEmptyLand(fill)) return undefined;

  // 直轄領に足す。
  const directDomain = year.directDomain === undefined ? NO_DIRECT_DOMAIN : landPieceOf(year.directDomain.leaf, year.directDomain.store);
  if (directDomain === undefined) return undefined;
  const cited: YearRecords = {
    directDomain: citedVertices([directDomain]),
    neighbours: citedVertices(year.present.flatMap(({ leaf, store }) => (leaf.id === year.directDomain?.leaf.id ? [] : [{ shape: leaf.shape, store }]))),
    leaving: citedVertices(lost),
  };
  const ddVertices = [...cited.directDomain.byId.values()];
  const keep = [...ddVertices, ...cited.neighbours.byId.values()].filter((v) => belongsOnOutline(v, cited));
  const merged = addTouching(directDomain.land, fill, keep.map((v): WorldCoordinate => v.coordinate));
  if (merged.kind !== 'ok' || sameLand(merged.land, directDomain.land)) return undefined;
  const reuse = [
    ...ddVertices,
    ...[...cited.neighbours.byId.values()].filter((v) => !citedElsewhere(cited.directDomain, v)),
    ...[...cited.leaving.byId.values()].filter((v) => !citedElsewhere(cited.neighbours, v) && !citedElsewhere(cited.directDomain, v)),
  ];
  const id = directDomainId();
  const built = minted.build(merged.land, reuse, { ownerId: id, at: t, directDomain: { ...directDomain, id }, index, calendar });
  if (built === undefined || !shapeKeepsLand(built, merged.land)) return undefined;
  return shareNeighbourVertices({ shape: built.shape, store: createVertexStore(built.vertices) }, cited.neighbours, directDomain, minted.at);
}

/**
 * 上位領域の年の区間ごとに、空いた土地を直轄領に入れる記録を決める関数を返す（入れる土地が無い区間では undefined）。
 * 歴史の錨が変わっても、形の材料が 1 つ古い区間と同じなら、集合演算をやり直さずに同じ形を使う。
 */
function fillPlanner(context: FillContext, front: FrontSpan, absent: AbsentDirectDomain): (span: TimeInterval) => SpanPlan | undefined {
  let last: { readonly year: FillYear; readonly filled: RecordedShape | undefined } | undefined;
  return (span) => {
    const t = span.start;
    const year = fillYearAt(context, front, t);
    if (year === undefined) return undefined;
    const directDomainId = (): FeatureId => year.directDomain?.leaf.id ?? year.removed?.id ?? absent.id();
    if (last === undefined || !sameFillYear(last.year, year)) last = { year, filled: filledDirectDomain(year, t, directDomainId, front.minted, context) };
    const { filled } = last;
    if (filled === undefined) return undefined;
    const parent = recordAt(context.index, front.parentId, t, context.calendar)?.feature;
    if (year.directDomain === undefined && parent === undefined) return undefined;
    return {
      kind: 'widen',
      span,
      directDomainId: directDomainId(),
      shape: filled.shape,
      vertices: verticesOfShape(filled),
      ...(year.directDomain !== undefined || parent === undefined ? {} : { insertFeature: year.removed === undefined ? absent.featureAt(parent, filled.shape, t) : { ...year.removed, shape: filled.shape } }),
    };
  };
}

/** 上位領域のうち、下の段から先に見る順。 */
function deepestFirst(ids: Iterable<FeatureId>, existence: ExistenceIndex): FeatureId[] {
  const left = new Set(ids);
  const out: FeatureId[] = [];
  for (let next = deepestOf([...left], existence); next !== undefined; next = deepestOf([...left], existence)) {
    left.delete(next);
    out.push(next);
  }
  return out;
}

/**
 * 重なりの解決の後の記録 `records.after` で、空いた国の土地を直轄領に入れる（先頭の注記）。入れる所が無ければ
 * `records.after` をそのまま返す。`project` は、新しい頂点・輪の採番で避ける id を持つ記録。
 */
export function* fillReleasedLand(records: ResolvedRecords, project: HistoriesHolder, calendar: Calendar): Generator<void, readonly FeatureHistory[], void> {
  const { before, after } = records;
  const trial = indexOf(records.trial);
  const trimmed = trimmedFaces(trial, indexOf(after), changedHistoryIds(records.trial, after), calendar);
  if (trimmed.length === 0) return after;
  const tried = existenceIndexOf(records.trial, calendar);
  const existence = existenceIndexOf(after, calendar);
  const existedBefore = existenceIndexOf(before, calendar);
  const ids = trimmed.map((f) => f.id);
  const parents = [...withAncestors(existence, withAncestors(tried, withAncestors(existedBefore, ids)))].filter((id) =>
    existence.spansOf.get(id)?.some((s) => s.kind === FEATURE_KIND.Aggregate));
  let mint: ((prefix: string) => string) | undefined;
  const lazy = (prefix: string): string => (mint ??= deterministicMint(project, new Set([...collectRawIds({ histories: before }), ...collectRawIds({ histories: records.trial })])))(prefix);
  const changes = trimmed.map(({ id, intervals }) => ({ childId: id, intervals, neverUnder: false }));

  let current = after;
  for (const parentId of deepestFirst(parents, existence)) {
    yield;
    const index = indexOf(current);
    const present = existenceIndexOf(current, calendar);
    const absent = absentDirectDomainOf(directDomainToReuse(current, parentId, new Set()) === undefined ? before : current, parentId, lazy, calendar);
    const context: FillContext = { records, trial, current, index, calendar };
    const written = rewriteFrontSpans(current, index, new Map([[parentId, changes]]), trial, tried, present, existedBefore, lazy, (front) => {
      // 空いた所を占める面と、確定の前の国の面は、年ごとに変わる。
      const near = front.changes.flatMap(({ childId }) =>
        (trial.get(childId)?.series.entries ?? []).flatMap((e) => { const leaf = leafIn(e, childId); return leaf === undefined ? [] : extentsOf(leaf, e.anchor.snapshot.vertices); }));
      for (const h of [...current, ...before]) {
        const reaches = h.featureId === parentId || h.series.entries.some((e) => {
          const leaf = leafIn(e, h.featureId);
          if (leaf === undefined) return false;
          return (isDirectDomainLeaf(leaf) && leaf.parentId === parentId) || extentsOf(leaf, e.anchor.snapshot.vertices).some((a) => near.some((b) => extentsTouch(a, b)));
        });
        if (reaches) front.cutAt(h.series);
      }
      return fillPlanner(context, front, absent);
    });
    if (written.histories === current) continue;
    const known = index;
    const shared = shareCrossings(written.histories, written.crossings, calendar);
    const synced = absent.taken() ? syncDirectDomainLooks(shared, [parentId], before, calendar) : shared;
    current = collapseRecords(
      synced,
      (h, { start }: { readonly start: TimePoint }) =>
        !(known.get(h.featureId)?.series.entries.some((e) => compare(e.start, start, calendar) === 0) ?? false),
      calendar,
    );
  }
  return current;
}
