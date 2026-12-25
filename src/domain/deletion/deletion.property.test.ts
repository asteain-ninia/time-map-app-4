// U31 deletion — 性質テスト（受け入れ基準 7 / NFR 5.8, R7）。
//
// どの正しい森のどの地物でも、削除できると判定されたものを削除すると、(a) 削除の後の、その年に存在する地物が U08 の
// 不変条件を満たし、(b) 消えた地物への参照が、残る記録のどこにも残らない（両方向）。
// 森は U08 の正しい森の作り手から取る（教訓 5.39）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { validForestArb, type ForestSample } from '../hierarchy/arbitraries';
import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { buildForest } from '../hierarchy/forest';
import { checkDanglingParents, validateHierarchy } from '../hierarchy/validate';
import type { FeatureId } from '../ids';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { deleteFeatureFromHistories } from './bundle';
import { isDeletable, judgeDeletion } from './eligibility';
import { ownSeriesOfSlices } from './fixtures';

const calendar = getCalendar('gregorian');

function verticesOf(sample: ForestSample) {
  return Array.from(sample.store.byId.values());
}

describe('削除の性質: 削除の後は不変条件を満たし、参照が残らない（受け入れ基準 7）', () => {
  it('削除できる地物を削除すると、U08 の不変条件が保たれ、消えた地物への参照が残らない', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.nat(),
        (sample, pick) => {
          const ids: FeatureId[] = sample.features.map((f) => f.id);
          if (ids.length === 0) return true;
          const target = ids[pick % ids.length]!;

          const histories = ownSeriesOfSlices(calendar, { features: sample.features, vertices: verticesOf(sample) });
          const out = deleteFeatureFromHistories(histories, target, calendar);
          if (out === null) return true;
          if (!isDeletable(judgeDeletion(histories, out.histories, target, calendar))) return true;

          // (a) 削除の後の、その年に存在する地物は不変条件を満たす。
          const slice = existingSliceAt(out.histories, timePointYear(1000), calendar);
          expect(validateHierarchy(slice.features, { vertexStore: sliceVertexStore(slice) }).ok).toBe(true);

          // (b) 残る記録は、消えた地物を参照しない（両方向）。
          const survivors = out.histories.flatMap((h) => h.series.entries.flatMap((e) => e.anchor.snapshot.features));
          for (const f of survivors) {
            if (f.parentId !== undefined) expect(out.deleted.has(f.parentId)).toBe(false);
            if (f.kind === 'aggregate') {
              for (const cid of f.childIds) expect(out.deleted.has(cid)).toBe(false);
            }
          }
          expect(checkDanglingParents(buildForest(survivors))).toEqual([]);
          return true;
        },
      ),
      { numRuns: 100 },
    );
  });
});
