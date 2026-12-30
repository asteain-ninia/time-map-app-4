// 辺の途中に足した頂点を、同じ辺を引いているほかの地物の輪・線へ配る（確定の年の錨と、後の年の錨）。
//
// 通常編集の確定（`apply-proposal.ts` の `applyEditProposal`）が辺に頂点を追加したときと、重なりのダイアログの削り・
// 直轄領の交点（`insertVertexIntoAreaEdge`。`ui/consistency-resolution.ts`・`promotion/direct-domain-crossings.ts`）が通る。
// 確定の土台（`anchor-write.ts`）と形を変えない頂点の部品（`shape-neutral-vertex.ts`）を使い、確定の本体は読み込まない。純粋。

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

export { runsAlongEdge };

/**
 * 辺に足した頂点を、**同じ辺（両端の id が続けて並ぶ辺。向きは問わない）を引いている
 * ほかの地物**の輪・線にも入れる（増分 8A の手直し・反証 重 2）。並べ方の規則は分割の
 * 「共有辺の途中を切る」（FR-95。{@link spliceSeamsAfter}）と同じ 1 本を使う。
 *
 * - 入れる id は、確定で吸着が共有に変わったなら **共有先の id**（`applySharePair` が押した
 *   地物の中で付け替えるのと同じ id）、そうでなければ足した頂点の id。
 * - 判定は **輪（線）ごと**。その id を既に引いている輪には入れない（同じ頂点を 2 度
 *   引かせない）。押した地物も対象で、同じ辺を引く別の輪（隣り合う穴どうし）にも入る。
 * - T の時点で効いている錨に入れ、さらに **T より後ろの錨へも引き継ぐ**。決めるのは錨ごとで、a と b が
 *   続けて並ぶ輪がある錨へ引き継ぐ。利用者が辺の途中に足した頂点は、後の年の辺の途中にも乗り、
 *   入れても新しい重なりや T 字ができない場合に限って引き継ぐ。
 * - 頂点の体は、その写しに同じ id の体が無いときだけ足す（共有先の体は正しい座標を持つ）。同じ点の別の表記
 *   （経度 180 と -180）で記録にある体は、配る前に表記を全部揃える（`alignVertexNotation`。B357）。どこにも
 *   入らなければ、表記も揃えない。
 * - 世界を一周する輪がその辺を持つときは、辺を進む向きで選び（{@link CollinearEdge} の `way`）、足した後に残った半周
 *   以上の辺を割る（{@link splitLongEdgesAroundAdded}。技術方針 §6.27）。割る点の番号は、同じ場所なら同じにする。
 * - `takes` が偽を返す地物には入れない（省けば全部の地物。重なりのダイアログの削りと直轄領の交点が部品に断られた
 *   ときは面情報だけに入れる。{@link insertVertexIntoAreaEdge}）。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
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
    /** 書き置き。辺の両端は、錨ごとに、その錨の始まる年の呼び名で探す（{@link edgeOverTime}）。 */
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
  // 吸着で共有に変わった頂点は、より新しい年の錨でも **共有先の id** で入れる。共有先がより新しい年に
  // 動くときは、確定の最後に `followVertexTracksAcross` が、その年から先の体を移動後の座標に揃える
  // （所有者の裁定2026-11-08: その年から先も一緒に動く。以前はその年から先を自分の id で持ち、またぐ錨を
  // 割っていた）。
  const insertedIds: ReadonlySet<VertexId> = new Set([insertedId, insert.vertexId]);
  const around = circlingEdgeAt(histories, insert, insertedIds, anchorTime, calendar);
  const seams: readonly SeamInsertion[] = [{ vertex: body, coordinate: body.coordinate }];
  // 辺の両端は、より新しい年で別の番号へ付け替わっていることがある（頂点を動かした確定・結合）。その年の番号で
  // 探さないと、より新しい年の辺へ追加した頂点が入らず、操作の順によって記録が変わる。T に有効な歴史の錨は、押した
  // 辺を参照するなら押した辺と同じ番号で参照するため、T の番号だけで探す。
  const edgeFrom = edgeNamedAt(insert.startVertexId, insert.endVertexId, marks, anchorTime, calendar, around?.way ?? way);
  const edge = edgeFrom(anchorTime);
  const finish = around === undefined || nextVertexId === undefined
    ? (snap: AnchorSnapshot): AnchorSnapshot => snap
    : shortRingFinish(histories, edgeFrom, insertedId, anchorTime, calendar, nextVertexId);
  // 押した地物の輪には、もう頂点が入っている。確定がこの年に立てた歴史の錨だけを仕上げる。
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
  // 既に入っている印はどちらの id でも「切ってある」と読む（二重に入れない・辺はまだ続いている）。
  const seamIds = insertedIds;
  // 辺の両端における、時点 T の座標（確定後の T の写しから取得する。どの写しでも同じ id の体は同じ
  // 座標になる）。どの写しにも両端がそろわなければ提案の頂点から取得する（どちらにもなければ undefined）。
  const endsAtT =
    edgeEndsAt(aligned, edge, anchorTime, calendar) ??
    edgeEndsIn(movedVertices, insert.startVertexId, insert.endVertexId);
  const carriesCollinear = extendAlongMovedEdges && endsAtT !== undefined &&
    liesMidWay(body.coordinate, endsAtT.a, endsAtT.b, edge.way);
  // 辺の外へ引いた頂点は、同じ辺を参照する隣へもコピーする。後で動く吸着先も、端点が同じ歴史の錨へ入れてから
  // 吸着先の動きを反映する。
  const copyIntoUnmovedEdges = !carriesCollinear || (shared && vertexMovesFrom(aligned, body, anchorTime, calendar));
  // 判定は **輪（線）ごと**（再検証 重 2-2）。押した地物も対象に含める ―― 押した地物が同じ辺を 2 つの輪で
  // 参照している（隣り合う穴どうし）と、もう片方の輪にも入れる必要がある。押した輪は既に a・新・b と並んでいて a–b
  // の辺を持たないため、二重には入らない。印の 2 つの id は追加した頂点 1 つの別名なので、どちらかを既に参照する輪・
  // 線には入れない（同じ頂点を 2 度参照させない）。
  const holders: EdgeHolderOptions = { skipListsCitingMarks: true };
  const withAddedVertex = (
    snap: AnchorSnapshot,
    here: CollinearEdge,
    start: TimePoint,
    guardRingHierarchy: boolean,
  ): AnchorSnapshot => {
    const inserted = insertSeamsIntoSnapshot(snap, here, seamIds, seams, takes, holders);
    const next = inserted === snap ? snap : finish(inserted, start);
    // B383: 入れると領土リングを新しく壊すスナップショットには入れない（その年は T 字が残る）。
    // ただし操作年に有効なスナップショットは除外しない。除外すると境が揃わず重なりが生まれ、
    // 穴のはみ出しを拒否するチェックより先に競合解決の画面が表示されてしまう。
    return guardRingHierarchy && snapshotBreaksRingHierarchy(snap, next) ? snap : next;
  };

  const inserted = aligned.map((history) => {
    let series = history.series;
    // (1) T の時点で有効な歴史の錨（無ければ T に歴史の錨を作成する）。入れる先の輪・線が無い履歴には
    // 歴史の錨を作成しない。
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
      );
    }
    if (copyIntoUnmovedEdges) {
      // 後続の歴史の錨も同じ座標で辺を持つなら、押した面と隣の境を揃える。辺が無い歴史の錨は飛ばして、その先で再び
      // 現れる辺も確認する（B150）。
      series = carryIntoLaterAnchors(series, anchorTime, null, calendar, (snap, entry) => {
        const here = edgeFrom(entry.start);
        // 頂点表に a・b の両方が無い錨には a–b の辺が無い（写しの頂点表は引く id を全部持つ。§5.31）。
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
 * 頂点 `added` を追加したスナップショットの、世界を一周する輪に残った半周以上の辺を割る（同じ辺を持つ通常の
 * 輪も、同じ点で割る）。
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
 * 割る点に使える、面情報の頂点（場所 → id）。`at` の年の頂点を先に使い、無ければほかの年の頂点を使う（同じ場所で割った
 * 点が、年ごとに別の番号にならないように）。別の歴史の錨で違う場所にある頂点は使わない。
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

/** 1〜2 点で世界を一周する輪の辺へ頂点 `added` を入れた後の仕上げ（{@link longEdgeSplitter}）。`mint` は割る点の番号の採番。 */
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
  /** 同じ辺を別の端の番号で引く記録も探すときの、始まりと終わりのほかの番号。 */
  readonly otherStarts?: ReadonlySet<VertexId>;
  readonly otherEnds?: ReadonlySet<VertexId>;
}

/**
 * 一直線に乗る頂点 `vertex` を、ほかの面情報の辺 a–b にも入れて共有頂点にする。通るのは 3 か所。
 * - 重なりのダイアログの削りで、削った面の角が優先した面の辺の途中に乗ったとき（B198。`ui/consistency-resolution.ts` の
 *   `shareTrimmedCorners`）。
 * - 直轄領を組み立てて採番した交点が、下位領域などの辺の途中に乗ったとき（B324 の C-1。`promotion/direct-domain-crossings.ts`）。
 * - 分割の切り口が、2 点で世界を一周する輪の短いほうの辺に乗ったとき（`apply-carve-proposal.ts` の
 *   `insertIntoShortRings`）。
 *
 * 入れ方は形を変えない頂点の部品（{@link insertCollinearVertex}。B368、所有者の答え 2026-12-11「歴史の錨を増やさない」）。
 * 辺 a–b を同じ座標で持つ全部の面情報の全部の歴史の錨（T より前の錨も、後ろの錨も）に入れ、歴史の錨は挿さない。
 * **面情報だけに入れる**（線情報と面情報は頂点を共有しない。FR-30）。
 *
 * 頂点の id をある錨の効く年に別の座標で持つ錨（削る前から削った面が持っていて、後の年の錨で動く角など）があると、その錨と、
 * 年の重なりで連なる同じ辺の錨には入れない（T 字のまま残し、データ整合性チェックの継ぎ目の検出が言う。B198 の (ア)、計画
 * §6 の問い 2 の仮決定 (ア)）。頂点が T の時点の辺の途中に乗らなければ何も書かない（呼び手は同じ `liesMidEdge` で辺を
 * 探すので、普通は起きない。形の変わる書き方へは戻らない）。
 *
 * **部品が「前の年へ入れると、その年に新しい重なりか前の版に無い T 字ができる」と言ったとき**（`NOT_APPLIED.EarlierOverlap`・
 * `EarlierTJunction`。斜めの辺で目盛りに丸めた角が辺の線からわずかに外へ出て、前の年に境を同じ頂点で共有しない隣と重なる
 * 形。S3 の審査の止める指摘）は、押した年（T）に錨を立てる今までの書き方にする（{@link applyEdgeInsertToHistories}。
 * 進め役の仮決定 2026-12-11。分割・穴あけの切り口と同じ）。今までの書き方は、入れた錨の座標を後ろの錨へそのまま引き継ぐ
 * ので、その年より後に別の点を持つ頂点（`vertexMovesFrom`）は今までどおり入れない（T 字のまま残す）。同じ点の
 * 別の表記だけなら、配る処理が表記を揃えるので入れる（B357）。
 *
 * 1〜2 点で世界を一周する輪の辺は、進み方 `edge.way` を渡す。入れた後に残った半周以上の辺は割り、割った点は同じ境を
 * 持つほかの面にも入れる（{@link shareSplitVertices}）。`mint` は割る点の番号の採番。
 *
 * 純関数。変化の無い履歴は同じ値を返す。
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

/** 辺 1 本を持つ面情報へ入れる（{@link insertVertexIntoAreaEdge} の、割った点をほかの面へ入れる前まで）。 */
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
 * `before` から `after` への書き換えで一周の輪に割り足した点（増えた頂点のうち `drawn` でないもの）を、`at` の年に同じ境を
 * 持つほかの面の辺にも入れて、共有頂点にする（{@link shareAlongBorders}）。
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
 * 面情報 `faces` の頂点のうち `known` でないものを、`at` の年に同じ境界を持つほかの面情報の辺にも入れる。同じ境界を
 * 両端の異なる辺で持つ面情報には、辺の両端で探索する挿入処理が届かないためである。境界を横切るだけの辺には入れない。
 * 相手も 1〜2 点の一周の輪なら、そこで割った点を続けて配る（点を入れた輪は 3 点以上になり、それ以上割らないので
 * 止まる）。頂点を入れると、その辺を持ついずれかの面情報の領土リングが壊れる場合は、その辺への挿入全体を中止する。
 * `takes` が偽を返す辺（両端の番号）には入れない。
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
  /** 割った点 → その両隣（点の所の境の向き）。穴や飛び地が割った点で外周に接すると、輪ごとに向きが違うので、全部の輪の分を持つ。 */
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

/** 1 点で接する角など、既存のどの錨の輪も曲げずに入る場合だけ共有する。錨を分ける書き方には戻さない。 */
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
 * 同じ辺に揃う複数の削りの角を一度に適用できるか試す（B198）。より古い年に新しい重なりや T
 * 字ができるなど、形を変えない処理が拒否する場合は、従来の 1 角ずつの処理に切り替える。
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
 * T の年に、頂点を足した辺を世界を一周する輪が持つなら、その辺の進み方（`start` から `end` へ）。持たなければ
 * undefined。進み方は、頂点がもう入っている押した地物の輪から、頂点を抜いて読む。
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

/** T の時点で両端を `start`・`end` と呼ぶ辺（{@link edgeOverTime}）。 */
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

/** 提案の頂点 `vertices` の中の、辺の両端 a・b の座標（どちらかが無ければ undefined）。 */
function edgeEndsIn(
  vertices: readonly Vertex[],
  a: VertexId,
  b: VertexId,
): { readonly a: WorldCoordinate; readonly b: WorldCoordinate } | undefined {
  const va = vertices.find((v) => v.id === a);
  const vb = vertices.find((v) => v.id === b);
  return va === undefined || vb === undefined ? undefined : { a: va.coordinate, b: vb.coordinate };
}

/** 頂点表 `store` での a・b の座標が、T の時点の座標と同じか（体が無い・T の座標が分からなければ偽）。 */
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
