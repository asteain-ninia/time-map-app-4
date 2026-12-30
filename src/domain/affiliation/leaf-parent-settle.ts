// 存続期間の編集で、上位領域がその年に末端地物（1 枚の面）なのに下位領域に指される記録ができたら、
// その年の上位領域を、直轄領を持つ集約地物に作り替える。面の中に州を描いたときと同じ
// 結果にするため。
//
// 次の編集で起きる。
//
// - 下位領域の開始年を古い年へ動かすか、終わりを外すと、上位領域が末端地物の年へ入る。
// - 上位領域の、集約地物になった年の歴史の錨を消すか、その開始年を新しい年へ動かすと、
//   前の末端地物の歴史の錨が、下位領域のある年を覆う。
// - 集約地物の開始年を動かして末端地物にした期間へ、下位領域の開始年を動かす。
//
// 作り替えには、所属変更などと同じ `tryMaterializeDirectDomainOverTime` を使う。直轄領が編集の前も
// 後もその年に記録を持つなら、直轄領は作り直さず、上位領域だけを集約地物に戻す
// （{@link promoteParentWithin}）。
//
// 作り替えるのは、この編集で新しくできた区間だけ。前からこの形を持つ記録の年は変えない。
// 所属が循環した記録などでは形を求められず、関係の無い編集まで断ることになる。
//
// 次のときは、年と上位領域の名前を言って編集を断る。
//
// - 形を求められないか、面積を保てない。
// - 上位領域を指すのが直轄領だけ。直轄領は土地の残りなので、下位領域の無い年には成り立たない。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import {
  featureDisplayName,
  isDirectDomainLeaf,
  FEATURE_KIND,
  pruneVertexStore,
  type LeafFeature,
  toShapelessAggregate,
} from '../feature';
import { idToString, type FeatureId } from '../ids';
import { endedWithParentDiff, endedWithParentIntervals, existenceIndexOf } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { directDomainToReuse, splitHistoryAt, tryMaterializeDirectDomainOverTime } from '../promotion/materialize-over-time';
import { featureDisplayNameIn } from '../editing/containing-history';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { anchorRecordKey } from './absorb-repeated-anchors';
import { directDomainIntervalsOf } from './direct-domain-records';
import {
  boundariesOf,
  changedHistories,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';

/** {@link settleLeafParentsAfterIntervalEdit} の結果。 */
export type LeafParentSettleResult =
  | { readonly ok: true; readonly histories: readonly FeatureHistory[] }
  | { readonly ok: false; readonly reason: { readonly code: 'startChangesNothing'; readonly at: TimePoint } }
  | {
      readonly ok: false;
      readonly reason: {
        readonly code: 'parentLeafWithChildren';
        /** 作り替えられなかった最初の年。 */
        readonly at: TimePoint;
        readonly parentId: FeatureId;
        /** その年の上位領域の表示名。 */
        readonly parentName: string;
      };
    };

const NO_FEATURE_IDS: ReadonlySet<FeatureId> = new Set();

/**
 * 調べる上位領域の候補。入れ替わった系列の地物と、その系列が指す上位領域。この状態になるのは、
 * 上位領域の記録か、それを指す記録が変わったときだけ。
 */
function candidateParents(changed: readonly FeatureHistory[]): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  for (const h of changed) {
    out.add(h.featureId);
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (f.parentId !== undefined) out.add(f.parentId);
    }
  }
  return out;
}

/**
 * 候補の上位領域ごとに、その記録が末端地物で、ほかの地物に上位領域として参照されている区間。
 * 全系列を 1 回だけ走査する。上位領域がさらに上位の地物と一緒に終わったままの年は数えない。そこに
 * 歴史の錨を作ると、その年から現れる。戻す編集のときに作り替える。
 */
function leafWithChildrenIntervals(
  histories: readonly FeatureHistory[],
  candidates: ReadonlySet<FeatureId>,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const leafOf = new Map<FeatureId, TimeInterval[]>();
  const pointedOf = new Map<FeatureId, TimeInterval[]>();
  const push = (map: Map<FeatureId, TimeInterval[]>, id: FeatureId, iv: TimeInterval): void => {
    const list = map.get(id);
    if (list === undefined) map.set(id, [iv]);
    else list.push(iv);
  };
  for (const h of histories) {
    const entries = h.series.entries;
    entries.forEach((entry, i) => {
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      const iv: TimeInterval = { start: entry.start, end };
      for (const f of entry.anchor.snapshot.features) {
        if (f.kind === FEATURE_KIND.Leaf && candidates.has(f.id)) push(leafOf, f.id, iv);
        if (f.parentId !== undefined && f.parentId !== f.id && candidates.has(f.parentId)) push(pointedOf, f.parentId, iv);
      }
    });
  }
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, leaf] of leafOf) {
    const pointed = pointedOf.get(id);
    if (pointed === undefined) continue;
    const both = subtractIntervals(
      intersectIntervals(mergeIntervals(leaf, calendar), mergeIntervals(pointed, calendar), calendar),
      endedWithParentIntervals(existenceIndexOf(histories, calendar), id),
      calendar,
    );
    if (both.length > 0) out.set(id, both);
  }
  return out;
}

/**
 * 候補の上位領域ごとに、それを参照するのが直轄領だけで、直轄領が 2 つ以上ある区間。直轄領は
 * 上位領域ごとに 1 つなので、この編集で新しくできるなら拒否する。既存の直轄領が通常の下位領域として
 * 数えられ、新しい直轄領ができたときに起きる。直轄領 1 つだけの状態は数えない。それを許すかは
 * 決まっていない。
 */
function twoDirectDomainsOnlyIntervals(
  histories: readonly FeatureHistory[],
  candidates: ReadonlySet<FeatureId>,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const directOf = new Map<FeatureId, { readonly id: FeatureId; readonly iv: TimeInterval }[]>();
  const otherOf = new Map<FeatureId, TimeInterval[]>();
  for (const h of histories) {
    const entries = h.series.entries;
    entries.forEach((entry, i) => {
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      const iv: TimeInterval = { start: entry.start, end };
      for (const f of entry.anchor.snapshot.features) {
        if (f.parentId === undefined || f.parentId === f.id || !candidates.has(f.parentId)) continue;
        if (isDirectDomainLeaf(f)) {
          const list = directOf.get(f.parentId);
          if (list === undefined) directOf.set(f.parentId, [{ id: f.id, iv }]);
          else list.push({ id: f.id, iv });
        } else {
          const list = otherOf.get(f.parentId);
          if (list === undefined) otherOf.set(f.parentId, [iv]);
          else list.push(iv);
        }
      }
    });
  }
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, direct] of directOf) {
    // 区間の端で分けた小さい区間ごとに、存在する直轄領の数を数える。
    const boundaries: TimePoint[] = [];
    for (const { iv } of direct) {
      boundaries.push(iv.start);
      if (iv.end !== null) boundaries.push(iv.end);
    }
    boundaries.sort((a, b) => compare(a, b, calendar));
    const twoOrMore: TimeInterval[] = [];
    for (let i = 0; i < boundaries.length; i += 1) {
      const start = boundaries[i]!;
      if (i > 0 && compare(boundaries[i - 1]!, start, calendar) === 0) continue;
      const present = new Set<FeatureId>();
      for (const { id: ddId, iv } of direct) {
        if (compare(iv.start, start, calendar) <= 0 && (iv.end === null || compare(start, iv.end, calendar) < 0)) {
          present.add(ddId);
        }
      }
      if (present.size >= 2) {
        const next = boundaries.find((b, j) => j > i && compare(start, b, calendar) < 0);
        twoOrMore.push({ start, end: next ?? null });
      }
    }
    const only = subtractIntervals(
      mergeIntervals(twoOrMore, calendar),
      mergeIntervals(otherOf.get(id) ?? [], calendar),
      calendar,
    );
    if (only.length > 0) out.set(id, only);
  }
  return out;
}

/** 編集の前 `before` に無く、`now` にある「下位領域を持つ末端地物」の区間（上位領域ごと）。 */
function newlyLeafWithChildren(
  before: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  now: readonly FeatureHistory[],
  candidates: ReadonlySet<FeatureId>,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  for (const [id, intervals] of leafWithChildrenIntervals(now, candidates, calendar)) {
    const fresh = subtractIntervals(intervals, before.get(id) ?? [], calendar);
    if (fresh.length > 0) out.set(id, fresh);
  }
  return out;
}

/**
 * 上位領域 `parentId` の、区間 `kept` の中の末端地物の記録を、集約地物にする（区間の端で
 * 分ける）。直轄領の記録はそのまま使う。延びてきた末端地物の形から直轄領を作り直すと、
 * 利用者が直した直轄領の形が消えるため。
 */
function promoteParentWithin(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  kept: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const index = histories.findIndex((h) => h.featureId === parentId);
  const own = index >= 0 ? histories[index] : undefined;
  if (own === undefined) return histories;
  const isLeafHere = (entry: AnchorEntry): boolean =>
    entry.anchor.snapshot.features.some((f) => f.id === parentId && f.kind === FEATURE_KIND.Leaf);
  const split = splitHistoryAt(own, boundariesOf(kept), calendar, isLeafHere);
  let changed = false;
  const entries = split.series.entries.map((entry) => {
    const self = entry.anchor.snapshot.features.find((f): f is LeafFeature => f.id === parentId && f.kind === FEATURE_KIND.Leaf);
    if (self === undefined || !insideAny(entry.start, kept, calendar)) return entry;
    changed = true;
    const features = entry.anchor.snapshot.features.map((f) => (f.id === parentId ? toShapelessAggregate(self) : f));
    return {
      anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruneVertexStore(entry.anchor.snapshot.vertices, features))),
      start: entry.start,
      end: entry.end,
    };
  });
  if (!changed) return histories;
  return histories.map((h, i) => (i === index ? { featureId: parentId, series: { entries } } : h));
}

/**
 * 上位領域 `parentId` の歴史の錨のうち、この編集で開始年が変わったものが、作り替えでアプリが
 * 分割した直前の歴史の錨と途切れずに続き、内容も同じであれば、その開始年を返す。無ければ
 * undefined。
 */
function movedAnchorDuplicatingSplit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  settled: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): TimePoint | undefined {
  const own = settled.find((h) => h.featureId === parentId);
  if (own === undefined) return undefined;
  const entriesBefore = before.find((h) => h.featureId === parentId)?.series.entries ?? [];
  const byIdBefore = new Map(entriesBefore.map((e) => [e.anchor.id, e]));
  const idsBeforeSettle = new Set((after.find((h) => h.featureId === parentId)?.series.entries ?? []).map((e) => e.anchor.id));
  const entries = own.series.entries;
  for (let i = 1; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const prev = entries[i - 1]!;
    const was = byIdBefore.get(entry.anchor.id);
    if (was === undefined || compare(was.start, entry.start, calendar) === 0) continue;
    if (idsBeforeSettle.has(prev.anchor.id)) continue;
    const prevEnd = effectiveEnd(entries, i - 1, calendar);
    if (prevEnd === null || compare(prevEnd, entry.start, calendar) !== 0) continue;
    const a = prev.anchor.snapshot.features.find((f) => f.id === parentId);
    const b = entry.anchor.snapshot.features.find((f) => f.id === parentId);
    if (a !== undefined && b !== undefined && anchorRecordKey(prev) === anchorRecordKey(entry)) return entry.start;
  }
  return undefined;
}

/**
 * ほかの編集の結果 `after` で、上位領域と一緒に終わったままでなくなった地物が、下位領域を持つ
 * 末端地物になれば作り替える。作り替えられなければ `after` のまま返す。読み込み時の修復処理で扱う。
 */
export function settleReturnedLeafParents(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], calendar: Calendar,
): readonly FeatureHistory[] {
  if (!endedWithParentDiff(before, after, calendar).some((d) => d.returned.length > 0)) return after;
  const settled = settleLeafParentsAfterIntervalEdit(before, after, calendar);
  return settled.ok ? settled.histories : after;
}

/**
 * 存続期間の編集の結果 `after` で、新しく「下位領域を持つ末端地物」になった上位領域を、直轄領を持つ
 * 集約地物に作り替える。無ければ `after` をそのまま返す。`avoidIds` は、新しい id で使用を避ける、
 * 記録には無い id（吸着の控えが指す頂点）。
 */
export function settleLeafParentsAfterIntervalEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): LeafParentSettleResult {
  const changed = changedHistories(before, after);
  if (changed.length === 0) return { ok: true, histories: after };
  // 記録が変わっていなくても、上位領域と一緒に終わったままでなくなった地物を見る。
  const returned = endedWithParentDiff(before, after, calendar).flatMap((d) => (d.returned.length > 0 ? [d.featureId] : []));
  const candidates = new Set([...candidateParents(changed), ...returned]);
  if (candidates.size === 0) return { ok: true, histories: after };
  const was = leafWithChildrenIntervals(before, candidates, calendar);
  const fresh = newlyLeafWithChildren(was, after, candidates, calendar);
  if (fresh.size === 0) return { ok: true, histories: after };

  let histories = after;
  for (const [parentId, within] of fresh) {
    const reused = directDomainToReuse(before, parentId, NO_FEATURE_IDS)?.featureId;
    // 直轄領が編集の前も後も記録を持つ年は、上位領域だけを集約地物へ戻す。
    const kept =
      reused === undefined
        ? []
        : intersectIntervals(
            within,
            intersectIntervals(
              directDomainIntervalsOf(before, reused, parentId, calendar),
              directDomainIntervalsOf(histories, reused, parentId, calendar),
              calendar,
            ),
            calendar,
          );
    if (kept.length > 0) histories = promoteParentWithin(histories, parentId, kept, calendar);
    const rest = subtractIntervals(within, kept, calendar);
    if (rest.length === 0) continue;
    const result = tryMaterializeDirectDomainOverTime({ histories }, parentId, calendar, {
      within: rest,
      ...(avoidIds === undefined ? {} : { avoidIds }),
      historiesBefore: before,
      ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    });
    if (result.kind === 'failed') {
      const { at, leaf } = result.failure;
      return { ok: false, reason: { code: 'parentLeafWithChildren', at, parentId, parentName: featureDisplayName(leaf) } };
    }
    if (result.kind === 'materialized') histories = result.project.histories;
  }

  // 動かした歴史の錨が、アプリが分割した直前のものと同じ内容になるなら拒否する。記録は変わらず、
  // 歴史の錨が 1 つ増えるだけになる。
  for (const parentId of fresh.keys()) {
    const at = movedAnchorDuplicatingSplit(before, after, histories, parentId, calendar);
    if (at !== undefined) return { ok: false, reason: { code: 'startChangesNothing', at } };
  }

  // この編集で新しくできた区間（`fresh`）で、直轄領だけが 2 つ以上ある年ができていれば拒否する。
  // 直轄領 1 つだけの状態は、ここでは拒否しない。
  const twoDirectOnly = twoDirectDomainsOnlyIntervals(histories, candidates, calendar);
  for (const [parentId, within] of fresh) {
    const bad = intersectIntervals(within, twoDirectOnly.get(parentId) ?? [], calendar);
    if (bad.length === 0) continue;
    const at = bad[0]!.start;
    return {
      ok: false,
      reason: {
        code: 'parentLeafWithChildren',
        at,
        parentId,
        parentName: featureDisplayNameIn(histories, parentId, at, calendar) ?? idToString(parentId),
      },
    };
  }
  const left = newlyLeafWithChildren(was, histories, candidates, calendar);
  for (const [parentId, intervals] of left) {
    const at = intervals[0]!.start;
    return {
      ok: false,
      reason: {
        code: 'parentLeafWithChildren',
        at,
        parentId,
        // 名前が無ければ id で呼ぶ。
        parentName: featureDisplayNameIn(histories, parentId, at, calendar) ?? idToString(parentId),
      },
    };
  }
  return { ok: true, histories };
}
