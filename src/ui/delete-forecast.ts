// 全部の年の削除の「消す前の影響」を、確定と同じ命令の結果から読む（B293）。
//
// 確定（`delete-feature-command.ts`）が積むのと同じ命令を構築し、その結果の記録と今の記録から数える。数え方の写しは
// 持たない。
// - 一緒に居なくなる集約地物は、結果の記録と今の記録の存在の差から数える（`domain/deletion/cascade.ts`）。
// - 「階層の整合性が崩れます」の判定は、結果の記録の、時刻ごとの存在する地物を検査する
//   （`domain/deletion/eligibility.ts`）。
//
// 命令の構築が断る記録（B295）では、結果が無いので、連鎖も判定も数えない（確認は「自動で消える地物」の群と注意の行を
// 出さない）。断りは今までどおり、確定のときに状態行へ出る。

import {
  deletionCascadeBetween,
  describeDeletionImpact,
  type DeletionCascade,
  type DeletionImpact,
} from '../domain/deletion/index';
import type { FeatureId } from '../domain/ids';

import { type DomainRoot, calendar } from './consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';

/** 全部の年の削除で起きること（件数と ID。文は `property/delete-impact.ts` が組む）。 */
export interface DeleteForecast {
  readonly impact: DeletionImpact;
  /** 対象のほかに居なくなる集約地物。命令の構築が断った記録では null。 */
  readonly cascade: DeletionCascade | null;
}

/** `targetId` を全部の年から削除すると起きることを、今の根 `root` から数える。根は変えない。 */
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
