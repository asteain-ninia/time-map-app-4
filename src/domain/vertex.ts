// Vertex value object + vertex store (tech policy R6).
//
// A vertex is an immutable value object holding its own ID and world
// coordinate. Sharing between rings / lines is expressed purely by referencing
// the same VertexId — never by embedding duplicate vertex instances (spec:
// "頂点インスタンスをリング／線形へ直接埋め込む実装をしない"). The actual
// vertex bodies live in a single VertexStore (VertexId -> Vertex), so a shared
// vertex resolves to exactly one body and dragging it moves every referrer
// (groundwork for shared-vertex linking in a later unit).
//
// Equality is by attribute value (ID and coordinate), per lesson 5.17.

import { coordinatesEqual, type WorldCoordinate } from './coordinate';
import type { VertexId } from './ids';

export interface Vertex {
  readonly id: VertexId;
  readonly coordinate: WorldCoordinate;
}

export function createVertex(id: VertexId, coordinate: WorldCoordinate): Vertex {
  return { id, coordinate };
}

/** Attribute-value equality: same ID and same coordinate. */
export function verticesEqual(a: Vertex, b: Vertex): boolean {
  return a.id === b.id && coordinatesEqual(a.coordinate, b.coordinate);
}

/**
 * 引いた頂点の体が同じか（どちらも無いのも同じ）。**値で比べる**: 編集を続けている記録では動いていない頂点は同じ物だが、
 * 開き直した記録では歴史の錨ごとに別の物になる。同じ物なら値を見ない。
 */
export function sameVertexBody(a: Vertex | undefined, b: Vertex | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && verticesEqual(a, b));
}

// --- withXxx (every attribute covered: id, coordinate) ----------------------

export function withVertexId(vertex: Vertex, id: VertexId): Vertex {
  return { id, coordinate: vertex.coordinate };
}

export function withVertexCoordinate(
  vertex: Vertex,
  coordinate: WorldCoordinate,
): Vertex {
  return { id: vertex.id, coordinate };
}

// --- Vertex store -----------------------------------------------------------
//
// Immutable map from VertexId to Vertex. Read/write helpers return a new store
// rather than mutating in place. Spatial-index integration and proximity snap
// are explicitly out of scope for this unit; this is the minimal pure store.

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

/**
 * Resolve a vertex by ID. Returns `undefined` if absent (the caller must
 * handle the missing case rather than assuming presence — consistent with the
 * `noUncheckedIndexedAccess` discipline for array access).
 */
export function getVertex(store: VertexStore, id: VertexId): Vertex | undefined {
  return store.byId.get(id);
}

/**
 * 頂点の表 `store` と、頂点 id を鍵にした表 `byId` の両方にある id ごとに、`visit(表の値, 頂点の体)` を呼ぶ。
 * 小さいほうを歩く（同じ大きさなら頂点の表）ので、関係の無い頂点の照会が要らない。`visit` の中で `byId` から
 * 要素を消してよい（消した要素は、まだ呼んでいなければ呼ばない）。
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

/** Insert or replace a vertex, returning a new store. */
export function setVertex(store: VertexStore, vertex: Vertex): VertexStore {
  const byId = new Map(store.byId);
  byId.set(vertex.id, vertex);
  return { byId };
}

/**
 * Insert or replace MANY vertices in ONE pass, returning a new store (the input is
 * never mutated — 教訓 5.17). Copying the backing map ONCE is the whole point: a live
 * drag preview writes every moving vertex per frame (FR-80 複数頂点同時移動 / FR-88
 * 地物移動), and folding {@link setVertex} over the set re-copied the WHOLE store per
 * moved vertex — O(moved × store) per frame, i.e. ~10^7 entry copies for a 500-vertex
 * selection over the derle-scale store (99,314 頂点), far past the 60FPS budget. The
 * per-vertex helper stays for single writes; this is the bulk seam every fold used.
 *
 * Returns the store BY REFERENCE when `vertices` is empty (教訓 5.18: "nothing moved"
 * is a real value, and it must not allocate).
 */
export function setVertices(store: VertexStore, vertices: Iterable<Vertex>): VertexStore {
  let byId: Map<VertexId, Vertex> | undefined;
  for (const vertex of vertices) {
    byId ??= new Map(store.byId);
    byId.set(vertex.id, vertex);
  }
  return byId === undefined ? store : { byId };
}

/** Remove a vertex by ID, returning a new store. */
export function removeVertex(store: VertexStore, id: VertexId): VertexStore {
  if (!store.byId.has(id)) {
    return store;
  }
  const byId = new Map(store.byId);
  byId.delete(id);
  return { byId };
}
