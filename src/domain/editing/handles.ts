// 選択した地物の、頂点のハンドルと辺の中点のハンドルを計算する。頂点のハンドルは移動と削除、
// 辺のハンドルは頂点の追加に使う。
//
// どの輪・頂点・辺から来たかと、世界の座標だけを持つ。画面の上で大きさを一定にするのは、
// 描画の側で行う。線は閉じないので辺は n−1 本、面は輪ごとに最後→最初の辺も持つ。

import type { WorldCoordinate } from '../coordinate';
import { shortestLonDeltaDeg, wrapLonDeg } from '../geo/longitude';
import { getVertex, type VertexStore } from '../vertex';
import type { FeatureId, RingId, VertexId } from '../ids';
import {
  FEATURE_KIND,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../feature';
import { RING_KIND, type Ring } from '../ring';
import { circlingEdgeMidpoints, circlingRing } from '../world-ring/world-ring';

export const HANDLE_KIND = {
  Vertex: 'vertex',
  Edge: 'edge',
} as const;

/** 頂点のハンドル。 */
export interface VertexHandle {
  readonly kind: typeof HANDLE_KIND.Vertex;
  readonly featureId: FeatureId;
  /** 頂点を持つ輪（面だけ）。 */
  readonly ringId?: RingId;
  readonly vertexId: VertexId;
  readonly position: WorldCoordinate;
}

/** 辺のハンドル。座標は辺の中点で、引くと `startVertexId` と `endVertexId` の間に頂点を足す。 */
export interface EdgeHandle {
  readonly kind: typeof HANDLE_KIND.Edge;
  readonly featureId: FeatureId;
  readonly ringId?: RingId;
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  readonly midpoint: WorldCoordinate;
}

export interface EditHandles {
  readonly vertices: readonly VertexHandle[];
  readonly edges: readonly EdgeHandle[];
}

export const EMPTY_HANDLES: EditHandles = { vertices: [], edges: [] };

function midpoint(a: WorldCoordinate, b: WorldCoordinate): WorldCoordinate {
  // 経度を足して 2 で割ると、日付変更線をまたぐ辺（179 → −179）の中点が地球の反対側に来る。
  // 短いほうの差の半分を進めてから畳む。
  return {
    lon: wrapLonDeg(a.lon + shortestLonDeltaDeg(a.lon, b.lon) / 2),
    lat: (a.lat + b.lat) / 2,
  };
}

function vertexHandle(
  featureId: FeatureId,
  vertexId: VertexId,
  position: WorldCoordinate,
  ringId?: RingId,
): VertexHandle {
  return ringId === undefined
    ? { kind: HANDLE_KIND.Vertex, featureId, vertexId, position }
    : { kind: HANDLE_KIND.Vertex, featureId, ringId, vertexId, position };
}

function edgeHandle(
  featureId: FeatureId,
  startVertexId: VertexId,
  endVertexId: VertexId,
  mid: WorldCoordinate,
  ringId?: RingId,
): EdgeHandle {
  return ringId === undefined
    ? { kind: HANDLE_KIND.Edge, featureId, startVertexId, endVertexId, midpoint: mid }
    : { kind: HANDLE_KIND.Edge, featureId, ringId, startVertexId, endVertexId, midpoint: mid };
}

function pointHandles(feature: PointFeature, store: VertexStore): EditHandles {
  const v = getVertex(store, feature.vertexId);
  if (v === undefined) return EMPTY_HANDLES;
  return { vertices: [vertexHandle(feature.id, feature.vertexId, v.coordinate)], edges: [] };
}

function lineHandles(feature: LineFeature, store: VertexStore): EditHandles {
  const vertices: VertexHandle[] = [];
  const edges: EdgeHandle[] = [];
  const ids = feature.vertexIds;
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    if (id === undefined) continue;
    const v = getVertex(store, id);
    if (v === undefined) continue;
    vertices.push(vertexHandle(feature.id, id, v.coordinate));
    // 線は閉じないので、次の頂点への辺だけ。
    if (i + 1 < ids.length) {
      const nextId = ids[i + 1];
      if (nextId === undefined) continue;
      const next = getVertex(store, nextId);
      if (next === undefined) continue;
      edges.push(edgeHandle(feature.id, id, nextId, midpoint(v.coordinate, next.coordinate)));
    }
  }
  return { vertices, edges };
}

/**
 * 世界を一周する輪の、辺の中点（頂点の順）。1〜2 点の輪の辺は半周以上あるので、短いほうの中点に
 * 置くと海岸線から外れる。普通の輪と、ドラッグの途中などで一周しない輪は undefined。
 */
function circlingMidpoints(ring: Ring, store: VertexStore): readonly WorldCoordinate[] | undefined {
  if (ring.circlingSide === undefined) return undefined;
  const points = ring.vertexIds.map((id) => getVertex(store, id)?.coordinate);
  return points.every((p) => p !== undefined)
    ? circlingEdgeMidpoints(circlingRing(points, ring.circlingSide))
    : undefined;
}

function ringHandles(
  featureId: FeatureId,
  ring: Ring,
  store: VertexStore,
  out: { vertices: VertexHandle[]; edges: EdgeHandle[] },
): void {
  const ids = ring.vertexIds;
  const n = ids.length;
  const around = circlingMidpoints(ring, store);
  for (let i = 0; i < n; i += 1) {
    const id = ids[i];
    if (id === undefined) continue;
    const v = getVertex(store, id);
    if (v === undefined) continue;
    out.vertices.push(vertexHandle(featureId, id, v.coordinate, ring.id));
    const nextId = ids[(i + 1) % n];
    if (nextId === undefined) continue;
    const next = getVertex(store, nextId);
    if (next === undefined) continue;
    out.edges.push(
      edgeHandle(featureId, id, nextId, around?.[i] ?? midpoint(v.coordinate, next.coordinate), ring.id),
    );
  }
}

function leafHandles(feature: LeafFeature, store: VertexStore): EditHandles {
  const out = { vertices: [] as VertexHandle[], edges: [] as EdgeHandle[] };
  for (const ring of feature.shape.rings) {
    if (ring.kind !== RING_KIND.Territory && ring.kind !== RING_KIND.Hole) continue;
    ringHandles(feature.id, ring, store, out);
  }
  return { vertices: out.vertices, edges: out.edges };
}

/** 地物のハンドルを計算する。自分の形を持たない集約地物には無い。 */
export function computeHandles(feature: Feature, store: VertexStore): EditHandles {
  switch (feature.kind) {
    case FEATURE_KIND.Point:
      return pointHandles(feature, store);
    case FEATURE_KIND.Line:
      return lineHandles(feature, store);
    case FEATURE_KIND.Leaf:
      return leafHandles(feature, store);
    case FEATURE_KIND.Aggregate:
      return EMPTY_HANDLES;
    default:
      return EMPTY_HANDLES;
  }
}
