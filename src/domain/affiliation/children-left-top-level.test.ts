// B761: 上位領域の居る年が減ったとき、最上位になる下位領域とその年を数える。
//
//   npx vitest run src/domain/affiliation/children-left-top-level.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { childrenLeftTopLevel } from './children-left-top-level';

const calendar = getCalendar('gregorian');
const parent = (...spans: readonly { year: number; end?: number }[]): FeatureHistory =>
  history('P', spans.map((s) => ({ ...s, features: [aggregate('P')], vertices: [] })));
const leaf = (id: string, y: number, spans: readonly { year: number; end?: number; parent?: string }[]): FeatureHistory =>
  history(id, spans.map(({ parent: parentId, ...s }) => {
    const tile = leafTile(id, 0, y, 10, 10, parentId);
    return { ...s, features: [tile.feature], vertices: tile.vertices };
  }));
const count = (before: readonly FeatureHistory[], after: readonly FeatureHistory[]) =>
  childrenLeftTopLevel(before, after, fid('P'), calendar);
const years = (start: number, end: number | null) => ({ start: timePointYear(start), end: end === null ? null : timePointYear(end) });

describe('最上位になる下位領域を数える（B761）', () => {
  it('同じ所属のまま歴史の錨が替わる年で分けず、上位領域が居なくなる年だけを言う', () => {
    const child = leaf('a', 0, [{ year: 1000, parent: 'P' }, { year: 1100, parent: 'P' }]);
    expect(count([parent({ year: 1000 }), child], [parent({ year: 1000, end: 1050 }, { year: 1300 }), child]))
      .toEqual([{ featureId: fid('a'), intervals: [years(1050, 1300)] }]);
  });

  it('別の上位領域の下に居る年・存在しない年は数えない', () => {
    const child = leaf('a', 0, [{ year: 1000, end: 1100, parent: 'P' }, { year: 1200, parent: 'Q' }, { year: 1400, parent: 'P' }]);
    const other = history('Q', [{ year: 1000, features: [aggregate('Q')], vertices: [] }]);
    expect(count([parent({ year: 1000 }), other, child], [parent({ year: 1000, end: 1050 }), other, child]))
      .toEqual([{ featureId: fid('a'), intervals: [years(1050, 1100), years(1400, null)] }]);
  });

  it('直轄領は数えない', () => {
    const tile = leafTile('d', 0, 20, 10, 10, 'P');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
    const { id, attributes, color, shape } = tile.feature;
    const domain: Feature = createLeafFeature(id, attributes, color, shape, { parentId: fid('P'), directDomain: true });
    const child = leaf('a', 0, [{ year: 1000, parent: 'P' }]);
    const direct = history('d', [{ year: 1000, features: [domain], vertices: tile.vertices }]);
    expect(count([parent({ year: 1000 }), child, direct], [parent({ year: 1000, end: 1500 }), child, direct]))
      .toEqual([{ featureId: fid('a'), intervals: [years(1500, null)] }]);
  });

  it('上位領域の居る年が減らなければ空', () => {
    const child = leaf('a', 0, [{ year: 1000, parent: 'P' }]);
    expect(count([parent({ year: 1000 }), child], [parent({ year: 900 }), child])).toEqual([]);
  });
});
