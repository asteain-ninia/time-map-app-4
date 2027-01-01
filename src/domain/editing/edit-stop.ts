// 編集が止まる年（要件定義書 §4.7 の原則 2・3、FR-55）。
//
// 見ている年の編集は、より新しい最初の歴史の錨の手前で止まる。二次錨では止まらない。止まる理由を
// 二次錨に持たせると、原因の歴史の錨が無くなっても止まり続けるので、毎回、歴史の錨から求め直す。
// 座標は比べない。同じ位置へ動かした記録かどうかでは、答えを変えない。
//
// 求め方は 2 つあり、編集が書き換える記録で使い分ける。
//   - {@link featureEditStop}: 編集した地物の記録だけを変える編集（名前・種別ラベル・色・所属、輪の
//     追加と削除、その地物の輪から頂点を外すだけの削除）。
//   - {@link vertexEditStops}: 頂点を引くほかの地物の記録も変える編集（頂点・地物の移動、一直線上の
//     共有頂点の追加と削除）。
//
// 記録は、系列の持ち主の地物だけが載る形（技術方針 §6.15）を前提にする。原因の地物は、系列の
// 持ち主で答える。
//
// まだ本体のどこからも呼んでいない（`docs/現状.md` の B1520）。

import { resolveAt, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import type { AnchorSnapshot } from '../anchor';
import { referencedVertexIds } from '../feature';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compareNormalized, normalize, type Normalized } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/** 編集を止める歴史の錨 1 本。 */
export interface EditStopCause {
  /** 歴史の錨の持ち主。 */
  readonly featureId: FeatureId;
  readonly anchorId: AnchorId;
  /** 歴史の錨の開始。 */
  readonly start: TimePoint;
}

/** 編集が止まる年と、その原因。 */
export interface EditStop {
  /** 止まる年。見ている年より必ず新しい。編集は、この年の手前まで効く。 */
  readonly at: TimePoint;
  /**
   * `at` に始まる歴史の錨の全部。地物の id、歴史の錨の id の順に並べる（記録の並び順に依らない）。
   * 1 本以上ある。
   */
  readonly causes: readonly EditStopCause[];
}

/** 見ている年より新しい歴史の錨 1 本。`start` は正規化した開始。 */
interface LaterEntry {
  readonly entry: AnchorEntry;
  readonly start: Normalized;
}

/** {@link LaterEntry} と、原因として答える形。同じ歴史の錨には、同じ `cause` を使い回す。 */
interface LaterAnchor extends LaterEntry {
  readonly cause: EditStopCause;
}

/** `t` より新しい年に始まる歴史の錨。二次錨は入れない。`t` ちょうどに始まるものも入れない。 */
function laterHistoryEntries({ entries }: AnchorSeries, t: Normalized, calendar: Calendar): LaterEntry[] {
  const out: LaterEntry[] = [];
  for (const entry of entries) {
    if (entry.secondary) continue;
    const start = normalize(entry.start, calendar);
    if (compareNormalized(start, t) > 0) out.push({ entry, start });
  }
  return out;
}

function laterHistoryAnchors(
  featureId: FeatureId,
  series: AnchorSeries,
  t: Normalized,
  calendar: Calendar,
): LaterAnchor[] {
  return laterHistoryEntries(series, t, calendar).map(({ entry, start }) => ({
    entry,
    start,
    cause: { featureId, anchorId: entry.anchor.id, start: entry.start },
  }));
}

/** いちばん古いもの。系列の並びを信じず、開始を比べて取る。 */
function oldestOf<T extends LaterEntry>(later: readonly T[]): T | undefined {
  let oldest: T | undefined;
  for (const candidate of later) {
    if (oldest === undefined || compareNormalized(candidate.start, oldest.start) < 0) oldest = candidate;
  }
  return oldest;
}

/** 求めている途中の、止まる年と原因。 */
interface PendingStop {
  at: Normalized;
  causes: EditStopCause[];
}

/** `candidate` が今の答えより古ければ置き換え、同じ年なら原因に足す。 */
function offer(pending: PendingStop | undefined, candidate: LaterAnchor): PendingStop {
  if (pending === undefined) return { at: candidate.start, causes: [candidate.cause] };
  const order = compareNormalized(candidate.start, pending.at);
  if (order < 0) {
    pending.at = candidate.start;
    pending.causes = [candidate.cause];
  } else if (order === 0 && !pending.causes.includes(candidate.cause)) {
    pending.causes.push(candidate.cause);
  }
  return pending;
}

function byIds(a: EditStopCause, b: EditStopCause): number {
  if (a.featureId !== b.featureId) return a.featureId < b.featureId ? -1 : 1;
  if (a.anchorId !== b.anchorId) return a.anchorId < b.anchorId ? -1 : 1;
  return 0;
}

function stopOf({ causes }: PendingStop): EditStop {
  const sorted = causes.length === 1 ? causes : [...causes].sort(byIds);
  return { at: sorted[0]!.start, causes: sorted };
}

/**
 * `series` の、`time` より新しい最初の歴史の錨。二次錨は飛ばす。`time` ちょうどに始まる歴史の錨は
 * 数えない。無ければ undefined。
 */
export function nextHistoryAnchorIn(
  series: AnchorSeries,
  time: TimePoint,
  calendar: Calendar,
): AnchorEntry | undefined {
  return oldestOf(laterHistoryEntries(series, normalize(time, calendar), calendar))?.entry;
}

/**
 * 地物の項目（名前・種別ラベル・色・所属・その地物だけが引く頂点など）の編集が止まる年。
 * `featureIds` の系列の、`time` より新しい最初の歴史の錨の開始。無ければ null（止まらない）。
 *
 * `featureIds` は、数える系列の持ち主。ふつうは編集する地物 1 つ。2 つ以上も渡せる。直轄領だけの
 * 国のように、1 つの面の記録が 2 つの系列（国と直轄領）に分かれるとき、どの編集で両方を数えるかは
 * 決まっていない。系列の途切れと終わりの年は数えない。
 */
export function featureEditStop(
  histories: readonly FeatureHistory[],
  featureIds: readonly FeatureId[],
  time: TimePoint,
  calendar: Calendar,
): EditStop | null {
  const t = normalize(time, calendar);
  const ids = new Set(featureIds);
  let pending: PendingStop | undefined;
  for (const { featureId, series } of histories) {
    if (!ids.has(featureId)) continue;
    const next = oldestOf(laterHistoryAnchors(featureId, series, t, calendar));
    if (next !== undefined) pending = offer(pending, next);
  }
  return pending === undefined ? null : stopOf(pending);
}

/**
 * 記録が引く頂点のうち `wanted` にあるものを `visit` に渡す。同じ頂点を 2 度渡すことがある。
 *
 * 先に頂点の表で絞る。表に無い頂点を引く記録は不整合で、数えない。
 */
function forEachCited(
  { features, vertices }: AnchorSnapshot,
  wanted: ReadonlySet<VertexId>,
  visit: (id: VertexId) => void,
): void {
  const held = vertices.byId;
  let any = false;
  if (held.size <= wanted.size) {
    for (const id of held.keys()) {
      if (wanted.has(id)) {
        any = true;
        break;
      }
    }
  } else {
    for (const id of wanted) {
      if (held.has(id)) {
        any = true;
        break;
      }
    }
  }
  if (!any) return;
  for (const feature of features) {
    for (const id of referencedVertexIds(feature)) {
      if (wanted.has(id) && held.has(id)) visit(id);
    }
  }
}

/**
 * 頂点の編集（頂点・地物の移動、一直線上の共有頂点の追加と削除）が止まる年を、頂点ごとに返す。
 * 止まらない頂点は、表に入れない。次のうち、いちばん古い年で止まる。
 *
 * - `time` の記録でその頂点を引いている地物それぞれの、`time` より新しい最初の歴史の錨。
 *   その歴史の錨が頂点を引いていなくても止まる。`time` の記録は、二次錨でもよい。
 * - `time` より新しい歴史の錨のうち、その頂点を引いているもの。`time` に存在しない地物と、
 *   `time` にはその頂点を引いていない地物の歴史の錨も入る。
 *
 * `vertexIds` は、`time` の記録にある番号で渡す。動いた先に新しい番号を付ける移動
 * （`movedVertexRenames`）では、付け替える前の番号。頂点が何千あっても、記録を歩くのは 1 回。
 *
 * `seriesOf` は、`time` に頂点を引いている地物の、「その地物の歴史の錨」を数える系列の持ち主を
 * 返す（その地物自身も入れる）。省けば、その地物の系列だけ。直轄領や州の引く頂点を、国の歴史の錨
 * でも止めるなら、ここで国を足す。止めるかどうかは決まっていない。
 */
export function vertexEditStops(
  histories: readonly FeatureHistory[],
  vertexIds: Iterable<VertexId>,
  time: TimePoint,
  calendar: Calendar,
  seriesOf?: (holderId: FeatureId) => readonly FeatureId[],
): ReadonlyMap<VertexId, EditStop> {
  const wanted = new Set(vertexIds);
  const stops = new Map<VertexId, EditStop>();
  if (wanted.size === 0) return stops;
  const t = normalize(time, calendar);
  const pending = new Map<VertexId, PendingStop>();
  const nextOf = new Map<FeatureId, LaterAnchor>();
  for (const { featureId, series } of histories) {
    const later = laterHistoryAnchors(featureId, series, t, calendar);
    const next = oldestOf(later);
    if (next !== undefined) nextOf.set(featureId, next);
    for (const anchor of later) {
      forEachCited(anchor.entry.anchor.snapshot, wanted, (id) => {
        pending.set(id, offer(pending.get(id), anchor));
      });
    }
  }
  if (nextOf.size > 0) {
    for (const { featureId, series } of histories) {
      const nexts: LaterAnchor[] = [];
      for (const id of seriesOf?.(featureId) ?? [featureId]) {
        const next = nextOf.get(id);
        if (next !== undefined) nexts.push(next);
      }
      if (nexts.length === 0) continue;
      const now = resolveAt(series, time, calendar);
      if (now.kind !== 'present') continue;
      forEachCited(now.entry.anchor.snapshot, wanted, (id) => {
        let stop = pending.get(id);
        for (const next of nexts) stop = offer(stop, next);
        if (stop !== undefined) pending.set(id, stop);
      });
    }
  }
  // 原因が 1 本の答えは、同じ歴史の錨で止まる頂点の間で使い回す。
  const single = new Map<EditStopCause, EditStop>();
  for (const [id, stop] of pending) {
    if (stop.causes.length > 1) {
      stops.set(id, stopOf(stop));
      continue;
    }
    const cause = stop.causes[0]!;
    let shared = single.get(cause);
    if (shared === undefined) single.set(cause, (shared = stopOf(stop)));
    stops.set(id, shared);
  }
  return stops;
}
