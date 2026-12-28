// 上位領域の後始末のうち、存在しない国の記録を切る年と、直轄領を使い回す相手を、記録から直接固定する。

import { expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { materializeDestinationDirectDomain, planAbsentYearCuts } from './parent-settle';

const CAL = getCalendar('gregorian');
type Row = readonly [year: number, feature: Feature, end?: number];
const own = (id: string, ...rows: readonly Row[]): FeatureHistory =>
  history(id, rows.map(([year, f, end]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: [f],
    vertices: f.kind === 'aggregate' ? [] : leafTile(id, 0, 0, 8, 8).vertices,
  })));
const leaf = (id: string, parentId?: string): Feature => leafTile(id, 0, 0, 8, 8, parentId).feature;
const cutsOf = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]) =>
  planAbsentYearCuts(before, after, fid('U'), CAL).map(({ featureId, cuts }) =>
    [String(featureId), cuts.map((c) => [c.start.year, c.end?.year ?? null])]);

const U = own('U', [1000, leaf('U')]);
const x = own('x', [1000, leaf('x', 'N'), 1100]);
const outside = own('N', [1000, aggregate('N')]);
const inside = own('N', [1000, aggregate('N', 'U')], [1300, aggregate('N', 'U')]);

it('移した国が存在しない年を、歴史の錨が分かれていても全部切る', () => {
  expect(cutsOf([U, x, outside], [U, x, inside])).toEqual([['N', [[1100, null]]]]);
});

it('ほかの下位領域が存在する年は切らず、直轄領の記録だけがある年は切る', () => {
  const town = own('t', [1200, leaf('t', 'U'), 1300]);
  const land = own('d', [1500, { ...leaf('d', 'U'), directDomain: true as const }, 1600]);
  expect(cutsOf([U, x, outside, land], [U, x, inside, town, land])).toEqual([['N', [[1100, 1200], [1300, null]]]]);
});

it('ほかの国が存在する年は切らない', () => {
  const y = own('y', [1200, leaf('y', 'M'), 1300]);
  const M = own('M', [1200, aggregate('M', 'U'), 1300]);
  expect(cutsOf([U, x, outside], [U, x, inside, y, M])).toEqual([['N', [[1100, 1200], [1300, null]]]]);
});

it('置き場が集約地物の年は切らない', () => {
  const mixed = own('U', [1000, leaf('U')], [1200, aggregate('U'), 1300], [1300, leaf('U')]);
  expect(cutsOf([mixed, x, outside], [mixed, x, inside])).toEqual([['N', [[1100, 1200], [1300, null]]]]);
});

it('確定の前から同じ置き場の下で存在しなかった年は残し、この確定で存在しなくなった年だけを切る', () => {
  const shorter = own('x', [1000, leaf('x', 'N'), 1050]);
  expect(cutsOf([U, x, inside], [U, shorter, inside])).toEqual([['N', [[1050, 1100]]]]);
});

it('結合で消える直轄領は、置き場がより新しい年に 1 枚の面へ戻る形でも使い回さない', () => {
  const at = timePointYear(1200);
  const tile = (id: string, lon: number, parentId?: string) => leafTile(id, lon, 0, 8, 8, parentId);
  const record = (id: string, t: ReturnType<typeof leafTile>, feature: Feature, year: number, end?: number) =>
    history(id, [{ year, ...(end === undefined ? {} : { end }), features: [feature], vertices: t.vertices }]);
  const d = tile('d', 8, 'U');
  const y = tile('y', 0, 'U');
  const place = leafTile('U', 0, 0, 16, 8);
  const union = history('U', [
    { year: 1000, features: [aggregate('U')], vertices: [] },
    { year: 1500, features: [place.feature], vertices: place.vertices },
  ]);
  const before = [union, record('d', d, { ...d.feature, directDomain: true as const }, 1000, 1500), record('y', y, y.feature, 1000, 1500)];
  // y と d を 1200 年に合わせた m が、1500 年から先も U の下に続く。
  const m = tile('m', 0, 'U');
  const after = [
    union,
    record('d', d, { ...d.feature, directDomain: true as const }, 1000, 1200),
    record('y', y, y.feature, 1000, 1200),
    record('m', m, m.feature, 1200),
  ];
  const settled = materializeDestinationDirectDomain(
    { histories: before, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS },
    after, fid('U'), new Set([fid('d'), fid('y')]), at, CAL,
    { promoted: false, avoidIds: new Set(['U', 'd', 'y', 'm']), operation: '結合' },
  );
  // d は 1200 年で終わったままで、1500 年からの直轄領は別に作る。
  expect(settled.find((h) => h.featureId === fid('d'))?.series.entries.map((e) => [e.start.year, e.end?.year])).toEqual([[1000, 1200]]);
  expect(settled).toHaveLength(5);
});
