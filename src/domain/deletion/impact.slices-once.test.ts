// 削除の影響の一覧（`describeDeletionImpact`）は、削除の後の記録を自分では組まない。渡された結果の記録を、判定
// （`judgeDeletion`）の中で 1 回だけ、時刻ごとの存在する地物に束ねて（`existingSlicesAtStarts`）検査する。対象が
// どこからも参照されていなければ、束ねない。対象のほかに居なくなる集約地物は、同じ結果の記録から `cascade.ts` が
// 数える（B293）。
//
// 一覧の判定が、判定を単独で呼んだ答えと同じことを文字列で比べて固定する。でたらめな系列の全部の地物と、どこにも
// 居ない地物を比べる。
//
//   npx vitest run src/domain/deletion/impact.slices-once.test.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { deleteFeatureFromHistories } from './bundle';
import { DELETE_REJECT, DELETE_VERDICT, hasReferencesInAnchor, judgeDeletion } from './eligibility';
import {
  aggregate,
  aggregateRingWithCenter,
  fid,
  leafTile,
  ownSeriesOfSlices,
  randomHistories,
} from './fixtures';
import { describeDeletionImpact } from './impact';

const slicing = vi.hoisted(() => ({ calls: 0 }));

vi.mock('./bundle', async (importOriginal) => {
  const real = await importOriginal<typeof import('./bundle')>();
  return {
    ...real,
    existingSlicesAtStarts: (...args: Parameters<typeof real.existingSlicesAtStarts>) => {
      slicing.calls += 1;
      return real.existingSlicesAtStarts(...args);
    },
  };
});

const calendar = getCalendar('gregorian');

function dump(value: unknown): string {
  return JSON.stringify(value);
}

function idsOf(histories: readonly FeatureHistory[]): readonly FeatureId[] {
  const ids = new Set<FeatureId>();
  for (const h of histories) for (const e of h.series.entries) for (const f of e.anchor.snapshot.features) ids.add(f.id);
  ids.add(fid('どこにも居ない地物'));
  return [...ids];
}

function referenced(histories: readonly FeatureHistory[], id: FeatureId): boolean {
  return histories.some((h) => h.series.entries.some((e) => hasReferencesInAnchor(e.anchor.snapshot.features, id)));
}

/** 確定と同じ削除の後の記録（対象がどこにも居なければ null）。 */
function afterOf(histories: readonly FeatureHistory[], id: FeatureId): readonly FeatureHistory[] | null {
  return deleteFeatureFromHistories(histories, id, calendar)?.histories ?? null;
}

beforeEach(() => {
  slicing.calls = 0;
});

describe('削除の影響の一覧が、削除の後の記録を束ねるのは、判定の中の 1 回だけ', () => {
  it('参照のある集約地物を消すとき、束ねるのは 1 回', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const histories = ownSeriesOfSlices(calendar, {
      features: [aggregate('agg', ['a', 'b']), a.feature, b.feature],
      vertices: [...a.vertices, ...b.vertices],
    });
    const after = afterOf(histories, fid('agg'));
    slicing.calls = 0;
    const impact = describeDeletionImpact(histories, after, fid('agg'), calendar, [timePointYear(0)]);
    expect(impact.verdict.kind).toBe(DELETE_VERDICT.Allowed);
    expect(slicing.calls).toBe(1);
  });

  it('でたらめな系列の、どの地物を消すときも、束ねるのは参照があれば 1 回、無ければ 0 回', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const histories = randomHistories(seed);
      for (const id of idsOf(histories)) {
        const after = afterOf(histories, id);
        slicing.calls = 0;
        describeDeletionImpact(histories, after, id, calendar);
        expect(slicing.calls).toBe(after !== null && referenced(histories, id) ? 1 : 0);
      }
    }
  });
});

describe('一覧の判定は、単独で呼んだ判定と同じ', () => {
  it('でたらめな系列の全部の地物と、どこにも居ない地物', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      for (const id of idsOf(histories)) {
        const after = afterOf(histories, id);
        expect(dump(describeDeletionImpact(histories, after, id, calendar).verdict)).toBe(
          dump(judgeDeletion(histories, after, id, calendar)),
        );
      }
    }
  });

  it('比べ方の確かめ: 削除の後に不変条件に触れて断られる削除・参照があって許される削除が実際に出る', () => {
    let reorganizationImpossible = 0;
    let referencedAllowed = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      for (const id of idsOf(histories)) {
        const verdict = judgeDeletion(histories, afterOf(histories, id), id, calendar);
        // 「どこにも居ない地物」の NotFound は数えない（毎回足すので、これを数えると空回りする）。
        if (verdict.kind === DELETE_VERDICT.Rejected && verdict.reason === DELETE_REJECT.ReorganizationImpossible) {
          reorganizationImpossible += 1;
        }
        if (!referenced(histories, id) || verdict.kind !== DELETE_VERDICT.Allowed) continue;
        referencedAllowed += 1;
      }
    }
    expect(reorganizationImpossible).toBeGreaterThan(0);
    expect(referencedAllowed).toBeGreaterThan(0);
  });
});

describe('下位領域に囲まれた下位領域の削除（3×3 の区画の中央を消す）', () => {
  it('一覧の判定は単独の判定と同じく消せると言い、束ねるのは 1 回（囲まれた空き地は隙間と数えない。問 6）', () => {
    const { features, vertices, centerId } = aggregateRingWithCenter();
    const histories = ownSeriesOfSlices(calendar, { features, vertices });
    const after = afterOf(histories, centerId);
    const alone = judgeDeletion(histories, after, centerId, calendar);
    expect(alone.kind).toBe(DELETE_VERDICT.Allowed);
    slicing.calls = 0;
    const impact = describeDeletionImpact(histories, after, centerId, calendar);
    expect(slicing.calls).toBe(1);
    expect(dump(impact.verdict)).toBe(dump(alone));
  });
});
