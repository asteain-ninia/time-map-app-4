// 所属変更で移した先の上位領域とその祖先を、地物一覧で開く。確定したときに 1 回だけ呼ぶ。
//
// `FeatureLedger.tsx` の、選択した地物の祖先を開く処理には任せない。1 つの地物につき 1 回しか開か
// ないので、一度表示した地物を別の上位領域へ移すと閉じたままになる。

import type { StoreApi } from 'zustand/vanilla';

import type { Feature } from '../../domain/feature';
import { buildForest, walkToRoot } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { featuresAt } from '../live-lookup';
import type { SessionStore } from '../state/store';

/** 移した地物の祖先（移した地物は含めない）。その年に存在しない地物は数えない。 */
export function ancestorsOfMoved(
  features: readonly Feature[],
  movedIds: readonly FeatureId[],
): readonly FeatureId[] {
  const forest = buildForest(features);
  const out = new Set<FeatureId>();
  for (const id of movedIds) {
    if (!forest.byId.has(id)) continue;
    const walk = walkToRoot(forest, id);
    for (const ancestor of walk.cyclic ? walk.cycle : walk.chain) {
      if (ancestor !== id) out.add(ancestor);
    }
  }
  return [...out];
}

/** 所属変更を記録した直後に呼ぶ。表示中の年で、移した先の上位領域と祖先の行を開く。 */
export function openMovedDestinationsInLedger(
  store: StoreApi<SessionStore<DomainProject>>,
  movedIds: readonly FeatureId[],
): void {
  const state = store.getState();
  const ancestors = ancestorsOfMoved(featuresAt(state.domain, state.currentTime), movedIds);
  if (ancestors.length > 0) state.expandLedgerPath(ancestors);
}
