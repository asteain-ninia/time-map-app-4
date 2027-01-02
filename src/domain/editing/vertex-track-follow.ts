// 既存の頂点（吸着先・使い回した頂点）が、確定の年より後に動くか、別の頂点へ吸着し直される
// 動きをたどり（{@link vertexTracksAfter}）、その頂点を引く系列のより新しい錨をそろえる。
// 動く年で錨を分ける。
//
// 地物の追加・分割・穴あけ・吸着・重なりの解決が使う。

import { createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import {
  applyPastEdit,
  effectiveEnd,
  resolveAt,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
} from '../anchor-series';
import { timePointKey } from '../anchor-id';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { FEATURE_KIND, referencedVertexIds, type Feature, type PointFeature } from '../feature';
import {
  createVertex,
  createVertexStore,
  getVertex,
  type Vertex,
  type VertexStore,
} from '../vertex';
import type { WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam } from '../geo/seam';
import { quantizedEqual } from '../geometry/index';
import { storeHoldsAny, vertexIdLists, type EdgeBearingList } from './shape-neutral-vertex';
import { repointThroughRemap } from './vertex-repoint';
import { findHistoryIn, recordInSeriesAt } from './containing-history';
import type { LaterBodies } from './later-bodies';
import { snapshotsEqual, type DomainProject, type FeatureHistory } from '../persistence/serialize';
import {
  followsOverwrittenSnap,
  nameAfterMark,
  snapMarkApplies,
  type SnapMark,
  type TrackedName,
} from '../snap-mark';
import {
  anchorFor,
  withHistories,
  remapVertexStore,
} from './anchor-write';

/**
 * 新しい地物の錨が既存の頂点を引き、その頂点が T より後に動くなら、その年で錨を分け、
 * 動いた先の座標で持つ。吸着先と一緒に動く。分けないと、同じ番号の座標が食い違う。ほかの履歴は
 * 触らない。
 *
 * 追加ツールで吸着した頂点に使う（分割・穴あけは {@link followPieceVertices}）。
 * `candidates` は、新しい地物が引く頂点の番号と、T の座標。
 */
export function followReusedVertices(
  series: AnchorSeries,
  featureId: FeatureId,
  candidates: ReadonlyMap<VertexId, WorldCoordinate>,
  others: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  anchorTime: TimePoint,
  calendar: Calendar,
  later?: LaterBodies,
): AnchorSeries {
  if (candidates.size === 0) return series;
  const tracks = vertexTracksAfter(others, marks, candidates, anchorTime, calendar, later);
  return followVertexTracksIn(series, featureId, tracks, anchorTime, calendar);
}

/**
 * 分割・穴あけの片を、作り直す前の番号で、隣の角の動きと吸着に追従させる。分けた年は片の
 * 番号のままにし、動く年から隣と同じ頂点にする。ほかの地物の錨は触らない。
 */
export function followPieceVertices(
  series: AnchorSeries,
  featureId: FeatureId,
  root: DomainProject,
  source: FeatureId,
  originals: ReadonlyMap<VertexId, Vertex>,
  at: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  const candidates = new Map<VertexId, WorldCoordinate>();
  const renamed = new Map<VertexId, VertexId>();
  for (const [id, point] of citedBodiesOf(series.entries[0]!.anchor)) {
    const old = originals.get(id);
    if (old && quantizedEqual(old.coordinate, point)) {
      candidates.set(old.id, point);
      renamed.set(old.id, id);
    } else {
      candidates.set(id, point);
    }
  }
  const others = root.histories.filter((h) => h.featureId !== featureId);
  const tracks = vertexTracksAfter(others, root.snapMarks ?? [], candidates, at, calendar);

  // 同じ年に動いた角はまとめて調べる。元の面だけの境界変更は、分割された側へは反映しない
  // （要件定義書 §4.8）。
  const byYear = new Map<string, { start: TimePoint; corners: VertexId[] }>();
  for (const from of renamed.keys()) {
    const first = tracks.get(from)?.moves[0];
    if (!first) continue;
    const key = timePointKey(first.start);
    const group = byYear.get(key) ?? { start: first.start, corners: [] };
    group.corners.push(from);
    byYear.set(key, group);
  }
  for (const { start, corners } of byYear.values()) {
    const targets = new Set(corners.map((from) => tracks.get(from)!.moves[0]!.id));
    const { own, neighbours, shared } = cornerHolders(others, source, targets, at, start, calendar);
    for (const from of corners) {
      const track = tracks.get(from)!;
      tracks.delete(from);
      const first = track.moves[0]!;
      // 記録の無い座標の変化は、分けた年から共有する隣だけが動いたときに追従する。元の面の変更や、
      // より新しい年の結合による変更は、片の角の移動ではない。
      if (first.id === from ? own.has(from) || !shared.has(from) : !neighbours.has(first.id)) continue;
      const to = renamed.get(from)!;
      // 元の位置へ戻る年には、隣も片と同じ新しい番号を引く（`renameCornersOverTime`）。
      const moves = track.moves.map((m) => m.id === from && quantizedEqual(m.coordinate, track.base) ? { ...m, id: to } : m);
      tracks.set(to, { base: track.base, moves });
    }
  }
  return followVertexTracksIn(series, featureId, tracks, at, calendar);
}

/** 動いた年の角を参照する面を調べ、隣接する面のうち分けた年にも同じ角を参照していたものを区別する。 */
function cornerHolders(
  histories: readonly FeatureHistory[],
  source: FeatureId,
  targets: ReadonlySet<VertexId>,
  at: TimePoint,
  start: TimePoint,
  calendar: Calendar,
): { own: Set<VertexId>; neighbours: Set<VertexId>; shared: Set<VertexId> } {
  const own = new Set<VertexId>();
  const neighbours = new Set<VertexId>();
  const shared = new Set<VertexId>();
  for (const { series } of histories) {
    const state = resolveAt(series, start, calendar);
    if (state.kind !== 'present' || !storeHoldsAny(state.entry.anchor.snapshot.vertices, targets)) continue;
    for (const f of state.entry.anchor.snapshot.features) {
      if (f.kind !== FEATURE_KIND.Leaf) continue;
      const original = recordInSeriesAt(series, f.id, at, calendar);
      const held = new Set(original && referencedVertexIds(original.feature));
      for (const id of referencedVertexIds(f)) {
        if (!targets.has(id)) continue;
        if (f.id === source) own.add(id);
        else {
          neighbours.add(id);
          if (held.has(id)) shared.add(id);
        }
      }
    }
  }
  return { own, neighbours, shared };
}

/**
 * 1 つの番号へまとめる頂点の組 `groups`（新しい番号 → 元の番号と、T の座標）のうち、元の
 * 頂点がすべて、T より新しい年でそろって動くもの。そろっていない組の吸着の記録を新しい番号に
 * 替えると、片方の動きだけを追ってしまう。動きは、確定前の記録から取る。
 */
export function vertexGroupsMovingTogether(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  groups: ReadonlyMap<VertexId, { readonly origins: readonly VertexId[]; readonly coordinate: WorldCoordinate }>,
  anchorTime: TimePoint,
  calendar: Calendar,
): ReadonlySet<VertexId> {
  const targets = new Map<VertexId, WorldCoordinate>();
  for (const { origins, coordinate } of groups.values()) for (const origin of origins) targets.set(origin, coordinate);
  const tracks = vertexTracksAfter(histories, marks, targets, anchorTime, calendar);
  const together = new Set<VertexId>();
  for (const [to, { origins }] of groups) {
    const movesOf = (origin: VertexId): readonly VertexMove[] =>
      (tracks.get(origin)?.moves ?? []).map((move) => (move.id === origin ? { ...move, id: to } : move));
    const [first, ...rest] = origins.map(movesOf);
    if (first === undefined || first.length === 0) continue;
    const same = rest.every(
      (moves) =>
        moves.length === first.length &&
        moves.every((move, i) => {
          const other = first[i]!;
          return (
            compareTime(move.start, other.start, calendar) === 0 &&
            move.id === other.id &&
            quantizedEqual(move.coordinate, other.coordinate)
          );
        }),
    );
    if (same) together.add(to);
  }
  return together;
}

/** 新しい地物の錨の頂点の表から、{@link followReusedVertices} の `candidates` を作る。 */
export function citedBodiesOf(anchor: Anchor): ReadonlyMap<VertexId, WorldCoordinate> {
  return new Map([...anchor.snapshot.vertices.byId.values()].map((v) => [v.id, v.coordinate]));
}

/**
 * T に書き換えた地物が新しく引くようになった頂点を、より新しい年の動きに追わせる。重なりの解決で
 * 削った面が相手の頂点を引くと、その頂点が動く年から一緒に動く。
 *
 * 元から引いていた頂点は見ない（動かした確定が、この地物の記録にも配っている）。動きは、
 * 書き換える前の `before` から取る。その結果の重なりと自己交差は、呼び出し側の検査が見る。
 * `later` は {@link vertexTracksAfter} へ渡す。
 */
export function followCitedVerticesAt(
  before: DomainProject,
  after: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
  later?: LaterBodies,
): DomainProject {
  const found = findHistoryIn(after.histories, featureId);
  if (found === undefined) return after;
  const { index, history } = found;
  const record = recordInSeriesAt(history.series, featureId, anchorTime, calendar);
  if (record === undefined) return after;
  const prior = findHistoryIn(before.histories, featureId);
  const priorFeature = prior === undefined ? undefined : recordInSeriesAt(prior.history.series, featureId, anchorTime, calendar);
  const citedBefore = new Set(priorFeature === undefined ? [] : referencedVertexIds(priorFeature.feature));
  const candidates = new Map<VertexId, WorldCoordinate>();
  for (const id of referencedVertexIds(record.feature)) {
    if (citedBefore.has(id)) continue;
    const held = getVertex(record.entry.anchor.snapshot.vertices, id);
    if (held !== undefined) candidates.set(id, held.coordinate);
  }
  const series = followReusedVertices(
    history.series,
    history.featureId,
    candidates,
    before.histories,
    before.snapMarks ?? [],
    anchorTime,
    calendar,
    later,
  );
  if (series === history.series) return after;
  return withHistories(
    after,
    after.histories.map((h, i) => (i === index ? { featureId: h.featureId, series } : h)),
  );
}


/**
 * T より新しい年の変化 1 つ。`start` の年から、この番号をこの座標で持つ。座標が動いただけなら `id`
 * は同じで、別の頂点へ替わったなら `id` が変わる。
 */
interface VertexMove {
  readonly start: TimePoint;
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
  /** 吸着の前の頂点へ戻る記録（{@link SnapMark.undoesSnap}）で替わった。 */
  readonly undone?: true;
}

/** 頂点 1 つの、T の座標（`base`）と、T より後の変化（年の順。空ではない）。 */
export interface VertexTrack {
  readonly base: WorldCoordinate;
  readonly moves: readonly VertexMove[];
}

/** 追っている頂点の、ある年の姿（その年に引くべき id と座標）。 */
interface VertexState {
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

/**
 * `targets`（番号 → T の座標）のそれぞれが、T より後に動く年と座標、別の頂点へ替わる年と
 * 番号・座標を、年の順に集める。替わった後は、替わった先を追う。動かない頂点は結果に入らない。
 *
 * 番号が替わったことは、記録（`marks`。`domain/snap-mark.ts`）だけで読む。前の錨の頂点が消えて
 * 同じ所に別の頂点が入った、という形からは推し量らない。描き直しや削除でも同じ形になり、
 * 描いた順番で結果が変わる。
 *
 * 「`at` の年に `from` を `to` へ」という記録は、その年の手前の番号が `from` なら、その年から
 * `to` を、`to` を引く記録の座標で持つ、と読む。同じ年の記録は確定の順にたどる。
 * 行き着いた頂点をその年に引く記録が無ければ、読まない。より新しい年の吸着を先に確定し、
 * 後でより古い年に別の角へ吸着し直したときは、離れた角の記録も当てる
 * （`followsOverwrittenSnap`）。
 *
 * 渡すのは確定の前の履歴。付け替えた後の錨は吸着したときの座標を持つので、変化が乱れる。
 * 続けて何度も引く呼び出し側は `later`（1 回の確定で使い回す索引）を渡す。答えは変わらない。
 */
export function vertexTracksAfter(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  targets: ReadonlyMap<VertexId, WorldCoordinate>,
  anchorTime: TimePoint,
  calendar: Calendar,
  later?: LaterBodies,
): Map<VertexId, VertexTrack> {
  const out = new Map<VertexId, VertexTrack>();
  if (targets.size === 0) return out;
  if (
    later !== undefined &&
    !marks.some((m) => targets.has(m.from) && compareTime(m.at, anchorTime, calendar) > 0) &&
    later.allStayAfter(histories, targets, anchorTime)
  ) {
    return out;
  }
  // T より新しい錨と記録を、年の順に並べる。同じ年は、錨は履歴の順、記録は確定の順。
  // 読み込んだファイルの並びは確かめていないので、ここで並べ直す。
  const laterEntries: AnchorEntry[] = [];
  for (const history of histories) {
    for (const entry of history.series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) > 0) laterEntries.push(entry);
    }
  }
  const laterMarks = marks
    .filter((m) => compareTime(m.at, anchorTime, calendar) > 0)
    .sort((a, b) => compareTime(a.at, b.at, calendar));
  if (laterEntries.length === 0 && laterMarks.length === 0) return out;
  laterEntries.sort((a, b) => compareTime(a.start, b.start, calendar));

  // たどっている頂点の今の状態（T の番号 → 今の番号と座標）と、その逆引き。2 つの頂点が同じ番号に
  // 合流することがある。
  const current = new Map<VertexId, VertexState>();
  const byCurrent = new Map<VertexId, VertexId[]>();
  const link = (id: VertexId, origin: VertexId): void => {
    const list = byCurrent.get(id);
    if (list === undefined) byCurrent.set(id, [origin]);
    else list.push(origin);
  };
  // 番号が変わった経過（T の番号 → 今の頂点になった年と、変わる前の番号）。印の付いた記録を
  // 適用するかを決める。
  const names = new Map<VertexId, TrackedName>();
  for (const [id, coordinate] of targets) {
    current.set(id, { id, coordinate });
    names.set(id, { since: anchorTime, former: new Set(), passed: new Set() });
    link(id, id);
  }
  const moves = new Map<VertexId, VertexMove[]>();
  const note = (origin: VertexId, move: VertexMove): void => {
    let list = moves.get(origin);
    if (list === undefined) {
      list = [];
      moves.set(origin, list);
    }
    list.push(move);
    const was = current.get(origin)!.id;
    current.set(origin, { id: move.id, coordinate: move.coordinate });
    if (was === move.id) return;
    const rest = (byCurrent.get(was) ?? []).filter((o) => o !== origin);
    if (rest.length === 0) byCurrent.delete(was);
    else byCurrent.set(was, rest);
    link(move.id, origin);
  };
  /** 頂点表が持つ、追っている頂点（T の id → 表にある今の id）。今の逆引きで見る。 */
  const heldIn = (store: VertexStore): Map<VertexId, VertexId> => {
    const held = new Map<VertexId, VertexId>();
    if (store.byId.size < byCurrent.size) {
      for (const v of store.byId.values()) {
        const origins = byCurrent.get(v.id);
        if (origins !== undefined) for (const origin of origins) held.set(origin, v.id);
      }
    } else {
      for (const [id, origins] of byCurrent) {
        if (getVertex(store, id) !== undefined) for (const origin of origins) held.set(origin, id);
      }
    }
    return held;
  };
  /**
   * `at` の年に `ids` を参照する記録の、頂点の座標（先の履歴を採る）。参照する記録が無い頂点は
   * 含めない。大きな面では何千件にもなるので、まとめて取得する。
   */
  const citedBodiesAt = (at: TimePoint, ids: ReadonlySet<VertexId>): ReadonlyMap<VertexId, WorldCoordinate> => {
    const found = new Map<VertexId, WorldCoordinate>();
    if (ids.size === 0) return found;
    for (const h of histories) {
      const r = resolveAt(h.series, at, calendar);
      if (r.kind !== 'present' || !storeHoldsAny(r.entry.anchor.snapshot.vertices, ids)) continue;
      const { features, vertices } = r.entry.anchor.snapshot;
      for (const f of features) {
        for (const id of referencedVertexIds(f)) {
          if (!ids.has(id) || found.has(id)) continue;
          const body = getVertex(vertices, id);
          if (body !== undefined) found.set(id, body.coordinate);
        }
      }
    }
    return found;
  };
  /** `year` の直前まで効いている錨の地物が `id` を引いているか。 */
  const citedJustBefore = (year: TimePoint, id: VertexId): boolean =>
    histories.some((h) =>
      h.series.entries.some((entry, e) => {
        if (compareTime(entry.start, year, calendar) >= 0) return false;
        const end = effectiveEnd(h.series.entries, e, calendar);
        if (end !== null && compareTime(end, year, calendar) < 0) return false;
        const { features, vertices } = entry.anchor.snapshot;
        return getVertex(vertices, id) !== undefined && features.some((f) => referencedVertexIds(f).includes(id));
      }),
    );

  let i = 0;
  let k = 0;
  while (i < laterEntries.length || k < laterMarks.length) {
    const nextEntry = laterEntries[i]?.start;
    const nextMark = laterMarks[k]?.at;
    const year =
      nextEntry === undefined
        ? nextMark!
        : nextMark === undefined || compareTime(nextEntry, nextMark, calendar) <= 0
          ? nextEntry
          : nextMark;
    // 1. 同じ番号の座標の変化。年の書き方は、その変化が載る錨の開始に合わせる。同じ年に、
    //    月日まで書いた錨と年だけの記録が並ぶことがあり、ほかに合わせると、操作の順で錨の書き方が
    //    変わる。
    while (i < laterEntries.length && compareTime(laterEntries[i]!.start, year, calendar) === 0) {
      const entryStart = laterEntries[i]!.start;
      const store = laterEntries[i]!.anchor.snapshot.vertices;
      i += 1;
      for (const [origin, id] of heldIn(store)) {
        const now = current.get(origin)!;
        const body = getVertex(store, id)!;
        // 表記の違い（180 と -180）も変化として扱う。そうしないと、追う側だけ古い表記のまま残る。
        if (now.id === id && !quantizedEqual(body.coordinate, now.coordinate)) {
          note(origin, { start: entryStart, id, coordinate: body.coordinate });
        }
      }
    }
    // 2. 番号の変化。この年の記録を確定の順にたどり（d→e の後の e→f は f まで）、
    //    行き着いた番号を、その年にその番号を引く記録の座標で持つ。途中の番号は、その年にはもう誰も
    //    引いていない。年の書き方は、最初に番号を変えた記録に合わせる。
    const reached = new Map<
      VertexId,
      { readonly id: VertexId; readonly name: TrackedName; readonly at?: TimePoint; readonly undone?: true }
    >();
    // 行き着いた頂点を、今の番号で引く索引。記録ごとに全部を走査すると、大きな面で遅くなる。
    const reachedById = new Map<VertexId, Set<VertexId>>();
    const setReached = (
      origin: VertexId,
      state: { readonly id: VertexId; readonly name: TrackedName; readonly at?: TimePoint; readonly undone?: true },
    ): void => {
      const before = reached.get(origin);
      if (before !== undefined && before.id !== state.id) reachedById.get(before.id)?.delete(origin);
      reached.set(origin, state);
      const set = reachedById.get(state.id);
      if (set === undefined) reachedById.set(state.id, new Set([origin]));
      else set.add(origin);
    };
    while (k < laterMarks.length && compareTime(laterMarks[k]!.at, year, calendar) === 0) {
      const mark = laterMarks[k]!;
      k += 1;
      for (const origin of byCurrent.get(mark.from) ?? []) {
        if (!reached.has(origin)) setReached(origin, { id: mark.from, name: names.get(origin)! });
      }
      // この年に該当する記録が無い頂点も、より古い年に離れた角への、先に確定していた吸着なら
      // 適用する。該当するのは別の頂点への吸着（`trackedBefore` が無い）だけ。
      if (mark.trackedBefore === undefined) {
        for (const [origin, name] of names) {
          if (reached.has(origin) || !followsOverwrittenSnap(mark, name, () => citedJustBefore(year, mark.from))) continue;
          setReached(origin, { id: mark.to, name: nameAfterMark(mark, name), at: mark.at });
        }
      }
      for (const origin of [...(reachedById.get(mark.from) ?? [])]) {
        const reachedState = reached.get(origin)!;
        if (reachedState.id !== mark.from || !snapMarkApplies(mark, reachedState.name, calendar)) continue;
        setReached(origin, {
          id: mark.to,
          name: nameAfterMark(mark, reachedState.name),
          at: reachedState.at ?? mark.at,
          ...(mark.undoesSnap || reachedState.undone ? { undone: true as const } : {}),
        });
      }
    }
    const arrived = new Set<VertexId>();
    for (const [origin, { id }] of reached) if (id !== current.get(origin)!.id) arrived.add(id);
    const bodies = citedBodiesAt(year, arrived);
    for (const [origin, { id, name, at, undone }] of reached) {
      // 行き着いた先が今と同じ番号なら、同じ角のままなので、年は変えず、途中の番号だけを足す。
      if (id === current.get(origin)!.id) {
        const held = names.get(origin)!;
        names.set(origin, { ...name, since: held.since, former: new Set([...held.former, ...name.former]) });
        continue;
      }
      const coordinate = bodies.get(id);
      if (coordinate === undefined) continue;
      note(origin, { start: at ?? year, id, coordinate, ...(undone ? { undone } : {}) });
      names.set(origin, name);
    }
  }
  for (const [origin, list] of moves) {
    const base = targets.get(origin);
    if (base !== undefined && list.length > 0) out.set(origin, { base, moves: list });
  }
  return out;
}

/** 地物が引く頂点の並び（輪ごと・線・点）。{@link vertexIdLists} に点を足したもの。 */
function citationLists(feature: Feature): readonly EdgeBearingList[] {
  if (feature.kind === FEATURE_KIND.Point) return [{ ids: [(feature as PointFeature).vertexId], closed: false }];
  return vertexIdLists(feature);
}

/** 頂点が `at` の年に持つはずの番号と座標（`at` までの最後の変化。無ければ T のもの）。 */
function trackStateAt(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): VertexState {
  let out: VertexState = { id: origin, coordinate: track.base };
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    out = { id: move.id, coordinate: move.coordinate };
  }
  return out;
}

/**
 * 同じ座標にある頂点の組（`from` を `to` へ付け替えたいもの）のうち、`to` が、T より新しい年に、
 * `from` を残して別の座標へ動くもの。付け替えると、その年の形が変わってしまう。
 *
 * `from` が先に（同じ年も）別の座標へ動いていれば、付け替えはその年で止まるので数えない。
 * 番号だけが変わるものも数えない。`later` は {@link vertexTracksAfter} へ渡す。
 */
export function pairsPartingLater<P extends { readonly from: VertexId; readonly to: Vertex }>(
  histories: readonly FeatureHistory[],
  marks: readonly SnapMark[],
  pairs: readonly P[],
  anchorTime: TimePoint,
  calendar: Calendar,
  later?: LaterBodies,
): readonly P[] {
  const tracksOf = (targets: readonly (readonly [VertexId, WorldCoordinate])[]) =>
    vertexTracksAfter(histories, marks, new Map(targets), anchorTime, calendar, later);
  const toTracks = tracksOf(pairs.map(({ to }) => [to.id, to.coordinate]));
  const moving = pairs.filter(({ to }) => toTracks.has(to.id));
  if (moving.length === 0) return [];
  const fromTracks = tracksOf(moving.map(({ from, to }) => [from, to.coordinate]));
  return moving.filter(({ from, to }) => {
    const away = toTracks.get(to.id)!.moves.find((move) => !samePointAcrossSeam(move.coordinate, to.coordinate));
    if (away === undefined) return false;
    const fromAway = fromTracks.get(from)?.moves.find((move) => !samePointAcrossSeam(move.coordinate, to.coordinate));
    return fromAway === undefined || compareTime(away.start, fromAway.start, calendar) < 0;
  });
}

/**
 * 頂点が、T から `at` の年までに持った番号（T の番号 → 替わった先の順。重複なし）。`at` より新しい
 * 年に初めて出る番号は入れない。別の吸着で先にその番号を参照している錨を、古い番号へ戻してしまう。
 */
function trackIdsUntil(origin: VertexId, track: VertexTrack, at: TimePoint, calendar: Calendar): readonly VertexId[] {
  const ids: VertexId[] = [origin];
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    if (!ids.includes(move.id)) ids.push(move.id);
  }
  return ids;
}

/** 頂点が、`at` の年までに、番号 `id` で点 `point` に居たことがあるか。 */
function trackHeldPoint(
  origin: VertexId,
  track: VertexTrack,
  id: VertexId,
  point: WorldCoordinate,
  at: TimePoint,
  calendar: Calendar,
): boolean {
  if (id === origin && samePointAcrossSeam(track.base, point)) return true;
  for (const move of track.moves) {
    if (compareTime(move.start, at, calendar) > 0) break;
    if (move.id === id && samePointAcrossSeam(move.coordinate, point)) return true;
  }
  return false;
}

/**
 * `id` が、`at` の年までに吸着前の頂点へ戻った（{@link VertexMove.undone}）ことで離れた吸着先かを
 * 返す。もともと吸着先を参照していた角は戻った後も残るため、この番号の角がたどっている頂点とは
 * 限らない。
 */
function leftByUndo(origin: VertexId, track: VertexTrack, id: VertexId, at: TimePoint, calendar: Calendar): boolean {
  const moves = track.moves.filter((move) => compareTime(move.start, at, calendar) <= 0);
  const back = moves.map((move) => move.undone === true).lastIndexOf(true);
  return back >= 0 && !moves.slice(back).some((move) => move.id === id) &&
    (id === origin || moves.slice(0, back).some((move) => move.id === id));
}

/**
 * 錨の記録を、`at` の年の姿にそろえる（{@link followVertexTracksIn} の 1・2 の中身）。
 * 変えるものが無ければ null。
 *
 * - (a) 替わる前の番号を引いていれば、その年の番号と座標にする。次のときは触らない。
 *   - 同じ輪が、その年の番号も引いている（潰れる）。
 *   - たどっている頂点が居たことの無い点にある（その地物が自分で動かした角）。
 *   - 吸着の前の頂点へ戻る年からの、元から吸着先を引いていた角（{@link leftByUndo}）。
 * - (b) その年の番号を違う座標で持っていれば、その年の座標にする。
 *
 * `citedOnly` なら、地物が引いていない頂点は触らない。
 */
function alignSnapshotToTracks(
  snap: AnchorSnapshot,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  at: TimePoint,
  calendar: Calendar,
  citedOnly: boolean,
): AnchorSnapshot | null {
  const remap = new Map<VertexId, VertexId>();
  const bodies = new Map<VertexId, Vertex>();
  let cited: Set<VertexId> | undefined;
  const isCited = (id: VertexId): boolean => {
    if (cited === undefined) {
      cited = new Set<VertexId>();
      for (const f of snap.features) for (const v of referencedVertexIds(f)) cited.add(v);
    }
    return cited.has(id);
  };
  const mapped = (id: VertexId): VertexId => remap.get(id) ?? id;
  // 番号からその番号を含む並びへの索引。候補ごとにすべての並びを調べると大きな面で遅くなるため、
  // 並びごとに番号と出現回数を持ち、付け替えのたびに該当する並びの分だけ更新する。回数で持つのは、
  // 複数の番号が同じ番号へ置き換わることがあるため。
  interface ListEntry {
    /** いまの番号 → その番号を引いている出現の件数。 */
    readonly currentCounts: Map<VertexId, number>;
    /** この id がこの並びに現れる回数。 */
    readonly occurrences: number;
  }
  let listsById: Map<VertexId, ListEntry[]> | undefined;
  const listsContaining = (id: VertexId): readonly ListEntry[] => {
    if (listsById === undefined) {
      listsById = new Map();
      for (const f of snap.features) {
        for (const list of citationLists(f)) {
          const occurrences = new Map<VertexId, number>();
          for (const vid of list.ids) occurrences.set(vid, (occurrences.get(vid) ?? 0) + 1);
          const currentCounts = new Map<VertexId, number>();
          for (const [vid, count] of occurrences) {
            const current = mapped(vid);
            currentCounts.set(current, (currentCounts.get(current) ?? 0) + count);
          }
          for (const [vid, count] of occurrences) {
            const entry: ListEntry = { currentCounts, occurrences: count };
            const existing = listsById.get(vid);
            if (existing === undefined) listsById.set(vid, [entry]);
            else existing.push(entry);
          }
        }
      }
    }
    return listsById.get(id) ?? [];
  };
  for (const [origin, track] of tracks) {
    const want = trackStateAt(origin, track, at, calendar);
    const stale = trackIdsUntil(origin, track, at, calendar).find((id) => {
      const body = id === want.id ? undefined : getVertex(snap.vertices, id);
      return body !== undefined && trackHeldPoint(origin, track, id, body.coordinate, at, calendar) &&
        !leftByUndo(origin, track, id, at, calendar);
    });
    if (stale !== undefined && isCited(stale)) {
      // 同じ並びがその年の番号も参照していれば（ここまでの付け替えも含む）、潰れるため変更しない。
      // 下の処理で、座標だけはそろえる。
      const containing = listsContaining(stale);
      const collapses = containing.some(({ currentCounts }) => (currentCounts.get(want.id) ?? 0) > 0);
      if (!collapses) {
        const before = mapped(stale);
        remap.set(stale, want.id);
        if (before !== want.id) {
          for (const { currentCounts, occurrences } of containing) {
            const remaining = (currentCounts.get(before) ?? 0) - occurrences;
            if (remaining > 0) currentCounts.set(before, remaining);
            else currentCounts.delete(before);
            currentCounts.set(want.id, (currentCounts.get(want.id) ?? 0) + occurrences);
          }
        }
        bodies.set(want.id, createVertex(want.id, want.coordinate));
        continue;
      }
    }
    const held = getVertex(snap.vertices, want.id);
    // 体の記録を揃える所なので、表記の違い（180 と -180）も違いとして写す。
    if (held === undefined || quantizedEqual(held.coordinate, want.coordinate)) continue;
    if (citedOnly && !isCited(want.id)) continue;
    bodies.set(want.id, createVertex(want.id, want.coordinate));
  }
  if (remap.size === 0 && bodies.size === 0) return null;
  const overlaid = overlayBodies(snap.vertices, [...bodies.values()]);
  if (remap.size === 0) return createAnchorSnapshot(snap.features, overlaid);
  const features = snap.features.map((f) => repointThroughRemap(f, remap));
  // 付け替えで引かれなくなった元の番号の頂点を消す（`remapVertexStore`）。
  return createAnchorSnapshot(features, remapVertexStore(overlaid, [], features));
}

/** 頂点表に `bodies` を重ねる（同じ id は `bodies` が勝つ）。 */
function overlayBodies(store: VertexStore, bodies: readonly Vertex[]): VertexStore {
  return createVertexStore([...store.byId.values(), ...bodies]);
}

/**
 * 系列が引く頂点が `tracks` のとおりに動くなら、系列もその年からその座標で持つ。
 * 先に吸着してから、より新しい年に吸着先を動かしたときと同じ記録になる。
 *
 * 1. T より後に始まる錨は、座標と番号をその年の姿にそろえる。錨の期間と番号は変えない。
 * 2. 錨の途中で変わるなら、その年で錨を分ける。錨の番号は `deriveAnchorId` で作る。
 *
 * 頂点を引かない錨は触らない。吸着先が終わるか消えるときは、最後の座標のまま続く。
 * その結果の重なりと自己交差は、確定の検査が見る。変化が無ければ同じ系列を返す。
 */
function followVertexTracksIn(
  series: AnchorSeries,
  featureId: FeatureId,
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  if (tracks.size === 0) return series;
  let out = series;
  // 1. 既にある後ろの錨を、その年の姿（id と座標）に揃える。
  const entries = series.entries.map((entry) => {
    if (compareTime(entry.start, anchorTime, calendar) <= 0) return entry;
    const aligned = alignSnapshotToTracks(entry.anchor.snapshot, tracks, entry.start, calendar, false);
    return aligned === null ? entry : withEntrySnapshot(entry, aligned);
  });
  if (entries.some((e, i) => e !== series.entries[i])) out = { entries };
  // 2. 変わる年ごとに、追わせる前の錨からその年の形を作る。吸着している間の形からは、
  //    外周と飛び地のどちらが吸着の前の頂点へ戻るのか、もう分からない。
  const years: TimePoint[] = [];
  for (const track of tracks.values()) for (const move of track.moves) years.push(move.start);
  years.sort((a, b) => compareTime(a, b, calendar));
  let previous: TimePoint | undefined;
  for (const year of years) {
    if (previous !== undefined && compareTime(previous, year, calendar) === 0) continue;
    previous = year;
    const original = resolveAt(series, year, calendar);
    if (original.kind !== 'present' || compareTime(original.entry.start, year, calendar) === 0) continue;
    const base = original.entry.anchor.snapshot;
    const desired = alignSnapshotToTracks(base, tracks, year, calendar, true) ?? base;
    const at = resolveAt(out, year, calendar);
    if (at.kind !== 'present' || at.entry.anchor.snapshot === desired || snapshotsEqual(at.entry.anchor.snapshot, desired)) continue;
    out = applyPastEdit(out, year, () => anchorFor(desired.features, desired.vertices, featureId, year), calendar, 'vertexTrackFollowed');
  }
  return out;
}

/**
 * {@link followVertexTracksIn} を、この確定で変わった履歴に適用する（`original` は確定前の履歴。
 * 同じオブジェクトかどうかで見分ける）。吸着した地物と、一緒に付け替わった隣が対象になる。
 */
export function followVertexTracksAcross(
  original: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  tracks: ReadonlyMap<VertexId, VertexTrack>,
  anchorTime: TimePoint,
  calendar: Calendar,
): FeatureHistory[] {
  if (tracks.size === 0) return [...after];
  const before = new Map(original.map((h) => [h.featureId, h]));
  return after.map((history) => {
    if (before.get(history.featureId) === history) return history;
    const series = followVertexTracksIn(history.series, history.featureId, tracks, anchorTime, calendar);
    return series === history.series ? history : { featureId: history.featureId, series };
  });
}
