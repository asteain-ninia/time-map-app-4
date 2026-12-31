import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate as agg, leafTile as leafFromRect } from '../deletion/fixtures';
import {
  createPointFeature,
  withParentId,
  type Feature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing, createHoleRing } from '../ring';
import { createVertex, createVertexStore, type VertexStore } from '../vertex';
import {
  buildForest,
  directChildIds,
  hasChildren,
  walkToRoot,
} from './forest';
import {
  DEPTH_UNDEFINED,
  derivedDepth,
  derivedDepths,
  isDepthUndefined,
  maxDerivedDepth,
} from './depth';
import { resolveFeatureArea, resolveLeafShape } from './resolve-shape';
import {
  aggregateChildVerdict,
  AGGREGATE_CHILD_VERDICT,
  checkAggregateShapes,
  checkCycles,
  checkDanglingParents,
  checkDuplicateIds,
  HIERARCHY_VIOLATION,
  validateHierarchy,
} from './validate';
import { areasEqualWithinTolerance } from './fixtures-area-equality';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');
const attrs = (name: string) => createBasicAttributes(name, 0, 1);

// =============================================================================
// 1. Derived hierarchy depth (FR-38)
// =============================================================================
describe('derived depth (FR-38)', () => {
  it('a child depth is always parent + 1 across multiple nesting levels', () => {
    const root = agg('a');
    const mid = agg('b', 'a');
    const leaf = leafFromRect('c', 0, 0, 1, 1, 'b').feature;
    const forest = buildForest([root, mid, leaf]);
    expect(derivedDepth(forest, asFeatureId('a'))).toBe(0);
    expect(derivedDepth(forest, asFeatureId('b'))).toBe(1);
    expect(derivedDepth(forest, asFeatureId('c'))).toBe(2);
  });

  it('a forest with multiple trees allows different max depth per tree', () => {
    const shallowRoot = agg('s');
    const s1 = leafFromRect('s1', 0, 0, 1, 1, 's').feature;
    const deepRoot = agg('d');
    const d1 = agg('d1', 'd');
    const d2 = leafFromRect('d2', 0, 0, 1, 1, 'd1').feature;
    const forest = buildForest([shallowRoot, s1, deepRoot, d1, d2]);
    expect(derivedDepth(forest, asFeatureId('s1'))).toBe(1);
    expect(derivedDepth(forest, asFeatureId('d2'))).toBe(2);
    expect(maxDerivedDepth(forest)).toBe(2);
  });
});

// =============================================================================
// 2. Top level ⇔ no parent (FR-34)
// =============================================================================
describe('top-level ⇔ no parent (FR-34)', () => {
  it('accepts multiple roots in one forest', () => {
    const r1 = agg('r1');
    const r2 = agg('r2');
    const forest = buildForest([r1, r2]);
    expect(forest.rootIds).toEqual([asFeatureId('r1'), asFeatureId('r2')]);
  });
});

// =============================================================================
// 3. Aggregate shape = union of direct children (FR-35 / FR-39)
// =============================================================================
describe('aggregate shape = union of children (FR-35 / FR-39)', () => {
  function buildSample(children: { id: string; x: number; w: number }[], aggId = 'agg') {
    const features: Feature[] = [];
    const vertices: ReturnType<typeof createVertex>[] = [];
    for (const c of children) {
      const tile = leafFromRect(c.id, c.x, 0, c.w, 10, aggId);
      features.push(tile.feature);
      vertices.push(...tile.vertices);
    }
    features.push(agg(aggId));
    return { features, store: createVertexStore(vertices) };
  }

  /**
   * 下位領域 4 つ（下・上・左・右の帯）が真ん中の空いた正方形を囲む集約地物。和集合には、どの
   * 下位領域も持たない穴が 1 つできる。
   */
  function buildFrameWithHole(aggId = 'agg') {
    const features: Feature[] = [];
    const vertices: ReturnType<typeof createVertex>[] = [];
    // Outer extent [0,30]x[0,30]; interior hole [10,20]x[10,20].
    const bottom = leafFromRect('fb', 0, 0, 30, 10, aggId); // y[0,10]
    const top = leafFromRect('ft', 0, 20, 30, 10, aggId); // y[20,30]
    const left = leafFromRect('fl', 0, 10, 10, 10, aggId); // x[0,10], y[10,20]
    const right = leafFromRect('fr', 20, 10, 10, 10, aggId); // x[20,30], y[10,20]
    for (const t of [bottom, top, left, right]) {
      features.push(t.feature);
      vertices.push(...t.vertices);
    }
    features.push(agg(aggId));
    return { features, store: createVertexStore(vertices) };
  }

  it('下位領域が囲む、どの下位領域にも属さない所は隙間と数えない（所有者の答え 2026-12-11 の問 6）', () => {
    // 囲まれた部分は、ほかの地物（外国の土地・最上位の面）が埋めているか、どの地物も無い場所。集約地物の形は
    // 下位領域の和集合なので、その場所は集約地物の土地ではないだけで、正しい記録である。並びを逆にしても同じ。
    const { features, store } = buildFrameWithHole();
    expect(checkAggregateShapes(buildForest(features), store)).toEqual([]);
    expect(checkAggregateShapes(buildForest([...features].reverse()), store)).toEqual([]);
    expect(validateHierarchy(features, { vertexStore: store }).ok).toBe(true);
  });

  it('areasEqualWithinTolerance: overflow and gap on hand-built polygons', () => {
    // Standalone tolerance helper (used by callers comparing two explicit areas).
    const big = [[[
      createCoordinate(0, 0),
      createCoordinate(30, 0),
      createCoordinate(30, 10),
      createCoordinate(0, 10),
    ]]];
    const childUnion = [[[
      createCoordinate(0, 0),
      createCoordinate(20, 0),
      createCoordinate(20, 10),
      createCoordinate(0, 10),
    ]]];
    expect(areasEqualWithinTolerance(big, childUnion)).toBe(false); // overflow
    expect(areasEqualWithinTolerance(childUnion, big)).toBe(false); // gap
    expect(areasEqualWithinTolerance(big, big)).toBe(true);
  });

  it('handles disjoint (飛び地) children: union is multi-piece, all pieces considered', () => {
    const { features, store } = buildSample([
      { id: 'c1', x: 0, w: 10 },
      { id: 'c2', x: 50, w: 10 }, // far away -> two pieces
    ]);
    const forest = buildForest(features);
    const area = resolveFeatureArea(forest, store, asFeatureId('agg'));
    expect(area.status).toBe('ok');
    if (area.status === 'ok') {
      expect(area.area.length).toBe(2); // both enclave pieces present
    }
  });

  it('defines the 0-children declared aggregate verdict (EmptyAggregate)', () => {
    const empty = agg('e');
    const forest = buildForest([empty]);
    expect(aggregateChildVerdict(forest, empty)).toBe(AGGREGATE_CHILD_VERDICT.EmptyAggregate);
    // A leaf with no children is NotAggregate.
    const leaf = leafFromRect('l', 0, 0, 1, 1).feature;
    const f2 = buildForest([leaf]);
    expect(aggregateChildVerdict(f2, leaf)).toBe(AGGREGATE_CHILD_VERDICT.NotAggregate);
    // validateHierarchy flags the empty aggregate by default.
    const result = validateHierarchy([empty]);
    expect(result.ok).toBe(false);
  });

  it('resolveLeafShape groups a territory ring with its hole rings', () => {
    const outer = [
      createVertex(asVertexId('o0'), createCoordinate(0, 0)),
      createVertex(asVertexId('o1'), createCoordinate(30, 0)),
      createVertex(asVertexId('o2'), createCoordinate(30, 30)),
      createVertex(asVertexId('o3'), createCoordinate(0, 30)),
    ];
    const hole = [
      createVertex(asVertexId('h0'), createCoordinate(10, 10)),
      createVertex(asVertexId('h1'), createCoordinate(20, 10)),
      createVertex(asVertexId('h2'), createCoordinate(20, 20)),
      createVertex(asVertexId('h3'), createCoordinate(10, 20)),
    ];
    const store = createVertexStore([...outer, ...hole]);
    const tRing = createTerritoryRing(asRingId('rt'), outer.map((v) => v.id));
    const hRing = createHoleRing(asRingId('rh'), hole.map((v) => v.id), asRingId('rt'));
    const shape = createShape([tRing, hRing]);
    const mp = resolveLeafShape(shape, store);
    expect(mp).toBeDefined();
    expect(mp).toHaveLength(1);
    expect(mp?.[0]).toHaveLength(2); // outer + hole
  });
});

// =============================================================================
// 4. Cycle resilience (教訓5.28)
// =============================================================================
describe('cycle resilience (教訓5.28)', () => {
  it('self-parenting yields finite depth and is detected', () => {
    const self = withParentId(agg('a'), asFeatureId('a'));
    const forest = buildForest([self]);
    // walkToRoot terminates with a cycle.
    const walk = walkToRoot(forest, asFeatureId('a'));
    expect(walk.cyclic).toBe(true);
    expect(derivedDepth(forest, asFeatureId('a'))).toBe(DEPTH_UNDEFINED);
    expect(isDepthUndefined(derivedDepth(forest, asFeatureId('a')))).toBe(true);
    expect(checkCycles(forest).some((v) => v.kind === HIERARCHY_VIOLATION.Cycle)).toBe(true);
  });

  it('a 2-node cycle (A→B→A) is detected without infinite loop', () => {
    const a = withParentId(agg('a'), asFeatureId('b'));
    const b = withParentId(agg('b'), asFeatureId('a'));
    const forest = buildForest([a, b]);
    const cycles = checkCycles(forest);
    expect(cycles).toHaveLength(1); // one distinct cycle
    expect(cycles[0]?.featureIds.length).toBeGreaterThanOrEqual(2);
  });

  it('two distinct cycles whose ids contain the "|" separator are BOTH reported (dedup key collision regression)', () => {
    // FeatureIds are z.string().min(1) (persistence/schema.ts) and may contain a
    // literal '|'. The dedup key MUST distinguish member SETS even when the ids
    // themselves embed the separator. Cycle 1 = {a, 'b|c'}; cycle 2 = {'a|b', c}.
    // The old key `[...cycle].sort().join('|')` mapped BOTH to 'a|b|c', suppressing
    // the second cycle. They are structurally distinct and must each be reported.
    const c1a = withParentId(agg('a'), asFeatureId('b|c'));
    const c1b = withParentId(agg('b|c'), asFeatureId('a'));
    const c2a = withParentId(agg('a|b'), asFeatureId('c'));
    const c2b = withParentId(agg('c'), asFeatureId('a|b'));
    const forest = buildForest([c1a, c1b, c2a, c2b]);

    const cycles = checkCycles(forest).filter((v) => v.kind === HIERARCHY_VIOLATION.Cycle);
    expect(cycles).toHaveLength(2); // both distinct cycles surfaced, no collision.

    const memberSets = cycles.map((v) => new Set(v.featureIds.map((id) => id as string)));
    const hasSet = (want: ReadonlySet<string>): boolean =>
      memberSets.some((got) => got.size === want.size && [...want].every((m) => got.has(m)));
    expect(hasSet(new Set(['a', 'b|c']))).toBe(true);
    expect(hasSet(new Set(['a|b', 'c']))).toBe(true);
  });

  it('resolveFeatureArea is finite on a cycle', () => {
    const a = withParentId(agg('a'), asFeatureId('b'));
    const b = withParentId(agg('b'), asFeatureId('a'));
    const forest = buildForest([a, b]);
    const store = createVertexStore([]);
    expect(() => resolveFeatureArea(forest, store, asFeatureId('a'))).not.toThrow();
  });

  it('derivedDepths: a chain hanging off a cycle is undefined and order-independent (matches derivedDepth)', () => {
    // A↔B form a cycle; C→D→E→A dangle off the cycle. None of C/D/E has a
    // derivable root, so all must be DEPTH_UNDEFINED — exactly what the singular
    // derivedDepth (via walkToRoot) returns. The plural memoized path must NOT
    // treat the cycle's -1 sentinel as a legitimate "root parent = -1" base.
    const a = withParentId(agg('a'), asFeatureId('b'));
    const b = withParentId(agg('b'), asFeatureId('a'));
    const c = withParentId(agg('c'), asFeatureId('d'));
    const d = withParentId(agg('d'), asFeatureId('e'));
    const e = withParentId(agg('e'), asFeatureId('a'));

    // Build the forest with the CYCLE members first (the order that previously
    // poisoned the memo and handed C/D/E bogus finite depths 2/1/0).
    const forest = buildForest([a, b, c, d, e]);
    const depths = derivedDepths(forest);
    for (const id of ['a', 'b', 'c', 'd', 'e'] as const) {
      expect(depths.get(asFeatureId(id))).toBe(DEPTH_UNDEFINED);
      // Plural result must agree with the single source of truth.
      expect(depths.get(asFeatureId(id))).toBe(derivedDepth(forest, asFeatureId(id)));
    }
    // And the global max must not be inflated by the dangling chain.
    expect(maxDerivedDepth(forest)).toBe(0);

    // Order-independence: a forest where the dangling chain is processed first
    // must give the identical result.
    const reordered = buildForest([e, d, c, b, a]);
    const depthsReordered = derivedDepths(reordered);
    for (const id of ['a', 'b', 'c', 'd', 'e'] as const) {
      expect(depthsReordered.get(asFeatureId(id))).toBe(DEPTH_UNDEFINED);
    }
  });
});

// =============================================================================
// 6. Regression / non-functional
// =============================================================================
describe('purity and non-relevance (regression)', () => {
  it('validation does not mutate inputs and is deterministic', () => {
    const root = agg('a');
    const child = leafFromRect('b', 0, 0, 1, 1, 'a').feature;
    const features = [root, child];
    const snapshot = JSON.stringify(features);
    const r1 = validateHierarchy(features);
    const r2 = validateHierarchy(features);
    expect(JSON.stringify(features)).toBe(snapshot);
    expect(r1).toEqual(r2);
  });

  it('kindLabel (FR-40) does not affect validation', () => {
    const tile1 = leafFromRect('c1', 0, 0, 10, 10, 'agg');
    const tile2 = leafFromRect('c2', 10, 0, 10, 10, 'agg');
    const store = createVertexStore([...tile1.vertices, ...tile2.vertices]);
    const aggregate = agg('agg');
    const features = [tile1.feature, tile2.feature, aggregate];
    const before = validateHierarchy(features, { vertexStore: store });
    // Attach a kindLabel to every feature.
    const labeled = features.map((f) => ({ ...f, kindLabel: 'some-label' }) as Feature);
    const after = validateHierarchy(labeled, { vertexStore: store });
    expect(after.violations).toEqual(before.violations);
  });

  it('result-state classification: a point feature with no children is a leaf role', () => {
    const pt = createPointFeature(asFeatureId('p'), attrs('p'), pointLineColorOf(COLOR), asVertexId('vp'));
    const forest = buildForest([pt]);
    expect(hasChildren(forest, asFeatureId('p'))).toBe(false);
  });

  it('result-state classification: a declared leaf with children acts as aggregate role', () => {
    // 教訓5.6: role from result state, not declared kind. A leaf that (through
    // broken data) has children is classified aggregate by directChildIds.
    const parentLeaf = leafFromRect('pl', 0, 0, 10, 10).feature;
    const child = leafFromRect('ch', 0, 0, 5, 5, 'pl').feature;
    const forest = buildForest([parentLeaf, child]);
    expect(hasChildren(forest, asFeatureId('pl'))).toBe(true);
    expect(directChildIds(forest, asFeatureId('pl'))).toEqual([asFeatureId('ch')]);
  });

  it('dangling parent links are detected', () => {
    const orphan = agg('o', 'missing');
    const forest = buildForest([orphan]);
    const v = checkDanglingParents(forest);
    expect(v).toHaveLength(1);
    expect(v[0]?.kind).toBe(HIERARCHY_VIOLATION.DanglingParent);
  });
});

// =============================================================================
// Regression: duplicate FeatureIds, deep-chain depth & shape resolution
// =============================================================================
describe('duplicate FeatureIds (regression)', () => {
  it('detects a duplicate id and does not double-process it in the forest', () => {
    const a = agg('dup');
    const aDup = agg('dup'); // same id, appears twice in the input.
    const kid = leafFromRect('kid', 0, 0, 1, 1, 'dup').feature;
    const features = [a, aDup, kid];

    const dups = checkDuplicateIds(features);
    expect(dups).toHaveLength(1);
    expect(dups[0]?.kind).toBe(HIERARCHY_VIOLATION.DuplicateId);
    expect(dups[0]?.featureIds).toEqual([asFeatureId('dup')]);

    // The forest must list 'kid' under 'dup' exactly ONCE despite the duplicate.
    const forest = buildForest(features);
    expect(directChildIds(forest, asFeatureId('dup'))).toEqual([asFeatureId('kid')]);
    // orderedIds carries each id once.
    expect(forest.orderedIds.filter((id) => id === asFeatureId('dup'))).toHaveLength(1);
  });

  it('validateHierarchy surfaces the duplicate as a DuplicateId violation', () => {
    const a = leafFromRect('x', 0, 0, 1, 1).feature;
    const b = leafFromRect('x', 0, 0, 1, 1).feature; // duplicate id 'x'
    const result = validateHierarchy([a, b]);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.kind === HIERARCHY_VIOLATION.DuplicateId)).toBe(true);
  });
});

describe('deep chain resolution (stack & depth, regression)', () => {
  /** A straight aggregate chain root→...→leaf of `n` aggregates over one leaf. */
  function deepChain(n: number): { features: Feature[]; store: VertexStore; rootId: FeatureId } {
    const features: Feature[] = [];
    for (let i = 0; i < n; i++) {
      const parentId = i === 0 ? undefined : `agg-${i - 1}`;
      features.push(agg(`agg-${i}`, parentId));
    }
    const tip = leafFromRect('tip-leaf', 0, 0, 1, 1, `agg-${n - 1}`);
    features.push(tip.feature);
    const store = createVertexStore(tip.vertices);
    return { features, store, rootId: asFeatureId('agg-0') };
  }

  it('resolveFeatureArea does not overflow the call stack on a deep chain', () => {
    const { features, store, rootId } = deepChain(8000);
    const forest = buildForest(features);
    const res = resolveFeatureArea(forest, store, rootId);
    expect(res.status).toBe('ok');
    if (res.status === 'ok') {
      // The root aggregate's area is the tip leaf's 1×1 square, unioned up.
      expect(res.area.length).toBe(1);
    }
  });

  it('derivedDepths is correct and fast on a deep chain (memoized, ~O(n))', () => {
    const { features } = deepChain(5000);
    const forest = buildForest(features);
    const start = Date.now();
    const depths = derivedDepths(forest);
    const elapsed = Date.now() - start;
    expect(depths.get(asFeatureId('agg-0'))).toBe(0);
    expect(depths.get(asFeatureId('agg-4999'))).toBe(4999);
    expect(depths.get(asFeatureId('tip-leaf'))).toBe(5000);
    expect(maxDerivedDepth(forest)).toBe(5000);
    expect(elapsed).toBeLessThan(2000);
  });
});
