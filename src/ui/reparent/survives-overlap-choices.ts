// 重なりの解決で、どの地物を残しても存在すると言える地物を見分ける。確定の前の確認で使う。

import type { Conflict } from '../../domain/consistency/index';
import { buildForest, leafDescendantIds } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import { distinctAnchorTimes } from '../../domain/persistence/consistency';
import type { DomainProject } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { surelyKeepsLand } from '../consistency-resolution';
import { existingFeaturesAt } from '../live-lookup';

export interface SurvivesOverlapChoices {
  /** その年に存在すると言えるか。 */
  readonly at: (id: FeatureId, time: TimePoint) => boolean;
  /** その年の直前まで存在すると言えるか。 */
  readonly until: (id: FeatureId, end: TimePoint) => boolean;
}

/**
 * `state` は、`conflicts` を見つけた、どの地物も削る前の記録。集約地物は、下位領域が 1 つでも
 * 残ると言えれば存在する。
 */
export function survivesOverlapChoices(
  state: DomainProject,
  conflicts: readonly Conflict[],
  calendar: Calendar,
): SurvivesOverlapChoices {
  const at = (id: FeatureId, time: TimePoint): boolean => {
    const forest = buildForest(existingFeaturesAt(state, time));
    if (!forest.byId.has(id)) return false;
    const under = leafDescendantIds(forest, id);
    return (under.length === 0 ? [id] : under).some((leaf) => surelyKeepsLand(state, leaf, conflicts, time));
  };
  let changes: readonly TimePoint[] | undefined;
  return {
    at,
    until: (id, end) => {
      // 記録は、歴史の錨の始まりと終わりの年にだけ変わる。
      const last = (changes ??= distinctAnchorTimes(state.histories, calendar))
        .filter((time) => compare(time, end, calendar) < 0).at(-1);
      return last !== undefined && at(id, last);
    },
  };
}
