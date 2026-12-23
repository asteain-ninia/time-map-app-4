// 競合の行が最初のままの局面だけで、断られた選び方を記録し、未試行の選び方を示す。
// 解けるかどうかは U13 の確定の手続きだけが判断する。ここから確定は呼ばない。
import type { Conflict } from '../../domain/consistency/index';
import type { ResolutionDrafts } from './model';

export const MAX_RETRY_ROWS = 8;

/** 固定した行順の各行について、aを残す=0、bを残す=1。変わった行や不完全な選択を数えない。 */
export function retryMask(conflicts: readonly Conflict[], drafts: ResolutionDrafts): number | undefined {
  if (conflicts.length === 0 || conflicts.length > MAX_RETRY_ROWS ||
    new Set(conflicts.map((c) => c.id)).size !== conflicts.length) return undefined;
  let mask = 0;
  for (const [i, c] of conflicts.entries()) {
    const selected = drafts.get(c.id);
    if (c.a.featureId === c.b.featureId) return undefined;
    if (selected === c.b.featureId) mask += 2 ** i;
    else if (selected !== c.a.featureId) return undefined;
  }
  return mask;
}

/** 直前の選び方から変える行が最少の未試行案。同数なら固定した行順の番号が小さい案。 */
export function untriedChoices(
  conflicts: readonly Conflict[],
  last: number,
  rejected: ReadonlySet<number>,
): ResolutionDrafts | null {
  if (conflicts.length === 0 || conflicts.length > MAX_RETRY_ROWS) return null;
  const total = 2 ** conflicts.length;
  let best: number | undefined;
  let distance = Infinity;
  for (let mask = 0; mask < total; mask += 1) {
    if (rejected.has(mask)) continue;
    let changed = 0;
    for (let n = mask ^ last; n > 0; n >>= 1) changed += n & 1;
    if (changed < distance) {
      distance = changed;
      best = mask;
    }
  }
  if (best === undefined) return null;
  const selected = best;
  return new Map(conflicts.map((c, i) => [
    c.id, (selected & 2 ** i) === 0 ? c.a.featureId : c.b.featureId,
  ]));
}
