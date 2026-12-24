// Regression (bughunt3): resolveDisplayShapes re-derived EVERY drawable aggregate's
// 集約形状 — a full bottom-up boolean UNION from the leaves — on EVERY display-pipeline
// run, including a slider tick that changes only the display control while the forest
// and vertices stay byte-identical. The shared (root, time, control) memo misses on a
// control change, so the entire union tree was rebuilt from scratch each tick.
//
// THE FIX adds an optional incremental geometry cache to resolveDisplayShapes, keyed by
// geometrySourceId and validated by reference identity of the source's whole subtree
// (feature objects) and every referenced vertex object. A control-only re-run reuses the
// prior run's resolved geometry and skips the boolean union entirely; a real geometry /
// structure edit (a new feature/vertex object) is an identity miss and re-resolves.
//
// These tests pin BOTH halves of the contract:
//   1. CORRECTNESS — a cached run yields byte-for-byte the un-cached output, across a
//      slider change AND after a vertex edit (no stale geometry, no behaviour change).
//   2. INCREMENTALITY — on a control-only re-run the boolean-union library is NOT called
//      again (the union work the finding flagged is genuinely skipped), while a vertex
//      edit DOES trigger a re-union of exactly the affected subtree.

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';
import { buildForest, type Forest } from '../hierarchy/forest';
import * as forestModule from '../hierarchy/forest';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import * as booleanOps from '../geometry/boolean-ops';

import { buildDisplayDecisions } from './depth-focus';
import { createDisplayShapeCache, resolveDisplayShapes } from './resolve-display-shapes';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const attrs = (name: string) => createBasicAttributes(name, 0, 1);
const fid = (s: string): FeatureId => asFeatureId(s);

// root(0) -> { sqA(1, leaf @ [0..1]²), sqB(1, leaf @ [10..11]²) }
// The root's 集約形状 is union(sqA, sqB) — TWO disjoint pieces. At N=0 only the root
// draws (Aggregate), so resolving it forces the boolean union over both leaves.
function buildVertices(): Vertex[] {
  return [
    createVertex(asVertexId('a0'), createCoordinate(0, 0)),
    createVertex(asVertexId('a1'), createCoordinate(1, 0)),
    createVertex(asVertexId('a2'), createCoordinate(1, 1)),
    createVertex(asVertexId('a3'), createCoordinate(0, 1)),
    createVertex(asVertexId('b0'), createCoordinate(10, 10)),
    createVertex(asVertexId('b1'), createCoordinate(11, 10)),
    createVertex(asVertexId('b2'), createCoordinate(11, 11)),
    createVertex(asVertexId('b3'), createCoordinate(10, 11)),
  ];
}

function squareLeaf(id: string, vids: string[], parentId: string): Feature {
  const ring = createTerritoryRing(asRingId(`r-${id}`), vids.map(asVertexId));
  return createLeafFeature(fid(id), attrs(id), COLOR, createShape([ring]), {
    parentId: fid(parentId),
  });
}

function forestOf(): Forest {
  return buildForest([
    createAggregateFeature(fid('root'), attrs('root'), COLOR, [fid('sqA'), fid('sqB')]),
    squareLeaf('sqA', ['a0', 'a1', 'a2', 'a3'], 'root'),
    squareLeaf('sqB', ['b0', 'b1', 'b2', 'b3'], 'root'),
  ]);
}

// Spy on the boolean-union library through the module namespace. resolve-shape.ts
// imports `union` as a live ESM binding, so a namespace spy intercepts its calls —
// letting us count exactly when the expensive union work runs vs. is skipped.
function spyOnUnion() {
  return vi.spyOn(booleanOps, 'union');
}

describe('resolveDisplayShapes incremental geometry cache (bughunt3)', () => {
  let unionSpy: ReturnType<typeof spyOnUnion>;

  beforeEach(() => {
    unionSpy = spyOnUnion();
  });
  afterEach(() => {
    unionSpy.mockRestore();
  });

  it('a control-only re-run skips the boolean union yet returns byte-for-byte the same shapes', () => {
    const forest = forestOf();
    const store = createVertexStore(buildVertices());
    const cache = createDisplayShapeCache();

    // First run at N=0 → root drawn as Aggregate → forces union(sqA, sqB).
    const decisionsN0 = buildDisplayDecisions({ forest, globalThreshold: 0 });
    const first = resolveDisplayShapes(forest, store, decisionsN0, cache);
    expect(first.shapes.map((s) => s.featureId)).toEqual([fid('root')]);
    expect(first.shapes[0]!.shape.length).toBe(2); // two disjoint pieces preserved.
    const unionCallsAfterFirst = unionSpy.mock.calls.length;
    expect(unionCallsAfterFirst).toBeGreaterThan(0); // the root union actually ran.

    // A SLIDER TICK that lands back on a decision rolling up to the SAME root geometry
    // (a fresh decision map — what the pipeline rebuilds each tick — but forest + store
    // are reference-identical). The cached root geometry must be reused: ZERO new unions.
    unionSpy.mockClear();
    const decisionsAgain = buildDisplayDecisions({ forest, globalThreshold: 0 });
    const second = resolveDisplayShapes(forest, store, decisionsAgain, cache);
    expect(unionSpy.mock.calls.length).toBe(0); // <-- the union work the finding flagged is skipped.

    // CORRECTNESS: identical to the un-cached resolution (no stale geometry).
    const uncached = resolveDisplayShapes(forest, store, decisionsAgain);
    expect(second).toEqual(uncached);
    // And the reused shape is the very same object the first run produced.
    expect(second.shapes[0]!.shape).toBe(first.shapes[0]!.shape);
  });

  it('a control-only re-run with identical forest+store does NO subtree snapshot walk (descendantIds is not called)', () => {
    // The earlier fix skipped the boolean UNION on a control-only re-run, but the cache
    // HIT still rebuilt every source's subtree snapshot via descendantIds (an O(subtree)
    // DFS per aggregate) JUST to validate the entry by reference — an O(k·n) re-walk per
    // tick of inputs that did not change. This pins the whole-cache fast path: when the
    // re-run hands back the IDENTICAL forest + store, the snapshot walk is skipped
    // entirely, so descendantIds is never called on the HIT.
    const forest = forestOf();
    const store = createVertexStore(buildVertices());
    const cache = createDisplayShapeCache();

    const descendantSpy = vi.spyOn(forestModule, 'descendantIds');
    try {
      // First run primes the cache; the snapshot walk legitimately runs to BUILD entries.
      const decisionsN0 = buildDisplayDecisions({ forest, globalThreshold: 0 });
      const first = resolveDisplayShapes(forest, store, decisionsN0, cache);
      expect(descendantSpy.mock.calls.length).toBeGreaterThan(0); // built the snapshot once.

      // Slider tick: a fresh decision map, but forest + store are reference-identical.
      // The whole-cache fast path must reuse every entry with ZERO snapshot walks.
      descendantSpy.mockClear();
      const decisionsAgain = buildDisplayDecisions({ forest, globalThreshold: 0 });
      const second = resolveDisplayShapes(forest, store, decisionsAgain, cache);
      expect(descendantSpy.mock.calls.length).toBe(0); // <-- the snapshot walk is skipped.

      // CORRECTNESS: byte-for-byte the un-cached resolution, and the reused shape object.
      const uncached = resolveDisplayShapes(forest, store, decisionsAgain);
      expect(second).toEqual(uncached);
      expect(second.shapes[0]!.shape).toBe(first.shapes[0]!.shape);
    } finally {
      descendantSpy.mockRestore();
    }
  });

  it('a NEW forest object (rebuilt from the same features) falls back to per-source snapshot validation and still reuses geometry', () => {
    // The fast path keys on forest+store IDENTITY. When the pipeline rebuilds the forest
    // (a new object over the same immutable features — e.g. a generation that misses the
    // outer memo), the fast path does NOT apply, so we must fall back to the per-source
    // subtree-snapshot reference check — which still validates and reuses the cached
    // geometry (the feature/vertex objects are unchanged), skipping the boolean union.
    const features = [
      createAggregateFeature(fid('root'), attrs('root'), COLOR, [fid('sqA'), fid('sqB')]),
      squareLeaf('sqA', ['a0', 'a1', 'a2', 'a3'], 'root'),
      squareLeaf('sqB', ['b0', 'b1', 'b2', 'b3'], 'root'),
    ];
    const forest1 = buildForest(features);
    const store = createVertexStore(buildVertices());
    const cache = createDisplayShapeCache();

    const decisions1 = buildDisplayDecisions({ forest: forest1, globalThreshold: 0 });
    const first = resolveDisplayShapes(forest1, store, decisions1, cache);

    // Rebuild the forest from the SAME feature objects (a new Forest, byId/childrenOf are
    // new maps) — store unchanged. Fast path misses; per-source validation must pass.
    const forest2 = buildForest(features);
    expect(forest2).not.toBe(forest1);

    unionSpy.mockClear();
    const descendantSpy = vi.spyOn(forestModule, 'descendantIds');
    try {
      const decisions2 = buildDisplayDecisions({ forest: forest2, globalThreshold: 0 });
      const second = resolveDisplayShapes(forest2, store, decisions2, cache);
      // The snapshot walk runs (fast path missed) but the boolean union is still skipped
      // because the per-source reference check validates the carried-over entry.
      expect(descendantSpy.mock.calls.length).toBeGreaterThan(0);
      expect(unionSpy.mock.calls.length).toBe(0);
      // CORRECTNESS: same geometry object reused (no re-resolution).
      expect(second.shapes[0]!.shape).toBe(first.shapes[0]!.shape);
    } finally {
      descendantSpy.mockRestore();
    }
  });

  it('a moved vertex (new vertex object) invalidates the entry and re-unions, with correct geometry', () => {
    const forest = forestOf();
    const store1 = createVertexStore(buildVertices());
    const cache = createDisplayShapeCache();
    const decisions = buildDisplayDecisions({ forest, globalThreshold: 0 });

    resolveDisplayShapes(forest, store1, decisions, cache); // prime the cache.

    // Edit a vertex of sqA (a NEW vertex object via a new store) — the rest unchanged.
    // Structural sharing in the real app produces exactly this: one new vertex object.
    const moved = buildVertices().map((v) =>
      (v.id as string) === 'a2'
        ? createVertex(asVertexId('a2'), createCoordinate(2, 2))
        : v,
    );
    const store2 = createVertexStore(moved);

    unionSpy.mockClear();
    const after = resolveDisplayShapes(forest, store2, decisions, cache);
    // The root's subtree references the moved vertex → entry invalidated → re-union.
    expect(unionSpy.mock.calls.length).toBeGreaterThan(0);

    // CORRECTNESS: equals the un-cached resolution against the NEW store (not stale).
    const uncached = resolveDisplayShapes(forest, store2, decisions);
    expect(after).toEqual(uncached);
    // The geometry genuinely changed from the pre-edit shape (proves no stale reuse).
    const before = resolveDisplayShapes(forest, store1, decisions);
    expect(after.shapes[0]!.shape).not.toEqual(before.shapes[0]!.shape);
  });

  it('下位領域が 1 つ変わったら、変わらない組は足し直さない。居なくなった集約地物の途中結果は残さない', () => {
    const square = (id: string, lon: number, height: number) =>
      ([[0, 0], [1, 0], [1, height], [0, 1]] as const).map(([x, y], i) =>
        createVertex(asVertexId(`${id}${i}`), createCoordinate(lon + x, y)));
    const ids = ['a', 'b', 'c', 'd'];
    const forest = buildForest([
      createAggregateFeature(fid('root'), attrs('root'), COLOR, ids.map(fid)),
      ...ids.map((id) => squareLeaf(id, [0, 1, 2, 3].map((i) => `${id}${i}`), 'root')),
    ]);
    const storeWith = (height: number) =>
      createVertexStore(ids.flatMap((id, i) => square(id, i * 3, id === 'd' ? height : 1)));
    const decisions = buildDisplayDecisions({ forest, globalThreshold: 0 });
    const cache = createDisplayShapeCache();

    resolveDisplayShapes(forest, storeWith(1), decisions, cache);
    expect(unionSpy.mock.calls.length).toBe(3);
    unionSpy.mockClear();
    const after = resolveDisplayShapes(forest, storeWith(2), decisions, cache);
    expect(unionSpy.mock.calls.length).toBe(2); // d を含む組と、その上の組だけ。
    expect(after).toEqual(resolveDisplayShapes(forest, storeWith(2), decisions));

    expect([...cache.unions.keys()]).toEqual([fid('root')]);
    const without = buildForest([squareLeaf('sqA', ['a0', 'a1', 'a2', 'a3'], 'root')]);
    resolveDisplayShapes(without, storeWith(2), buildDisplayDecisions({ forest: without, globalThreshold: 0 }), cache);
    expect(cache.unions.size).toBe(0);
  });

  it('with no cache argument the result is identical (cache is purely an optimization)', () => {
    const forest = forestOf();
    const store = createVertexStore(buildVertices());
    const cache = createDisplayShapeCache();
    const decisions = buildDisplayDecisions({ forest, globalThreshold: 1 });

    const cached = resolveDisplayShapes(forest, store, decisions, cache);
    const plain = resolveDisplayShapes(forest, store, decisions);
    expect(cached).toEqual(plain);
  });
});
