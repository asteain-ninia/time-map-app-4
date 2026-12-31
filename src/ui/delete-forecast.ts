// すべての年から削除したときの影響を、確定と同じコマンドの結果から数える。
//
// - 一緒に存在しなくなる集約地物は、結果の記録といまの記録の差から数える。
// - 階層の整合性が崩れるかは、結果の記録を年ごとに検査する。
//
// コマンドを作れない記録では、どちらも数えない。断りの文は、確定のときに状態行へ出る。

import {
  deletionCascadeBetween,
  describeDeletionImpact,
  type DeletionCascade,
  type DeletionImpact,
} from '../domain/deletion/index';
import type { FeatureId } from '../domain/ids';

import { type DomainRoot, calendar } from './consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';

/** すべての年から削除すると起きること。文は `property/delete-impact.ts` が作る。 */
export interface DeleteForecast {
  readonly impact: DeletionImpact;
  /** 対象のほかに居なくなる集約地物。命令の構築が断った記録では null。 */
  readonly cascade: DeletionCascade | null;
}

/** 根は変えない。 */
export function forecastDeleteForRoot(root: DomainRoot, targetId: FeatureId): DeleteForecast {
  const ownStarts = (root.histories.find((h) => h.featureId === targetId)?.series.entries ?? []).map(
    (e) => e.start,
  );
  const built = tryCreateDeleteFeatureCommandForRoot(root, targetId);
  if (built.kind === 'refused') {
    return { impact: describeDeletionImpact(root.histories, null, targetId, calendar, ownStarts), cascade: null };
  }
  // 対象がどこにも居なければ命令は無く、記録は変わらない。
  const after = built.kind === 'ready' ? built.command.execute(root).state.histories : root.histories;
  return {
    impact: describeDeletionImpact(root.histories, after, targetId, calendar, ownStarts),
    cascade: deletionCascadeBetween(root.histories, after, targetId, calendar),
  };
}
