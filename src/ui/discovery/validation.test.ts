import { describe, expect, it } from 'vitest';

import {
  validateDepthThreshold,
  validateOpacity,
} from './validation';

describe('validateOpacity (FR-116 透明度の数値範囲)', () => {
  it('accepts values in [0, 1]', () => {
    expect(validateOpacity(0)).toBe(0);
    expect(validateOpacity(1)).toBe(1);
    expect(validateOpacity(0.5)).toBe(0.5);
  });

  it('rejects out-of-range / non-finite', () => {
    for (const bad of [-0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(validateOpacity(bad)).toBeNull();
    }
  });
});

describe('validateDepthThreshold (FR-116 フィルター設定値)', () => {
  it('accepts non-negative integers', () => {
    expect(validateDepthThreshold(0)).toBe(0);
    expect(validateDepthThreshold(3)).toBe(3);
  });

  it('rejects negatives and non-integers', () => {
    expect(validateDepthThreshold(-1)).toBeNull();
    expect(validateDepthThreshold(1.5)).toBeNull();
  });
});
