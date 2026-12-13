// 国の中に州を描き足した確定の後始末（`settleParentAfterAdd`）。描いた年に直轄領を組み立てられず、国が 1 枚の面のまま
// 残るときも、国が下位領域を束ねる後の年の一覧には、描いた州を載せる。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { settleParentAfterAdd } from './settle-after-add';

const CAL = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const attrs = (id: string) => createBasicAttributes(id, 0, 9999);

interface Rec {
  readonly start: number;
  readonly end?: number;
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
function area(start: number, id: string, points: readonly (readonly [string, number, number])[], parent?: string, end?: number): Rec {
  const vertices = points.map(([vid, lon, lat]) => createVertex(asVertexId(vid), createCoordinate(lon, lat)));
  const shape = createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]);
  const feature = createLeafFeature(asFeatureId(id), attrs(id), COLOR, shape, parent === undefined ? {} : { parentId: asFeatureId(parent) });
  return { start, feature, vertices, ...(end === undefined ? {} : { end }) };
}
const hist = (id: string, records: readonly Rec[]): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: {
    entries: records.map((r) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`${id}-${String(r.start)}`), createAnchorSnapshot([r.feature], createVertexStore(r.vertices))),
        Y(r.start),
        r.end === undefined ? null : Y(r.end),
      ),
    ),
  },
});

describe('描いた年に国を作り替えられなくても、後の年の国の下位領域の一覧を揃える', () => {
  it('1100 年に州 C を描く。国 P は 1100 年には 1 枚の面のまま、1300 年からの一覧には C が載る', () => {
    // P は三角。1300 年からは州 D と E（P を縦に分けた 2 つ）を束ねる。C は P の斜めの辺に外から接し、目盛りに丸めた角が
    // 辺の線にちょうど乗らないので、1100 年の P の直轄領は組み立てられない。
    const P = asFeatureId('P');
    const C = asFeatureId('C');
    const root = {
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      histories: [
        hist('P', [
          area(1000, 'P', [['p0', 0, 0], ['p1', 7, 0], ['p2', 0, 3]], undefined, 1300),
          { start: 1300, feature: createAggregateFeature(P, attrs('P'), COLOR, ['D', 'E'].map(asFeatureId)), vertices: [] },
        ]),
        hist('D', [area(1300, 'D', [['p0', 0, 0], ['d1', 2, 0], ['p2', 0, 3]], 'P')]),
        hist('E', [area(1300, 'E', [['d1', 2, 0], ['p1', 7, 0], ['p2', 0, 3]], 'P')]),
        hist('C', [
          area(
            1100,
            'C',
            [['c0', 6.8372093, 0.0697674], ['c1', 9.8372093, 3.0697674], ['c2', 8.6472093, 3.5797674], ['c3', 5.6472093, 0.5797674]],
            'P',
          ),
        ]),
      ],
    };
    const settled = settleParentAfterAdd(root, C, Y(1100), CAL);
    const ofP = settled.histories.find((h) => h.featureId === P)!.series.entries.map((e) => {
      const f = e.anchor.snapshot.features[0]!;
      return [e.start.year, f.kind === FEATURE_KIND.Aggregate ? [...f.childIds].map(String).sort() : f.kind];
    });
    expect(ofP).toEqual([[1000, 'leaf'], [1300, ['C', 'D', 'E']]]);
    expect(checkConsistency(settled, CAL).inconsistencies.filter((i) => i.detail === 'child-parent-mismatch')).toEqual([]);
  });
});
