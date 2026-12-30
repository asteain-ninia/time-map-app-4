// B58 — 記録の置き場を「自分の系列だけ」に揃える純関数と、その部品。
//
// 決まり（2026-12-10 の所有者の答え。`docs/ui-redesign/README.md` の裁定の表の B58）:
//   歴史の錨には、その系列の持ち主の地物だけが載る。
// 持ち主ではない地物の記録は、その地物の系列へ移す。取り込みの道具が
// 作った「上位領域の錨の中に下位領域がまとめて書かれた」形（実データで 86 件）と、守りの枝が
// 作りうる「自分の系列とほかの錨に年を分けて置かれた」形（B238）の両方が対象になる。
//
// ここに置くもの:
//   - {@link mergeRecordsIntoOwnSeries}: 既に自分の系列を持つ地物の、ほかの系列の中の記録を、
//     自分の系列が覆っていない年の分だけ足し、写し元から外す。
//   - {@link moveRecordsOutOf}: 写し元の系列に載っている持ち主ではない地物を、起こすかまとめるかして自分の系列へ移す本体（揃える関数と、
//     孤立した系列の修復が共有する 1 本）。
//   - {@link liftRecordsToOwnSeries}: 持ち主の居る系列に載っている持ち主ではない地物を全部、自分の系列へ移して畳む（揃える関数）。
//   - {@link guestIdsOf}: 系列に載っている持ち主ではない地物の id（読み込みの検出と揃える関数が同じ述語を見る）。
//
// 純粋: 入力を変更せず新しい histories を返す。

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
 * 持ち主が自分の系列のどの錨にも居ない（孤立した系列）か。読み込みの検出
 * （`consistency.ts` の `detectOrphanHistories`）と同じ述語。
 */
export function isOrphanHistory(history: FeatureHistory): boolean {
  return !seriesCarriesOwner(history.series, history.featureId);
}

/**
 * 系列の錨に載っている、その系列の持ち主ではない地物の id。最初に現れた順で、重複は除く。
 * 決まり「錨には、その系列の持ち主の地物だけが載る」の違反の判定は、これ 1 本を見る。
 *
 * **持ち主の居ない系列（孤立した系列）では空を返す。** その中身は、読み込みの検査の「孤立した歴史」の行が
 * 扱う（利用者が「各地物に自分の年表を作って残す」か「捨てる」かを選ぶ）。
 */
export function guestIdsOf(history: FeatureHistory): readonly FeatureId[] {
  return isOrphanHistory(history) ? [] : nonOwnerIdsOf(history);
}

/** 系列の歴史の錨に載っている、持ち主ではない地物の id（孤立した系列でも数える）。最初に現れた順で、重複は除く。 */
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

// --- 同じ記録かの判定 ---------------------------------------------------------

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
 * 2 つの錨の内容が同じかどうかを判定する。地物は id ごとに比較し（並び順は無視する）、頂点はどの
 * 地物からも参照されていないものを比較対象から除く（描画されないため）。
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

// --- 自分の系列を持つ地物の記録をまとめる -------------------------------------

/**
 * 区間を、自身の系列の歴史の錨の開始位置で分割する。対象外の年の途中に、持ち主の載っていない歴史の錨が
 * 始まっていると、追加した歴史の錨がその錨に隠れてしまう（その年から、有効な歴史の錨がそちらに切り
 * 替わる）。開始位置で分割しておけば、追加した区間が同じ開始年の歴史の錨を置き換える（`normalizeSeries`
 * は同じ開始年の歴史の錨のうち、後に渡したものを残す）。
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
 * 地物 id → その地物の系列の位置。持ち主が載っている系列を優先して選ぶ。持ち主がどこにも
 * 載っていない系列しか無ければ、その系列を選ぶ（記録を足すと、孤立した系列ではなくなる）。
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
 * 写し元（`isSource` が真の系列）の錨に載っている持ち主ではない地物のうち、**既に自分の系列を持つ**地物の記録を、
 * 自分の系列が覆っていない年の分だけ自分の系列へ時刻順に足し、写し元の錨からは外す。
 *
 * - **覆っている年は、自分の系列のうち持ち主が載っている錨だけで数える**（B240）。系列の錨の区間で
 *   数えると、持ち主が載っていない錨の年を「覆われている」と読み、その年の記録を足さずに捨てていた。
 * - 同じ年に両方の記録があるときは自分の系列の側を正とし、中身が食い違っていた写し元の記録を数える
 *   （`discarded`。修復の報告に件数を出す）。孤立した写し元の持ち主を指す親は、修復で外れるので
 *   比べない。
 * - 足した記録の頂点は、写し元の錨から「その地物が参照する分だけ」を持って行く。写し元の錨では
 *   参照されなくなった頂点を剪定する。
 * - 自分の系列の、持ち主の載っていない錨は、ほかの地物がまだ載っているか（この呼び出しで外す地物を除いて）
 *   で扱いを分ける。
 *   - 空になる錨: 覆っていない年に数え、その始まりで切って足す（足した片が、同じ始まりのその錨を
 *     `normalizeSeries` の後勝ちで置き換える。切らないと、その年から足した記録が隠れる）。
 *   - ほかの地物がまだ載っている錨: 覆っている年に数える（置き換えると、載っている地物が黙って消える）。
 *     その年の写し元の記録は捨てた件数に数える。この錨に載っている地物は、揃える関数なら先に起こしてある。
 * - 足した錨は自分の系列の位置に入る（写し元の直後ではない）。頂点の座標が系列のあいだで食い違う
 *   データでは、後勝ちの勝ち負けが変わりうる。
 *
 * 孤立した系列の修復（`repair.ts` の「各地物に自分の年表を作って残す」）と、揃える関数
 * （{@link liftRecordsToOwnSeries}）が共有する 1 本（開発ガイド §5.44）。純粋。
 */
export function mergeRecordsIntoOwnSeries(
  histories: readonly FeatureHistory[],
  isSource: (history: FeatureHistory) => boolean,
  calendar: Calendar,
): MergeIntoOwnSeriesResult {
  const ownIndex = ownSeriesIndex(histories);
  // 孤立した写し元の持ち主（修復で居なくなるので、親として比べない）。
  const vanishing = new Set<FeatureId>();
  for (const h of histories) if (isSource(h) && isOrphanHistory(h)) vanishing.add(h.featureId);
  /** この呼び出しで、系列 `holderIndex` の錨から外す地物か（下の本体と同じ判定）。 */
  const removedHere = (holder: FeatureHistory, holderIndex: number, f: Feature): boolean => {
    if (f.id === holder.featureId || !isSource(holder)) return false;
    const t = ownIndex.get(f.id);
    return t !== undefined && t !== holderIndex;
  };
  const coverage = new Map<FeatureId, readonly TimeInterval[]>();
  /**
   * 覆っている年: 持ち主が載っている錨の年と、持ち主は載っていないがほかの地物がまだ載っている錨の年。
   */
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
        // 対象となっていた年に、自身の系列と異なる内容（または自身の記録がない年）があったかどうか。あれば、
        // この記録を破棄された記録として 1 件数える。対象となっていた年は自身の系列の歴史の錨の開始位置で
        // 分割し、区間ごとに比較する（区間の中では有効な歴史の錨が 1 本に決まる。開始年だけを比べると、途中の
        // 歴史の錨で内容が変わった年や、持ち主の載っていない歴史の錨の年を見落とす）。比較するのは内容と、
        // 参照する頂点の座標である（{@link sameRecord}）。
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

// --- 写し元の系列から移す -------------------------------------------------------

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
 * **写し元の系列（`isSource` が真の系列）に載っている、持ち主ではない地物の記録を、その地物の系列へ移す。**
 * 揃える関数（{@link liftRecordsToOwnSeries}）と、読み込みの修復の「孤立した歴史の中の地物ごとに系列を起こす」
 * （`persistence/repair.ts`）が通す 1 本（開発ガイド §5.44）。
 *
 * 1. 自分の系列を持たない地物は `materializeOwnSeries` で起こす（全部の年の記録を写し、写し元からは外す。
 *    起こした系列は写し元の系列の直後に置く）。
 * 2. 既に自分の系列を持つ地物は {@link mergeRecordsIntoOwnSeries} で、自分の系列の覆っていない年へ足す。
 *
 * 起こすのを先にする。まとめる処理は、足した片で自分の系列の持ち主の載っていない錨を置き換えることがあり、
 * その錨にまだ起こしていない地物が載っていると、その記録が先に消える。`isSource` は系列の中身で決める述語に
 * すること（起こした後の系列にもう一度当てる）。全部の錨が空になった写し元の系列は落ちる。純粋。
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

// --- 揃える関数 ---------------------------------------------------------------

/** {@link liftRecordsToOwnSeries} の結果。 */
export interface LiftRecordsResult {
  readonly histories: readonly FeatureHistory[];
  /** 新しく自分の系列を得た地物。 */
  readonly createdIds: readonly FeatureId[];
  /** 既に自分の系列を持っていて、ほかの系列の中の記録をまとめた地物（B238 の形）。 */
  readonly mergedIds: readonly FeatureId[];
  /** 同じ年に自分の系列と食い違っていたので捨てた記録の件数。 */
  readonly discarded: number;
}

/** 系列の持ち主と錨の id の組（畳む候補の鍵）。 */
function entryKey(ownerId: FeatureId, anchor: Anchor): string {
  return stringTupleKey([idToString(ownerId), idToString(anchor.id)]);
}

/**
 * 写し元の側で畳む錨（持ち主ではない地物を外す**前**の中身で決める。決めごと c）。持ち主の記録が前の錨と同じで、
 * 錨全体は前と違う（＝持ち主は変わらず、ほかの地物だけが変わった）錨を畳む。錨全体が前と同じ錨（何も
 * 変えずに作った錨。「この年に歴史の錨を作成」だけで作ったもの）は残す。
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
 * 畳む: `removable` が true の錨が、直前の錨と途切れずに連続し、内容（地物と参照される頂点の座標）が
 * 同じであれば、直前の錨へ吸収する（直前の錨が、吸収した錨の終了年まで有効になる）。どの年の表示も
 * 変わらない（上位領域が下位領域ごと終わったままの年に始まる錨は、中身が同じでも残す。{@link joinableAnchors}）。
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
 * **持ち主ではない地物を全部、自分の系列へ移す**（B58 の揃える関数。決まり「錨には、その系列の持ち主の地物だけが
 * 載る」を満たす形にする）。全部の系列を 1 度に揃える（系列ごとに分けて当てると、先に当てた系列で
 * 捨てる記録が、後で起こす地物の錨に隠れて増えうるため）。
 *
 * 1. 自分の系列を持たない地物は `materializeOwnSeries` で起こす。起こした系列は写し元の系列の直後に
 *    置く（頂点の後勝ちを保つ）。
 * 2. 既に自分の系列を持つ地物は {@link mergeRecordsIntoOwnSeries} でまとめる（B238 の形）。
 * 3. 移した錨を畳む（決めごと c）。
 *    - 下位領域の側: 起こした写しと、自分の系列へ足した錨のうち、前の錨と中身が同じもの。
 *    - 上位領域の側: 自分は変わらずほかの地物だけが変わった錨（{@link sourceSideCollapsible}）。
 *      何も変わっていない錨（「この年に歴史の錨を作成」だけで作ったもの）は残す。
 *
 * **持ち主の居ない系列（孤立した系列）は写し元にしない**（{@link guestIdsOf} が空を返す）。 中の地物を移すと系列が空になって落ち、その
 * 持ち主を指す所属が宙に浮くので、見え方が変わる。その系列は読み込みの検査の「孤立した歴史」の行で、
 * 利用者が「各地物に自分の年表を作って残す」か「捨てる」かを選ぶ（2026-12-10 の進め役の決定）。写し元が
 * 持ち主の居る系列だけなので、揃えても系列が空になることも、地物が居なくなることも無い。
 *
 * どの年の見え方（その年に居る地物の中身と、地物が参照する頂点の座標）も変えない（頂点の座標が系列の
 * あいだで食い違うデータは除く）。持ち主ではない地物が載っていなければ入力をそのまま返す（同じ参照）。純粋。
 */
export function liftRecordsToOwnSeries(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): LiftRecordsResult {
  const sources = histories.filter((h) => guestIdsOf(h).length > 0);
  if (sources.length === 0) return { histories, createdIds: [], mergedIds: [], discarded: 0 };

  const collapsibleSource = sourceSideCollapsible(sources);
  // 写し元は、持ち主ではない地物が載っている系列（持ち主がいる系列だけ。同じ持ち主 id の孤立した系列は
  // 含めない）。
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
