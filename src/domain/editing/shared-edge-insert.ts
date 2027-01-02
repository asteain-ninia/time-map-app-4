// 辺の途中に足した頂点を、同じ辺を参照するほかの地物へ追加する。通常の編集の確定と、アプリが作った
// 頂点の挿入（{@link insertVertexIntoAreaEdge}）が使う。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import { applyPastEdit, resolveAt, withEntrySnapshot } from '../anchor-series';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, type Feature, type LeafFeature } from '../feature';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import type { WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam, samePointKey } from '../geo/seam';
import { midEdgeIndexOnRing } from '../promotion/mid-edge-contact';
import { sameOutline } from './rewrite-breaks';
import { breaksRingHierarchy, snapshotBreaksRingHierarchy, vertexMovesFrom } from './edge-insert-guards';
import { addedIndexIn, splitLongEdgesAroundAdded, wayAroundAdded, wayOfShortRingEdge, type EdgeWay } from './edge-way';
import {
  NOT_APPLIED,
  alignVertexNotation,
  edgeEndsAt,
  edgeIndexFor,
  edgeOverTime,
  hasUncutEdge,
  insertCollinearVertex,
  insertSeamsIntoSnapshot,
  liesMidWay,
  runsAlongEdge,
  storeHoldsAny,
  vertexIdLists,
  type CollinearEdge,
  type EdgeHolderOptions,
  type EdgeOverTime,
  type SeamInsertion,
} from './shape-neutral-vertex';
import type { FeatureHistory } from '../persistence/serialize';
import { anchorFor, snapshotOrEmpty, carryIntoLaterAnchors } from './anchor-write';
import type { SnapMark } from '../snap-mark';

/**
 * 辺に足した頂点を、同じ辺（両端が続けて並ぶ。向きは問わない）を引くほかの地物の輪・線にも
 * 入れる。
 *
 * - 入れる番号は、吸着で共有になったなら吸着先の番号、そうでなければ足した頂点の番号。
 * - 判定は輪・線ごと。もう引いている輪には入れない。押した地物の別の輪（隣り合う穴どうし）にも
 *   入る。
 * - T に効く錨に入れ、より新しい錨へも引き継ぐ。引き継ぐのは、頂点がその年の辺の途中にも乗り、
 *   新しい重なりや T 字ができない錨だけ。
 * - 頂点は、その記録に同じ番号が無いときだけ足す。同じ点の別の表記は、先にそろえる
 *   （{@link alignVertexNotation}）。
 * - 世界を一周する輪がその辺を持つときは、進む向きで辺を選び、残った半周以上の辺を割る
 *   （{@link splitLongEdgesAroundAdded}）。
 * - `takes` が偽を返す地物には入れない。
 *
 * 変わらない履歴は同じ値を返す。
 */
export function applyEdgeInsertToHistories(
  histories: readonly FeatureHistory[],
  insert: { readonly startVertexId: VertexId; readonly endVertexId: VertexId; readonly vertexId: VertexId },
  sharePair: { readonly dragged: VertexId; readonly target: VertexId } | undefined,
  movedVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  { takes = () => true, extendAlongMovedEdges = false, marks, nextVertexId, way }: {
    readonly takes?: (feature: Feature) => boolean;
    readonly extendAlongMovedEdges?: boolean;
    /**
     * 頂点の付け替えの記録。辺の両端を、錨ごとに、その年の番号で探すのに使う
     * （{@link edgeOverTime}）。
     */
    readonly marks?: readonly SnapMark[] | undefined;
    /** 半周以上の辺を割る点の番号の採番。省けば割らない。 */
    readonly nextVertexId?: (() => VertexId) | undefined;
    /** 押した地物の輪に頂点がまだ入っていないときの、辺の進み方。入っていれば、その輪から読む。 */
    readonly way?: EdgeWay | undefined;
  } = {},
): FeatureHistory[] {
  const added = movedVertices.find((v) => v.id === insert.vertexId);
  if (added === undefined) return [...histories];
  const shared = sharePair !== undefined && sharePair.dragged === insert.vertexId;
  const insertedId = shared && sharePair !== undefined ? sharePair.target : insert.vertexId;
  const body = insertedId === added.id ? added : createVertex(insertedId, added.coordinate);
  // 吸着で共有になった頂点は、より新しい歴史の錨でも吸着先の番号で入れる。吸着先がより新しい年に
  // 動くなら、確定の最後に `followVertexTracksAcross` が、移動後の座標にそろえる。
  const insertedIds: ReadonlySet<VertexId> = new Set([insertedId, insert.vertexId]);
  const around = circlingEdgeAt(histories, insert, insertedIds, anchorTime, calendar);
  const seams: readonly SeamInsertion[] = [{ vertex: body, coordinate: body.coordinate }];
  // 辺の両端は、より新しい年で別の番号へ替わっていることがある。その年の番号で探さないと頂点が
  // 入らず、操作の順で記録が変わる。T に適用される歴史の錨は、T の番号だけで探す。
  const edgeFrom = edgeNamedAt(insert.startVertexId, insert.endVertexId, marks, anchorTime, calendar, around?.way ?? way);
  const edge = edgeFrom(anchorTime);
  const finish = around === undefined || nextVertexId === undefined
    ? (snap: AnchorSnapshot): AnchorSnapshot => snap
    : shortRingFinish(histories, edgeFrom, insertedId, anchorTime, calendar, nextVertexId);
  // 押した地物の輪には、もう頂点が入っている。この確定がこの年に立てた錨だけを仕上げる。
  let pressedFinished = false;
  const aligned = alignVertexNotation(histories, [body]).map((history) => {
    if (around === undefined) return history;
    let changed = false;
    const entries = history.series.entries.map((entry) => {
      if (compare(entry.start, anchorTime, calendar) !== 0) return entry;
      const finished = finish(entry.anchor.snapshot, entry.start);
      if (finished === entry.anchor.snapshot) return entry;
      changed = true;
      return withEntrySnapshot(entry, finished);
    });
    pressedFinished ||= changed;
    return changed ? { featureId: history.featureId, series: { entries } } : history;
  });
  // どちらの番号で入っていても、切ってあるとみなす。
  const seamIds = insertedIds;
  // T の年の、辺の両端の座標。確定後の記録から取得し、無ければ提案の頂点から取得する。どちらにも
  // 無ければ undefined。
  const endsAtT =
    edgeEndsAt(aligned, edge, anchorTime, calendar) ??
    edgeEndsIn(movedVertices, insert.startVertexId, insert.endVertexId);
  const carriesCollinear = extendAlongMovedEdges && endsAtT !== undefined &&
    liesMidWay(body.coordinate, endsAtT.a, endsAtT.b, edge.way);
  // 辺の外へ引いた頂点は、同じ辺を参照する隣へもそのまま写す。吸着先が後で動く場合も、端が同じ
  // 歴史の錨へ先に入れてから、吸着先の動きを当てる。
  const copyIntoUnmovedEdges = !carriesCollinear || (shared && vertexMovesFrom(aligned, body, anchorTime, calendar));
  // 押した地物も対象に含める。同じ辺を 2 つの輪で参照している（隣り合う穴どうし）と、もう片方の
  // 輪にも要る。押した輪には a–b の辺がすでに無いので、二重には入らない。印の 2 つの番号は同じ
  // 頂点の別名なので、どちらかをすでに参照している輪には入れない。
  const holders: EdgeHolderOptions = { skipListsCitingMarks: true };
  const withAddedVertex = (
    snap: AnchorSnapshot,
    here: CollinearEdge,
    start: TimePoint,
    guardRingHierarchy: boolean,
  ): AnchorSnapshot => {
    const inserted = insertSeamsIntoSnapshot(snap, here, seamIds, seams, takes, holders);
    const next = inserted === snap ? snap : finish(inserted, start);
    // 領土の輪を新しく壊すなら追加しない。ただし、操作した年に有効な記録は外さない。外すと
    // 境界がそろわず重なりができ、穴のはみ出しを拒否する検査より先に、重なりの解決画面が
    // 表示される。
    return guardRingHierarchy && snapshotBreaksRingHierarchy(snap, next) ? snap : next;
  };

  const inserted = aligned.map((history) => {
    let series = history.series;
    // (1) T に効く錨。無ければ T に錨を立てる。入れる輪・線が無い履歴には立てない。
    const resolution = resolveAt(series, anchorTime, calendar);
    if (
      resolution.kind === 'present' &&
      resolution.entry.anchor.snapshot.features.some((f) => takes(f) && hasUncutEdge(f, edge, seamIds, holders, resolution.entry.anchor.snapshot.vertices))
    ) {
      series = applyPastEdit(
        series,
        anchorTime,
        (effective): Anchor => {
          const next = withAddedVertex(snapshotOrEmpty(effective), edge, anchorTime, false);
          return anchorFor(next.features, next.vertices, history.featureId, anchorTime);
        },
        calendar,
        'edgeVertexAdded',
      );
    }
    if (copyIntoUnmovedEdges) {
      // (2) より新しい錨。同じ座標で辺を持つなら、境をそろえる。辺が無い錨は飛ばし、その先も見る。
      series = carryIntoLaterAnchors(series, anchorTime, null, calendar, (snap, entry) => {
        const here = edgeFrom(entry.start);
        // 頂点の表に a と b の両方が無ければ、a–b の辺も無い。
        if (!storeHoldsAny(snap.vertices, here.a) || !storeHoldsAny(snap.vertices, here.b)) return null;
        if (!edgeEndsUnmoved(snap.vertices, here, endsAtT)) return null;
        const next = withAddedVertex(snap, here, entry.start, true);
        return next === snap ? null : next;
      });
    }
    return series === history.series ? history : { featureId: history.featureId, series };
  });
  if (!carriesCollinear) {
    // どこにも入らなければ、表記の揃えだけを残さない。
    return pressedFinished || inserted.some((history, i) => history !== aligned[i]) ? inserted : [...histories];
  }
  const carried = insertCollinearVertex(
    inserted,
    edgeFrom,
    [body],
    anchorTime,
    calendar,
    takes,
    copyIntoUnmovedEdges ? 'laterMovedEdges' : 'later',
    finish,
  ).histories;
  // どこにも入らなければ、表記の揃えだけを残さない。
  return pressedFinished || carried.some((history, i) => history !== aligned[i]) ? [...carried] : [...histories];
}

/**
 * 頂点 `added` を追加した記録で、世界を一周する輪に残った半周以上の辺を分割する。同じ辺を持つ通常の
 * 輪も、同じ点で分割する。
 */
function longEdgeSplitter(
  edgeFrom: EdgeOverTime,
  added: VertexId,
  nextVertexId: () => VertexId,
  known: ReadonlyMap<string, VertexId>,
): (snap: AnchorSnapshot, start: TimePoint) => AnchorSnapshot {
  const splitIds = new Map(known);
  const splitIdAt = (point: WorldCoordinate): VertexId => {
    const key = samePointKey(point);
    const id = splitIds.get(key) ?? nextVertexId();
    splitIds.set(key, id);
    return id;
  };
  return (snap, start) => {
    const vertices: Vertex[] = [];
    const features = snap.features.map((feature) => {
      const split = splitLongEdgesAroundAdded(feature, snap.vertices, edgeFrom(start), added, true, splitIdAt);
      vertices.push(...split.vertices.filter((v) => getVertex(snap.vertices, v.id) === undefined));
      return split.feature;
    });
    if (features.every((feature, i) => feature === snap.features[i])) return snap;
    return createAnchorSnapshot(features, createVertexStore([...snap.vertices.byId.values(), ...vertices]));
  };
}

/**
 * 分割点に使える面の頂点（位置 → 番号）。`at` の年の頂点を優先して使い、無ければほかの年のものを
 * 使う。同じ位置で分割した点が、年ごとに別の番号にならないようにする。別の歴史の錨で異なる
 * 位置にある頂点は使わない。
 */
export function unmovingVerticesAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
): ReadonlyMap<string, VertexId> {
  const placeOf = new Map<VertexId, string | undefined>();
  for (const { series } of histories) {
    for (const { anchor } of series.entries) {
      for (const [id, { coordinate }] of anchor.snapshot.vertices.byId) {
        const place = samePointKey(coordinate);
        placeOf.set(id, !placeOf.has(id) || placeOf.get(id) === place ? place : undefined);
      }
    }
  }
  const inForce = histories.flatMap(({ series }) => {
    const resolution = resolveAt(series, at, calendar);
    return resolution.kind === 'present' ? [resolution.entry] : [];
  });
  const out = new Map<string, VertexId>();
  for (const { anchor } of [...inForce, ...histories.flatMap(({ series }) => series.entries)]) {
    for (const feature of anchor.snapshot.features) {
      if (feature.kind !== FEATURE_KIND.Leaf) continue;
      for (const id of referencedVertexIds(feature)) {
        const place = placeOf.get(id);
        if (place !== undefined && !out.has(place)) out.set(place, id);
      }
    }
  }
  return out;
}

/**
 * 1〜2 点で世界を一周する輪の辺へ頂点 `added` を入れた後の仕上げ（{@link longEdgeSplitter}）。
 * `mint` は割る点の採番。
 */
export function shortRingFinish(
  histories: readonly FeatureHistory[],
  edgeFrom: EdgeOverTime,
  added: VertexId,
  at: TimePoint,
  calendar: Calendar,
  mint: () => VertexId,
): (snap: AnchorSnapshot, start: TimePoint) => AnchorSnapshot {
  return longEdgeSplitter(edgeFrom, added, mint, unmovingVerticesAt(histories, at, calendar));
}

/** 頂点を入れる面情報の辺。 */
interface AreaEdge {
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  /** 始まりから終わりへの進み方。1〜2 点で世界を一周する輪の辺だけに要る。 */
  readonly way?: EdgeWay | undefined;
  /** 同じ辺を別の端の番号で参照する記録も探すときの、始まりと終わりのほかの番号。 */
  readonly otherStarts?: ReadonlySet<VertexId>;
  readonly otherEnds?: ReadonlySet<VertexId>;
}

/**
 * アプリが作った一直線上の頂点 `vertex` を、ほかの面の辺 a–b にも入れて共有頂点にする（重なりの
 * 解決の削り、直轄領の交点、分割の切り口など）。
 *
 * 入れ方は {@link insertCollinearVertex}。辺 a–b を持つ全部の面の全部の錨に、錨を増やさずに
 * 入れる。線には入れない。頂点が動く年など、入れられない錨では、辺の途中に乗ったまま残す。
 *
 * より古い年へ入れると新しい重なりか T 字ができるときは、操作した年に錨を立てて書く
 * （{@link applyEdgeInsertToHistories}）。この書き方は、座標をより新しい錨へもそのまま配るので、
 * 後で別の点へ動く頂点（{@link vertexMovesFrom}）は入れない。
 *
 * 1〜2 点で世界を一周する輪の辺は、進み方 `edge.way` を渡す。残った半周以上の辺は割り、
 * 割った点は同じ境を持つほかの面にも入れる（{@link shareSplitVertices}）。`mint` は割る点の
 * 採番。変わらない履歴は同じ値を返す。
 */
export function insertVertexIntoAreaEdge(
  histories: readonly FeatureHistory[],
  edge: AreaEdge,
  vertex: Vertex,
  anchorTime: TimePoint,
  calendar: Calendar,
  marks?: readonly SnapMark[],
  mint?: () => VertexId,
): FeatureHistory[] {
  const inserted = insertIntoAreaEdge(histories, edge, vertex, anchorTime, calendar, marks, mint);
  return edge.way === undefined || mint === undefined
    ? inserted
    : shareSplitVertices(histories, inserted, new Set([vertex.id]), anchorTime, calendar, marks, mint);
}

/** {@link insertVertexIntoAreaEdge} の、割った点をほかの面へ入れる前まで。 */
function insertIntoAreaEdge(
  histories: readonly FeatureHistory[],
  edge: AreaEdge,
  vertex: Vertex,
  anchorTime: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
  mint: (() => VertexId) | undefined,
): FeatureHistory[] {
  const isArea = (f: Feature): boolean => f.kind === FEATURE_KIND.Leaf;
  const edgeFrom = edgeOverTime(marks, {
    a: new Set([edge.startVertexId, ...(edge.otherStarts ?? [])]),
    b: new Set([edge.endVertexId, ...(edge.otherEnds ?? [])]),
    way: edge.way,
  }, anchorTime, calendar);
  const inserted = insertCollinearVertex(
    histories,
    edgeFrom,
    [vertex],
    anchorTime,
    calendar,
    isArea,
    'all',
    edge.way === undefined || mint === undefined ? undefined : shortRingFinish(histories, edgeFrom, vertex.id, anchorTime, calendar, mint),
  );
  if (inserted.notApplied !== NOT_APPLIED.EarlierOverlap && inserted.notApplied !== NOT_APPLIED.EarlierTJunction) {
    return [...inserted.histories];
  }
  if (vertexMovesFrom(histories, vertex, anchorTime, calendar)) return [...histories];
  return applyEdgeInsertToHistories(
    histories,
    { startVertexId: edge.startVertexId, endVertexId: edge.endVertexId, vertexId: vertex.id },
    undefined,
    [vertex],
    anchorTime,
    calendar,
    { takes: isArea, marks, way: edge.way, nextVertexId: edge.way === undefined ? undefined : mint },
  );
}

/** 面情報と、その頂点の置き場。 */
export interface StoredFace {
  readonly feature: LeafFeature;
  readonly store: VertexStore;
}

/** `at` の年の面情報。 */
export function leavesAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
  calendar: Calendar,
): readonly StoredFace[] {
  return histories.flatMap(({ series }) => {
    const resolution = resolveAt(series, at, calendar);
    if (resolution.kind !== 'present') return [];
    const { features, vertices } = resolution.entry.anchor.snapshot;
    return features.flatMap((feature) => (feature.kind === FEATURE_KIND.Leaf ? [{ feature, store: vertices }] : []));
  });
}

/**
 * `before` から `after` への書き換えで世界を一周する輪に分割追加した点（増えた頂点のうち `drawn`
 * でないもの）を、`at` の年に同じ境を持つほかの面の辺にも追加する（{@link shareAlongBorders}）。
 */
export function shareSplitVertices<T extends readonly FeatureHistory[]>(
  before: readonly FeatureHistory[],
  after: T,
  drawn: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
  mint: () => VertexId,
): T | FeatureHistory[] {
  const cited = leavesAt(before.filter((h, i) => h !== after[i]), at, calendar).flatMap(({ feature }) => referencedVertexIds(feature));
  const changed = leavesAt(after.filter((h, i) => h !== before[i]), at, calendar);
  return shareAlongBorders(after, changed, new Set([...drawn, ...cited]), at, calendar, marks, mint);
}

/**
 * 面 `faces` の頂点のうち `known` でないものを、`at` の年に同じ境を持つほかの面の辺にも入れる。
 * 両端の違う辺で境を持つ面には、両端で探す挿入が届かない。境を横切るだけの辺には入れない。
 *
 * 相手も 1〜2 点の一周の輪なら、そこで割った点も続けて配る（点を入れた輪は 3 点以上になるので、
 * 必ず止まる）。どれかの面の領土の輪が壊れるなら、その辺への挿入を全部やめる。`takes` が偽を返す
 * 辺には入れない。
 */
export function shareAlongBorders<T extends readonly FeatureHistory[]>(
  before: T,
  faces: readonly StoredFace[],
  known: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
  marks: readonly SnapMark[] | undefined,
  mint: () => VertexId,
  takes: (start: VertexId, end: VertexId) => boolean = () => true,
): T | FeatureHistory[] {
  /**
   * 分割した点 → その両隣（境の向き）。穴や飛び地が分割した点で外周に接すると、輪ごとに向きが
   * 異なるため、すべての輪の分を保持する。
   */
  const splits = new Map<VertexId, { readonly vertex: Vertex; readonly neighbours: Vertex[] }>();
  for (const { feature, store } of faces) {
    for (const { vertexIds: ids } of feature.shape.rings) {
      ids.forEach((id, i) => {
        const vertex = getVertex(store, id);
        if (known.has(id) || vertex === undefined) return;
        const neighbours = [ids[(i + ids.length - 1) % ids.length]!, ids[(i + 1) % ids.length]!].map((n) => getVertex(store, n));
        const split = splits.get(id) ?? { vertex, neighbours: [] };
        split.neighbours.push(...neighbours.filter((n) => n !== undefined));
        splits.set(id, split);
      });
    }
  }
  let histories: T | FeatureHistory[] = before;
  for (const { vertex, neighbours } of splits.values()) {
    for (const { featureId } of histories) {
      const held = leavesAt(histories.filter((h) => h.featureId === featureId), at, calendar);
      for (const { feature, store } of held) {
        for (const ring of feature.shape.rings) {
          const i = midEdgeIndexOnRing(vertex.coordinate, ring, store);
          if (i < 0 || !takes(ring.vertexIds[i]!, ring.vertexIds[(i + 1) % ring.vertexIds.length]!)) continue;
          const [start, end] = [getVertex(store, ring.vertexIds[i]!)!, getVertex(store, ring.vertexIds[(i + 1) % ring.vertexIds.length]!)!];
          const way = wayOfShortRingEdge(ring, i, store);
          if (!runsAlongEdge(vertex, neighbours, { start, end, way })) continue;
          const edge = { startVertexId: start.id, endVertexId: end.id, way };
          const next = insertVertexIntoAreaEdge(histories, edge, vertex, at, calendar, marks, mint);
          if (!breaksRingHierarchy(histories, next, calendar)) histories = next;
        }
      }
    }
  }
  return histories;
}

/**
 * 1 点で接する角など、どの歴史の錨の輪も変形させずに挿入できる場合だけ共有する。操作した年に
 * 歴史の錨を追加する方式には切り替えない。
 */
export function insertExactAreaVertex(
  histories: readonly FeatureHistory[],
  edge: AreaEdge,
  vertex: Vertex,
  at: TimePoint,
  calendar: Calendar,
  marks?: readonly SnapMark[],
): readonly FeatureHistory[] {
  if (edge.way !== undefined) return histories;
  const inserted = insertCollinearVertex(histories, edgeNamedAt(edge.startVertexId, edge.endVertexId, marks, at, calendar),
    [vertex], at, calendar, f => f.kind === FEATURE_KIND.Leaf, 'exact');
  if (!inserted.applied) return histories;
  const next = inserted.histories;
  const unchanged = next.every((history, h) => history === histories[h] || history.series.entries.every((entry, i) => {
    const was = histories[h]!.series.entries[i]!.anchor.snapshot;
    const now = entry.anchor.snapshot;
    return was === now || was.features.every((f, j) =>
      f === now.features[j] || sameOutline(f, was.vertices, now.features[j]!, now.vertices, 'strictAddition'));
  }));
  return unchanged ? next : histories;
}

/**
 * 同じ辺に乗る複数の角を、まとめて挿入できるか試す。形を変えない処理で挿入できない場合は、1 つずつ
 * 挿入する処理に切り替える。
 */
export function tryInsertAreaVerticesTogether(
  histories: readonly FeatureHistory[],
  edge: { readonly startVertexId: VertexId; readonly endVertexId: VertexId },
  vertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  marks?: readonly SnapMark[],
): readonly FeatureHistory[] | undefined {
  const inserted = insertCollinearVertex(histories, edgeNamedAt(edge.startVertexId, edge.endVertexId, marks, anchorTime, calendar),
    vertices, anchorTime, calendar, f => f.kind === FEATURE_KIND.Leaf);
  return inserted.applied && inserted.notApplied === NOT_APPLIED.None ? inserted.histories : undefined;
}

/**
 * T の年に、頂点を追加した辺を世界を一周する輪が持つなら、`start` から `end` への進み方。無ければ
 * undefined。押した地物の輪には頂点がすでに入っているため、除いて読み取る。
 */
function circlingEdgeAt(
  histories: readonly FeatureHistory[],
  { startVertexId, endVertexId }: { readonly startVertexId: VertexId; readonly endVertexId: VertexId },
  insertedIds: ReadonlySet<VertexId>,
  at: TimePoint,
  calendar: Calendar,
): { readonly way: EdgeWay | undefined } | undefined {
  const edge: CollinearEdge = { a: new Set([startVertexId]), b: new Set([endVertexId]) };
  let way: EdgeWay | undefined;
  let held = false;
  for (const { series } of histories) {
    const resolution = resolveAt(series, at, calendar);
    if (resolution.kind !== 'present') continue;
    const { features, vertices } = resolution.entry.anchor.snapshot;
    if (!storeHoldsAny(vertices, edge.a) || !storeHoldsAny(vertices, edge.b)) continue;
    for (const feature of features) {
      for (const { ids, circling = false } of vertexIdLists(feature)) {
        const inserted = [...insertedIds].find((id) => ids.includes(id));
        const i = inserted === undefined ? -1 : addedIndexIn(ids, edge, inserted);
        if (circling) held ||= i >= 0 || edgeIndexFor(ids, edge.a, edge.b, insertedIds, true) >= 0;
        if (i < 0 || way !== undefined) continue;
        const found = wayAroundAdded(ids, i, circling, vertices);
        const forward = ids[(i + ids.length - 1) % ids.length] === startVertexId;
        way = found === undefined || forward ? found : { ...found, eastward: !found.eastward };
      }
    }
  }
  return held ? { way } : undefined;
}

/** T の年に両端を `start`・`end` と呼ぶ辺（{@link edgeOverTime}）。 */
function edgeNamedAt(
  start: VertexId,
  end: VertexId,
  marks: readonly SnapMark[] | undefined,
  at: TimePoint,
  calendar: Calendar,
  way?: EdgeWay,
): EdgeOverTime {
  return edgeOverTime(marks, { a: new Set([start]), b: new Set([end]), way }, at, calendar);
}

/** 提案の頂点 `vertices` の中の、辺の両端の座標。どちらかが無ければ undefined。 */
function edgeEndsIn(
  vertices: readonly Vertex[],
  a: VertexId,
  b: VertexId,
): { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined {
  const va = vertices.find((v) => v.id === a);
  const vb = vertices.find((v) => v.id === b);
  return va === undefined || vb === undefined ? undefined : { a: va.coordinate, b: vb.coordinate };
}

/** 表 `store` での a・b の座標が、T の年と同じか。分からなければ偽。 */
function edgeEndsUnmoved(
  store: VertexStore,
  edge: CollinearEdge,
  endsAtT: { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined,
): boolean {
  if (endsAtT === undefined) return false;
  const bodyOf = (ids: ReadonlySet<VertexId>): Vertex | undefined => {
    for (const id of ids) {
      const body = getVertex(store, id);
      if (body !== undefined) return body;
    }
    return undefined;
  };
  const va = bodyOf(edge.a);
  const vb = bodyOf(edge.b);
  return (
    va !== undefined &&
    vb !== undefined &&
    samePointAcrossSeam(va.coordinate, endsAtT.a) &&
    samePointAcrossSeam(vb.coordinate, endsAtT.b)
  );
}
