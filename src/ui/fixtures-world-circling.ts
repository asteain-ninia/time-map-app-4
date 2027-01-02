// 世界を一周する輪郭を持つ面情報を、分割・穴あけで 2 つ以上の地物に分ける検査の部品（技術方針 §6.27）。
import { expect } from 'vitest';

import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring } from '../domain/ring';
import { getVertex, type Vertex } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand, worldOverlapDeg2 } from '../domain/world-ring/world-land';
import type { WorldArea } from '../domain/world-ring/world-ring';

import type { DomainRoot } from './consistency-context';
import { F, Y, hist, issues, leafOf, preSave, reopen, verts } from './fixtures-vanish-shape';
import { featureByIdAt, featuresAt, verticesAt } from './live-lookup';

export type LonLat = readonly [number, number];
export interface RingSpec {
  readonly at: readonly LonLat[];
  readonly side?: PoleSide;
}
export interface Face {
  readonly feature: LeafFeature;
  readonly vertices: Vertex[];
}
/** 同じ場所の角は、どの面でも同じ頂点にする。 */
const idOf = ([lon, lat]: LonLat): string => `v${String(lon)}/${String(lat)}`;
/** 輪の 1 本目は外周で、`holes` は穴、`more` は飛び地。 */
export function face(id: string, outer: RingSpec, holes: readonly RingSpec[] = [], more: readonly RingSpec[] = [], opts: Parameters<typeof leafOf>[2] = {}): Face {
  const ids = (ring: RingSpec) => ring.at.map((p) => asVertexId(idOf(p)));
  const rings: Ring[] = [
    createTerritoryRing(asRingId(`r-${id}`), ids(outer), undefined, outer.side),
    ...holes.map((ring, i) => createHoleRing(asRingId(`h${String(i)}-${id}`), ids(ring), asRingId(`r-${id}`), ring.side)),
    ...more.map((ring, i) => createTerritoryRing(asRingId(`e${String(i)}-${id}`), ids(ring), undefined, ring.side)),
  ];
  return {
    feature: withLeafShape(leafOf(id, outer.at.map(idOf), opts), createShape(rings)),
    vertices: verts([outer, ...holes, ...more].flatMap(({ at }) => at).map((p) => [idOf(p), p[0], p[1]] as const)),
  };
}
/** 両端を -180 度で記録した普通の輪。東西に別の頂点を持つ。 */
export function seamToSeam(south: number): Face {
  const lons = [-180, -90, 0, 90, -180];
  const points = [...lons, ...[...lons].reverse()].map((lon, i) => [String(i), lon, i < 5 ? -70 : south] as const);
  return { feature: leafOf('A', points.map(([id]) => id)), vertices: verts(points) };
}

/** {@link seamToSeam} の帯で、東西の端の辺の途中（南緯 78 度）にも、それぞれ別の頂点を持つ面。 */
export function seamToSeamWithMiddles(): Face {
  const band = seamToSeam(-85);
  const at = band.vertices.map(({ id, coordinate }) => [id as string, coordinate.lon, coordinate.lat] as const);
  const points = [...at.slice(0, 5), ['east', -180, -78] as const, ...at.slice(5), ['west', -180, -78] as const];
  return { feature: leafOf('A', points.map(([id]) => id)), vertices: verts(points) };
}

/** 東西の端が重なる普通の輪の面 `A`。`points` は「番号 経度 緯度」。`parent` があれば、その地物の直轄領にする。 */
export function bandOf(points: readonly string[], parent?: string): Face {
  const at = points.map((p) => p.split(' ')).map(([id, lon, lat]) => [id!, Number(lon), Number(lat)] as const);
  return {
    feature: leafOf('A', at.map(([id]) => id), parent === undefined ? {} : { parent, directDomain: true }),
    vertices: verts(at),
  };
}
/** 南緯 64〜84 度の帯。東西の端の辺の途中には、`east`・`west` の緯度に、それぞれ別の頂点を持つ。 */
export function bandWithMiddles(east: readonly number[], west: readonly number[], parent?: string): Face {
  return bandOf([
    'tw -180 -64', 't1 -90 -64', 't2 0 -64', 't3 90 -64', 'te -180 -64',
    ...east.map((lat) => `e${String(lat)} -180 ${String(lat)}`),
    'be -180 -84', 'b3 90 -84', 'b2 0 -84', 'b1 -90 -84', 'bw -180 -84',
    ...west.map((lat) => `w${String(lat)} -180 ${String(lat)}`),
  ], parent);
}

/** 南緯 64〜84 度の帯。北の海岸線は、西経 90 度から経度 0 度へ斜めに上がり、東経 90 度へ斜めに下がる。 */
export const slantedBand = (): Face => bandOf([
  'tw -180 -64', 't1 -90 -64', 't2 0 -61', 't3 90 -64', 'te -180 -64', 'be -180 -84', 'b3 90 -84', 'b2 0 -84', 'b1 -90 -84', 'bw -180 -84',
]);
/** 斜めの海岸線をまたぐ範囲。切り口の緯度は目盛り上に乗らず、海岸線の辺の両側へ丸められる。 */
export const ACROSS_SLANT: readonly (readonly [string, readonly LonLat[]])[] = [
  ['四角', [[-40, -70], [-20, -70], [-20, -55], [-40, -55]]],
  ['細い三角', [[-80, -70], [-70, -70], [-30, -55]]],
  ['広い三角', [[-80, -70], [-60, -70], [-40, -55]]],
];

/**
 * 東西の端が重なる帯と、辺が斜めの海岸線にほぼ重なる範囲。範囲の辺は海岸線と浅い角度で交わり、交点 `cut` は、
 * 度のままの計算と格子の整数の計算とで 2 目盛り食い違う。
 */
export const ALMOST_ALONG_COAST = {
  band: bandOf([
    'tw -180 -70', 't1 -90 -64', 't2 0 -61', 't4 86.008113 -61.358471', 't5 155.108467 -69.236538', 'te -180 -70',
    'be -180 -84', 'b3 90 -84', 'b2 0 -84', 'b1 -90 -84', 'bw -180 -84',
  ]),
  loop: [[110.8521726, -64.1909191], [125.4160525, -65.8513336], [139.9799324, -67.5117476], [125.4161, -66.9782764]],
  cut: [130.0532666, -66.3800179],
} as const satisfies { readonly band: Face; readonly loop: readonly LonLat[]; readonly cut: LonLat };

/** `band` の北の海岸（先頭の 5 頂点）を、東側だけ、または東西の端を含めて全部共有する隣。 */
export function coastNeighbour(both: boolean, band: Face = seamToSeam(-90)): Face {
  const coast = band.vertices.slice(both ? 0 : 3, 5);
  const north = [...coast].reverse().map(({ id, coordinate }) => [`n${id}`, coordinate.lon, -55] as const);
  const vertices = [...coast, ...verts(north)];
  return { feature: leafOf('C', vertices.map(({ id }) => id)), vertices };
}

export const N = 'north', S = 'south';
export const circle = (lat: number, side: PoleSide): RingSpec => ({ at: [[0, lat], [120, lat], [-120, lat]], side });
export const box = (west: number, south: number, east: number, north: number): RingSpec =>
  ({ at: [[west, south], [east, south], [east, north], [west, north]] });
/** 斜めの海岸線に、辺か角で接する範囲（B660）。範囲の角は、海岸線の辺にちょうど乗るか、丸めで 1 目盛り未満ずれている。 */
export const ALONG_COAST: readonly (readonly [string, Face, readonly LonLat[]])[] = [
  [
    '辺の途中から角まで沿う範囲',
    face('A', { at: [[97, -47.5376], [145, -43.5845], [-163, -37], [-103, -34.4864], [-43, -38.2943], [17, -44]], side: S }),
    [[396.10673, -65.88354], [481, -45.56105], [457, -47.5376]],
  ],
  [
    '角が 1 つ辺に乗る範囲',
    face('A', { at: [[77, -34], [177, -42.9333]], side: S }),
    [[203, -42.03997], [149.68667, -77.22218], [168.74415, -45.33198]],
  ],
  [
    '角が 1 つ、一周する穴の辺から 1 目盛り未満ずれた範囲',
    face('A', { at: [[33.3, 33.8148], [43.3, 45]], side: N }, [{ at: [[0, 74.0926], [10, 79.0481]], side: N }]),
    [[5.5087486, 76.8224604], [9.5785, 73.1466], [5.9686, 71.3577]],
  ],
];
export const oneYear = (f: Face) => hist(String(f.feature.id), [{ year: 1000, features: [f.feature], vertices: f.vertices }]);
export const landAt = (root: DomainRoot, id: string, year = 1000): WorldArea | undefined => {
  const f = featureByIdAt(root, Y(year), F(id));
  return f?.kind === FEATURE_KIND.Leaf ? resolveWorldArea(f.shape, verticesAt(root, Y(year))) : undefined;
};

export const piecesAt = (root: DomainRoot, target: string, year = 1000): string[] =>
  featuresAt(root, Y(year)).map((f) => String(f.id)).filter((id) => id === target || id.startsWith('NEW'));

/** 片が重ならず、合わせると元の土地になり、記録に食い違いが無く、開き直しても同じである。 */
export function expectSound(root: DomainRoot, before: DomainRoot, target: string): void {
  const lands = piecesAt(root, target).map((id) => landAt(root, id)!);
  expect(sameWorldLand(lands.flat(), landAt(before, target)!)).toBe(true);
  lands.forEach((a, i) => lands.slice(i + 1).forEach((b) => expect(worldOverlapDeg2(a, b)).toBeCloseTo(0, 6)));
  for (const f of featuresAt(before, Y(1000))) {
    if (String(f.id) !== target) expect(sameWorldLand(landAt(root, String(f.id))!, landAt(before, String(f.id))!)).toBe(true);
  }
  expect(issues(root)).toEqual([]);
  expect(preSave(reopen(root))).toEqual([]);
}
/** 地物 `id` の輪の、場所ごとの頂点の番号。 */
export const idAt = (root: DomainRoot, id: string, [lon, lat]: LonLat, year = 1000): string | undefined => {
  const store = verticesAt(root, Y(year));
  return referencedVertexIds(featureByIdAt(root, Y(year), F(id))!).map((v) => getVertex(store, v)!)
    .filter(({ coordinate }) => coordinate.lon === lon && coordinate.lat === lat).map((v) => String(v.id))[0];
};

export type Kinds = readonly (readonly (PoleSide | undefined)[])[];
/** 片ごとの、輪が一周する側（普通の輪は undefined。後ろに並べる）。 */
export const kindsOf = (root: DomainRoot, target: string): Kinds =>
  piecesAt(root, target).map((id) => {
    const f = featureByIdAt(root, Y(1000), F(id));
    return f?.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((r) => r.circlingSide).sort() : [];
  });
export const PLAIN = undefined;
