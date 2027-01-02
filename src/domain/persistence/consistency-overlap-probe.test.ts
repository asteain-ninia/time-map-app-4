// B58: 重なりを 1 組だけ調べても、読み込みの全組の判定（`checkConsistency` の末端の排他の行）と同じになる。
// 修復フロー（`ui/file-ops/repair-flow.ts`）は、読み込みの検査が出力した行の時点で、この 1 組の判定を使う。
import { expect, it } from 'vitest';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { INCONSISTENCY, checkConsistency, createSpatialOverlapProbe, distinctAnchorTimes } from './consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from './fixtures';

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
      {year:120,features:[aggregate('c')],vertices:[]}]),
    history('nested', [{year:120,features:[nested.feature],vertices:nested.vertices}]),
    history('d', [{year:100,features:[d.feature],vertices:d.vertices.slice(1)}]),
    history('donor', [{year:100,end:140,features:[donor.feature],vertices:[...donor.vertices,d.vertices[0]!]}]),
  ];
  const ids = [...overlapHistories.map((h) => h.featureId), fid('absent')];
  for (const histories of [overlapHistories, [...overlapHistories].reverse()]) {
    const report = checkConsistency({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS }, CAL);
    const times = distinctAnchorTimes(histories, CAL);
    // 読み込みの検査が調べる時点: 錨の始まり 100・120 と、donor の終わり 140（d の頂点が欠ける）。
    expect(times.map((t) => t.year)).toEqual([100, 120, 140]);
    // 修復フローは、元の行の時点を現在の記録で調べる。それまでの修復で錨が消えると、その時点は
    // 境界でなくなる。そこで境界のほか、境界の間（110・130 年）と最後の境界の後（150 年）の 1 組の
    // 判定も、直前の境界の読み込み時の検査と比べる。最初の境界より前（99 年）は、どの組も重ならない。
    const probeTimes: [TimePoint, TimePoint | null][] = [
      [timePointYear(99), null],
      [timePointYearMonthDay(100, 1, 1), times[0]!],
      ...times.map((t) => [t, t] as [TimePoint, TimePoint]),
      [timePointYear(110), times[0]!],
      [timePointYear(130), times[1]!],
      [timePointYear(150), times[2]!],
    ];
    for (const [time, boundary] of probeTimes) {
      const day = boundary === null ? null : normalize(boundary, CAL);
      const overlaps = report.inconsistencies.filter(
        (r) => r.kind === INCONSISTENCY.TerminalExclusion && r.atTime !== undefined && normalize(r.atTime, CAL) === day,
      );
      const probe = createSpatialOverlapProbe(histories,CAL,time);
      for (const aId of ids) {
        for (const bId of ids) {
          expect(probe(aId,bId), `${String(time.year)} ${String(aId)}/${String(bId)}`).toBe(
            overlaps.some((r) => r.featureIds.includes(aId) && aId !== bId && r.featureIds.includes(bId)),
          );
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

it('B227: 接する組を除いても、年ごとの報告の順・地物・細目が変わらない', () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 5, 0, 10, 10);
  const c = leafTile('c', 10, 0, 10, 10, undefined, [a]);
  const moved = leafTile('b', 20, 0, 10, 10, undefined, [c]);
  const x = leafTile('x', 178, 20, 4, 4);
  const y = leafTile('y', -179, 21, 4, 4);
  const z = leafTile('z', -175, 21, 4, 4, undefined, [y]);
  // 並びは id 順ではない。b が一度離れて c に接し、元の場所に戻る。x と y は経度の継ぎ目を越えて
  // 重なり続け、y と z の共有する境界は接触だけ。
  const histories = [
    history('c', [{year:0, features:[c.feature], vertices:c.vertices}]),
    history('b', [
      {year:0, features:[b.feature], vertices:b.vertices},
      {year:100, features:[moved.feature], vertices:moved.vertices},
      {year:200, features:[b.feature], vertices:b.vertices},
    ]),
    history('a', [{year:0, features:[a.feature], vertices:a.vertices}]),
    history('z', [{year:0, features:[z.feature], vertices:z.vertices}]),
    history('y', [{year:0, features:[y.feature], vertices:y.vertices}]),
    history('x', [{year:0, features:[x.feature], vertices:x.vertices}]),
  ];
  // 枝の元版で得た完全な報告。集合やソート済みの一覧ではなく、各断面の並び順も固定する。
  const rows = (year: number, pairs: readonly (readonly [string, string])[]) => [
    ...pairs.map(ids => ({
      kind: INCONSISTENCY.TerminalExclusion, featureIds: ids.map(fid),
      featureNames: ids.map(id => `leaf-${id}`), atTime: timePointYear(year), detail: 'positive-area-overlap',
    })),
    ...pairs.map(ids => ({
      kind: INCONSISTENCY.AnchorSpatialOverlap, featureIds: ids.map(fid),
      featureNames: ids.map(id => `leaf-${id}`), atTime: timePointYear(year), detail: 'same-time-spatial-conflict',
    })),
  ];
  expect(checkConsistency({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS }, CAL)).toEqual({
    ok: false,
    inconsistencies: [
      ...rows(0, [['b','c'], ['a','b'], ['x','y']]),
      ...rows(100, [['x','y']]),
      ...rows(200, [['b','c'], ['a','b'], ['x','y']]),
    ],
    // B324: 重なりの行は元の並びのまま、知らせだけの T 字は別欄で最初の年に。
    notices: [['a','b'], ['b','c']].map(ids => ({
      kind: INCONSISTENCY.UnsharedSeam, featureIds: ids.map(fid),
      featureNames: ids.map(id => `leaf-${id}`), atTime: timePointYear(0), detail: 't-junction',
    })),
  });
});
