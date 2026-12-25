// UI layer: 所属変更で移した地物の、移した先の上位領域とその祖先を、地物一覧で開く（B589）。
//
// 開くのは確定したときの 1 回だけである。取り消し・やり直し・年の移動では呼ばないので、そこでは一覧の
// 開閉は変わらない。開いた行は `LedgerState.revealed` に入る（利用者が三角を押して開いた行とは別に覚える。
// 絞り込みに当たらない下位領域は出さない）。
//
// 選択している地物の祖先を開く処理（`FeatureLedger.tsx`）には任せない。あちらは 1 つの地物につき 1 回しか
// 開かないので、一度祖先を開いて表示した地物（上位領域の中に描いたばかりの地物など）を別の上位領域へ移すと、
// 移した先が閉じたままになった。

import type { StoreApi } from 'zustand/vanilla';

import type { Feature } from '../../domain/feature';
import { buildForest, walkToRoot } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { featuresAt } from '../live-lookup';
import type { SessionStore } from '../state/store';

/** `movedIds` の地物の祖先（移した地物そのものは含めない）。その年に存在しない地物は数えない。 */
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
