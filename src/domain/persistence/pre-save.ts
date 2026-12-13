// 保存の直前の整合検査（司令塔の決定 (3)、増分 7 の手直し 2 回目で年を見るように直した）。
//
// **これが守るもの**: アプリ自身が「開き直すと地物が失われるファイル」を書かないこと。
// 読み込み時の修復（consistency / repair）は *開くとき*の防波堤なので、書くときに
// 壊れていれば「開いたら直せますよ」と言われるだけで、書いた時点の記録は既に危うい。
//
// 見つけるものは 2 段に分かれる。
//
//   **止める**（どの年で見ても壊れている。修復で中身が落ちうる）:
//   1. 持ち主の居ない系列 — 歴史の持ち主が、その歴史のどの錨にも居ない。中に載って
//      いる地物の記録は、読み込みの修復で「中身を捨てる」を選ばれると丸ごと消える。
//   2. どの年にも居ない親を指す parentId — 親をどの年からも消したのに、子の parentId が
//      親を指したまま。
//
//   **聞く**（開くと修復を聞かれる形）:
//   3. 集約地物の下位領域の並びがその年の実際の所属と食い違う／その年の所属が輪になる／1 枚の面（末端地物）が
//      下位領域を持つ（B256。段 Q2-12a で確定がこの形を作らなくなった後の、進め役の仮決定）、など。判定は
//      読み込みの検査と同じ `checkHierarchyOverTime`（同じ時刻の切り方・同じ断面・同じ判定）。
//   4. どの年にも存在しない記録（どの年にも下位領域の無い集約地物・どの年にも存在しない直轄領）。判定は
//      読み込みの検査と同じ `neverExistingRecords`。
//   **保存を止めて利用者を行き止まりにしない**ために、理由（どの地物が・何年に・どの親を）を見せて
//   ［このまま保存する（次に開くときに修復されます）］［やめる］を選ばせる。
//
// その年に存在しない上位領域を指す記録（上位領域は別の年には存在する）は、止めも聞きもしない。その年は
// 最上位と読む（B191。所有者の答え 2026-12-10）。下位領域が 1 つも居ない年の集約地物と、上位領域の記録が
// その年に集約地物として無い直轄領も、その年に存在しないだけなので言わない（問 2。所有者の答え 2026-12-11）。
//
// 純粋: 入力を変更せず、問題の一覧を返すだけ。文言の組み立てもここ 1 か所。

import { HIERARCHY_VIOLATION } from '../hierarchy/validate';
import type { FeatureId } from '../ids';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';

import { featureIdsInAnyAnchor } from '../affiliation/vanished-references';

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
  /** 集約地物の下位領域の並びが、その年の実際の所属と食い違う（聞く）。 */
  ChildListMismatch: 'child-list-mismatch',
  /** 1 枚の面（末端地物）が、その年に下位領域を持つ（聞く。B256）。 */
  LeafWithChildren: 'leaf-with-children',
  /**
   * どの年にも存在しない記録（聞く）。どの年にも下位領域の無い集約地物と、どの年にも存在しない直轄領（直轄領なら
   * `parentId` に記録が指す上位領域）。
   */
  NeverExists: 'never-exists',
  /** その年の所属が輪になる・最上位の印が食い違う、など（聞く）。 */
  OtherHierarchy: 'other-hierarchy',
} as const;

export type PreSaveProblemKind = (typeof PRE_SAVE_PROBLEM)[keyof typeof PRE_SAVE_PROBLEM];

export interface PreSaveProblem {
  readonly kind: PreSaveProblemKind;
  /** 持ち主の居ない系列ならその持ち主、親の食い違いならその子、子の並びならその集約地物。 */
  readonly featureId: FeatureId;
  /** 親を指しているとき（どの年にも居ない親・どの年にも存在しない直轄領の上位領域）だけ、指している先。 */
  readonly parentId?: FeatureId;
  /** 年をまたぐ食い違い（聞く側）のときだけ、食い違っている年。 */
  readonly atTime?: TimePoint;
  /** 子の並びの食い違いのときだけ、食い違っている子。 */
  readonly relatedIds?: readonly FeatureId[];
  /**
   * 下位領域を持つ末端地物のときだけ: 直轄領を作れない形で、次に開くときの既定の修復が「そのまま残す」になるか
   * （読み込みの修復と同じ判定。`repair.ts` の `leafWithChildrenCannotSettle`）。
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

/**
 * 保存しようとしている企画に、開き直すと地物が失われる形・修復を聞かれる形が混ざって
 * いないかを見る。見つからなければ空配列（空配列は真値＝「問題なし」）。
 */
export function checkBeforeSave(
  project: DomainProject,
  calendar: Calendar,
): readonly PreSaveProblem[] {
  const problems: PreSaveProblem[] = [];

  // すべての錨に居る地物 id（「どの年にも居ない」はこの集合で見る。読み込みの検査と同じ 1 本）。
  const alive = featureIdsInAnyAnchor(project.histories);

  for (const history of project.histories) {
    const ownerPresent = history.series.entries.some((e) =>
      e.anchor.snapshot.features.some((f) => f.id === history.featureId),
    );
    if (!ownerPresent) {
      problems.push({ kind: PRE_SAVE_PROBLEM.OrphanHistory, featureId: history.featureId });
    }
  }

  const reported = new Set<string>();
  for (const history of project.histories) {
    for (const entry of history.series.entries) {
      for (const f of entry.anchor.snapshot.features) {
        const parentId = f.parentId;
        if (parentId === undefined) continue;
        if (alive.has(parentId)) continue;
        const key = `${String(f.id)}->${String(parentId)}`;
        if (reported.has(key)) continue;
        reported.add(key);
        problems.push({
          kind: PRE_SAVE_PROBLEM.DanglingParent,
          featureId: f.id,
          parentId,
        });
      }
    }
  }

  // どの年にも存在しない記録（読み込みの検査と同じ 1 本）。
  for (const r of neverExistingRecords(project.histories, calendar, alive)) {
    problems.push({
      kind: PRE_SAVE_PROBLEM.NeverExists,
      featureId: r.featureId,
      ...(r.detail === NEVER_EXISTS_DETAIL.DirectDomain && r.parentId !== undefined ? { parentId: r.parentId } : {}),
    });
  }

  // 年をまたぐ食い違い（読み込みの検査と同じ判定）。上の「どの年にも居ない親」は重ねて出さない。
  // 同じ地物・同じ種類は最初の年だけ出す（年の数だけ並べない）。
  const seenYearly = new Set<string>();
  for (const inc of checkHierarchyOverTime(project.histories, calendar)) {
    const head = inc.featureIds[0];
    if (head === undefined) continue;
    // どの年にも居ない親（読み込みの検査ではこれだけが dangling-parent）は、止める側で出している。
    if (inc.detail === HIERARCHY_VIOLATION.DanglingParent) continue;
    // 形の無い末端は保存前の検査の範囲外（読み込みの修復に任せる）。下位領域を持つ末端は聞く（B256）。
    if (inc.kind === INCONSISTENCY.ShapePreservation && inc.detail !== SHAPE_DETAIL_LEAF_WITH_CHILDREN) continue;
    const kind =
      inc.detail === HIERARCHY_VIOLATION.ChildParentMismatch
        ? PRE_SAVE_PROBLEM.ChildListMismatch
        : inc.detail === SHAPE_DETAIL_LEAF_WITH_CHILDREN
          ? PRE_SAVE_PROBLEM.LeafWithChildren
          : PRE_SAVE_PROBLEM.OtherHierarchy;
    const key = `${kind}:${String(head)}`;
    if (seenYearly.has(key)) continue;
    seenYearly.add(key);
    problems.push({
      kind,
      featureId: head,
      relatedIds: inc.featureIds.slice(1),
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
    // **次に開くときに、既定の修復が実際に何をするか**まで言う（増分 7 の手直し 3 回目 1-3）。
    if (p.kind === PRE_SAVE_PROBLEM.ChildListMismatch) {
      const related = (p.relatedIds ?? [])
        .map((id) => PERSISTENCE_MESSAGES.preSaveRelatedName(name(id)))
        .join(PERSISTENCE_MESSAGES.preSaveRelatedSeparator);
      lines.push(
        (related === ''
          ? PERSISTENCE_MESSAGES.preSaveChildListMismatch(name(p.featureId), year)
          : PERSISTENCE_MESSAGES.preSaveChildListMismatchWithRelated(name(p.featureId), year, related)) +
          PERSISTENCE_MESSAGES.preSaveChildListMismatchRepair,
      );
    } else if (p.kind === PRE_SAVE_PROBLEM.LeafWithChildren) {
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
