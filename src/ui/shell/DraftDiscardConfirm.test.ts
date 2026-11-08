// @vitest-environment jsdom
// 道具の window の keydown が打鍵を受けない条件の 1 本（`toolKeyIgnored`）。
// 5 道具（追加・分ける・穴あけ・輪郭）が同じこの述語を入口で通す（教訓 5.75）。

import { describe, expect, it } from 'vitest';

import { toolKeyIgnored } from './DraftDiscardConfirm';

const key = (init: KeyboardEventInit & { keyCode?: number }): KeyboardEvent =>
  new KeyboardEvent('keydown', init);

describe('toolKeyIgnored', () => {
  it('板が開いていれば Escape 以外を受けない', () => {
    expect(toolKeyIgnored(true, key({ key: 'z', ctrlKey: true }))).toBe(true);
    expect(toolKeyIgnored(true, key({ key: 'Escape' }))).toBe(false);
    expect(toolKeyIgnored(false, key({ key: 'z', ctrlKey: true }))).toBe(false);
  });

  it('日本語変換の最中の打鍵は、板の有無によらず受けない（バグ狩り 1-2）', () => {
    expect(toolKeyIgnored(false, key({ key: 'Escape', isComposing: true }))).toBe(true);
    expect(toolKeyIgnored(false, key({ key: 'Escape', keyCode: 229 }))).toBe(true);
    expect(toolKeyIgnored(true, key({ key: 'Escape', isComposing: true }))).toBe(true);
  });
});
