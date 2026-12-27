// ドメイン層（U44 / 編集）: 動かした頂点の座標を、その頂点が次に本当に動く記録まで、後の年へ引き継ぐ。
//
// 歴史の錨は、その時点の全体の写しなので、T より後ろの錨は、T で動かす前の座標を持っている。隣り合う 2 国の角を 0 年で
// 動かしても、片方が 1500 年に錨を持っていると、1500 年からは移動前の座標が効いて、国境が裂ける。
//
// 決まり（所有者の裁定「保存は必ずいま見ている年に効く」から導いた。属性の引き継ぎ {@link ../editing/carry-forward} と
// 同じ考え方）: T で頂点 V を動かしたら、同じ id を持つ全履歴の T より後ろの錨を順に見て、V が旧座標と同じ点である間は
// 新座標に書き換え、最初に別の点を持つ錨で止める。記録された移動は書き換えない。
//
// - 同じ点かは、量子化の目盛りで読む（{@link heldUnmoved}。B354）。同じ id の体は、年によって末尾の桁や経度の表記
//   （180 と -180）だけが違うことがある。ビットで比べると、その錨だけ旧座標に残り、同じ年の座標が食い違う。
// - 止まる年は、頂点ごとに全部の履歴で 1 つにする（{@link limitCarriesAcrossHistories}）。読み込みの検査は、同じ年の同じ
//   id の座標が履歴の間で違うことを断る。錨にその頂点が無いことは「動いた」ではないので、飛ばして先へ進む。無い錨で打ち
//   切ると、いったん参照を外して引き直した面だけに旧座標が残る。
// - 旧座標に戻る記録があり、新座標を持ち続ける履歴がその年にも効いているなら、戻った年から引き継ぎを再開する。再開しないと、
//   戻った年の錨だけが旧座標に残り、隣と食い違う。新座標を持ち続ける履歴が居なければ再開しない。戻る記録も、記録された
//   移動だからである。
// - T の時点に存在しない履歴も見る。1500 年から現れる隣の国の錨も、移動前の座標を持っている。
//
// 書き換えた錨が何本あっても、1 回の操作・1 つの取り消し単位である。純粋。時刻は U02 の `compare` で比べる（教訓 5.16）。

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

/** 引き継ぎの材料 1 件。T の直前の座標（旧値）と同じ点を持つ錨だけを、移動後の頂点に書き換える（{@link heldUnmoved}）。 */
export interface MovedVertexCarry {
  readonly id: VertexId;
  readonly before: WorldCoordinate;
  readonly after: WorldCoordinate;
  /**
   * どれかの履歴でこの頂点が実際に動く、最も早い年。この年から先の錨は書き換えない
   * （{@link limitCarriesAcrossHistories} が決める）。無ければ履歴の中で動くまで進む。
   */
  readonly until?: TimePoint;
  /**
   * 動いた区間が終わり、どの履歴でも旧座標（または頂点の無い記録）に戻る年。あればこの年から引き
   * 継ぎを再開する（{@link limitCarriesAcrossHistories} が決める）。
   */
  readonly resumeAt?: TimePoint;
  /**
   * 動いた角に発行した、新しい番号の頂点。指定されていれば、より新しい年の歴史の錨では実体の座標を書き換えずに、
   * 旧番号を参照する地物をすべてこの番号へ付け替え、参照する地物が残らなければ旧番号の実体を削除する。
   * 指定されていなければ、旧番号の実体を `after` へ書き換える。
   */
  readonly repointTo?: Vertex;
  /**
   * B459: 新規採番ではなく既存の吸着先へ付け替える。畳めない並びでは、この系列の引き継ぎも止める。
   * 通常の移動で発行する repointTo とは別物。吸着の記録は finishSnap が 1 件だけ残す。
   */
  readonly snapTo?: Vertex;
}

/**
 * 移動した頂点の一覧と、移動前の体の対応表から、引き継ぎの材料を作る。旧値が引けない頂点は、書き換えてよい根拠が無いので
 * 外す。記録の体が変わらない頂点も外す。
 *
 * ここではビットまで比べる（{@link heldUnmoved} とは別の問い）。表記だけが変わる移動（経度 180 から -180 など）も材料に
 * して、後ろの錨の表記を揃える。外すと、同じ年の同じ id の表記が履歴によって割れる（B344）。
 */
export function movedVertexCarries(
  movedVertices: readonly Vertex[],
  beforeBodies: ReadonlyMap<VertexId, WorldCoordinate>,
  movedVertexRenames?: ReadonlyMap<VertexId, VertexId>,
): readonly MovedVertexCarry[] {
  // 付け替えでは `movedVertices` の体は新しい番号で、`beforeBodies` は旧番号で引く。材料の `id` は旧番号である。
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
 * 後ろの錨が持つ体 `held` が、移動前の体 `before` から動いていないか。止まる年を決める所と書き換える所が、同じこれを使う。
 * 別々に比べると、止まる年が履歴ごとに割れる。
 *
 * 比べ方は {@link samePointAcrossSeam}（経度を折り返し、量子化の目盛りで比べる）。データ整合性チェックが同じ座標と読む組
 * （`quantizedEqual`）は、必ず「動いていない」になる。
 */
function heldUnmoved(held: WorldCoordinate, before: WorldCoordinate): boolean {
  return samePointAcrossSeam(held, before);
}

/**
 * 頂点ごとの止まる年を、すべての履歴を確認して決める。T より新しい年で、旧座標と別の点（{@link heldUnmoved}）を持つ
 * 最初の錨の年になる。履歴ごとに異なると、同じ年の同じ id の座標が食い違う（`VertexCoordinateDivergence`）。渡すのは
 * 編集前の履歴。
 */
export function limitCarriesAcrossHistories(
  allSeries: readonly AnchorSeries[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
): readonly MovedVertexCarry[] {
  if (carries.length === 0) return carries;
  const byId = new Map<VertexId, MovedVertexCarry>(carries.map((c) => [c.id, c]));
  // 頂点ごとに、動いた区間（旧座標と別の点を持つ錨が有効な区間）と、旧座標を持つ錨が有効な区間を集める。後者は再開の
  // 条件に使うので、確定の年に有効な錨も入れる。
  const movedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  const unmovedSpans = new Map<VertexId, { start: TimePoint; end: TimePoint | null }[]>();
  for (const series of allSeries) {
    series.entries.forEach((entry, i) => {
      // 錨の頂点表と材料の小さいほうを回す（各系列 10 錨・材料 2,615 件で、回すだけで 1,800 万回になっていた）。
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
    // 最初の動いた区間と、それに重なるか連続する区間を合わせた全体が終わる年が、再開の年。終わりが
    // 無ければ再開しない。
    let resumeAt: TimePoint | null = spans[0]!.end;
    for (const span of spans.slice(1)) {
      if (resumeAt === null) break;
      if (compare(span.start, resumeAt, calendar) > 0) break;
      if (span.end === null || compare(span.end, resumeAt, calendar) > 0) resumeAt = span.end;
    }
    if (resumeAt === null) return { ...carry, until };
    // 再開するのは、新座標を持ち続ける錨が再開の年にも有効なときだけ。旧座標を持ち、止まる年より前に始まり、再開の
    // 年より後まで続く錨がそれに当たる（書き換えられて新座標を持つ）。無ければ、戻る記録をそのまま残す。
    const keepsNewCoordinate = (unmovedSpans.get(carry.id) ?? []).some(
      (span) =>
        compare(span.start, until, calendar) < 0 &&
        (span.end === null || compare(span.end, resumeAt, calendar) > 0),
    );
    return keepsNewCoordinate ? { ...carry, until, resumeAt } : { ...carry, until };
  });
}

/**
 * 引き継ぎの歩き方。{@link vertexCarryForwardTargets} と {@link applyVertexCarryForward} が使う（教訓 5.29）。`visit` には、
 * 書き換える錨と、その錨で書き換える頂点の一覧を渡す。
 */
function walkVertexCarryForward(
  entries: readonly AnchorEntry[],
  baseTime: TimePoint,
  carries: readonly MovedVertexCarry[],
  calendar: Calendar,
  visit: (entry: AnchorEntry, applicable: readonly MovedVertexCarry[]) => void,
): void {
  if (carries.length === 0) return;
  // 表は、より新しい年の錨がある系列でのみ作成する。すべての系列がここを通るため、頂点の多い面情報の移動では、
  // 表の作成時間が確定の計算 1 区切りの長さをほぼ決める。
  let carrying: Map<VertexId, MovedVertexCarry> | undefined;

  entries.forEach((entry, i) => {
    // 「T より後ろ」だけ。T ちょうどの錨は移動そのものが書いている。
    if (compare(entry.start, baseTime, calendar) <= 0) return;
    const applicable: MovedVertexCarry[] = [];
    const left = (carrying ??= new Map(carries.map((c) => [c.id, c])));
    // この錨が持っていない頂点は見ない。動いたわけではないので、後の錨へ進む。
    forEachHeldVertex(entry.anchor.snapshot.vertices, left, (carry, held) => {
      if (!heldUnmoved(held.coordinate, carry.before)) {
        // ここでその頂点が実際に動いているので、この錨は書き換えない。旧座標に戻る年があれば再開するので、引き継ぎ
        // 情報は残す。
        if (carry.snapTo !== undefined || carry.resumeAt === undefined) left.delete(carry.id);
        return;
      }
      if (carry.snapTo !== undefined) {
        const { features } = entry.anchor.snapshot;
        // 同じ輪・線が吸着先も引く錨で止める。付け替えられない旧番号の体は決して動かさない。
        if (features.some((f) => collapsesOnRepoint(f, carry.id, carry.snapTo!.id))) {
          left.delete(carry.id);
          return;
        }
        if (!features.some((f) => referencedVertexIds(f).includes(carry.id))) return;
      }
      // ほかの履歴でこの頂点が動いている区間の錨は書き換えない。ただし、旧座標に戻る年まで有効な錨は書き換え、戻った
      // 年から隣と座標を合わせる。区間の中では、もとから食い違っていた座標が変わるだけである。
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
 * その移動が **書き換える先の錨** を古い順に返す（画面に「どこまで効いたか」を表示するための
 * 情報）。空なら「この移動はこの年より後ろに触らない」。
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
 * 引き継ぎを適用した系列を返す。入力は変えず、書き換えが無ければ入力をそのまま返す（呼び出し側のメモを保つため）。
 * 書き換えるのは錨のコピーの中身だけで、開始・終わり・錨の id は変えない。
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
    // 付け替え先の新しい番号の実体が、その歴史の錨に別の点で既にあれば、付け替えずに旧番号のまま残す（既存の実体を
    // 上書きしない）。吸着では、より新しい年に吸着先の実体があれば、それを保って共有する。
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
      // 旧番号を参照する地物が残っていなければ、旧番号の頂点データだけを削除する（`pruneVertexStore` は、対象でない
      // 頂点データまで削除する）。残っていれば頂点データも残し、検査で見つかるようにする。新しい番号の頂点データは、
      // 付け替えた地物が参照する錨にだけ入れる。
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
