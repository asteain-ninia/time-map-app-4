// 確定時に、どの年にも存在しなくなった上位領域と直轄領の記録を削除する。所属変更・合体・存続期間の
// 編集の処理内と、各ツールで確定する直前に使う。

import { FEATURE_KIND, isDirectDomainLeaf } from '../feature';
import {
  aggregateRecordIntervals,
  directDomainReading,
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  existsInSomeYear,
  keepsRecordedPresence,
  withoutEndingChildren,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';

import { cutDirectDomainWithin, directDomainIntervalsOf, releaseDirectDomainWithin } from './direct-domain-records';
import {
  changedHistoryIds,
  featurePresence,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import { scrubReferencesToVanished } from './vanished-references';

/** `ids` と、記録 `index` のどこかの年にその上にあった地物の全部。 */
export function withAncestors(index: ExistenceIndex, ids: Iterable<FeatureId>): ReadonlySet<FeatureId> {
  const out = new Set(ids);
  for (const id of out) {
    for (const { parentId } of index.spansOf.get(id) ?? []) if (parentId !== undefined) out.add(parentId);
  }
  return out;
}

/**
 * 確定の前 `before` と後 `after` を比べ、書き換えた地物とその上のうち、どの年にも
 * 存在しなくなったものの記録を {@link dropVacatedAggregates} で消し、それを指す所属を外す。繰り返し
 * 適用しても結果は変わらない。
 */
export function settleVacatedAggregates(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after || keepsRecordedPresence(before, after, calendar)) return after;
  return scrubReferencesToVanished(before, dropVacatedRecords(before, after, calendar), calendar);
}

/**
 * {@link settleVacatedAggregates} のうち、記録を消す処理までを行う。消したものを指す所属は残る。
 * 予告で、消える記録を数えるのに使う。
 */
export function dropVacatedRecords(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const candidates = withAncestors(existenceIndexOf(before, calendar), changedHistoryIds(before, after));
  const kept = keepReleasedDirectDomains(before, after, calendar);
  return dropVacatedAggregates(before, dropVacatedDirectDomains(before, kept, calendar), candidates, calendar);
}

/**
 * 確定の前 `before` では、上位領域が終わった後の地物として存在した直轄領が、後 `after` では
 * 存在しないと読まれるようになった区間を、ふつうの最上位の地物として書き残す。その年の土地が
 * 黙って消えるのを防ぐ。上位領域の最初の区間だけが無くなったときと、最後の集約地物の記録が
 * 1 枚の面に戻ったときに起きる。
 *
 * 上位領域の 1 枚の面の記録が延びて覆った年は、対象にしない。下位領域があれば、後で集約地物に
 * 作り替わり（`leaf-parent-settle.ts`）、直轄領に戻る。無ければ、土地は 1 枚の面に含まれる。
 * 変わらなければ `after` をそのまま返す。
 */
export function keepReleasedDirectDomains(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(after, calendar);
  return after.reduce((state, { featureId }) => {
    const { released } = directDomainReading(was, featureId);
    if (released.length === 0) return state;
    const vanished = intersectIntervals(released, directDomainReading(now, featureId).absent, calendar);
    if (vanished.length === 0) return state;
    const kept = subtractIntervals(vanished, returningParentYears(now, featureId), calendar);
    return releaseDirectDomainWithin(state, featureId, kept, calendar);
  }, after);
}

/**
 * 直轄領 `featureId` が指す上位領域の記録が 1 枚の面である年と、ほかの下位領域に参照されたまま
 * 上位領域が終わった後の年。作り替えると、後者の年は上位領域が終わった後として扱われる。
 */
function returningParentYears(index: ExistenceIndex, featureId: FeatureId): readonly TimeInterval[] {
  const { calendar } = index;
  return mergeIntervals((index.spansOf.get(featureId) ?? []).flatMap(({ interval, directDomainOf: parentId }) => {
    if (parentId === undefined) return [];
    const leaf = mergeIntervals(
      (index.spansOf.get(parentId) ?? []).filter((s) => s.kind === FEATURE_KIND.Leaf).map((s) => s.interval), calendar,
    );
    const pointed = (index.pointingAt.get(parentId) ?? []).filter(({ span }) => span.directDomainOf === undefined).map(({ span }) => span.interval);
    const both = intersectIntervals(leaf, mergeIntervals(pointed, calendar), calendar);
    const recorded = mergeIntervals((index.spansOf.get(parentId) ?? []).map((s) => s.interval), calendar);
    const after = recorded.flatMap(({ end }, i): TimeInterval[] =>
      end !== null && both.some((iv) => iv.end !== null && compare(iv.end, end, calendar) === 0)
        ? [{ start: end, end: recorded[i + 1]?.start ?? null }]
        : []);
    return intersectIntervals([interval], mergeIntervals([...leaf, ...after], calendar), calendar);
  }), calendar);
}

/**
 * 確定の前 `before` ではどこかの年に存在し、後 `after` ではどの年にも存在しなくなった直轄領を、
 * 系列ごと消す。残すと、開き直したときに修復を求められる。次は変えない。
 *
 * - 上位領域がその年に末端地物のもの。`leaf-parent-settle.ts` が扱う。
 * - 上位領域の記録が 1 つも無いもの。{@link scrubReferencesToVanished} が印を外して、
 *   ふつうの面にする。
 *
 * 無ければ `after` をそのまま返す。
 */
export function dropVacatedDirectDomains(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after || keepsRecordedPresence(before, after, calendar)) return after;
  const owners = after
    .filter((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.id === h.featureId && isDirectDomainLeaf(f))))
    .map((h) => h.featureId);
  if (owners.length === 0) return after;
  const final = existenceIndexOf(after, calendar);
  const settledElsewhere = (id: FeatureId): boolean =>
    (final.spansOf.get(id) ?? []).some(({ directDomainOf, interval }) =>
      directDomainOf !== undefined &&
      (!final.spansOf.has(directDomainOf) ||
        intersectIntervals([interval], existenceIntervals(final, directDomainOf), calendar).length > 0));
  const gone = new Set(
    existenceDiff(existenceIndexOf(before, calendar), final, owners)
      .filter((change) => change.whole && !settledElsewhere(change.featureId))
      .map((change) => change.featureId),
  );
  return gone.size === 0 ? after : after.filter((h) => !gone.has(h.featureId));
}

/**
 * 下位領域の無い記録だけが残って、どの年にも存在しなくなった上位領域を、系列ごと消す。
 *
 * - 調べるのは `candidates` のうち、`before` のどこかの年に存在していたものだけ。下位領域ごと
 *   終わる印のためだけに存在しなかったものは、存在していたと数える（`existsInSomeYear`）。
 * - 上位領域に指しているのが、一緒に消えるものと、指している年には存在せずほかの年に
 *   存在するものだけなら、下位領域は無いとみなす。
 * - 同じ持ち主の系列が 2 本あるものと、別の系列に載る記録は、修復が扱うので変えない。
 * - 消す上位領域を指す直轄領の記録は、存在しない年の分を一緒に消す。上位領域が終わった後の年に
 *   ふつうの面として存在する分は、印と所属を外して残す（{@link settleDirectDomainsOf}）。
 */
export function dropVacatedAggregates(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  candidates: Iterable<FeatureId>,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const emptied = new Set(candidates);
  if (emptied.size === 0) return after;
  /** 自分の空の記録だけの系列。 */
  const hollow = new Set<FeatureId>();
  for (const { featureId, series } of after) {
    if (!emptied.has(featureId) || series.entries.length === 0) continue;
    const own = series.entries.every(({ anchor }) => {
      const [self] = anchor.snapshot.features;
      // 形を無くした年などの中身の無い歴史の錨は、地物の記録ではない。
      if (self === undefined) return true;
      if (anchor.snapshot.features.length !== 1 || anchor.snapshot.vertices.byId.size > 0) return false;
      return self.id === featureId && self.kind === FEATURE_KIND.Aggregate;
    });
    if (own) hollow.add(featureId);
  }
  if (hollow.size === 0) return after;
  /** 確定の後の記録で、上位領域を直轄領として指している地物。 */
  const domainsOf = new Map<FeatureId, Set<FeatureId>>();
  for (const histories of [before, after]) {
    const seen = new Set<FeatureId>();
    for (const history of histories) {
      if (seen.has(history.featureId)) hollow.delete(history.featureId);
      seen.add(history.featureId);
      for (const entry of history.series.entries) {
        for (const feature of entry.anchor.snapshot.features) {
          if (feature.id !== history.featureId) hollow.delete(feature.id);
          if (histories === after && isDirectDomainLeaf(feature) && feature.parentId !== undefined) {
            domainsOf.set(feature.parentId, (domainsOf.get(feature.parentId) ?? new Set()).add(feature.id));
          }
        }
      }
      if (hollow.size === 0) return after;
    }
  }
  const final = existenceIndexOf(after, calendar);
  const removed = new Set(
    [...hollow].filter((id) => existenceIntervals(final, id).length === 0 && existsInSomeYear(before, id, calendar)),
  );
  const plain = existenceIndexOf(withoutEndingChildren(after), calendar);
  const remaining = new Set(after.map((history) => history.featureId).filter((id) => !removed.has(id)));
  /**
   * 残る地物が、`parentId` の記録がある年に `parentId` を指しているか。ほかの年に存在し、
   * 指している年には存在しない地物は数えない。
   */
  const keepsChild = (parentId: FeatureId): boolean => {
    const pointing = new Map<FeatureId, TimeInterval[]>();
    for (const { childId, span } of final.pointingAt.get(parentId) ?? []) {
      if (remaining.has(childId)) pointing.set(childId, [...(pointing.get(childId) ?? []), span.interval]);
    }
    const asAggregate = aggregateRecordIntervals(final, parentId);
    return [...pointing].some(([child, spans]) => {
      const years = intersectIntervals(asAggregate, mergeIntervals(spans, calendar), calendar);
      const exists = existenceIntervals(plain, child);
      return years.length > 0 && (exists.length === 0 || intersectIntervals(exists, years, calendar).length > 0);
    });
  };
  // 残る地物を下位領域に持つ上位領域は消さない。残すと決めた上位領域の、さらに上の領域も残す。
  for (let changed = true; changed;) {
    changed = false;
    for (const id of removed) {
      if (!keepsChild(id)) continue;
      removed.delete(id);
      remaining.add(id);
      changed = true;
    }
  }
  if (removed.size === 0) return after;
  const was = existenceIndexOf(before, calendar);
  let out: readonly FeatureHistory[] = after.filter((history) => !removed.has(history.featureId));
  for (const parentId of removed) {
    for (const id of domainsOf.get(parentId) ?? []) out = settleDirectDomainsOf(was, final, out, id, parentId);
  }
  return out;
}

/**
 * 上位領域 `parentId` の記録と一緒に消えた、直轄領の記録の年（古い順。重複しない）。確定前の索引
 * `was` で `parentId` の直轄領と記録されていた年のうち、確定後 `after` にその地物の記録が無い年。
 * 確定前の確認と、結果の通知に使う。`except` は、ユーザーが自分で消した直轄領。その記録は、一緒に
 * 消えたものには数えない。
 */
export function directDomainYearsDroppedWith(
  was: ExistenceIndex,
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  except?: FeatureId,
): readonly TimeInterval[] {
  const { calendar } = was;
  const marked = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, span } of was.pointingAt.get(parentId) ?? []) {
    if (childId === except) continue;
    if (span.directDomainOf === parentId) marked.set(childId, [...(marked.get(childId) ?? []), span.interval]);
  }
  return mergeIntervals(
    [...marked].flatMap(([id, spans]) => subtractIntervals(mergeIntervals(spans, calendar), featurePresence(after, id, calendar), calendar)),
    calendar,
  );
}

/**
 * 記録を消す上位領域 `parentId` の直轄領 `id` の記録を片付ける。上位領域が終わった後の面として
 * 存在する年の記録は、印と所属を外してふつうの最上位の地物にする。残りは存在しない年の
 * 記録なので消す。地物の載る歴史の錨が残らなければ、系列ごと消える。
 *
 * 面として存在する年は、`parentId` の記録がまだある `final` の読み方で決める。確定の前 `was` に
 * 面として存在していた年も残す。確定が上位領域の記録を切ると、その年の直轄領は存在しないと
 * 読まれるようになるが、前からふつうの面だった土地なので消さない
 * （{@link keepReleasedDirectDomains} と同じ）。
 */
function settleDirectDomainsOf(
  was: ExistenceIndex,
  final: ExistenceIndex,
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
): readonly FeatureHistory[] {
  const { calendar } = final;
  const marked = directDomainIntervalsOf(histories, id, parentId, calendar);
  const faces = intersectIntervals(
    marked,
    mergeIntervals([...directDomainReading(final, id, parentId).released, ...directDomainReading(was, id, parentId).released], calendar),
    calendar,
  );
  const kept = releaseDirectDomainWithin(histories, id, faces, calendar);
  return cutDirectDomainWithin(kept, id, parentId, directDomainIntervalsOf(kept, id, parentId, calendar), calendar);
}
