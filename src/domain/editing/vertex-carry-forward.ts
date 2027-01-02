// 動かした頂点の座標を、その頂点が次に本当に動く記録の手前まで、より新しい年へ引き継ぐ。
//
// 歴史の錨はその年の全部を持つので、T より後の錨には、動かす前の座標が残っている。引き継がないと、
// 隣の国が錨を持つ年から国境が裂ける。
//
// T で頂点を動かしたら、同じ番号を持つ全部の履歴の、T より後の錨を順に見る。元の座標と同じ点である
// 間は新しい座標に書き換え、別の点を持つ最初の錨で止める。
//
// - 同じ点かは、目盛りで比べる（{@link heldUnmoved}）。年によって、末尾の桁や経度の表記（180 と
//   -180）だけが違うことがある。
// - 止まる年は、頂点ごとに、全部の履歴で 1 つにする（{@link limitCarriesAcrossHistories}）。
//   履歴ごとに違うと、同じ年の座標が食い違う。
// - 頂点が無い錨は「動いた」ではないので、飛ばして進む。ここで止めると、いったん参照を外して引き
//   直した面だけに、元の座標が残る。
// - 元の座標に戻る記録があり、新しい座標を持ち続ける履歴がその年にも効いているなら、戻った年から
//   再開する。居なければ、戻る記録も記録された移動なので、再開しない。
// - T に存在しない履歴も見る。より新しい年に現れる隣も、動かす前の座標を持っている。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { coordinatesEqual, type WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam } from '../geo/seam';
import type { VertexId } from '../ids';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { referencedVertexIds } from '../feature';
import { createVertex, createVertexStore, forEachHeldVertex, getVertex, type Vertex } from '../vertex';
import { repointThroughRemap } from './vertex-repoint';
import { collapsesOnRepoint } from './shape-neutral-vertex';

/** 引き継ぐ頂点 1 つ。T の直前の座標と同じ点を持つ錨だけを、動かした後の頂点に書き換える。 */
export interface MovedVertexCarry {
  readonly id: VertexId;
  readonly before: WorldCoordinate;
  readonly after: WorldCoordinate;
  /**
   * どれかの履歴で、この頂点が本当に動く最も早い年。この年からは書き換えない
   * （{@link limitCarriesAcrossHistories} が決める）。無ければ、それぞれの履歴で動くまで進む。
   */
  readonly until?: TimePoint;
  /**
   * 動いていた期間が終わり、どの履歴でも元の座標（か、頂点の無い記録）に戻る年。あれば、
   * ここから引き継ぎを再開する。
   */
  readonly resumeAt?: TimePoint;
  /**
   * 動いた角に付けた、新しい番号の頂点。これが指定されていれば、より新しい歴史の錨では座標を書き
   * 換えずに、元の番号を参照する地物をすべてこの番号へ付け替える。参照する地物が残らなければ、元の
   * 番号の頂点を削除する。指定されていなければ、元の番号の座標を `after` へ書き換える。
   */
  readonly repointTo?: Vertex;
  /**
   * 新しい番号ではなく、既存の吸着先へ付け替える。付け替えると輪が潰れる歴史の錨では、この系列の
   * 引き継ぎも止める。吸着の記録は {@link finishSnap} が 1 件だけ残す。
   */
  readonly snapTo?: Vertex;
}

/**
 * 動いた頂点と、動く前の座標から、引き継ぐ頂点の一覧を作る。元の座標が分からない頂点と、
 * 座標が変わらない頂点は外す。
 *
 * ここでは、値がぴったり同じかで比べる。表記だけが変わる移動（180 から -180 など）も引き継いで、
 * より新しい錨の表記をそろえる。
 */
export function movedVertexCarries(
  movedVertices: readonly Vertex[],
  beforeBodies: ReadonlyMap<VertexId, WorldCoordinate>,
  movedVertexRenames?: ReadonlyMap<VertexId, VertexId>,
): readonly MovedVertexCarry[] {
  // `movedVertices` は新しい番号、`beforeBodies` は元の番号で持つ。引き継ぐ頂点の `id` は元の番号。
  const oldIdOf = new Map<VertexId, VertexId>();
  if (movedVertexRenames !== undefined) {
    for (const [from, to] of movedVertexRenames) oldIdOf.set(to, from);
  }
  const out: MovedVertexCarry[] = [];
  for (const v of movedVertices) {
    const oldId = oldIdOf.get(v.id);
    const before = beforeBodies.get(oldId ?? v.id);
    if (before === undefined) continue;
    if (coordinatesEqual(before, v.coordinate)) continue;
    out.push(
      oldId === undefined
        ? { id: v.id, before, after: v.coordinate }
        : { id: oldId, before, after: v.coordinate, repointTo: v },
    );
  }
  return out;
}

/**
 * 歴史の錨が持つ座標 `held` が、移動前の `before` と同じ点を指すかを判定する
 * （{@link samePointAcrossSeam}）。引き継ぎを止める年を決める処理と書き換える処理の両方で使用する。
 * 別々に比較すると、止まる年が履歴ごとに食い違う。
 */
function heldUnmoved(held: WorldCoordinate, before: WorldCoordinate): boolean {
  return samePointAcrossSeam(held, before);
}

/**
 * すべての履歴を見て、頂点ごとに引き継ぎを止める年を決める。T より新しい年で、元の座標とは別の点を
 * 持つ最初の歴史の錨の年になる。引数には編集前の履歴を渡す。
 */
export function limitCarriesAcrossHistories(
  allSeries: readonly AnchorSeries[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): readonly MovedVertexCarry[] {
  if (carries.length === 0) return carries;
  const byId = new Map<VertexId, MovedVertexCarry>(carries.map((c) => [c.id, c]));
  // 頂点ごとに、動いていた期間と、元の座標を持つ歴史の錨の期間を集める。後者は引き継ぎを
  // 再開するかを決めるのに使うため、T に適用される歴史の錨も含める。
  const movedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  const unmovedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  for (const series of allSeries) {
    series.entries.forEach((entry, i) => {
      // 錨の頂点の表と、引き継ぐ頂点の一覧の、小さいほうを回す。頂点が何千もある移動では、
      // 回すだけで時間がかかる。
      forEachHeldVertex(entry.anchor.snapshot.vertices, byId, (carry, held) => {
        const end = effectiveEnd(series.entries, i, calendar);
        if (heldUnmoved(held.coordinate, carry.before)) {
          const spans = unmovedSpans.get(carry.id) ?? [];
          spans.push({ start: entry.start, end });
          unmovedSpans.set(carry.id, spans);
          return;
        }
        if (compare(entry.start, baseTime, calendar) <= 0) return;
        const spans = movedSpans.get(carry.id) ?? [];
        spans.push({ start: entry.start, end });
        movedSpans.set(carry.id, spans);
      });
    });
  }
  if (movedSpans.size === 0) return carries;
  return carries.map((carry) => {
    const spans = movedSpans.get(carry.id);
    if (spans === undefined) return carry;
    spans.sort((a, b) => compare(a.start, b.start, calendar));
    const until = spans[0]!.start;
    // 最初の動いていた期間と、それに重なるか続く期間を合わせた、全体の終わりが再開の年。
    // 終わりが無ければ再開しない。
    let resumeAt: TimePoint | null = spans[0]!.end;
    for (const span of spans.slice(1)) {
      if (resumeAt === null) break;
      if (compare(span.start, resumeAt, calendar) > 0) break;
      if (span.end === null || compare(span.end, resumeAt, calendar) > 0) resumeAt = span.end;
    }
    if (resumeAt === null) return { ...carry, until };
    // 再開するのは、新しい座標を持ち続ける歴史の錨が、その年にも適用されるときだけである。止まる
    // 年より前に始まり、再開の年より後まで続く歴史の錨が該当する。
    const keepsNewCoordinate = (unmovedSpans.get(carry.id) ?? []).some(
      (span) =>
        compare(span.start, until, calendar) < 0 &&
        (span.end === null || compare(span.end, resumeAt, calendar) > 0),
    );
    return keepsNewCoordinate ? { ...carry, until, resumeAt } : { ...carry, until };
  });
}

/**
 * 引き継ぎの歩き方。{@link vertexCarryForwardTargets} と {@link applyVertexCarryForward} が
 * 使う。`visit` に、書き換える錨と頂点を渡す。
 */
function walkVertexCarryForward(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
  visit: (entry: AnchorEntry, applicable: readonly MovedVertexCarry[]) => void,
): void {
  if (carries.length === 0) return;
  // 表は、より新しい歴史の錨がある系列でだけ作成する。頂点の多い面を移動する場合は、この表の作成に
  // 時間がかかる。
  let carrying: Map<VertexId, MovedVertexCarry> | undefined;

  entries.forEach((entry, i) => {
    // 「T より後ろ」だけ。T ちょうどの錨は移動そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) return;
    const applicable: MovedVertexCarry[] = [];
    const left = (carrying ??= new Map(carries.map((c) => [c.id, c])));
    // この錨が持っていない頂点は対象外とする。移動したわけではないので、次の錨へ進む。
    forEachHeldVertex(entry.anchor.snapshot.vertices, left, (carry, held) => {
      if (!heldUnmoved(held.coordinate, carry.before)) {
        // ここで実際に動いているため、この歴史の錨は書き換えない。元の座標に戻る年があれば引き
        // 継ぎを再開するので、残しておく。
        if (carry.snapTo !== undefined || carry.resumeAt === undefined) left.delete(carry.id);
        return;
      }
      if (carry.snapTo !== undefined) {
        const { features } = entry.anchor.snapshot;
        // 同じ輪・線が吸着先も引く錨で止める。
        if (features.some((f) => collapsesOnRepoint(f, carry.id, carry.snapTo!.id))) {
          left.delete(carry.id);
          return;
        }
        if (!features.some((f) => referencedVertexIds(f).includes(carry.id))) return;
      }
      // ほかの履歴でこの頂点が動いている期間の歴史の錨は書き換えない。ただし、元の座標に戻る年まで
      // 適用される歴史の錨は書き換え、戻った年から隣と座標を合わせる。
      if (carry.until !== undefined && compare(entry.start, carry.until, calendar) >= 0) {
        if (carry.resumeAt === undefined) {
          left.delete(carry.id);
          return;
        }
        const end = effectiveEnd(entries, i, calendar);
        if (compare(entry.start, carry.resumeAt, calendar) < 0 && end !== null && compare(end, carry.resumeAt, calendar) <= 0) {
          return;
        }
      }
      applicable.push(carry);
    });
    if (applicable.length > 0) visit(entry, applicable);
  });
}

/**
 * 書き換える対象の歴史の錨を、古い順に返す（画面に、どこまで反映されるかを表示するために使う）。
 * 空なら、より新しい年には影響しない。
 */
export function vertexCarryForwardTargets(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
  continues?: (id: VertexId, start: TimePoint) => boolean,
): readonly AnchorEntry[] {
  const out: AnchorEntry[] = [];
  walkVertexCarryForward(entries, baseTime, carries, calendar, (entry, applicable) => {
    if (continues === undefined || applicable.some(({ id }) => continues(id, entry.start))) out.push(entry);
  });
  return out;
}

/**
 * 引き継ぎを適用した系列を返す。書き換えがなければ入力をそのまま返す。書き換えるのは歴史の錨の
 * 内容だけで、期間と番号は変えない。
 */
export function applyVertexCarryForward(
  series: AnchorSeries,
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): AnchorSeries {
  const rewrites = new Map<AnchorEntry, readonly MovedVertexCarry[]>();
  walkVertexCarryForward(series.entries, baseTime, carries, calendar, (entry, applicable) => {
    rewrites.set(entry, applicable);
  });
  if (rewrites.size === 0) return series;

  let changed = false;
  const entries = series.entries.map((entry) => {
    const applicable = rewrites.get(entry);
    if (applicable === undefined) return entry;
    const snapshot = entry.anchor.snapshot;
    const replacement = (c: MovedVertexCarry): Vertex | undefined => c.snapTo ?? c.repointTo;
    const plain = applicable.filter((c) => replacement(c) === undefined);
    // 新しい番号の頂点が、その歴史の錨に別の座標ですでに存在すれば、付け替えずに元の番号のまま
    // 残す。吸着では、より新しい年の吸着先の座標を保って共有する。
    const repointing = applicable.filter((c) => {
      const target = replacement(c);
      if (target === undefined) return false;
      const held = getVertex(snapshot.vertices, target.id);
      return c.snapTo !== undefined || held === undefined || samePointAcrossSeam(held.coordinate, c.after);
    });
    if (plain.length === 0 && repointing.length === 0) return entry;

    let features = snapshot.features;
    if (repointing.length > 0) {
      const remap = new Map<VertexId, VertexId>(
        repointing.map((c) => [c.id, replacement(c)!.id]),
      );
      features = snapshot.features.map((f) => repointThroughRemap(f, remap));
    }
    const cited = new Set<VertexId>();
    for (const f of features) for (const id of referencedVertexIds(f)) cited.add(id);

    const bodies = new Map(snapshot.vertices.byId);
    for (const c of repointing) {
      // 元の番号を参照する地物が残っていなければ、元の番号の頂点だけを削除する（`pruneVertexStore`
      // は、ほかの頂点まで削除する）。残っていれば頂点も残し、検査で検出されるようにする。新しい
      // 番号の頂点は、付け替えた地物が参照する歴史の錨にだけ追加する。
      if (!cited.has(c.id)) bodies.delete(c.id);
      const target = replacement(c)!;
      if (cited.has(target.id) && !bodies.has(target.id)) {
        bodies.set(target.id, target);
      }
    }
    for (const c of plain) bodies.set(c.id, createVertex(c.id, c.after));
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(features, createVertexStore([...bodies.values()])),
    );
  });
  return changed ? { entries } : series;
}
