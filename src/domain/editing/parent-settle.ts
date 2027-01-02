// 確定に伴う、上位領域の後始末。どの年にも存在しなくなった上位領域を消す、
// 移動先の末端地物を集約地物と直轄領に作り替える、形を無くした地物の上位領域を片付ける。
//
// 分割・穴あけ・結合・所属変更・ふつうの編集・追加が使う。純粋。

import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { idToString, type FeatureId } from '../ids';
import { FEATURE_KIND, featureDisplayName, type LeafFeature } from '../feature';
import type { EmptiedParentCut } from '../affiliation/emptied-parents';
import { cutOwnedSeries } from '../affiliation/direct-domain-records';
import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { dropVacatedAggregates, withAncestors } from '../affiliation/vacated-aggregates';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import {
  directDomainToReuse,
  splitHistoryAt,
  tryMaterializeDirectDomainOverTime,
  type GeneratedDirectDomainNamePeriod,
} from '../promotion/materialize-over-time';
import { endedWithParentIntervals, existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { featureRecordAtIn } from './containing-history';
import { withHistories } from './anchor-write';

/**
 * 重なりの解決で全期間の下位領域を失った上位領域だけを消す。
 * もともと下位領域の無い記録があれば、直轄領と一緒に確定時に片付ける。
 */
export function removeFullyEmptiedParents(
  untrimmed: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  cuts: readonly EmptiedParentCut[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (cuts.length === 0) return histories;
  const was = existenceIndexOf(untrimmed, calendar);
  const now = existenceIndexOf(histories, calendar);
  const removed = new Set<FeatureId>();
  for (const { featureId } of cuts) {
    if (existenceIntervals(now, featureId).length > 0) continue;
    const own = histories.find((h) => h.featureId === featureId);
    // 複数の州を順に削るときも、最初から下位領域の無かった年だけを区別する。
    if (own && cutOwnedSeries(own.series, featureId, existenceIntervals(was, featureId), calendar) === undefined) {
      removed.add(featureId);
    }
  }
  return removed.size === 0 ? histories : histories.filter((h) => !removed.has(h.featureId));
}

/** 集約地物 1 件の、記録を切る区間（{@link planAbsentYearCuts}）。 */
export interface AbsentYearCut {
  readonly featureId: FeatureId;
  readonly cuts: readonly TimeInterval[];
}

/**
 * `underId` の下の集約地物の記録のうち、その集約地物が存在しない年の分を切る計画。残すと、
 * 直轄領の作り替えが、存在しない集約地物を下位領域と数え、1 枚の面を集約地物と直轄領に作り
 * 替えてしまう。
 *
 * 次の年の分は切らない。
 *
 * - ほかに下位領域が存在する年。`underId` はどのみち集約地物になる。
 * - 確定の前から存在せず、`underId` を指していた年。この確定が触っていない記録である。
 *
 * 確定と、結合のダイアログの予告（`merge/moved-records.ts`）が使う。純粋。
 */
export function planAbsentYearCuts(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  underId: FeatureId,
  calendar: Calendar,
): readonly AbsentYearCut[] {
  const index = existenceIndexOf(histories, calendar);
  const was = existenceIndexOf(before, calendar);
  const pointing = new Map<FeatureId, TimeInterval[]>();
  const occupied: TimeInterval[] = [];
  for (const { childId, span } of index.pointingAt.get(underId) ?? []) {
    if (span.kind === FEATURE_KIND.Aggregate) pointing.set(childId, [...(pointing.get(childId) ?? []), span.interval]);
    else if (span.directDomainOf === undefined) occupied.push(span.interval);
  }
  if (pointing.size === 0) return [];
  for (const [id, spans] of pointing) {
    // 上位領域と一緒に終わった年は、終わりを消せばまた存在するので、存在しない年に数えない。
    const kept = [...existenceIntervals(index, id), ...endedWithParentIntervals(index, id)];
    occupied.push(...intersectIntervals(mergeIntervals(spans, calendar), mergeIntervals(kept, calendar), calendar));
  }
  const leafYears = (index.spansOf.get(underId) ?? []).flatMap((s) => (s.kind === FEATURE_KIND.Leaf ? [s.interval] : []));
  const staysLeaf = subtractIntervals(mergeIntervals(leafYears, calendar), mergeIntervals(occupied, calendar), calendar);
  if (staysLeaf.length === 0) return [];

  return [...pointing].flatMap(([id, spans]) => {
    const pointedBefore = (was.spansOf.get(id) ?? []).flatMap((s) =>
      s.kind === FEATURE_KIND.Aggregate && s.parentId === underId ? [s.interval] : [],
    );
    const untouched = subtractIntervals(mergeIntervals(pointedBefore, calendar), existenceIntervals(was, id), calendar);
    // `staysLeaf` には、この集約地物が存在する年は入っていない（上の `occupied`）。
    const cuts = subtractIntervals(intersectIntervals(staysLeaf, mergeIntervals(spans, calendar), calendar), untouched, calendar);
    return cuts.length === 0 ? [] : [{ featureId: id, cuts }];
  });
}

/**
 * {@link planAbsentYearCuts} の計画のとおりに記録を切る。切るものが無ければ `histories` を返す。
 * 純粋。
 */
function cutAbsentYearsUnderLeaf(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  underId: FeatureId,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return planAbsentYearCuts(before, histories, underId, calendar).reduce(
    (out, { featureId, cuts }) =>
      out.flatMap((h) => {
        if (h.featureId !== featureId) return [h];
        const series = cutOwnedSeries(h.series, featureId, cuts, calendar);
        return series === undefined ? [] : [{ featureId, series }];
      }),
    histories,
  );
}

/** {@link materializeDestinationDirectDomain} の渡し方。 */
interface DestinationDirectDomainOptions {
  /**
   * 移動先が、確定の年に末端地物で、この確定で下位領域を得るか。真なら、確定の年で歴史の錨を
   * 分けてから作り替え、集約地物にならなければ例外を投げる。偽なら、より新しい年に末端地物へ戻る
   * 歴史の錨だけを作り替える。
   */
  readonly promoted: boolean;
  /** 採番で避ける id（確定の前の全部の id）。 */
  readonly avoidIds: ReadonlySet<string>;
  /** 作り替えられなかったときの文に出す、操作の名前。 */
  readonly operation: string;
  /**
   * 分割・穴あけでできた地物が、より新しい年にも下位領域として残るための作り替えか。拒否時の
   * メッセージを変える。
   */
  readonly newFeatureStays?: boolean;
  /** 新しく作る直轄領の手本（`MaterializeOverTimeOptions.directDomainTemplate`）。 */
  readonly directDomainTemplate?: LeafFeature;
  /** 新しく書く直轄領の名前（`MaterializeOverTimeOptions.directDomainName`）。 */
  readonly directDomainName?: { readonly name: string; readonly from: TimePoint };
  /** 確定を試すときに、実際に名前を付ける区間を受け取る。記録には含めない。 */
  readonly reportNamePeriods?: (periods: readonly GeneratedDirectDomainNamePeriod[]) => void;
}

/** 地物 `featureId` に、`from` の年から後に始まり、末端地物になっている歴史の錨があるか。 */
export function revertsToLeafFrom(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  from: TimePoint,
  calendar: Calendar,
): boolean {
  return histories.some((h) =>
    h.series.entries.some(
      (e) =>
        compareTime(e.start, from, calendar) >= 0 &&
        e.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Leaf),
    ),
  );
}

/**
 * 移動先の末端地物を、下位領域のある歴史の錨で、集約地物と直轄領に作り替える。所属変更と結合の
 * 確定が使う。
 *
 * - 直轄領は、移動先が確定の前から持っていれば使い回す。`moving`（いま移す地物。結合では残る
 *   地物）は使い回さない。使うと、その形を書き換えてしまう。
 * - 作り替えるのは、確定の年から後の歴史の錨だけ。古い年に下位領域を持つ末端地物があっても、
 *   触らない。
 * - その年に存在しない集約地物のためには作り替えない。先に、その年の記録を切る。
 * - 作り替えられなければ、どの年のどの地物かを持たせて投げる
 *   （`affiliation/direct-domain-refusal.ts`）。
 *
 * 変えるものが無ければ `histories` を返す。純粋。
 */
export function materializeDestinationDirectDomain(
  root: DomainProject,
  histories: readonly FeatureHistory[],
  destinationId: FeatureId,
  moving: ReadonlySet<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: DestinationDirectDomainOptions,
): readonly FeatureHistory[] {
  if (!options.promoted && !revertsToLeafFrom(histories, destinationId, anchorTime, calendar)) return histories;
  const reused = directDomainToReuse(root.histories, destinationId, moving)?.featureId;
  const cut = cutAbsentYearsUnderLeaf(root.histories, histories, destinationId, calendar);
  const current = options.promoted
    ? cut.map((h) => (h.featureId === destinationId ? splitHistoryAt(h, [anchorTime], calendar, 'parentChildrenChanged') : h))
    : cut;
  const result = tryMaterializeDirectDomainOverTime(withHistories(root, current), destinationId, calendar, {
    notBefore: anchorTime,
    avoidIds: options.avoidIds,
    historiesBefore: root.histories,
    ...(reused === undefined ? {} : { reuseDirectDomainId: reused }),
    ...(options.directDomainTemplate === undefined ? {} : { directDomainTemplate: options.directDomainTemplate }),
    ...(options.directDomainName === undefined ? {} : { directDomainName: options.directDomainName }),
  });
  if (result.kind === 'failed') {
    const { at, leaf, stage, contact } = result.failure;
    // 作れなかった期間が確定の年に始まるなら、いま見ている年の形の問題である。拒否時のメッセージで
    // 言い分ける。
    const atCommitYear = compareTime(at, anchorTime, calendar) === 0;
    throw new AffiliationDirectDomainError(
      destinationId,
      featureDisplayName(leaf),
      at,
      stage,
      contact,
      options.operation,
      atCommitYear,
      options.newFeatureStays === true,
    );
  }
  if (result.kind === 'materialized') options.reportNamePeriods?.(result.namePeriods);
  if (!options.promoted) return result.kind === 'materialized' ? result.project.histories : current;
  if (
    result.kind !== 'materialized' ||
    featureRecordAtIn(result.project.histories, destinationId, anchorTime, calendar)?.kind !== FEATURE_KIND.Aggregate
  ) {
    // 確定の年に子を持つ末端地物のはずなのに、作り替える歴史の錨が無かった。提案と食い違っている。
    throw new Error(`U44: could not materialize the direct domain of ${idToString(destinationId)} over time`);
  }
  return result.project.histories;
}

/**
 * 形を無くして存在しなくなった地物の、上位領域の後始末。`parentId` は、形を無くした年に
 * 指していた上位領域。
 *
 * 下位領域をすべて失った上位領域の記録は切らない。その年に存在しないことは、読む側が決める。
 * どの年にも存在しなくなった上位領域と、その上だけを、記録ごと消す。消した上位領域を指す所属は、
 * 呼び手が `scrubReferencesToVanished` で外す。
 *
 * `before` は確定の前の記録、`histories` は削除した後の記録。純粋。
 */
export function settleParentsAfterVanish(
  before: readonly FeatureHistory[],
  histories: readonly FeatureHistory[],
  parentId: FeatureId | undefined,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (parentId === undefined) return histories;
  return dropVacatedAggregates(before, histories, withAncestors(existenceIndexOf(before, calendar), [parentId]), calendar);
}
