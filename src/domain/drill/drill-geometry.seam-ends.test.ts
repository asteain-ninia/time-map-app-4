import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from '../knife/fixtures';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { drillRegion, DRILL_STATUS } from './drill';
import { checkDrillable, DRILL_CHECK_STATUS } from './drill-geometry';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { worldAreaDeg2 } from '../world-ring/world-ring';

type Point = readonly [number, number];
const coords = (points: readonly Point[]): WorldCoordinate[] => points.map(([lon, lat]) => createCoordinate(lon, lat));

/** 両端とも -180 度で記録した普通の輪。 */
const SEAM_TO_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
const SHORT_OF_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70],
  [179.99999, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
/** 重なっていた頂点の組を、それぞれ片方だけ動かした面（上は東の端を西へ、下は西の端を東へ）。 */
const PAIRS_SEPARATED: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [175, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-175, -90],
];
const ACROSS_DATE_LINE: readonly Point[] = [[170, -70], [-170, -70], [-170, -80], [170, -80]];
const PLAIN: readonly Point[] = [[0, 0], [20, 0], [20, 20], [0, 20]];
const INNER_SQUARE: readonly Point[] = [[0, -88], [1, -88], [1, -87], [0, -87]];

describe('東の端と西の端が同じ位置で重なる面の穴あけ（B665）', () => {
  it('1 点だけで接する両端は、元の番号と隣り合う頂点を保つ', () => {
    const { feature, store } = squareLeaf('A', coords([
      [-180, -80], [-90, -70], [0, -70], [90, -70], [180, -80], [90, -89], [0, -89], [-90, -89],
    ]));
    const result = drillRegion({
      target: feature, store, region: coords(INNER_SQUARE), editBaseTime: timePointYear(100),
      newProperties: { attributes: ATTRS, color: COLOR }, ids: freshIdPorts(),
    });
    if (result.status !== DRILL_STATUS.Drilled) throw new Error(result.reason);
    const { holedShape, vertexRemap } = result.proposal;
    const ids = holedShape.rings[0]!.vertexIds;
    for (const [end, neighbour] of [['A-v0', 'A-v1'], ['A-v4', 'A-v3']] as const) {
      const i = ids.indexOf(asVertexId(end));
      expect(i).toBeGreaterThanOrEqual(0);
      expect([ids.at(i - 1), ids[(i + 1) % ids.length]]).toContain(neighbour);
      expect(vertexRemap.has(asVertexId(end))).toBe(false);
    }
  });

  it('一周の外周が残り、くり抜いた土地と穴の縁を共有する', () => {
    const { feature, store } = squareLeaf('A', coords(SEAM_TO_SEAM));
    const result = drillRegion({
      target: feature,
      store,
      region: coords(INNER_SQUARE),
      editBaseTime: timePointYear(100),
      newProperties: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    expect(result.status).toBe(DRILL_STATUS.Drilled);
    if (result.status !== DRILL_STATUS.Drilled) return;
    const { holedShape, newFeature, vertices } = result.proposal;
    const saved = createVertexStore(vertices);
    expect(holedShape.rings[0]!.circlingSide).toBeDefined();
    expect(worldAreaDeg2(resolveWorldArea(holedShape, saved)!)).toBe(7199);
    expect(worldAreaDeg2(resolveWorldArea(newFeature.shape, saved)!)).toBe(1);
    expect(new Set(holedShape.rings[1]!.vertexIds)).toEqual(new Set(newFeature.shape.rings[0]!.vertexIds));
  });

  it.each([
    ['東の端を経度 179.99999 度で止めた面', SHORT_OF_SEAM, INNER_SQUARE],
    ['重なっていた頂点の組をそれぞれ離した面', PAIRS_SEPARATED, INNER_SQUARE],
    ['日付変更線をまたぐ面', ACROSS_DATE_LINE, [[178, -78], [-178, -78], [-178, -75], [178, -75]]],
    ['普通の面', PLAIN, [[5, 5], [8, 5], [8, 8], [5, 8]]],
  ] as const)('%s は、穴をあけられる', (_name, ring, region) => {
    const { feature, store } = squareLeaf('A', coords(ring));
    expect(checkDrillable(feature, store, coords(region)).status).toBe(DRILL_CHECK_STATUS.Drillable);
  });

  it('外周と穴が 1 点で接する面は穴をあけられる（別々の輪が同じ座標を持つだけ）', () => {
    const outer: readonly Point[] = [[0, 0], [20, 0], [20, 20], [0, 20], [0, 10]];
    const hole: readonly Point[] = [[0, 10], [5, 8], [5, 12]];
    const outerIds = outer.map((_, i) => asVertexId(`o${String(i)}`));
    const holeIds = hole.map((_, i) => asVertexId(`h${String(i)}`));
    const feature = createLeafFeature(
      asFeatureId('A'), ATTRS, COLOR,
      createShape([
        createTerritoryRing(asRingId('outer'), outerIds),
        createHoleRing(asRingId('hole'), holeIds, asRingId('outer')),
      ]),
    );
    const store = createVertexStore([
      ...outer.map(([lon, lat], i) => createVertex(outerIds[i]!, createCoordinate(lon, lat))),
      ...hole.map(([lon, lat], i) => createVertex(holeIds[i]!, createCoordinate(lon, lat))),
    ]);
    expect(checkDrillable(feature, store, coords([[12, 2], [14, 2], [14, 4], [12, 4]])).status).toBe(
      DRILL_CHECK_STATUS.Drillable,
    );
  });
});
