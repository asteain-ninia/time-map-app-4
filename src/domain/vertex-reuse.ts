// 分割・穴あけ・結合でできる地物が、座標の変わらない元の頂点の id を使い回してよいかを決める。
//
// 分割・穴あけでは、確定の年より新しい歴史の錨のどれかがその id を使っていれば、使い回さない。
// 使い回すと、新しい年で同じ id の座標が 2 つになったり、付け替えがその記録にも及んだりする。
// 採番し直した id のうち、元の地物だけが使うものは、確定のときに元の
// id へ戻す（`editing/apply-carve-proposal.ts` の `keepOriginalVertexIds`）。
//
// 結合の決まりは違う（{@link createMergeVertexReuseCheck}）。

import type { AnchorSeries } from './anchor-series';
import type { WorldCoordinate } from './coordinate';
import { referencedVertexIds } from './feature';
import { storedCoordinate, storedCoordinateOnBranchOf } from './geo/seam';
import { quantizedEqual } from './geometry/index';
import type { FeatureId, VertexId } from './ids';
import { getCalendar, type Calendar } from './time/calendar';
import { compare as compareTime } from './time/normalized';
import type { TimePoint } from './time/time-point';
import type { Vertex } from './vertex';
import type { SnapMark } from './snap-mark';
import type { DomainProject } from './persistence/serialize';

/**
 * 元の頂点を使い回してよければ真。`alone` は、同じ座標に別の id の頂点が無いとき真
 * （{@link createMergeVertexReuseCheck} だけが参照する）。
 */
export interface VertexReuseCheck {
  (vertex: Vertex, alone: boolean): boolean;
  /** 分割・穴あけで、新しい年の歴史の錨に残る頂点を調べる。値は、ほかの地物が使うか。 */
  readonly retainedEnds?: (target: FeatureId, ids: ReadonlySet<VertexId>) => ReadonlyMap<VertexId, boolean>;
}

/** 後の錨を見ない判定（後の錨が無いと分かっている場面・テスト用）。 */
export const REUSE_ALWAYS: (vertex: Vertex) => boolean = () => true;

/** 形を組み立てるときの、元の頂点の情報（{@link seedFromGroups}）。 */
export interface VertexSeed {
  /** キー → 使い回す元の頂点（id と体をそのまま使う）。 */
  readonly reuse: ReadonlyMap<string, Vertex>;
  /**
   * キー → その点にあった元の頂点（使い回さないものも含む）。採番した頂点の、経度の書き方を
   * 決めるのに使う。
   */
  readonly originals: ReadonlyMap<string, readonly Vertex[]>;
}

/** 元の頂点が無い場合。`buildPieceShape` だけを試すテストで使う。 */
export const EMPTY_VERTEX_SEED: VertexSeed = { reuse: new Map(), originals: new Map() };

/**
 * 座標のキーごとに集めた元の頂点から、形を組み立てるときの情報を作る。
 *
 * 同じ点の頂点が全部使い回せるときだけ、最初の 1 つを使い回す。1 つでも使い回せなければ、
 * 全部を新しい id にする。まとめた先の頂点が新しい年に動いていると、ほかの頂点を使う記録が
 * 壊れるためである。
 */
export function seedFromGroups(
  byKey: ReadonlyMap<string, readonly Vertex[]>,
  reusable: VertexReuseCheck,
): VertexSeed {
  const seed = new Map<string, Vertex>();
  for (const [key, vertices] of byKey) {
    if (vertices.every((v) => reusable(v, vertices.length === 1))) seed.set(key, vertices[0]!);
  }
  return { reuse: seed, originals: byKey };
}

/**
 * 採番した頂点の座標。元の頂点が同じ点にあれば、その経度の書き方を保つ。180 を -180 に変えると、
 * 新しい年への引き継ぎで、元の記録と食い違う。
 */
export function freshBodyCoordinate(seed: VertexSeed, key: string, coord: WorldCoordinate): WorldCoordinate {
  const original = seed.originals.get(key)?.[0];
  return original === undefined ? storedCoordinate(coord) : storedCoordinateOnBranchOf(coord, original.coordinate);
}

/**
 * `anchorTime` より新しい歴史の錨が 1 つでも使っていれば使い回さない、という判定を返す。
 * 歴史の錨を集めるのは、最初に呼ばれたときだけ。
 */
export function createVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
  snapMarks?: readonly SnapMark[],
): (vertex: Vertex) => boolean {
  let laterIds: Set<VertexId> | null = null;
  /** 戻った年からの記録（{@link snapReturns}）が持つ、番号ごとの座標。 */
  const returnedTo = new Map<VertexId, WorldCoordinate[]>();
  const collect = (): Set<VertexId> => {
    const out = new Set<VertexId>();
    const returns = snapReturns(snapMarks ?? [], anchorTime, calendar);
    const returned = (id: VertexId, start: TimePoint): boolean => {
      const back = returns.get(id);
      return back !== undefined && compareTime(start, back, calendar) >= 0;
    };
    for (const { series } of histories) {
      for (const entry of series.entries) {
        if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
        for (const { id, coordinate } of entry.anchor.snapshot.vertices.byId.values()) {
          if (returned(id, entry.start)) returnedTo.set(id, [...(returnedTo.get(id) ?? []), coordinate]);
          else out.add(id);
        }
        for (const f of entry.anchor.snapshot.features) {
          for (const id of referencedVertexIds(f)) if (!returned(id, entry.start)) out.add(id);
        }
      }
    }
    // 変更記録があれば、確定の年より新しい年に付け替えた元の id（`trackedBefore: null`）も使い
    // 回さない。新しい年の歴史の錨には付け替えた後の id しか無いので、上の走査では見つからない。
    // 使い回すと、新しい片の角が、元の面の動きに付いて行く。
    //
    // 次の場合は使い回す。どちらも、使い回さないと、吸着した相手との共有が切れる。
    //
    // - 付け替えた先の id を、新しい年のどの記録も使っていない（同じ年に、動かしてから吸着した
    //   角）。
    // - 吸着の変更記録（`trackedBefore` が無い）。
    //
    // 付け替えた先を使っているかは、上の走査の結果だけで決める。ここで足した id も見ると、
    // 変更記録の並び順で結果が変わる。結合には、変更記録を渡さない。
    const citedLater = new Set(out);
    for (const mark of snapMarks ?? []) {
      if (
        mark.trackedBefore === null &&
        compareTime(mark.at, anchorTime, calendar) > 0 &&
        citedLater.has(mark.to)
      ) {
        out.add(mark.from);
      }
    }
    return out;
  };
  return (vertex) => {
    laterIds ??= collect();
    return !laterIds.has(vertex.id)
      && (returnedTo.get(vertex.id) ?? []).every((c) => quantizedEqual(c, vertex.coordinate));
  };
}

/**
 * `anchorTime` より後に別の頂点へ吸着し、その後の年に元の頂点へ戻る
 * 角（{@link SnapMark.undoesSnap}）の、元の id から戻る年への対応。戻った先が片の角と同じ
 * 座標なら、戻った後の記録が元の id を使っていても使い回す。使い回さないと、新しい片の角だけが
 * 吸着に付いて行かず、元の地物との間に細い土地が残る。
 */
function snapReturns(marks: readonly SnapMark[], anchorTime: TimePoint, calendar: Calendar): ReadonlyMap<VertexId, TimePoint> {
  const later = marks.filter((m) => compareTime(m.at, anchorTime, calendar) > 0);
  const out = new Map<VertexId, TimePoint>();
  for (const back of later) {
    if (!back.undoesSnap || out.has(back.to)) continue;
    const left = later.some((m) =>
      m.from === back.to && m.trackedBefore === undefined && !m.undoesSnap && compareTime(m.at, back.at, calendar) < 0);
    if (left) out.set(back.to, back.at);
  }
  return out;
}

/**
 * 結合でできた地物が、元の頂点を使い回してよいかの判定。分割・穴あけと違い、新しい年の歴史の錨が
 * 使う id も、座標が同じなら使い回す。結合でできた地物は、主体の新しい年の動きに付いて
 * 行くためである。採番し直すと、古い年に主体を動かしたときの引き継ぎ
 * （`editing/vertex-carry-forward.ts`）が届かず、輪郭が崩れる。
 *
 * 次の 2 つは使い回さない。
 *
 * - 新しい年の歴史の錨が、同じ id を別の座標で持つ。
 * - 同じ座標に別の id の頂点があり（`alone` が偽）、どれかを新しい年の歴史の錨が使う。
 */
export function createMergeVertexReuseCheck(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): VertexReuseCheck {
  const notInLater = createVertexReuseCheck(histories, anchorTime, calendar);
  let later: LaterBodies | null = null;
  return (vertex, alone) => {
    if (notInLater(vertex)) return true;
    if (!alone) return false;
    later ??= collectLaterBodies(histories, anchorTime, calendar);
    const held = later.body.get(vertex.id);
    return !later.moving.has(vertex.id) && (held === undefined || quantizedEqual(held, vertex.coordinate));
  };
}

/** 画面で、`at` に分割・穴あけをするときの判定。変更記録も見る。 */
export function pieceReuseAt(root: DomainProject, at: TimePoint): VertexReuseCheck {
  const calendar = getCalendar(root.settings.calendarId);
  const reuse = createVertexReuseCheck(root.histories, at, calendar, root.snapMarks);
  // FR-95 の付け替えは別の年の記録にも及ぶ。東西の端が重なる場合だけ調べる。
  return Object.assign(reuse, {
    retainedEnds(target: FeatureId, ids: ReadonlySet<VertexId>) {
      const shared = new Map<VertexId, boolean>();
      for (const { series } of root.histories) {
        for (const { start, anchor } of series.entries) {
          for (const feature of anchor.snapshot.features) {
            if (feature.id === target && compareTime(start, at, calendar) <= 0) continue;
            for (const id of referencedVertexIds(feature)) if (ids.has(id)) shared.set(id, shared.get(id) === true || feature.id !== target);
          }
        }
      }
      return shared;
    },
  });
}

/** 画面で `at` に合体をするときの判定。書き置きは見ない。 */
export function mergeReuseAt(root: DomainProject, at: TimePoint): VertexReuseCheck {
  return createMergeVertexReuseCheck(root.histories, at, getCalendar(root.settings.calendarId));
}

/** 後ろの錨が持つ頂点の体。`moving` は、2 つ以上の座標で現れる id。 */
interface LaterBodies {
  readonly body: ReadonlyMap<VertexId, WorldCoordinate>;
  readonly moving: ReadonlySet<VertexId>;
}

/** `anchorTime` より新しい歴史の錨の頂点から、id ごとの座標を集める。 */
function collectLaterBodies(
  histories: readonly { readonly series: AnchorSeries }[],
  anchorTime: TimePoint,
  calendar: Calendar,
): LaterBodies {
  const body = new Map<VertexId, WorldCoordinate>();
  const moving = new Set<VertexId>();
  for (const { series } of histories) {
    for (const entry of series.entries) {
      if (compareTime(entry.start, anchorTime, calendar) <= 0) continue;
      for (const { id, coordinate } of entry.anchor.snapshot.vertices.byId.values()) {
        const known = body.get(id);
        if (known === undefined) body.set(id, coordinate);
        else if (!quantizedEqual(known, coordinate)) moving.add(id);
      }
    }
  }
  return { body, moving };
}
