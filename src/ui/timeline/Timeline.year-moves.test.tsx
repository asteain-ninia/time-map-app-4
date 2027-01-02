// 時間軸の、ひと続きの移動の後の Alt+←（B604・B618・B619）と、年送りのボタンの押し方（B620・B621）。

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { timePointYear, timePointYearMonthDay, type TimePoint } from '../../domain/time/time-point';
import { COMMAND_ID, CommandRegistry } from '../shell/commands';
import { StatusMessageStore } from '../shell/status-message';
import { createSessionStore, TIME_CHANGE_SOURCE, type MoveTime } from '../state/store';

import { PLAYBACK_TICK_MS } from './playback';
import { RAIL_STRINGS } from './rail-strings';
import { formatTimePoint } from './time-display';
import { Timeline } from './Timeline';
import { LONG_PRESS_DELAY_MS, LONG_PRESS_INTERVAL_MS } from './useLongPress';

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
    const field = screen.getByLabelText(RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle));
    fireEvent.change(field, { target: { value: String(year) } });
    fireEvent.keyDown(field, { key: 'Enter' });
  };
  /** 歴史の錨の行を押したのと同じ口。 */
  const pressRow = (time: TimePoint): void => {
    act(() => { move.current?.(time, TIME_CHANGE_SOURCE.AnchorSync, () => {}); });
  };
  return { store, status, now, run, back, jump, pressRow };
}

const slider = (): HTMLElement => screen.getByLabelText(RAIL_STRINGS.sliderLabel);
const slideTo = (fraction: number): void => {
  fireEvent.change(slider(), { target: { value: String(fraction) } });
};
const forward = (): HTMLElement =>
  screen.getByRole('button', { name: RAIL_STRINGS.stepForwardLabel(1, '年') });
const playButton = (): HTMLElement => screen.getByRole('button', { name: RAIL_STRINGS.playLabel });
/** 長押しの繰り返しを 1 回ずつ進める（描画を挟まないと、同じ年から何度も数えてしまう）。 */
const holdRepeats = (count: number): void => {
  act(() => { vi.advanceTimersByTime(LONG_PRESS_DELAY_MS); });
  for (let i = 0; i < count; i += 1) {
    act(() => { vi.advanceTimersByTime(LONG_PRESS_INTERVAL_MS); });
  }
};
const playTicks = (count: number): void => {
  for (let i = 0; i < count; i += 1) {
    act(() => { vi.advanceTimersByTime(PLAYBACK_TICK_MS); });
  }
};

describe('B604・B618 — ひと続きの移動の後の Alt+← は、始める前の年へ戻る', () => {
  it('つまみを引いた後（60 回動いても、引く前の年と、その前の年が残る）', () => {
    const bench = setup();
    bench.jump(1500);
    fireEvent.pointerDown(slider());
    for (let i = 1; i <= 60; i += 1) slideTo(0.2 + i / 200);
    fireEvent.pointerUp(window);
    expect(bench.now()).toBe('5000年');
    expect(bench.back()).toBe('1500年');
    expect(bench.back()).toBe('1000年');
    expect(bench.back()).toBe('1000年');
    expect(bench.status.get()?.text).toBe(RAIL_STRINGS.noBackHistory);
  });

  it('つまみを 2 回引いたら、1 回ずつ戻る', () => {
    const bench = setup();
    for (const fraction of [0.3, 0.6]) {
      fireEvent.pointerDown(slider());
      slideTo(fraction - 0.1);
      slideTo(fraction);
      fireEvent.pointerUp(window);
    }
    expect([bench.back(), bench.back()]).toEqual(['3000年', '1000年']);
  });

  it('つまみを動かさずに離した・元の年へ引き戻して離したときは、その前の年へ戻る', () => {
    const bench = setup();
    bench.jump(3000);
    fireEvent.pointerDown(slider());
    fireEvent.pointerUp(window);
    fireEvent.pointerDown(slider());
    slideTo(0.5);
    slideTo(0.3);
    fireEvent.pointerUp(window);
    expect(bench.now()).toBe('3000年');
    expect(bench.back()).toBe('1000年');
  });

  it.each(['pointerCancel', 'blur'] as const)('引きが %s で終わっても、次の移動は別に数える', (end) => {
    const bench = setup();
    fireEvent.pointerDown(slider());
    slideTo(0.4);
    slideTo(0.5);
    fireEvent[end](window);
    bench.jump(7000);
    expect([bench.back(), bench.back()]).toEqual(['5000年', '1000年']);
  });

  it('［次へ］の長押しの後。途中でボタンの外へ出ても同じ', () => {
    const bench = setup();
    fireEvent.pointerDown(forward());
    holdRepeats(5);
    fireEvent.pointerLeave(forward());
    expect(bench.now()).toBe('1006年');
    fireEvent.pointerDown(forward());
    holdRepeats(3);
    fireEvent.pointerUp(forward());
    expect(bench.now()).toBe('1010年');
    expect([bench.back(), bench.back()]).toEqual(['1006年', '1000年']);
  });

  it('［次へ］の長押しの途中で窓が裏へ回ると、年送りが止まり、次の移動は別に数える', () => {
    const bench = setup();
    fireEvent.pointerDown(forward());
    holdRepeats(2);
    fireEvent.blur(window);
    const stoppedAt = bench.now();
    holdRepeats(5);
    expect(bench.now()).toBe(stoppedAt);
    bench.jump(7000);
    bench.jump(8000);
    expect([bench.back(), bench.back(), bench.back()]).toEqual(['7000年', stoppedAt, '1000年']);
  });

  it('年送りのキーを押し続けた後。離して押し直した分は別に数える', () => {
    const bench = setup();
    const hold = (repeats: number): void => {
      fireEvent.keyDown(document.body, { key: '.', code: 'Period' });
      bench.run(COMMAND_ID.TimeStepForward1);
      for (let i = 0; i < repeats; i += 1) {
        fireEvent.keyDown(document.body, { key: '.', code: 'Period', repeat: true });
        bench.run(COMMAND_ID.TimeStepForward1);
      }
      fireEvent.keyUp(document.body, { key: '.', code: 'Period' });
    };
    hold(4);
    hold(0);
    hold(2);
    expect(bench.now()).toBe('1009年');
    expect([bench.back(), bench.back(), bench.back()]).toEqual(['1006年', '1005年', '1000年']);
  });

  it('Shift を押したままボタンを続けて押したときは、1 回ずつ数える', () => {
    const bench = setup();
    fireEvent.keyDown(document.body, { key: 'Shift', code: 'ShiftLeft' });
    for (let i = 0; i < 2; i += 1) {
      fireEvent.keyDown(document.body, { key: 'Shift', code: 'ShiftLeft', repeat: true });
      fireEvent.pointerDown(forward());
      fireEvent.pointerUp(forward());
    }
    expect([bench.back(), bench.back()]).toEqual(['1001年', '1000年']);
  });

  it('Alt+← を押し続けると、1 つずつ戻り続ける', () => {
    const bench = setup();
    for (const year of [2000, 3000, 4000]) bench.jump(year);
    const seen: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      fireEvent.keyDown(document.body, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true, repeat: i > 0 });
      seen.push(bench.back());
    }
    fireEvent.keyUp(document.body, { key: 'ArrowLeft', code: 'ArrowLeft' });
    expect(seen).toEqual(['3000年', '2000年', '1000年']);
  });

  it('再生が時間軸の終わりに着いて止まった後', () => {
    const bench = setup(timePointYear(9998));
    fireEvent.change(screen.getByLabelText(RAIL_STRINGS.speedAriaLabel), { target: { value: '10' } });
    fireEvent.click(playButton());
    playTicks(5);
    expect(bench.now()).toBe('10000年');
    expect(playButton()).toBeTruthy();
    expect(bench.back()).toBe('9998年');
  });

  it('年が動く前に再生を止めたときは、その前の年へ戻る', () => {
    const bench = setup();
    bench.jump(3000);
    fireEvent.click(playButton());
    playTicks(2);
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.pauseLabel }));
    expect(bench.now()).toBe('3000年');
    expect(bench.back()).toBe('1000年');
  });

  it('再生中に Alt+← で戻った後も、もう一度戻れる年が消えない', () => {
    const bench = setup();
    bench.jump(3000);
    fireEvent.click(playButton());
    playTicks(25);
    expect(bench.back()).toBe('3000年');
    playTicks(25);
    fireEvent.click(screen.getByRole('button', { name: RAIL_STRINGS.pauseLabel }));
    expect([bench.back(), bench.back()]).toEqual(['3000年', '1000年']);
  });

  it('下書きの確認で止まった引きは、［破棄する］で動いたときに 1 件だけ数える', () => {
    const bench = setup();
    bench.jump(1500);
    let held: (() => void) | null = null;
    const remove = bench.store.getState().addTimeChangeGate((time, source, andThen) => {
      if (held === null || !passing) {
        held = () => bench.store.getState().setCurrentTime(time, source, andThen);
        return true;
      }
      return false;
    });
    let passing = false;
    fireEvent.pointerDown(slider());
    slideTo(0.4);
    slideTo(0.5);
    fireEvent.pointerUp(window);
    expect(bench.now()).toBe('1500年');
    passing = true;
    act(() => { held?.(); });
    remove();
    expect(bench.now()).toBe('5000年');
    expect([bench.back(), bench.back()]).toEqual(['1500年', '1000年']);
  });
});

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

describe('B620・B621 — 年送りのボタンの押し方', () => {
  it('キーボードの Enter・Space（detail が 0 の click だけが来る）で 1 年動く。押し続けた分も続けて動く', () => {
    const bench = setup();
    fireEvent.click(forward(), { detail: 0 });
    expect(bench.now()).toBe('1001年');
    // Enter を押し続けると、click が続けて発生する。離せば止まり、繰り返しのタイマーは残らない。
    fireEvent.click(forward(), { detail: 0 });
    fireEvent.click(forward(), { detail: 0 });
    act(() => { vi.advanceTimersByTime(3000); });
    expect(bench.now()).toBe('1003年');
  });

  it('マウスで 1 回押したときは 1 年だけ動く（押下の後の click で重ねて動かない）', () => {
    const bench = setup();
    fireEvent.pointerDown(forward(), { button: 0 });
    fireEvent.pointerUp(forward(), { button: 0 });
    fireEvent.click(forward(), { detail: 1 });
    expect(bench.now()).toBe('1001年');
  });

  it.each([['中', 1], ['右', 2]] as const)('%sボタンでは動かない', (_name, button) => {
    const bench = setup();
    fireEvent.pointerDown(forward(), { button });
    holdRepeats(3);
    fireEvent.pointerUp(forward(), { button });
    expect(bench.now()).toBe('1000年');
  });

  it('押している間に pointercancel が来たら、送りが止まる', () => {
    const bench = setup();
    fireEvent.pointerDown(forward());
    fireEvent.pointerCancel(forward());
    holdRepeats(3);
    expect(bench.now()).toBe('1001年');
  });
});
