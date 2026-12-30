// 存続期間の編集で、**上位領域がその年に末端地物（1 枚の面）なのに下位領域に指される記録**（B252・B253 の形）ができたら、
// その上位領域のその年の記録を集約地物 ＋ 直轄領に作り替える（問 2 の段 Q2-12a）。
//
// **所有者の答え**（`docs/ui-redesign/README.md` の裁定一覧 A、2026-12-11 の「問 1 の聞き直し」）: 国を作り替える。1100〜1200 年の
// 国を「州＋国の直轄領」を束ねる国にし、州は国の下のまま（面情報の中に州を描いたときと同じ結果。原則 3）。直す前は、国が
// 1 枚の面のまま州を抱え、開き直すと修復を聞かれ、その年の直轄領は画面に出なかった（仮決定 31 の読み方）。
//
// **入口**（どれも存続期間の編集。残る形は `docs/現状.md` の B252 の残り）:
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
 * 確認する上位領域の候補は、入れ替わった系列の持ち主と、その系列の記録で所属先として指定されている地物とする。この
 * 状態が発生するのは、上位領域の記録か上位領域を指す記録が変わったときだけで、どちらも入れ替わった系列に含まれる
 * （記録の置き場は自身の歴史の錨の 1 通り。B58）。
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
 * すべての系列を 1 回だけ走査する（年ごとにすべての系列を参照しない。B247）。上位領域がその上と一緒に終わったままの年は
 * 数えない。上位領域が戻らない年に集約地物と直轄領の歴史の錨を作ると、その年から現れる。戻す編集のときに作り替える。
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
 * 候補の上位領域ごとに、**それを指す記録が直轄領だけで、直轄領が 2 つ以上ある区間**（B379）。作り
 * 替えの使い回し候補が編集後の記録で外れると、既存の直轄領を普通の子として数え、新しい直轄領を
 * 採番して「直轄領だけを束ねる集約地物」を作ってしまう。直轄領は上位領域ごとに 1 つに保つ裁定
 * （2026-11-03）があるので、2 つ以上ある年をこの編集で新しく作る形は拒否する。直轄領 1 つだけを
 * 束ねる集約地物を上位領域側の入口で作る形を許すかどうかは所有者の判断待ち（現状.md B252 の残り）
 * なので、ここでは数えない。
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
    // 区間の端で区切った小さい区間ごとに、居る直轄領の id の数を数える。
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

/**
 * 上位領域 `parentId` の、区間 `kept` の中の末端地物の記録を、集約地物の記録にする（区間の端で割る）。直轄領の記録はそのまま使う。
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
 * 上位領域 `parentId` の歴史の錨のうち、この編集で開始年が変更されたもの（`before` と同じ id で開始年が異なる）が、
 * 作り替えでアプリが分割した直前の歴史の錨（作り替え前の記録 `after` にない id）と途切れずに連続し、内容も
 * 同じであれば、その開始年を返す。なければ undefined。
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
 * 存続期間の編集のほかの確定 `after` で、上位領域と一緒に終わったままでなくなった地物が下位領域を持つ末端地物になれば、
 * 作り替える（{@link settleLeafParentsAfterIntervalEdit}）。作り替えられなければ `after` のまま（読み込みの修復が聞く）。
 */
export function settleReturnedLeafParents(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], calendar: Calendar,
): readonly FeatureHistory[] {
  if (!endedWithParentDiff(before, after, calendar).some((d) => d.returned.length > 0)) return after;
  const settled = settleLeafParentsAfterIntervalEdit(before, after, calendar);
  return settled.ok ? settled.histories : after;
}

/**
 * 存続期間の編集の結果 `after`（編集前は `before`）で、新たに「下位領域を持つ末端地物」になった上位領域を、集約地物＋
 * 直轄領に作り替える（先頭の注記）。対象がなければ `after` をそのまま返す。`avoidIds` は採番時に避ける、記録には
 * 存在しない id（吸着の書き置きが指す頂点。B213）。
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
    // 直轄領が編集の前も後も記録を持つ年は、上位領域だけを集約地物へ戻す（直轄領の記録を作り直さない）。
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

  // 移動した歴史の錨が、作り替えのためにアプリが分割した直前の歴史の錨と同じ内容になる場合は拒否する（記録は
  // 変わらず、歴史の錨が 1 本増えるだけのため。原則 1。進め役の答え 2026-12-11）。
  for (const parentId of fresh.keys()) {
    const at = movedAnchorDuplicatingSplit(before, after, histories, parentId, calendar);
    if (at !== undefined) return { ok: false, reason: { code: 'startChangesNothing', at } };
  }

  // この編集で新しくできた「下位領域を持つ末端地物」の区間（`fresh`）で、再構成後に直轄領だけが 2
  // つ以上ある年ができていれば拒否する（B379。直轄領を 1 つに保つ裁定）。直轄領 1 つだけを束ねる
  // 集約地物になる形は、操作によって拒否したり作成したりする現行の扱いのまま（所有者の判断待ち。
  // 現状.md B252 の残り）。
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
        // 名前が無ければ id で呼ぶ（B432・仮決定 74）。
        parentName: featureDisplayNameIn(histories, parentId, at, calendar) ?? idToString(parentId),
      },
    };
  }
  return { ok: true, histories };
}
