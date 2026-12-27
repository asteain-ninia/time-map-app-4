// 1 枚の面の記録を持つ地物の下で、存在しない国の記録を切る年（`planAbsentYearCuts`）を、記録から直接固定する。

import { expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { planAbsentYearCuts } from './parent-settle';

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
