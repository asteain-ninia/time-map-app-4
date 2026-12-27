import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import polygonClipping from '../geometry/polygon-clipping/polygon-clipping.js';
import { asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, type Vertex } from '../vertex';
import { isCalculable, sameWorldLand, shapeKeepsWorldLand } from './world-land';
import { circlingRing, ordinaryRing, WHOLE_WORLD_RING, WORLD_RING_KIND, type WorldArea, type WorldRing } from './world-ring';

const box = (west: number, south: number, east: number, north: number): WorldRing =>
  ordinaryRing([[west, south], [east, south], [east, north], [west, north]].map(([lon, lat]) => createCoordinate(lon!, lat!)));
const land = (outer: WorldRing, ...holes: WorldRing[]): WorldArea => [{ outer, holes }];
const cap = (side: 'north' | 'south'): WorldRing => circlingRing(
  [-180, -90, 0, 90].map((lon) => createCoordinate(lon, 30)), side,
);
const rotated = (ring: WorldRing): WorldRing => ({ ...ring, points: [...ring.points.slice(1), ...ring.points.slice(0, 1)] });
const shiftedPoint = (ring: WorldRing): WorldRing => ({
  ...ring, points: ring.points.map((p, i) => i === 1 ? createCoordinate(p.lon, p.lat + 0.01) : p),
});

function record(area: WorldArea): { rings: Ring[]; vertices: Vertex[] } {
  const rings: Ring[] = [];
  const vertices: Vertex[] = [];
  const idsOf = (points: readonly WorldCoordinate[]) => points.map((p) => {
    const id = asVertexId(`v${vertices.length}`);
    vertices.push(createVertex(id, p));
    return id;
  });
  for (const piece of area) {
    const id = asRingId(`r${rings.length}`);
    rings.push(createTerritoryRing(id, idsOf(piece.outer.points), undefined,
      piece.outer.kind === WORLD_RING_KIND.Circling ? piece.outer.poleSide : undefined));
    for (const hole of piece.holes) {
      rings.push(createHoleRing(asRingId(`r${rings.length}`), idsOf(hole.points), id,
        hole.kind === WORLD_RING_KIND.Circling ? hole.poleSide : undefined));
    }
  }
  return { rings, vertices };
}

afterEach(() => vi.restoreAllMocks());

describe('読み直した土地との厳密な一致', () => {
  const hole = box(5, 40, 15, 50);
  const expected = [
    { outer: cap('north'), holes: [hole] },
    { outer: box(20, -30, 35, -10), holes: [box(22, -25, 32, -15)] },
  ];

  it.each([
    ['同じ片と穴', expected],
    ['巡回した点の並び', expected.map(({ outer, holes }) => ({ outer: rotated(outer), holes: holes.map(rotated) }))],
    ['世界の全部と普通の穴', land(WHOLE_WORLD_RING, box(10, 10, 20, 20))],
    ['経度180度の継ぎ目', land(box(170, -10, 190, 10))],
  ] as const)('%s で差の計算を呼ばない', (name, area) => {
    const source = name === '巡回した点の並び' ? expected : area;
    const { rings, vertices } = record(area);
    expect(sameWorldLand(area, source)).toBe(true);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, source)).toBe(true);
    expect(kernel.mock.calls.length).toBe(0);
  });

  it.each([
    ['点1つの座標', land(shiftedPoint(box(0, 0, 10, 10))), land(box(0, 0, 10, 10))],
    ['極の側', land(cap('south')), land(cap('north'))],
    ['穴の持ち主だけ（各片の穴数は同じ）', [
      { outer: expected[0]!.outer, holes: expected[1]!.holes },
      { outer: expected[1]!.outer, holes: [hole] },
    ], expected],
  ] as const)('%s が違えば既存の差の計算で断る', (_, altered, original) => {
    const { rings, vertices } = record(altered);
    expect(sameWorldLand(altered, original)).toBe(false);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, original)).toBe(false);
    expect(kernel).toHaveBeenCalled();
  });

  it.each([
    ['片の数', expected, [...expected, { outer: box(-50, -30, -40, -10), holes: [] }]],
    ['穴の数', land(expected[0]!.outer), land(expected[0]!.outer, hole)],
    ['輪の種類', land(ordinaryRing(box(0, 0, 10, 10).points)), land(circlingRing(box(0, 0, 10, 10).points, 'north'))],
  ] as const)('%s が違うだけでも短絡しない', (_, altered, original) => {
    const { rings, vertices } = record(altered);
    expect(shapeKeepsWorldLand(createShape(rings), vertices, original)).toBe(false);
  });

  it.each([
    ['片の順', [...expected].reverse(), expected],
    ['逆順', land(ordinaryRing([...box(0, 0, 10, 10).points].reverse())), land(box(0, 0, 10, 10))],
    ['経度の表記', land(box(360, 0, 370, 10)), land(box(0, 0, 10, 10))],
    ['点の数', land(ordinaryRing([createCoordinate(0, 0), createCoordinate(5, 0), ...box(0, 0, 10, 10).points.slice(1)])), land(box(0, 0, 10, 10))],
  ] as const)('%s が異なる同じ土地を既存の計算に任せる', (_, altered, original) => {
    const { rings, vertices } = record(altered);
    const before = sameWorldLand(altered, original);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, original)).toBe(before);
    expect(kernel).toHaveBeenCalled();
  });

  it('読めない輪は完全に一致しても断る', () => {
    const area = land(circlingRing([createCoordinate(0, 30), createCoordinate(0, 40)], 'north'));
    expect(isCalculable(area)).toBe(false);
    const { rings, vertices } = record(area);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, area)).toBe(false);
    expect(kernel.mock.calls.length).toBe(0);
  });

  it('6000点の海岸線と穴も全点が一致すれば差を呼ばない', () => {
    const coast = Array.from({ length: 6000 }, (_, i) => {
      const lon = Math.round((-180 + i * 0.06) * 1e7) / 1e7;
      const lat = Math.round((30 + 2 * Math.sin(lon * Math.PI / 60) + 0.4 * Math.sin(lon * Math.PI / 180 * 37)) * 1e7) / 1e7;
      return createCoordinate(lon, lat);
    });
    const original = land(circlingRing(coast, 'north'), hole);
    const { rings, vertices } = record(original);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, original)).toBe(true);
    expect(kernel.mock.calls.length).toBe(0);
  });

  it('同一格子へ丸まる別の保存座標に短絡を使わない', () => {
    const original = land(box(0, 0, 10, 10));
    const outer = original[0]!.outer;
    const altered = land({ ...outer, points: outer.points.map((p, i) => i === 1 ? createCoordinate(p.lon + 1e-9, p.lat) : p) });
    const { rings, vertices } = record(altered);
    const result = sameWorldLand(altered, original);
    const kernel = vi.spyOn(polygonClipping, 'difference');
    expect(shapeKeepsWorldLand(createShape(rings), vertices, original)).toBe(result);
    expect(kernel).toHaveBeenCalled();
  });
});
