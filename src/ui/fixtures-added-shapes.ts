// 頂点から地物を作り、追加の確定と同じ書き込みで書類へ足す部品。頂点の番号は `接頭辞-添字`。

import type { AddSnapshot } from '../domain/add/index';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal } from '../domain/consistency/types';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** `size` 度四方の正方形の面。左下が (ox, oy)。 */
export function squareLeaf(
  id: string,
  vPrefix: string,
  ox: number,
  oy: number,
  size: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners: readonly (readonly [number, number])[] = [[0, 0], [size, 0], [size, size], [0, size]];
  const vertices = corners.map(([x, y], i) =>
    createVertex(asVertexId(`${vPrefix}-${String(i)}`), { lon: x + ox, lat: y + oy }),
  );
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  return {
    feature: createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), color, createShape([ring])),
    vertices,
  };
}

export function lineShape(
  id: string,
  vPrefix: string,
  points: readonly (readonly [number, number])[],
): { feature: Feature; vertices: Vertex[] } {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${vPrefix}-${String(i)}`), { lon, lat }));
  return {
    feature: createLineFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), color, vertices.map((v) => v.id)),
    vertices,
  };
}

export function pointShape(
  id: string,
  vertexId: string,
  lon: number,
  lat: number,
): { feature: Feature; vertices: Vertex[] } {
  const vertex = createVertex(asVertexId(vertexId), { lon, lat });
  return {
    feature: createPointFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), color, vertex.id),
    vertices: [vertex],
  };
}

export const addSnapshotOf = (feature: Feature, vertices: Vertex[]): AddSnapshot => ({
  feature,
  vertices,
  sharedCandidateIds: new Map(),
});

/** 地物 1 つを `year` 年に追加した書類。 */
export const withAdded = (
  root: DomainProject,
  drawn: { readonly feature: Feature; readonly vertices: Vertex[] },
  year: number,
): DomainProject =>
  applyAddProposal(
    root,
    createEditProposal(drawn.feature.id, timePointYear(year), addSnapshotOf(drawn.feature, drawn.vertices)),
  );
