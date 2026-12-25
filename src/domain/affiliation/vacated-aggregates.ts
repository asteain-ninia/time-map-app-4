// 確定で下位領域を全て失い、**どの年にも存在しなくなった上位領域** の、残った空の記録を片付ける 1 本。上位領域の
// 記録と重なる年が無くなって、どの年にも存在しなくなった直轄領の記録も片付ける。
// 所属変更・合体（結合）・存続期間の編集（「この年で終了する」・歴史の錨の削除を含む）の中と、どの道具でも
// 確定の直前（重なりの有無によらない）が通る（B374・B381・B496・B572・B574）。純粋。

import { FEATURE_KIND, isDirectDomainLeaf } from '../feature';
import { effectiveEnd } from '../anchor-series';
import {
  directDomainReading,
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  keepsRecordedPresence,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { directDomainYearsOf, releaseDirectDomainWithin } from './direct-domain-records';
import { changedHistoryIds, intersectIntervals, subtractIntervals, type TimeInterval } from './series-intervals';
import { scrubReferencesToVanished } from './vanished-references';

/** `ids` と、記録 `index` のどこかの年にその上位領域だった地物（上へたどれる全部）。 */
export function withAncestors(index: ExistenceIndex, ids: Iterable<FeatureId>): ReadonlySet<FeatureId> {
  const out = new Set(ids);
  for (const id of out) {
    for (const { parentId } of index.spansOf.get(id) ?? []) if (parentId !== undefined) out.add(parentId);
  }
  return out;
}

/**
 * 確定の前の記録 `before` と後の記録 `after` を比べ、書き換えた地物とその上位領域のうち、どの年にも存在しなく
 * なったものの記録を {@link dropVacatedAggregates} で落とし、それを指す所属と下位領域の一覧の載りを外す。片付けた後の
 * 記録にもう一度当てても変わらない。存在しなくなる地物の無い書き換え（ふつうの移動）は、すぐ抜ける。
 */
export function settleVacatedAggregates(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after || keepsRecordedPresence(before, after, calendar)) return after;
  const candidates = withAncestors(existenceIndexOf(before, calendar), changedHistoryIds(before, after));
  const kept = keepReleasedDirectDomains(before, after, calendar);
  return scrubReferencesToVanished(
    before, dropVacatedAggregates(before, dropVacatedDirectDomains(before, kept, calendar), candidates, calendar), calendar,
  );
}

/**
 * 確定の前の記録 `before` では解散の年の地物として存在していた直轄領の記録が、確定の後 `after` では存在しないと読まれる
 * ようになった区間（上位領域の最初の続きだけが無くなり、残る続きがまだ始まっていない年になった形・上位領域の最後の
 * 集約地物の記録が 1 枚の面に戻った形）を、ふつうの最上位の地物として書く。その年に存在していた土地を黙って消さないため。
 * 無ければ `after` をそのまま返す。純粋。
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
    return vanished.length === 0 ? state : releaseDirectDomainWithin(state, featureId, vanished, calendar);
  }, after);
}

/**
 * 確定の前の記録 `before` ではどこかの年に存在し、後の記録 `after` ではどの年にも存在しない直轄領（上位領域の集約地物の
 * 記録が、直轄領の記録のある年に 1 つも無くなった）を、系列ごと落とす。残すと、開き直したときに修復を聞かれる。
 * 指す上位領域がその年に末端地物の直轄領は、上位領域を集約地物へ作り替える段（`leaf-parent-settle.ts`）が扱うので
 * 触らない。指す上位領域の記録が 1 つも無い直轄領は、参照の掃除（`scrubReferencesToVanished`）が印を外してふつうの面に
 * するので触らない。落とすものが無ければ `after` をそのまま返す。純粋。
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
 * 居ない区間を切った後に、**下位領域の無い自分の記録だけが残って、どの年にも存在しなくなった上位領域** を
 * 系列ごと落とす。
 *
 * - 見るのは `candidates`（この確定で下位領域を失いうる上位領域）だけで、`before` のどこかの年に存在していたものに
 *   限る。前からどの年にも存在しない記録は触らない。
 * - 下位領域の一覧にまだ載っているのが、もう記録の無い地物・この片付けで一緒に消える上位領域・載っている年には存在せず
 *   ほかの年に存在する地物だけなら、空と数える。
 *   消えた地物の一覧からの掃除（`scrubReferencesToVanished`）は後に走るので、数えないと、国が消えた連合が空のまま残る。
 * - 重複した持ち主・別の系列に載る記録は修復の仕事なので触らない。
 * - 直轄領の記録がなお指す国は、落とすと存在しなかった直轄領がふつうの面として現れるときだけ残す（国の記録を消すと、
 *   参照の掃除が直轄領の印と所属を外す）。国を指す記録の全部の年で、直轄領がもう解散の年のふつうの面として存在して
 *   いるなら（{@link staysPlainFace}）、国を落としても、どの年の画面も変わらないので落とす。国を 1200 年で終わらせた後に
 *   直轄領の開始年を 1250 年にし、ただ 1 つの州の開始年も後ろへ動かして国がどの年にも存在しなくなった形がこれに当たる。
 *   `options.releaseDirectDomains` が真なら、直轄領の記録が指していても落とす（全部の年からの削除。`deletion/bundle.ts`）。
 *   指していた直轄領は、参照の掃除が、存在しなかった年の記録を切り、どの年にも存在しなかったものは印と所属を外して
 *   ふつうの面にする。
 *
 * 純粋。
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
  /** 自分の空の記録だけの系列の、下位領域の一覧に残っている id と、載っている区間。 */
  const listed = new Map<FeatureId, Map<FeatureId, TimeInterval[]>>();
  for (const { featureId, series } of after) {
    if (!emptied.has(featureId) || series.entries.length === 0) continue;
    const children = new Map<FeatureId, TimeInterval[]>();
    const own = series.entries.every(({ anchor, start }, i) => {
      const [self] = anchor.snapshot.features;
      // 形を無くした年などの中身の無い歴史の錨は、地物の記録ではない。
      if (self === undefined) return true;
      if (anchor.snapshot.features.length !== 1 || anchor.snapshot.vertices.byId.size > 0) return false;
      if (self.id !== featureId || self.kind !== FEATURE_KIND.Aggregate) return false;
      const interval = { start, end: effectiveEnd(series.entries, i, calendar) };
      for (const id of self.childIds) children.set(id, [...(children.get(id) ?? []), interval]);
      return true;
    });
    if (own) listed.set(featureId, children);
  }
  if (listed.size === 0) return after;
  /** 確定の後の記録で、上位領域を直轄領として指している地物。 */
  const domainsOf = new Map<FeatureId, Set<FeatureId>>();
  for (const histories of [before, after]) {
    const seen = new Set<FeatureId>();
    for (const history of histories) {
      if (seen.has(history.featureId)) listed.delete(history.featureId);
      seen.add(history.featureId);
      for (const entry of history.series.entries) {
        for (const feature of entry.anchor.snapshot.features) {
          if (feature.id !== history.featureId) listed.delete(feature.id);
          if (histories === after && isDirectDomainLeaf(feature) && feature.parentId !== undefined) {
            domainsOf.set(feature.parentId, (domainsOf.get(feature.parentId) ?? new Set()).add(feature.id));
          }
        }
      }
      if (listed.size === 0) return after;
    }
  }
  const was = existenceIndexOf(before, calendar);
  const final = existenceIndexOf(after, calendar);
  const removed = new Set(
    existenceDiff(was, final, listed.keys())
      .filter((change) => change.whole)
      .filter(
        ({ featureId }) =>
          options.releaseDirectDomains === true ||
          [...(domainsOf.get(featureId) ?? [])].every((id) => staysPlainFace(was, final, id, featureId)),
      )
      .map((change) => change.featureId),
  );
  const remaining = new Set(after.map((history) => history.featureId).filter((id) => !removed.has(id)));
  /** 残る地物 `child` がほかの年に存在し、一覧に載っている年にはどこにも存在しない（途中の年だけ居なくなった国の空の記録）。 */
  const absentWhileListed = (child: FeatureId, spans: readonly TimeInterval[]): boolean => {
    const exists = existenceIntervals(final, child);
    return exists.length > 0 && intersectIntervals(exists, spans, calendar).length === 0;
  };
  // 残る地物を一覧に持つ上位領域は落とさない。落とさないと決めた上位領域を持つ、その上も同じ。
  for (let changed = true; changed;) {
    changed = false;
    for (const id of removed) {
      if (![...listed.get(id)!].some(([child, spans]) => remaining.has(child) && !absentWhileListed(child, spans))) continue;
      removed.delete(id);
      remaining.add(id);
      changed = true;
    }
  }
  return removed.size === 0 ? after : after.filter((history) => !removed.has(history.featureId));
}

/**
 * 上位領域 `parentId` の記録を落として、直轄領 `id` の印と所属を外しても、`id` の存在する年が変わらないか。`parentId` を
 * 指す記録の全部の年で、確定の後の記録 `now` では解散の年のふつうの面として存在し（`hierarchy/existence.ts` の決まり 3 の
 * (c)）、確定の前の記録 `was` でも直轄領か解散の年の面として存在していたときだけ真。存在しない年が 1 年でもあれば偽（印を
 * 外すと、その年に面が現れる。確定の前に存在しなかった年は、参照の掃除が記録を切るので、確定の後に存在していた面が消える）。
 */
function staysPlainFace(was: ExistenceIndex, now: ExistenceIndex, id: FeatureId, parentId: FeatureId): boolean {
  const { attached, released, absent } = directDomainReading(now, id, parentId);
  if (attached.length + absent.length > 0) return false;
  return subtractIntervals(released, directDomainYearsOf(was, parentId), now.calendar).length === 0;
}
