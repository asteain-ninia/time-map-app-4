// U34 / FR-42 グローバル階層深度スライダー + FR-43 個別フォーカス — presentational
// control unit tests. Locks: (a) the depth slider / ± buttons report intent through
// onGlobalDepth clamped to [0, max(maxDepth,1)]; (b) the 個別フォーカス group is
// ALWAYS rendered at a constant width with DISABLED (never hidden) controls when
// their precondition is absent (第6工程 B2: the 上部バー's occupied width must not
// depend on the selection — a selection-driven re-wrap of the menu-bar row used to
// shift the whole map cell 28px); (c) apply / depth-M / emphasize / clear each
// drive their callback.

/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import { DISPLAY_CONTROL_STRINGS } from '../shell/strings';

import { GlobalDepthControl, type GlobalDepthControlProps } from './GlobalDepthControl';

function renderControl(overrides: Partial<GlobalDepthControlProps> = {}) {
  const props: GlobalDepthControlProps = {
    globalDepth: 0,
    maxDepth: 3,
    onGlobalDepth: vi.fn(),
    activeFeatureLabel: null,
    focusActive: false,
    focusDepth: 0,
    focusEmphasize: false,
    onApplyFocus: vi.fn(),
    onFocusDepth: vi.fn(),
    onEmphasize: vi.fn(),
    onClearFocus: vi.fn(),
    ...overrides,
  };
  const result = render(<GlobalDepthControl {...props} />);
  return Object.assign(props, { rerender: result.rerender });
}

describe('GlobalDepthControl — グローバル階層深度スライダー (FR-42)', () => {
  it('shows the current depth N and the derived max in the readout', () => {
    renderControl({ globalDepth: 1, maxDepth: 4 });
    expect(screen.getByTestId('global-depth-readout')).toHaveTextContent('深さ: 1');
    expect(screen.getByTestId('global-depth-readout')).toHaveTextContent('/ 4');
  });

  it('bounds the slider to [0, maxDepth] and reports a slider change through onGlobalDepth', () => {
    const props = renderControl({ globalDepth: 0, maxDepth: 3 });
    const slider = screen.getByTestId('global-depth-slider');
    expect(slider).toHaveAttribute('min', '0');
    expect(slider).toHaveAttribute('max', '3');
    fireEvent.change(slider, { target: { value: '2' } });
    expect(props.onGlobalDepth).toHaveBeenCalledWith(2);
  });

  it('keeps the slider operable (max ≥ 1) even when the data is entirely top-level', () => {
    renderControl({ globalDepth: 0, maxDepth: 0 });
    expect(screen.getByTestId('global-depth-slider')).toHaveAttribute('max', '1');
  });

  it('the − / ＋ buttons step the depth and clamp at the bounds', () => {
    const inc = renderControl({ globalDepth: 0, maxDepth: 3 });
    fireEvent.click(
      screen.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthUpLabel }),
    );
    expect(inc.onGlobalDepth).toHaveBeenLastCalledWith(1);
    // At the floor, − is disabled (no negative depth).
    const down = screen.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthDownLabel });
    expect(down).toBeDisabled();
    inc.rerender(<GlobalDepthControl {...inc} globalDepth={3} />);
    fireEvent.click(down);
    expect(inc.onGlobalDepth).toHaveBeenLastCalledWith(2);
  });

  it('disables ＋ at the ceiling', () => {
    renderControl({ globalDepth: 3, maxDepth: 3 });
    expect(
      screen.getByRole('button', { name: DISPLAY_CONTROL_STRINGS.globalDepthUpLabel }),
    ).toBeDisabled();
  });
});

describe('GlobalDepthControl — 個別フォーカス (FR-43, 常設・disabled ゲート)', () => {
  it('第6工程 B2: 無選択でもグループは常設 — apply は disabled placeholder、下位は disabled', () => {
    // The group must OCCUPY THE SAME WIDTH regardless of selection so the 上部バー
    // never re-wraps on select/deselect (the 28px map-cell jump root). Controls
    // disable — they never disappear.
    renderControl({ activeFeatureLabel: null, focusActive: false });
    expect(screen.getByTestId('depth-focus')).toBeInTheDocument();
    const apply = screen.getByTestId('depth-focus-apply');
    expect(apply).toBeDisabled();
    expect(apply).toHaveTextContent('地物の選択が必要です');
    expect(screen.getByTestId('depth-focus-depth')).toBeDisabled();
    expect(screen.getByTestId('depth-focus-emphasize')).toBeDisabled();
    expect(screen.getByTestId('depth-focus-clear')).toBeDisabled();
    // BH1-18: 無効の間も「やめる」が何をやめるのか吹き出しで言う。
    const bubble = screen.getByTestId('tooltip-bubble');
    expect(bubble).toHaveTextContent(DISPLAY_CONTROL_STRINGS.clearFocusHint);
    expect(screen.getByTestId('depth-focus-clear').getAttribute('aria-describedby')).toBe(bubble.id);
  });

  it('選んだ地物がその年に存在しないときは、名前の代わりに存在しないと言う（1-9）', () => {
    renderControl({ activeFeatureLabel: null, activeFeatureAbsentAt: timePointYear(1200) });
    const apply = screen.getByTestId('depth-focus-apply');
    expect(apply).toBeDisabled();
    expect(apply).toHaveTextContent('選択中の地物はこの年に存在しません');
    expect(apply.textContent).not.toMatch(/area-/);
  });

  it('offers「深掘り」for the selected feature and reports onApplyFocus', () => {
    const props = renderControl({ activeFeatureLabel: '神聖ラヴェイエ帝国', focusActive: false });
    const apply = screen.getByTestId('depth-focus-apply');
    expect(apply).toBeEnabled();
    expect(apply).toHaveTextContent('神聖ラヴェイエ帝国');
    // No focus yet → depth-M / emphasize / clear stay DISABLED (常設, never hidden).
    expect(screen.getByTestId('depth-focus-clear')).toBeDisabled();
    expect(screen.getByTestId('depth-focus-depth')).toBeDisabled();
    fireEvent.click(apply);
    expect(props.onApplyFocus).toHaveBeenCalledTimes(1);
  });

  it('when a focus is active, exposes depth-M / emphasize / clear and drives each callback', () => {
    const props = renderControl({
      activeFeatureLabel: '辺境州',
      focusActive: true,
      focusDepth: 2,
      focusEmphasize: true,
    });
    fireEvent.change(screen.getByTestId('depth-focus-depth'), { target: { value: '3' } });
    expect(props.onFocusDepth).toHaveBeenCalledWith(3);

    fireEvent.click(screen.getByTestId('depth-focus-emphasize'));
    expect(props.onEmphasize).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByTestId('depth-focus-clear'));
    expect(props.onClearFocus).toHaveBeenCalledTimes(1);
  });

  it('深さの欄を空にしても 0 へ落とさず、打ち直せる', () => {
    const props = renderControl({ activeFeatureLabel: '辺境州', focusActive: true, focusDepth: 2 });
    const input = screen.getByTestId('depth-focus-depth');
    fireEvent.change(input, { target: { value: '' } });
    expect(props.onFocusDepth).not.toHaveBeenCalled();
    expect(input).toHaveValue(null);
    fireEvent.change(input, { target: { value: '12' } });
    expect(props.onFocusDepth).toHaveBeenCalledWith(12);
  });

  it('欄から離れたときは小数・負の数を丸めて渡し、大きすぎる整数は渡さない', () => {
    const props = renderControl({ activeFeatureLabel: '辺境州', focusActive: true, focusDepth: 2 });
    const input = screen.getByTestId('depth-focus-depth');
    fireEvent.change(input, { target: { value: '2.6' } });
    expect(props.onFocusDepth).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(props.onFocusDepth).toHaveBeenCalledWith(3);
    fireEvent.change(input, { target: { value: '-1' } });
    fireEvent.blur(input);
    expect(props.onFocusDepth).toHaveBeenCalledWith(0);
    fireEvent.change(input, { target: { value: '1e20' } });
    fireEvent.blur(input);
    expect(props.onFocusDepth).toHaveBeenCalledTimes(2);
    expect(input).toHaveValue(2);
  });

  it('打ちかけのまま切られたり外から値が変わったりしたら下書きを捨てる', () => {
    const props = renderControl({ activeFeatureLabel: '辺境州', focusActive: true, focusDepth: 2 });
    const input = screen.getByTestId('depth-focus-depth');
    fireEvent.change(input, { target: { value: '' } });
    expect(input).toHaveValue(null);
    props.rerender(<GlobalDepthControl {...props} focusActive={false} />);
    expect(input).toBeDisabled();
    expect(input).toHaveValue(2);
    props.rerender(<GlobalDepthControl {...props} focusActive focusDepth={5} />);
    expect(input).toHaveValue(5);
    // 自分が渡した値への変化では打ちかけを消さない（先行ゼロを保つ）。
    fireEvent.change(input, { target: { value: '07' } });
    expect(props.onFocusDepth).toHaveBeenCalledWith(7);
    props.rerender(<GlobalDepthControl {...props} focusActive focusDepth={7} />);
    expect(input).toHaveValue(7);
    expect((input as HTMLInputElement).value).toBe('07');
  });

  it('深さの欄に大きすぎる数を入れても無限大を渡さない', () => {
    const props = renderControl({ activeFeatureLabel: '辺境州', focusActive: true, focusDepth: 2 });
    const input = screen.getByTestId('depth-focus-depth');
    fireEvent.change(input, { target: { value: '1e999' } });
    fireEvent.blur(input);
    expect(props.onFocusDepth).not.toHaveBeenCalled();
    expect(input).toHaveValue(2);
  });
});
