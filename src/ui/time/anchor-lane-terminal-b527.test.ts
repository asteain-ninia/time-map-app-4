import { describe, expect, it } from 'vitest';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { aggregateAnchorLane, laneHitTest, laneSourceOf, markColumnsOf, runSegments } from './anchor-lane';
import { viewFromTimePoints } from './timebar';

const calendar = getCalendar('gregorian');
const start = timePointYear(0);
const end = timePointYear(10000);
const later = timePointYear(10001);
const source = laneSourceOf([start, end, later], [
  { start, end: timePointYear(9000) },
  { start: end, end: null },
], calendar);
const window = (min: number, width: number) => viewFromTimePoints(timePointYear(min), end, width, calendar);
const terminal = (min: number, width: number) => ({ ...window(min, width), includesTimelineEnd: true });

describe('B527: 終端の年と表示窓の右端は同じではない', () => {
  it.each([[0, 100], [9800, 1000], [9999, 1]] as const)('終端点を最後の画素に1件だけ集計し、押すと同じ錨を返す (%i, %i)', (min, width) => {
    const view = terminal(min, width);
    const agg = aggregateAnchorLane(source, view);
    expect(agg.inView).toBe(min === 0 ? 2 : 1);
    expect(markColumnsOf(agg)).toContain(width - 1);
    const hit = laneHitTest(source, view, width - 0.5);
    expect(hit).toEqual({ kind: 'single', count: 1, firstIndex: 1, lastIndex: 1 });
    expect(laneHitTest(source, view, width)).toEqual(hit);
  });
  it('終端直前と終端が同じ列なら両方を数え、終端より後は数えない', () => {
    const dense = laneSourceOf([timePointYear(9999), end, later], [], calendar);
    const view = terminal(0, 100);
    expect(aggregateAnchorLane(dense, view).counts[99]).toBe(2);
    expect(laneHitTest(dense, view, 99.5)).toEqual({ kind: 'dense', count: 2, firstIndex: 0, lastIndex: 1 });
  });
  it('普通の表示窓は半開のまま、右端から始まる錨には当たらない', () => {
    const view = window(9800, 1000);
    expect(aggregateAnchorLane(source, view).inView).toBe(0);
    expect(laneHitTest(source, view, 999.5).kind).toBe('none');
    expect(runSegments(source, view)).toEqual([]);
  });
  it('終端から始まる存続期間は最後の1画素で見え、終了済みの帯は増えない', () => {
    const view = terminal(9800, 100);
    expect(runSegments(source, view)).toEqual([{ startPx: 99, endPx: 100, closed: false }]);
    const closed = laneSourceOf([start], [{ start, end }], calendar);
    expect(runSegments(closed, view)).toEqual([{ startPx: 0, endPx: 100, closed: true }]);
  });
});

it('B527: 終端の当たり判定だけを調べても、終端より後の錨は選ばない', () => {
  const view = terminal(9800, 100);
  expect(laneHitTest(source, view, 99.5)).toEqual({ kind: 'single', count: 1, firstIndex: 1, lastIndex: 1 });
});

it('B527: 丸めで終端が列の内側になっても、普通の窓では除き、終端では二重に数えない', () => {
  const v = window(0, 30);
  const span = (v.max as number) - (v.min as number);
  expect(span * (30 / span)).toBeLessThan(30);
  const onlyEnd = laneSourceOf([end], [], calendar);
  expect(aggregateAnchorLane(onlyEnd, v).inView).toBe(0);
  const agg = aggregateAnchorLane(onlyEnd, { ...v, includesTimelineEnd: true });
  expect(agg.inView).toBe(1);
  expect(agg.counts[29]).toBe(1);
});
