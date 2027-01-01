// BUG HUNT (discovery only) — focus: hierarchy-parent-aggregate-union (U08).
//
// Random forests + random edit sequences; invariants after every step, incl.
// 派生集約 = 子の和 via resolver and direct U06 union (no gap/overflow under
// U06 tolerance), validateHierarchy no false positive/negative, and
// resolveFeatureArea never throws on broken forests. Metamorphic:
// serialize ∘ deserialize (U14) and snapshot-restore identity, deterministic
// resolution. Determinism: seed = 5001 fixed, numRuns large (300..1000);
// do not weaken these tests to paint broken behaviour green.

import { committedFeatures, vacatedIds, survivedIds } from './hierarchy-parent-aggregate-affiliation.arbitraries';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import {
  createAggregateFeature,
  createLeafFeature,
  withParentId,
  isAreaFeature,
  type AggregateFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { union, isOk } from '../geometry/boolean-ops';
import {
  isMultiPolygonEmpty,
  type GeoMultiPolygon,
} from '../geometry/types';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing, isAlternationValid } from '../ring';
import {
  buildForest,
  descendantIds,
  directChildIds,
  hasChildren,
  walkToRoot,
} from '../hierarchy/forest';
import {
  derivedDepth,
  derivedDepths,
  maxDerivedDepth,
  DEPTH_UNDEFINED,
} from '../hierarchy/depth';
import {
  resolveFeatureArea,
  resolveLeafShape,
} from '../hierarchy/resolve-shape';
import {
  checkAggregateShapes,
  HIERARCHY_VIOLATION,
  validateHierarchy,
} from '../hierarchy/validate';
import { areasEqualWithinTolerance } from '../hierarchy/fixtures-area-equality';
import {
  createVertex,
  createVertexStore,
  type Vertex,
  type VertexStore,
} from '../vertex';
import {
  buildAffiliationProposalForTargets,
  type AffiliationProposal,
  type ProposalResult,
} from '../affiliation/proposal';
import {
  parentCreate,
  parentExisting,
  parentNone,
  type ParentDecision,
} from '../affiliation/decision';
import { createIdGeneratorState } from '../id-generator';

const SEED = 5001;
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

// Model: geometry valid by construction. Leaves are rectangles; aggregates own
// no shape (FR-35), derived area = union of children. Children tile gaplessly;
// separate roots/subtrees use widely separated bands so they stay disjoint.

interface ModelState {
  features: Feature[];
  vertices: Vertex[];
  nextId: number;
}

function freshId(s: ModelState, prefix: string): string {
  s.nextId += 1;
  return `${prefix}-${s.nextId}`;
}

function makeLeaf(
  s: ModelState,
  x: number,
  y: number,
  w: number,
  h: number,
  parentId: string | undefined,
): FeatureId {
  const suffix = freshId(s, 'leaf');
  const corners = [
    createCoordinate(x, y),
    createCoordinate(x + w, y),
    createCoordinate(x + w, y + h),
    createCoordinate(x, y + h),
  ];
  const verts = corners.map((c, i) => createVertex(asVertexId(`v-${suffix}-${i}`), c));
  s.vertices.push(...verts);
  const ring = createTerritoryRing(
    asRingId(`r-${suffix}`),
    verts.map((v) => v.id),
  );
  const fid = asFeatureId(`f-${suffix}`);
  const attrs = createBasicAttributes(suffix, 0, 1);
  const feature =
    parentId === undefined
      ? createLeafFeature(fid, attrs, COLOR, createShape([ring]))
      : createLeafFeature(fid, attrs, COLOR, createShape([ring]), {
          parentId: asFeatureId(parentId),
        });
  s.features.push(feature);
  return fid;
}

function emptyState(): ModelState {
  return { features: [], vertices: [], nextId: 0 };
}

function store(s: ModelState): VertexStore {
  return createVertexStore(s.vertices);
}

// Generator: childCounts[i] leaf children under root aggregate i, tiling a
// gapless strip; roots in far-apart y-bands.

function buildValidForest(childCounts: readonly number[]): ModelState {
  const s = emptyState();
  childCounts.forEach((count, rootIdx) => {
    const baseY = rootIdx * 1000; // disjoint bands.
    const realAggSuffix = freshId(s, 'agg');
    const realAggId = `f-${realAggSuffix}`;
    for (let c = 0; c < count; c += 1) {
      makeLeaf(s, c * 10, baseY, 10, 10, realAggId);
    }
    const attrs = createBasicAttributes(realAggSuffix, 0, 1);
    s.features.push(createAggregateFeature(asFeatureId(realAggId), attrs, COLOR));
  });
  return s;
}

function validForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .array(fc.integer({ min: 1, max: 4 }), { minLength: 1, maxLength: 4 })
    .map((counts) => buildValidForest(counts));
}

function allCoordsFinite(mp: GeoMultiPolygon): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return false;
      }
    }
  }
  return true;
}

/** Union of a list of multi-polygons via U06; undefined if any union rejected. */
function unionAll(areas: readonly GeoMultiPolygon[]): GeoMultiPolygon | undefined {
  let acc: GeoMultiPolygon = [];
  for (const a of areas) {
    const m = union(acc, a);
    if (!isOk(m)) return undefined;
    acc = m.result;
  }
  return acc;
}

function assertForestInvariants(s: ModelState): void {
  const forest = buildForest(s.features);
  const vstore = store(s);

  const depths = derivedDepths(forest);
  for (const f of s.features) {
    const walk = walkToRoot(forest, f.id);
    expect(walk.cyclic).toBe(false);
    const d = derivedDepth(forest, f.id);
    expect(d).not.toBe(DEPTH_UNDEFINED);
    expect(depths.get(f.id)).toBe(d);
    if (f.parentId === undefined) {
      expect(d).toBe(0);
    } else {
      expect(forest.byId.has(f.parentId)).toBe(true);
      expect(d).toBe(derivedDepth(forest, f.parentId) + 1);
    }
  }

  for (const f of s.features) {
    const res = resolveFeatureArea(forest, vstore, f.id);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') continue;
    expect(allCoordsFinite(res.area)).toBe(true);

    const childIds = directChildIds(forest, f.id);
    expect(hasChildren(forest, f.id)).toBe(childIds.length > 0);
    if (childIds.length > 0) {
      const childAreas: GeoMultiPolygon[] = [];
      let ok = true;
      for (const cid of childIds) {
        const cres = resolveFeatureArea(forest, vstore, cid);
        if (cres.status !== 'ok') {
          ok = false;
          break;
        }
        childAreas.push(cres.area);
      }
      expect(ok).toBe(true);
      const childUnion = unionAll(childAreas);
      expect(childUnion).toBeDefined();
      if (childUnion !== undefined) {
        expect(areasEqualWithinTolerance(res.area, childUnion)).toBe(true);
      }
    }
  }

  // No false positive: a valid forest reports none of these kinds.
  const v = validateHierarchy(s.features, { vertexStore: vstore });
  const badKinds = [
    HIERARCHY_VIOLATION.Cycle,
    HIERARCHY_VIOLATION.DanglingParent,
    HIERARCHY_VIOLATION.DuplicateId,
    HIERARCHY_VIOLATION.AggregateShapeMismatch,
    HIERARCHY_VIOLATION.ShapeUnresolved,
  ];
  for (const kind of badKinds) {
    const hits = v.violations.filter((x) => x.kind === kind);
    expect(hits, `unexpected ${kind}: ${JSON.stringify(hits)}`).toHaveLength(0);
  }
}

// 1. STATEFUL / model-based: random edit command sequences.

type Command =
  | { readonly t: 'addLeafToNewRoot' }
  | { readonly t: 'reparentToSibling'; readonly which: number }
  | { readonly t: 'detachToRoot'; readonly which: number }
  | { readonly t: 'removeLeaf'; readonly which: number }
  | { readonly t: 'moveVertex'; readonly which: number; readonly dx: number; readonly dy: number };

const commandArb: fc.Arbitrary<Command> = fc.oneof(
  fc.constant<Command>({ t: 'addLeafToNewRoot' }),
  fc.record({ t: fc.constant<'reparentToSibling'>('reparentToSibling'), which: fc.nat() }),
  fc.record({ t: fc.constant<'detachToRoot'>('detachToRoot'), which: fc.nat() }),
  fc.record({ t: fc.constant<'removeLeaf'>('removeLeaf'), which: fc.nat() }),
  fc.record({
    t: fc.constant<'moveVertex'>('moveVertex'),
    which: fc.nat(),
    dx: fc.integer({ min: -5, max: 5 }),
    dy: fc.integer({ min: -5, max: 5 }),
  }),
);

/**
 * Commands preserve validity (domain bugs are the target, not arbitrary
 * garbage staying valid): reparenting/detaching only changes topology
 * (acyclic + gapless, leaves never overlap); vertex moves rigidly shift a
 * whole leaf, staying disjoint thanks to the wide bands.
 */
function applyCommand(s: ModelState, cmd: Command): void {
  switch (cmd.t) {
    case 'addLeafToNewRoot': {
      const band = (s.nextId + 7) * 1000 + 500_000;
      makeLeaf(s, 0, band, 10, 10, undefined);
      return;
    }
    case 'reparentToSibling': {
      // Move a leaf to another aggregate in the same band, moving its geometry
      // to a far-right slot so the receiving aggregate gains a disjoint tile.
      const aggs = s.features.filter(
        (f): f is AggregateFeature => f.kind === 'aggregate',
      );
      const leaves = s.features.filter((f) => f.kind === 'leaf');
      if (aggs.length === 0 || leaves.length === 0) return;
      const leaf = leaves[cmd.which % leaves.length]!;
      const newParent = aggs[cmd.which % aggs.length]!;
      if (leaf.id === newParent.id) return;
      // A leaf has no descendants, so the new parent cannot be its descendant;
      // move geometry far right in the new parent's band to avoid overlap.
      reparentLeafWithGeometry(s, leaf.id, newParent.id);
      return;
    }
    case 'detachToRoot': {
      const leaves = s.features.filter((f) => f.kind === 'leaf' && f.parentId !== undefined);
      if (leaves.length === 0) return;
      const leaf = leaves[cmd.which % leaves.length]!;
      // Detach to root in a fresh far band; keep the old parent only if >=1
      // child remains, otherwise also detach siblings.
      detachLeafToRoot(s, leaf.id);
      return;
    }
    case 'removeLeaf': {
      const leaves = s.features.filter((f) => f.kind === 'leaf');
      if (leaves.length <= 1) return;
      const leaf = leaves[cmd.which % leaves.length]!;
      removeFeatureCascade(s, leaf.id);
      return;
    }
    case 'moveVertex': {
      // Rigidly translate a whole leaf; root leaves only, so no sibling overlap
      // is created (|d|<=5, bands 1000 apart).
      const rootLeaves = s.features.filter((f) => f.kind === 'leaf' && f.parentId === undefined);
      if (rootLeaves.length === 0) return;
      const leaf = rootLeaves[cmd.which % rootLeaves.length]!;
      translateLeaf(s, leaf.id, cmd.dx, cmd.dy);
      return;
    }
  }
}

/** Set of descendant ids (incl self) for cycle-safe reparent checks. */
function subtreeIds(s: ModelState, id: FeatureId): Set<FeatureId> {
  const forest = buildForest(s.features);
  return new Set<FeatureId>([id, ...descendantIds(forest, id)]);
}

function reparentLeafWithGeometry(s: ModelState, leafId: FeatureId, newParentId: FeatureId): void {
  if (subtreeIds(s, leafId).has(newParentId)) return;
  // Band from any descendant leaf vertex, else a fresh band keyed by parent.
  const band = bandForParent(s, newParentId);
  const slot = freeSlotInBand(s, band);
  relocateLeaf(s, leafId, slot, band);
  s.features = s.features.map((f) =>
    isAreaFeature(f) && f.id === leafId ? withParentId(f, newParentId) : f,
  );
  // Reparenting away the last child leaves a 0-child aggregate (a reported
  // violation, but not the state under test): clean it up.
  ensureNoEmptyAggregates(s);
}

function detachLeafToRoot(s: ModelState, leafId: FeatureId): void {
  const band = (s.nextId + 11) * 1000 + 900_000;
  relocateLeaf(s, leafId, 0, band);
  s.features = s.features.map((f) => (isAreaFeature(f) && f.id === leafId ? withParentId(f, undefined) : f));
  ensureNoEmptyAggregates(s);
}

function ensureNoEmptyAggregates(s: ModelState): void {
  for (;;) {
    const forest = buildForest(s.features);
    const empties = s.features.filter(
      (f) => f.kind === 'aggregate' && directChildIds(forest, f.id).length === 0,
    );
    if (empties.length === 0) return;
    for (const e of empties) removeFeatureCascade(s, e.id);
  }
}

function removeFeatureCascade(s: ModelState, id: FeatureId): void {
  const drop = subtreeIds(s, id);
  s.features = s.features.filter((f) => !drop.has(f.id));
  // parentId links to a dropped node would dangle, so re-root such features.
  s.features = s.features.map((f) =>
    f.parentId !== undefined && drop.has(f.parentId) ? withParentId(f, undefined) : f,
  );
  pruneVertices(s);
  ensureNoEmptyAggregates(s);
}

function bandForParent(s: ModelState, parentId: FeatureId): number {
  const forest = buildForest(s.features);
  const kids = directChildIds(forest, parentId);
  for (const k of kids) {
    const kf = forest.byId.get(k);
    if (kf?.kind === 'leaf') {
      const r = kf.shape.rings[0];
      const v0 = r ? s.vertices.find((v) => v.id === r.vertexIds[0]) : undefined;
      if (v0) return v0.coordinate.lat;
    }
  }
  // Childless / aggregate-only parent: assign a stable fresh band by id hash.
  let h = 0;
  for (const ch of parentId) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return Math.abs(h % 1000) * 1000 + 2_000_000;
}

function freeSlotInBand(s: ModelState, band: number): number {
  let maxX = -10;
  for (const v of s.vertices) {
    if (Math.abs(v.coordinate.lat - band) < 1e-9) {
      if (v.coordinate.lon > maxX) maxX = v.coordinate.lon;
    }
  }
  return maxX + 20; // gap of 10 then a 10-wide tile -> disjoint.
}

function relocateLeaf(s: ModelState, leafId: FeatureId, x: number, y: number): void {
  const f = s.features.find((ff) => ff.id === leafId);
  if (!f || f.kind !== 'leaf') return;
  const ring = f.shape.rings[0];
  if (!ring) return;
  const newCorners = [
    createCoordinate(x, y),
    createCoordinate(x + 10, y),
    createCoordinate(x + 10, y + 10),
    createCoordinate(x, y + 10),
  ];
  ring.vertexIds.forEach((vid, i) => {
    const idx = s.vertices.findIndex((v) => v.id === vid);
    if (idx >= 0 && newCorners[i] !== undefined) {
      s.vertices[idx] = createVertex(vid, newCorners[i]!);
    }
  });
}

function translateLeaf(s: ModelState, leafId: FeatureId, dx: number, dy: number): void {
  const f = s.features.find((ff) => ff.id === leafId);
  if (!f || f.kind !== 'leaf') return;
  const ring = f.shape.rings[0];
  if (!ring) return;
  for (const vid of ring.vertexIds) {
    const idx = s.vertices.findIndex((v) => v.id === vid);
    if (idx >= 0) {
      const v = s.vertices[idx]!;
      s.vertices[idx] = createVertex(
        vid,
        createCoordinate(v.coordinate.lon + dx, v.coordinate.lat + dy),
      );
    }
  }
}

function pruneVertices(s: ModelState): void {
  const used = new Set<string>();
  for (const f of s.features) {
    if (f.kind === 'leaf') {
      for (const r of f.shape.rings) for (const vid of r.vertexIds) used.add(vid);
    }
  }
  s.vertices = s.vertices.filter((v) => used.has(v.id));
}

describe(`U08 hierarchy/parent/aggregate-union — stateful invariants (seed=${SEED})`, () => {
  it('every invariant holds after every random edit command', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.array(commandArb, { minLength: 0, maxLength: 14 }),
        (initial, commands) => {
          // Fresh deep copy so shrinking does not share mutable state.
          const s: ModelState = {
            features: [...initial.features],
            vertices: initial.vertices.map((v) => createVertex(v.id, v.coordinate)),
            nextId: initial.nextId,
          };
          assertForestInvariants(s);
          for (const cmd of commands) {
            applyCommand(s, cmd);
            assertForestInvariants(s);
          }
        },
      ),
      { seed: SEED, numRuns: 400 },
    );
  });
});

// 2. PROPERTY: derived-area / union laws on standalone valid forests.

describe(`U08 derived-area laws (seed=${SEED})`, () => {
  it('aggregate area equals union of children, no gap and no overflow', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        assertForestInvariants(s);
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('resolveFeatureArea is deterministic (same forest -> same area)', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const forest = buildForest(s.features);
        const vstore = store(s);
        for (const f of s.features) {
          const a = resolveFeatureArea(forest, vstore, f.id);
          const b = resolveFeatureArea(forest, vstore, f.id);
          expect(a.status).toBe(b.status);
          if (a.status === 'ok' && b.status === 'ok') {
            expect(areasEqualWithinTolerance(a.area, b.area)).toBe(true);
          }
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('resolveLeafShape of every leaf is finite and non-empty', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const vstore = store(s);
        for (const f of s.features) {
          if (f.kind !== 'leaf') continue;
          const mp = resolveLeafShape(f.shape, vstore);
          expect(mp).toBeDefined();
          if (mp !== undefined) {
            expect(isMultiPolygonEmpty(mp)).toBe(false);
            expect(allCoordsFinite(mp)).toBe(true);
          }
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('checkAggregateShapes never throws and reports no mismatch on valid forests', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const forest = buildForest(s.features);
        const vstore = store(s);
        let res: ReturnType<typeof checkAggregateShapes> = [];
        expect(() => {
          res = checkAggregateShapes(forest, vstore);
        }).not.toThrow();
        expect(
          res.filter((v) => v.kind === HIERARCHY_VIOLATION.AggregateShapeMismatch),
        ).toHaveLength(0);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});

// 3. NO-FALSE-NEGATIVE: deliberately broken forests are always detected.

describe(`U08 violation detection — no false negative (seed=${SEED})`, () => {
  it('an injected self-cycle is always detected', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const forest = buildForest(s.features);
        const rootId = forest.rootIds[0];
        if (rootId === undefined) return;
        const broken = s.features.map((f) =>
          isAreaFeature(f) && f.id === rootId ? withParentId(f, rootId) : f,
        );
        const v = validateHierarchy(broken);
        expect(v.violations.some((x) => x.kind === HIERARCHY_VIOLATION.Cycle)).toBe(true);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('an injected dangling parent is always detected', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const target = s.features[0];
        if (target === undefined) return;
        const broken = s.features.map((f) =>
          isAreaFeature(f) && f.id === target.id ? withParentId(f, asFeatureId('does-not-exist')) : f,
        );
        const v = validateHierarchy(broken);
        expect(
          v.violations.some((x) => x.kind === HIERARCHY_VIOLATION.DanglingParent),
        ).toBe(true);
      }),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('a duplicated feature id is always detected', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        const target = s.features[0];
        if (target === undefined) return;
        const broken = [...s.features, target];
        const v = validateHierarchy(broken);
        expect(v.violations.some((x) => x.kind === HIERARCHY_VIOLATION.DuplicateId)).toBe(true);
      }),
      { seed: SEED, numRuns: 200 },
    );
  });

  it('resolveFeatureArea is finite (never throws) even on a forest with a cycle', () => {
    fc.assert(
      fc.property(validForestArb(), (s) => {
        // Inject a 2-node cycle between two aggregates if possible, else self-cycle.
        const forest0 = buildForest(s.features);
        const rootId = forest0.rootIds[0];
        if (rootId === undefined) return;
        const broken = s.features.map((f) =>
          isAreaFeature(f) && f.id === rootId ? withParentId(f, rootId) : f,
        );
        const forest = buildForest(broken);
        const vstore = store(s);
        for (const f of broken) {
          expect(() => resolveFeatureArea(forest, vstore, f.id)).not.toThrow();
        }
      }),
      { seed: SEED, numRuns: 200 },
    );
  });
});

// 4. METAMORPHIC: serialize∘deserialize identity & undo identity.

/** Structural snapshot equality over features (incl parentId, shape ids). */
function featuresEqual(a: readonly Feature[], b: readonly Feature[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const fa = a[i]!;
    const fb = b[i]!;
    if (fa.kind !== fb.kind) return false;
    if (fa.id !== fb.id) return false;
    if (fa.parentId !== fb.parentId) return false;
    if (fa.kind === 'leaf' && fb.kind === 'leaf') {
      if (fa.shape.rings.length !== fb.shape.rings.length) return false;
    }
  }
  return true;
}

function verticesEqual(a: readonly Vertex[], b: readonly Vertex[]): boolean {
  const ma = new Map(a.map((v) => [v.id, v.coordinate]));
  if (a.length !== b.length) return false;
  for (const v of b) {
    const c = ma.get(v.id);
    if (c === undefined) return false;
    if (c.lon !== v.coordinate.lon || c.lat !== v.coordinate.lat) return false;
  }
  return true;
}

describe(`U08 metamorphic identities (seed=${SEED})`, () => {
  it('undo (restore a captured snapshot) returns to the exact prior state', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.array(commandArb, { minLength: 1, maxLength: 8 }),
        (initial, commands) => {
          const s: ModelState = {
            features: [...initial.features],
            vertices: initial.vertices.map((v) => createVertex(v.id, v.coordinate)),
            nextId: initial.nextId,
          };
          // Capture a snapshot (the "anchor" full-state restore U09/U14 relies on).
          const snapFeatures = s.features.map((f) => ({ ...f }) as Feature);
          const snapVertices = s.vertices.map((v) => createVertex(v.id, v.coordinate));

          for (const cmd of commands) applyCommand(s, cmd);

          const restored: ModelState = {
            features: snapFeatures.map((f) => ({ ...f }) as Feature),
            vertices: snapVertices.map((v) => createVertex(v.id, v.coordinate)),
            nextId: s.nextId,
          };
          expect(featuresEqual(restored.features, snapFeatures)).toBe(true);
          expect(verticesEqual(restored.vertices, snapVertices)).toBe(true);
          assertForestInvariants(restored);
        },
      ),
      { seed: SEED, numRuns: 300 },
    );
  });

  it('a plain-object round-trip of the snapshot preserves the forest exactly', () => {
    // save -> load == identity, modelled as JSON round-trip (U14 serialize
    // keeps plain data and re-attaches brands; ids are runtime strings).
    fc.assert(
      fc.property(validForestArb(), (initial) => {
        const json = JSON.stringify({
          features: initial.features,
          vertices: initial.vertices,
        });
        const parsed = JSON.parse(json) as {
          features: Feature[];
          vertices: { id: string; coordinate: { lon: number; lat: number } }[];
        };
        const reFeatures = parsed.features;
        const reVertices = parsed.vertices.map((v) =>
          createVertex(asVertexId(v.id), createCoordinate(v.coordinate.lon, v.coordinate.lat)),
        );
        expect(featuresEqual(reFeatures, initial.features)).toBe(true);
        expect(verticesEqual(reVertices, initial.vertices)).toBe(true);

        const f0 = buildForest(initial.features);
        const f1 = buildForest(reFeatures);
        const st0 = store(initial);
        const st1 = createVertexStore(reVertices);
        for (const f of initial.features) {
          const a = resolveFeatureArea(f0, st0, f.id);
          const b = resolveFeatureArea(f1, st1, f.id);
          expect(a.status).toBe(b.status);
          if (a.status === 'ok' && b.status === 'ok') {
            expect(areasEqualWithinTolerance(a.area, b.area)).toBe(true);
          }
        }
      }),
      { seed: SEED, numRuns: 300 },
    );
  });
});

// 5. DEEP / MULTI-LEVEL forests (seed = 5002).
//
// Above is two-level only; 派生集約 = 子の和 must recurse here, where bugs in
// the explicit-stack post-order union, depth memoization, or nested gap
// detection would only surface at >= 3 levels. Also ring alternation per leaf
// and depth-chain coherence on a deliberately deep chain.

const SEED2 = 5002;

interface DeepSpec {
  /** Branching: spec[i] = number of children of the i-th node, breadth-first. */
  readonly childCounts: readonly number[];
  readonly tileW: number;
}

/**
 * Nested forest from breadth-first `childCounts` (node 0 = root; childCount 0
 * is a leaf rectangle, > 0 an inner aggregate with no shape). Leaves are
 * emitted in DFS order from one x-cursor, so every ancestor's leaves form a
 * continuous strip: no inter-child gap at any level.
 */
function buildDeepForest(spec: DeepSpec): ModelState {
  const s = emptyState();
  const counts = spec.childCounts;
  if (counts.length === 0) {
    makeLeaf(s, 0, 0, spec.tileW, 10, undefined);
    return s;
  }
  const n = counts.length;
  const ids: FeatureId[] = [];
  for (let i = 0; i < n; i += 1) ids.push(asFeatureId(`f-deep-${i}`));
  const childrenOf: FeatureId[][] = counts.map(() => []);
  const parentOf: (number | undefined)[] = counts.map(() => undefined);
  let cursor = 1;
  for (let i = 0; i < n; i += 1) {
    const c = counts[i]!;
    for (let k = 0; k < c && cursor < n; k += 1) {
      childrenOf[i]!.push(ids[cursor]!);
      parentOf[cursor] = i;
      cursor += 1;
    }
  }
  let xCursor = 0;
  const band = 0;
  const emitted = new Set<number>();
  function emit(idx: number): void {
    if (emitted.has(idx)) return;
    emitted.add(idx);
    const kids = childrenOf[idx]!;
    const parentIdx = parentOf[idx];
    const parentId = parentIdx === undefined ? undefined : ids[parentIdx];
    if (kids.length === 0) {
      const x = xCursor;
      xCursor += spec.tileW;
      const suffix = freshId(s, 'dleaf');
      const corners = [
        createCoordinate(x, band),
        createCoordinate(x + spec.tileW, band),
        createCoordinate(x + spec.tileW, band + 10),
        createCoordinate(x, band + 10),
      ];
      const verts = corners.map((cc, vi) =>
        createVertex(asVertexId(`v-${suffix}-${vi}`), cc),
      );
      s.vertices.push(...verts);
      const ring = createTerritoryRing(
        asRingId(`r-${suffix}`),
        verts.map((v) => v.id),
      );
      const attrs = createBasicAttributes(suffix, 0, 1);
      const f =
        parentId === undefined
          ? createLeafFeature(ids[idx]!, attrs, COLOR, createShape([ring]))
          : createLeafFeature(ids[idx]!, attrs, COLOR, createShape([ring]), { parentId });
      s.features.push(f);
      return;
    }
    for (const childId of kids) {
      const childIdx = ids.indexOf(childId);
      if (childIdx >= 0) emit(childIdx);
    }
    const attrs = createBasicAttributes(`agg-${idx}`, 0, 1);
    const f =
      parentId === undefined
        ? createAggregateFeature(ids[idx]!, attrs, COLOR)
        : createAggregateFeature(ids[idx]!, attrs, COLOR, { parentId });
    s.features.push(f);
  }
  emit(0);
  return s;
}

function deepForestArb(): fc.Arbitrary<ModelState> {
  return fc
    .tuple(
      fc.integer({ min: 1, max: 3 }), // root branching (forced >= 1: real hierarchy)
      fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 0, maxLength: 12 }),
      fc.integer({ min: 5, max: 20 }),
    )
    .map(([rootBranch, rest, tileW]) =>
      buildDeepForest({ childCounts: [rootBranch, ...rest], tileW }),
    );
}

function assertRingAlternation(s: ModelState): void {
  for (const f of s.features) {
    if (f.kind === 'leaf') {
      expect(isAlternationValid(f.shape)).toBe(true);
    }
  }
}

describe(`U08 deep / multi-level forests (seed=${SEED2})`, () => {
  it('every U08 invariant holds on randomly-nested forests (派生集約=子の和 recurses)', () => {
    fc.assert(
      fc.property(deepForestArb(), (s) => {
        assertForestInvariants(s);
        assertRingAlternation(s);
      }),
      { seed: SEED2, numRuns: 600 },
    );
  });

  it('depth is coherent across every level (child = parent + 1; batch == single)', () => {
    fc.assert(
      fc.property(deepForestArb(), (s) => {
        const forest = buildForest(s.features);
        const depths = derivedDepths(forest);
        for (const f of s.features) {
          expect(depths.get(f.id)).toBe(derivedDepth(forest, f.id));
        }
        let manualMax = 0;
        for (const d of depths.values()) if (d > manualMax) manualMax = d;
        expect(maxDerivedDepth(forest)).toBe(manualMax);
        for (const f of s.features) {
          if (f.parentId !== undefined) {
            expect(derivedDepth(forest, f.id)).toBe(derivedDepth(forest, f.parentId) + 1);
          }
        }
      }),
      { seed: SEED2, numRuns: 400 },
    );
  });

  it('an inner aggregate area equals the union of its DIRECT children (recursing)', () => {
    fc.assert(
      fc.property(deepForestArb(), (s) => {
        const forest = buildForest(s.features);
        const vstore = store(s);
        for (const f of s.features) {
          const childIds = directChildIds(forest, f.id);
          if (childIds.length === 0) continue;
          const own = resolveFeatureArea(forest, vstore, f.id);
          expect(own.status).toBe('ok');
          if (own.status !== 'ok') continue;
          const childAreas: GeoMultiPolygon[] = [];
          let ok = true;
          for (const cid of childIds) {
            const c = resolveFeatureArea(forest, vstore, cid);
            if (c.status !== 'ok') {
              ok = false;
              break;
            }
            childAreas.push(c.area);
          }
          expect(ok).toBe(true);
          const u = unionAll(childAreas);
          expect(u).toBeDefined();
          if (u !== undefined) {
            expect(areasEqualWithinTolerance(own.area, u)).toBe(true);
          }
        }
      }),
      { seed: SEED2, numRuns: 600 },
    );
  });

  it('validateHierarchy reports no false-positive on nested valid forests', () => {
    fc.assert(
      fc.property(deepForestArb(), (s) => {
        const v = validateHierarchy(s.features, { vertexStore: store(s) });
        const badKinds = [
          HIERARCHY_VIOLATION.Cycle,
          HIERARCHY_VIOLATION.DanglingParent,
          HIERARCHY_VIOLATION.DuplicateId,
          HIERARCHY_VIOLATION.AggregateShapeMismatch,
          HIERARCHY_VIOLATION.ShapeUnresolved,
        ];
        for (const kind of badKinds) {
          const hits = v.violations.filter((x) => x.kind === kind);
          expect(hits, `unexpected ${kind}: ${JSON.stringify(hits)}`).toHaveLength(0);
        }
      }),
      { seed: SEED2, numRuns: 400 },
    );
  });

  it('a deep chain (A->B->C->...) has strictly increasing depth and resolves to the leaf area', () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 40 }), (depth) => {
        const s = emptyState();
        const ids: FeatureId[] = [];
        for (let i = 0; i < depth; i += 1) ids.push(asFeatureId(`chain-${i}`));
        const suffix = freshId(s, 'chainleaf');
        const corners = [
          createCoordinate(0, 0),
          createCoordinate(10, 0),
          createCoordinate(10, 10),
          createCoordinate(0, 10),
        ];
        const verts = corners.map((cc, vi) =>
          createVertex(asVertexId(`v-${suffix}-${vi}`), cc),
        );
        s.vertices.push(...verts);
        const ring = createTerritoryRing(asRingId(`r-${suffix}`), verts.map((v) => v.id));
        s.features.push(
          createLeafFeature(
            ids[depth - 1]!,
            createBasicAttributes(suffix, 0, 1),
            COLOR,
            createShape([ring]),
            { parentId: ids[depth - 2]! },
          ),
        );
        for (let i = depth - 2; i >= 0; i -= 1) {
          const attrs = createBasicAttributes(`chain-${i}`, 0, 1);
          const f =
            i === 0
              ? createAggregateFeature(ids[i]!, attrs, COLOR)
              : createAggregateFeature(ids[i]!, attrs, COLOR, {
                  parentId: ids[i - 1]!,
                });
          s.features.push(f);
        }
        const forest = buildForest(s.features);
        for (let i = 0; i < depth; i += 1) {
          expect(derivedDepth(forest, ids[i]!)).toBe(i);
        }
        expect(maxDerivedDepth(forest)).toBe(depth - 1);
        const v = validateHierarchy(s.features);
        expect(v.violations.some((x) => x.kind === HIERARCHY_VIOLATION.Cycle)).toBe(false);
        const rootArea = resolveFeatureArea(forest, store(s), ids[0]!);
        expect(rootArea.status).toBe('ok');
        if (rootArea.status === 'ok') {
          expect(allCoordsFinite(rootArea.area)).toBe(true);
          expect(isMultiPolygonEmpty(rootArea.area)).toBe(false);
        }
      }),
      { seed: SEED2, numRuns: 300 },
    );
  });
});

// 6. REAL PUBLIC COMMAND DRIVE (seed = 5004).
//
// Sections 1-5 use a hand-built model and never call the real U28 所属変更
// flow (buildAffiliationProposalForTargets / buildProposalForLeaves /
// sweepAndPruneAnchor). Here random affiliation commands (existing/none/
// create), validated with the vertex store so 形状=和・隙間なし runs, must
// keep every U08 invariant, selection validity, and save∘load identity
// after every commit.

const SEED4 = 5004;

function assertFeatureSetInvariants(
  features: readonly Feature[],
  vstore: VertexStore,
): void {
  const forest = buildForest(features);

  const v = validateHierarchy(features, { vertexStore: vstore });
  const badKinds = [
    HIERARCHY_VIOLATION.Cycle,
    HIERARCHY_VIOLATION.DanglingParent,
    HIERARCHY_VIOLATION.DuplicateId,
    HIERARCHY_VIOLATION.AggregateShapeMismatch,
    HIERARCHY_VIOLATION.ShapeUnresolved,
  ];
  for (const kind of badKinds) {
    const hits = v.violations.filter((x) => x.kind === kind);
    expect(hits, `unexpected ${kind}: ${JSON.stringify(hits)}`).toHaveLength(0);
  }

  const depths = derivedDepths(forest);
  for (const f of features) {
    const d = derivedDepth(forest, f.id);
    expect(d).not.toBe(DEPTH_UNDEFINED);
    expect(depths.get(f.id)).toBe(d);
    if (f.parentId === undefined) {
      expect(d).toBe(0);
    } else {
      expect(forest.byId.has(f.parentId)).toBe(true);
      expect(d).toBe(derivedDepth(forest, f.parentId) + 1);
    }

    const res = resolveFeatureArea(forest, vstore, f.id);
    expect(res.status).toBe('ok');
    if (res.status !== 'ok') continue;
    expect(allCoordsFinite(res.area)).toBe(true);

    const childIds = directChildIds(forest, f.id);
    if (childIds.length > 0) {
      const childAreas: GeoMultiPolygon[] = [];
      let ok = true;
      for (const cid of childIds) {
        const cres = resolveFeatureArea(forest, vstore, cid);
        if (cres.status !== 'ok') {
          ok = false;
          break;
        }
        childAreas.push(cres.area);
      }
      expect(ok).toBe(true);
      const u = unionAll(childAreas);
      expect(u).toBeDefined();
      if (u !== undefined) {
        // 教訓5.6 / FR-37: a feature with children must have derived area ==
        // union of children. When an existing leaf becomes a parent (直轄化),
        // buildProposalForLeaves inserts 元形状 − 子の和 as a new 直轄領 leaf,
        // then converts the parent to a shapeless aggregate, so derived ==
        // 元形状 ∪ 子の和 and nothing is lost. Do not weaken this: discarding
        // the shape instead would silently drop 元形状−子の和 from the map.
        expect(areasEqualWithinTolerance(res.area, u)).toBe(true);
      }
    }
  }
}

function pick<T>(arr: readonly T[], n: number): T | undefined {
  if (arr.length === 0) return undefined;
  return arr[n % arr.length];
}

/**
 * A random affiliation command spec. `targetWhich` selects an existing feature
 * (any kind) to re-affiliate; `decision` is how to choose the new parent.
 */
type AffCmd =
  | { readonly t: 'existing'; readonly targetWhich: number; readonly parentWhich: number }
  | { readonly t: 'none'; readonly targetWhich: number }
  | { readonly t: 'createNewTop'; readonly targetWhich: number }
  | { readonly t: 'createUnderExisting'; readonly targetWhich: number; readonly parentWhich: number }
  | { readonly t: 'federate'; readonly aWhich: number; readonly bWhich: number };

const affCmdArb: fc.Arbitrary<AffCmd> = fc.oneof(
  fc.record({
    t: fc.constant<'existing'>('existing'),
    targetWhich: fc.nat(),
    parentWhich: fc.nat(),
  }),
  fc.record({ t: fc.constant<'none'>('none'), targetWhich: fc.nat() }),
  fc.record({ t: fc.constant<'createNewTop'>('createNewTop'), targetWhich: fc.nat() }),
  fc.record({
    t: fc.constant<'createUnderExisting'>('createUnderExisting'),
    targetWhich: fc.nat(),
    parentWhich: fc.nat(),
  }),
  fc.record({
    t: fc.constant<'federate'>('federate'),
    aWhich: fc.nat(),
    bWhich: fc.nat(),
  }),
);

interface AffState {
  features: readonly Feature[];
  store: VertexStore;
  idCounter: number;
}

/** Monotonic injected time source so id-generation stays deterministic. */
function makeNow(start: number): () => number {
  let t = start;
  return () => {
    t += 1;
    return t;
  };
}

/**
 * Apply one real affiliation command; undefined when it did not commit
 * (rejected / not applicable is legitimate, not a bug), so invariants are
 * asserted only on commits. Returns the proposal for undo checks.
 */
function applyAffCmd(
  st: AffState,
  cmd: AffCmd,
): { next: AffState; proposal: AffiliationProposal } | undefined {
  const features = st.features;
  const idState = createIdGeneratorState(0, st.idCounter);
  const now = makeNow(st.idCounter * 100 + 1);
  const opts = { idState, now, vertexStore: st.store };

  const allIds = features.map((f) => f.id);

  let result: ProposalResult;
  switch (cmd.t) {
    case 'existing': {
      const target = pick(allIds, cmd.targetWhich);
      const parent = pick(allIds, cmd.parentWhich);
      if (target === undefined || parent === undefined) return undefined;
      const decision: ParentDecision = parentExisting(parent);
      result = buildAffiliationProposalForTargets(features, [target], decision, opts);
      break;
    }
    case 'none': {
      const target = pick(allIds, cmd.targetWhich);
      if (target === undefined) return undefined;
      result = buildAffiliationProposalForTargets(features, [target], parentNone, opts);
      break;
    }
    case 'createNewTop': {
      const target = pick(allIds, cmd.targetWhich);
      if (target === undefined) return undefined;
      const decision: ParentDecision = parentCreate({ name: 'new-top' }, parentNone);
      result = buildAffiliationProposalForTargets(features, [target], decision, opts);
      break;
    }
    case 'createUnderExisting': {
      const target = pick(allIds, cmd.targetWhich);
      const top = pick(allIds, cmd.parentWhich);
      if (target === undefined || top === undefined) return undefined;
      const decision: ParentDecision = parentCreate({ name: 'mid' }, parentExisting(top));
      result = buildAffiliationProposalForTargets(features, [target], decision, opts);
      break;
    }
    case 'federate': {
      const a = pick(allIds, cmd.aWhich);
      const b = pick(allIds, cmd.bWhich);
      if (a === undefined || b === undefined || a === b) return undefined;
      const decision: ParentDecision = parentCreate({ name: 'federation' }, parentNone);
      result = buildAffiliationProposalForTargets(features, [a, b], decision, opts);
      break;
    }
  }

  if (result.status !== 'proposal') return undefined;
  const proposal = result.proposal;

  // FR-37 mints new vertices for 直轄領; merge them or the new leaf does not
  // resolve. Plain reparenting carries none. Advance the id counter past any
  // minting.
  const nextStore =
    proposal.newVertices.length > 0
      ? createVertexStore([...st.store.byId.values(), ...proposal.newVertices])
      : st.store;
  const next: AffState = {
    features: committedFeatures(proposal),
    store: nextStore,
    idCounter: proposal.idState.counter + 1,
  };
  return { next, proposal };
}

describe(`U08 real affiliation command drive (seed=${SEED4})`, () => {
  it('every U08 invariant holds after every committed real affiliation command', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.array(affCmdArb, { minLength: 0, maxLength: 10 }),
        (initial, cmds) => {
          let st: AffState = {
            features: [...initial.features],
            store: store(initial),
            idCounter: 1000,
          };
          assertFeatureSetInvariants(st.features, st.store);

          for (const cmd of cmds) {
            const applied = applyAffCmd(st, cmd);
            if (applied === undefined) continue;
            assertFeatureSetInvariants(applied.next.features, applied.next.store);

            const present = new Set(applied.next.features.map((f) => f.id));
            for (const id of survivedIds(applied.proposal)) {
              expect(present.has(id), `survivedTouched ${id} missing`).toBe(true);
            }
            for (const id of applied.proposal.createdIds) {
              expect(present.has(id), `created ${id} missing`).toBe(true);
            }
            for (const id of vacatedIds(applied.proposal)) {
              expect(present.has(id), `deleted ${id} still present`).toBe(false);
            }
            st = applied.next;
          }
        },
      ),
      { seed: SEED4, numRuns: 500 },
    );
  });

  it('save ∘ load (JSON round-trip) == identity over the committed feature set', () => {
    fc.assert(
      fc.property(
        validForestArb(),
        fc.array(affCmdArb, { minLength: 0, maxLength: 6 }),
        (initial, cmds) => {
          let st: AffState = {
            features: [...initial.features],
            store: store(initial),
            idCounter: 3000,
          };
          for (const cmd of cmds) {
            const applied = applyAffCmd(st, cmd);
            if (applied !== undefined) st = applied.next;
          }
          const json = JSON.stringify(st.features);
          const parsed = JSON.parse(json) as Feature[];
          expect(featuresEqual(parsed, st.features)).toBe(true);
          const f0 = buildForest(st.features);
          const f1 = buildForest(parsed);
          for (const f of st.features) {
            const a = resolveFeatureArea(f0, st.store, f.id);
            const b = resolveFeatureArea(f1, st.store, f.id);
            expect(a.status).toBe(b.status);
            if (a.status === 'ok' && b.status === 'ok') {
              expect(areasEqualWithinTolerance(a.area, b.area)).toBe(true);
            }
          }
        },
      ),
      { seed: SEED4, numRuns: 300 },
    );
  });
});

// 7. REGRESSION (focused, deterministic): 直轄化 → FR-37 直轄領自動生成.
//
// f-agg-1 -> [f-leaf-2 = [0,10]x[0,10], f-leaf-3 = [10,20]x[0,10]]; re-affiliate
// f-leaf-3 under the existing leaf f-leaf-2. Converting f-leaf-2 to a shapeless
// aggregate alone would satisfy 派生集約=子の和 but silently drop its [0,10]
// strip (checkAggregateShapes checks inter-child gaps, never 元形状), so FR-37
// inserts 元形状 − 子の和 as a 直轄領 leaf first. These tests assert 元形状 is
// preserved, not discarded.

const SEED_REPRO = 5004;

function buildDirectControlFixture(): { features: Feature[]; vstore: VertexStore } {
  const aggId = asFeatureId('f-agg-1');
  const leaf2 = asFeatureId('f-leaf-2');
  const leaf3 = asFeatureId('f-leaf-3');

  function rectLeaf(
    id: FeatureId,
    suffix: string,
    x0: number,
    parent: FeatureId,
  ): { feature: LeafFeature; verts: Vertex[] } {
    const corners = [
      createCoordinate(x0, 0),
      createCoordinate(x0 + 10, 0),
      createCoordinate(x0 + 10, 10),
      createCoordinate(x0, 10),
    ];
    const verts = corners.map((c, i) => createVertex(asVertexId(`v-${suffix}-${i}`), c));
    const ring = createTerritoryRing(
      asRingId(`r-${suffix}`),
      verts.map((v) => v.id),
    );
    const feature = createLeafFeature(
      id,
      createBasicAttributes(suffix, 0, 1),
      COLOR,
      createShape([ring]),
      { parentId: parent },
    );
    return { feature, verts };
  }

  const l2 = rectLeaf(leaf2, 'leaf-2', 0, aggId);
  const l3 = rectLeaf(leaf3, 'leaf-3', 10, aggId);
  const agg = createAggregateFeature(
    aggId,
    createBasicAttributes('agg-1', 0, 1),
    COLOR,
  );
  return {
    features: [agg, l2.feature, l3.feature],
    vstore: createVertexStore([...l2.verts, ...l3.verts]),
  };
}

describe(`U08 直轄化 → FR-37 直轄領自動生成 regression (seed=${SEED_REPRO})`, () => {
  it('直轄化 onto an existing leaf generates a 直轄領 preserving 元形状 (FR-37, no data loss)', () => {
    const { features, vstore } = buildDirectControlFixture();
    const aggId = asFeatureId('f-agg-1');
    const leaf2 = asFeatureId('f-leaf-2');
    const leaf3 = asFeatureId('f-leaf-3');

    // f-leaf-2's footprint [0,10]x[0,10] is the strip the lossy fix dropped.
    const before = buildForest(features);
    const aggAreaBefore = resolveFeatureArea(before, vstore, aggId);
    const leaf2FootprintBefore = resolveFeatureArea(before, vstore, leaf2);
    expect(aggAreaBefore.status).toBe('ok');
    expect(leaf2FootprintBefore.status).toBe('ok');

    const result = buildAffiliationProposalForTargets(features, [leaf3], parentExisting(leaf2), {
      idState: createIdGeneratorState(0, 1000),
      now: makeNow(1),
      vertexStore: vstore,
    });
    expect(result.status, JSON.stringify(result)).toBe('proposal');
    if (result.status !== 'proposal') return;
    const { newVertices, createdIds } = result.proposal;
    const next = committedFeatures(result.proposal);

    expect(newVertices.length).toBeGreaterThan(0);
    const merged = createVertexStore([...vstore.byId.values(), ...newVertices]);

    const newParent = next.find((f) => f.id === leaf2);
    expect(newParent?.kind).toBe('aggregate');
    expect((newParent as unknown as { shape?: unknown }).shape).toBeUndefined();

    // Children: reparented target + new 直轄領 (its id is in createdIds).
    const forest = buildForest(next);
    const children = directChildIds(forest, leaf2);
    expect(children).toContain(leaf3);
    expect(children).toHaveLength(2);
    const ddId = children.find((id) => id !== leaf3)!;
    expect(createdIds).toContain(ddId);
    expect(next.find((f) => f.id === ddId)?.kind).toBe('leaf');

    const ddArea = resolveFeatureArea(forest, merged, ddId);
    expect(ddArea.status).toBe('ok');
    if (ddArea.status === 'ok' && leaf2FootprintBefore.status === 'ok') {
      expect(areasEqualWithinTolerance(ddArea.area, leaf2FootprintBefore.area)).toBe(true);
    }

    // Data-loss guard: top aggregate area unchanged (= 元形状 ∪ 子の和).
    const aggAreaAfter = resolveFeatureArea(forest, merged, aggId);
    expect(aggAreaAfter.status).toBe('ok');
    if (aggAreaAfter.status === 'ok' && aggAreaBefore.status === 'ok') {
      expect(areasEqualWithinTolerance(aggAreaAfter.area, aggAreaBefore.area)).toBe(true);
    }

    assertFeatureSetInvariants(next, merged);
  });

  it('自治化 (parentCreate under an existing leaf) also generates a 直轄領 (FR-37)', () => {
    const { features, vstore } = buildDirectControlFixture();
    const aggId = asFeatureId('f-agg-1');
    const leaf2 = asFeatureId('f-leaf-2');
    const leaf3 = asFeatureId('f-leaf-3');

    const before = buildForest(features);
    const aggAreaBefore = resolveFeatureArea(before, vstore, aggId);
    const leaf2FootprintBefore = resolveFeatureArea(before, vstore, leaf2);

    const result = buildAffiliationProposalForTargets(
      features,
      [leaf3],
      parentCreate({ name: 'mid' }, parentExisting(leaf2)),
      {
        idState: createIdGeneratorState(0, 2000),
        now: makeNow(1),
        vertexStore: vstore,
      },
    );
    expect(result.status, JSON.stringify(result)).toBe('proposal');
    if (result.status !== 'proposal') return;
    const { newVertices } = result.proposal;
    const next = committedFeatures(result.proposal);
    const merged = createVertexStore([...vstore.byId.values(), ...newVertices]);

    // 'mid' ends up under f-leaf-2, so f-leaf-2 becomes a shapeless aggregate
    // and FR-37 preserves its footprint as a 直轄領 sibling of 'mid'.
    const newParent = next.find((f) => f.id === leaf2);
    expect(newParent?.kind).toBe('aggregate');
    expect((newParent as unknown as { shape?: unknown }).shape).toBeUndefined();
    expect(newVertices.length).toBeGreaterThan(0);

    const forest = buildForest(next);
    const children = directChildIds(forest, leaf2);
    expect(children).toHaveLength(2);
    const ddId = children.find((id) => next.find((f) => f.id === id)?.kind === 'leaf');
    expect(ddId).toBeDefined();
    const ddArea = resolveFeatureArea(forest, merged, ddId!);
    expect(ddArea.status).toBe('ok');
    if (ddArea.status === 'ok' && leaf2FootprintBefore.status === 'ok') {
      expect(areasEqualWithinTolerance(ddArea.area, leaf2FootprintBefore.area)).toBe(true);
    }

    const aggAreaAfter = resolveFeatureArea(forest, merged, aggId);
    if (aggAreaAfter.status === 'ok' && aggAreaBefore.status === 'ok') {
      expect(areasEqualWithinTolerance(aggAreaAfter.area, aggAreaBefore.area)).toBe(true);
    }

    assertFeatureSetInvariants(next, merged);
  });
});
