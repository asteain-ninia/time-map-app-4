// 存続期間の編集（開始年を動かす・終わりを打つ・錨を消す）を、所属の記録ごと正しく動かす純関数。
//
// **何が壊れていたか**（増分 7 の手直し 2 回目。反証 #1・#5、GPT #2、バグ狩り §3 の開き直し）:
//   1. 集約地物 P をある年で終わらせると、子の `parentId` を **その年より後の全部の錨で**外していた。
//      子が後の年に別の親 Q へ移っていても Q との所属まで外れ（反証 #1）、P が後の年の錨で
//      再び現れるときは子の居ない殻になった。孫まで最上位にしていた（反証 #5）。
//   2. 自分の系列を持つ子（外から移された・連邦化で束ねられた子）を終わらせても、親の
//      子の並び（`childIds`）から外さなかった。アプリが書いたファイルを自分で
//      `child-parent-mismatch` と判定し、開き直すと修復の板で止まっていた（バグ狩り §3 / D1）。
//      開始年を動かしたときも同じ。
//
// **直し方**: 存続期間の編集で地物 F が **居なくなる区間**（編集の前は居て後は居ない区間）を
// 求める。直轄領の記録は切らず、F が終わった年からの直轄領は、読む側でふつうの最上位の地物と読む（問 2 の
// 段 Q2-6b。`hierarchy/existence.ts` の決まり 3）。直接の子の `parentId` も外さない
// （B191 段階 4。所有者の裁定 2026-12-22）: F が居ない年は読む側で最上位と読み、F が後の年に
// 再び現れる・終わりを外して戻れば、指したままの所属がそのまま効く ―― 所属を外すためだけの
// 歴史の錨を子の系列に増やさない。孫も同じ（中間の集約地物は子を保ったまま最上位と読まれる）。
// そのうえで、F の存在が変わった年について **F の親の子の並び**を時刻ごとの実際の所属に揃える。下位領域を全て失った
// 親の記録は切らない（段 Q2-7）。その年に存在しないことは読む側が決めるので、F の終わりを外せば親もその上も戻る。
// 子・孫の記録はどれも自分の歴史の錨にある（記録の置き場は 1 通り。B58。開くときに揃い、どの確定も
// ほかの地物の歴史の錨へ書かない）ので、F の錨を切っても一緒には消えない。
//
// 押す前の影響の板（`App.endFeatureHere`）と確定（`createAnchorIntervalCommandForRoot`）は、
// 同じ {@link editFeatureInterval} を通して数える（教訓 5.26: 予告と確定で別の数え方を作らない）。
//
// 純粋: 入力を変更せず新しい histories を返す。

import { createAnchor, createAnchorSnapshot, type AnchorSnapshot } from '../anchor';
import {
  continuousRunOf,
  createAnchorEntry,
  effectiveEnd,
  hasGapAfter,
  normalizeSeries,
  resolveAt,
  withEntrySnapshot,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
  type RejectReason,
  type SeriesResult,
} from '../anchor-series';
import { deriveAnchorId } from '../anchor-id';
import {
  FEATURE_KIND,
  isDirectDomainLeaf,
  isTopLevelByUser,
  withAggregateChildIds,
  withParentId,
  withVanishedParentDetached,
} from '../feature';
import { featureRecordAtIn } from '../editing/containing-history';
import { seriesCarriesOwner } from '../editing/ownerless-history';
import { samePointKey } from '../geo/seam';
import {
  aggregateRecordIntervals,
  directDomainReading,
  dissolvedIntervalsOf,
  existingChildIntervals,
  existenceIndexOf,
  existenceIntervals,
  firstOwnerHistories,
  keepsRecordedPresence,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { AnchorId, FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, intervalsOverlap, isWithin } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import { absorbRepeatedAnchorsAfterEdit } from './absorb-repeated-anchors';
import { LEAF_PERIOD_SOURCE, leafPeriodMint, makeAggregateLeafPeriod, type LeafPeriod } from './aggregate-leaf-period';
import { dissolvedStayIn, endHereAt } from './dissolved-direct-domain';
import { parentCycleByIntervalEdit } from './interval-parent-cycle';
import { settleLeafParentsAfterIntervalEdit } from './leaf-parent-settle';
import { dropVacatedDirectDomains, settleVacatedAggregates, withAncestors } from './vacated-aggregates';
import { directDomainParentsIn, syncDirectDomainLooks } from '../promotion/direct-domain-follow';
import { carveLandFromParents, returnLandToParents } from '../promotion/return-land';

/** 半開区間 [start, end)。`end === null` は「ずっと先まで」。 */
export interface TimeInterval {
  readonly start: TimePoint;
  readonly end: TimePoint | null;
}

/** `a < b`（null は無限大）。 */
function endsBefore(a: TimePoint | null, b: TimePoint | null, calendar: Calendar): boolean {
  if (a === null) return false;
  if (b === null) return true;
  return compare(a, b, calendar) < 0;
}

/** 系列が存在する区間（隣り合う区間はつなぐ）。 */
export function presenceOf(series: AnchorSeries, calendar: Calendar): readonly TimeInterval[] {
  const out: { start: TimePoint; end: TimePoint | null }[] = [];
  series.entries.forEach((entry, i) => {
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    const last = out[out.length - 1];
    if (last !== undefined && last.end !== null && compare(last.end, entry.start, calendar) === 0) {
      last.end = end;
      return;
    }
    out.push({ start: entry.start, end });
  });
  return out;
}

/** `a` から `b` を引いた区間（どちらも昇順で重ならない区間の列）。 */
export function subtractIntervals(
  a: readonly TimeInterval[],
  b: readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  for (const piece of a) {
    let pieces: TimeInterval[] = [piece];
    for (const cut of b) {
      const next: TimeInterval[] = [];
      for (const p of pieces) {
        // 重ならなければそのまま。
        if (!intervalsOverlap(p.start, p.end, cut.start, cut.end, calendar)) {
          next.push(p);
          continue;
        }
        if (compare(p.start, cut.start, calendar) < 0) next.push({ start: p.start, end: cut.start });
        if (cut.end !== null && endsBefore(cut.end, p.end, calendar)) next.push({ start: cut.end, end: p.end });
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

/** 区間 [s, e) と区間の列が重なるか。 */
function overlapsAny(
  s: TimePoint,
  e: TimePoint | null,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): boolean {
  return intervals.some((iv) => intervalsOverlap(s, e, iv.start, iv.end, calendar));
}

/** 時刻 t がどれかの区間に入るか。 */
export function insideAny(t: TimePoint, intervals: readonly TimeInterval[], calendar: Calendar): boolean {
  return intervals.some((iv) => isWithin(t, iv.start, iv.end, calendar));
}

/**
 * 系列を時刻 `t` で 2 つに割る（`t` に効いている錨が `t` より前に始まっていて、`shouldSplit` が真のときだけ）。
 * 後ろの片は前の片の写しで、**前の片の終わりを引き継ぐ**（終わりのある錨を割っても、後ろの片がその終わりより
 * 先へ続かない）。錨を同じ中身のまま割る所はどこもこれを使う（集約地物の空の区間を末端地物にする処理
 * `aggregate-leaf-period.ts`、競合の解決で削りを止める年 `ui/consistency-resolution.ts` など。開発ガイド §5.44）。
 * 時刻が暦に無いかは確かめない（呼び手は記録や検出から取った時刻を渡す）。割らなければ同じ系列を返す。
 */
export function splitSeriesAt(
  series: AnchorSeries,
  ownerId: FeatureId,
  t: TimePoint,
  calendar: Calendar,
  shouldSplit: (entry: AnchorEntry) => boolean = () => true,
): AnchorSeries {
  const r = resolveAt(series, t, calendar);
  if (r.kind !== 'present') return series;
  if (compare(r.entry.start, t, calendar) === 0) return series;
  if (!shouldSplit(r.entry)) return series;
  const copy = withUniqueAnchorId(
    series.entries,
    createAnchor(deriveAnchorId(ownerId, t), r.entry.anchor.snapshot),
  );
  const tail = createAnchorEntry(copy, t, r.entry.end);
  return normalizeSeries([...series.entries, tail], calendar);
}

/** 区間の列の端の時刻（区間ごとに始まりと、あれば終わり。並べ替えない）。 */
export function boundariesOf(intervals: readonly TimeInterval[]): TimePoint[] {
  return intervals.flatMap((iv) => (iv.end === null ? [iv.start] : [iv.start, iv.end]));
}

/** 系列を `times` の順に {@link splitSeriesAt} で割る（`t` をまたぐ錨の id は前の片に残る）。 */
export function splitSeriesAtTimes(
  series: AnchorSeries,
  ownerId: FeatureId,
  times: readonly TimePoint[],
  calendar: Calendar,
  shouldSplit?: (entry: AnchorEntry) => boolean,
): AnchorSeries {
  return times.reduce((out, t) => splitSeriesAt(out, ownerId, t, calendar, shouldSplit), series);
}

/**
 * `intervals` の中で `parentId` を親にしている **自分の系列を持つ**地物（`parentId` 自身は除く）。
 * 自分の錨の自分の姿で数える（記録の置き場は 1 通り。B58）。
 */
export function directChildrenWithin(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureId[] {
  if (intervals.length === 0) return [];
  const out: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  for (const history of histories) {
    const id = history.featureId;
    if (id === parentId || seen.has(id)) continue;
    const entries = history.series.entries;
    const hit = entries.some((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === id);
      if (self?.parentId !== parentId) return false;
      return overlapsAny(entry.start, effectiveEnd(entries, i, calendar), intervals, calendar);
    });
    if (!hit) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * `childIds` の各地物（自分の系列を持つ）について、`intervals` の中だけ所属を `parentId` から `toParentId`
 * （undefined なら最上位）へ付け替える（区間の境目で錨を割り、区間の外の所属はそのまま残す）。別の親を指す錨には
 * 触らない。結合で消える地物の下位領域を結果地物の下へ移す確定（`applyMergeProposal`）が通る 1 本。
 * 存続期間の編集は、上位領域が居ない年のために所属を外す書き込みをしない（B191 段階 4。
 * 直轄領を、上位領域がまだ始まっていない年へ延ばした区間だけが例外で、{@link releaseDirectDomainWithin} が通る）。
 */
export function repointParentWithin(
  histories: readonly FeatureHistory[],
  childIds: readonly FeatureId[],
  parentId: FeatureId,
  toParentId: FeatureId | undefined,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (intervals.length === 0 || childIds.length === 0) return histories;
  const targets = new Set<FeatureId>(childIds);
  return histories.map((history) => {
    const id = history.featureId;
    if (!targets.has(id)) return history;
    const pointsAtParent = (entry: AnchorEntry): boolean =>
      entry.anchor.snapshot.features.find((f) => f.id === id)?.parentId === parentId;
    // 区間の境目で割る（その時刻に効いている錨が親を指しているときだけ）。
    const series = splitSeriesAtTimes(history.series, id, boundariesOf(intervals), calendar, pointsAtParent);
    let changed = false;
    const entries = series.entries.map((entry) => {
      if (!insideAny(entry.start, intervals, calendar) || !pointsAtParent(entry)) return entry;
      changed = true;
      return withEntrySnapshot(
        entry,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (f.id === id ? withParentId(f, toParentId) : f)),
          entry.anchor.snapshot.vertices,
        ),
      );
    });
    if (!changed) return history;
    return { featureId: id, series: normalizeSeries(entries, calendar) };
  });
}

/**
 * `childId`（自分の系列を持つ）について、`intervals` の中で **帳簿として最上位になっている**区間だけ親を
 * `parentId` にする（区間の境目で錨を割り、区間の外・別の親を指す錨には触らない）。
 * B191 段階 4 以後は、終わらせるときに子の所属を外さないので、延ばした期間に子は指したまま戻る。
 * この書き戻しは **段階 4 以前の旧記録**（終わらせたときに所属を外す錨が書かれた形）の互換として残す:
 * 終わりを外す・後ろへ延ばしたときに、印なしで最上位になっている下位領域を延ばした期間だけ元の
 * 上位領域の下へ戻す（バグ狩り 2026-11-08-5 の 1-1。所有者の裁定 2026-11-08）。
 * **利用者が所属変更で最上位にした記録**（`topLevelByUser` の印。B184 / 所有者の答え 2026-11-08「終わらせた
 * 後にわざと独立させる形はよくある」）は、親が無くても戻さない ―― 旧記録で外れた記録と形は同じ
 * （親が無い）で、印だけが違う。`from` は戻した最初の年（何も戻さなければ null）。
 */
function setParentWithin(
  histories: readonly FeatureHistory[],
  childId: FeatureId,
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): { readonly histories: readonly FeatureHistory[]; readonly from: TimePoint | null; readonly intervals: readonly TimeInterval[] } {
  const index = histories.findIndex((h) => h.featureId === childId);
  const history = index >= 0 ? histories[index] : undefined;
  if (history === undefined || intervals.length === 0 || childId === parentId) return { histories, from: null, intervals: [] };
  const topLevelHere = (entry: AnchorEntry): boolean => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === childId);
    return self !== undefined && self.parentId === undefined && !isTopLevelByUser(self);
  };
  const series = splitSeriesAtTimes(history.series, childId, boundariesOf(intervals), calendar, topLevelHere);
  let from: TimePoint | null = null;
  const changed: TimeInterval[] = [];
  const entries = series.entries.map((entry, i) => {
    if (!insideAny(entry.start, intervals, calendar) || !topLevelHere(entry)) return entry;
    changed.push({ start: entry.start, end: effectiveEnd(series.entries, i, calendar) });
    if (from === null || compare(entry.start, from, calendar) < 0) from = entry.start;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === childId ? withParentId(f, parentId) : f)),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  if (from === null) return { histories, from: null, intervals: [] };
  const updated: FeatureHistory = { featureId: childId, series: normalizeSeries(entries, calendar) };
  return { histories: histories.map((h, i) => (i === index ? updated : h)), from, intervals: changed };
}

/** 1 つの上位領域の下位領域と区間の列 `children` のうち、時刻 t に効いているものの id（重複は 1 つに）。 */
function childrenAt(
  children: ReturnType<typeof existingChildIntervals>,
  t: TimePoint,
  calendar: Calendar,
): readonly FeatureId[] {
  return [...new Set(children.filter(({ interval }) => insideAny(t, [interval], calendar)).map(({ childId }) => childId))];
}

function sameIdSet(a: readonly FeatureId[], b: readonly FeatureId[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set<FeatureId>(a);
  if (set.size !== a.length) return false;
  return b.every((id) => set.has(id));
}

/** 宣言の並びを保ち、足りない子は後ろへ足した並び。 */
function orderedLike(derived: readonly FeatureId[], declared: readonly FeatureId[]): FeatureId[] {
  const want = new Set<FeatureId>(derived);
  const out: FeatureId[] = [];
  const seen = new Set<FeatureId>();
  for (const id of declared) {
    if (want.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of derived) {
    if (!seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/**
 * 自分の系列を持つ集約地物 `aggregateIds` の子の並び（`childIds`）を、**時刻ごとの実際の所属**
 * （その時刻に居て `parentId` がその集約地物である地物）に揃える。錨の区間の途中で子が
 * 出入りするときは、その時刻で錨を割る。揃っている錨は触らない（同一参照を返す）。
 *
 * 子の並びは `parentId` の写し（U08 の単一真実源は `parentId`）なので、揃える向きは常に
 * 「`parentId` から子の並びを作り直す」で、逆はしない。
 *
 * `onlyChildren` に載せた集約地物は、**載せた子の出入りだけ** を実際の所属に揃え、ほかの子は書かれた
 * 並びのまま残す。子ごとに区間を添えれば、その区間の中でだけ揃える（null は全部の年）。結ぶの確定が、居ない
 * 区間を切った上位領域の上位領域と、結ぶ対象の元の上位領域を揃えるときに使う（結ぶは結んだ地物の元の上位領域の
 * 後の記録を見ないので、全部の子・全部の年を揃えると、その記録から結んだ地物まで外してしまう）。
 *
 * `options.notBefore` を渡すと、その年より前の一覧は書かれたまま残す（確定と関係の無い前からの食い違いを
 * 書き換えない。B359）。確定の年以後の揃えは今までどおりで、確定の年をまたぐ錨は確定の年で割れる。
 */
export function syncAggregateChildIds(
  histories: readonly FeatureHistory[],
  aggregateIds: Iterable<FeatureId>,
  calendar: Calendar,
  onlyChildren?: ReadonlyMap<FeatureId, ReadonlyMap<FeatureId, readonly TimeInterval[] | null>>,
  options?: { readonly notBefore?: TimePoint },
): readonly FeatureHistory[] {
  const notBefore = options?.notBefore;
  let current = histories;
  let records: ExistenceIndex | undefined;
  for (const aggId of new Set<FeatureId>(aggregateIds)) {
    const index = current.findIndex((h) => h.featureId === aggId);
    const history = index >= 0 ? current[index] : undefined;
    if (history === undefined) continue;
    const only = onlyChildren?.get(aggId);
    /** 子 `c` を時刻 `t` に揃えるか（`onlyChildren` が無ければ全部の子を揃える）。 */
    const syncs = (c: FeatureId, t: TimePoint): boolean => {
      if (notBefore !== undefined && compare(t, notBefore, calendar) < 0) return false;
      if (only === undefined) return true;
      if (!only.has(c)) return false;
      const within = only.get(c) ?? null;
      return within === null || insideAny(t, within, calendar);
    };

    // 一覧に写すのは記録に書かれた所属。開くときの階層の検査も記録同士を比べる。
    records ??= existenceIndexOf(histories, calendar);
    const children = (records.pointingAt.get(aggId) ?? []).map(({ childId, span }) => ({ childId, interval: span.interval }));
    const boundaries: TimePoint[] = [];
    for (const { childId, interval } of children) {
      if (only !== undefined && !only.has(childId)) continue;
      boundaries.push(interval.start);
      if (interval.end !== null) boundaries.push(interval.end);
    }
    // 揃える区間の境目でも割る（区間の外は書かれた並びのまま）。
    for (const within of only?.values() ?? []) {
      for (const iv of within ?? []) {
        boundaries.push(iv.start);
        if (iv.end !== null) boundaries.push(iv.end);
      }
    }
    // 確定の年でも割る（前の区間は書かれた一覧のまま、後の区間だけ揃える）。
    if (notBefore !== undefined) boundaries.push(notBefore);

    const entries = history.series.entries;
    let changed = false;
    const rebuilt: AnchorEntry[] = [];
    entries.forEach((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === aggId);
      if (self === undefined || self.kind !== FEATURE_KIND.Aggregate) {
        rebuilt.push(entry);
        return;
      }
      const end = effectiveEnd(entries, i, calendar);
      // 確定の年以前に終わる錨は触らない（前の年は錨の単位でも変わらない）。
      if (notBefore !== undefined && end !== null && compare(end, notBefore, calendar) <= 0) {
        rebuilt.push(entry);
        return;
      }
      const inside = boundaries
        .filter(
          (t) =>
            compare(entry.start, t, calendar) < 0 &&
            endsBefore(t, end, calendar) &&
            // 確定の年より前の境目で割っても前の区間は書かれた一覧のままなので、割らない。
            (notBefore === undefined || compare(t, notBefore, calendar) >= 0),
        )
        .sort((a, b) => compare(a, b, calendar));
      const times: TimePoint[] = [entry.start];
      for (const t of inside) {
        const last = times[times.length - 1];
        if (last !== undefined && compare(last, t, calendar) === 0) continue;
        times.push(t);
      }
      // 区間ごとの実際の子（同じ並びが続く区間はつなぐ）。
      const segments: { start: TimePoint; kids: readonly FeatureId[]; written?: boolean }[] = [];
      for (const t of times) {
        const actual = childrenAt(children, t, calendar);
        const beforeNotBefore = notBefore !== undefined && compare(t, notBefore, calendar) < 0;
        const kids = beforeNotBefore
          ? self.childIds
          : only === undefined
            ? actual
            : [...self.childIds.filter((c) => !syncs(c, t)), ...actual.filter((c) => syncs(c, t))];
        const last = segments[segments.length - 1];
        if (last !== undefined && sameIdSet(last.kids, kids)) continue;
        segments.push({ start: t, kids, ...(beforeNotBefore ? { written: true } : {}) });
      }
      if (segments.length === 1 && sameIdSet(segments[0]!.kids, self.childIds)) {
        rebuilt.push(entry);
        return;
      }
      changed = true;
      segments.forEach((segment, k) => {
        // 書かれたままの区間は並び替えを通さない（重複した id を畳んで黙って直さない）。
        const childIds = segment.written === true ? [...segment.kids] : orderedLike(segment.kids, self.childIds);
        const snapshot: AnchorSnapshot = createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) =>
            f.id === aggId && f.kind === FEATURE_KIND.Aggregate ? withAggregateChildIds(f, childIds) : f,
          ),
          entry.anchor.snapshot.vertices,
        );
        const anchor =
          k === 0
            ? createAnchor(entry.anchor.id, snapshot)
            : withUniqueAnchorId(
                [...entries, ...rebuilt],
                createAnchor(deriveAnchorId(aggId, segment.start), snapshot),
              );
        const isLast = k === segments.length - 1;
        rebuilt.push({ anchor, start: segment.start, end: isLast ? entry.end : null });
      });
    });
    if (!changed) continue;
    const updated: FeatureHistory = {
      featureId: aggId,
      series: normalizeSeries(rebuilt, calendar),
    };
    current = current.map((h, i) => (i === index ? updated : h));
  }
  return current;
}

// --- 記録の続き（途切れ）と、区間を指定して居なくする --------------------------------
// （途切れの定義と、続きの範囲を求める 2 本は `anchor-series.ts` の `hasGapAfter`・`continuousRunOf`）

/**
 * 系列の `cuts` の区間で、その地物を居なくする（錨を区間の境目で割り、区間の中の部分は落とす）。
 * 残る部分の最初の片は元の錨の id を保ち、2 つ目からの片は写しに一意な id を振る。残る片の
 * 終わりが元の効く終わりと違えば、明示の終わりを打つ（＝そこに途切れができる）。純粋。
 */
export function cutSeries(
  series: AnchorSeries,
  ownerId: FeatureId,
  cuts: readonly TimeInterval[],
  calendar: Calendar,
): AnchorSeries {
  if (cuts.length === 0) return series;
  const out: AnchorEntry[] = [];
  series.entries.forEach((entry, i) => {
    const end = effectiveEnd(series.entries, i, calendar);
    const pieces = subtractIntervals([{ start: entry.start, end }], cuts, calendar);
    pieces.forEach((piece, k) => {
      const sameEnd =
        piece.end === null ? end === null : end !== null && compare(piece.end, end, calendar) === 0;
      // 終わりの無い錨は次の錨の始まりで区切られている。次の錨が切り取られて居なくなるなら、
      // その始まりを明示の終わりとして打つ（打たないと、残る錨が先まで続いてしまう）。
      const next = series.entries[i + 1];
      const nextSurvives = next !== undefined && !insideAny(next.start, cuts, calendar);
      const keepOwnEnd = sameEnd && (entry.end !== null || next === undefined || nextSurvives);
      const pieceEnd = keepOwnEnd ? entry.end : piece.end;
      const anchor =
        k === 0
          ? entry.anchor
          : withUniqueAnchorId(
              [...series.entries, ...out],
              createAnchor(deriveAnchorId(ownerId, piece.start), entry.anchor.snapshot),
            );
      out.push(createAnchorEntry(anchor, piece.start, pieceEnd));
    });
  });
  return normalizeSeries(out, calendar);
}

/**
 * **「この年で終了する」**（増分 7 の手直し 3 回目 / 再検証 #2）: `at` に効いている錨から
 * 先の、**途切れずに続いている記録をまとめて**終わらせる。再び現れるのは、途切れ（その地物が
 * 居ない年）を挟んだ後に始まる記録だけ。`anchorId` はその年に効いている錨（呼び手の確認用）。
 * 続きの始まりで終わらせる（何も残らない）のは断る（`endNotAfterStart`）。
 */
export function endRunAt(
  series: AnchorSeries,
  ownerId: FeatureId,
  anchorId: AnchorId,
  at: TimePoint,
  calendar: Calendar,
): SeriesResult {
  const result = endRunInterval(series, anchorId, at, calendar);
  if (!result.ok) return result;
  return { ok: true, series: cutSeries(series, ownerId, [result.interval], calendar) };
}

/** Validate the end operation's cut without rewriting histories or shapes. */
export function endRunInterval(
  series: AnchorSeries, anchorId: AnchorId, at: TimePoint, calendar: Calendar,
): { readonly ok: true; readonly interval: TimeInterval } | { readonly ok: false; readonly reason: RejectReason } {
  const index = series.entries.findIndex((e) => e.anchor.id === anchorId);
  if (index < 0) return { ok: false, reason: { code: 'anchorNotFound', id: anchorId } };
  const { first, last } = continuousRunOf(series.entries, index, calendar);
  const runStart = series.entries[first]?.start;
  if (runStart === undefined || compare(at, runStart, calendar) <= 0) {
    return { ok: false, reason: { code: 'endNotAfterStart' } };
  }
  const runEnd = effectiveEnd(series.entries, last, calendar);
  if (runEnd !== null && compare(at, runEnd, calendar) >= 0) {
    return { ok: false, reason: { code: 'endBeyondNextEnd' } };
  }
  return { ok: true, interval: { start: at, end: runEnd } };
}

/** 「ここで終了」は全期間の削除ではない。実効の期間が一つも残らない集約地物も断る（B374）。 */
export type EndHereSurvivalRefusal = 'endNotAfterStart' | 'endHereNoSurvivingPeriod';

/**
 * 「この年で終了する」を断る理由。断らないなら null。上位領域がどの年にも存在しなくなるだけなら断らない
 * （所有者の裁定 2026-12-24。残った記録は {@link editFeatureInterval} が片付ける）。
 */
export function endHereSurvivalRefusal(
  series: AnchorSeries,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  getIndex: () => ExistenceIndex,
  expectedAnchorId?: AnchorId,
): EndHereSurvivalRefusal | null {
  const resolved = resolveAt(series, at, calendar);
  if (resolved.kind !== 'present' || (expectedAnchorId !== undefined && resolved.entry.anchor.id !== expectedAnchorId)) {
    return null;
  }
  const cut = endRunInterval(series, resolved.entry.anchor.id, at, calendar);
  if (!cut.ok) return cut.reason.code === 'endNotAfterStart' ? 'endNotAfterStart' : null;
  const self = resolved.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (self?.kind !== FEATURE_KIND.Aggregate) return null;
  const index = getIndex();
  const periods = existenceIntervals(index, featureId);
  const { start, end } = cut.interval;
  // 子の居ない生の錨は、存続期間として数えない。切る区間の外に一部でも残ればよい。
  const removesAll = periods.length > 0 && periods.every((period) =>
    compare(start, period.start, calendar) <= 0 &&
    (end === null || (period.end !== null && compare(period.end, end, calendar) <= 0)),
  );
  if (!removesAll) return null;
  // 持ち主の載らない錨だけなら coreEdit が歴史ごと落とす。その場合は、空の集約地物の記録は残らない。
  const remaining = cutSeries(series, featureId, [cut.interval], calendar);
  return seriesCarriesOwner(remaining, featureId) ? 'endHereNoSurvivingPeriod' : null;
}

export function mergeIntervals(intervals: readonly TimeInterval[], calendar: Calendar): readonly TimeInterval[] {
  const sorted = [...intervals].sort((a, b) => compare(a.start, b.start, calendar));
  const out: { start: TimePoint; end: TimePoint | null }[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && !endsBefore(last.end, iv.start, calendar)) {
      if (iv.end === null || endsBefore(last.end, iv.end, calendar)) last.end = iv.end;
      continue;
    }
    out.push({ start: iv.start, end: iv.end });
  }
  return out;
}

/** 全部の系列のどこかで `featureId` が居る区間（どの系列に書かれた記録も数える。揃った記録では自分の系列だけ）。 */
export function featurePresence(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const intervals: TimeInterval[] = [];
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) return;
      const end = effectiveEnd(h.series.entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      intervals.push({ start: entry.start, end });
    });
  }
  return mergeIntervals(intervals, calendar);
}

// 親が後の年に居なくなる予告（`upcomingParentAbsence`）は、所属変更の引き継ぎと同じ区間で数えるので
// `parent-carry.ts` に置いた（B160）。

/** 区間の列どうしの重なり（どちらも昇順で重ならない列）。 */
export function intersectIntervals(
  a: readonly TimeInterval[],
  b: readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  return subtractIntervals(a, subtractIntervals(a, b, calendar), calendar);
}

/** 集約地物として実際に下位領域を持つ区間。 */
function childPresenceIntervals(
  index: ExistenceIndex,
  aggId: FeatureId,
  records = aggregateRecordIntervals(index, aggId),
): readonly TimeInterval[] {
  return intersectIntervals(records, existenceIntervals(index, aggId), index.calendar);
}

/** 集約地物として記録がある区間を、実際に下位領域が存在する区間と空の区間に分ける。 */
function childPresenceSplit(
  index: ExistenceIndex,
  aggId: FeatureId,
): { readonly records: readonly TimeInterval[]; readonly empty: readonly TimeInterval[]; readonly withChildren: readonly TimeInterval[] } {
  const records = aggregateRecordIntervals(index, aggId);
  const withChildren = childPresenceIntervals(index, aggId, records);
  return { records, empty: subtractIntervals(records, withChildren, index.calendar), withChildren };
}

/** 自分の系列 `series` で、`featureId` が集約地物として居る区間（隣り合う区間はつなぐ）。 */
function aggregateIntervalsOf(series: AnchorSeries, featureId: FeatureId, calendar: Calendar): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  series.entries.forEach((entry, i) => {
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate)) return;
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    out.push({ start: entry.start, end });
  });
  return mergeIntervals(out, calendar);
}

/**
 * 存続期間の編集で、集約地物 `featureId` の歴史の錨が、編集の前には集約地物として居なかった年（末端地物の期間・
 * 居なかった年）へ広がり、そこに下位領域が 1 件も居ない区間（B74 の直し残し 6-d）。`before` は編集の前の記録、
 * `after` は延ばした期間を末端地物にした（B74 の段の）後の記録。
 *
 * 居る区間が増えた分（`gained`）は B74 の段が末端地物にするか断るので、ここに残るのは、同じ地物が末端地物として居た
 * 年へ集約地物の歴史の錨が広がった形（開始年を末端地物の期間へ前へ動かす・末端地物の歴史の錨を消す・その開始年を
 * 後ろへ動かす・集約地物の歴史の錨を末端地物の歴史の錨より後ろへ動かす）と、集約地物の歴史の錨を末端地物の歴史の錨
 * より前へ動かして、下位領域の居る年が無くなった形（B74 の段は、下位領域が一度も居ない集約地物を対象にしない）。
 * 所有者の答え（2026-12-10）では、下位領域の居ない年は末端地物であり、下位領域ができた年から集約地物なので、
 * 編集の結果をそのまま確定すると、末端地物として居た年が下位領域の無い集約地物の記録になり、その年に存在しなくなる
 * （地物が黙って消える）。書かれた一覧の下位領域がその年に居ない食い違い（`child-parent-mismatch`）も残る。
 *
 * 編集の前に下位領域を一度も持たない集約地物は対象にしない（`emptyAggregateIntervals` と同じく、そもそも直す元の形が無い）。
 */
function aggregateWidenedWithoutChildren(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const ownBefore = before.find((h) => h.featureId === featureId);
  const ownAfter = after.find((h) => h.featureId === featureId);
  if (ownBefore === undefined || ownAfter === undefined) return [];
  if (childPresenceSplit(existenceIndexOf(before, calendar), featureId).withChildren.length === 0) return [];
  const widened = subtractIntervals(
    aggregateIntervalsOf(ownAfter.series, featureId, calendar),
    aggregateIntervalsOf(ownBefore.series, featureId, calendar),
    calendar,
  );
  if (widened.length === 0) return [];
  return intersectIntervals(widened, childPresenceSplit(existenceIndexOf(after, calendar), featureId).empty, calendar);
}

/**
 * **編集で後ろ側が空になった集約地物**（増分 7 の手直し 3 回目 1-1・4 回目 #1 / 締め C）: 途切れずに続く
 * 記録ごとに、その続きの終わりまで子が 0 件の後ろ側 [Y, 続きの終わり) を返す。ただし **編集の前
 * （`before`）にはその区間のどこかに子が居た**ときだけ（＝この編集で空になったときだけ）。
 *
 * - 後ろ側の前に子が居る続き → Y から終わる（手直し 3 回目の形）。
 * - 続き全体が空になった（作った年のうちに子を全部終わらせた・連邦入りの錨を全部消した・1 人だけの
 *   連邦の子をその前の年で終わらせた）→ 続きごと無くなる。所属変更で下位領域を全て失った集約地物が
 *   「この年から自動で消える」のと同じ扱い（4 回目 #1。手直し 3 回目は編集の **後** の状態で
 *   「最初から子が居ない」と判定していたので、殻が残り、開き直すと除外しか選べなかった）。
 * - 編集の前から空だった区間（関係の無い編集・最初から子が居ない集約地物）には触らない（4 回目 #4）。
 * - 途中だけ空の続きは返さない（後ろ側に子が居る）。
 * - `before` が null なら編集の前を見ず、子の居た続きの後ろ側が空なら返す（この確定で新しく作った
 *   上位領域。編集の前には居ないので、前の状態では決められない。B160）。
 */
export function tailEmptyCuts(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  calendar: Calendar,
  before: readonly FeatureHistory[] | null,
): readonly TimeInterval[] {
  const hadChildren = before === null ? null : childPresenceSplit(existenceIndexOf(before, calendar), aggId).withChildren;
  const { records, empty } = childPresenceSplit(existenceIndexOf(histories, calendar), aggId);
  const out: TimeInterval[] = [];
  for (const run of records) {
    const tail = empty.find((iv) => iv.end === null || run.end === null
      ? iv.end === run.end
      : compare(iv.end, run.end, calendar) === 0);
    if (tail === undefined) continue;
    // 続き全体が空（子が 1 度も居ない）なら、編集の前を見ない呼び方（`before === null`）でも触らない。
    if (hadChildren === null ? compare(tail.start, run.start, calendar) === 0 : intersectIntervals([tail], hadChildren, calendar).length === 0) {
      continue;
    }
    out.push(tail);
  }
  return out;
}

/**
 * {@link tailEmptyCuts} の `cuts` が集約地物 `aggId` の記録を丸ごと切り、しかもその記録を直轄領の記録がまだ指しているなら、
 * 編集の前から下位領域の居なかった部分を切らずに残す（B374）。上位領域の記録が 1 件も無くなると直轄領の印と参照が外れ、
 * 上位領域と一緒に存在していなかった直轄領が、ふつうの面として現れるため。残った記録は `dropVacatedAggregates` も残す。
 */
function sparingDomainShell(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  cuts: readonly TimeInterval[],
  calendar: Calendar,
  before: readonly FeatureHistory[],
): readonly TimeInterval[] {
  if (cuts.length === 0) return cuts;
  const { records } = childPresenceSplit(existenceIndexOf(histories, calendar), aggId);
  if (subtractIntervals(records, cuts, calendar).length > 0) return cuts;
  const pointed = histories.some((h) => h.series.entries.some((e) => e.anchor.snapshot.features.some((f) =>
    isDirectDomainLeaf(f) && f.parentId === aggId)));
  if (!pointed) return cuts;
  const { withChildren } = childPresenceSplit(existenceIndexOf(before, calendar), aggId);
  return intersectIntervals(cuts, withChildren, calendar);
}

/**
 * 集約地物 `aggId` に子が 1 件も居ない区間（存続期間の編集が延ばした期間を末端地物にする B74 と、合体の結果地物の
 * 途中の区間を切る仮決定 35 の材料）。**一度も子を持たない集約地物**（どの続きにも子が居ない）は空を返す ―― その
 * 区間を無くすと地物ごと消えるので、対象にしない（締め C）。
 */
export function emptyAggregateIntervals(
  histories: readonly FeatureHistory[],
  aggId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const split = childPresenceSplit(existenceIndexOf(histories, calendar), aggId);
  return split.withChildren.length > 0 ? split.empty : [];
}

/** 編集の前には下位領域が居て、編集の後には下位領域の無い集約地物の記録が残る区間。 */
export function newlyEmptyAggregateIntervals(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  aggId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const { withChildren } = childPresenceSplit(existenceIndexOf(before, calendar), aggId);
  const { empty } = childPresenceSplit(existenceIndexOf(after, calendar), aggId);
  return intersectIntervals(withChildren, empty, calendar);
}

/** 終わらせる操作の連鎖で、別の集約地物がその年から終わったもの（1-1）。 */
export interface CascadedEnd {
  readonly featureId: FeatureId;
  readonly at: TimePoint;
  /** その地物の記録が全部無くなった（どの年にも子が居なくなった）か。 */
  readonly whole: boolean;
  /**
   * どの年にも存在しなくなったか。`whole` が偽でこれが真なのは、直轄領の記録に指されているなど、落とすとほかの地物に
   * 影響が出るので記録を残した形（{@link settleVacatedAggregates}）。
   */
  readonly existsNowhere: boolean;
  /**
   * 下位領域が戻るので、居なくなった後に再び現れる年（途中の年だけ居なくなる形。F4）。後ろ側が全部切れるなら null。
   */
  readonly returnsAt: TimePoint | null;
  /** 再び現れるときに、形を持つ末端地物として現れるか（集約地物が末端地物に戻る年。F4 の審査）。 */
  readonly returnsAsLeaf: boolean;
}

/**
 * `id`（自分の系列を持つ）が、`parentId` を親にする **印のある分け残し**（末端）として居る区間（古い順・重ならない）。
 * 空なら、どの年にも `parentId` の分け残しではない。
 */
export function directDomainIntervalsOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = histories.find((h) => h.featureId === id);
  return own === undefined ? [] : directDomainIntervalsIn(own.series, id, parentId, calendar);
}

/** {@link directDomainIntervalsOf} の、`id` 自身の系列 `series` を渡す形。 */
function directDomainIntervalsIn(
  series: AnchorSeries,
  id: FeatureId,
  parentId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const out: TimeInterval[] = [];
  series.entries.forEach((entry, i) => {
    const marked = entry.anchor.snapshot.features.some(
      (f) => f.id === id && isDirectDomainLeaf(f) && f.parentId === parentId,
    );
    if (!marked) return;
    const end = effectiveEnd(series.entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) return;
    out.push({ start: entry.start, end });
  });
  return mergeIntervals(out, calendar);
}

/**
 * 直轄領 `featureId`（自分の系列を持つ）の記録のうち、`intervals` の中にあるものを、直轄領の印と所属を外したふつうの
 * 最上位の地物にする（区間の境目で歴史の錨を割り、区間の外は書かれたまま）。変わらなければ `histories` を返す。純粋。
 */
export function releaseDirectDomainWithin(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const index = histories.findIndex((h) => h.featureId === featureId);
  const history = index >= 0 ? histories[index] : undefined;
  if (history === undefined || intervals.length === 0) return histories;
  const markedHere = (entry: AnchorEntry): boolean =>
    entry.anchor.snapshot.features.some((f) => f.id === featureId && isDirectDomainLeaf(f));
  const series = splitSeriesAtTimes(history.series, featureId, boundariesOf(intervals), calendar, markedHere);
  let changed = false;
  const entries = series.entries.map((entry) => {
    if (!insideAny(entry.start, intervals, calendar) || !markedHere(entry)) return entry;
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(
        entry.anchor.snapshot.features.map((f) => (f.id === featureId ? withVanishedParentDetached(f) : f)),
        entry.anchor.snapshot.vertices,
      ),
    );
  });
  if (!changed) return histories;
  return histories.map((h, i) => (i === index ? { featureId, series: normalizeSeries(entries, calendar) } : h));
}

/**
 * 上位領域 `parentId` の直轄領の記録が、直轄領として・解散の年の地物として存在すると読まれる年
 * （`hierarchy/existence.ts` の決まり 3 の (a)・(c)）。
 */
function directDomainYearsOf(index: ExistenceIndex, parentId: FeatureId): readonly TimeInterval[] {
  return mergeIntervals(
    [...aggregateRecordIntervals(index, parentId), ...dissolvedIntervalsOf(index, parentId)],
    index.calendar,
  );
}

/**
 * 直轄領 `featureId` の記録があるのに存在しない区間を、指している上位領域ごとに返す（決まり 3 の (d)。上位領域がまだ
 * 始まっていない年など）。上位領域が 1 枚の面として居る年は入れない: その年へ直轄領だけが入る形は作り替え
 * （`leaf-parent-settle.ts`）が扱うので、所属を外して通してはいけない。
 */
function directDomainAbsences(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): ReadonlyMap<FeatureId, readonly TimeInterval[]> {
  const out = new Map<FeatureId, readonly TimeInterval[]>();
  const index = existenceIndexOf(histories, calendar);
  for (const { directDomainOf } of index.spansOf.get(featureId) ?? []) {
    if (directDomainOf === undefined || out.has(directDomainOf)) continue;
    const absent = subtractIntervals(
      directDomainReading(index, featureId, directDomainOf).absent, existenceIntervals(index, directDomainOf), calendar,
    );
    if (absent.length > 0) out.set(directDomainOf, absent);
  }
  return out;
}

/**
 * 地物 `featureId` の記録がある区間（{@link featurePresence}）から、直轄領の記録はあるが存在しない年を除いた区間。
 * 集約地物は、下位領域の居ない年も記録があれば数える。
 */
export function livePresence(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const recorded = featurePresence(histories, featureId, calendar);
  const { absent } = directDomainReading(existenceIndexOf(histories, calendar), featureId);
  return absent.length === 0 ? recorded : subtractIntervals(recorded, absent, calendar);
}

/**
 * 直轄領の系列を `before` から `after` へ編集したとき、記録はあるが存在しない区間 `absences`（編集の後。上位領域ごと）の
 * うち、ふつうの地物として存在させる区間。編集と関係の無い年と、触っていない歴史の錨だけが覆う年は、存在しないまま残す
 * （所有者の原則 2026-12-24）。
 * - 開始年を区間の途中へ動かした: 動かした先の年から、区間の終わりまで（その年から途切れずに居させる）。
 * - 終了年を区間の途中に打った: 区間の始まりから、その年まで（その年まで途切れずに居させる）。終わりを、存在する年より
 *   前に打つ編集は断る。
 * - 終了年を外した: その歴史の錨が覆う年の全部。
 * - ほか（隣の歴史の錨を動かした・消したために広がった年など）: 編集で新しくその状態になった年だけ。
 * `absentBefore` は編集の前に存在しなかった区間の全部。純粋。
 */
function releasedByOwnEdit(
  before: AnchorSeries,
  after: AnchorSeries,
  absences: ReadonlyMap<FeatureId, readonly TimeInterval[]>,
  absentBefore: readonly TimeInterval[],
  calendar: Calendar,
): { readonly ok: true; readonly intervals: readonly TimeInterval[] } | { readonly ok: false; readonly reason: RejectReason } {
  const gaps = mergeIntervals([...absences.values()].flat(), calendar);
  const present = mergeIntervals(subtractIntervals(presenceOf(after, calendar), gaps, calendar), calendar);
  const intervals: TimeInterval[] = [];
  let cutShort = false;
  for (const gap of gaps) {
    intervals.push(...subtractIntervals([gap], absentBefore, calendar));
    after.entries.forEach(({ anchor, start, end }, j) => {
      const i = before.entries.findIndex((b) => b.anchor.id === anchor.id);
      const was = before.entries[i];
      if (was === undefined) return;
      const own = { start, end: effectiveEnd(after.entries, j, calendar) };
      if (compare(was.start, start, calendar) !== 0 && insideAny(start, [gap], calendar)) intervals.push({ start, end: gap.end });
      if (was.end !== null && end === null) intervals.push(...intersectIntervals([own], [gap], calendar));
      const endsInside = end !== null && compare(gap.start, end, calendar) < 0 &&
        (gap.end === null || compare(end, gap.end, calendar) <= 0);
      const endedAt = effectiveEnd(before.entries, i, calendar);
      if (!endsInside || (endedAt !== null && compare(endedAt, end, calendar) === 0)) return;
      if (!present.some((iv) => iv.end !== null && compare(iv.end, gap.start, calendar) === 0)) cutShort = true;
      intervals.push({ start: gap.start, end });
    });
  }
  if (cutShort) return { ok: false, reason: { code: 'endNotAfterStart' } };
  return { ok: true, intervals: mergeIntervals(intervals, calendar) };
}

/**
 * 直轄領の系列を `before` から `after` へ編集したとき、どの年にも存在していなかった歴史の錨が、ほかの歴史の錨の開始を
 * 動かした・削除したために新しく効くようになった区間。残すと、直轄領の開始を新しい年へ動かしても、見えていなかった
 * 古い形で元の年から居続ける。その歴史の錨自身を編集した分は数えない。存在していたかは、歴史の錨ごとに、それが指す
 * 上位領域の年 `yearsOf` で見る。純粋。
 */
function surfacedDormantIntervals(
  before: AnchorSeries,
  after: AnchorSeries,
  featureId: FeatureId,
  yearsOf: (parentId: FeatureId) => readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const othersEdited = (id: AnchorId): boolean =>
    before.entries.some((b) => {
      if (b.anchor.id === id) return false;
      const now = after.entries.find((a) => a.anchor.id === b.anchor.id);
      return now === undefined || compare(now.start, b.start, calendar) !== 0;
    });
  return before.entries.flatMap((was, i) => {
    const self = was.anchor.snapshot.features.find((f) => f.id === featureId);
    if (self?.parentId === undefined || !isDirectDomainLeaf(self) || !othersEdited(was.anchor.id)) return [];
    const wasSpan = { start: was.start, end: effectiveEnd(before.entries, i, calendar) };
    if (intersectIntervals([wasSpan], yearsOf(self.parentId), calendar).length > 0) return [];
    const j = after.entries.findIndex((a) => a.anchor.id === was.anchor.id);
    const now = after.entries[j];
    if (now === undefined || compare(now.start, was.start, calendar) !== 0) return [];
    return subtractIntervals([{ start: now.start, end: effectiveEnd(after.entries, j, calendar) }], [wasSpan], calendar);
  });
}

/** 呼び手が選んだ区間を切り、持ち主が残らない系列は落とす。 */
export function cutOwnedSeries(
  series: AnchorSeries, id: FeatureId, cuts: readonly TimeInterval[], calendar: Calendar,
): AnchorSeries | undefined {
  const cut = cutSeries(series, id, cuts, calendar);
  return seriesCarriesOwner(cut, id) ? cut : undefined;
}

/**
 * 直轄領 `id`（自分の系列を持つ）の、`parentId` の直轄領として居る記録を、`intervals` の中だけ切る（その区間だけ
 * 直轄領を無くす。区間の外と、別の上位領域の下・最上位に居た記録は触らない）。持ち主の載る錨が残らなければ
 * 歴史ごと落とす。合体（結合）で消える地物と結果地物の直轄領（`editing/apply-merge-proposal.ts`）が通る。切るものが
 * 無ければ `histories` をそのまま返す。純粋。
 */
export function cutDirectDomainWithin(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  const cuts = intersectIntervals(intervals, directDomainIntervalsOf(histories, id, parentId, calendar), calendar);
  if (cuts.length === 0) return histories;
  const i = histories.findIndex((h) => h.featureId === id);
  const h = i >= 0 ? histories[i] : undefined;
  if (h === undefined) return histories;
  const cut = cutOwnedSeries(h.series, id, cuts, calendar);
  return cut === undefined
    ? histories.filter((_, k) => k !== i)
    : histories.map((x, k) => (k === i ? { featureId: id, series: cut } : x));
}

/**
 * 上位領域 `parentId` の直轄領（自分の系列を持ち、どれかの年に `parentId` を指す印のある末端地物）を全部探し、それぞれを
 * `intervals` の中だけ切る（{@link cutDirectDomainWithin}）。合体（結合）で消える地物の、居なくなる区間の直轄領を一緒に
 * 無くす（`editing/apply-merge-proposal.ts` の手順 2c。B345）。純粋。
 */
export function cutDirectDomainsOf(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const { featureId: id } of histories) if (id !== parentId) out = cutDirectDomainWithin(out, id, parentId, intervals, calendar);
  return out;
}

/**
 * 上位領域 `parentId` の集約地物の記録が `before` の終わりより後ろへ延びたとき、その終わりの年で一緒に終わっていた直轄領の
 * 記録を、延びた先（直轄領に後の記録があれば、その手前）まで続ける。既に終わっている国の中に描いてできた直轄領は、国の
 * 終わりの年で終わるので、国の終わりを延ばしたときに土地が欠けないようにする。利用者が直轄領を同じ年に終わらせていた形とは
 * 記録で見分けられないので、その形も続く（所有者の裁定 2026-12-22 の復活裁定 3。押す前の確認が言う）。純粋。
 */
function continueDirectDomainsWithParent(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  before: AnchorSeries,
  after: AnchorSeries,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const recorded = featurePresence([{ featureId: parentId, series: before }], parentId, calendar);
  const longer = aggregateIntervalsOf(after, parentId, calendar);
  const continued = aggregateIntervalsOf(before, parentId, calendar).flatMap(({ end }) =>
    end === null
      ? []
      : subtractIntervals(intersectIntervals(longer, [{ start: end, end: null }], calendar), recorded, calendar)
        .filter((iv) => compare(iv.start, end, calendar) === 0));
  if (continued.length === 0) return histories;
  return histories.map((h) => {
    let changed = false;
    const entries = h.series.entries.map((entry, i) => {
      const { end } = entry;
      const on = end === null ? undefined : continued.find((iv) => compare(iv.start, end, calendar) === 0);
      if (on === undefined || end === null || !entry.anchor.snapshot.features.some(
        (f) => f.id === h.featureId && f.parentId === parentId && isDirectDomainLeaf(f))) return entry;
      const next = h.series.entries[i + 1]?.start ?? null;
      if (next !== null && compare(next, end, calendar) <= 0) return entry;
      changed = true;
      const reachesNext = next !== null && (on.end === null || compare(next, on.end, calendar) <= 0);
      return createAnchorEntry(entry.anchor, entry.start, reachesNext ? null : on.end);
    });
    return changed ? { featureId: h.featureId, series: { entries } } : h;
  });
}

/**
 * 上位領域 `parentId` の直轄領の記録のうち、確定の前の記録 `before` で直轄領が存在しなかった年の分（上位領域がまだ
 * 始まっていない年など。解散の年は存在するので入らない）を切る。上位領域がどの年からも消えるときと、直轄領が別の所へ
 * 移るときに、存在しなかった年へふつうの面として現れないようにする。どの年にも存在しなかった直轄領は触らない（切ると
 * 地物ごと無くなる）。`only` を渡すと、その直轄領だけを切る。純粋。
 */
export function cutDormantDirectDomainRecords(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
  only?: FeatureId,
): readonly FeatureHistory[] {
  const live = directDomainYearsOf(existenceIndexOf(before, calendar), parentId);
  let out = after;
  for (const { featureId: id } of after) {
    if (id === parentId || (only !== undefined && id !== only)) continue;
    const marked = directDomainIntervalsOf(out, id, parentId, calendar);
    const dormant = subtractIntervals(marked, live, calendar);
    // 居た年の記録が、先にほかの上位領域へ付け替わっていることがあるので、前の記録でも見る。
    const existsElsewhere = (): boolean =>
      intersectIntervals(marked, live, calendar).length > 0 ||
      subtractIntervals(featurePresence(out, id, calendar), dormant, calendar).length > 0 ||
      existenceIntervals(existenceIndexOf(before, calendar), id).length > 0;
    if (dormant.length > 0 && existsElsewhere()) out = cutDirectDomainWithin(out, id, parentId, dormant, calendar);
  }
  return out;
}

/**
 * `at` に直轄領である地物 `ids` の、存在しなかった年の記録（{@link cutDormantDirectDomainRecords}）を切る。
 * 所属変更と合体（結合）で直轄領がほかの上位領域の下へ移る・消える前に通し、存在しなかった年へ面として現れないようにする。純粋。
 */
export function cutDormantRecordsOfMoved(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return ids.reduce((state, id) => {
    const own = state.find((h) => h.featureId === id);
    const r = own === undefined ? undefined : resolveAt(own.series, at, calendar);
    const self = r?.kind === 'present' ? r.entry.anchor.snapshot.features.find((f) => f.id === id) : undefined;
    if (self?.parentId === undefined || !isDirectDomainLeaf(self)) return state;
    return cutDormantDirectDomainRecords(state, state, self.parentId, calendar, id);
  }, histories);
}

/**
 * 上位領域 `parentId` の記録が丸ごと無くなるとき、その直轄領の記録を一緒に落とす。確定の前の記録 `before` で解散の年
 * だった分は、ふつうの地物として存在していたので残す（印は参照の掃除 `scrubReferencesToVanished` が外す）。純粋。
 */
function dropDirectDomainRecordsOf(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const dissolved = dissolvedIntervalsOf(existenceIndexOf(before, calendar), parentId);
  return histories.flatMap((h) => {
    const cuts = subtractIntervals(directDomainIntervalsIn(h.series, h.featureId, parentId, calendar), dissolved, calendar);
    if (cuts.length === 0) return [h];
    const series = cutOwnedSeries(h.series, h.featureId, cuts, calendar);
    return series === undefined ? [] : [{ featureId: h.featureId, series }];
  });
}

/** 終わりを外す・後ろへ延ばした期間で、元の上位領域の下へ戻る下位領域（5 回目の 1-1。B191 段階 4）。 */
export interface RestoredChild {
  readonly featureId: FeatureId;
  /** 戻した最初の年（延ばした期間の始まり）。 */
  readonly from: TimePoint;
  /** 延ばした期間のうち、この地物の下に戻る区間（指したまま戻る分と、旧記録で書き戻した分）。延ばす前から所属していた区間は含まない。 */
  readonly intervals: readonly TimeInterval[];
}

/** B427: 確定後に、実際に元の所属へ戻った最初の時点を知らせる。 */
export function visibleRestoredChildren(
  histories: readonly FeatureHistory[],
  parentId: FeatureId,
  restored: readonly RestoredChild[],
  calendar: Calendar,
): readonly { readonly featureId: FeatureId; readonly from: TimePoint }[] {
  if (restored.length === 0) return [];
  const index = existenceIndexOf(histories, calendar);
  const parentPeriods = existenceIntervals(index, parentId);
  const byChild = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, interval } of existingChildIntervals(index, parentId)) {
    const spans = byChild.get(childId);
    if (spans === undefined) byChild.set(childId, [interval]);
    else spans.push(interval);
  }
  return restored.flatMap(({ featureId, intervals }) => {
    const linked = intersectIntervals(intervals, byChild.get(featureId) ?? [], calendar);
    const from = intersectIntervals(linked, parentPeriods, calendar)[0]?.start;
    return from === undefined ? [] : [{ featureId, from }];
  });
}

/** {@link editFeatureInterval} の結果。 */
export type FeatureIntervalEditResult =
  | {
      readonly ok: true;
      readonly histories: readonly FeatureHistory[];
      /**
       * 土地の受け渡し（国へ返す・直轄領から引く。Q2-12b）と作り替え（Q2-12a）が記録を書き換えた地物。編集した地物の上位領域と
       * その直轄領で、作られた・消えた直轄領も入る。下位領域の一覧を揃えただけの上位領域は入らない。
       */
      readonly landRewritten: readonly FeatureId[];
      /** 居なくなる区間でこの地物を指している直接の子（記録は指したまま、その区間では最上位と読まれる。B191 段階 4）。 */
      readonly promoted: readonly FeatureId[];
      /** 居なくなる区間（編集の前は居て後は居ない）。空なら何も失われない。 */
      readonly lost: readonly TimeInterval[];
      /** 後ろ側の子が 0 件になったので、その年から終わった集約地物（1-1）。 */
      readonly cascaded: readonly CascadedEnd[];
      /** 終わりを外す・後ろへ延ばした期間で、元の所属へ戻る直接の子（5 回目の 1-1。B191 段階 4）。 */
      readonly restored: readonly RestoredChild[];
      /**
       * 編集した集約地物の、延ばした期間のうち下位領域の居ない区間を末端地物にしたもの（B74。古い順）。開始年を前へ
       * 動かした期間は区間の終わりの年の形（`source` が `following`）、終わりを外す・後ろへ延ばした期間は下位領域を
       * 戻した後に残る区間を直前の年の形（`preceding`）で写す。空の記録が指していて作り替えで集約地物＋直轄領に
       * 戻った分は含まない（処理後の記録で末端地物のままの区間だけ。B428）。
       */
      readonly leafPeriods: readonly LeafPeriod[];
    }
  /** `reason === null` は「自分の系列が無い」（呼び手が錨の id を添えて断る）。 */
  | { readonly ok: false; readonly reason: RejectReason | null };

/**
 * 存続期間の編集で、集約地物 `featureId` 自身の **効く下位領域の一覧が入れ替わった区間**（B255）。`seriesBefore`・`seriesAfter` は
 * 編集の前後の自分の系列。編集の前も後も集約地物として居る年のうち、その年に効く歴史の錨が入れ替わって一覧の中身が
 * 変わった年を返す（錨を消して 1 つ前の錨が延びた分・開始年を後ろへ動かした錨が覆うようになった分）。入れ替わった一覧は
 * 別の年に書かれた写しなので、その年の実際の所属と合うとは限らない。
 *
 * 一覧が入れ替わっていない年・編集で新しく居るようになった年（開始年を前へ動かした分は B74、終わりを延ばした分は
 * `coreEdit` の「元の所属へ戻す」段が扱う）・前後のどちらかが末端地物の年（B252）は返さない（教訓 5.89: 意図した
 * 区間の外を触らない。全部の年で揃えると、B74 の形で聞く行が変わることを探針で確かめた）。
 */
function ownListReplacedIntervals(
  seriesBefore: AnchorSeries,
  seriesAfter: AnchorSeries,
  featureId: FeatureId,
  calendar: Calendar,
): readonly TimeInterval[] {
  const listAt = (series: AnchorSeries, t: TimePoint): readonly FeatureId[] | undefined => {
    const r = resolveAt(series, t, calendar);
    if (r.kind !== 'present') return undefined;
    const self = r.entry.anchor.snapshot.features.find((f) => f.id === featureId);
    return self?.kind === FEATURE_KIND.Aggregate ? self.childIds : undefined;
  };
  const boundaries: TimePoint[] = [];
  for (const series of [seriesBefore, seriesAfter]) {
    for (const entry of series.entries) {
      boundaries.push(entry.start);
      if (entry.end !== null) boundaries.push(entry.end);
    }
  }
  boundaries.sort((a, b) => compare(a, b, calendar));
  const kept = intersectIntervals(presenceOf(seriesBefore, calendar), presenceOf(seriesAfter, calendar), calendar);
  const replaced: TimeInterval[] = [];
  for (const interval of kept) {
    const times: TimePoint[] = [interval.start];
    for (const t of boundaries) {
      if (compare(t, times[times.length - 1]!, calendar) <= 0 || !endsBefore(t, interval.end, calendar)) continue;
      times.push(t);
    }
    times.forEach((t, k) => {
      const was = listAt(seriesBefore, t);
      const now = listAt(seriesAfter, t);
      if (was === undefined || now === undefined || sameIdSet(was, now)) return;
      replaced.push({ start: t, end: times[k + 1] ?? interval.end });
    });
  }
  return mergeIntervals(replaced, calendar);
}

/** 終了年を書き入れた・書き換えた・消した歴史の錨 1 本。 */
interface EndEdit {
  /** その歴史の錨の始まり（編集で動かない）。 */
  readonly start: TimePoint;
  /** 編集の前に、その歴史の錨が覆っていた年の終わり（null は「ずっと先まで」）。 */
  readonly previousEnd: TimePoint | null;
  /** 編集の後に覆う年の終わり。 */
  readonly end: TimePoint | null;
  /** 編集の前に、終了年が書かれていたか。 */
  readonly hadWrittenEnd: boolean;
}

/**
 * 編集の前後の自分の系列 `was`・`now` から、終わりだけが変わった歴史の錨を拾う（{@link EndEdit}）。開始年を動かす編集と
 * 歴史の錨を消す編集は、隣の歴史の錨の終わりが変わっても拾わない。
 */
function endEditsOf(was: AnchorSeries, now: AnchorSeries, featureId: FeatureId, calendar: Calendar): readonly EndEdit[] {
  const out: EndEdit[] = [];
  const previous = new Map(was.entries.map((entry, i) => [entry.anchor.id, { entry, end: effectiveEnd(was.entries, i, calendar) }] as const));
  const sameStart = (entry: AnchorEntry): boolean => {
    const old = previous.get(entry.anchor.id)?.entry;
    return old !== undefined && compare(old.start, entry.start, calendar) === 0;
  };
  if (was.entries.length === now.entries.length && now.entries.every(sameStart)) {
    now.entries.forEach((entry, i) => {
      const old = previous.get(entry.anchor.id)!;
      const same = old.entry.end === null || entry.end === null
        ? old.entry.end === entry.end
        : compare(old.entry.end, entry.end, calendar) === 0;
      if (same) return;
      out.push({ start: entry.start, previousEnd: old.end, end: effectiveEnd(now.entries, i, calendar), hadWrittenEnd: old.entry.end !== null });
    });
  }
  // 延ばした錨を元の終わりで割って後ろ側の所属だけを書き換えた形（復活裁定 4）も、終わりを延ばした編集として数える。
  // 割らなければ下位領域の戻しが効かなくなる。見分けは {@link isSplitContinuation}（後の記録の開始を前へ動かした形とは
  // 中身で分ける）。
  if (now.entries.length === was.entries.length + 1) {
    now.entries.forEach((entry, i) => {
      if (previous.has(entry.anchor.id)) return;
      const old = was.entries.find((e) => e.end !== null && compare(e.end, entry.start, calendar) === 0);
      if (old === undefined || old.end === null) return;
      const head = now.entries.find((e) => e.anchor.id === old.anchor.id);
      if (head === undefined || compare(head.start, old.start, calendar) !== 0) return;
      if (!isSplitContinuation(old, entry, featureId)) return;
      out.push({ start: old.start, previousEnd: old.end, end: effectiveEnd(now.entries, i, calendar), hadWrittenEnd: true });
    });
  }
  return out;
}

/**
 * 終了年の編集 `edits` の後にその歴史の錨が覆う年のうち、編集の前（`before`）にその地物が最後に存在した年より後の年
 * （B74。所有者の答え 2026-12-11: 下位領域が全部終わった後も続けたいときは、終了年に年を書き入れる）。
 *
 * - 「最後に存在した年」は、編集した歴史の錨から途切れずに続く記録の終わりまでで見る。時間的飛び地の後にまた存在する
 *   地物でも、飛び地の手前の終わりを延ばした分を数える。その終わりまでに一度も存在しなければ、延ばした分だけを数える。
 * - 最後に存在した年から編集した歴史の錨までのあいだの歴史の錨（下位領域が出入りした年にできたものなど）も、記録が
 *   続いている限り入れる。
 * - 途中の年だけ下位領域の居ない区間（その後にまた存在する）は入らない。
 */
function yearsPastLastExistence(
  before: readonly FeatureHistory[],
  featureId: FeatureId,
  edits: readonly EndEdit[],
  calendar: Calendar,
): readonly TimeInterval[] {
  const own = before.find((h) => h.featureId === featureId);
  if (own === undefined || edits.length === 0) return [];
  const existed = existenceIntervals(existenceIndexOf(before, calendar), featureId);
  const covered = presenceOf(own.series, calendar);
  return edits.flatMap(({ start, previousEnd, end }): TimeInterval[] => {
    const run = covered.find((iv) => insideAny(start, [iv], calendar));
    if (run === undefined) return [];
    const last = existed.filter((iv) => endsBefore(iv.start, run.end, calendar)).at(-1);
    const from = last === undefined ? previousEnd : last.end;
    if (from === null) return [];
    const begin = compare(run.start, from, calendar) > 0 ? run.start : from;
    return endsBefore(begin, end, calendar) ? [{ start: begin, end }] : [];
  });
}

interface CoreEdit {
  readonly histories: readonly FeatureHistory[];
  readonly promoted: readonly FeatureId[];
  readonly lost: readonly TimeInterval[];
  /** 子の並びを揃えた集約地物。 */
  readonly touchedParents: ReadonlySet<FeatureId>;
  /** 終わりを外す・後ろへ延ばした期間で元の所属へ戻る直接の子（5 回目の 1-1。B191 段階 4）。 */
  readonly restored: readonly RestoredChild[];
  /** 終了年を書き入れた・書き換えた・消した歴史の錨。 */
  readonly endEdits: readonly EndEdit[];
  /** 前の記録の終わりに続けて延ばした期間（終わりを外した・後ろへ延ばした分。開始を前へ動かした分は入らない）。 */
  readonly extended: readonly TimeInterval[];
  /**
   * 編集で新しく居るようになった区間（編集の前は居なくて後は居る。`extended` と、開始を前へ動かした分など）。`lost` と同じく
   * **歴史の錨が年を覆う区間**の差で数える。形を無くした年の記録（地物の載っていない錨）が覆う年は、前後とも「居る」側に
   * 入るので、その記録が縮んで地物が再び載る年はここに入らない（`coreEdit` が `reloaded` として別に扱う。B355）。
   */
  readonly gained: readonly TimeInterval[];
}

type CoreResult =
  | { readonly ok: true; readonly value: CoreEdit }
  | { readonly ok: false; readonly reason: RejectReason | null };

/**
 * `tail` が `was` を割った後ろ側か（復活裁定 4: 終わりを延ばした期間の所属だけを後の記録へ
 * 早めるため、延ばした錨を元の終わりで割って後ろ側の所属を書き換える）。中身は、編集した
 * 地物自身の所属と直轄領・最上位の印を除いて同じでなければならない。後の記録の開始を前へ
 * 動かした形（中身が後の記録）とは、ここで見分ける。
 */
function isSplitContinuation(was: AnchorEntry, tail: AnchorEntry, featureId: FeatureId): boolean {
  const before = was.anchor.snapshot;
  const after = tail.anchor.snapshot;
  if (before.features.length !== after.features.length) return false;
  if (before.vertices !== after.vertices) {
    if (before.vertices.byId.size !== after.vertices.byId.size) return false;
    for (const [id, vertex] of before.vertices.byId) {
      if (after.vertices.byId.get(id) !== vertex) return false;
    }
  }
  const ignored = new Set(['parentId', 'topLevelByUser', 'directDomain', 'directDomainNamedByUser', 'directDomainColorByUser']);
  return after.features.every((f) => {
    const counterpart = before.features.find((g) => g.id === f.id);
    if (counterpart === undefined) return false;
    if (f.id !== featureId) return f === counterpart;
    const keys = new Set([...Object.keys(f), ...Object.keys(counterpart)]);
    return [...keys].every(
      (key) =>
        ignored.has(key) ||
        (f as unknown as Record<string, unknown>)[key] ===
          (counterpart as unknown as Record<string, unknown>)[key],
    );
  });
}

function coreEdit(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  op: (series: AnchorSeries) => SeriesResult,
  calendar: Calendar,
): CoreResult {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return { ok: false, reason: null };
  // **持ち主の載る錨が 1 本も残らない編集は、歴史ごと落とす**（H4・B270。`editing/ownerless-history.ts`）。形を無くした
  // 年や削除で中身の無くなった年の錨だけが残る形で、押す前の板は「どの年にも存在しなくなる」と言う。空の系列として
  // 扱えば、居なくなる区間が持ち主の居た年の全部になり、歴史を落とし、上位領域の下位領域の一覧も
  // 揃える。編集した地物自身にも、連鎖で区間を切る上位領域にも、同じこの 1 本が当たる。
  const yearsBefore = (parentId: FeatureId) => directDomainYearsOf(existenceIndexOf(histories, calendar), parentId);
  const carrying = (series: AnchorSeries): SeriesResult => {
    const result = op(series);
    if (!result.ok) return result;
    if (!seriesCarriesOwner(result.series, featureId)) return { ok: true, series: { entries: [] } };
    const surfaced = surfacedDormantIntervals(series, result.series, featureId, yearsBefore, calendar);
    return surfaced.length === 0 ? result : { ok: true, series: cutSeries(result.series, featureId, surfaced, calendar) };
  };
  const trial = carrying(own.series);
  if (!trial.ok) return { ok: false, reason: trial.reason };
  // 居なくなる区間は、錨が覆わなくなった区間のうち **編集の前に地物が載っていた** 部分だけ（B396）。
  // 中身の無い錨（形を無くした年）の覆う年は、もともと地物が居ない年なので、その錨を短くしても
  // 「居なくなる」年は増えない。錨の覆う区間だけで数えると、その年に上位領域を指す下位領域を
  // 最上位になる子に数え、直轄領まで切ってしまう（読む側では元から最上位と読む年。B191）。
  const loadedBefore = featurePresence(histories, featureId, calendar);
  const lost = intersectIntervals(
    subtractIntervals(presenceOf(own.series, calendar), presenceOf(trial.series, calendar), calendar),
    loadedBefore,
    calendar,
  );

  let base: readonly FeatureHistory[] = histories;
  const index = base.findIndex((h) => h.featureId === featureId);
  const history = index >= 0 ? base[index] : undefined;
  if (history === undefined) return { ok: false, reason: null };
  const run = carrying(history.series);
  if (!run.ok) return { ok: false, reason: run.reason };
  // 記録が全部無くなった（連鎖で集約地物の続きごと切った・持ち主の載る錨が残らない。上の `carrying`）
  // 系列は落とす（持ち主の居ない空の系列を残さない）。
  base =
    run.series.entries.length === 0
      ? base.filter((_, i) => i !== index)
      : base.map((h, i) => (i === index ? { featureId, series: run.series } : h));

  base = continueDirectDomainsWithParent(base, featureId, own.series, run.series, calendar);

  const children = directChildrenWithin(base, featureId, lost, calendar);
  // 直轄領の記録は、F が居なくなる区間でも切らず、書き換えもしない（`hierarchy/existence.ts` の決まり 3）。F が終わった
  // 後の年の直轄領は、読む側が印と所属の無いふつうの最上位の地物と読み、F が戻れば直轄領に戻る。
  const directDomains = children.filter((id) => directDomainIntervalsOf(base, id, featureId, calendar).length > 0);
  const loadedAfter = featurePresence(base, featureId, calendar);
  // 直轄領は「最上位になる下位領域」に数えない。下位領域の所属は指したまま残す（B191 段階 4）: 居なくなる区間では
  // 最上位と読まれ、F が戻れば所属も戻る。
  const promoted = children.filter((id) => !directDomains.includes(id));
  const parents = new Set<FeatureId>();

  // **終わりを外す・後ろへ延ばした期間では、下位領域が元の所属へ戻る**
  // （バグ狩り 2026-11-08-5 の 1-1。所有者の裁定 2026-11-08「終わらせる前の姿に戻る」）。延ばした区間
  // （前は居なくて後は居る）のうち、前の記録の終わりに続く区間だけが対象で、開始を前へ動かして増えた
  // 区間（B74。{@link editFeatureInterval} が末端地物にする）は触らない。
  // B191 段階 4 以後は終わらせるときに子の所属を外さないので、延ばした区間に居て生の所属が F を指す子
  // （直轄領を除く）は、書き換えなしにそのまま戻る。終わらせた年より後に加わって F を指す子も同じく戻る
  // ので、`restored`（知らせの材料）は延ばした錨の子の並び（`childIds`）ではなく、実際の所属で数える。
  // 子の並びは、段階 4 以前の旧記録（終わらせたときに所属を外す錨が書かれ、印なしで最上位になっている子）を
  // 書き戻す相手を見つけるために読む。別の上位領域の下に居る子（所属が本当に変わって
  // いる記録）と、利用者が所属変更で最上位にした子（印 `topLevelByUser` あり。B184 / 所有者の答え
  // 2026-11-08）は戻さず、子の並びから外す（下の揃え直し）。
  // 自分の系列を持たない子（揃えずに開いたファイルで、延ばした錨の写しにそのまま居る下位領域）は、書き戻す
  // `setParentWithin` が系列を見つけずに何もしない。
  // 延ばした区間は **同じ錨（id も開始も同じ）の明示の終わりが後ろへ動いた分**で求める（GPT の審査 2）。
  // 存在する区間の前後の差だけで見ると、後の錨の開始を前の記録の終わりまで前へ動かした形（増えた区間は
  // 前の終わりに接する）も拾ってしまい、開始を前へ動かしただけなのに子の所属を変えることになる。錨を消す
  // 編集（錨の数が減る）も対象にしない（消した錨の区間を 1 つ前の記録が埋めるのは、延ばすのとは別）。
  const gained = subtractIntervals(presenceOf(run.series, calendar), presenceOf(own.series, calendar), calendar);
  const endEdits = endEditsOf(own.series, run.series, featureId, calendar);
  const grown = endEdits.flatMap(({ previousEnd, end, hadWrittenEnd }): TimeInterval[] =>
    hadWrittenEnd && previousEnd !== null && endsBefore(previousEnd, end, calendar) ? [{ start: previousEnd, end }] : []);
  const extended = intersectIntervals(grown, gained, calendar);
  const restored: RestoredChild[] = [];
  if (extended.length > 0) {
    const trace = new Set<FeatureId>();
    run.series.entries.forEach((entry, i) => {
      if (!overlapsAny(entry.start, effectiveEnd(run.series.entries, i, calendar), extended, calendar)) return;
      const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
      if (self?.kind === FEATURE_KIND.Aggregate) for (const c of self.childIds) trace.add(c);
    });
    // 旧記録の互換: 印なし最上位の子だけ所属を書き戻す（段階 4 以後の記録では何も起きない）。
    const writtenBack = new Map<FeatureId, readonly TimeInterval[]>();
    for (const childId of trace) {
      const next = setParentWithin(base, childId, featureId, extended, calendar);
      if (next.from === null) continue;
      base = next.histories;
      writtenBack.set(childId, next.intervals);
    }
    // 戻る子を実際の所属で数える: 延ばした区間のうち F が実際に居る年に居て、生の所属が F を指す子
    // （直轄領を除く）。終わらせた年より後に加わった子は延ばした錨の子の並びに居ないので、並びではなく
    // 所属で数える。空の錨を延ばしただけの年（F が居ない年）は戻る年ではない。
    const returning = new Map<FeatureId, TimeInterval[]>();
    const addReturning = (childId: FeatureId, intervals: readonly TimeInterval[]): void => {
      if (intervals.length === 0) return;
      const list = returning.get(childId);
      if (list === undefined) returning.set(childId, [...intervals]);
      else list.push(...intervals);
    };
    const indexAfter = existenceIndexOf(base, calendar);
    const parentPresent = intersectIntervals(extended, existenceIntervals(indexAfter, featureId), calendar);
    for (const { childId, interval } of existingChildIntervals(indexAfter, featureId)) {
      if (childId === featureId) continue;
      addReturning(
        childId,
        subtractIntervals(
          intersectIntervals([interval], parentPresent, calendar),
          directDomainIntervalsOf(base, childId, featureId, calendar),
          calendar,
        ),
      );
    }
    for (const [childId, intervals] of writtenBack) {
      addReturning(childId, intersectIntervals(intervals, parentPresent, calendar));
    }
    // 並びは延ばした錨の子の並びの順を先にし、並びに居ない子（後に加わった子）は戻る年の順に後ろへ。
    const traceOrder = new Map([...trace].map((id, i) => [id, i] as const));
    for (const [childId, intervals] of returning) {
      const merged = mergeIntervals(intervals, calendar);
      restored.push({ featureId: childId, from: merged[0]!.start, intervals: merged });
    }
    restored.sort((a, b) => {
      const byTrace = (traceOrder.get(a.featureId) ?? trace.size) - (traceOrder.get(b.featureId) ?? trace.size);
      return byTrace !== 0 ? byTrace : compare(a.from, b.from, calendar);
    });
    // 延ばした錨の子の並びは終わらせる前のままなので、戻らなかった子（別の所へ移した子・居なくなった子）を
    // 外し、後に加わって戻る子を載せるために、自分の子の並びも揃える。並びが空でも、後に加わった子が
    // 居ることがあるので、延ばした区間があれば必ず揃える。
    parents.add(featureId);
  }

  // **錨の覆う区間は変わらず、F だけが集約地物として再び載る区間では、一覧を実際の所属に揃える**（B355。上の `unloaded` の
  // 対）。形を無くした年の記録（F の載っていない中身の無い錨）が縮む・消えると、集約地物の歴史の錨がその年を覆い直すが、
  // 錨としては前から覆われていた年なので `gained` に入らない。その間に別の所へ移った・居なくなった下位領域が、下で外れる。
  // 下位領域が 1 件も居ない区間へ集約地物の歴史の錨が広がる形は {@link editFeatureInterval} が断る。
  const reloaded = subtractIntervals(subtractIntervals(loadedAfter, loadedBefore, calendar), gained, calendar);
  const reloadedAsAggregate =
    reloaded.length === 0
      ? []
      : intersectIntervals(reloaded, aggregateIntervalsOf(run.series, featureId, calendar), calendar);

  // 編集した地物自身の所属も、親が居ない年のために外さない（B191 段階 4）: 開始年を親より前へ
  // 動かしても指したまま最上位と読まれ、歴史の錨は増えない。親が末端地物の年へ入る形は
  // 作り替え（`leaf-parent-settle.ts`）に任せる。
  // 直轄領も、上位領域が終わった後の年は書き換えずに読む側がふつうの最上位の地物と読む。例外は、上位領域がまだ
  // 始まっていない年など、直轄領が存在しないと読まれる年（決まり 3 の (d)）だけ: 指したままでは、開始年をその年へ
  // 動かしても地図に出てこない（編集が黙って効かない）。この編集で居させた区間だけ、所属と直轄領の印を外して、ふつうの
  // 最上位の地物として存在させる（所有者の答え 2026-12-23「ア」。要件定義書 §4.7 原則 7）。編集の前から存在しなかった、
  // 編集と関係の無い区間は触らない（存在しなかった年を後から出現させない）。
  const absences = directDomainAbsences(base, featureId, calendar);
  const absentBefore = mergeIntervals([...directDomainAbsences(histories, featureId, calendar).values()].flat(), calendar);
  const existed = (all: readonly FeatureHistory[]): boolean => livePresence(all, featureId, calendar).length > 0;
  if (absences.size > 0) {
    const released = releasedByOwnEdit(own.series, run.series, absences, absentBefore, calendar);
    if (!released.ok) return { ok: false, reason: released.reason };
    base = releaseDirectDomainWithin(base, featureId, released.intervals, calendar);
    // 存在する年の歴史の錨が 1 つも残らず、存在しない年の記録だけが残る（歴史の錨の削除）。
    if (existed(histories) && !existed(base)) return { ok: false, reason: { code: 'wouldBeEmpty' } };
    if (released.intervals.length > 0) for (const parentId of absences.keys()) parents.add(parentId);
  }

  // F の存在が変わったので、F の親（どの年でも）と、F を子の並びに載せている集約地物の
  // 子の並びを、時刻ごとの実際の所属に揃える。
  for (const series of [own.series, run.series]) {
    for (const entry of series.entries) {
      const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
      if (self?.parentId !== undefined) parents.add(self.parentId);
    }
  }
  for (const h of base) {
    for (const entry of h.series.entries) {
      for (const f of entry.anchor.snapshot.features) {
        if (f.kind === FEATURE_KIND.Aggregate && f.id === h.featureId && f.childIds.includes(featureId)) {
          parents.add(f.id);
        }
      }
    }
  }
  if (parents.size > 0) base = syncAggregateChildIds(base, parents, calendar);

  // **編集した集約地物自身の下位領域の一覧も、効く一覧が入れ替わった年では実際の所属に揃える**（B255。所有者の答え
  // B39「確定でその場で整え、開き直しの修復を聞かない」）。錨を消す・開始年を後ろへ動かすと、別の年に書かれた錨が
  // その年を覆い、その一覧（書かれた年の写し）が、その年の実際の所属と食い違う（州がその間に別の上位領域へ移って
  // いた・入ってきていた）。揃えるのは入れ替わった区間と新しく居る区間だけで、区間の外は書かれた並びのまま
  // （{@link ownListReplacedIntervals}）。上の「延ばした期間」で自分を全部の年で揃えたときは済んでいる。
  if (!parents.has(featureId)) {
    // 再び載る区間（B355）は、前が集約地物として居ない年なので `ownListReplacedIntervals` には入らない。同じ揃え方で足す。
    const gainedAsAggregate = gained.length === 0 ? [] : aggregateIntervalsOf(run.series, featureId, calendar);
    // B74 と同じく、直轄領だけが居る期間も子のいる期間として扱う。
    const gainedWithChildren = gainedAsAggregate.length === 0 ? [] : intersectIntervals(
      intersectIntervals(gained, gainedAsAggregate, calendar),
      childPresenceSplit(existenceIndexOf(base, calendar), featureId).withChildren, calendar,
    );
    const replaced = mergeIntervals(
      [
        ...ownListReplacedIntervals(own.series, run.series, featureId, calendar),
        ...reloadedAsAggregate,
        // 開始年を前へ動かした錨が、別の年に書かれた一覧のまま新しい年を覆うこともある（B388）。
        // 下位領域が実際に居る期間だけ揃え、居ない期間は B74 の変換に任せる。
        ...gainedWithChildren,
      ],
      calendar,
    );
    if (replaced.length > 0) {
      const within = new Map<FeatureId, readonly TimeInterval[]>();
      for (const h of base) {
        for (const entry of h.series.entries) {
          for (const f of entry.anchor.snapshot.features) {
            if (f.id === featureId) {
              if (f.kind === FEATURE_KIND.Aggregate) for (const c of f.childIds) within.set(c, replaced);
            } else if (f.parentId === featureId) {
              within.set(f.id, replaced);
            }
          }
        }
      }
      base = syncAggregateChildIds(base, [featureId], calendar, new Map([[featureId, within]]));
    }
  }
  return { ok: true, value: { histories: base, promoted, lost, touchedParents: parents, restored, endEdits, extended, gained } };
}

/**
 * 編集の前 `before` と後 `after` で入れ替わった・増えた・消えた系列（**参照で比べる**。編集が触らなかった系列は同じ参照の
 * まま返る）。`after` にあって `before` に無い系列、続いて `before` にあって `after` に無い系列の順。編集の前後の系列を
 * 比べる所はどこもこれを使う（開発ガイド §5.44）。持ち主の id で引いて比べると、同じ地物の系列が 2 本ある記録で、
 * 触っていない系列まで入れ替わったと数える。
 */
export function changedHistories(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureHistory[] {
  const inBefore = new Set(before);
  const inAfter = new Set(after);
  return [...after.filter((h) => !inBefore.has(h)), ...before.filter((h) => !inAfter.has(h))];
}

/** {@link changedHistories} の系列の持ち主（重なりなし。並びは同じ）。 */
export function changedHistoryIds(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): readonly FeatureId[] {
  return [...new Set(changedHistories(before, after).map((h) => h.featureId))];
}

/** {@link editFeatureInterval} の任意の入力。 */
export interface EditFeatureIntervalOptions {
  /**
   * 末端地物にする区間（B74）の形の採番で、記録には無いが避ける id（吸着の書き置きが指す頂点。B213）。記録の中の id は
   * いつも避ける。
   */
  readonly avoidIds?: ReadonlySet<string>;
}

/**
 * B245: 開くときに揃える前の記録が直接渡された場合も、別の系列に居る実在の子が
 * 最上位になったなら終了の知らせに含める。記録の移し替え自体は B58 の修復の仕事であり、
 * B191 の生の所属は書き換えない。自分の錨を持つ子の通常の判定も変えない。
 */
function supplementPromotedGuests(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  lost: readonly TimeInterval[],
  promoted: readonly FeatureId[],
  calendar: Calendar,
): readonly FeatureId[] {
  if (lost.length === 0) return promoted;
  const seen = new Set(promoted);
  // 既存の区間索引で、自分の系列の数え上げから漏れた通常の子が候補にいる場合だけ、置き場を調べる。
  const initial = existenceIndexOf(before, calendar);
  const candidates = new Set((initial.pointingAt.get(parentId) ?? []).filter(({ childId, span }) =>
    childId !== parentId && !seen.has(childId) && span.directDomainOf === undefined &&
    overlapsAny(span.interval.start, span.interval.end, lost, calendar)).map(({ childId }) => childId));
  if (candidates.size === 0) return promoted;
  const guests: { id: FeatureId; interval: TimeInterval }[] = [];
  for (const h of firstOwnerHistories(before)) {
    let carriesOwner: boolean | undefined;
    for (let i = 0; i < h.series.entries.length; i += 1) {
      const entry = h.series.entries[i]!;
      const features = entry.anchor.snapshot.features;
      // B58 で揃った通常の錨では、候補の配列を作らない。
      if (features.length === 0 || (features.length === 1 && features[0]!.id === h.featureId)) continue;
      const end = effectiveEnd(h.series.entries, i, calendar);
      if ((end !== null && compare(entry.start, end, calendar) >= 0) ||
          !overlapsAny(entry.start, end, lost, calendar)) continue;
      for (const f of features) {
        if (f.id === h.featureId || !candidates.has(f.id) || f.parentId !== parentId ||
            isDirectDomainLeaf(f)) continue;
        carriesOwner ??= seriesCarriesOwner(h.series, h.featureId);
        if (carriesOwner) guests.push({ id: f.id, interval: { start: entry.start, end } });
      }
    }
  }
  if (guests.length === 0) return promoted;
  const final = existenceIndexOf(after, calendar);
  const absent = subtractIntervals(intersectIntervals(lost, existenceIntervals(initial, parentId), calendar),
    existenceIntervals(final, parentId), calendar);
  for (const guest of guests) {
    if (seen.has(guest.id)) continue;
    const pre = intersectIntervals([guest.interval], existenceIntervals(initial, guest.id), calendar);
    const carried = intersectIntervals(intersectIntervals(pre, absent, calendar),
      existenceIntervals(final, guest.id), calendar);
    // 道連れで消えた子・別の上位領域へ移った子・直轄領は「最上位になった子」に数えない。
    if (carried.length > 0 && (final.spansOf.get(guest.id) ?? []).some((span) =>
      span.directDomainOf === undefined && (span.parentId === undefined || span.parentId === parentId) &&
      overlapsAny(span.interval.start, span.interval.end, carried, calendar))) seen.add(guest.id);
  }
  return seen.size === promoted.length ? promoted : [...seen];
}

/**
 * 地物 `featureId` の存続期間を `op`（U09 の changeStart / setEnd / deleteAnchor、または
 * {@link endRunAt}）で編集し、所属の記録を一緒に動かす（先頭の注記）。自分の系列が無ければ
 * `reason: null`。
 *
 * 編集した地物が集約地物で、開始を前へ動かして増えた年か、終了年を編集した歴史の錨が覆う年のうち最後に存在した年より
 * 後の年（{@link yearsPastLastExistence}）に下位領域の居ない区間があるなら、その区間を末端地物にする（B74。
 * `aggregate-leaf-period.ts`。写せなければ断る）。
 * 集約地物の歴史の錨が、同じ地物が集約地物ではなかった年（末端地物の期間など）へ広がり、そこに下位領域が居ないなら
 * 断る（`aggregateWithoutChildren`。B74 の直し残し 6-d）。
 *
 * 編集で所属の変わった年に、その上位領域が編集した地物の下（下位領域、またはその下）に居ることになるなら断る
 * （`parentBelowSelf`。B346。`interval-parent-cycle.ts`）。
 *
 * 編集で、下位領域が前の側の年（その下位領域が編集の後に初めて上位領域の下に居る年より前）に上位領域の下から居なく
 * なったら、その年の土地を上位領域の直轄領へ返し、下位領域が直轄領だけになる年は上位領域を 1 枚の面に戻す（問 2 の段
 * Q2-12b。`promotion/return-land.ts`）。
 *
 * 編集で、上位領域がその年に末端地物なのに下位領域に指される記録ができたら、その上位領域のその年の記録を集約地物 ＋
 * 直轄領に作り替える（問 2 の段 Q2-12a。`leaf-parent-settle.ts`）。作り替えられなければ断る（`parentLeafWithChildren`）。
 *
 * 最後に、編集が書き換えた地物の歴史の錨のうち、すぐ前と中身が同じになったものを消す（仮決定 64。
 * `absorb-repeated-anchors.ts`）。
 *
 * 下位領域を全て失った集約地物の記録は切らない（問 2 の段 Q2-7）。その年に存在しないことは読む側が決め
 * （`hierarchy/existence.ts` の決まり 1）、下位領域の終了年を消せば、上位領域もその上も一緒に戻る。どの年にも存在しなく
 * なった集約地物だけ、記録ごと落とす（`settleVacatedAggregates`）。
 */
export function editFeatureInterval(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  op: (series: AnchorSeries) => SeriesResult,
  calendar: Calendar,
  options: EditFeatureIntervalOptions = {},
): FeatureIntervalEditResult {
  const first = coreEdit(histories, featureId, op, calendar);
  if (!first.ok) return first;
  // 編集した集約地物の記録が丸ごと無くなったら、その直轄領の記録も一緒に落とす（残すと、参照の掃除が印を外して、ふつうの
  // 面として現れる。解散の年の分は、前からふつうの面として居たので残す）。
  let base = first.value.histories.some((h) => h.featureId === featureId)
    ? first.value.histories
    : dropDirectDomainRecordsOf(histories, first.value.histories, featureId, calendar);
  const ownAfter = base.find((h) => h.featureId === featureId);
  const isAggregate =
    ownAfter?.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate),
    ) === true;
  const leafPeriods: LeafPeriod[] = [];
  const { gained, extended, endEdits } = first.value;
  const lead = subtractIntervals(gained, extended, calendar);
  const trail = yearsPastLastExistence(histories, featureId, endEdits, calendar);
  if (isAggregate && lead.length + trail.length > 0) {
    // **下位領域の居ない区間は、隣の年の下位領域を合わせた形の末端地物にする**（B74。所有者の答え 2026-12-10）。開始年を
    // 前へ動かした分は区間の終わりの年（下位領域ができた最初の年）の形。終了年を編集した分は、上で下位領域を元の所属へ
    // 戻した（裁定 2026-11-08「終わらせる前の姿に戻る」を先に当てる。決めごと d）後に残る区間を、その直前の年の形で写す
    // （後の錨で再び現れるまでの間は、終わって再び現れる形ではなく、末端地物として続く）。下位領域が居ないかは
    // `emptyAggregateIntervals` で数える。写せなければ、理由を言って編集ごと断る（形の元の下位領域がその期間に既に
    // 居るときも。質問 b。開始の側も終わりの側も）。ほかの地物と重なるのは、確定の束ねが聞く。
    const empty = emptyAggregateIntervals(base, featureId, calendar);
    const requests = [
      ...intersectIntervals(empty, lead, calendar).map((interval) => ({ interval, source: LEAF_PERIOD_SOURCE.Following })),
      ...intersectIntervals(empty, trail, calendar).map((interval) => ({ interval, source: LEAF_PERIOD_SOURCE.Preceding })),
    ].sort((a, b) => compare(a.interval.start, b.interval.start, calendar));
    const mint = requests.length > 0 ? leafPeriodMint(base, options.avoidIds) : undefined;
    for (const { interval, source } of requests) {
      const made = makeAggregateLeafPeriod(base, featureId, interval, source, calendar, mint!);
      if (!made.ok) return { ok: false, reason: made.reason };
      base = made.histories;
      leafPeriods.push(made.leafPeriod);
    }
  }
  // **同じ地物が末端地物として居た年へ、集約地物の歴史の錨を広げる編集は断る**（B74 の直し残し 6-d）。居る区間は
  // 増えないので上の段を通らず、下位領域の無い集約地物が残る。下位領域の無い年は末端地物のまま、という所有者の答えに
  // 合わせ、編集を断って最初の年を言う（`aggregateWidenedWithoutChildren`）。
  if (isAggregate) {
    const bare = aggregateWidenedWithoutChildren(histories, base, featureId, calendar);
    if (bare[0] !== undefined) return { ok: false, reason: { code: 'aggregateWithoutChildren', from: bare[0].start } };
  }
  // どの年にも存在しなくなった集約地物と直轄領は、残った空の記録も落とし（B374。所有者の裁定 2026-12-24）、ほかの年の記録が
  // 指して残らないようにする（B191-3a）。
  // 編集した地物の年ごとの名前・色が変わる（改名した歴史の錨を消す・開始年を動かす）ので、その直轄領の名前・色を付いて
  // 行かせる。編集した地物が直轄領なら、延びた記録をその上位領域の名前・色に揃える（B303。`promotion/direct-domain-follow.ts`。
  // 利用者が名前を付けた・色を直した直轄領の記録は守る）。
  const ownBefore = histories.find((h) => h.featureId === featureId)?.series;
  const settled = syncDirectDomainLooks(
    settleVacatedAggregates(histories, base, calendar),
    [featureId, ...(ownBefore === undefined ? [] : directDomainParentsIn(ownBefore, featureId))],
    histories,
    calendar,
  );
  // **互いを上位領域にする記録ができる編集は断る**（B346）。歴史の錨を消す・開始年を動かす・終わりを外すと、別の年に
  // 書かれた所属がその年を覆い、その上位領域がその年には編集した地物の下に居ることがある。最後の記録で見る（下位領域を
  // 元の所属へ戻した後）。
  const cycle = parentCycleByIntervalEdit(histories, settled, featureId, calendar);
  if (cycle !== null) return { ok: false, reason: { code: 'parentBelowSelf', ...cycle } };
  // **上位領域がその年に末端地物なのに下位領域に指される記録ができたら、その上位領域のその年の記録を集約地物 ＋ 直轄領に
  // 作り替える**（問 2 の段 Q2-12a。所有者の答え 2026-12-11「国を作り替える」。B252・B253。`leaf-parent-settle.ts`）。
  // 延ばした期間を末端地物にした（B74 の段）後に行う（その期間の形が、上位領域の直轄領を引く材料になる）。輪の判定の後に
  // 行う（輪のある記録で森を組まない）。作り替えられなければ、年と上位領域の名前を言って断る。
  // **下位領域が前の側の年に上位領域の下から居なくなったら、その年の土地を上位領域へ返す**（問 2 の段 Q2-12b。
  // `promotion/return-land.ts`）。下位領域が直轄領だけになる年は、上位領域を 1 枚の面に戻す。開始年を後ろへ動かすのは
  // 「その年には州を描かなかった」と書き直すことなので、最初から後の年に描いたのと同じ記録にする（原則 3）。後ろの側
  // （終わりを早める）は今までどおり空いた所を残す。作り替え（Q2-12a）の前に行い、その最後の検査に結果を見せる。
  const returned = returnLandToParents(histories, settled, calendar, options.avoidIds);
  // **下位領域が前の側へ延びた年は、その所を上位領域の直轄領から引く**（進め役の仮決定 2026-12-11。面の中に描いたときと
  // 同じ扱い）。上位領域が 1 枚の面の年は、次の作り替え（Q2-12a）が直轄領を作る。
  const carved = carveLandFromParents(histories, returned, calendar, options.avoidIds);
  const leafParents = settleLeafParentsAfterIntervalEdit(histories, carved, calendar, options.avoidIds);
  if (!leafParents.ok) return leafParents;
  const finalHistories = dropVacatedDirectDomains(
    histories, absorbRepeatedAnchorsAfterEdit(histories, leafParents.histories, calendar), calendar,
  );
  // **末端地物にした区間は、処理後の記録で末端地物のままの分だけを言う**（B428）。広げた期間に下位領域が
  // 1 つも存在しなくても、空の記録（下位領域の居ない集約地物の記録）が上位領域を指していると、作り替え
  // （Q2-12a）がその期間を集約地物＋直轄領に戻す。計画の区間をそのまま言うと「末端地物にしました」の
  // 知らせが記録と食い違うので、処理後の記録で末端地物である区間へ絞る（輪郭は集約地物＋直轄領でも同じ）。
  const leafPeriodsInFinal = leafPeriods.flatMap((period) => {
    const own = finalHistories.find((h) => h.featureId === period.featureId);
    if (own === undefined) return [];
    const leafIntervals: TimeInterval[] = [];
    own.series.entries.forEach((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === period.featureId);
      if (self?.kind !== FEATURE_KIND.Leaf) return;
      const end = effectiveEnd(own.series.entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      leafIntervals.push({ start: entry.start, end });
    });
    return intersectIntervals([period.interval], mergeIntervals(leafIntervals, calendar), calendar).map(
      (interval) => ({ ...period, interval }),
    );
  });
  return {
    ok: true,
    // **すぐ前と中身が同じになった歴史の錨を消す**（仮決定 64。`absorb-repeated-anchors.ts`）。土地を返す・作り替える段が
    // 割った片も、編集の前からあった歴史の錨も、最後の記録と編集の前の記録を比べてここでまとめて見る。
    histories: finalHistories,
    landRewritten: changedHistoryIds(settled, leafParents.histories),
    promoted: supplementPromotedGuests(
      histories, finalHistories, featureId, first.value.lost,
      stillPresentChildren(histories, finalHistories, featureId, first.value.lost, first.value.promoted, calendar), calendar,
    ),
    lost: first.value.lost,
    // 一緒に終わるのは、編集した地物のほかの集約地物だけ。
    cascaded: cascadedEnds(histories, finalHistories, featureId, calendar),
    restored: first.value.restored,
    leafPeriods: leafPeriodsInFinal,
  };
}

/**
 * 居なくなる区間 `lost` で編集した地物 `parentId` を指す子 `children` のうち、編集の前に `parentId` が存在した年に、編集の後も
 * 存在するもの（最上位になる下位領域）。下位領域を全て失うなどして、その年に自分も存在しない子は数えない。
 */
function stillPresentChildren(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  parentId: FeatureId,
  lost: readonly TimeInterval[],
  children: readonly FeatureId[],
  calendar: Calendar,
): readonly FeatureId[] {
  if (children.length === 0) return children;
  const was = existenceIndexOf(before, calendar);
  const now = existenceIndexOf(after, calendar);
  const years = intersectIntervals(lost, existenceIntervals(was, parentId), calendar);
  return children.filter((id) => {
    const pointing = (was.spansOf.get(id) ?? []).filter((span) => span.parentId === parentId).map((span) => span.interval);
    return intersectIntervals(intersectIntervals(pointing, years, calendar), existenceIntervals(now, id), calendar).length > 0;
  });
}

/**
 * 確定の前の記録 `before` では集約地物として存在し、後の記録 `after` では存在しなくなった年を、地物ごとに言う（`targetId`
 * があれば除く）。前から下位領域の居ない年は数えない。書き換えた地物と、その上位領域（上へたどれる全部）を見る。
 * 戻る年は `after` の存在から引き、その間に戻らなければ同じ消滅を 1 度だけ言う（B266）。
 */
function cascadedEnds(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId | null,
  calendar: Calendar,
): readonly CascadedEnd[] {
  if (keepsRecordedPresence(before, after, calendar)) return [];
  const beforeIndex = existenceIndexOf(before, calendar);
  const ids = new Set(withAncestors(beforeIndex, changedHistoryIds(before, after)));
  if (targetId !== null) ids.delete(targetId);
  const afterIndex = existenceIndexOf(after, calendar);
  return [...ids].flatMap((id) => {
    const wasAggregate = childPresenceIntervals(beforeIndex, id);
    if (wasAggregate.length === 0) return [];
    const visible = existenceIntervals(afterIndex, id);
    const result: CascadedEnd[] = [];
    let next = 0;
    let lastReported = -1;
    for (const { start } of subtractIntervals(wasAggregate, visible, calendar)) {
      while (next < visible.length) {
        const end = visible[next]!.end;
        if (end === null || compare(end, start, calendar) > 0) break;
        next += 1;
      }
      const back = visible[next];
      if (back !== undefined && compare(back.start, start, calendar) <= 0) continue;
      // 次に現れる区間が同じなら、その手前は途切れず存在していない。
      if (lastReported === next) continue;
      lastReported = next;
      const returnsAt = back?.start ?? null;
      result.push({
        featureId: id,
        at: start,
        // 片付けで落とさずに残した記録があれば、どの年にも存在しなくても「記録も落ちた」ではない。
        whole: visible.length === 0 && featurePresence(after, id, calendar).length === 0,
        existsNowhere: visible.length === 0,
        returnsAt,
        returnsAsLeaf: returnsAt !== null && featureRecordAtIn(after, id, returnsAt, calendar)?.kind === FEATURE_KIND.Leaf,
      });
    }
    return result;
  });
}

/**
 * 確定の前後の記録を比べて、どの年にも存在しなくなった集約地物（`targetId` があれば除く）。重なりの解決で
 * 初めて消えた上位領域も数える。
 */
export function aggregatesGoneBetween(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  targetId: FeatureId | null,
  calendar: Calendar,
): readonly CascadedEnd[] {
  return cascadedEnds(before, after, targetId, calendar).filter((c) => c.existsNowhere);
}

/**
 * 集約地物 `aggIds` のうち **後ろ側の子が 0 件になったもの**を、その年から終わらせる（1-1。削除・
 * 所属変更の「下位領域を全て失うので自動で消える」と同じ規則）。終わらせた集約地物の親も同じ規則で
 * 見る（連鎖）。空になったかは編集の前（`before`）に子が居た区間で決める（4 回目 #1・#4）。
 * `fresh` の集約地物（この確定で新しく作ったもの）は編集の前を見ない（{@link tailEmptyCuts}）。
 * 所属変更の確定（B160）と合体の確定（B244）が通る。純粋。
 */
export function endEmptiedTails(
  histories: readonly FeatureHistory[],
  aggIds: Iterable<FeatureId>,
  calendar: Calendar,
  before: readonly FeatureHistory[],
  fresh: ReadonlySet<FeatureId> = new Set<FeatureId>(),
): {
  readonly histories: readonly FeatureHistory[];
  readonly cuts: readonly { readonly featureId: FeatureId; readonly intervals: readonly TimeInterval[] }[];
} {
  let base = histories;
  const cutsByStep: { featureId: FeatureId; intervals: readonly TimeInterval[] }[] = [];
  const queue: FeatureId[] = [...aggIds];
  const maxRounds = (histories.length + 8) * 4;
  for (let round = 0; queue.length > 0 && round < maxRounds; round += 1) {
    const aggId = queue.shift()!;
    const cuts = sparingDomainShell(
      base, aggId, tailEmptyCuts(base, aggId, calendar, fresh.has(aggId) ? null : before), calendar, before,
    );
    if (cuts.length === 0) continue;
    const step = coreEdit(
      base,
      aggId,
      (series) => ({ ok: true, series: cutSeries(series, aggId, cuts, calendar) }),
      calendar,
    );
    if (!step.ok) continue;
    base = step.value.histories;
    cutsByStep.push({ featureId: aggId, intervals: cuts });
    for (const p of step.value.touchedParents) queue.push(p);
  }
  return { histories: base, cuts: cutsByStep };
}

/**
 * `featureId` を `at` の年で終わらせたとき、**その年から最上位になる直接の子**（司令塔の決定 (2)）。
 * 確定と同じ {@link editFeatureInterval} を空打ちして数える（予告と確定がずれない）。
 * `at` に効いている自分の錨が無ければ空。
 */
export function childrenPromotedByEnding(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureId[] {
  return planEnding(histories, featureId, at, calendar)?.promoted ?? [];
}

/** {@link childrenPromotedByEnding} の材料（押す前の板・状態行が言うこと）。 */
export interface EndingPlan {
  /**
   * その年から最上位と読まれる直接の子: 居なくなる区間でこの地物を指す子（直轄領は除く）のうち、
   * **その年にこの地物を上位領域にしている**もの（B288）。後の年に加わる子・その年にはもう離れていた子は、
   * その年の姿は変わらないので入れない。記録の所属は外さない（B191 段階 4）。
   */
  readonly promoted: readonly FeatureId[];
  /** その年にこの地物の直轄領で、その年からふつうの最上位の地物として残るもの（`hierarchy/existence.ts` の決まり 3 の (c)）。 */
  readonly releasedDirectDomains: readonly ReleasedDirectDomain[];
  /** 途切れの後に再び現れる年。現れないなら null。 */
  readonly reappearsAt: TimePoint | null;
  /** 最上位になる子のうち、地物が戻る時点で元の所属へ実際に戻る件数（B395）。 */
  readonly returningPromotedCount: number;
  /**
   * 一緒に終わる、その年より後の自分の記録のうち **中身の変わる記録**（前の記録と名前・種別・
   * 親・形・下位領域などが違う錨）の件数（4 回目 #5）。帳簿のために割られただけの錨は数えない。
   */
  readonly trimmedLaterRecords: number;
  /** 後ろ側の子を全部失うので、その年から終わる集約地物（1-1）。 */
  readonly cascaded: readonly CascadedEnd[];
  /**
   * 一緒に終わる後ろの記録の中にあった **別の上位領域への所属**（4 回目 #2。その上位領域は下位
   * 領域を 1 件失う）。`from` はその所属が始まっていた年。
   */
  readonly laterAffiliations: readonly { readonly parentId: FeatureId; readonly from: TimePoint }[];
  /**
   * その年より後に、この地物の下位領域になる（一度離れて戻るのも含む）はずが、この地物が居ないので最上位と読まれる
   * 地物（B191）。`from` は下位領域になるはずだった年。年の古い順。一緒に無くなる直轄領は入らない。
   */
  readonly laterChildren: readonly LaterChild[];
  /** {@link laterChildren} のうち、この地物が戻る時点（`reappearsAt`）で記録どおり下位領域になる地物の件数（`promoted` にもある地物は除く）。 */
  readonly returningLaterChildCount: number;
}

/** {@link EndingPlan.releasedDirectDomains} の 1 件。 */
export interface ReleasedDirectDomain {
  readonly featureId: FeatureId;
  /** この地物が後の年に戻り、直轄領に戻る年（戻らなければ null）。 */
  readonly returnsAt: TimePoint | null;
}

/** {@link EndingPlan.laterChildren} の 1 件。 */
export interface LaterChild {
  readonly featureId: FeatureId;
  readonly from: TimePoint;
}

/**
 * `at` より後に `parentId` の下位領域になる地物のうち、確定の後は `parentId` が居ないので最上位と読まれるもの
 * （{@link EndingPlan.laterChildren}）。`children` は確定の前の下位領域の区間、`before`・`getAfter` は確定の前と後の索引。
 */
function laterChildrenLeftTopLevel(
  children: ReturnType<typeof existingChildIntervals>,
  parentId: FeatureId,
  at: TimePoint,
  before: ExistenceIndex,
  getAfter: () => ExistenceIndex,
  calendar: Calendar,
): readonly LaterChild[] {
  const byChild = new Map<FeatureId, TimeInterval[]>();
  for (const { childId, interval } of children) {
    const intervals = byChild.get(childId);
    if (intervals === undefined) byChild.set(childId, [interval]);
    else intervals.push(interval);
  }
  const out: LaterChild[] = [];
  for (const [featureId, intervals] of byChild) {
    // 同じ所属のまま歴史の錨だけが替わる年を、下位領域になる年と読まない（区間をつなぐ）。
    const under = intersectIntervals(mergeIntervals(intervals, calendar), existenceIntervals(before, parentId), calendar);
    for (const { start } of under) {
      if (compare(start, at, calendar) <= 0) continue;
      const after = getAfter();
      if (insideAny(start, existenceIntervals(after, parentId), calendar)) continue;
      // 一緒に無くなる直轄領は、確定の後に居ない。
      if (insideAny(start, existenceIntervals(after, featureId), calendar)) out.push({ featureId, from: start });
    }
  }
  return out.sort((a, b) => compare(a.from, b.from, calendar));
}

/**
 * 錨 `entry` の中の地物 `featureId` の **中身**（比べるための文字列。居なければ空）。子の並び（`childIds`）は、並べた順に
 * よらず、どの下位領域が載っているかだけを比べる（B261）。頂点は id でなく座標で比べる（id を付け替えただけの錨を同じと読む）。
 * 座標は「同じ点か」で比べる（`samePointKey`。開発ガイド §5.107）: 同じ点の体は表記が 2 通り（経度 180 と -180）・
 * 末尾の桁が 2 通り（目盛りの外と目盛りの上）あり、分割・結合が後ろの錨へ名前だけを替えて引き継ぐと、動かして
 * いない頂点の体が錨のあいだで書き方だけ違う形になる。それを中身の違いと読むと、帳簿のために割っただけの錨を
 * 利用者の記録に数える。
 * 所属は `parentId` を渡す（{@link recordChangeFlags} が、上位領域が居ないので外れただけの所属を前の所属に読み替える）。
 * `besidesShape` が真なら、形（面の輪・線と点の頂点）と下位領域を入れない（理由は {@link recordChangeFlags}）。
 */
function recordContentKey(
  entry: AnchorEntry,
  featureId: FeatureId,
  parentId: FeatureId | undefined,
  besidesShape: boolean,
): string {
  const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
  if (self === undefined) return '';
  const coordOf = (value: unknown): string => {
    const c = entry.anchor.snapshot.vertices.byId.get(value as VertexId)?.coordinate;
    return c === undefined ? '' : samePointKey(c);
  };
  // 所属は地物の欄から外して先頭に置く（読み替えた所属と、欄の並びの違いで食い違わないように）。
  return JSON.stringify([parentId ?? null, self], (key, value: unknown) => {
    if (key === 'parentId') return undefined;
    if (besidesShape && (key === 'childIds' || key === 'shape' || key === 'vertexIds' || key === 'vertexId')) return undefined;
    if (key === 'childIds' && Array.isArray(value)) return [...new Set(value.map(String))].sort();
    if (key === 'vertexIds' && Array.isArray(value)) return value.map(coordOf);
    if (key === 'vertexId') return coordOf(value);
    return value;
  });
}

/**
 * 地物 `featureId` の記録の並び `entries`（自分の系列）の各錨が、**中身の変わる記録**か
 * （B218・B246）。偽の錨は、アプリがほかの操作の帳簿のために割っただけの錨（中身が前の錨と同じ）で、利用者が
 * その年に書いた記録ではない。真になるのは、最初の錨、時間的飛び地の後の錨、前の錨と中身が違う錨。下位領域が加わった・
 * 抜けた（終わったものも）ことだけが違う錨も真（B261。所有者の裁定）。
 * **地物が載っていない錨は偽**（B287）。形を無くした年の、中身の無い錨（頂点の削除・最後の外周の削除の確定が
 * 残す）で、その年から地物が居ないことを言うだけの記録。数えると、結合のダイアログの一覧が地物の
 * 居ない年を言い、終わらせる予告がその錨を「一緒に終わる記録」と数える。その後に地物がまた載る錨は、
 * 前の中身（空）と違うので真。**集約地物が一度も存在しない錨**（下位領域が全部終わった年に、一覧を揃えてできた錨）も、
 * 前の錨との違いが下位領域だけなら、同じ理由で偽。
 *
 * 中身は {@link recordContentKey}（下位領域は並べた順によらず、頂点は座標で比べる）。所属は、印（`topLevelByUser`）の無い
 * 最上位で、前の錨の上位領域がその年に居ない（`histories` で数える）なら、前の所属のままと読む（B191 段階 4
 * 以前の旧記録で、「この年で終了する」・親の居ない年に所属を外す確定が割った錨。所属変更の
 * 引き継ぎ `parent-carry.ts` が続きとみなす記録と同じ）。
 *
 * 「この年で終了する」の押す前の予告（{@link planEnding} の `trimmedLaterRecords`）と、結合のダイアログの
 * 後の年の錨の一覧・確定（`merge/later-anchors.ts`）が同じ 1 本で見分ける（教訓 §5.44）。純粋。
 *
 * `besidesShape` が真なら、**形のほかの中身**（名前・種別・色・作業メモ・所属など）が変わる記録だけを真にする。形だけが
 * 前の錨と違う錨は偽。合体（結合）の結果地物は主体の形の変化を引き継ぐので、ダイアログが、形の変化だけが引き継がれ、ほかの
 * 中身が無くなる年を見分けるのに使う。下位領域の出入りだけが違う錨も偽: 消える地物の下位領域は結果地物の下へ移り、出入りも
 * 引き継がれる（B262）ので、真にすると「引き継がれるのは形の変化だけ」が事実と違う。
 */
export function recordChangeFlags(
  entries: readonly AnchorEntry[],
  featureId: FeatureId,
  histories: readonly FeatureHistory[],
  calendar: Calendar,
  besidesShape = false,
): readonly boolean[] {
  const presenceCache = new Map<FeatureId, readonly TimeInterval[]>();
  const presenceOfParent = (id: FeatureId): readonly TimeInterval[] => {
    let p = presenceCache.get(id);
    if (p === undefined) {
      p = featurePresence(histories, id, calendar);
      presenceCache.set(id, p);
    }
    return p;
  };
  const existsWithin = (entry: AnchorEntry, i: number): boolean =>
    intersectIntervals(
      existenceIntervals(existenceIndexOf(histories, calendar), featureId),
      [{ start: entry.start, end: effectiveEnd(entries, i, calendar) }],
      calendar,
    ).length > 0;
  let previousParent: FeatureId | undefined;
  let previousKey: string | undefined;
  /** 前の錨の、下位領域を除いた中身（集約地物だけ）。 */
  let previousBesides: string | undefined;
  return entries.map((entry, i) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
    const afterGap = i > 0 && hasGapAfter(entries, i - 1, calendar);
    let parentId = self?.parentId;
    if (
      self !== undefined &&
      parentId === undefined &&
      !isTopLevelByUser(self) &&
      previousParent !== undefined &&
      i > 0 &&
      !afterGap &&
      !insideAny(entry.start, presenceOfParent(previousParent), calendar)
    ) {
      parentId = previousParent;
    }
    const key = recordContentKey(entry, featureId, parentId, besidesShape);
    const besides = self?.kind === FEATURE_KIND.Aggregate ? recordContentKey(entry, featureId, parentId, true) : undefined;
    // 集約地物で下位領域だけが違うなら、存在する年のある錨だけを数える。
    const changed = self !== undefined && (i === 0 || afterGap || (
      key !== previousKey && (besides === undefined || besides !== previousBesides || existsWithin(entry, i))
    ));
    previousParent = parentId;
    previousKey = key;
    previousBesides = besides;
    return changed;
  });
}

export function planEnding(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): EndingPlan | null {
  const own = histories.find((h) => h.featureId === featureId);
  if (own === undefined) return null;
  const r = resolveAt(own.series, at, calendar);
  if (r.kind !== 'present') return null;
  const anchorId = r.entry.anchor.id;
  let index: ExistenceIndex | undefined;
  const getIndex = () => (index ??= existenceIndexOf(histories, calendar));
  if (endHereSurvivalRefusal(own.series, featureId, at, calendar, getIndex) !== null) return null;
  const result = editFeatureInterval(
    histories,
    featureId,
    (series) => endHereAt(histories, series, featureId, anchorId, at, calendar),
    calendar,
  );
  if (!result.ok) return null;
  const after = result.histories.find((h) => h.featureId === featureId);
  // B336・B355(5): 後に持ち主の記録があっても、下位領域のない年には戻らない。
  let finalIndex: ExistenceIndex | undefined;
  const getFinalIndex = () => (finalIndex ??= existenceIndexOf(result.histories, calendar));
  const hasLaterRecord = after !== undefined &&
    featurePresence([after], featureId, calendar).some((iv) => compare(iv.start, at, calendar) > 0);
  const reappears = hasLaterRecord
    ? existenceIntervals(getFinalIndex(), featureId).find((iv) => compare(iv.start, at, calendar) > 0)
    : undefined;
  const keptIds = new Set(after?.series.entries.map((e) => e.anchor.id) ?? []);
  const entries = own.series.entries;
  const changes = recordChangeFlags(entries, featureId, histories, calendar);
  let trimmedLaterRecords = 0;
  const parentAtAt = r.entry.anchor.snapshot.features.find((f) => f.id === featureId)?.parentId;
  const laterParents = new Map<FeatureId, TimePoint>();
  entries.forEach((e, i) => {
    if (compare(e.start, at, calendar) <= 0 || keptIds.has(e.anchor.id)) return;
    // 帳簿のために割られた錨（前の記録と中身が同じ）は数えない（4 回目 #5）。
    if (changes[i] === true) trimmedLaterRecords += 1;
    const parentId = e.anchor.snapshot.features.find((f) => f.id === featureId)?.parentId;
    if (parentId !== undefined && parentId !== parentAtAt && !laterParents.has(parentId)) {
      laterParents.set(parentId, e.start);
    }
  });
  const childrenBefore = existingChildIntervals(getIndex(), featureId);
  const childrenThen = new Set(childrenAt(childrenBefore, at, calendar));
  const promoted = result.promoted.filter((id) => childrenThen.has(id));
  const laterChildren = laterChildrenLeftTopLevel(childrenBefore, featureId, at, getIndex(), getFinalIndex, calendar);
  const laterOnly = new Set(laterChildren.map((c) => c.featureId).filter((id) => !promoted.includes(id)));
  const returning = reappears === undefined || promoted.length + laterOnly.size === 0 ? new Set<FeatureId>() : new Set(
    childrenAt(existingChildIntervals(getFinalIndex(), featureId), reappears.start, calendar),
  );
  const directDomains = new Set((getIndex().pointingAt.get(featureId) ?? [])
    .filter(({ span }) => span.directDomainOf === featureId).map(({ childId }) => childId));
  const releasedDirectDomains = [...directDomains].flatMap((id): ReleasedDirectDomain[] => {
    if (!insideAny(at, directDomainReading(getIndex(), id, featureId).attached, calendar)) return [];
    if (dissolvedStayIn(getFinalIndex(), id, at) === undefined) return [];
    // 直轄領に戻る年は、この地物の直轄領になる年だけを言う（先に別の上位領域の直轄領になるなら、戻るとは言わない）。
    const next = (parentId?: FeatureId): TimePoint | null =>
      directDomainReading(getFinalIndex(), id, parentId).attached.find((iv) => compare(iv.start, at, calendar) > 0)?.start ?? null;
    const [mine, any] = [next(featureId), next()];
    return [{ featureId: id, returnsAt: mine !== null && any !== null && compare(mine, any, calendar) === 0 ? mine : null }];
  });
  return {
    promoted,
    releasedDirectDomains,
    returningPromotedCount: promoted.filter((id) => returning.has(id)).length,
    reappearsAt: reappears === undefined ? null : reappears.start,
    trimmedLaterRecords,
    cascaded: result.cascaded,
    laterAffiliations: [...laterParents].map(([parentId, from]) => ({ parentId, from })),
    laterChildren,
    returningLaterChildCount: [...laterOnly].filter((id) => returning.has(id)).length,
  };
}
