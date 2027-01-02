// 頂点から地物を作り、追加の確定と同じ書き込みで書類へ追加する部品。頂点の番号は `接頭辞-添字`。

import type { AddSnapshot } from '../domain/add/index';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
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

function boxLeaf(
  id: string,
  vPrefix: string,
  [west, south, east, north]: readonly [number, number, number, number],
  year: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [[west, south], [east, south], [east, north], [west, north]] as const;
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${vPrefix}-${String(i)}`), { lon, lat }));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  return {
    feature: createLeafFeature(asFeatureId(id), createBasicAttributes(id, year, year), color, createShape([ring])),
    vertices,
  };
}

/** `size` 度四方の正方形の面。左下が (ox, oy)。 */
export const squareLeaf = (id: string, vPrefix: string, ox: number, oy: number, size: number) =>
  boxLeaf(id, vPrefix, [ox, oy, ox + size, oy + size], 0);

/** 1000 年の面。緯度 0〜2、経度は `ox` から幅 `w`。 */
export const rectLeaf = (id: string, vPrefix: string, ox: number, w: number) =>
  boxLeaf(id, vPrefix, [ox, 0, ox + w, 2], 1000);

export function lineShape(
  id: string,
  vPrefix: string,
  points: readonly (readonly [number, number])[],
): { feature: Feature; vertices: Vertex[] } {
  const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${vPrefix}-${String(i)}`), { lon, lat }));
  return {
    feature: createLineFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), pointLineColorOf(color), vertices.map((v) => v.id)),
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
    feature: createPointFeature(asFeatureId(id), createBasicAttributes(id, 0, 0), pointLineColorOf(color), vertex.id),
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
