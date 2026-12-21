// B419: 共有頂点の食い違いで存続期間の編集を断る文が、編集した地物の下位領域でない地物を
// 「下位領域」と呼ばないこと。同じ上位領域の直轄領と食い違う形では、相手として言う。
//
//   npx vitest run src/ui/consistency-binding.b419-divergence-name.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { createAggregateFeature, createLeafFeature, type Feature, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';
import { createLiveIntervalBinding, intervalRejectionText } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { buildChangeStartIntent } from './property/index';
import { CONSISTENCY_BINDING_TEXT } from './strings';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
type Corner = readonly [lon: number, lat: number];
const box = (west: number, east: number, south: number, north: number): readonly Corner[] => [
  [west, south],
  [east, south],
  [east, north],
  [west, north],
];
const bodies = (p: string, corners: readonly Corner[], ids?: readonly string[]): readonly Vertex[] =>
  corners.map(([lon, lat], i) => createVertex(asVertexId(ids?.[i] ?? `${p}${String(i)}`), { lon, lat }));
const leaf = (id: string, vertexIds: readonly string[], parent?: string, directDomain = false, name = `${id}の名`): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertexIds.map(asVertexId))]),
    {
      ...(parent === undefined ? {} : { parentId: asFeatureId(parent) }),
      ...(directDomain ? { directDomain: true as const } : {}),
    },
  );
interface EntrySpec {
  readonly year: number;
  readonly end?: number;
  readonly features: readonly Feature[];
  readonly vertices: readonly Vertex[];
}
const history = (owner: string, entries: readonly EntrySpec[]): FeatureHistory => ({
  featureId: asFeatureId(owner),
  series: {
    entries: entries.map((e) =>
      createAnchorEntry(
        createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
          features: e.features,
          vertices: createVertexStore(e.vertices),
        }),
        timePointYear(e.year),
        e.end === undefined ? null : timePointYear(e.end),
      ),
    ),
  },
});
const project = (histories: readonly FeatureHistory[]): DomainRoot => ({
  histories,
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});

describe('食い違いの断りの文の呼び名（B419）', () => {
  it('同じ上位領域の直轄領と食い違うときは「下位領域」と呼ばず、相手として言う', () => {
    // C は 1000 年から集約地物で、直轄領 D（0〜10）を持つ。S は C の下位領域で 2000 年から
    // 存在し、D と頂点 p・q を共有するが、p は (12,0) にある。S の開始を 1500 年へ動かすと
    // 1500 年に D の p（10,0）と食い違うので断る。D は S の下位領域ではない。
    const D_IDS = ['d0', 'p', 'q', 'd3'];
    const S_IDS = ['p', 's1', 's2', 'q'];
    const root = project([
      history('C', [
        {
          year: 1000,
          features: [
            createAggregateFeature(asFeatureId('C'), createBasicAttributes('Cの名', 0, 9999), COLOR, [
              asFeatureId('D'),
              asFeatureId('S'),
            ]),
            leaf('D', D_IDS, 'C', true),
          ],
          vertices: bodies('d', box(0, 10, 0, 10), D_IDS),
        },
      ]),
      history('S', [
        {
          year: 2000,
          features: [leaf('S', S_IDS, 'C')],
          vertices: bodies('s', [[12, 0], [20, 0], [20, 10], [10, 10]], S_IDS),
        },
      ]),
    ]);
    let n = 0;
    const binding = createLiveIntervalBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const started = binding.start(
      buildChangeStartIntent(asFeatureId('S'), asAnchorId('a-S-2000'), timePointYear(1500)),
    );
    if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
    expect(started.result.status).toBe(PROCESS_STATUS.Rejected);
    if (started.result.status !== PROCESS_STATUS.Rejected) return;
    expect(intervalRejectionText(started.result)).toBe(
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('Sの名', 'Dの名', '1500年'),
    );
  });

  it('名前の無い地物は空の名前でなく id で言う（B432 の残り）', () => {
    const D_IDS = ['d0', 'p', 'q', 'd3'];
    const S_IDS = ['p', 's1', 's2', 'q'];
    const root = project([
      history('C', [
        {
          year: 1000,
          features: [
            createAggregateFeature(asFeatureId('C'), createBasicAttributes('', 0, 9999), COLOR, [
              asFeatureId('D'),
              asFeatureId('S'),
            ]),
            leaf('D', D_IDS, 'C', true, ''),
          ],
          vertices: bodies('d', box(0, 10, 0, 10), D_IDS),
        },
      ]),
      history('S', [
        {
          year: 2000,
          features: [leaf('S', S_IDS, 'C', false, '')],
          vertices: bodies('s', [[12, 0], [20, 0], [20, 10], [10, 10]], S_IDS),
        },
      ]),
    ]);
    let n = 0;
    const binding = createLiveIntervalBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const started = binding.start(
      buildChangeStartIntent(asFeatureId('S'), asAnchorId('a-S-2000'), timePointYear(1500)),
    );
    if (!started.ok) throw new Error(`組み立てが断った: ${started.reason.code}`);
    expect(started.result.status).toBe(PROCESS_STATUS.Rejected);
    if (started.result.status !== PROCESS_STATUS.Rejected) return;
    expect(intervalRejectionText(started.result)).toBe(
      CONSISTENCY_BINDING_TEXT.intervalVertexDivergence('S', 'D', '1500年'),
    );
  });
});
