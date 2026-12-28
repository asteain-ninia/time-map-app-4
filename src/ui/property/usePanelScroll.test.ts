// 「選んだ地物」の欄で、スクロールさせる対象と、入力中の欄を表示するために動かす量（B585）。jsdom は
// 寸法を計算しないため、ここでは計算式だけを確認する。実寸は `e2e/b585-property-scroll.spec.ts` で
// 確認する。

import { describe, expect, it } from 'vitest';

import { PANEL_SCROLL, panelScrollOf, revealDelta } from './usePanelScroll';

describe('B585: スクロールする所は 1 つで、動かない部品をできるだけ残す', () => {
  // 見出し 67px・本文の下限 28px。
  const at = (available: number, saveBar: number) =>
    panelScrollOf({ available, head: 67, saveBar, bodyMin: 28 });

  it('本文に 1 行分が残れば、本文だけをスクロールさせる', () => {
    expect(at(251, 115)).toBe(PANEL_SCROLL.Body);
    expect(at(210, 115)).toBe(PANEL_SCROLL.Body);
  });

  it('残らなければ見出しも一緒に送り、保存の列は残す', () => {
    expect(at(208, 115)).toBe(PANEL_SCROLL.Main);
    expect(at(143, 115)).toBe(PANEL_SCROLL.Main);
  });

  it('保存の列だけで埋まれば、欄の全体を送る', () => {
    expect(at(141, 115)).toBe(PANEL_SCROLL.Whole);
  });

  it('1px 未満の端数では切り替えない', () => {
    expect(at(209.5, 115)).toBe(PANEL_SCROLL.Body);
  });
});

describe('B585: 入力中の欄を見える範囲へ送る量', () => {
  const view = { top: 100, bottom: 200 };

  it('縁まで見えていれば動かさない', () => {
    expect(revealDelta(view, { top: 110, bottom: 136 })).toBe(0);
  });

  it('下に隠れた欄は下端へ、上に隠れた欄は上端へ、縁の分を足して送る', () => {
    expect(revealDelta(view, { top: 190, bottom: 216 })).toBe(19);
    expect(revealDelta(view, { top: 90, bottom: 116 })).toBe(-13);
  });

  it('見える範囲より高い欄は、範囲を埋めるところで止める', () => {
    expect(revealDelta(view, { top: 80, bottom: 260 })).toBe(0);
    expect(revealDelta(view, { top: 150, bottom: 400 })).toBe(47);
    expect(revealDelta(view, { top: -50, bottom: 170 })).toBe(-27);
  });
});
