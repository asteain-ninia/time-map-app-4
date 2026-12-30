// 保存の前の確認。開き直すと地物が失われるファイルを、アプリが書かないようにする。
//
// 保存を止めるもの:
//
// 1. 持ち主の居ない歴史。中に載っている地物の記録は、次に開いたときの修復で消えることがある。
// 2. どの年にも存在しない上位領域を指す記録。
//
// 利用者に聞くもの（次に開くと、修復を聞かれる形）:
//
// 3. 所属が輪になっている、末端地物が下位領域を持つ、など。判定は読み込みと同じ
//    `checkHierarchyOverTime`。
// 4. どの年にも存在しない記録。判定は読み込みと同じ `neverExistingRecords`。
//
// 3 と 4 で保存を止めると、直せない利用者が保存できなくなる。そこで、
// どの地物が何年にどうなっているかを見せて、［このまま保存する］か［キャンセル］を選んでもらう。
//
// 上位領域がその年に存在しないだけの記録は、止めも聞きもしない。その年は最上位と読む。

import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import { stringTupleKey, type FeatureId } from '../ids';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { seriesCarriesOwner } from '../editing/ownerless-history';
import { featureIdsInAnyAnchor, recordsWithVanishedParent } from '../affiliation/vanished-references';

import {
  INCONSISTENCY,
  NEVER_EXISTS_DETAIL,
  SHAPE_DETAIL_LEAF_WITH_CHILDREN,
  checkHierarchyOverTime,
  neverExistingRecords,
} from './consistency';
import { leafWithChildrenCannotSettle } from './repair';
import type { DomainProject } from './serialize';
import { PERSISTENCE_MESSAGES } from './messages';

/** 保存前に見つかった問題の種類。 */
export const PRE_SAVE_PROBLEM = {
  /** 歴史の持ち主が、その歴史のどの錨にも居ない（止める）。 */
  OrphanHistory: 'orphan-history',
  /** どの年にも居ない親を parentId が指している（止める）。 */
  DanglingParent: 'dangling-parent',
  /** 末端地物が、その年に下位領域を持つ（利用者に聞く）。 */
  LeafWithChildren: 'leaf-with-children',
  /** どの年にも存在しない記録（利用者に聞く）。直轄領なら、`parentId` に上位領域を入れる。 */
  NeverExists: 'never-exists',
  /** その年の所属が輪になる・最上位の印が食い違う、など（聞く）。 */
  OtherHierarchy: 'other-hierarchy',
} as const;

export type PreSaveProblemKind = (typeof PRE_SAVE_PROBLEM)[keyof typeof PRE_SAVE_PROBLEM];

export interface PreSaveProblem {
  readonly kind: PreSaveProblemKind;
  /** 持ち主の居ない系列ならその持ち主、親の食い違いならその子。 */
  readonly featureId: FeatureId;
  /** 上位領域についての問題のときだけ、その上位領域を入れる。 */
  readonly parentId?: FeatureId;
  /** 年をまたぐ食い違い（聞く側）のときだけ、食い違っている年。 */
  readonly atTime?: TimePoint;
  /**
   * 下位領域を持つ末端地物のときだけ入れる。直轄領を作れず、次に開いたときの修復の既定が
   * 「そのまま残す」になるか（`leafWithChildrenCannotSettle`）。先に直るほかの問題のおかげで
   * 作れるようになる場合は、考えに入れない。
   */
  readonly keptByDefault?: boolean;
}

/** 保存を止める種類か（止めない種類は利用者に聞く）。 */
export function isBlockingPreSaveProblem(problem: PreSaveProblem): boolean {
  return (
    problem.kind === PRE_SAVE_PROBLEM.OrphanHistory ||
    problem.kind === PRE_SAVE_PROBLEM.DanglingParent
  );
}

/** 保存するプロジェクトの問題の一覧。無ければ空。 */
export function checkBeforeSave(
  project: DomainProject,
  calendar: Calendar,
): readonly PreSaveProblem[] {
  const problems: PreSaveProblem[] = [];

  // どれかの歴史の錨に載っている地物の id。
  const alive = featureIdsInAnyAnchor(project.histories);

  for (const history of project.histories) {
    if (!seriesCarriesOwner(history.series, history.featureId)) {
      problems.push({ kind: PRE_SAVE_PROBLEM.OrphanHistory, featureId: history.featureId });
    }
  }

  // 同じ「地物→上位領域」の組は、いくつの錨に載っていても 1 件だけ出す。
  const reported = new Set<string>();
  for (const { featureId, parentId } of recordsWithVanishedParent(project.histories, alive)) {
    const key = stringTupleKey([String(featureId), String(parentId)]);
    if (reported.has(key)) continue;
    reported.add(key);
    problems.push({ kind: PRE_SAVE_PROBLEM.DanglingParent, featureId, parentId });
  }

  // どの年にも存在しない記録（読み込みの検査と同じ 1 本）。
  for (const r of neverExistingRecords(project.histories, calendar, alive)) {
    problems.push({
      kind: PRE_SAVE_PROBLEM.NeverExists,
      featureId: r.featureId,
      ...(r.detail === NEVER_EXISTS_DETAIL.DirectDomain && r.parentId !== undefined ? { parentId: r.parentId } : {}),
    });
  }

  // 読み込みと同じ、年ごとの検査。同じ地物の同じ種類の問題は、最初の年だけを出す。
  const seenYearly = new Set<string>();
  for (const inc of checkHierarchyOverTime(project.histories, calendar)) {
    const head = inc.featureIds[0];
    if (head === undefined) continue;
    // どの年にも存在しない上位領域は、上で止める側に入れてある。
    if (inc.detail === HIERARCHY_VIOLATION.DanglingParent) continue;
    // 形の無い末端地物は、ここでは扱わず、読み込みのときの修復に任せる。
    if (inc.kind === INCONSISTENCY.ShapePreservation && inc.detail !== SHAPE_DETAIL_LEAF_WITH_CHILDREN) continue;
    const kind =
      inc.detail === SHAPE_DETAIL_LEAF_WITH_CHILDREN
        ? PRE_SAVE_PROBLEM.LeafWithChildren
        : PRE_SAVE_PROBLEM.OtherHierarchy;
    const key = stringTupleKey([kind, String(head)]);
    if (seenYearly.has(key)) continue;
    seenYearly.add(key);
    problems.push({
      kind,
      featureId: head,
      ...(inc.atTime === undefined ? {} : { atTime: inc.atTime }),
      ...(kind === PRE_SAVE_PROBLEM.LeafWithChildren
        ? { keptByDefault: leafWithChildrenCannotSettle(project, inc, calendar) }
        : {}),
    });
  }

  return problems;
}

/** 保存を止めるときの文言。止める問題が無ければ `null`（＝止めない）。 */
export function preSaveBlockMessage(
  problems: readonly PreSaveProblem[],
  nameOf: (id: FeatureId) => string | undefined,
): string | null {
  const blocking = problems.filter(isBlockingPreSaveProblem);
  if (blocking.length === 0) return null;
  const orphans = blocking.filter((p) => p.kind === PRE_SAVE_PROBLEM.OrphanHistory);
  const dangling = blocking.filter((p) => p.kind === PRE_SAVE_PROBLEM.DanglingParent);
  const label = (id: FeatureId): string => nameOf(id) ?? String(id);
  const heads: string[] = [];
  if (orphans.length > 0) {
    const head = orphans[0];
    heads.push(
      orphans.length === 1
        ? PERSISTENCE_MESSAGES.preSaveOrphanOne(label(head!.featureId))
        : PERSISTENCE_MESSAGES.preSaveOrphanMany(orphans.length, label(head!.featureId)),
    );
  }
  if (dangling.length > 0) {
    const head = dangling[0];
    heads.push(
      dangling.length === 1
        ? PERSISTENCE_MESSAGES.preSaveDanglingOne(label(head!.featureId))
        : PERSISTENCE_MESSAGES.preSaveDanglingMany(dangling.length, label(head!.featureId)),
    );
  }
  return PERSISTENCE_MESSAGES.preSaveBlocked(heads.join(PERSISTENCE_MESSAGES.preSaveHeadSeparator));
}

/** 聞く板に並べる 1 行ごとの理由（止めない問題だけ）。名前で言う。 */
export function preSaveConfirmLines(
  problems: readonly PreSaveProblem[],
  nameOf: (id: FeatureId, at: TimePoint | undefined) => string | undefined,
  yearLabel: (at: TimePoint) => string,
): readonly string[] {
  const lines: string[] = [];
  for (const p of problems) {
    if (isBlockingPreSaveProblem(p)) continue;
    const at = p.atTime;
    const year = at === undefined ? '' : yearLabel(at);
    const name = (id: FeatureId): string => nameOf(id, at) ?? nameOf(id, undefined) ?? String(id);
    // 次に開いたとき、既定の修復で何が起きるかまで書く。
    if (p.kind === PRE_SAVE_PROBLEM.LeafWithChildren) {
      lines.push(
        p.keptByDefault === true
          ? PERSISTENCE_MESSAGES.preSaveLeafWithChildrenKept(name(p.featureId), year)
          : PERSISTENCE_MESSAGES.preSaveLeafWithChildren(name(p.featureId), year),
      );
    } else if (p.kind === PRE_SAVE_PROBLEM.NeverExists) {
      // 既定の修復は「そのまま残す」で、記録は変えない。
      lines.push(
        (p.parentId === undefined
          ? PERSISTENCE_MESSAGES.preSaveNeverExistsAggregate(name(p.featureId))
          : PERSISTENCE_MESSAGES.preSaveNeverExistsDirectDomain(name(p.featureId), name(p.parentId))) +
          PERSISTENCE_MESSAGES.preSaveNeverExistsAsk,
      );
    } else {
      lines.push(
        PERSISTENCE_MESSAGES.preSaveTopologyOther(name(p.featureId), year),
      );
    }
  }
  return lines;
}
