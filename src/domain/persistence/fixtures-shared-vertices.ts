// 共有頂点の検査に渡すテストデータ。頂点の id を角ごとに指定して、共有する・しないを書き分ける。

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createLeafFeature, createLineFeature, type Feature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { singleAnchorHistory } from './fixtures';
import type { FeatureHistory } from './serialize';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

/** 頂点の id と座標。 */
export type Corner = readonly [id: string, lon: number, lat: number];
export const bodies = (corners: readonly Corner[]): Vertex[] =>
  corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));

/** 輪を並べた面情報。輪の id は `<id>-r<番号>`。 */
export const area = (id: string, name: string, ...rings: (readonly Corner[])[]): Feature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape(rings.map((r, i) => createTerritoryRing(asRingId(`${id}-r${String(i)}`), r.map(([v]) => asVertexId(v))))),
  );

export const line = (id: string, name: string, corners: readonly Corner[]): Feature =>
  createLineFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    pointLineColorOf(COLOR),
    corners.map(([v]) => asVertexId(v)),
  );

/** 歴史の錨 1 本で、`year` 年から続く地物。 */
export const standing = (id: string, feature: Feature, corners: readonly Corner[], year = 0): FeatureHistory =>
  singleAnchorHistory(id, [feature], createVertexStore(bodies(corners)), year);
