// 存続期間の編集で、**上位領域がその年に末端地物（1 枚の面）なのに下位領域に指される記録**（B252・B253 の形）ができたら、
// その上位領域のその年の記録を集約地物 ＋ 直轄領に作り替える（問 2 の段 Q2-12a）。
//
// **所有者の答え**（`docs/ui-redesign/README.md` の裁定一覧 A、2026-12-11 の「問 1 の聞き直し」）: 国を作り替える。1100〜1200 年の
// 国を「州＋国の直轄領」を束ねる国にし、州は国の下のまま（面情報の中に州を描いたときと同じ結果。原則 3）。直す前は、国が
// 1 枚の面のまま州を抱え、開き直すと修復を聞かれ、その年の直轄領は画面に出なかった（仮決定 31 の読み方）。
//
// **入口**（どれも存続期間の編集。`docs/現状.md` の B252・B253）:
//   - 下位領域の開始年を前へ動かす・終わりを外す（後ろへ延ばす）と、上位領域が末端地物の年へ下位領域が入る。
//   - 上位領域の、集約地物に変わった年の歴史の錨を削除する・その開始年を後ろへ動かすと、前の末端地物の歴史の錨が、
//     下位領域の居る年を覆う。
//   - 集約地物の開始年を前へ動かした期間（B74 で末端地物にした期間）へ、下位領域の開始年を前へ動かす。
//
// **作り替え**は、所属変更・合体（結合）・分割・穴あけ・読み込みの修復・面の追加の後始末と同じ 1 本
// （`promotion/materialize-over-time.ts` の `tryMaterializeDirectDomainOverTime`。教訓 §5.44）。直轄領は、その期間の上位領域の
// 形から下位領域を引いた残りで、上位領域が編集の前から持っていた直轄領があれば使い回す（B219。所有者の裁定 2026-11-03
// 「直轄領を 1 つに保つ」）。ただし、その直轄領が編集の前も後もその年に記録を持つ（上位領域の歴史の錨を削除した・開始年を
// 後ろへ動かした）なら、直轄領の記録は作り直さず、上位領域だけを集約地物に戻す（`promoteParentWithin`。利用者が直した
// 直轄領の形を消さない）。
//
// **作り替えるのは、この編集で新しくできた形だけ**（編集の前後で「末端地物の記録が下位領域に指される区間」を比べ、増えた
// 上位領域の、増えた区間に重なる錨だけ）。編集の前からこの形を持つ記録（読み込みで「そのまま残す」を選んだファイル。
// 所属が輪になった記録など）の年には触らない。作り替えると、輪のある年で形が解けずに、関係の無い編集まで断ることになる。
//
// **作り替えられないとき**は、年と上位領域の名前を言って編集を断る（問 19: 開き直すと修復を聞かれる形は作らない）。次の
// 2 つがある。
//   - 形が解けない・面積が保てない（経度 180 度の継ぎ目など。作り替えの 1 本が止まった年）。
//   - 上位領域を指すのが直轄領だけ（直轄領の開始年だけを前へ動かした）。直轄領は上位領域の土地の残りなので、下位領域の
//     居ない年の上位領域は 1 枚の面のままで、直轄領はその年には成り立たない（仮決定 31）。
//
// 純粋。

import { createAnchor, createAnchorSnapshot } from '../anchor';
import type { AnchorEntry } from '../anchor-series';
import {
  featureDisplayName,
  FEATURE_KIND,
  isDirectDomainLeaf,
  pruneVertexStore,
  type Feature,
  type LeafFeature,
} from '../feature';
import type { AnchorId, FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { directDomainToReuse, splitHistoryAt, tryMaterializeDirectDomainOverTime } from '../promotion/materialize-over-time';
import { promoteFeature } from '../promotion/promote';
import { absorbRepeatedAnchors } from '../promotion/return-land';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import {
  effectiveEnd,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  syncAggregateChildIds,
  type TimeInterval,
} from './interval-edit';

/** {@link settleLeafParentsAfterIntervalEdit} の結果。 */
export type LeafParentSettleResult =
  | {
      readonly ok: true;
      readonly histories: readonly FeatureHistory[];
      /** 作り替えた区間の同じ中身の歴史の錨をまとめる前の記録（{@link absorbSettledRepeats} の前）。 */
      readonly beforeMerge: readonly FeatureHistory[];
    }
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

/** 編集で入れ替わった・増えた・消えた系列（参照で比べる。編集が触らなかった系列は同じ参照のまま返る）。 */
function changedHistories(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureHistory[] {
  const beforeById = new Map(before.map((h) => [h.featureId, h]));
  const afterById = new Map(after.map((h) => [h.featureId, h]));
  const out: FeatureHistory[] = [];
  for (const h of after) if (beforeById.get(h.featureId) !== h) out.push(h);
  for (const h of before) if (afterById.get(h.featureId) !== h) out.push(h);
  return out;
}

/**
 * 見る上位領域の候補: 入れ替わった系列の持ち主と、その系列の記録が所属に書く地物。この形ができるのは、上位領域の記録か、
 * 上位領域を指す記録が変わったときだけで、どちらも入れ替わった系列にある（記録の置き場は自分の歴史の錨の 1 通り。B58）。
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
 * 候補の上位領域ごとに、**その上位領域の記録が末端地物で、ほかの地物の記録がそれを上位領域に書いている区間**。
 * 全部の系列を 1 回だけ歩く（年ごとに全部の系列を引かない。B247）。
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
    const both = intersectIntervals(mergeIntervals(leaf, calendar), mergeIntervals(pointed, calendar), calendar);
    if (both.length > 0) out.set(id, both);
  }
  return out;
}

/** 編集の前（`before`）に無く、`now` の記録にある「下位領域を持つ末端地物」の区間（上位領域ごと）。 */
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

/** 直轄領 `ddId`（自分の系列を持つ）が、`parentId` の直轄領として記録を持つ区間。 */
function directDomainIntervals(
  histories: readonly FeatureHistory[],
  ddId: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = histories.find((h) => h.featureId === ddId);
  if (own === undefined) return [];
  const out: TimeInterval[] = [];
  own.series.entries.forEach((entry, i) => {
    if (!entry.anchor.snapshot.features.some((f) => f.id === ddId && isDirectDomainLeaf(f) && f.parentId === parentId)) return;
    const end = effectiveEnd(own.series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    out.push({ start: entry.start, end });
  });
  return mergeIntervals(out, calendar);
}

/**
 * 上位領域 `parentId` の、区間 `kept` の中の末端地物の記録を、集約地物の記録にする（区間の端で割る）。下位領域の一覧は、
 * 年ごとの実際の所属に揃える（`syncAggregateChildIds`。下位領域の出入りする年で割る）。直轄領の記録はそのまま使う。
 *
 * 上位領域の、集約地物に変わった年の歴史の錨を削除する・その開始年を後ろへ動かすと、前の末端地物の記録が、直轄領が記録を
 * 持つ年を覆う。その年の直轄領は、上位領域が集約地物になったときに作られ、その後に利用者が形を直していることもある（隣の
 * 面を足して削られた・頂点を動かした）。作り替えの 1 本で直轄領を作り直すと、延びてきた末端地物の形から引き直すので、
 * その直しが消える。最初から上位領域が集約地物だったのと同じ記録（原則 3）は、直轄領の記録を残し、上位領域だけを
 * 集約地物にした形である。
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
  const times = kept.flatMap((iv) => (iv.end === null ? [iv.start] : [iv.start, iv.end]));
  const split = splitHistoryAt(own, times, calendar, isLeafHere);
  let changed = false;
  const entries = split.series.entries.map((entry) => {
    const self = entry.anchor.snapshot.features.find((f): f is LeafFeature => f.id === parentId && f.kind === FEATURE_KIND.Leaf);
    if (self === undefined || !insideAny(entry.start, kept, calendar)) return entry;
    changed = true;
    const features = entry.anchor.snapshot.features.map((f) => (f.id === parentId ? promoteFeature(self, []) : f));
    return {
      anchor: createAnchor(entry.anchor.id, createAnchorSnapshot(features, pruneVertexStore(entry.anchor.snapshot.vertices, features))),
      start: entry.start,
      end: entry.end,
    };
  });
  if (!changed) return histories;
  const next = histories.map((h, i) => (i === index ? { featureId: parentId, series: { entries } } : h));
  return syncAggregateChildIds(next, [parentId], calendar);
}

/** 地物の中身を比べる文字列（下位領域の一覧は並びに依らない。欄の並びにも依らない）。 */
function contentKey(feature: Feature): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
      );
    }
    return value;
  };
  const sorted = feature.kind === FEATURE_KIND.Aggregate ? { ...feature, childIds: [...feature.childIds].map(String).sort() } : feature;
  return JSON.stringify(canonical(sorted));
}

/**
 * 上位領域 `parentId` の歴史の錨のうち、この編集で開始年が動いたもの（`before` と同じ id で始まりが違う）が、作り替えで
 * アプリが割った直前の歴史の錨（作り替えの前の記録 `after` に無い id）と途切れずに続き、中身が同じなら、その開始年。
 * 無ければ undefined。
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
  const startBefore = new Map(
    (before.find((h) => h.featureId === parentId)?.series.entries ?? []).map((e) => [e.anchor.id, e.start]),
  );
  const idsBeforeSettle = new Set((after.find((h) => h.featureId === parentId)?.series.entries ?? []).map((e) => e.anchor.id));
  const entries = own.series.entries;
  for (let i = 1; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const prev = entries[i - 1]!;
    const was = startBefore.get(entry.anchor.id);
    if (was === undefined || compare(was, entry.start, calendar) === 0) continue;
    if (idsBeforeSettle.has(prev.anchor.id)) continue;
    const prevEnd = effectiveEnd(entries, i - 1, calendar);
    if (prevEnd === null || compare(prevEnd, entry.start, calendar) !== 0) continue;
    const a = prev.anchor.snapshot.features.find((f) => f.id === parentId);
    const b = entry.anchor.snapshot.features.find((f) => f.id === parentId);
    if (a !== undefined && b !== undefined && contentKey(a) === contentKey(b)) return entry.start;
  }
  return undefined;
}

/** `at` の年に効いている `featureId` の記録（自分の系列から引く）。 */
function recordAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return undefined;
  const entries = own.series.entries;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i]!;
    if (compare(e.start, at, calendar) > 0) continue;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(at, end, calendar) >= 0) return undefined;
    return e.anchor.snapshot.features.find((f) => f.id === featureId);
  }
  return undefined;
}

/**
 * 存続期間の編集の結果 `after`（編集の前は `before`）で、新しく「下位領域を持つ末端地物」になった上位領域を、集約地物 ＋
 * 直轄領に作り替える（先頭の注記）。何も無ければ `after` をそのまま返す。`avoidIds` は採番で避ける、記録には無い id
 * （吸着の書き置きが指す頂点。B213）。
 */
export function settleLeafParentsAfterIntervalEdit(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
  avoidIds?: ReadonlySet<string>,
): LeafParentSettleResult {
  const changed = changedHistories(before, after);
  if (changed.length === 0) return { ok: true, histories: after, beforeMerge: after };
  const candidates = candidateParents(changed);
  if (candidates.size === 0) return { ok: true, histories: after, beforeMerge: after };
  const was = leafWithChildrenIntervals(before, candidates, calendar);
  const fresh = newlyLeafWithChildren(was, after, candidates, calendar);
  if (fresh.size === 0) return { ok: true, histories: after, beforeMerge: after };

  let histories = after;
  for (const [parentId, within] of fresh) {
    const reused = directDomainToReuse(before, parentId, NO_FEATURE_IDS)?.featureId;
    // 直轄領が編集の前も後も記録を持つ年は、上位領域だけを集約地物へ戻す（直轄領の記録を作り直さない）。
    const kept =
      reused === undefined
        ? []
        : intersectIntervals(
            within,
            intersectIntervals(
              directDomainIntervals(before, reused, parentId, calendar),
              directDomainIntervals(histories, reused, parentId, calendar),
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

  // 動かした歴史の錨が、作り替えのためにアプリが割った直前の歴史の錨と同じ中身になるなら断る（記録は変わらず、歴史の錨が
  // 1 本増えるだけ。原則 1。進め役の答え 2026-12-11）。
  for (const parentId of fresh.keys()) {
    const at = movedAnchorDuplicatingSplit(before, after, histories, parentId, calendar);
    if (at !== undefined) return { ok: false, reason: { code: 'startChangesNothing', at } };
  }

  // 作り替えても残る（上位領域を指すのが直轄領だけ）なら断る。
  const left = newlyLeafWithChildren(was, histories, candidates, calendar);
  for (const [parentId, intervals] of left) {
    const at = intervals[0]!.start;
    const record = recordAt(histories, parentId, at, calendar);
    return {
      ok: false,
      reason: {
        code: 'parentLeafWithChildren',
        at,
        parentId,
        parentName: record === undefined ? String(parentId) : featureDisplayName(record),
      },
    };
  }
  return { ok: true, histories: absorbSettledRepeats(before, histories, fresh, calendar), beforeMerge: histories };
}

/**
 * 作り替えた区間（`fresh`）の中と、その終わりで始まる上位領域と直轄領の歴史の錨のうち、すぐ前の錨と同じ中身のものを
 * 落とす（`promotion/return-land.ts` の `absorbRepeatedAnchors`）。下位領域を延ばす側の入口で作り替えると、区間の終わりで
 * 始まる前からの錨（所属変更が書いた錨・直轄領の続き）が、作り替えた錨と同じ中身のまま残っていた（Q2-12a の審査の低い
 * 指摘 1。最初からその年に描いた記録より錨が 2 本多い）。この編集で開始年が動いた錨は、利用者が動かした錨なので落とさない。
 * まとめた錨の id は、編集の前からある方を残す（開始年を戻す往復で、元の錨の id に戻る）。
 */
function absorbSettledRepeats(
  before: readonly FeatureHistory[],
  settled: readonly FeatureHistory[],
  fresh: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const startBefore = new Map<AnchorId, TimePoint>();
  for (const h of before) for (const e of h.series.entries) startBefore.set(e.anchor.id, e.start);
  const existing: ReadonlySet<AnchorId> = new Set(startBefore.keys());
  let out = settled;
  for (const [parentId, within] of fresh) {
    const owners = new Set<FeatureId>([parentId]);
    for (const h of out) {
      const pointing = h.series.entries.some((e) =>
        e.anchor.snapshot.features.some((f) => f.id === h.featureId && isDirectDomainLeaf(f) && f.parentId === parentId),
      );
      if (pointing) owners.add(h.featureId);
    }
    out = out.map((h) => {
      if (!owners.has(h.featureId)) return h;
      const moved = new Set(
        h.series.entries
          .filter((e) => {
            const was = startBefore.get(e.anchor.id);
            return was !== undefined && compare(was, e.start, calendar) !== 0;
          })
          .map((e) => e.anchor.id),
      );
      const series = absorbRepeatedAnchors(h.series, h.featureId, within, calendar, moved, existing);
      return series === h.series ? h : { featureId: h.featureId, series };
    });
  }
  return out;
}
