// 見た目の点検の判定（e2e/control-metrics.ts の controlProblems）のうち、ウィンドウの外へ出た部品の
// 扱い。スクロールで届くかどうかは縦横を分けて判定する（docs/現状.md の B103）: 縦に
// スクロールできる領域内にあっても、横にはみ出した部品は横にスクロールできなければ届かない。
import { describe, expect, it } from 'vitest';
import { controlProblems, type ControlMetrics } from '../../e2e/control-metrics';

const base: ControlMetrics = {
  tag: 'button',
  type: null,
  testid: 'probe',
  cls: '',
  text: '探針',
  w: 40,
  h: 28,
  lines: 1,
  clipped: false,
  fontSize: '12px',
  border: '1px solid rgb(170, 177, 189)',
  radius: '4px',
  bg: 'rgb(255, 255, 255)',
  color: 'rgb(31, 39, 51)',
  whiteSpace: 'nowrap',
  offscreenX: false,
  offscreenY: false,
  inScrollerX: false,
  inScrollerY: false,
  disabled: false,
  pressed: false,
  opacity: 1,
  contrast: 10,
};

describe('controlProblems の窓の外の判定（B103）', () => {
  it('窓の中に居れば問題なし', () => {
    expect(controlProblems([base])).toEqual([]);
  });

  it('縦に送れる欄の中で横にはみ出したら、届かないと言う', () => {
    const problems = controlProblems([{ ...base, offscreenX: true, inScrollerY: true }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('横');
  });

  it('横に送れる欄の中で横にはみ出しても、送れば届く', () => {
    expect(controlProblems([{ ...base, offscreenX: true, inScrollerX: true }])).toEqual([]);
  });

  it('縦に送れる欄の中で縦にはみ出しても、送れば届く', () => {
    expect(controlProblems([{ ...base, offscreenY: true, inScrollerY: true }])).toEqual([]);
  });

  it('横に送れるだけの欄の中で縦にはみ出したら、届かないと言う', () => {
    const problems = controlProblems([{ ...base, offscreenY: true, inScrollerX: true }]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('縦');
  });

  it('縦横ともはみ出して横にしか送れなければ、縦だけを言う', () => {
    const problems = controlProblems([
      { ...base, offscreenX: true, offscreenY: true, inScrollerX: true },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('縦');
    expect(problems[0]).not.toContain('横');
  });
});
