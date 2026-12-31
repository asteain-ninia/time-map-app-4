// 頂点と、頂点の表。輪や線は頂点を id で指し、同じ id を指すことで共有する。

import { coordinatesEqual, type WorldCoordinate } from './coordinate';
import type { VertexId } from './ids';

export interface Vertex {
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

export function createVertex(id: VertexId, coordinate: WorldCoordinate): Vertex {
  return { id, coordinate };
}

export function verticesEqual(a: Vertex, b: Vertex): boolean {
  return a.id === b.id && coordinatesEqual(a.coordinate, b.coordinate);
}

/**
 * 2 つの頂点が同じかどうかを判定する（どちらも無い場合も同じとみなす）。開き直した記録では、
 * 歴史の錨ごとに別のオブジェクトになるため、値で比較する。
 */
export function sameVertexBody(a: Vertex | undefined, b: Vertex | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && verticesEqual(a, b));
}

export function withVertexCoordinate(
  vertex: Vertex,
  coordinate: WorldCoordinate,
): Vertex {
  return { id: vertex.id, coordinate };
}

// 頂点の表。書き換える関数は、新しい表を返す。

export interface VertexStore {
  readonly byId: ReadonlyMap<VertexId, Vertex>;
}

export function createVertexStore(vertices: readonly Vertex[] = []): VertexStore {
  const byId = new Map<VertexId, Vertex>();
  for (const v of vertices) {
    byId.set(v.id, v);
  }
  return { byId };
}

export function getVertex(store: VertexStore, id: VertexId): Vertex | undefined {
  return store.byId.get(id);
}

/**
 * `store` と `byId` の両方にある id ごとに、`visit(表の値, 頂点)` を呼ぶ。要素数の少ないほうを
 * 走査する。`visit` の中で `byId` から要素を削除してもよい（まだ処理していない要素を削除した
 * 場合は、`visit` を呼ばない）。
 */
export function forEachHeldVertex<T>(
  store: VertexStore,
  byId: ReadonlyMap<VertexId, T>,
  visit: (value: T, held: Vertex) => void,
): void {
  if (store.byId.size <= byId.size) {
    for (const held of store.byId.values()) {
      const value = byId.get(held.id);
      if (value !== undefined) visit(value, held);
    }
    return;
  }
  for (const [id, value] of byId) {
    const held = store.byId.get(id);
    if (held !== undefined) visit(value, held);
  }
}

export function hasVertex(store: VertexStore, id: VertexId): boolean {
  return store.byId.has(id);
}

/** 頂点を 1 つ足すか、置き換える。 */
export function setVertex(store: VertexStore, vertex: Vertex): VertexStore {
  const byId = new Map(store.byId);
  byId.set(vertex.id, vertex);
  return { byId };
}

/**
 * 頂点をまとめて足すか、置き換える。表の複製は 1 回だけ。1 つずつ {@link setVertex} を呼ぶと、
 * 毎回全部を複製するので、多くの頂点を動かすドラッグが遅くなる。`vertices` が空なら、
 * 同じ表を返す。
 */
export function setVertices(store: VertexStore, vertices: Iterable<Vertex>): VertexStore {
  let byId: Map<VertexId, Vertex> | undefined;
  for (const vertex of vertices) {
    byId ??= new Map(store.byId);
    byId.set(vertex.id, vertex);
  }
  return byId === undefined ? store : { byId };
}

