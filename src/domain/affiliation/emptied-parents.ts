// **下位領域を全て失った上位領域** が、どの年に居なくなり、どの年に戻るか（B229）。
//
// **規則**（所有者の答え 2026-11-22「下位領域が戻る年に、消えた上位領域も戻す」と、2026-12-11「自動の消滅は記録せず、
// 表示のたびに読み取る」）:
//
// > 下位領域を全て失った上位領域は、**下位領域が居ない間だけ** 存在しない。下位領域が戻る年に、記録どおりに存在する。
//
// 確定の種類ごとの扱い:
//
// - **所属変更・形を無くす確定・存続期間の編集** は、上位領域の記録を切らない。その年に存在しないことは読む側が決める
//   （`hierarchy/existence.ts`）。押す前の予告は、確定の前後の **存在の差**（`existenceDiff`）から数える。
//   - 所属変更の予告（{@link planEmptiedParents}）は、確定と同じ引き継ぎの計画どおりに、移す地物の記録の所属だけを
//     行き先へ差し替えた記録を作り、確定の前の記録との存在の差を取る。幾何は回さない。確定の後の記録との存在の差と
//     同じになる（`ui/reparent/move-notice-matches-commit.property.test.tsx`）。
//   - 形を無くす確定の予告（{@link emptiedPlansAfterVanish}。`ui/vertex-delete.ts`）は、確定そのものを当てた記録との
//     存在の差を取る。
//   - どちらも {@link emptiedPlansOfChanges} で計画の形にして、同じ文にする。
// - **合体（結合）・重なりの解決・全部の年からの削除** は、まだ上位領域の記録を、居ない区間だけ切る
//   （`editing/parent-settle.ts` の `cutEmptiedParents`）。居ない区間は {@link planEmptiedParentsOf} が、確定の前の記録の
//   下位領域の出入りから決める（問 2 の段 Q2-9c・Q2-10 で、切らない形に替える）。
//   1. 確定の年に効いていた記録が続く間は、下位領域が居ない年。
//   2. その後の記録では、編集の前には下位領域が居て、この確定で居なくなった年（編集の前から下位領域の居ない年には
//      触らない）。
//   - 一緒に消える上位領域は、それ自身が居ない区間では下位領域に数えない（下から順に決まる）。
//   - 消える上位領域の、そのまた上位領域（確定の年には消えないもの。ほかの下位領域が居る連合）も、規則 2 で見る。
//   - 合体: 結合で消える地物は、結合で居なくなる区間（`merge/later-anchors.ts` の `planMergeTargetFates`。B218）だけ
//     元の上位領域の下に居なくなり、結果の地物は確定の年からずっと行き先の下に居る（{@link planMergeEmptiedParents}。
//     B243）。ダイアログの予告（`ui/merge/merge-emptied-notice.ts`）と確定（`applyMergeProposal`）が同じ 1 本を通る。
//   - 重なりの解決で削る面が全域を失う年（`ui/consistency-resolution.ts` の `cutAdjustExistence`）:
//     {@link planIntervalEmptiedParents}。
//   - 削除の掃除で一部の年の記録からだけ外れた集約地物（`deletion/bundle.ts`）: {@link planVanishEmptiedParents}。
//
// 戻った上位領域の姿（名前・色・種別ラベル・所属）は、**編集の前にその年に効いていた記録** のもの。集約地物は形を
// 持たない（形は下位領域の和）ので、戻すときに形や直轄領は作らない。直轄領を持つ集約地物は、直轄領が下位領域に
// 残るので対象にならない。
//
// 純粋（I/O・時計・乱数なし）。時刻の比べは `compare` 1 本（教訓 5.16）。

import { createAnchorSnapshot } from '../anchor';
import { effectiveEnd, resolveAt, withEntrySnapshot } from '../anchor-series';
import { featureRecordAtIn, findHistoryContainingIn } from '../editing/containing-history';
import { FEATURE_KIND, withChosenParentId, type Feature } from '../feature';
import {
  aggregateRecordIntervals,
  existenceDiff,
  existingChildIntervals,
  existingSliceAt,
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
import { existingDestinationOf, type CarryDestination, type ParentCarryPlan } from './parent-carry';
import { withAncestors } from './vacated-aggregates';

/** その年の地物 `features` の、上位領域ごとの下位領域（`parentId` から数える）。 */
function childrenByParent(features: readonly Feature[]): ReadonlyMap<FeatureId, readonly FeatureId[]> {
  const childrenOf = new Map<FeatureId, FeatureId[]>();
  for (const f of features) {
    if (f.parentId === undefined || f.parentId === f.id) continue;
    const list = childrenOf.get(f.parentId);
    if (list === undefined) childrenOf.set(f.parentId, [f.id]);
    else list.push(f.id);
  }
  return childrenOf;
}

/**
 * その年の地物 `features` のうち、**合体（結合）の前から下位領域を 1 件も持たない集約地物**（読み込みの検査が
 * 「下位領域の無い集約地物」と言う、壊れた記録）。合体の確定は、その年の階層を検査に通すために、これも
 * 一緒に消す（{@link aggregatesEmptiedByMove} が含める）。`gainingParentId`（この操作で下位領域を得る地物）は
 * 空でなくなるので含めない。合体のダイアログは、これを「下位領域を全て失う」ものとは別の文で言う。
 */
export function aggregatesAlreadyEmpty(
  features: readonly Feature[],
  gainingParentId: FeatureId | undefined,
): readonly FeatureId[] {
  const childrenOf = childrenByParent(features);
  return features.flatMap((f) =>
    f.kind === FEATURE_KIND.Aggregate && f.id !== gainingParentId && !childrenOf.has(f.id) ? [f.id] : [],
  );
}

/**
 * その年の地物 `features` のうち、結ぶ対象 `targetIds` が居なくなると **自動で消える集約地物**: 下位領域を
 * 全て失うもの（空になった集約地物の上位領域も、それで空になれば含める。下から順）と、もともと下位領域を
 * 持たないもの（{@link aggregatesAlreadyEmpty}。先頭に並ぶ）。`gainingParentId` は、この操作で下位領域を
 * 得る既にある地物（結果の地物の上位領域。新しく作るなら、その置き場）で、空にならない。
 *
 * 合体（結合）の提案（`merge/proposal.ts`）とダイアログの予告（`ui/merge`）が、この 1 本で数える。所属変更は使わない
 * （下位領域を全て失った集約地物の記録を消さず、予告は存在の差から数える。{@link planEmptiedParents}・
 * `preview.ts` の `aggregatesAbsentAfterMove`）。
 */
export function aggregatesEmptiedByMove(
  features: readonly Feature[],
  targetIds: Iterable<FeatureId>,
  gainingParentId: FeatureId | undefined,
): readonly FeatureId[] {
  const alreadyEmpty = aggregatesAlreadyEmpty(features, gainingParentId);
  return [...alreadyEmpty, ...aggregatesEmptiedUpward(features, [...targetIds, ...alreadyEmpty], gainingParentId)];
}

/**
 * その年の地物 `features` のうち、`goneIds` が居なくなると下位領域を全て失う集約地物（空になった集約地物の
 * 上位領域も、それで空になれば含める。下から順）。`gainingParentId` は空にならない。
 */
function aggregatesEmptiedUpward(
  features: readonly Feature[],
  goneIds: Iterable<FeatureId>,
  gainingParentId: FeatureId | undefined,
): readonly FeatureId[] {
  const childrenOf = childrenByParent(features);
  const out: FeatureId[] = [];
  const gone = new Set<FeatureId>(goneIds);
  for (let changed = true; changed; ) {
    changed = false;
    for (const f of features) {
      if (f.kind !== FEATURE_KIND.Aggregate || f.id === gainingParentId || gone.has(f.id)) continue;
      const children = childrenOf.get(f.id);
      if (children === undefined || !children.every((c) => gone.has(c))) continue;
      gone.add(f.id);
      out.push(f.id);
      changed = true;
    }
  }
  return out;
}

/** 下位領域が居ない間だけ居なくなる上位領域 1 件の計画。 */
export interface EmptiedParentPlan {
  readonly featureId: FeatureId;
  /** 確定の年に自動で消える上位領域か（false は、その上位領域で、後の年にだけ下位領域が居なくなるもの）。 */
  readonly emptiedAtStart: boolean;
  /** 居なくなる区間（確定の年から先。古い順で重ならない）。 */
  readonly lost: readonly TimeInterval[];
  /**
   * 居なくなった後、下位領域が戻るので再び現れる年（古い順）。居なくなる区間が複数あれば、そのたびに戻る年を
   * 並べる（B339）。戻らない区間については何も並べない。区間の終わりとは限らない（編集の前から居ない年を挟んで
   * 戻る形では、戻る年は区間の終わりより後）。
   */
  readonly returns: readonly TimePoint[];
}

/**
 * 確定の前後の存在の差 `changes`（`hierarchy/existence.ts` の `existenceDiff`）を、存在しなくなる区間を持つ地物ごとの
 * 計画の形にする。`at`（確定の年）から存在しなくなるものは `emptiedAtStart`。再び現れる年は、その区間の後・次の区間の
 * 前に存在し始める年だけ（存在しないまま次の区間に入るなら、戻ったことにならない）。予告の文
 * （`ui/reparent/carry-notice.ts` の `emptiedParentLines`）へ渡す。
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
 * （下から順）。上位領域を指していない地物では、確定を当てずに空を返す。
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
  return emptiedPlansOfChanges(
    existenceDiff(index, existenceIndexOf(afterOf(), calendar), withAncestors(index, left)),
    at,
    calendar,
  );
}

/** 計画のうち、居なくなる区間のある上位領域。 */
export function emptiedIdsOf(plans: readonly EmptiedParentPlan[]): readonly FeatureId[] {
  return plans.filter((plan) => plan.lost.length > 0).map((plan) => plan.featureId);
}

/**
 * 下位領域の出入り（{@link planEmptiedParentsOf} に渡す）。`leaving` は、移す地物ごとに、編集の前の所属の
 * 下に居なくなる区間。`gaining` は、この確定で下位領域を得る既にある地物と、得ている区間。`untouched` は、
 * 上位領域としてたどらない地物（結合で消える結ぶ対象。確定が自分で区間を切る）。`roots` は、確定の年には消えないが
 * 規則 2 で見る地物（結合で消える地物の元の上位領域。B243。存続期間の編集で居なくなる地物の上位領域。
 * {@link planIntervalEmptiedParents}）。その上位領域（上へたどれる全部）も見る。
 */
interface EmptiedParentMoves {
  readonly leaving: ReadonlyMap<FeatureId, readonly TimeInterval[]>;
  readonly gaining?: { readonly featureId: FeatureId; readonly during: readonly TimeInterval[] };
  readonly untouched?: ReadonlySet<FeatureId>;
  readonly roots?: readonly FeatureId[];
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
  index: ExistenceIndex = existenceIndexOf(histories, calendar),
): readonly EmptiedParentPlan[] {
  const left = carryPlans.flatMap((plan) => (plan.oldParentId === undefined ? [] : [plan.oldParentId]));
  if (left.length === 0) return [];
  const moved = recordsWithMovedParents(histories, carryPlans, existingDestinationOf(destination), at, calendar);
  if (moved === histories) return [];
  return emptiedPlansOfChanges(
    existenceDiff(index, existenceIndexOf(moved, calendar), withAncestors(index, left)),
    at,
    calendar,
  );
}

/**
 * 引き継ぎの計画 `plans` が新しい所属を書く記録（確定の年から、引き継ぎが止まる年の手前まで）の所属だけを
 * `newParentId` へ差し替えた記録（{@link planEmptiedParents} が存在の差を取る相手）。確定の年に居ない移す地物は
 * 何も書かない。差し替える記録が無ければ `histories` を返す。
 */
function recordsWithMovedParents(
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
        f.id === plan.targetId && f.parentId !== newParentId ? withChosenParentId(f, newParentId) : f,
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
 * **結ぶ** の確定で自動で消える上位領域 `emptiedIds`（`aggregatesEmptiedByMove` で数えたもの）の計画。
 * 結ぶ対象は、`leaving`（`merge/later-anchors.ts` の `planMergeLater`）の区間だけ元の上位領域の下に居なくなる
 * （結合で消える地物は居なくなる区間、結合の後も続く混在の結合の末端は結果地物の下へ移る区間）。`leaving` に
 * 無い結ぶ対象は、`at` に効いていた記録の間だけ居なくなる。結果の地物は `at` からずっと `gainingId`（結果の地物の
 * 上位領域。新しく作るなら、その置き場。無ければ最上位）の下に居る。結合で消える結ぶ対象 `endingIds`
 * （`mergeEndingTargets`）は計画に入れない（確定が自分で区間を切る）。`leaving` に載せた結ぶ対象の元の上位領域
 * （`at` の所属）は、確定の年に消えなくても規則 2 で見る（B243。後の年に下位領域が 1 件も居なくなる年だけ居なくなる）。
 * **結合の後も続く結ぶ対象（混在の結合の末端）は、ほかの上位領域と同じに見る。** 後の年に集約地物になって、結合で
 * 消える地物だけを下位領域に持つ年は、その年から居なくなり、それだけを下位領域に持つ上位領域も一緒に居なくなる。
 * 見ないと、下位領域の無い記録だけの上位領域が、どの年にも存在しないまま残る。`histories` は **確定の前の記録**。
 */
export function planMergeEmptiedParents(
  histories: readonly FeatureHistory[],
  emptiedIds: Iterable<FeatureId>,
  targetIds: readonly FeatureId[],
  endingIds: readonly FeatureId[],
  gainingId: FeatureId | undefined,
  at: TimePoint,
  calendar: Calendar,
  leavingOf: ReadonlyMap<FeatureId, readonly TimeInterval[]> = new Map(),
): readonly EmptiedParentPlan[] {
  const leaving = new Map<FeatureId, readonly TimeInterval[]>();
  const roots: FeatureId[] = [];
  for (const targetId of targetIds) {
    const planned = leavingOf.get(targetId);
    const window = recordWindowAt(histories, targetId, at, calendar);
    if (planned !== undefined) leaving.set(targetId, planned);
    else if (window !== undefined) leaving.set(targetId, [window]);
    if (planned === undefined) continue;
    const parentId = featureRecordAtIn(histories, targetId, at, calendar)?.parentId;
    if (parentId !== undefined) roots.push(parentId);
    // 居なくなる区間の中の後の年の錨で指していた上位領域も見る（3400 年の錨で上位領域 Q の下へ入る郡 X を結合した年で
    // 終わらせると、Q はその年から X を失う）。
    for (const laterParentId of parentsWithin(histories, targetId, planned, calendar)) roots.push(laterParentId);
  }
  const untouched = new Set<FeatureId>(endingIds);
  return planEmptiedParentsOf(
    histories,
    emptiedIds,
    gainingId === undefined
      ? { leaving, untouched, roots }
      : { leaving, untouched, roots, gaining: { featureId: gainingId, during: [{ start: at, end: null }] } },
    at,
    calendar,
  );
}

/**
 * **形を無くして `at` の年から居なくなる地物** `featureId`（頂点の削除で形が成り立たなくなる・穴・飛び地の道具で
 * 最後の外周を削除する。バグ狩り 6 回目の H2）で、下位領域を全て失って自動で消える上位領域の計画（FR-35）。
 * 削除の確定（`applyEditProposal` の削除の写し）は `at` に効いていた記録だけを書き換えるので、地物はその記録の間だけ
 * 上位領域の下に居なくなり、後の記録で再び現れれば、そこからは元の上位領域の下に戻る（B176）。行き先は無い。
 * 消える上位領域は `at` の年に存在する地物から下から順に数える（所属変更・結ぶと同じ数え方）。
 * 確定の年に消えない上位領域（兄弟が居る）も、居なくなる区間の後の年に下位領域が居なくなる間だけ居なくなる（規則 2。
 * {@link planIntervalEmptiedParents} と同じ起点の取り方）。その計画は `emptiedAtStart` が false。
 * 押す前の板の予告（`ui/vertex-delete.ts`）と確定が、この 1 本を確定の前の記録 `histories` に当てる。
 */
export function planVanishEmptiedParents(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const window = recordWindowAt(histories, featureId, at, calendar);
  if (window === undefined) return [];
  const { features } = existingSliceAt(histories, at, calendar);
  const emptied = aggregatesEmptiedUpward(features, [featureId], undefined);
  // 確定の年には兄弟が居て消えない上位領域も、居なくなる区間の後の年に下位領域が 1 件も居なくなるなら、その間だけ
  // 居なくなる（規則 2。審査の指摘: 兄弟が先に居なくなっていると、確定の年の断面だけでは見えない）。見る起点は、
  // 結ぶと同じく、居なくなる区間でこの地物が指していた上位領域（{@link parentsWithin}）。
  const roots = parentsWithin(histories, featureId, [window], calendar);
  return planEmptiedParentsOf(
    histories,
    emptied,
    { leaving: new Map([[featureId, [window]]]), roots },
    at,
    calendar,
  );
}

/**
 * 地物 `featureId` が区間 `lost` に居なくなると、下位領域が居ない間だけ居なくなる上位領域の計画（重なりの解決で
 * 削る面が全域を失う年。`ui/consistency-resolution.ts`）。
 * 見るのは、`lost` の中で `featureId` が指していた上位領域と、その上位領域（上へたどれる全部）で、規則 2（編集の
 * 前には下位領域が居て、この編集で居なくなった年）だけで決める。確定の年に自動で消える上位領域という区別は
 * 無い（`emptiedAtStart` はどれも false）。編集の前から下位領域の居ない年には触らない。`histories` は **編集の前の
 * 記録**。規則は所属変更・結ぶと同じ（所有者の答え 2026-11-22）。
 */
export function planIntervalEmptiedParents(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  lost: readonly TimeInterval[],
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const first = lost[0];
  if (first === undefined) return [];
  // `lost` の中で指していた上位領域は、結ぶが消える地物の元の上位領域を数えるのと同じ 1 本で数える（教訓 §5.44）。
  const roots = parentsWithin(histories, featureId, lost, calendar);
  return planEmptiedParentsOf(
    histories,
    [],
    { leaving: new Map([[featureId, lost]]), roots },
    first.start,
    calendar,
  );
}

/**
 * `featureId` を `at` に載せている記録の、`at` から効く終わりまでの区間。記録が無ければ undefined。確定が書き換える
 * 記録の範囲なので、その年に存在するかは問わない（存在するかで数えるのは {@link planEmptiedParentsOf}）。記録は、結ぶの
 * 確定が結ぶ対象を消す・書き換えるときと同じ探し方（`findHistoryContainingIn`）で引く。結ぶの確定は、結ぶ対象の
 * 元の上位領域の子の並びを揃える範囲もこれで取る。
 */
export function recordWindowAt(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): TimeInterval | undefined {
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  if (found === undefined) return undefined;
  const { entries } = found.history.series;
  const r = resolveAt(found.history.series, at, calendar);
  // 探し方の最後の段（その年にはどこにも居ないときの自分の系列）は、居ないものとして扱う。
  if (r.kind !== 'present' || !r.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return undefined;
  return { start: at, end: effectiveEnd(entries, entries.indexOf(r.entry), calendar) };
}

/**
 * `featureId` が、`intervals` と重なる記録で上位領域にしていた地物（見つけた順。重複なし）。結合で消える地物の居なくなる
 * 区間で、それを下位領域に持っていた上位領域を数える（自動で消える上位領域の計画と、確定が子の並びを揃える相手）。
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

/**
 * 自動で消える上位領域 `emptiedIds` と、その上位領域（上へたどれる全部）のうち、居なくなる区間のあるものの
 * 計画（先頭の注記）。`emptiedIds` の分は区間が空でも返す。`histories` は **確定の前の記録**、`moves` は
 * 同じ記録から数えた下位領域の出入り。
 */
function planEmptiedParentsOf(
  histories: readonly FeatureHistory[],
  emptiedIds: Iterable<FeatureId>,
  moves: EmptiedParentMoves,
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const untouched = moves.untouched ?? new Set<FeatureId>();
  const emptiedSet = new Set<FeatureId>([...emptiedIds].filter((id) => !untouched.has(id)));
  const roots = (moves.roots ?? []).filter((id) => !untouched.has(id) && !emptiedSet.has(id));
  if (emptiedSet.size === 0 && roots.length === 0) return [];
  const windowOf = moves.leaving;

  // 見る相手: 自動で消える上位領域と、どこかの年にその上位領域になっている地物（上へたどれる全部。下から順）。
  const parentsOf = new Map<FeatureId, Set<FeatureId>>();
  for (const h of histories) {
    for (const entry of h.series.entries) {
      for (const f of entry.anchor.snapshot.features) {
        if (f.parentId === undefined || f.parentId === f.id) continue;
        const set = parentsOf.get(f.id);
        if (set === undefined) parentsOf.set(f.id, new Set([f.parentId]));
        else set.add(f.parentId);
      }
    }
  }
  const watched = [...new Set<FeatureId>([...emptiedSet, ...roots])];
  const watchedSet = new Set<FeatureId>(watched);
  for (let i = 0; i < watched.length; i += 1) {
    for (const parentId of parentsOf.get(watched[i]!) ?? []) {
      if (watchedSet.has(parentId) || untouched.has(parentId)) continue;
      watchedSet.add(parentId);
      watched.push(parentId);
    }
  }

  const index = existenceIndexOf(histories, calendar);
  const pointing = new Map(watched.map((id) => [id, existingChildIntervals(index, id)]));

  // 下位領域を得る地物と、そこから記録の所属を上へたどれる地物が、この確定で存在する区間。行き先は確定の前には存在しない
  // 国でもよい（問 2 の段 Q2-11a）ので、確定の前の存在だけで数えると、その上の連合が下位領域を失ったことになる。
  const gainedOf = new Map<FeatureId, readonly TimeInterval[]>();
  const gain = (id: FeatureId, during: readonly TimeInterval[]): void => {
    const known = gainedOf.get(id) ?? [];
    const added = subtractIntervals(during, known, calendar);
    if (added.length === 0) return;
    gainedOf.set(id, mergeIntervals([...known, ...added], calendar));
    for (const { parentId, interval } of index.spansOf.get(id) ?? []) {
      if (parentId !== undefined) gain(parentId, intersectIntervals(added, [interval], calendar));
    }
  };
  if (moves.gaining !== undefined) gain(moves.gaining.featureId, moves.gaining.during);

  const fromAt: readonly TimeInterval[] = [{ start: at, end: null }];
  /** 規則 1・2 の「下位領域が居なければ居なくなる」区間（下位領域が居る年を引く前）。 */
  const candidateOf = new Map<FeatureId, readonly TimeInterval[]>();
  for (const id of watched) {
    // 規則 1（確定の年に効いていた記録）は、確定の年に自動で消える上位領域だけ。
    const atRecord = emptiedSet.has(id) ? recordWindowAt(histories, id, at, calendar) : undefined;
    const hadChildren = intersectIntervals(
      mergeIntervals(pointing.get(id)!.map((p) => p.interval), calendar),
      fromAt,
      calendar,
    );
    const candidate = mergeIntervals(
      atRecord === undefined ? hadChildren : [{ start: at, end: atRecord.end }, ...hadChildren],
      calendar,
    );
    // B191: 子が指し続けていても、親の記録が途切れている年は既に不在（板にも消滅年を出さない）。
    // 形を持つ末端の記録も切らない。下位領域を持つ末端は壊れた記録で、切ると形ごと消える。
    // 所属変更・結ぶ・形の消滅・存続期間の編集は同じ絞りを通す。
    candidateOf.set(id, intersectIntervals(candidate, aggregateRecordIntervals(index, id), calendar));
  }

  // 一緒に居なくなる上位領域は、それ自身が居ない区間では下位領域に数えないので、変わらなくなるまで繰り返す
  // （居ない区間は広がるだけなので止まる。上限は念のため）。
  const lostOf = new Map<FeatureId, readonly TimeInterval[]>(watched.map((id) => [id, []]));
  for (let round = 0; round <= watched.length; round += 1) {
    let changed = false;
    for (const id of watched) {
      const kept = pointing.get(id)!.flatMap((p) => {
        let pieces: readonly TimeInterval[] = [p.interval];
        const window = windowOf.get(p.childId);
        if (window !== undefined) pieces = subtractIntervals(pieces, window, calendar);
        const childLost = lostOf.get(p.childId);
        if (childLost !== undefined) pieces = subtractIntervals(pieces, childLost, calendar);
        return pieces;
      });
      const withChildren = mergeIntervals([...kept, ...(gainedOf.get(id) ?? [])], calendar);
      const lost = subtractIntervals(candidateOf.get(id)!, withChildren, calendar);
      if (subtractIntervals(lost, lostOf.get(id)!, calendar).length === 0) continue;
      lostOf.set(id, lost);
      changed = true;
    }
    if (!changed) break;
  }

  return watched.flatMap((id) => {
    const lost = lostOf.get(id)!;
    const emptiedAtStart = emptiedSet.has(id);
    if (lost.length === 0) return emptiedAtStart ? [{ featureId: id, emptiedAtStart, lost, returns: [] }] : [];
    const after = subtractIntervals(existenceIntervals(index, id), lost, calendar);
    // 区間ごとに、その区間の後・次の区間の前に存在し始める年が「戻る年」。編集の前から居ない年を挟む形では
    // 区間の終わりより後になり、存在しないまま次の区間に入る形では戻ったことにならない。
    const returns = lost.flatMap((iv, i) => {
      const nextLost = lost[i + 1];
      const back = after.find(
        (a) =>
          compare(a.start, iv.start, calendar) > 0 &&
          (nextLost === undefined || compare(a.start, nextLost.start, calendar) < 0),
      );
      return back === undefined ? [] : [back.start];
    });
    return [{ featureId: id, emptiedAtStart, lost, returns }];
  });
}

/**
 * 計画 `plans` どおりに居ない区間を切った上位領域と、**切った区間に** その上位領域だったもの。確定は、これらの
 * 子の並びを年ごとの実際の所属に揃える（消えない上位領域の後の記録の子の並びから、居ない年の分を外す）。
 * 切った区間と重ならない年にだけ上位領域だった地物（国が昔属していた連合）は、子の並びが変わらないので
 * 入れない。
 * `historiesBefore` は確定の前の記録。所属変更と結ぶの確定が同じ 1 本を使う。
 */
export function parentsToResyncAfterCut(
  historiesBefore: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  calendar: Calendar,
): ReadonlySet<FeatureId> {
  return new Set<FeatureId>([
    ...plans.map((p) => p.featureId),
    ...childrenToResyncAfterCut(historiesBefore, plans, calendar).keys(),
  ]);
}

/**
 * 計画 `plans` どおりに居ない区間を切った地物ごとに、**切った区間に** その上位領域だったものと、その下で居なく
 * なった切った地物（上位領域 → 切った下位領域）。{@link parentsToResyncAfterCut} の上位領域の側はこれから取る。
 * 結ぶの確定は、この組の子の出入りだけを揃える（`syncAggregateChildIds` の `onlyChildren`）。上位領域自身が
 * 切られるときも組を作る（その上位領域が先に戻る年の記録から、まだ居ない下位領域を外す）。
 */
export function childrenToResyncAfterCut(
  historiesBefore: readonly FeatureHistory[],
  plans: readonly EmptiedParentPlan[],
  calendar: Calendar,
): ReadonlyMap<FeatureId, ReadonlySet<FeatureId>> {
  const lostOf = new Map<FeatureId, readonly TimeInterval[]>(plans.map((p) => [p.featureId, p.lost]));
  const out = new Map<FeatureId, Set<FeatureId>>();
  for (const h of historiesBefore) {
    h.series.entries.forEach((entry, i) => {
      for (const f of entry.anchor.snapshot.features) {
        const lost = f.parentId === undefined ? undefined : lostOf.get(f.id);
        if (f.parentId === undefined || lost === undefined || out.get(f.parentId)?.has(f.id) === true) continue;
        const record: TimeInterval = { start: entry.start, end: effectiveEnd(h.series.entries, i, calendar) };
        if (intersectIntervals([record], lost, calendar).length === 0) continue;
        const set = out.get(f.parentId);
        if (set === undefined) out.set(f.parentId, new Set([f.id]));
        else set.add(f.id);
      }
    });
  }
  return out;
}
