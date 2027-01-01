// 割った点を、同じ境を持つほかの面の辺に入れる（`shareAlongBorders`）。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { anchorOf } from '../deletion/fixtures';
import { createLeafFeature, FEATURE_KIND, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { shareAlongBorders, type StoredFace } from './shared-edge-insert';

const CAL = getCalendar('gregorian');
const AT = timePointYear(1000);
const at = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const ids = (...names: string[]) => names.map(asVertexId);

/** 下の辺の途中の点 s で、穴が外周に 1 点で接する片。 */
const PIECE_VERTICES = [at('w', -5, 5), at('s', 0, 5), at('e', 5, 5), at('ne', 5, 15), at('nw', -5, 15), at('h1', 1, 8), at('h2', -1, 8)];
const outer = createTerritoryRing(asRingId('outer'), ids('w', 's', 'e', 'ne', 'nw'));
const hole = createHoleRing(asRingId('hole'), ids('s', 'h1', 'h2'), asRingId('outer'));

const leaf = (id: string, rings: LeafFeature['shape']['rings']): LeafFeature =>
  createLeafFeature(asFeatureId(id), createBasicAttributes(id, 1000, 2000), createColorInfo(true, '#102030', '#405060', '#708090'), createShape(rings));

describe('割った点を、同じ境を持つほかの面の辺に入れる', () => {
  it.each([
    ['外周、穴の順', [outer, hole]],
    ['穴、外周の順', [hole, outer]],
  ] as const)('割った点に穴も接するとき、輪の並びが%sでも入る', (_, rings) => {
    const neighbour = leaf('B', [createTerritoryRing(asRingId('b'), ids('w', 'sw', 'se', 'e'))]);
    const histories: FeatureHistory[] = [{
      featureId: neighbour.id,
      series: { entries: [{
        anchor: anchorOf('b-1', [neighbour], [at('w', -5, 5), at('sw', -5, -5), at('se', 5, -5), at('e', 5, 5)]),
        start: AT,
        end: null,
        secondary: false,
      }] },
    }];
    const store = createVertexStore(PIECE_VERTICES);
    const faces: StoredFace[] = [{ feature: leaf('P', rings), store }];
    const known = new Set(ids('w', 'e', 'ne', 'nw', 'h1', 'h2'));

    const after = shareAlongBorders(histories, faces, known, AT, CAL, undefined, () => asVertexId('new'));

    const shared = after[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    if (shared.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    expect(shared.shape.rings[0]!.vertexIds).toContain(asVertexId('s'));
  });
});
