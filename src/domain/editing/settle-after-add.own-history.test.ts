// 面を足した確定の後始末（`settleParentAfterAdd`）は、足した面と上位領域の記録を、それぞれ自分の歴史だけから引く
// （B58 の残りの (2)・(3)。確定は書く先をその地物自身の歴史だけから引く。`containing-history.ts` の
// `featureRecordAtIn`）。下位領域の記録が上位領域の歴史の錨に載っているだけの揃っていない記録を直接渡しても、
// その記録を手がかりに上位領域を作り替えない。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, type Feature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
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

describe('settleParentAfterAdd は、自分の歴史の記録だけを見る（B58 の残りの (2)）', () => {
  it('州 C の記録が国 P の歴史の錨にしか無ければ、P を作り替えない', () => {
    const P = area(1000, 'P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]]);
    const C = area(1000, 'C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], 'P');
    const shared: FeatureHistory = {
      featureId: asFeatureId('P'),
      series: {
        entries: [
          createAnchorEntry(
            createAnchor(
              asAnchorId('P-1000'),
              createAnchorSnapshot([P.feature, C.feature], createVertexStore([...P.vertices, ...C.vertices])),
            ),
            Y(1000),
            null,
          ),
        ],
      },
    };
    const root = { settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, histories: [shared] };
    expect(settleParentAfterAdd(root, asFeatureId('C'), Y(1000), CAL)).toBe(root);
  });

  it('対照: C が自分の歴史を持てば、P を集約地物 ＋ 直轄領に作り替える', () => {
    const root = {
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      histories: [
        hist('P', [area(1000, 'P', [['p0', 0, 0], ['p1', 10, 0], ['p2', 10, 10], ['p3', 0, 10]])]),
        hist('C', [area(1000, 'C', [['c0', 2, 2], ['c1', 4, 2], ['c2', 4, 4], ['c3', 2, 4]], 'P')]),
      ],
    };
    const settled = settleParentAfterAdd(root, asFeatureId('C'), Y(1000), CAL);
    expect(settled).not.toBe(root);
  });
});
