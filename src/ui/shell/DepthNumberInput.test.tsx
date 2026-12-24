// B499 — 深さ・表示の板の数値欄で Ctrl+Z が年の欄だけを戻す問題。
//
// この欄には文字の取り消しの名乗りが無く、既定の動きがそのまま走っていた。
// 何も打っていないとき・矢印キーで変えたとき・打った分を戻し切った後のもう1回は、
// この欄の文字の履歴が無いため、ブラウザの取り消しが前に打った別の欄（年の欄）へ
// 届いて、その欄だけが戻っていた。
//
// 直しは、欄自身が焦点の入っている間の文字の履歴を持ち、Ctrl+Z / Ctrl+Y を
// 自分で受けて既定の動きを止める形。名乗りは常に `blocked` で、大域の打鍵の側も
// 既定の動きを止める。戻すものが無ければ何も起きない（別の欄へ届かない）。

/// <reference types="@testing-library/jest-dom" />

import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { DepthNumberInput } from './DepthNumberInput';

function Harness(props: { initial: number; onCommit: (depth: number) => void }): JSX.Element {
  const [value, setValue] = useState(props.initial);
  return (
    <DepthNumberInput
      value={value}
      disabled={false}
      testId="depth"
      ariaLabel="深さ"
      onCommit={(depth) => {
        props.onCommit(depth);
        setValue(depth);
      }}
    />
  );
}

describe('DepthNumberInput の文字の履歴（B499）', () => {
  it('文字の履歴は欄自身が持つと名乗る（既定の動きを別の欄へ届かせない）', () => {
    render(<Harness initial={2} onCommit={vi.fn()} />);
    expect(screen.getByTestId('depth')).toHaveAttribute('data-text-history', 'blocked');
  });

  it('打った分を Ctrl+Z で戻し、戻し切った後のもう1回は何もしない', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '25' } });
    expect(onCommit).toHaveBeenLastCalledWith(25);

    const undo = fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).toBe(false); // 既定の動きは止める
    expect(input).toHaveValue(2);
    expect(onCommit).toHaveBeenLastCalledWith(2);

    onCommit.mockClear();
    const again = fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(again).toBe(false); // 戻し切った後も既定の動きは止める（B499 の核心）
    expect(input).toHaveValue(2);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('何も打っていないときの Ctrl+Z は何もしない', () => {
    const onCommit = vi.fn();
    render(<Harness initial={3} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    const undo = fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(undo).toBe(false);
    expect(input).toHaveValue(3);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('矢印キーで変えた分も Ctrl+Z で戻る', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    // 矢印キーの増減はブラウザが値を変えて change を出す形で届く。
    fireEvent.change(input, { target: { value: '3' } });
    expect(onCommit).toHaveBeenLastCalledWith(3);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(2);
    expect(onCommit).toHaveBeenLastCalledWith(2);
  });

  it('戻した分は Ctrl+Y と Ctrl+Shift+Z でやり直せる', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(2);
    fireEvent.keyDown(input, { key: 'y', ctrlKey: true });
    expect(input).toHaveValue(7);
    expect(onCommit).toHaveBeenLastCalledWith(7);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(input, { key: 'Z', ctrlKey: true, shiftKey: true });
    expect(input).toHaveValue(7);
  });

  it('戻した後に打ち直すと、やり直しの分は消える', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    fireEvent.change(input, { target: { value: '9' } });
    onCommit.mockClear();
    fireEvent.keyDown(input, { key: 'y', ctrlKey: true });
    expect(input).toHaveValue(9);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('焦点を外して入れ直すと、その時点の文字が新しい基準になる', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    fireEvent.blur(input);
    fireEvent.focus(input);
    onCommit.mockClear();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(7);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('外から値が変わったら、古い文字の履歴は捨てる', () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <DepthNumberInput value={2} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    // 取り消しなどで外から別の値になった形。下書きは捨てられ、履歴も追随する。
    rerender(
      <DepthNumberInput value={5} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    expect(input).toHaveValue(5);
    onCommit.mockClear();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(5);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('DepthNumberInput の文字の履歴（続き）', () => {
  it('外から自分が渡した値へ戻ってきても、古い履歴は残らない', () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <DepthNumberInput value={2} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '7' } });
    // 自分が渡した 7 が値として戻ってきた後、外から 2、続けて 7 へ変わる形。
    rerender(
      <DepthNumberInput value={7} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    rerender(
      <DepthNumberInput value={2} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    rerender(
      <DepthNumberInput value={7} disabled={false} testId="depth" ariaLabel="深さ" onCommit={onCommit} />,
    );
    expect(input).toHaveValue(7);
    onCommit.mockClear();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(7);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('空欄のような途中の形を跨いで戻せる', () => {
    const onCommit = vi.fn();
    render(<Harness initial={2} onCommit={onCommit} />);
    const input = screen.getByTestId('depth');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.change(input, { target: { value: '5' } });
    expect(onCommit).toHaveBeenLastCalledWith(5);
    onCommit.mockClear();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(null);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(input).toHaveValue(2);
    expect(onCommit).toHaveBeenLastCalledWith(2);
  });
});
