// 面を足した確定の後始末（`settleParentAfterAdd`）は、1 枚の面だった上位領域を集約地物 ＋ 直轄領に作り替える。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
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

describe('settleParentAfterAdd', () => {
  it('面 P の中に下位領域 C を足すと、P を集約地物 ＋ 直轄領に作り替える', () => {
    const root = {
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      histories: [
        hist('P', [area(1000, 'P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])]),
        hist('C', [area(1000, 'C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], 'P')]),
      ],
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    const settled = settleParentAfterAdd(root, asFeatureId('C'), Y(1000), CAL);
    expect(settled).not.toBe(root);
  });
});
