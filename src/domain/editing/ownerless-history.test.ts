import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import {
  seriesCarriesAnyFeature,
  seriesCarriesOwner,
  withoutOwnerlessHistory,
} from './ownerless-history';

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
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'))).toBe(histories);
  });

  it('中身の無い錨だけの歴史は落とす', () => {
    const other = history('B', [[1000, [leaf('B')]]]);
    const histories = [history('A', [[1200, []]]), other];
    expect(seriesCarriesOwner(histories[0]!.series, asFeatureId('A'))).toBe(false);
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'))).toEqual([other]);
  });

  it('持ち主が居なくてもほかの地物が載っていれば、seriesCarriesAnyFeature は真（B270）', () => {
    // 写し元を落とす判定はこちら。持ち主の判定で落とすと、まだ移していない地物が道連れになる。
    const guestOnly = history('A', [[1000, [leaf('B')]]]);
    expect(seriesCarriesOwner(guestOnly.series, asFeatureId('A'))).toBe(false);
    expect(seriesCarriesAnyFeature(guestOnly.series)).toBe(true);
    expect(seriesCarriesAnyFeature(history('A', [[1200, []]]).series)).toBe(false);
  });

  it('歴史が無ければ、そのまま', () => {
    const histories = [history('B', [[1000, [leaf('B')]]])];
    expect(withoutOwnerlessHistory(histories, asFeatureId('A'))).toBe(histories);
  });
});
