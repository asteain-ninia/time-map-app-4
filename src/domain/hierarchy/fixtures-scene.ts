// 集約地物の形状検査に渡すデータ（末端地物・集約地物の配列と頂点の表）を組み立てる補助関数。

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { wrapLonDeg } from '../geo/index';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

export const COLOR = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
export const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
export const box = (w: number, s: number, e: number, n: number): WorldCoordinate[] => [c(w, s), c(e, s), c(e, n), c(w, n)];

export interface LeafSpec {
  readonly id: string;
  readonly parent?: string;
  readonly outer: readonly WorldCoordinate[];
  readonly hole?: readonly WorldCoordinate[];
  /** 真なら、頂点を 1 つ表に入れない（面が解決できない）。 */
  readonly dropVertex?: boolean;
}
export interface AggSpec {
  readonly id: string;
  readonly parent?: string;
}
export interface Scene {
  readonly features: readonly Feature[];
  readonly store: VertexStore;
}

/** 末端地物と集約地物から、地物の配列と頂点の表を作る。経度は保存の範囲（-180〜180）に収める。 */
export function scene(leaves: readonly LeafSpec[], aggs: readonly AggSpec[], order: 'aggs-first' | 'aggs-last' = 'aggs-last'): Scene {
  const vertices: Vertex[] = [];
  const mint = (owner: string, tag: string, ring: readonly WorldCoordinate[], drop: boolean) =>
    ring.map((q, i) => {
      const v = createVertex(asVertexId(`${owner}-${tag}${String(i)}`), c(wrapLonDeg(q.lon), q.lat));
      if (!(drop && i === 0)) vertices.push(v);
      return v.id;
    });
  const leafFeatures: Feature[] = leaves.map((k) => {
    const outerId = asRingId(`${k.id}-o`);
    const rings: Ring[] = [createTerritoryRing(outerId, mint(k.id, 'o', k.outer, k.dropVertex === true))];
    if (k.hole !== undefined) rings.push(createHoleRing(asRingId(`${k.id}-h`), mint(k.id, 'h', k.hole, false), outerId));
    return createLeafFeature(
      asFeatureId(k.id),
      createBasicAttributes(k.id, 0, 0),
      COLOR,
      createShape(rings),
      k.parent === undefined ? {} : { parentId: asFeatureId(k.parent) },
    );
  });
  const aggFeatures: Feature[] = aggs.map((a) =>
    createAggregateFeature(
      asFeatureId(a.id),
      createBasicAttributes(a.id, 0, 0),
      COLOR,
      a.parent === undefined ? {} : { parentId: asFeatureId(a.parent) },
    ),
  );
  return {
    features: order === 'aggs-first' ? [...aggFeatures, ...leafFeatures] : [...leafFeatures, ...aggFeatures],
    store: createVertexStore(vertices),
  };
}
