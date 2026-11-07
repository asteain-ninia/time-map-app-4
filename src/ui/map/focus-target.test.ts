import { describe, expect, it } from 'vitest';

import { resolveFocusTarget } from './focus-target';

describe('resolveFocusTarget（1-9）', () => {
  it('選択なしは「選ぶと使えます」の側', () => {
    expect(resolveFocusTarget(null, [])).toEqual({ label: null, absent: false });
  });
  it('その年に存在しない地物は、id を名前として返さず「存在しない」と言う', () => {
    const r = resolveFocusTarget('area-245', []);
    expect(r.label).toBeNull();
    expect(r.absent).toBe(true);
  });
});
