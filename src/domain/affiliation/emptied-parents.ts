// 所属変更で **下位領域を全て失って自動で消える上位領域** が、どの年に居なくなり、どの年に戻るか（B229）。
//
// **何が壊れていたか。** 自動で消える上位領域は、確定の年に効いていた記録からだけ消していた（次の記録の
// 手前まで）。だから、消えた州 X が後の年の記録（別の国が下位領域に入る年）で再び現れると、
//   - 国 A に後の記録が無ければ、A はその先ずっと居ないので、X は居ない A を指したままになった。
//   - 国 A に後の記録がたまたまあれば、A はその年から戻り、X は A の下のままだった。
// 上位領域の側に後の記録があるかどうか（上位領域の錨に写っただけの記録でも）で結果が変わり、利用者からは
// 理由が見えない。
//
// **規則**（所有者の答え 2026-11-22「下位領域が戻る年に、消えた上位領域も戻す」）:
//
// > 自動で消える上位領域は、確定の年から先、**下位領域が居ない間だけ** 居ない。下位領域が戻る年に、
// > 編集の前の記録どおりに戻る。
//
// 戻った上位領域の姿（名前・色・種別ラベル・所属）は、**編集の前にその年に効いていた記録** のもの。消える前の
// 記録がそのまま続いていた年なら消える前の姿、上位領域の後の記録の年ならその記録の姿になる（素性の欄の
// 引き継ぎ `editing/carry-forward.ts` と同じく、後の記録は書き換えない）。戻った上位領域は自分の上位領域を
// 指すので、その上位領域も同じ規則で戻る（連合 ＞ 国 ＞ 州のつながりが残る）。集約地物は形を持たない
// （形は下位領域の和）ので、戻すときに形や直轄領は作らない。直轄領を持つ集約地物は、直轄領が下位領域に
// 残るので自動で消える対象にならない。
//
// 居ない区間の決め方（{@link planEmptiedParents}）:
//   1. 確定の年に効いていた記録が続く間は、下位領域が居ない年。
//   2. その後の記録では、編集の前には下位領域が居て、この確定で居なくなった年（編集の前から下位領域の
//      居ない年には触らない）。
// 下位領域が居るかは、編集の前の記録の所属から数える。移す地物は、新しい所属が効く区間
// （`parent-carry.ts` の `window`）では元の上位領域の下に居ない。一緒に消える上位領域は、それ自身が居ない
// 区間では下位領域に数えない（下から順に決まる）。
//
// 押す前の板の予告（`ui/reparent/carry-notice.ts`）と確定（`applyAffiliationProposal`）は、同じ
// {@link planEmptiedParents} を確定の前の記録に当てて数える（教訓 5.26 / 5.29）。
//
// 純粋（I/O・時計・乱数なし）。時刻の比べは `compare` 1 本（教訓 5.16）。

import { FEATURE_KIND, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

import {
  effectiveEnd,
  insideAny,
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from './interval-edit';
import type { ParentCarryPlan } from './parent-carry';

/**
 * その年の地物 `features` のうち、`targetIds` を別の上位領域へ移すと **下位領域を全て失う集約地物**
 * （空になった集約地物の上位領域も、それで空になれば含める。下から順）。`gainingParentId` は、この操作で
 * 下位領域を得る既にある地物（行き先。新しく作る上位領域なら、その置き場）で、空にならない。もともと
 * 下位領域を持たない集約地物は数えない。
 */
export function aggregatesEmptiedByMove(
  features: readonly Feature[],
  targetIds: Iterable<FeatureId>,
  gainingParentId: FeatureId | undefined,
): readonly FeatureId[] {
  const gone = new Set<FeatureId>(targetIds);
  const childrenOf = new Map<FeatureId, FeatureId[]>();
  for (const f of features) {
    if (f.parentId === undefined || f.parentId === f.id) continue;
    const list = childrenOf.get(f.parentId);
    if (list === undefined) childrenOf.set(f.parentId, [f.id]);
    else list.push(f.id);
  }
  const out: FeatureId[] = [];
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

/** 自動で消える上位領域 1 件の計画。 */
export interface EmptiedParentPlan {
  readonly featureId: FeatureId;
  /** 居なくなる区間（確定の年から先。古い順で重ならない）。 */
  readonly lost: readonly TimeInterval[];
  /** 下位領域が戻るので再び現れる最初の年。戻らなければ null。 */
  readonly returnsAt: TimePoint | null;
}

/**
 * `at` に所属を変えると自動で消える上位領域 `emptiedIds` それぞれの、居なくなる区間と戻る年（先頭の注記）。
 * `histories` は **確定の前の記録**、`carryPlans` は同じ記録から作った移す地物の引き継ぎの計画。
 */
export function planEmptiedParents(
  histories: readonly FeatureHistory[],
  emptiedIds: Iterable<FeatureId>,
  carryPlans: readonly ParentCarryPlan[],
  at: TimePoint,
  calendar: Calendar,
): readonly EmptiedParentPlan[] {
  const emptied = [...new Set<FeatureId>(emptiedIds)];
  if (emptied.length === 0) return [];
  const windowOf = new Map<FeatureId, readonly TimeInterval[]>();
  for (const plan of carryPlans) windowOf.set(plan.targetId, plan.window);

  // 編集の前の記録を 1 度だけ歩いて、消える上位領域ごとに、居た区間と、それを指していた地物の区間を集める。
  const presence = new Map<FeatureId, TimeInterval[]>();
  const pointing = new Map<FeatureId, { readonly childId: FeatureId; readonly interval: TimeInterval }[]>();
  for (const id of emptied) {
    presence.set(id, []);
    pointing.set(id, []);
  }
  for (const h of histories) {
    h.series.entries.forEach((entry, i) => {
      const end = effectiveEnd(h.series.entries, i, calendar);
      if (end !== null && compare(entry.start, end, calendar) >= 0) return;
      const interval: TimeInterval = { start: entry.start, end };
      for (const f of entry.anchor.snapshot.features) {
        presence.get(f.id)?.push(interval);
        if (f.parentId !== undefined && f.parentId !== f.id) {
          pointing.get(f.parentId)?.push({ childId: f.id, interval });
        }
      }
    });
  }

  const fromAt: readonly TimeInterval[] = [{ start: at, end: null }];
  /** 規則 1・2 の「下位領域が居なければ居なくなる」区間（下位領域が居る年を引く前）。 */
  const candidateOf = new Map<FeatureId, readonly TimeInterval[]>();
  for (const id of emptied) {
    const atRecord = presence.get(id)!.find((iv) => insideAny(at, [iv], calendar));
    const hadChildren = intersectIntervals(
      mergeIntervals(pointing.get(id)!.map((p) => p.interval), calendar),
      fromAt,
      calendar,
    );
    candidateOf.set(
      id,
      mergeIntervals(
        atRecord === undefined ? hadChildren : [{ start: at, end: atRecord.end }, ...hadChildren],
        calendar,
      ),
    );
  }

  // 一緒に消える上位領域は、それ自身が居ない区間では下位領域に数えないので、変わらなくなるまで繰り返す
  // （居ない区間は広がるだけなので止まる。上限は念のため）。
  const lostOf = new Map<FeatureId, readonly TimeInterval[]>(emptied.map((id) => [id, []]));
  for (let round = 0; round <= emptied.length; round += 1) {
    let changed = false;
    for (const id of emptied) {
      const withChildren = mergeIntervals(
        pointing.get(id)!.flatMap((p) => {
          let pieces: readonly TimeInterval[] = [p.interval];
          const window = windowOf.get(p.childId);
          if (window !== undefined) pieces = subtractIntervals(pieces, window, calendar);
          const childLost = lostOf.get(p.childId);
          if (childLost !== undefined) pieces = subtractIntervals(pieces, childLost, calendar);
          return pieces;
        }),
        calendar,
      );
      const lost = subtractIntervals(candidateOf.get(id)!, withChildren, calendar);
      if (subtractIntervals(lost, lostOf.get(id)!, calendar).length === 0) continue;
      lostOf.set(id, lost);
      changed = true;
    }
    if (!changed) break;
  }

  return emptied.map((id) => {
    const lost = lostOf.get(id)!;
    const after = subtractIntervals(mergeIntervals(presence.get(id)!, calendar), lost, calendar);
    const back = lost.length === 0 ? undefined : after.find((iv) => compare(iv.start, at, calendar) > 0);
    return { featureId: id, lost, returnsAt: back === undefined ? null : back.start };
  });
}
