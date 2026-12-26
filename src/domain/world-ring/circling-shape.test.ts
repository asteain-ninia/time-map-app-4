import { describe, expect, it } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createGeoParams } from '../geo/geo-params';
import { asRingId, asVertexId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, POLE_SIDE, type Shape } from '../ring';
import { convertedToCircling, flippedCircling, OUTLINE_KIND, outlineStateOf } from './circling-shape';
import { shapeAreaKm2 } from './recorded-shape';

type Point = readonly [number, number];
const GEO = createGeoParams(40_000, 0);

/** 点の並びを、頂点 `p0`〜 の領土 1 本の形にする。 */
function faceOf(points: readonly Point[]): { readonly shape: Shape; readonly at: (id: VertexId) => WorldCoordinate | undefined } {
  const byId = new Map(points.map(([lon, lat], i) => [asVertexId(`p${String(i)}`), createCoordinate(lon, lat)]));
  return { shape: createShape([createTerritoryRing(asRingId('T'), [...byId.keys()])]), at: (id) => byId.get(id) };
}
const mirrored = (points: readonly Point[]): Point[] => points.map(([lon, lat]) => [lon, -lat]);
const keptOf = (points: readonly Point[], prefers?: (id: VertexId) => boolean): readonly string[] | undefined => {
  const { shape, at } = faceOf(points);
  return convertedToCircling(shape, at, prefers)?.rings[0]!.vertexIds;
};

/** 手で描いた形。海岸線の両端が、地図の左右の端の同じ緯度にある。 */
const DRAWN: Point[] = [[-180, -60], [-60, -65], [60, -55], [180, -60], [180, -90], [60, -90], [-60, -90], [-180, -90]];
/** 取り込んだ形。右の端が 180 度より少し内側にあり、端と極の行に細かい頂点と丸めた角がある。 */
const IMPORTED: Point[] = [
  [-180, -70], [-60, -65], [60, -75], [179.994, -70.05],
  [179.994, -80], [179.994, -89.84], [179.9723, -89.9725], [179.85, -90], [0, -90], [-179.91, -90],
  [-180, -89.99], [-180, -89.89], [-180, -80],
];

describe('convertedToCircling — 地図の端まで下ろした形を一周の輪郭にする', () => {
  it('左右の端と極の行を外し、端の両側にある同じ位置の頂点を 1 つにする', () => {
    const { shape, at } = faceOf(DRAWN);
    const converted = convertedToCircling(shape, at)!;
    expect(converted.rings).toEqual([
      { kind: 'territory', id: 'T', vertexIds: ['p0', 'p1', 'p2'], circlingSide: POLE_SIDE.South },
    ]);
  });

  it.each([['手で描いた形', DRAWN], ['取り込んだ形', IMPORTED]])('%s: 面積は変わらず、向き・始点・極が違っても同じ', (_, points) => {
    const variants = [points, [...points].reverse(), [...points.slice(4), ...points.slice(0, 4)], mirrored(points)];
    for (const variant of variants) {
      const { shape, at } = faceOf(variant);
      const converted = convertedToCircling(shape, at)!;
      const before = shapeAreaKm2(shape, at, GEO);
      expect(Math.abs(shapeAreaKm2(converted, at, GEO) - before) / before).toBeLessThan(1e-4);
      expect(converted.rings[0]!.circlingSide).toBe(variant[0]![1] > 0 ? POLE_SIDE.North : POLE_SIDE.South);
    }
  });

  it('取り込んだ形: 位置の少し違う両端の頂点は、どちらも残す', () => {
    expect(keptOf(IMPORTED)).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  it('両端の緯度が違えば、その間の端は境として残す', () => {
    expect(keptOf([[-180, -60], [-60, -50], [60, -50], [180, -70], [180, -90], [-180, -90], [-180, -80], [-180, -65]]))
      .toEqual(['p7', 'p0', 'p1', 'p2', 'p3']);
  });

  it('1 つにする頂点は、ほかの地物も引くほうを残す', () => {
    expect(keptOf(DRAWN, (id) => id === asVertexId('p3'))).toEqual(['p1', 'p2', 'p3']);
    expect(keptOf(DRAWN, (id) => id === asVertexId('p0'))).toEqual(['p0', 'p1', 'p2']);
    expect(keptOf(DRAWN, () => true)).toHaveLength(3);
  });

  it('東の端を 180 度のわずかに手前へ置いた形も 1 つにする。両方をほかの地物が引くなら、どちらも残す', () => {
    const points = DRAWN.map(([lon, lat]): Point => [lon === 180 ? 179.99999 : lon, lat]);
    expect(keptOf(points)).toEqual(['p0', 'p1', 'p2']);
    expect(keptOf(points, () => true)).toEqual(['p0', 'p1', 'p2', 'p3']);
  });

  it('緯度の線だけの形は、1 点の一周の輪郭になる', () => {
    expect(keptOf([[-180, -60], [180, -60], [180, -90], [-180, -90]])).toHaveLength(1);
  });

  it('東の端をわずかに手前へ置いた形で、片方だけほかの地物が引くなら、そちらを残して 1 つにする', () => {
    const points = DRAWN.map(([lon, lat]): Point => [lon === 180 ? 179.99999 : lon, lat]);
    expect(keptOf(points, (id) => id === asVertexId('p3'))).toEqual(['p1', 'p2', 'p3']);
    expect(keptOf(points, (id) => id === asVertexId('p0'))).toEqual(['p0', 'p1', 'p2']);
  });

  it('海岸線の頂点が 1 つだけ残る形も、1 点の一周の輪郭になる', () => {
    expect(keptOf([[-180, -60], [180, -90], [-180, -90]])).toEqual(['p0']);
  });

  it('穴も変換し、変換しない穴はそのまま残す', () => {
    const outer = faceOf(DRAWN);
    const inner: Point[] = [[-180, -80], [0, -80], [180, -80], [180, -90], [-180, -90]];
    const at = (id: VertexId): WorldCoordinate | undefined => {
      const hole = /^h(\d)$/.exec(id);
      if (hole !== null) return createCoordinate(...inner[Number(hole[1])]!);
      const lake = ({ l0: [0, -70], l1: [5, -70], l2: [0, -72] } as const)[String(id)];
      return lake === undefined ? outer.at(id) : createCoordinate(lake[0], lake[1]);
    };
    const parent = asRingId('T');
    const lake = createHoleRing(asRingId('L'), ['l0', 'l1', 'l2'].map(asVertexId), parent);
    const shape = createShape([
      ...outer.shape.rings, createHoleRing(asRingId('H'), inner.map((_, i) => asVertexId(`h${String(i)}`)), parent), lake,
    ]);
    const converted = convertedToCircling(shape, at)!;
    expect(converted.rings[1]).toEqual({
      kind: 'hole', id: 'H', parentRingId: 'T', vertexIds: ['h0', 'h1'], circlingSide: POLE_SIDE.South,
    });
    expect(converted.rings[2]).toBe(lake);
    expect(outlineStateOf(converted, at)).toEqual({ kind: OUTLINE_KIND.Circling, sides: [POLE_SIDE.South], holes: 2, canFlip: false });
  });

  it.each<[string, Point[]]>([
    ['極に触れない面', [[0, 0], [10, 0], [10, 10]]],
    ['極に触れる扇形の面', [[0, -60], [90, -60], [90, -90], [0, -90]]],
    ['片方の端だけに触れる面', [[0, -60], [180, -60], [180, -90], [0, -90]]],
    ['両方の極まで届く面', [[-180, 90], [180, 90], [180, -90], [-180, -90]]],
    ['海岸線が世界を一周しない面', [[-180, -60], [-170, -60], [-170, -85], [170, -85], [170, -60], [180, -60], [180, -90], [170, -90], [170, -88], [-170, -88], [-170, -90], [-180, -90]]],
    ['世界を一周するが極まで下ろしていない輪', [[-120, 50], [0, 50], [120, 50]]],
  ])('%s には変換を出さない', (_, points) => {
    const { shape, at } = faceOf(points);
    expect(convertedToCircling(shape, at)).toBeNull();
    expect(outlineStateOf(shape, at)).toBeNull();
  });

  it('座標を引けない頂点があれば変換しない', () => {
    expect(convertedToCircling(faceOf(DRAWN).shape, () => undefined)).toBeNull();
  });
});

describe('flippedCircling — 土地になる側を反対にする', () => {
  const { shape, at } = faceOf(DRAWN);
  const circling = convertedToCircling(shape, at)!;

  it('一周の領土 1 本の形だけを反対にし、2 回で元へ戻る', () => {
    const flipped = flippedCircling(circling)!;
    expect(flipped.rings).toEqual([{ ...circling.rings[0]!, circlingSide: POLE_SIDE.North }]);
    expect(flippedCircling(flipped)).toEqual(circling);
    expect(outlineStateOf(circling, at)).toEqual({ kind: OUTLINE_KIND.Circling, sides: [POLE_SIDE.South], holes: 0, canFlip: true });
  });

  it('世界の全部の面は、土地の側を持たず、反対にもできない', () => {
    const whole = createTerritoryRing(asRingId('T'), [], undefined, POLE_SIDE.North);
    const lake = createHoleRing(asRingId('H'), ['a', 'b', 'c'].map(asVertexId), asRingId('T'));
    expect(outlineStateOf(createShape([whole]), at)).toEqual({ kind: OUTLINE_KIND.WholeWorld, holes: 0 });
    expect(outlineStateOf(createShape([whole, lake]), at)).toEqual({ kind: OUTLINE_KIND.WholeWorld, holes: 1 });
    expect(flippedCircling(createShape([whole]))).toBeNull();
  });

  it('一周の領土に普通の穴だけがある形では、一周の穴の数は 0', () => {
    const lakeAt = (id: VertexId): WorldCoordinate | undefined => {
      const lake = ({ l0: [0, -70], l1: [5, -70], l2: [0, -72] } as const)[String(id)];
      return lake === undefined ? at(id) : createCoordinate(lake[0], lake[1]);
    };
    const withLake = createShape([...circling.rings,
      createHoleRing(asRingId('L'), ['l0', 'l1', 'l2'].map(asVertexId), asRingId('T'))]);
    expect(outlineStateOf(withLake, lakeAt)).toEqual({ kind: OUTLINE_KIND.Circling, sides: [POLE_SIDE.South], holes: 0, canFlip: false });
  });

  it('普通の形と、ほかの輪もある形では反対にしない', () => {
    expect(flippedCircling(shape)).toBeNull();
    const withHole = createShape([...circling.rings, createHoleRing(asRingId('H'), [asVertexId('p0')], asRingId('T'), POLE_SIDE.South)]);
    expect(flippedCircling(withHole)).toBeNull();
    expect(outlineStateOf(shape, at)).toEqual({ kind: OUTLINE_KIND.MapFrame });
  });
});
