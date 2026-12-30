import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { getCalendar } from '../domain/time/calendar';
import { denormalize, normalize, type Normalized } from '../domain/time/normalized';
import type { DomainProject } from '../domain/persistence';
import { timePointYear as year, timePointYearMonth as month, timePointYearMonthDay as day, type TimePoint } from '../domain/time/time-point';
import { mountApp, type AppBench } from './fixtures-app-bench';
import { buildEmptyProject } from './file-ops/save-context';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { readRailObservation } from './e2e/rail-observation';
import { RAIL_STRINGS } from './timeline/rail-strings';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  captured.stores.length = 0;
});
vi.setConfig({ testTimeout: 60_000 });

async function open(min: TimePoint, max: TimePoint, at: TimePoint): Promise<AppBench> {
  const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, buildEmptyProject());
  act(() => {
    app.store.getState().setTimelineRange(min, max);
    app.store.getState().setCurrentTime(at, TIME_CHANGE_SOURCE.NumericJump);
  });
  await app.flush();
  return app;
}
async function press(app: AppBench, fraction: number): Promise<void> {
  const lane = screen.getByTestId('anchor-lane');
  const bounds = lane.getBoundingClientRect();
  act(() => fireEvent.pointerDown(lane, { button: 0, clientX: bounds.left + bounds.width * fraction }));
  await app.flush();
  expect(screen.getByTestId('timeline-ticks')).toHaveAttribute('data-playhead-outside', 'false');
}
const current = (app: AppBench) => app.store.getState().currentTime;
const unit = () => screen.getByTestId('timeline-ticks-unit').textContent;

it('B1058: 日の目盛りで帯を押すと、押した日へ移る（うるう年の2月29日）', async () => {
  const app = await open(day(1200, 2, 27), day(1200, 3, 2), day(1200, 2, 28));
  expect(unit()).toBe('単位: 日');
  await press(app, .5);
  expect(current(app)).toEqual(day(1200, 2, 29));
  expect(readRailObservation()?.getRailView().editTime).toContain('1200年2月29日');
  await press(app, 0); expect(current(app)).toEqual(day(1200, 2, 27));
  await press(app, 1); expect(current(app)).toEqual(day(1200, 3, 2));
});
it('B1058: 月の目盛りでは押した月へ移り、プロジェクト端が月の途中なら端までで止まる', async () => {
  const app = await open(day(1200, 2, 15), day(1200, 6, 15), day(1200, 4, 7));
  expect(unit()).toBe('単位: 月');
  await press(app, .5); expect(current(app)).toEqual(month(1200, 4));
  await press(app, 0); expect(current(app)).toEqual(day(1200, 2, 15));
  await press(app, 1); expect(current(app)).toEqual(month(1200, 6));
});
it('B1058: 年の帯も年の始めへ移り、プロジェクト端だけは端で止まる', async () => {
  const app = await open(day(1200, 7, 1), day(1203, 7, 1), day(1202, 1, 1));
  expect(unit()).toBe('単位: 年');
  await press(app, 0); expect(current(app)).toEqual(day(1200, 7, 1));
  await press(app, .2); expect(current(app)).toEqual(year(1201));
  await press(app, 1); expect(current(app)).toEqual(year(1203));
});

it('B1058: 実際のホイール拡大と帯のクリックだけで月・日へ移れ、つまみは従来の年単位', async () => {
  const app = await open(year(0), year(10000), year(1200));
  const lane = screen.getByTestId('anchor-lane');
  const view = () => readRailObservation()!.getRailView();
  const zoomTo = async (wanted: string, focus: number): Promise<void> => {
    for (let i = 0; i < 60 && unit() !== wanted; i += 1) {
      const old = view().spanDays;
      act(() => fireEvent.wheel(lane, { deltaY: -100, clientX: view().pixelLength * focus }));
      await app.flush();
      expect(view().spanDays).toBeLessThan(old);
    }
    expect(unit()).toBe(wanted);
  };
  await zoomTo('単位: 月', .12);
  const monthTicks = screen.getAllByTestId('timeline-tick-label');
  const tick = monthTicks[Math.floor(monthTicks.length / 2)]!;
  const text = tick.textContent!;
  expect(text).toMatch(/年\d+月$/);
  const fraction = parseFloat(tick.parentElement!.style.left) / view().pixelLength;
  await press(app, fraction);
  expect(app.text('timeline-current')).toBe(text);
  await zoomTo('単位: 日', fraction);
  const dayTicks = screen.getAllByTestId('timeline-tick-label');
  expect(dayTicks).toHaveLength(2);
  await press(app, 0);
  expect(app.text('timeline-current')).toBe(dayTicks[0]!.textContent);
  await press(app, 1);
  expect(app.text('timeline-current')).toBe(dayTicks[1]!.textContent);
  // The separate slider path still rounds to the beginning of the year.
  const slider = screen.getByRole('slider', { name: RAIL_STRINGS.sliderLabel });
  act(() => fireEvent.change(slider, { target: { value: '.5' } }));
  await app.flush();
  expect(current(app).granularity).toBe('year');
});

it('B1058: 左端が年・月の途中なら、別の年・月でなく押した時期の始めを表示する', async () => {
  const app = await open(year(0), year(10000), year(1200));
  const calendar = getCalendar('gregorian');
  const lane = screen.getByTestId('anchor-lane');
  const view = () => readRailObservation()!.getRailView();
  const wheel = async (focus: number): Promise<void> => {
    const old = view().spanDays;
    act(() => fireEvent.wheel(lane, { deltaY: -100, clientX: view().pixelLength * focus }));
    await app.flush();
    expect(view().spanDays).toBeLessThan(old);
  };
  // 目盛りの実際の位置から現在の窓の左端を逆算する（観測口の内部の窓配置を直接書き換えない）。
  const left = () => {
    const first = screen.getAllByTestId('timeline-tick-label')[0]!;
    const match = /^(\d+)年(?:(\d+)月)?$/.exec(first.textContent!);
    expect(match).not.toBeNull();
    const point = match![2] === undefined ? year(Number(match![1])) : month(Number(match![1]), Number(match![2]));
    const x = parseFloat(first.parentElement!.style.left);
    const at = Math.round((normalize(point, calendar) as number) - x / view().pixelLength * view().spanDays);
    return denormalize(at as Normalized, calendar);
  };
  await wheel(.12345);
  expect(unit()).toBe('単位: 年');
  const partialYear = left();
  expect([partialYear.month, partialYear.day]).not.toEqual([1, 1]);
  const spanBeforeYear = view().spanDays;
  await press(app, 0);
  expect(current(app)).toEqual(year(partialYear.year));
  expect(view().spanDays).toBe(spanBeforeYear);

  for (let i = 0; i < 60 && unit() !== '単位: 月'; i += 1) await wheel(.36543);
  expect(unit()).toBe('単位: 月');
  const partialMonth = left();
  expect(partialMonth.day).not.toBe(1);
  const spanBeforeMonth = view().spanDays;
  await press(app, 0);
  expect(current(app)).toEqual(month(partialMonth.year, partialMonth.month));
  expect(view().spanDays).toBe(spanBeforeMonth);
});
