// 記録を自分の系列だけに置く形へ直す。歴史の錨には、その系列の持ち主の地物だけが載る。
//
// 持ち主でない地物の記録は、その地物の系列へ移す。取り込みの道具が作った、上位領域の歴史の錨に
// 下位領域をまとめて書いた形と、年によって自分の系列とほかの系列に分かれた形が対象になる。
//
// - {@link liftRecordsToOwnSeries}: 全部の系列を直す。開くときに使う。
// - {@link moveRecordsOutOf}: 移す本体。上と、孤立した系列の修復が使う。
// - {@link mergeRecordsIntoOwnSeries}: もう自分の系列を持つ地物の記録を、無い年の分だけ足す。
// - {@link guestIdsOf}: 系列に載っている、持ち主でない地物。読み込みの検査も使う。

import type { Anchor, AnchorSnapshot } from '../anchor';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  effectiveEnd,
  normalizeSeries,
  resolveAt,
  withUniqueAnchorId,
  type AnchorEntry,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import {
  pruneVertexStore,
  referencedVertexIds,
  withParentId,
  type Feature,
} from '../feature';
import { idToString, stringTupleKey, type FeatureId } from '../ids';
import { seriesCarriesOwner } from '../editing/ownerless-history';
import type { FeatureHistory } from '../persistence/serialize';
import { joinableAnchors } from '../hierarchy/existence';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { VertexStore } from '../vertex';

import { featurePresence, subtractIntervals, type TimeInterval } from './series-intervals';
import { materializeOwnSeries } from './materialize';

/**
 * 持ち主が、自分の系列のどの歴史の錨にも載っていないか（孤立した系列）。
 * 読み込みの検査（`detectOrphanHistories`）も同じ決まりを使う。
 */
export function isOrphanHistory(history: FeatureHistory): boolean {
  return !seriesCarriesOwner(history.series, history.featureId);
}

/**
 * 系列に載っている、持ち主でない地物の id（現れた順。重複なし）。
 *
 * 孤立した系列では空を返す。その中身は、読み込みの検査の「孤立した歴史」の行で、利用者が残すか
 * 捨てるかを選ぶ。
 */
export function guestIdsOf(history: FeatureHistory): readonly FeatureId[] {
  return isOrphanHistory(history) ? [] : nonOwnerIdsOf(history);
}

/** 系列に載っている、持ち主でない地物の id（孤立した系列でも数える。現れた順。重複なし）。 */
function nonOwnerIdsOf(history: FeatureHistory): readonly FeatureId[] {
  const seen = new Set<FeatureId>();
  const out: FeatureId[] = [];
  for (const entry of history.series.entries) {
    for (const f of entry.anchor.snapshot.features) {
      if (f.id === history.featureId || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f.id);
    }
  }
  return out;
}

/** 2 つの地物の記録が同じか（中身と、参照する頂点の id と座標が、どれも厳密に同じ）。 */
function sameRecord(a: Feature, aStore: VertexStore, b: Feature, bStore: VertexStore): boolean {
  if (JSON.stringify(a) !== JSON.stringify(b)) return false;
  for (const id of referencedVertexIds(a)) {
    const va = aStore.byId.get(id);
    const vb = bStore.byId.get(id);
    if (va === undefined || vb === undefined) {
      if (va !== vb) return false;
      continue;
    }
    if (JSON.stringify(va) !== JSON.stringify(vb)) return false;
  }
  return true;
}

/**
 * 2 つの歴史の錨の中身が同じか。地物は id ごとに比べ、並び順は問わない。どの地物も使わない頂点は
 * 比べない。
 */
function sameSnapshotContent(a: AnchorSnapshot, b: AnchorSnapshot): boolean {
  if (a.features.length !== b.features.length) return false;
  const byId = new Map<FeatureId, Feature>(b.features.map((f) => [f.id, f]));
  if (byId.size !== b.features.length) return false;
  for (const fa of a.features) {
    const fb = byId.get(fa.id);
    if (fb === undefined) return false;
    if (!sameRecord(fa, a.vertices, fb, b.vertices)) return false;
  }
  return true;
}

/** 錨の中の、系列の持ち主の記録。 */
function ownerRecordIn(entry: AnchorEntry, ownerId: FeatureId): Feature | undefined {
  return entry.anchor.snapshot.features.find((f) => f.id === ownerId);
}

/** 錨から `drop` の地物を外し、どの地物も参照しなくなった頂点を剪定する。 */
function withoutFeatures(entry: AnchorEntry, drop: ReadonlySet<FeatureId>): AnchorEntry {
  const before = entry.anchor.snapshot;
  const features = before.features.filter((f) => !drop.has(f.id));
  if (features.length === before.features.length) return entry;
  return {
    anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruneVertexStore(before.vertices, features))),
    start: entry.start,
    end: entry.end,
  };
}

/**
 * 区間を、自分の系列の歴史の錨の始まりで分ける。区間の途中に、持ち主の載っていない歴史の錨が
 * 始まっていると、足した記録がその年から隠れてしまう。分けておけば、同じ始まりのものは後に渡した
 * 側が残る（`normalizeSeries`）。
 */
function cutAtEntryStarts(
  pieces: readonly TimeInterval[],
  entries: readonly AnchorEntry[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const piece of pieces) {
    let start = piece.start;
    for (const e of entries) {
      if (compare(e.start, start, calendar) <= 0) continue;
      if (piece.end !== null && compare(e.start, piece.end, calendar) >= 0) continue;
      out.push({ start, end: e.start });
      start = e.start;
    }
    out.push({ start, end: piece.end });
  }
  return out;
}

/** {@link mergeRecordsIntoOwnSeries} の結果。 */
export interface MergeIntoOwnSeriesResult {
  readonly histories: readonly FeatureHistory[];
  /** 同じ年に自分の系列と食い違っていたので捨てた、写し元の記録の件数。 */
  readonly discarded: number;
  /** 記録をまとめた地物（写し元に居た、自分の系列を持つ地物）。 */
  readonly mergedIds: readonly FeatureId[];
  /** 自分の系列へ足した錨（畳む候補を見分けるため。中身は錨そのもの）。 */
  readonly addedAnchors: ReadonlySet<Anchor>;
}

/**
 * 地物の id から、その系列の位置を引く表。持ち主が載っている系列を優先し、無ければ載っていない
 * 系列を使う。記録を足すと、孤立した系列ではなくなる。
 */
function ownSeriesIndex(histories: readonly FeatureHistory[]): ReadonlyMap<FeatureId, number> {
  const withOwner = new Map<FeatureId, number>();
  const anyIndex = new Map<FeatureId, number>();
  histories.forEach((h, i) => {
    if (!anyIndex.has(h.featureId)) anyIndex.set(h.featureId, i);
    if (!withOwner.has(h.featureId) && !isOrphanHistory(h)) withOwner.set(h.featureId, i);
  });
  const out = new Map<FeatureId, number>(anyIndex);
  for (const [id, i] of withOwner) out.set(id, i);
  return out;
}

/**
 * 元の系列（`isSource` が真のもの）に載っている持ち主でない地物のうち、もう自分の系列を
 * 持つものの記録を、自分の系列に無い年の分だけ足し、元の系列からは外す。
 *
 * - 自分の系列にある年は、持ち主が載っている歴史の錨だけで数える。覆う区間で数えると、
 *   持ち主の載っていない年の記録を捨ててしまう。
 * - 同じ年に両方の記録があれば、自分の系列を正とする。中身が違った元の記録は `discarded` に
 *   数える。
 * - 頂点は、その地物が使う分だけを持っていく。元の歴史の錨で使われなくなった頂点は除く。
 * - 持ち主の載っていない自分の歴史の錨が、この呼び出しで空になるなら、足した記録で置き換える。
 *   ほかの地物がまだ載っているなら、置き換えるとその地物が消えるので、もうある年と数え、
 *   元の記録は `discarded` に数える。
 * - 足した記録は、自分の系列の位置に入る。頂点の座標が系列の間で食い違うデータでは、
 *   どちらが勝つかが変わることがある。
 */
export function mergeRecordsIntoOwnSeries(
  histories: readonly FeatureHistory[],
  isSource: (history: FeatureHistory) => boolean,
  calendar: Calendar,
): MergeIntoOwnSeriesResult {
  const ownIndex = ownSeriesIndex(histories);
  // 孤立した元の系列の持ち主。修復で無くなるので、上位領域として比べない。
  const vanishing = new Set<FeatureId>();
  for (const h of histories) if (isSource(h) && isOrphanHistory(h)) vanishing.add(h.featureId);
  /** この呼び出しで、系列 `holderIndex` から外す地物か。下の本体と同じ判定。 */
  const removedHere = (holder: FeatureHistory, holderIndex: number, f: Feature): boolean => {
    if (f.id === holder.featureId || !isSource(holder)) return false;
    const t = ownIndex.get(f.id);
    return t !== undefined && t !== holderIndex;
  };
  const coverage = new Map<FeatureId, readonly TimeInterval[]>();
  /** もうある年。持ち主が載っている年と、持ち主は載っていないがほかの地物がまだ載っている年。 */
  const coveredOf = (id: FeatureId, own: FeatureHistory, ownIdx: number): readonly TimeInterval[] => {
    let c = coverage.get(id);
    if (c === undefined) {
      const blocked: TimeInterval[] = [];
      own.series.entries.forEach((e, i) => {
        const features = e.anchor.snapshot.features;
        if (features.some((x) => x.id === own.featureId)) return;
        if (!features.some((x) => !removedHere(own, ownIdx, x))) return;
        const end = effectiveEnd(own.series.entries, i, calendar);
        if (end !== null && compare(e.start, end, calendar) >= 0) return;
        blocked.push({ start: e.start, end });
      });
      c = [...featurePresence([own], id, calendar), ...blocked];
      coverage.set(id, c);
    }
    return c;
  };

  const additions = new Map<number, AnchorEntry[]>();
  const removals = new Map<number, Map<number, Set<FeatureId>>>();
  const mergedIds: FeatureId[] = [];
  const mergedSeen = new Set<FeatureId>();
  let discarded = 0;

  histories.forEach((source, sourceIndex) => {
    if (!isSource(source)) return;
    const entries = source.series.entries;
    entries.forEach((entry, i) => {
      for (const f of entry.anchor.snapshot.features) {
        if (f.id === source.featureId) continue;
        const targetIndex = ownIndex.get(f.id);
        if (targetIndex === undefined || targetIndex === sourceIndex) continue;
        const own = histories[targetIndex];
        if (own === undefined) continue;
        // 写し元から外す（足すかどうか・捨てるかどうかによらない。決まりは「持ち主だけが載る」）。
        let perEntry = removals.get(sourceIndex);
        if (perEntry === undefined) {
          perEntry = new Map();
          removals.set(sourceIndex, perEntry);
        }
        const drop = perEntry.get(i);
        if (drop === undefined) perEntry.set(i, new Set([f.id]));
        else drop.add(f.id);
        if (!mergedSeen.has(f.id)) {
          mergedSeen.add(f.id);
          mergedIds.push(f.id);
        }

        const end = effectiveEnd(entries, i, calendar);
        if (end !== null && compare(entry.start, end, calendar) >= 0) continue; // 効いていない錨
        const record: TimeInterval = { start: entry.start, end };
        const uncovered = subtractIntervals([record], coveredOf(f.id, own, targetIndex), calendar);
        const pieces = cutAtEntryStarts(uncovered, own.series.entries, calendar);
        const store = pruneVertexStore(entry.anchor.snapshot.vertices, [f]);
        const list = additions.get(targetIndex) ?? [];
        for (const piece of pieces) {
          list.push(
            createAnchorEntry(
              createAnchor(deriveAnchorId(f.id, piece.start), createAnchorSnapshot([f], store)),
              piece.start,
              piece.end,
            ),
          );
        }
        additions.set(targetIndex, list);
        // もうある年に、自分の系列と違う中身（自分の記録が無い年も含む）があったか。あれば、
        // 捨てた記録として 1 件数える。始まりの年だけを比べると、途中で変わった年を見落とすので、
        // 自分の歴史の錨の始まりで分けて、区間ごとに比べる（{@link sameRecord}）。
        const comparable = f.parentId !== undefined && vanishing.has(f.parentId) ? withParentId(f, undefined) : f;
        const overlaps = cutAtEntryStarts(subtractIntervals([record], uncovered, calendar), own.series.entries, calendar);
        const differs = overlaps.some((overlap) => {
          const r = resolveAt(own.series, overlap.start, calendar);
          if (r.kind !== 'present') return true;
          const mine = r.entry.anchor.snapshot.features.find((x) => x.id === f.id);
          if (mine === undefined) return true;
          const mineComparable =
            mine.parentId !== undefined && vanishing.has(mine.parentId) ? withParentId(mine, undefined) : mine;
          return !sameRecord(mineComparable, r.entry.anchor.snapshot.vertices, comparable, entry.anchor.snapshot.vertices);
        });
        if (differs) discarded += 1;
      }
    });
  });

  if (removals.size === 0) return { histories, discarded, mergedIds, addedAnchors: new Set() };

  const addedAnchors = new Set<Anchor>();
  const out = histories.map((h, k) => {
    const drops = removals.get(k);
    const extra = additions.get(k);
    if (drops === undefined && (extra === undefined || extra.length === 0)) return h;
    let entries: readonly AnchorEntry[] = h.series.entries;
    if (drops !== undefined) {
      entries = entries.map((e, i) => {
        const drop = drops.get(i);
        return drop === undefined ? e : withoutFeatures(e, drop);
      });
    }
    if (extra === undefined || extra.length === 0) {
      return { featureId: h.featureId, series: { entries } };
    }
    const merged: AnchorEntry[] = [...entries];
    for (const e of extra) {
      const anchor = withUniqueAnchorId(merged, e.anchor);
      addedAnchors.add(anchor);
      merged.push(createAnchorEntry(anchor, e.start, e.end));
    }
    return { featureId: h.featureId, series: normalizeSeries(merged, calendar) };
  });
  return { histories: out, discarded, mergedIds, addedAnchors };
}

/** {@link moveRecordsOutOf} の結果。 */
export interface MoveRecordsOutResult {
  readonly histories: readonly FeatureHistory[];
  /** 新しく自分の系列を得た地物。 */
  readonly createdIds: readonly FeatureId[];
  /** 既に自分の系列を持っていて、写し元の記録をまとめた地物。 */
  readonly mergedIds: readonly FeatureId[];
  /** 同じ年に自分の系列と食い違っていたので捨てた記録の件数。 */
  readonly discarded: number;
  /** 自分の系列へ足した錨（畳む候補を見分けるため）。 */
  readonly addedAnchors: ReadonlySet<Anchor>;
}

/**
 * 元の系列（`isSource` が真のもの）に載っている、持ち主でない地物の記録を、その地物の系列へ
 * 移す。
 *
 * 1. 自分の系列を持たない地物は、`materializeOwnSeries` で作る。作った系列は、元の系列のすぐ
 *    後ろに置く。
 * 2. もう自分の系列を持つ地物は、{@link mergeRecordsIntoOwnSeries} で足す。
 *
 * 作るほうを先にする。足すほうは、持ち主の載っていない歴史の錨を置き換えることがあり、
 * そこにまだ作っていない地物が載っていると、記録が消える。`isSource` は、
 * 作った後の系列にもう一度当てるので、系列の中身で決めること。空になった元の系列は消える。
 */
export function moveRecordsOutOf(
  histories: readonly FeatureHistory[],
  isSource: (history: FeatureHistory) => boolean,
  calendar: Calendar,
): MoveRecordsOutResult {
  const owned = new Set<FeatureId>(histories.map((h) => h.featureId));
  const withoutOwn: FeatureId[] = [];
  for (const h of histories) {
    if (!isSource(h)) continue;
    for (const id of nonOwnerIdsOf(h)) if (!owned.has(id)) withoutOwn.push(id);
  }
  const created = materializeOwnSeries(histories, withoutOwn, calendar);
  const merged = mergeRecordsIntoOwnSeries(created.histories, isSource, calendar);
  return {
    histories: merged.histories,
    createdIds: created.materializedIds,
    mergedIds: merged.mergedIds,
    discarded: merged.discarded,
    addedAnchors: merged.addedAnchors,
  };
}

/** {@link liftRecordsToOwnSeries} の結果。 */
export interface LiftRecordsResult {
  readonly histories: readonly FeatureHistory[];
  /** 新しく自分の系列を得た地物。 */
  readonly createdIds: readonly FeatureId[];
  /** もう自分の系列を持っていて、ほかの系列の中の記録を足した地物。 */
  readonly mergedIds: readonly FeatureId[];
  /** 同じ年に自分の系列と食い違っていたので捨てた記録の件数。 */
  readonly discarded: number;
}

/** 系列の持ち主と、歴史の錨の id の組。まとめる候補のキー。 */
function entryKey(ownerId: FeatureId, anchor: Anchor): string {
  return stringTupleKey([idToString(ownerId), idToString(anchor.id)]);
}

/**
 * 元の系列でまとめる歴史の錨。持ち主の記録は前と同じで、ほかの地物だけが変わったもの。
 * 外す前の中身で決める。全体が前と同じもの（［この年に歴史の錨を作成］だけで作ったもの）は残す。
 */
function sourceSideCollapsible(sources: readonly FeatureHistory[]): ReadonlySet<string> {
  const out = new Set<string>();
  for (const h of sources) {
    const entries = h.series.entries;
    for (let i = 1; i < entries.length; i += 1) {
      const prev = entries[i - 1]!;
      const cur = entries[i]!;
      const a = ownerRecordIn(prev, h.featureId);
      const b = ownerRecordIn(cur, h.featureId);
      if (a === undefined || b === undefined) continue;
      if (!sameRecord(a, prev.anchor.snapshot.vertices, b, cur.anchor.snapshot.vertices)) continue;
      if (sameSnapshotContent(prev.anchor.snapshot, cur.anchor.snapshot)) continue;
      out.add(entryKey(h.featureId, cur.anchor));
    }
  }
  return out;
}

/**
 * `removable` が真の歴史の錨が、すぐ前と途切れずに続き、中身も同じなら、すぐ前のものにまとめる。
 * どの年の見え方も変わらない。上位領域と一緒に終わったままの年に始まるものは、中身が同じでも残す
 * （{@link joinableAnchors}）。
 */
export function collapseRecords(
  histories: readonly FeatureHistory[],
  removable: (history: FeatureHistory, entry: AnchorEntry) => boolean,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let changedAny = false;
  const joinable = joinableAnchors(histories, calendar);
  const out = histories.map((h) => {
    const kept: AnchorEntry[] = [];
    let changed = false;
    for (const e of h.series.entries) {
      const prev = kept[kept.length - 1];
      if (
        prev !== undefined &&
        removable(h, e) &&
        (prev.end === null || compare(prev.end, e.start, calendar) >= 0) &&
        ownerRecordIn(e, h.featureId) !== undefined &&
        sameSnapshotContent(prev.anchor.snapshot, e.anchor.snapshot) &&
        joinable?.(prev, e) !== false
      ) {
        kept[kept.length - 1] = { anchor: prev.anchor, start: prev.start, end: e.end };
        changed = true;
        continue;
      }
      kept.push(e);
    }
    if (!changed) return h;
    changedAny = true;
    return { featureId: h.featureId, series: { entries: kept } };
  });
  return changedAny ? out : histories;
}

/**
 * 持ち主でない地物を全部、自分の系列へ移す。全部の系列を 1 度に直す。系列ごとに分けると、
 * 先の系列で捨てる記録が増えることがある。
 *
 * 1. {@link moveRecordsOutOf} で移す。
 * 2. 中身が前と同じになった歴史の錨をまとめる。下位領域の側は、作ったものと足したもの。
 *    上位領域の側は、ほかの地物だけが変わったもの（{@link sourceSideCollapsible}）。
 *
 * 孤立した系列は対象にしない。移すと系列が空になって消え、その持ち主を指す所属が壊れる。
 * 読み込みの検査で、利用者が残すか捨てるかを選ぶ。
 *
 * どの年の見え方も変えない（頂点の座標が系列の間で食い違うデータは除く）。持ち主でない地物が
 * 無ければ、入力をそのまま返す。
 */
export function liftRecordsToOwnSeries(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): LiftRecordsResult {
  const sources = histories.filter((h) => guestIdsOf(h).length > 0);
  if (sources.length === 0) return { histories, createdIds: [], mergedIds: [], discarded: 0 };

  const collapsibleSource = sourceSideCollapsible(sources);
  // 元の系列は、持ち主でない地物が載っているもの。同じ持ち主の孤立した系列は入れない。
  const moved = moveRecordsOutOf(histories, (h) => guestIdsOf(h).length > 0, calendar);
  const createdSet = new Set<FeatureId>(moved.createdIds);

  const collapsed = collapseRecords(
    moved.histories,
    (h, e) =>
      createdSet.has(h.featureId) ||
      moved.addedAnchors.has(e.anchor) ||
      collapsibleSource.has(entryKey(h.featureId, e.anchor)),
    calendar,
  );

  return {
    histories: collapsed,
    createdIds: moved.createdIds,
    mergedIds: moved.mergedIds,
    discarded: moved.discarded,
  };
}
