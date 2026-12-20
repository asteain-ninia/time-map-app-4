// B58: 重なりを 1 組だけ調べても、読み込みの全組の判定（`checkConsistency` の末端の排他の行）と同じになる。
// 修復の流れ（`ui/file-ops/repair-flow.ts`）は、読み込みの検査が出した行の時点で、この 1 組の判定を使う。
import { expect, it } from 'vitest';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';
import { timePointYear } from '../time/time-point';
import { INCONSISTENCY, checkConsistency, createSpatialOverlapProbe, distinctAnchorTimes } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';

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
    const report = checkConsistency({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP }, CAL);
    const times = distinctAnchorTimes(histories, CAL);
    // 読み込みの検査が調べる時点: 錨の始まり 100・120 と、donor の終わり 140（d の頂点が欠ける）。
    expect(times.map((t) => t.year)).toEqual([100, 120, 140]);
    for (const time of times) {
      const day = normalize(time, CAL);
      const overlaps = report.inconsistencies.filter(
        (r) => r.kind === INCONSISTENCY.TerminalExclusion && r.atTime !== undefined && normalize(r.atTime, CAL) === day,
      );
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
