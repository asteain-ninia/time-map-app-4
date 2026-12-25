// 時間軸で年を動かした後の Alt+←（B619）。

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { StatusMessageStore } from '../shell/status-message';
import { createSessionStore, TIME_CHANGE_SOURCE, type MoveTime } from '../state/store';

import { formatTimePoint } from './time-display';
import { Timeline } from './Timeline';

beforeEach(() => {
  vi.useFakeTimers();
  // 既定の窓の幅。狭いと 10 年送りなどが「≫」の中へ畳まれる。
  Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
  // つまみの割合を年に直すには、軸の幅が要る。
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 28));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function setup(at: TimePoint = timePointYear(1000)) {
  const store = createSessionStore<null>({ initialDomain: null, initial: { currentTime: at } });
  const registry = new CommandRegistry();
  const status = new StatusMessageStore();
  const move: { current: MoveTime | null } = { current: null };
  render(<Timeline store={store} registry={registry} statusMessages={status} moveTimeRef={move} />);
  const now = (): string => formatTimePoint(store.getState().currentTime);
  const run = (id: (typeof COMMAND_ID)[keyof typeof COMMAND_ID]): void => {
    act(() => { registry.dispatch(id); });
  };
  const back = (): string => {
    run(COMMAND_ID.TimeBack);
    return now();
  };
  const jump = (year: number): void => {
    const field = screen.getByLabelText('直接ジャンプ 年');
    fireEvent.change(field, { target: { value: String(year) } });
    fireEvent.keyDown(field, { key: 'Enter' });
  };
  /** 歴史の錨の行を押したのと同じ口。 */
  const pressRow = (time: TimePoint): void => {
    act(() => { move.current?.(time, TIME_CHANGE_SOURCE.AnchorSync, () => {}); });
  };
  return { store, status, now, run, back, jump, pressRow };
}

describe('B619 — 表示中の時点と同じ歴史の錨の行を押しても、Alt+← は空振りしない', () => {
  it('行を 2 回押した後も、1 回で前の年へ戻る', () => {
    const bench = setup();
    bench.jump(2000);
    bench.pressRow(timePointYear(2000));
    bench.pressRow(timePointYear(2000));
    expect(bench.back()).toBe('1000年');
  });

  it('1200年と 1200年1月1日は同じ時点として扱う', () => {
    const bench = setup();
    bench.jump(1200);
    bench.pressRow(timePointYearMonthDay(1200, 1, 1));
    expect(bench.now()).toBe('1200年1月1日');
    expect(bench.back()).toBe('1000年');
  });

  it('行を押してから移った先からは、押した行の年へ戻る', () => {
    const bench = setup();
    bench.jump(2000);
    bench.pressRow(timePointYear(2000));
    bench.jump(3000);
    expect([bench.back(), bench.back()]).toEqual(['2000年', '1000年']);
  });
});
