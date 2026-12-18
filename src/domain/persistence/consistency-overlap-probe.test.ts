// B58: 重なりを 1 組だけ調べても、読み込みの全組の判定と同じになる。
import { expect, it } from 'vitest';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonthDay } from '../time/time-point';
import { checkSpatialOverlapsAtTimes, createSpatialOverlapProbe } from './consistency';

const CAL = getCalendar('gregorian');

it('B58: pair differential matches full slices, including seam, changing parent, and missing vertices', () => {
  const a = leafTile('a', 178, 1, 4, 4);
  const b = leafTile('b', -179, 2, 4, 4);
  const touch = leafTile('touch', -175, 2, 4, 4, undefined, [b]);
  const c = leafTile('c', 8, 1, 8, 8);
  const d = leafTile('d', 12, 2, 8, 8);
  const nested = leafTile('nested', 2, 2, 5, 5, 'c');
  const donor = leafTile('donor', 90, 2, 5, 5);
  const overlapHistories = [
    history('a', [{year:100,features:[a.feature],vertices:a.vertices}]),
    history('b', [{year:100,features:[b.feature],vertices:b.vertices}]),
    history('touch', [{year:100,features:[touch.feature],vertices:touch.vertices}]),
    history('c', [{year:100,features:[c.feature],vertices:c.vertices},
      {year:120,features:[aggregate('c',['nested'])],vertices:[]}]),
    history('nested', [{year:120,features:[nested.feature],vertices:nested.vertices}]),
    history('d', [{year:100,features:[d.feature],vertices:d.vertices.slice(1)}]),
    history('donor', [{year:100,end:140,features:[donor.feature],vertices:[...donor.vertices,d.vertices[0]!]}]),
  ];
  const ids = [...overlapHistories.map((h) => h.featureId), fid('absent')];
  for (const histories of [overlapHistories, [...overlapHistories].reverse()]) {
    for (const time of [timePointYear(99), timePointYear(100),timePointYearMonthDay(100,1,1),timePointYear(120),timePointYear(150)]) {
      const overlaps = checkSpatialOverlapsAtTimes(histories,CAL,[time]);
      const probe = createSpatialOverlapProbe(histories,CAL,time);
      for (const aId of ids) {
        for (const bId of ids) {
          expect(probe(aId,bId)).toBe(overlaps.some((r) => r.featureIds.includes(aId) && aId !== bId && r.featureIds.includes(bId)));
        }
      }
    }
    const early = createSpatialOverlapProbe(histories,CAL,timePointYear(100));
    expect(early(fid('a'),fid('b'))).toBe(true);
    expect(early(fid('b'),fid('touch'))).toBe(false);
    expect(early(fid('c'),fid('d'))).toBe(true);
    expect(createSpatialOverlapProbe(histories,CAL,timePointYear(120))(fid('c'),fid('d'))).toBe(false);
    expect(createSpatialOverlapProbe(histories.filter((h)=>h.featureId!==fid('donor')),CAL,timePointYear(100))(fid('c'),fid('d'))).toBe(false);
  }
});
