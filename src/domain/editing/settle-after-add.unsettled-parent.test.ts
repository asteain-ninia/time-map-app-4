// 国の中に州を描き足した確定の後始末（`settleParentAfterAdd`）。描いた年に直轄領を組み立てられず、国が 1 枚の面のまま
// 残るときも、国が下位領域を束ねる後の年の一覧には、描いた州を載せる。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear as Y } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { settleParentAfterAdd } from './settle-after-add';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import { recordedSliceAt } from '../hierarchy/existence';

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

describe('描いた年に国を作り替えられなくても、後の年の国の下位領域に、描いた州が入る', () => {
  it('1100 年に州 C を描く。国 P は 1100 年には 1 枚の面のまま、1300 年からの一覧には C が載る', () => {
    // 1300 年からの P は州 D と E を束ねる。それより前の P は、輪郭の頂点の 1 つが記録に無い壊れた形なので、
    // 1100 年の P の直轄領は組み立てられない。
    const P = asFeatureId('P');
    const C = asFeatureId('C');
    const broken = area(1000, 'P', [['lost', 0, 0], ['p1', 7, 0], ['p2', 0, 3]], undefined, 1300);
    const root = {
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      histories: [
        hist('P', [
          { ...broken, vertices: broken.vertices.slice(1) },
          { start: 1300, feature: createAggregateFeature(P, attrs('P'), COLOR), vertices: [] },
        ]),
        hist('D', [area(1300, 'D', [['p0', 0, 0], ['d1', 2, 0], ['p2', 0, 3]], 'P')]),
        hist('E', [area(1300, 'E', [['d1', 2, 0], ['p1', 7, 0], ['p2', 0, 3]], 'P')]),
        hist('C', [
          area(1100, 'C', [['c0', 6, -1], ['c1', 9, -1], ['c2', 9, 1], ['c3', 6, 1]], 'P'),
        ]),
      ],
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const settled = settleParentAfterAdd(root, C, Y(1100), CAL);
    const ofP = settled.histories.find((h) => h.featureId === P)!.series.entries.map((e) => {
      const f = e.anchor.snapshot.features[0]!;
      return [e.start.year, f.kind === FEATURE_KIND.Aggregate ? [...childIdsIn(recordedSliceAt(settled.histories, e.start, CAL).features, P)].map(String).sort() : f.kind];
    });
    expect(ofP).toEqual([[1000, 'leaf'], [1300, ['C', 'D', 'E']]]);
  });
});
