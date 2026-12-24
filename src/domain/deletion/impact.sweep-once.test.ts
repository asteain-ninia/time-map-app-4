// 削除の影響の一覧（`describeDeletionImpact`）が掃除（`sweepDeletionState`）を走らせるのは、判定
// （`judgeDeletion`）の中の 1 回だけ。以前は一覧と判定がそれぞれ掃除していたので、参照のある地物では
// 2 回走っていた（実データで 1 回 19〜27ms）。一覧は掃除の結果を自分では読まない（対象のほかに居なくなる
// 集約地物は、確定の結果から `cascade.ts` が数える。B293）。
//
// 一覧の判定が、判定を単独で呼んだ答えと同じことを文字列で比べて固定する（手本は
// `bundle.reference.test.ts`）。束のある見方（系列から組む）と、束の無い見方（錨 1 枚ずつ）の両方で、
// でたらめな系列の全部の地物と、どこにも居ない地物を比べる。

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureId } from '../ids';

import { deletionStateFromHistories } from './bundle';
import { DELETE_REJECT, DELETE_VERDICT, hasReferencesInAnchor, judgeDeletion } from './eligibility';
import {
  aggregate,
  aggregateRingWithCenter,
  anchorOf,
  fid,
  leafTile,
  randomHistories,
  stateOf,
} from './fixtures';
import { describeDeletionImpact } from './impact';
import type { DeletionState } from './state';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

const sweeps = vi.hoisted(() => ({ calls: 0 }));

vi.mock('./sweep-state', async (importOriginal) => {
  const real = await importOriginal<typeof import('./sweep-state')>();
  return {
    ...real,
    sweepDeletionState: (...args: Parameters<typeof real.sweepDeletionState>) => {
      sweeps.calls += 1;
      return real.sweepDeletionState(...args);
    },
  };
});

const calendar = getCalendar('gregorian');

function dump(value: unknown): string {
  return JSON.stringify(value);
}

/** 束のある見方と、同じ錨を束なしで見る見方。 */
function statesOf(seed: number): readonly DeletionState[] {
  const { state } = deletionStateFromHistories(randomHistories(seed), calendar);
  return [state, stateOf(...state.anchors)];
}

function idsOf(state: DeletionState): readonly FeatureId[] {
  const ids = new Set<FeatureId>();
  for (const a of state.anchors) for (const f of a.snapshot.features) ids.add(f.id);
  ids.add(fid('どこにも居ない地物'));
  return [...ids];
}

beforeEach(() => {
  sweeps.calls = 0;
});

describe('削除の影響の一覧が掃除を走らせるのは、判定の中の 1 回だけ', () => {
  it('参照のある集約地物を消すとき、掃除は 1 回', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const state = stateOf(
      anchorOf('an-0', [aggregate('agg', ['a', 'b']), a.feature, b.feature], [...a.vertices, ...b.vertices]),
    );
    const impact = describeDeletionImpact(state, fid('agg'), [timePointYear(0)]);
    expect(impact.verdict.kind).toBe(DELETE_VERDICT.Allowed);
    expect(sweeps.calls).toBe(1);
  });

  it('でたらめな系列の、どの地物を消すときも、掃除は参照があれば 1 回、無ければ 0 回', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      for (const state of statesOf(seed)) {
        for (const id of idsOf(state)) {
          const referenced = state.anchors.some((a) => hasReferencesInAnchor(a.snapshot.features, id));
          sweeps.calls = 0;
          describeDeletionImpact(state, id);
          expect(sweeps.calls).toBe(referenced ? 1 : 0);
        }
      }
    }
  });
});

describe('一覧の判定は、単独で呼んだ判定と同じ', () => {
  it('でたらめな系列（束あり・束なし）の全部の地物と、どこにも居ない地物', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      for (const state of statesOf(seed)) {
        for (const id of idsOf(state)) {
          expect(dump(describeDeletionImpact(state, id).verdict)).toBe(dump(judgeDeletion(state, id)));
        }
      }
    }
  });

  it('比べ方の確かめ: 掃除の後に穴が理由で断られる削除・参照があって許される削除が実際に出る', () => {
    let reorganizationImpossible = 0;
    let referencedAllowed = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      for (const state of statesOf(seed)) {
        for (const id of idsOf(state)) {
          const verdict = judgeDeletion(state, id);
          // 「どこにも居ない地物」の NotFound は数えない（毎回足すので、これを数えると空回りする）。
          if (verdict.kind === DELETE_VERDICT.Rejected && verdict.reason === DELETE_REJECT.ReorganizationImpossible) {
            reorganizationImpossible += 1;
          }
          const referenced = state.anchors.some((a) => hasReferencesInAnchor(a.snapshot.features, id));
          if (!referenced || verdict.kind !== DELETE_VERDICT.Allowed) continue;
          referencedAllowed += 1;
        }
      }
    }
    expect(reorganizationImpossible).toBeGreaterThan(0);
    expect(referencedAllowed).toBeGreaterThan(0);
  });
});

describe('下位領域に囲まれた下位領域の削除（3×3 の区画の中央を消す）', () => {
  it('一覧の判定は単独の判定と同じく消せると言い、掃除は 1 回（囲まれた空き地は隙間と数えない。問 6）', () => {
    const { features, vertices, centerId } = aggregateRingWithCenter();
    const state = stateOf(anchorOf('an1', features, vertices));
    const alone = judgeDeletion(state, centerId);
    expect(alone.kind).toBe(DELETE_VERDICT.Allowed);
    sweeps.calls = 0;
    const impact = describeDeletionImpact(state, centerId);
    expect(sweeps.calls).toBe(1);
    expect(dump(impact.verdict)).toBe(dump(alone));
  });
});
