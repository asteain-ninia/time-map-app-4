import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { seriesCarriesOwner, withoutOwnerlessHistory } from './ownerless-history';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const vertices = [
  createVertex(asVertexId('v0'), { lon: 0, lat: 0 }),
  createVertex(asVertexId('v1'), { lon: 10, lat: 0 }),
  createVertex(asVertexId('v2'), { lon: 10, lat: 10 }),
];
const leaf = (id: string, parent?: string): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), ['v0', 'v1', 'v2'].map(asVertexId))]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
const history = (owner: string, entries: ReadonlyArray<readonly [number, readonly Feature[]]>): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: entries.map(([year, features]) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(year)}`), {
          features,
          vertices: createVertexStore(features.length === 0 ? [] : vertices),
        }),
        timePointYear(year),
        null,
      ),
    ),
  },
});

describe('seriesCarriesOwner / withoutOwnerlessHistory（持ち主の居ない歴史を残さない。H4）', () => {
  it('持ち主の載る錨が 1 本でもあれば、歴史はそのまま', () => {
    const histories = [history('A', [[1000, [leaf('A')]], [1200, []]])];
    expect(seriesCarriesOwner(histories[0]!.series, asFeatureId('A'))).toBe(true);
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'), calendar)).toBe(histories);
  });

  it('中身の無い錨だけの歴史は落とす', () => {
    const other = history('B', [[1000, [leaf('B')]]]);
    const histories = [history('A', [[1200, []]]), other];
    expect(seriesCarriesOwner(histories[0]!.series, asFeatureId('A'))).toBe(false);
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'), calendar)).toEqual([other]);
  });

  it('持ち主は居ないが居候が残る歴史は、居候を自分の系列へ起こしてから落とす（道連れに消さない）', () => {
    const histories = [history('P', [[1000, [leaf('C', 'P')]], [1200, []]])];
    const out = withoutOwnerlessHistory(histories, asFeatureId('P'), calendar);
    expect(out.map((h) => String(h.featureId))).toEqual(['C']);
    expect(out[0]!.series.entries.map((e) => e.anchor.snapshot.features.map((f) => String(f.id)))).toEqual([['C']]);
  });

  it('歴史が無ければ、そのまま', () => {
    const histories = [history('B', [[1000, [leaf('B')]]])];
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'), calendar)).toBe(histories);
  });
});
