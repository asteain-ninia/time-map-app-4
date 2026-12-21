// @vitest-environment jsdom
// 道具の window の keydown が打鍵を受けない条件の 1 本（`toolKeyIgnored`）。
// 5 道具（追加・分ける・穴あけ・輪郭）が同じこの述語を入口で通す（教訓 5.75）。

import { afterEach, describe, expect, it } from 'vitest';

import { escapeAsksBeforeDiscard, toolKeyIgnored } from './DraftDiscardConfirm';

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

describe('toolKeyIgnored: ほかの板・メニューが開いている間（B403）', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('ほかのモーダルが開いていれば Escape も含めて受けない', () => {
    document.body.innerHTML = '<div role="dialog" aria-modal="true"></div>';
    expect(toolKeyIgnored(false, key({ key: 'z', ctrlKey: true }))).toBe(true);
    expect(toolKeyIgnored(false, key({ key: 'Enter' }))).toBe(true);
    // Escape は開いている板だけを閉じる。道具の階段まで下りない。
    expect(toolKeyIgnored(false, key({ key: 'Escape' }))).toBe(true);
  });

  it('メニューが開いていれば受けない', () => {
    document.body.innerHTML = '<ul role="menu"></ul>';
    expect(toolKeyIgnored(false, key({ key: 'z', ctrlKey: true }))).toBe(true);
    expect(toolKeyIgnored(false, key({ key: 'Escape' }))).toBe(true);
  });

  it('自分の「捨てますか」の板だけなら Escape は従来どおり通す', () => {
    document.body.innerHTML =
      '<div class="draft-discard-dialog" role="alertdialog" aria-modal="true"></div>';
    expect(toolKeyIgnored(true, key({ key: 'Escape' }))).toBe(false);
    expect(toolKeyIgnored(true, key({ key: 'z', ctrlKey: true }))).toBe(true);
  });

  it('モーダルでない板（aria-modal が真でない）は止めない', () => {
    document.body.innerHTML = '<div role="dialog" aria-modal="false"></div>';
    expect(toolKeyIgnored(false, key({ key: 'z', ctrlKey: true }))).toBe(false);
  });
});

describe('escapeAsksBeforeDiscard（B401）', () => {
  it('道具の入力に打ちかけがあれば、焦点がどこでも聞く', () => {
    expect(escapeAsksBeforeDiscard(true, false, true)).toBe(true);
    expect(escapeAsksBeforeDiscard(true, true, true)).toBe(true);
  });

  it('打ちかけが無くても、焦点のある欄が手付かずを名乗らなければ聞く', () => {
    expect(escapeAsksBeforeDiscard(false, true, false)).toBe(true);
  });

  it('打ちかけが無く、欄が手付かずか欄の外なら聞かない', () => {
    expect(escapeAsksBeforeDiscard(false, true, true)).toBe(false);
    expect(escapeAsksBeforeDiscard(false, false, false)).toBe(false);
  });
});
