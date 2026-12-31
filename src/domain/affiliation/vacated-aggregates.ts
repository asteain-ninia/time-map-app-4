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

import { directDomainYearsOf, releaseDirectDomainWithin } from './direct-domain-records';
import { changedHistoryIds, intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from './series-intervals';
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
 * - 直轄領が指している国は、消すと存在しなかった直轄領がふつうの面として現れるときだけ残す。
 *   指している年の全部で、もうふつうの面として存在するなら（{@link staysPlainFace}）、
 *   消しても見え方は変わらない。
 * - `options.releaseDirectDomains` が真なら、直轄領が指していても消す。全部の年からの削除が
 *   使う。
 */
export function dropVacatedAggregates(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  candidates: Iterable<FeatureId>,
  calendar: Calendar,
  options: { readonly releaseDirectDomains?: boolean } = {},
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
  const was = existenceIndexOf(before, calendar);
  const final = existenceIndexOf(after, calendar);
  const removed = new Set(
    [...hollow]
      .filter((id) => existenceIntervals(final, id).length === 0 && existsInSomeYear(before, id, calendar))
      .filter(
        (featureId) =>
          options.releaseDirectDomains === true ||
          [...(domainsOf.get(featureId) ?? [])].every((id) => staysPlainFace(was, final, id, featureId)),
      ),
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
  // 残る地物を下位領域に持つ上位領域は消さない。残すと決めたものの、さらに上も残す。
  for (let changed = true; changed;) {
    changed = false;
    for (const id of removed) {
      if (!keepsChild(id)) continue;
      removed.delete(id);
      remaining.add(id);
      changed = true;
    }
  }
  return removed.size === 0 ? after : after.filter((history) => !removed.has(history.featureId));
}

/**
 * 上位領域 `parentId` の記録を消し、直轄領 `id` の印と所属を外しても、`id` の存在する年が
 * 変わらないか。`parentId` を指す年の全部で、確定の後 `now` はふつうの面として、確定の前
 * `was` も直轄領かふつうの面として存在するときだけ真。
 *
 * 存在しない年があると、印を外したときに面が現れる。確定の前に存在しなかった年があると、
 * 参照の整理がその記録を切るので、面が消える。
 */
function staysPlainFace(was: ExistenceIndex, now: ExistenceIndex, id: FeatureId, parentId: FeatureId): boolean {
  const { attached, released, absent } = directDomainReading(now, id, parentId);
  if (attached.length + absent.length > 0) return false;
  return subtractIntervals(released, directDomainYearsOf(was, parentId), now.calendar).length === 0;
}
