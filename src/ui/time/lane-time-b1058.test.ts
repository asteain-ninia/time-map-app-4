import { describe, expect, it } from 'vitest';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear as year, timePointYearMonth as month, timePointYearMonthDay as day, complete } from '../../domain/time/time-point';
import { laneTimeAtPixel } from './anchor-lane';
import { railTicks } from './rail-ticks';
import { pixelToTime, viewFromTimePoints } from './timebar';

const calendar = getCalendar('gregorian');
const narrow = viewFromTimePoints(day(1200,2,27),day(1200,3,2),800,calendar);
const monthly = viewFromTimePoints(day(1200,2,15),day(1200,6,15),800,calendar);
const annual = viewFromTimePoints(day(1200,7,1),day(1203,7,1),800,calendar);
describe('B1058 — visible tick unit governs an empty-lane click', () => {
  it('day ticks retain clicked leap day and clamp to both edges', () => {
    expect(laneTimeAtPixel(400,narrow,calendar,'day')).toEqual(day(1200,2,29));
    expect(laneTimeAtPixel(-15,narrow,calendar,'day')).toEqual(day(1200,2,27));
    expect(laneTimeAtPixel(900,narrow,calendar,'day')).toEqual(day(1200,3,2));
  });
  it('month ticks are actual calendar month starts, and a partial left month remains the pressed month', () => {
    const ticks=railTicks(monthly,calendar,10);
    expect(ticks.map(t=>[t.unit,t.label])).toEqual([['month','1200年3月'],['month','1200年4月'],['month','1200年5月'],['month','1200年6月']]);
    expect(laneTimeAtPixel(0,monthly,calendar,'month')).toEqual(month(1200,2));
    expect(laneTimeAtPixel(400,monthly,calendar,'month')).toEqual(month(1200,4));
    expect(laneTimeAtPixel(800,monthly,calendar,'month')).toEqual(month(1200,6));
  });
  it('year unit preserves the year pressed even at a partial left edge', () => {
    expect(laneTimeAtPixel(0,annual,calendar,'year')).toEqual(year(1200));
    expect(laneTimeAtPixel(160,annual,calendar,'year')).toEqual(year(1201));
    expect(laneTimeAtPixel(800,annual,calendar,'year')).toEqual(year(1203));
  });
  it('crosses astronomical year 0 correctly and always preserves the clicked period', () => {
    const v=viewFromTimePoints(day(-1,11,15),day(0,2,15),800,calendar);
    expect(railTicks(v,calendar,10).map(t=>t.label)).toEqual(['紀元前1年12月','0年1月','0年2月']);
    expect(laneTimeAtPixel(0,v,calendar,'month')).toEqual(month(-1,11));
    expect(laneTimeAtPixel(800,v,calendar,'month')).toEqual(month(0,2));
    for(const [view,unit] of [[narrow,'day'],[monthly,'month'],[annual,'year'],[v,'month']] as const){
      for(let x=-20;x<=820;x+=1){
        const clicked=complete(pixelToTime(x,view,calendar));
        const expected=unit==='day'?day(clicked.year,clicked.month,clicked.day)
          :unit==='month'?month(clicked.year,clicked.month):year(clicked.year);
        expect(laneTimeAtPixel(x,view,calendar,unit)).toEqual(expected);
      }
    }
  });
});
