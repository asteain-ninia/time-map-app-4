// Shared test fixtures for U26 knife tests (not production code).

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type AggregateFeature,
  type LeafFeature,
} from '../feature';
import type { GeoMultiPolygon } from '../geometry/index';
import { asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type Ring } from '../ring';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';

export const ATTRS = createBasicAttributes('test', 0, 100);
export const COLOR = createColorInfo(true, '#fff', '#0f0', '#000');

let counter = 0;
export function freshIdPorts() {
  return {
    nextFeatureId: () => asFeatureId(`f-${counter++}`),
    nextVertexId: () => asVertexId(`nv-${counter++}`),
    nextRingId: () => asRingId(`nr-${counter++}`),
  };
}

/** Build a leaf feature with a single territory ring from coordinates. */
export function squareLeaf(
  featureId: string,
  coords: readonly WorldCoordinate[],
  vertexPrefix = featureId,
): { feature: LeafFeature; store: VertexStore } {
  const vertices: Vertex[] = [];
  const vertexIds: VertexId[] = [];
  coords.forEach((coord, i) => {
    const vid = asVertexId(`${vertexPrefix}-v${i}`);
    vertices.push(createVertex(vid, coord));
    vertexIds.push(vid);
  });
  const ring: Ring = createTerritoryRing(asRingId(`${featureId}-r0`), vertexIds);
  const feature = createLeafFeature(asFeatureId(featureId), ATTRS, COLOR, createShape([ring]));
  return { feature, store: createVertexStore(vertices) };
}

/** 平面の面積（度の 2 乗。穴を引く）。本体の面積の計算は使わず、検査の側で測る。 */
export function planarArea(mp: GeoMultiPolygon): number {
  let total = 0;
  for (const poly of mp) {
    poly.forEach((ring, ri) => {
      let acc = 0;
      for (let i = 0; i < ring.length; i += 1) {
        const p = ring[i]!;
        const q = ring[(i + 1) % ring.length]!;
        acc += p.lon * q.lat - q.lon * p.lat;
      }
      total += (ri === 0 ? 1 : -1) * Math.abs(acc / 2);
    });
  }
  return total;
}

/** A unit square [0,10]² leaf. */
export function unitSquare(featureId = 'sq') {
  return squareLeaf(featureId, [
    createCoordinate(0, 0),
    createCoordinate(10, 0),
    createCoordinate(10, 10),
    createCoordinate(0, 10),
  ]);
}

/**
 * A [0,20]² square leaf whose interior holds, on the LEFT half, a hole [3,9]×[3,9]
 * with an enclave territory [4,8]×[4,8] nested INSIDE that hole, and on the RIGHT
 * half a second, separate untouched hole [12,16]×[4,8]. Used to exercise FR-91:
 * a vertical cut at x=6 crosses the left hole + enclave, while the right hole is
 * left untouched.
 *
 * Rings: outer territory, left hole, enclave territory (parent = left hole),
 * right hole. (territory → hole → territory alternation, plus a sibling hole.)
 */
export function squareWithHoleEnclave(featureId = 'whe'): {
  feature: LeafFeature;
  store: VertexStore;
} {
  const mk = (suffix: string, coords: readonly WorldCoordinate[]) => {
    const ids = coords.map((_, i) => asVertexId(`${featureId}-${suffix}${i}`));
    return { ids, coords };
  };
  const outer = mk('o', [
    createCoordinate(0, 0),
    createCoordinate(20, 0),
    createCoordinate(20, 20),
    createCoordinate(0, 20),
  ]);
  const leftHole = mk('lh', [
    createCoordinate(3, 3),
    createCoordinate(9, 3),
    createCoordinate(9, 9),
    createCoordinate(3, 9),
  ]);
  const enclave = mk('en', [
    createCoordinate(4, 4),
    createCoordinate(8, 4),
    createCoordinate(8, 8),
    createCoordinate(4, 8),
  ]);
  const rightHole = mk('rh', [
    createCoordinate(12, 4),
    createCoordinate(16, 4),
    createCoordinate(16, 8),
    createCoordinate(12, 8),
  ]);

  const vertices: Vertex[] = [];
  for (const part of [outer, leftHole, enclave, rightHole]) {
    part.ids.forEach((id, i) => vertices.push(createVertex(id, part.coords[i]!)));
  }

  const tOuter = createTerritoryRing(asRingId(`${featureId}-rt`), outer.ids);
  const rLeftHole = createHoleRing(asRingId(`${featureId}-rlh`), leftHole.ids, tOuter.id);
  const tEnclave = createTerritoryRing(asRingId(`${featureId}-ren`), enclave.ids, rLeftHole.id);
  const rRightHole = createHoleRing(asRingId(`${featureId}-rrh`), rightHole.ids, tOuter.id);

  const feature = createLeafFeature(
    asFeatureId(featureId),
    ATTRS,
    COLOR,
    createShape([tOuter, rLeftHole, tEnclave, rRightHole]),
  );
  return { feature, store: createVertexStore(vertices) };
}

/** An aggregate feature (no shape) — used to assert集約は分割不可 (FR-44). */
export function aggregate(featureId = 'agg'): AggregateFeature {
  return createAggregateFeature(asFeatureId(featureId), ATTRS, COLOR);
}
