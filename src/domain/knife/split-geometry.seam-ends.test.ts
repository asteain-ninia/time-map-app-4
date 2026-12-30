import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore } from '../vertex';
import { assembleSplitProposal, createInheritanceChoiceAt } from './proposal';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { worldAreaDeg2 } from '../world-ring/world-ring';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from './fixtures';
import { createClosedKnifeLine, createOpenKnifeLine } from './knife-line';
import {
  checkSplittable,
  executeSplit,
  SPLIT_CHECK_STATUS,
  type SplitCheckResult,
} from './split-geometry';

type Point = readonly [number, number];
const coords = (points: readonly Point[]): WorldCoordinate[] => points.map(([lon, lat]) => createCoordinate(lon, lat));

/** 両端とも -180 度で記録した普通の輪。 */
const SEAM_TO_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [-180, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
/** 東の端を経度 179.99999 度で止めた面。 */
const SHORT_OF_SEAM: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [179.99999, -70],
  [179.99999, -90], [90, -90], [0, -90], [-90, -90], [-180, -90],
];
/** 重なっていた頂点の組を、それぞれ片方だけ動かした面（上は東の端を西へ、下は西の端を東へ）。 */
const PAIRS_SEPARATED: readonly Point[] = [
  [-180, -70], [-90, -70], [0, -70], [90, -70], [175, -70],
  [-180, -90], [90, -90], [0, -90], [-90, -90], [-175, -90],
];
/** 日付変更線をまたぐ面（経度 170〜190 度）。 */
const ACROSS_DATE_LINE: readonly Point[] = [[170, -70], [-170, -70], [-170, -80], [170, -80]];
const PLAIN: readonly Point[] = [[0, 0], [20, 0], [20, 20], [0, 20]];

const closedCut = (points: readonly Point[]) => createClosedKnifeLine(coords(points));
const openCut = (points: readonly Point[]) => createOpenKnifeLine(coords(points));
const INNER_SQUARE: readonly Point[] = [[0, -88], [1, -88], [1, -87], [0, -87]];

function split(ring: readonly Point[], line: ReturnType<typeof closedCut>): SplitCheckResult {
  const { feature, store } = squareLeaf('A', coords(ring));
  return checkSplittable(feature, store, line);
}

describe('東の端と西の端が同じ位置で重なる面の分割（B665）', () => {
  it('閉じた分断線でくり抜くと、一周の外周が残り、両側の面積が元の面に合う', () => {
    const { feature, store } = squareLeaf('A', coords(SEAM_TO_SEAM));
    const result = executeSplit(feature, store, closedCut(INNER_SQUARE));
    expect(result?.pieces.map(({ world }) => world && worldAreaDeg2(world)).sort()).toEqual([1, 7199]);
    expect(result?.pieces.some(({ world }) => world?.some(({ outer }) => outer.kind === 'circling'))).toBe(true);
  });

  it.each([true, false])('1 点だけで接する両端の番号は分けて引き継ぐ（再利用 %s）', (reuse) => {
    const { feature, store } = squareLeaf('A', coords([
      [-180, -80], [-90, -70], [0, -70], [90, -70], [180, -80], [90, -89], [0, -89], [-90, -89],
    ]));
    const result = executeSplit(feature, store, closedCut(INNER_SQUARE))!;
    const { inheritorShape, newFeatures, vertexRemap, vertices } = assembleSplitProposal({
      target: feature, store: store.byId, result, choice: createInheritanceChoiceAt(0),
      nonInherited: { attributes: ATTRS, color: COLOR }, ids: freshIdPorts(), reusable: () => reuse,
    });
    const saved = createVertexStore(vertices);
    const shapes = [inheritorShape, newFeatures[0]!.shape];
    expect(shapes.map((s) => worldAreaDeg2(resolveWorldArea(s, saved)!)).sort()).toEqual([1, 5129]);
    const ends = [asVertexId('A-v0'), asVertexId('A-v4')].map((id) => reuse ? id : vertexRemap.get(id));
    expect(ends[0]).not.toBe(ends[1]);
    const outer = shapes.find((s) => s.rings.length === 2)!.rings[0]!;
    expect(outer.vertexIds).toEqual(expect.arrayContaining(ends));
    expect(new Set(outer.vertexIds).size).toBe(outer.vertexIds.length);
  });

  it('1 点を指定して一周させた分断線で南北に分けられる', () => {
    const { feature, store } = squareLeaf('A', coords(SEAM_TO_SEAM));
    const result = executeSplit(feature, store, closedCut([[0, -78]]));
    expect(result?.pieces.map(({ world }) => world && worldAreaDeg2(world))).toEqual([2880, 4320]);
  });

  it('開いた分断線で東西に分ける分割は通す（両端が別々の片に入る）', () => {
    const check = split(SEAM_TO_SEAM, openCut([[10, -50], [10, -95]]));
    expect(check.status).toBe(SPLIT_CHECK_STATUS.Splittable);
    if (check.status !== SPLIT_CHECK_STATUS.Splittable) return;
    expect(check.pieces).toHaveLength(2);
  });

  it.each([
    ['東の端を経度 179.99999 度で止めた面', SHORT_OF_SEAM, INNER_SQUARE],
    ['重なっていた頂点の組をそれぞれ離した面', PAIRS_SEPARATED, INNER_SQUARE],
    ['日付変更線をまたぐ面', ACROSS_DATE_LINE, [[178, -78], [-178, -78], [-178, -75], [178, -75]]],
    ['普通の面', PLAIN, [[5, 5], [8, 5], [8, 8], [5, 8]]],
  ] as const)('%s は、閉じた分断線で分割できる', (_name, ring, cut) => {
    expect(split(ring, closedCut(cut)).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });

  it('外周と穴が 1 点で接する面は分割できる（別々の輪が同じ座標を持つだけ）', () => {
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
    expect(checkSplittable(feature, store, openCut([[15, -5], [15, 25]])).status).toBe(SPLIT_CHECK_STATUS.Splittable);
    expect(checkSplittable(feature, store, openCut([[-5, 10], [25, 10]])).status).toBe(SPLIT_CHECK_STATUS.Splittable);
  });
});
