// U36 — 押せない項目の理由の文 (受け入れ基準 9, FR-115).

import { describe, expect, it } from 'vitest';

import { DISABLE_REASON } from './items';
import { disableReasonMessage } from './messages';

describe('U36 拒否理由の日本語写像 (受け入れ基準 9)', () => {
  it('無効項目の日本語理由を返す (FR-115)', () => {
    const msg = disableReasonMessage(DISABLE_REASON.MergeNeedsMoreTargets);
    expect(msg).toContain('結合');
  });
});
