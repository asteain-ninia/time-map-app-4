// B1559 — 副次的に「どの年にも存在しなくなる」地物の整理。
//
// 下位領域を全部終わらせる確定のやり直し（または逆の確定の取り消し）では、上位領域の
// 記録は残ったまま下位領域が 1 つも無い年だけになり、その地物はどの年にも存在しなく
// なる。このとき結果の `deleted` には入らず、履歴が残るので「生きている id」の集合にも
// 入ったままである。選択は存在の判定で外れるのに、フォーカス・一覧の展開・個別非表示・
// 強調が同じ地物を指したまま残ると、取り消し・やり直しで戻ったときに古い指定が付く。

import { describe, expect, it } from 'vitest';

import { createCommandResult } from '../../domain/command/result';
import { asFeatureId, type FeatureId } from '../../domain/ids';

import { createSessionStore } from './store';

interface TestDomain {
  readonly tag: string;
}
const f = (s: string): FeatureId => asFeatureId(s);

/**
 * A は記録（履歴）が残るので生きている id の集合には入るが、どの年にも存在しない。
 * B はどの年かには存在する。結果の `deleted` にはどちらも入れない。
 */
function storeWithVanishedA() {
  const store = createSessionStore<TestDomain>({
    initialDomain: { tag: 'd0' },
    existence: {
      featureExistsAt: () => true,
      vertexExistsAt: () => true,
      featureExistsInAnyYear: (id) => id !== f('A'),
    },
    liveFeatureIds: () => new Set<FeatureId>([f('A'), f('B')]),
  });
  const s = store.getState();
  s.setDisplayFocus({ originId: f('A'), depth: 1, emphasize: true });
  s.toggleLedgerExpanded(f('A'), false);
  s.toggleLedgerExpanded(f('B'), false);
  s.setFeatureHidden(f('A'), true);
  s.setFeatureHidden(f('B'), true);
  s.setFeatureEmphasized(f('A'), true);
  s.setFeatureEmphasized(f('B'), true);
  return store;
}

function expectACleaned(store: ReturnType<typeof storeWithVanishedA>): void {
  const s = store.getState();
  expect(s.displayControl.focus.originId).toBeNull();
  expect(s.ledger.expanded.has(f('A'))).toBe(false);
  expect(s.ledger.expanded.has(f('B'))).toBe(true);
  expect(s.filter.individual.has(f('A'))).toBe(false);
  expect(s.filter.individual.has(f('B'))).toBe(true);
  expect(s.filter.emphasizedIds.has(f('A'))).toBe(false);
  expect(s.filter.emphasizedIds.has(f('B'))).toBe(true);
}

describe('B1559: どの年にも存在しなくなった地物の整理', () => {
  it('取り消し・やり直しの結果で、フォーカス・展開・個別非表示・強調から外れる', () => {
    const store = storeWithVanishedA();
    store.getState().applyUndoRedoResult(
      { tag: 'd1' },
      createCommandResult({ survived: [f('B')] }),
    );
    expectACleaned(store);
  });

  it('確定の結果でも同じく外れる', () => {
    const store = storeWithVanishedA();
    store.getState().applyCommandResult(
      { tag: 'd1' },
      createCommandResult({ survived: [f('B')] }),
    );
    expectACleaned(store);
  });
});
