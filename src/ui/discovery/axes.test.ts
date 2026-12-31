import { describe, expect, it } from 'vitest';
import { FEATURE_KIND } from '../../domain/feature';

import {
  ALL_FEATURE_KIND_AXES,
  FEATURE_KIND_AXIS,
  kindAxisOf,
} from './axes';

describe('kindAxisOf (domain kind → display kind-axis, 教訓 5.29 単一の写像)', () => {
  it('maps point and line one-to-one', () => {
    expect(kindAxisOf(FEATURE_KIND.Point)).toBe(FEATURE_KIND_AXIS.Point);
    expect(kindAxisOf(FEATURE_KIND.Line)).toBe(FEATURE_KIND_AXIS.Line);
  });

  it('maps both leaf and aggregate to the 面情報 axis', () => {
    expect(kindAxisOf(FEATURE_KIND.Leaf)).toBe(FEATURE_KIND_AXIS.Area);
    expect(kindAxisOf(FEATURE_KIND.Aggregate)).toBe(FEATURE_KIND_AXIS.Area);
  });

  it('every domain kind maps into ALL_FEATURE_KIND_AXES', () => {
    for (const kind of Object.values(FEATURE_KIND)) {
      expect(ALL_FEATURE_KIND_AXES).toContain(kindAxisOf(kind));
    }
  });
});
