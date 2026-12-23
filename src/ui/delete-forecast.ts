// 全部の年の削除の「消す前の影響」を、確定と同じ命令の結果から読む（B293）。
//
// 確定（`delete-feature-command.ts`）は、歴史の錨ごとの掃除の後に、上位領域の後始末と参照の掃除を通す。影響の一覧が
// 歴史の錨ごとの掃除だけを自分で数えていた間は、後始末で一緒に居なくなる上位領域の上位領域を言わなかった。ここでは
// 確定が積むのと同じ命令を構築し、その結果の記録と今の記録の存在の差から、一緒に居なくなる集約地物を数える
// （`domain/deletion/cascade.ts`）。数え方の写しは持たない。
//
// 命令の構築が断る記録（データ整合性チェックが指摘する壊れた記録。B295）では、結果が無いので連鎖は数えない
// （確認は「自動で消える地物」の群を出さない）。断りは今までどおり、確定のときに状態行へ出る。

import {
  deletionCascadeBetween,
  deletionStateFromHistories,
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
  const { state } = deletionStateFromHistories(root.histories, calendar);
  const ownYears = (root.histories.find((h) => h.featureId === targetId)?.series.entries ?? []).map(
    (e) => e.start.year,
  );
  const impact = describeDeletionImpact(state, targetId, ownYears);
  const built = tryCreateDeleteFeatureCommandForRoot(root, targetId);
  if (built.kind === 'refused') return { impact, cascade: null };
  // 対象がどこにも居なければ命令は無く、記録は変わらない。
  const after = built.kind === 'ready' ? built.command.execute(root).state.histories : root.histories;
  return { impact, cascade: deletionCascadeBetween(root.histories, after, targetId, calendar) };
}
