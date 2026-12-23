import { describe, expect, it } from 'vitest';
import { asFeatureId } from '../../domain/ids';
import type { Conflict } from '../../domain/consistency/index';
import { timePointYear } from '../../domain/time/time-point';
import { retryMask, untriedChoices } from './retry-choices';

function rows(count: number): Conflict[] {
  return Array.from({ length: count }, (_, n) => ({
    id: String(n),
    kind: 'terminal-overlap',
    time: { kind: 'point', at: timePointYear(1500) },
    a: { featureId: asFeatureId('A'), displayName: 'A' },
    b: { featureId: asFeatureId('B' + String(n)), displayName: 'B' + String(n) },
    overlap: [],
  }));
}

describe('未試行の選び方', () => {
  it('固定した8行なら256通りを重複せず尽くし、最後に止まる', () => {
    const conflicts = rows(8);
    const failed = new Set([0]);
    let last = 0;
    for (let i = 1; i < 256; i += 1) {
      const next = untriedChoices(conflicts, last, failed);
      expect(next).not.toBeNull();
      const mask = retryMask(conflicts, next!);
      expect(mask).toBeDefined();
      expect(failed.has(mask!)).toBe(false);
      last = mask!;
      failed.add(last);
    }
    expect(failed.size).toBe(256);
    expect(untriedChoices(conflicts, last, failed)).toBeNull();
  });

  it('行の上限、名前の重複、不完全な選択を推測して補わない', () => {
    const conflicts = rows(9);
    expect(retryMask(conflicts, new Map())).toBeUndefined();
    expect(untriedChoices(conflicts, 0, new Set([0]))).toBeNull();
    expect(retryMask(conflicts.slice(0, 2), new Map())).toBeUndefined();
    const one = conflicts[0]!;
    expect(retryMask([one, one], new Map([[one.id, one.a.featureId]]))).toBeUndefined();
  });
});
