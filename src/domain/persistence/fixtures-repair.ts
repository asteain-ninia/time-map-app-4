// 修復の単体で使う確かめの道具（本番からは読まない）。
//
// 修復は、アプリと同じ入口（`applyRepairWithReport`。修復の流れ `ui/file-ops/repair-flow.ts` が行ごとに呼ぶ）で
// 当てる。そのうえで、当てる前と後の `checkConsistency` を比べ、「狙った行が消えた」と「新しい食い違いを
// 作っていない」を確かめる（受け入れ基準 5: 適用後に新たな不整合を作らない）。アプリの修復の流れは最後に
// 1 回だけ全体を検査し直して受け入れを決めるので、行ごとのこの比べ方は単体の確かめにだけ使う。

import type { Calendar } from '../time/calendar';
import { checkConsistency, INCONSISTENCY, type Inconsistency } from './consistency';
import { applyRepairWithReport, type RepairOptionId } from './repair';
import type { DomainProject } from './serialize';
import { resolveAt } from '../anchor-series';
import { asFeatureId } from '../ids';
import { timePointYear } from '../time/time-point';
import { getCalendar } from '../time/calendar';
import type { Feature } from '../feature';

export interface RepairRecheck {
  /** 修復の後の記録（新しい値。入力は書き換えない）。 */
  readonly project: DomainProject;
  /** 狙った行が消え、修復の前に無かった食い違いが 1 つも増えていないときだけ真。 */
  readonly resolved: boolean;
  /** 修復の後の全体の報告（空 ⇔ 整合）。 */
  readonly remaining: ReturnType<typeof checkConsistency>;
}

/** 重複した歴史の行の本数（`detail` の `count:N`）。その行でなければ undefined。 */
function duplicateCount(inc: Inconsistency): number | undefined {
  if (inc.kind !== INCONSISTENCY.DuplicateOwnerHistory) return undefined;
  const match = /^count:(\d+)$/.exec(inc.detail ?? '');
  return match === null ? undefined : Number(match[1]);
}

/**
 * 同じ食い違いの行か（種類・詳細・地物 id の並び）。
 * 重複した歴史の行だけは本数（`detail` の `count:N`）を比べない。ほかの行の修復で
 * 重複が 3 本から 2 本に減っても、同じ行が残っているのであって、新しい行ではない。
 */
function sameInconsistency(a: Inconsistency, b: Inconsistency): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind !== INCONSISTENCY.DuplicateOwnerHistory && a.detail !== b.detail) return false;
  if (a.featureIds.length !== b.featureIds.length) return false;
  for (let i = 0; i < a.featureIds.length; i += 1) {
    if (a.featureIds[i] !== b.featureIds[i]) return false;
  }
  return true;
}

/**
 * `after` に、`before` で説明のつかない行があるか（修復が新しい食い違いを作ったか）。1 対 1 で突き合わせるので、
 * 前からあった行が 1 つ増えて 2 つになったら、増えた 1 つは新しい行と数える。
 */
function hasNewInconsistency(before: readonly Inconsistency[], after: readonly Inconsistency[]): boolean {
  const available = [...before];
  for (const a of after) {
    // 重複の本数が増えた行は、前にあった行では説明がつかない（進んだとは数えない）。
    // 本数が減った行は、減る前の行と突き合わせる。候補が複数あるときは、
    // 本数が足りる中でいちばん小さいものを先に使う。
    const count = duplicateCount(a);
    let idx = -1;
    for (let i = 0; i < available.length; i += 1) {
      const b = available[i]!;
      if (!sameInconsistency(a, b)) continue;
      if (count === undefined) { idx = i; break; }
      const beforeCount = duplicateCount(b);
      if (beforeCount === undefined || beforeCount < count) continue;
      if (idx === -1 || beforeCount < duplicateCount(available[idx]!)!) idx = i;
    }
    if (idx === -1) return true;
    available.splice(idx, 1);
  }
  return false;
}

/**
 * 修復を 1 行ぶん適用して、検査し直す。前からあった別の食い違いは「新しい」と数えないので、
 * いくつもある食い違いを 1 行ずつ直していく確認にも使える。
 */
export function repairAndRecheck(
  project: DomainProject,
  inc: Inconsistency,
  optionId: RepairOptionId,
  calendar: Calendar,
): RepairRecheck {
  const before = checkConsistency(project, calendar);
  const repaired = applyRepairWithReport(project, inc, optionId, calendar).project;
  const remaining = checkConsistency(repaired, calendar);
  const targetGone = !remaining.inconsistencies.some((other) => sameInconsistency(inc, other));
  const resolved = targetGone && !hasNewInconsistency(before.inconsistencies, remaining.inconsistencies);
  return { project: repaired, resolved, remaining };
}

/** その年に有効な歴史の錨に含まれる `id` の地物（すべての系列から検索する）。存在しなければ undefined。 */
export function presentAt(project: DomainProject, id: string, year: number): Feature | undefined {
  for (const h of project.histories) {
    const r = resolveAt(h.series, timePointYear(year), getCalendar('gregorian'));
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === asFeatureId(id));
    if (f !== undefined) return f;
  }
  return undefined;
}
