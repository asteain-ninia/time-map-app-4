// B384・B409: 幅がほとんどない形の穴あけの断り。例外を投げず、原因に合う理由を返す。
//
//   npx vitest run src/domain/drill/drill.thin-shapes.test.ts

import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { withLeafShape, type LeafFeature } from '../feature';
import { NO_FLAWS, ringCoordinates, ringFlaws } from '../geometry/ring-flaws';
import { createShape } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertexStore, type VertexStore } from '../vertex';
import { drillRegion } from './drill';
import { DRILL_REJECT } from './drill-geometry';
import { ATTRS, COLOR, freshIdPorts, squareLeaf } from './fixtures';

type Pt = readonly [number, number];
const at = (points: readonly Pt[]): WorldCoordinate[] => points.map(([lon, lat]) => createCoordinate(lon, lat));
const cells = (points: readonly Pt[]): Pt[] => points.map(([x, y]) => [x / 1e7, y / 1e7]);

const drill = (target: LeafFeature, store: VertexStore, region: readonly Pt[]) =>
  drillRegion({
    target,
    store,
    region: at(region),
    editBaseTime: timePointYear(1000),
    newProperties: { attributes: ATTRS, color: COLOR },
    ids: freshIdPorts(),
  });

function outcome(face: readonly Pt[], region: readonly Pt[]): string {
  const { feature, store } = squareLeaf('A', at(face));
  const result = drill(feature, store, region);
  return result.status === 'rejected' ? result.reason : result.status;
}

const SQUARE: readonly Pt[] = [[0, 0], [10, 0], [10, 10], [0, 10]];
/** 斜めの線の上に並ぶ点。押した点と同じく、目盛りの外にある。 */
const onLine = (steps: readonly number[]): Pt[] => steps.map((t) => [1 + t * 0.123456789, 2 + t * 0.0712345678]);

describe('B384: 面か範囲に幅がほとんどない部分がある穴あけ', () => {
  // 幅が 1〜2 目盛りの切れ込みが、南の辺から入った面。範囲は切れ込みをまたぐ。
  it.each([
    ['折れ曲がる切れ込み', [[0, 0], [41189501, 0], [38195480, 25770246], [25064055, 58888149], [38195481, 25770247],
      [41189502, 0], [100000000, 0], [100000000, 100000000], [0, 100000000]],
    [[39662585, 71316972], [41189501, 0], [41217503, 50763003]]],
    ['まっすぐな切れ込み', [[0, 0], [64465497, 0], [68600576, 74700589], [64465499, 0], [100000000, 0],
      [100000000, 100000000], [0, 100000000]],
    [[63935262.35, 75565460.98], [64465499, 0], [64472022.06, 76053867.11]]],
  ] as const)('%sに範囲がかかると、土地の所だけをくり抜き、穴の縁の頂点を全部共有する', (_, face, region) => {
    const { feature, store } = squareLeaf('A', at(cells(face)));
    const result = drill(feature, store, cells(region));
    if (result.status !== 'drilled') throw new Error(result.reason);
    const { holedShape, newFeature, vertices } = result.proposal;
    const made = newFeature.shape.rings.flatMap((ring) => ring.vertexIds);
    const holed = new Set(holedShape.rings.flatMap((ring) => ring.vertexIds));
    expect(made.filter((id) => !holed.has(id))).toEqual([]);
    const built = createVertexStore(vertices);
    for (const ring of [...holedShape.rings, ...newFeature.shape.rings]) {
      expect(ringFlaws(ringCoordinates(ring.vertexIds, built)!)).toEqual(NO_FLAWS);
    }
  });

  it('斜めの境の途中の切り口が 1 目盛りずれて共有できないときは、頂点を分けずに断る', () => {
    const main = squareLeaf('A', at([[40, 17], [13, 20], [0, -9], [24, -16]]));
    const east = squareLeaf('B', at([[73, 7], [61, 9], [61, 5], [67, 0]]));
    const north = squareLeaf('C', at([[32, 46], [25, 54], [16, 41], [29, 38]]));
    const faces = [main, east, north];
    const target = withLeafShape(main.feature, createShape(faces.flatMap(({ feature }) => feature.shape.rings)));
    const store = createVertexStore(faces.flatMap((face) => [...face.store.byId.values()]));
    const result = drill(target, store, [[73, 7], [34.3589758, 17.6267805], [64, 2.5]]);
    expect(result).toMatchObject({ status: 'rejected', reason: DRILL_REJECT.TooThin });
  });

  it('切れ込みにかからない範囲は、今までどおり穴をあけられる', () => {
    const face = cells([[0, 0], [41189501, 0], [38195480, 25770246], [25064055, 58888149], [38195481, 25770247],
      [41189502, 0], [100000000, 0], [100000000, 100000000], [0, 100000000]]);
    expect(outcome(face, [[6, 2], [8, 2], [7, 5]])).toBe('drilled');
    // 切れ込みの先端の頂点に触れる範囲。
    expect(outcome(face, [[2.5064055, 5.8888149], [3, 8], [2, 8]])).toBe('drilled');
  });

  it('斜めの辺の上を折り返す範囲は、折り返していると断る', () => {
    for (const side of [[2, 6], [6, 1], [1.5, 4]] as const) {
      for (const [far, back] of [[30, 20], [37, 3], [11, 10]] as const) {
        expect(outcome(SQUARE, [...onLine([0, far, back]), side])).toBe(DRILL_REJECT.EdgeFoldsBack);
      }
    }
    // 水平な辺（目盛りの上でちょうど重なる）も同じ理由で断る。
    expect(outcome(SQUARE, [[2, 2], [6, 2], [4, 2], [3, 5]])).toBe(DRILL_REJECT.EdgeFoldsBack);
  });

  it('輪郭がもともと自分と交わる面は、細さでなく、その交わりを理由に断る', () => {
    const face: Pt[] = [[0, 0], [20, 0], [20, 20], [10, 20], [9, 21], [10, 21], [9, 20], [0, 20]];
    expect(outcome(face, [[3, 2], [6, 2], [5, 4]])).toBe(DRILL_REJECT.TargetSelfIntersecting);
  });

  it('鋭い角でも、折り返しでなければ断らない', () => {
    expect(outcome(SQUARE, [[2, 2], [8, 2], [2, 2.00001]])).toBe('drilled');
  });
});

describe('B409: 目盛りの外の点を含む範囲の一直線', () => {
  it.each([
    ['3 点', onLine([0, 10, 25])],
    ['行って戻る 4 点', onLine([0, 30, 10, 20])],
    ['並びがばらばらの 5 点', onLine([12, 3, 40, 25, 7])],
    ['目盛りへ丸めるとちょうど一直線の 3 点', [[2.00000001, 2], [2.1, 2.30000001], [2.29999999, 2.9]]],
  ] as const)('%sは、面積がないと断る', (_, region) => {
    expect(outcome(SQUARE, region)).toBe(DRILL_REJECT.NoArea);
  });

  it('日付変更線をまたいでも、面積がないと断る', () => {
    const face: readonly Pt[] = [[170, 0], [-170, 0], [-170, 10], [170, 10]];
    const shifted = onLine([0, 20, 35]).map(([lon, lat]): Pt => [lon + 177 > 180 ? lon + 177 - 360 : lon + 177, lat]);
    expect(shifted.some(([lon]) => lon < 0) && shifted.some(([lon]) => lon > 0)).toBe(true);
    expect(outcome(face, shifted)).toBe(DRILL_REJECT.NoArea);
  });
});
