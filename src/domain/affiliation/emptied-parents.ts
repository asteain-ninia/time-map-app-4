// **下位領域を全て失った上位領域** が、どの年に居なくなり、どの年に戻るか（B229）。
//
// **規則**（所有者の答え 2026-11-22「下位領域が戻る年に、消えた上位領域も戻す」と、2026-12-11「自動の消滅は記録せず、
// 表示のたびに読み取る」）:
//
// > 下位領域を全て失った上位領域は、**下位領域が居ない間だけ** 存在しない。下位領域が戻る年に、記録どおりに存在する。
//
// 確定の種類ごとの扱い:
//
// - **所属変更・合体（結合）・形を無くす確定・存続期間の編集** は、上位領域の記録を切らない。その年に存在しないことは
//   読む側が決める（`hierarchy/existence.ts`）。押す前の予告は、確定の前後の **存在の差**（`existenceDiff`）から数える。
//   - 所属変更の予告（{@link planEmptiedParents}）は、確定と同じ引き継ぎの計画どおりに、移す地物の記録の所属だけを
//     行き先へ差し替えた記録を作り、確定の前の記録との存在の差を取る。幾何は回さない。確定の後の記録との存在の差と
//     同じになる（`ui/reparent/move-notice-matches-commit.property.test.tsx`）。
//   - 合体の予告（`merge/moved-records.ts` の `planMergeParentChanges`）は、確定と同じ 1 本で主体とその下位領域の記録を
//     動かし、結果地物の代わりを足した記録との存在の差を取る。これも幾何は回さない。
//   - 形を無くす確定の予告（{@link emptiedPlansAfterVanish}。`ui/vertex-delete.ts`）は、確定そのものを当てた記録との
//     存在の差を取る。
//   - どれも {@link emptiedPlansBetween} で計画の形にして、同じ文にする。どの年にも存在しなくなる上位領域と、その記録が
//     残るかは、確定と同じ片付け（`vacated-aggregates.ts`）を当てた記録から、確定した後の知らせと同じ関数
//     （`interval-edit.ts` の `aggregatesGoneBetween`）で数える（B576）。
// - **全部の年からの削除** も、上位領域の記録を切らない（`deletion/bundle.ts`）。消す前の影響の一覧は、確定と同じ
//   結果の記録との存在の差から数える（`deletion/cascade.ts`）。
// - **重なりの解決** で削る面が全域を失う年（`ui/consistency-resolution.ts` の `cutAdjustExistence`）だけは、まだ上位領域の
//   記録を、居ない区間だけ切る（`editing/parent-settle.ts` の `cutEmptiedParents`）。居ない区間は
//   {@link planIntervalEmptiedParents} が、確定の前の記録の下位領域の出入りから決める。
//   - 切るのは、編集の前には下位領域が居て、この確定で居なくなった年（編集の前から下位領域の居ない年には触らない）。
//   - 一緒に消える上位領域は、それ自身が居ない区間では下位領域に数えない（下から順に決まる）。
//   - 消える上位領域の、そのまた上位領域（ほかの下位領域が居る連合）も、同じ決まりで見る。
//
// 戻った上位領域の姿（名前・色・種別ラベル・所属）は、**編集の前にその年に効いていた記録** のもの。集約地物は形を
// 持たない（形は下位領域の和）ので、戻すときに形や直轄領は作らない。直轄領を持つ集約地物は、直轄領が下位領域に
// 残るので対象にならない。
//
// 純粋（I/O・時計・乱数なし）。時刻の比べは `compare` 1 本（教訓 5.16）。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, resolveAt, withEntrySnapshot } from '../anchor-series';
import { featureRecordAtIn, findHistoryIn } from '../editing/containing-history';
import { FEATURE_KIND, withChosenParentId, isAreaFeature } from '../feature';
import {
  aggregateRecordIntervals,
  existenceDiff,
  existingChildIntervals,
  existenceIndexOf,
  existenceIntervals,
  type ExistenceChange,
  type ExistenceIndex,
} from '../hierarchy/existence';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import {
  boundariesOf,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  splitSeriesAtTimes,
  subtractIntervals,
  type TimeInterval,
} from './series-intervals';
import { aggregatesGoneBetween } from './interval-edit';
import { existingDestinationOf, type CarryDestination, type ParentCarryPlan } from './parent-carry';
import { dropVacatedRecords, withAncestors } from './vacated-aggregates';

/** 上位領域 1 件の、居なくなる区間（{@link planIntervalEmptiedParents}）。 */
export interface EmptiedParentCut {
  readonly featureId: FeatureId;
  /** 居なくなる区間（古い順で重ならない）。 */
  readonly lost: readonly TimeInterval[];
}

/** 下位領域が居ない間だけ居なくなる上位領域 1 件の、押す前の予告。 */
export interface EmptiedParentPlan {
  readonly featureId: FeatureId;
  /** 確定の年から存在しなくなるか（false は、確定の年には存在し、後の年にだけ存在しなくなるもの）。 */
  readonly emptiedAtStart: boolean;
  /** 居なくなる区間（確定の年から先。古い順で重ならない）。 */
  readonly lost: readonly TimeInterval[];
  /**
   * 存在しなくなった後、下位領域が戻るため再び現れる年（古い順）。存在しなくなる区間が複数あれば、そのたびに
   * 戻る年を含める（B339）。戻らない区間については何も含めない。区間の終わりとは限らない（編集前から存在しない
   * 年を挟んで戻る場合は、戻る年は区間の終わりより後になる）。
   */
  readonly returns: readonly TimePoint[];
  /** 確定の後、どの年にも存在しなくなるもの（{@link NOWHERE_RECORD}）。どこかの年に存在するなら無い。 */
  readonly nowhere?: NowhereRecord;
  /**
   * 確定後、`returns` の最初の年より前のどの年にも存在しないとき、その年（再び現れるのではなく、その年から始まる。
   * B763）。`asLeaf` は、その年に形状を持つ末端地物として現れるかどうか。
   */
  readonly startsLater?: { readonly at: TimePoint; readonly asLeaf: boolean };
}

/** どの年にも存在しなくなる上位領域の記録の行く末。 */
export const NOWHERE_RECORD = {
  /** 記録も一緒に無くなる。 */
  Removed: 'removed',
  /** ほかの地物に影響が出るので、記録は残る（`vacated-aggregates.ts` の `dropVacatedAggregates`）。 */
  Kept: 'kept',
} as const;
export type NowhereRecord = (typeof NOWHERE_RECORD)[keyof typeof NOWHERE_RECORD];

/**
 * 確定前の記録 `before` と確定後の記録の見込み `predicted` の間で、地物 `ids` が存在しなくなる計画。操作前の
 * 予告はすべてこの関数を通す。`drop` は、すべての確定処理で実行される共通の後処理（`settleVacatedAggregates`）の
 * 前に、個別に適用する後処理である。削除した地物を指す所属の整理は、削除される記録を変更せず時間がかかるため
 * 適用しない。
 */
export function emptiedPlansBetween(
  before: readonly FeatureHistory[],
  predicted: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
  options: {
    readonly index?: ExistenceIndex;
    readonly drop?: (histories: readonly FeatureHistory[]) => readonly FeatureHistory[];
  } = {},
): readonly EmptiedParentPlan[] {
  const index = options.index ?? existenceIndexOf(before, calendar);
  const after = existenceIndexOf(predicted, calendar);
  const changes = existenceDiff(index, after, ids);
  const plans = emptiedPlansOfChanges(changes, at, calendar).map((plan): EmptiedParentPlan => {
    const start = existenceIntervals(after, plan.featureId)[0]?.start;
    if (start === undefined || compare(start, plan.lost[0]!.start, calendar) <= 0) return plan;
    const asLeaf = featureRecordAtIn(predicted, plan.featureId, start, calendar)?.kind === FEATURE_KIND.Leaf;
    return { ...plan, startsLater: { at: start, asLeaf } };
  });
  if (!changes.some((change) => change.whole)) return plans;
  const settled = dropVacatedRecords(before, options.drop?.(predicted) ?? predicted, calendar);
  const nowhere = new Map(
    aggregatesGoneBetween(before, settled, null, calendar).map(({ featureId, whole }) => [
      featureId,
      whole ? NOWHERE_RECORD.Removed : NOWHERE_RECORD.Kept,
    ]),
  );
  return plans.map((plan) => {
    const record = nowhere.get(plan.featureId);
    return record === undefined ? plan : { ...plan, nowhere: record };
  });
}

/**
 * 確定前後の存在状態の差分 `changes`（`hierarchy/existence.ts` の `existenceDiff`）を、存在しなくなる区間を持つ
 * 地物ごとの計画の形式に変換する。`at`（確定の年）から存在しなくなるものは `emptiedAtStart` となる。再び現れる年は、
 * その区間の後かつ次の区間の前に存在し始める年だけを含める（存在しないまま次の区間に入るなら、
 * 戻ったとはみなさない）。{@link emptiedPlansBetween} が使用し、予告メッセージ（`ui/reparent/carry-notice.ts` の
 * `emptiedParentLines`）へ渡す形式にする。
 */
export function emptiedPlansOfChanges(
  changes: readonly ExistenceChange[],
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  return changes.flatMap(({ featureId, lost }) => {
    const first = lost[0];
    if (first === undefined) return [];
    const returns = lost.flatMap(({ returnsAt }, i) => {
      const next = lost[i + 1];
      return returnsAt !== null && (next === undefined || compare(returnsAt, next.interval.start, calendar) < 0)
        ? [returnsAt]
        : [];
    });
    return [
      {
        featureId,
        emptiedAtStart: compare(first.interval.start, at, calendar) === 0,
        lost: lost.map((l) => l.interval),
        returns,
      },
    ];
  });
}

/**
 * **形を無くす確定の押す前の予告**: 地物 `featureId` が `at` の年から居なくなると、下位領域を全て失って存在しなくなる
 * 上位領域（その上も）の計画。`before` は確定の前の記録、`afterOf` は確定（`editing/apply-proposal.ts` の
 * `applyEditProposal`）を当てた後の記録を返す関数で、その前後の存在の差（`existenceDiff`）から数える。見るのは、
 * 居なくなる区間（`at` に効いていた記録の間）にその地物が指していた上位領域と、どこかの年にその上位領域である地物
 * （下から順）。その地物自身は、ほかの年に上位領域の上位領域になっていても入れない（居なくなるのは、下位領域を失うから
 * ではない）。上位領域を指していない地物では、確定を当てずに空を返す。
 */
export function emptiedPlansAfterVanish(
  before: readonly FeatureHistory[],
  afterOf: () => readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
  index: ExistenceIndex = existenceIndexOf(before, calendar),
): readonly EmptiedParentPlan[] {
  const window = recordWindowAt(before, featureId, at, calendar);
  if (window === undefined) return [];
  const left = parentsWithin(before, featureId, [window], calendar);
  if (left.length === 0) return [];
  const watched = [...withAncestors(index, left)].filter((id) => id !== featureId);
  return emptiedPlansBetween(before, afterOf(), watched, at, calendar, { index });
}

/**
 * **所属変更の押す前の予告**: `at` に所属を変えると、下位領域を全て失って存在しなくなる上位領域（その上も）の計画。
 * 確定と同じ引き継ぎの計画 `carryPlans`（確定の前の記録 `histories` から作ったもの）どおりに、移す地物の記録の所属だけを
 * 行き先 `destination`（新しく作る上位領域なら、その置き場）へ差し替えた記録を作り、確定の前の記録との存在の差
 * （`existenceDiff`）から数える。幾何は回さない。
 *
 * 見るのは、移す地物が確定の年に指していた上位領域と、どこかの年にその上位領域である地物（下から順）。引き継ぎは所属が
 * 変わる記録で止まるので、新しい所属が効く区間に移す地物が指していた上位領域は、確定の年の上位領域だけ。
 * 存在するようになる上位領域（その年に存在しない行き先）は、ここでは言わない（`ui/reparent/outcome-preview.ts`）。
 */
export function planEmptiedParents(
  histories: readonly FeatureHistory[],
  carryPlans: readonly ParentCarryPlan[],
  destination: CarryDestination,
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const left = carryPlans.flatMap((plan) => (plan.oldParentId === undefined ? [] : [plan.oldParentId]));
  if (left.length === 0) return [];
  const moved = recordsWithMovedParents(histories, carryPlans, existingDestinationOf(destination), at, calendar);
  if (moved === histories) return [];
  const index = existenceIndexOf(histories, calendar);
  return emptiedPlansBetween(histories, moved, withAncestors(index, left), at, calendar, { index });
}

/**
 * 引き継ぎの計画 `plans` が新しい所属を書き込む記録（確定の年から、引き継ぎが止まる年の手前まで）の所属だけを
 * `newParentId` へ差し替えた記録（{@link planEmptiedParents} が存在状態の差分を取る対象）。確定の年に存在しない
 * 移動対象の地物については何も書き込まない。差し替える記録がなければ `histories` をそのまま返す。
 */
export function recordsWithMovedParents(
  histories: readonly FeatureHistory[],
  plans: readonly ParentCarryPlan[],
  newParentId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  let out = histories;
  for (const plan of plans) {
    if (plan.window.length === 0) continue;
    const index = out.findIndex((h) => h.featureId === plan.targetId);
    const history = index >= 0 ? out[index] : undefined;
    if (history === undefined) continue;
    const range: TimeInterval = { start: at, end: plan.stopsAt };
    const series = splitSeriesAtTimes(history.series, plan.targetId, boundariesOf([range]), calendar);
    let changed = false;
    const entries = series.entries.map((entry) => {
      if (!insideAny(entry.start, [range], calendar)) return entry;
      const features = entry.anchor.snapshot.features.map((f) =>
        isAreaFeature(f) && f.id === plan.targetId && f.parentId !== newParentId ? withChosenParentId(f, newParentId) : f,
      );
      if (features.every((f, k) => f === entry.anchor.snapshot.features[k])) return entry;
      changed = true;
      return withEntrySnapshot(entry, createAnchorSnapshot(features, entry.anchor.snapshot.vertices));
    });
    if (!changed) continue;
    const updated: FeatureHistory = { featureId: plan.targetId, series: { entries } };
    out = out.map((h, i) => (i === index ? updated : h));
  }
  return out;
}

/**
 * 地物 `featureId` が区間 `lost` に存在しなくなると、下位領域がいない間だけ存在しなくなる上位領域と、その区間
 * （重なりの解決で削る面が全域を失う年。`ui/consistency-resolution.ts`）。対象となるのは、`lost` の中で `featureId`
 * が指していた上位領域とその上位領域（上へたどれるすべて）のうち、編集前には下位領域が存在し、この編集で
 * 存在しなくなった年だけである。`histories` は **編集の前の記録**（所有者の答え 2026-11-22）。
 */
export function planIntervalEmptiedParents(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  lost: readonly TimeInterval[],
  calendar: Calendar,
): readonly EmptiedParentCut[] {
  if (lost.length === 0) return [];
  const roots = parentsWithin(histories, featureId, lost, calendar);
  if (roots.length === 0) return [];
  const index = existenceIndexOf(histories, calendar);
  // 見る相手: `roots` と、どこかの年にその上位領域になっている地物（上へたどれる全部。下から順）。
  const watched = [...withAncestors(index, roots)];
  const pointing = new Map(watched.map((id) => [id, existingChildIntervals(index, id)]));
  // B191: 子が指し続けていても、親の記録が途切れている年は既に不在（板にも消滅年を出さない）。
  // 形状を持つ末端地物の記録も削除しない。下位領域を持つ末端地物は不正な記録であり、削除すると
  // 形状ごと消えてしまう。
  const candidateOf = new Map(watched.map((id) => [
    id,
    intersectIntervals(
      mergeIntervals(pointing.get(id)!.map((p) => p.interval), calendar), aggregateRecordIntervals(index, id), calendar,
    ),
  ]));

  // 一緒に存在しなくなる上位領域は、それ自身が存在しない区間では下位領域に数えないので、変わらなくなるまで
  // 繰り返す（存在しない区間は広がるだけなので停止する。上限は念のため）。
  const lostOf = new Map<FeatureId, readonly TimeInterval[]>(watched.map((id) => [id, []]));
  for (let round = 0; round <= watched.length; round += 1) {
    let changed = false;
    for (const id of watched) {
      const kept = pointing.get(id)!.flatMap((p) => {
        let pieces: readonly TimeInterval[] = [p.interval];
        if (p.childId === featureId) pieces = subtractIntervals(pieces, lost, calendar);
        const childLost = lostOf.get(p.childId);
        if (childLost !== undefined) pieces = subtractIntervals(pieces, childLost, calendar);
        return pieces;
      });
      const gone = subtractIntervals(candidateOf.get(id)!, mergeIntervals(kept, calendar), calendar);
      if (subtractIntervals(gone, lostOf.get(id)!, calendar).length === 0) continue;
      lostOf.set(id, gone);
      changed = true;
    }
    if (!changed) break;
  }

  return watched.flatMap((id) => {
    const gone = lostOf.get(id)!;
    return gone.length === 0 ? [] : [{ featureId: id, lost: gone }];
  });
}

/**
 * `featureId` を `at` に載せている記録の、`at` から有効期間の終わりまでの区間。記録が無ければ undefined。確定処理が
 * 書き換える記録の範囲なので、その年に存在するかは問わない。記録は、結合の確定処理が結合対象を削除・書き
 * 換えするときと同じ方法（`findHistoryIn`）で検索する。
 */
export function recordWindowAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimeInterval | undefined {
  const found = findHistoryIn(histories, featureId);
  if (found === undefined) return undefined;
  const { entries } = found.history.series;
  const r = resolveAt(found.history.series, at, calendar);
  if (r.kind !== 'present' || !r.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return undefined;
  return { start: at, end: effectiveEnd(entries, entries.indexOf(r.entry), calendar) };
}

/**
 * `featureId` が、`intervals` と重なる記録で上位領域にしていた地物（検出順、重複なし）。結合で消える地物が
 * 存在しなくなる区間について、それを下位領域に持っていた上位領域を求める（重なりの解決計画）。
 */
export function parentsWithin(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  intervals: readonly TimeInterval[],
  calendar: Calendar,
): readonly FeatureId[] {
  const out = new Set<FeatureId>();
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      const self = entry.anchor.snapshot.features.find((f) => f.id === featureId);
      if (self?.parentId === undefined || self.parentId === featureId || out.has(self.parentId)) return;
      const record: TimeInterval = { start: entry.start, end: effectiveEnd(h.series.entries, i, calendar) };
      if (intersectIntervals([record], intervals, calendar).length > 0) out.add(self.parentId);
    });
  }
  return [...out];
}
