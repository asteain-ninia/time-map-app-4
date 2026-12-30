// REGRESSION (bug-hunt 2): hierarchy/resolve-shape.ts × spatial/overlap.ts —
// a dangling parentRingId hole must NOT be silently dropped into a phantom solid
// that drives a false-positive terminal-exclusion / anchor-spatial-overlap.
//
// resolveLeafShape returns undefined (unresolvable, same contract as a missing vertex)
// when any hole's parent is not an existing territory ring, so no consumer treats the
// hole-less solid as real area. The ring-hierarchy defect itself is surfaced separately
// by U07 / RingHierarchyInvalid.
//
// Permanent asset; must NOT be relaxed to paint over a real defect.

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature } from '../feature';
import { buildForest } from '../hierarchy/forest';
import { resolveLeafShape } from '../hierarchy/resolve-shape';
import { asFeatureId, asRingId } from '../ids';
import { squareVertices } from '../persistence/fixtures';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertexStore } from '../vertex';
import { detectTerminalOverlaps } from './overlap';
import { extractTerminalShapes } from './terminals';

const ATTRS = createBasicAttributes('n', 0, 100);
const COLOR = createColorInfo(true, '#fff', '#0ff', '#000');

describe('resolveLeafShape refuses a dangling-parent hole (bug-hunt 2 regression)', () => {
  it('returns undefined when a hole parentRingId names no existing territory ring', () => {
    const outer = squareVertices('A-out', 0, 0, 30);
    const hole = squareVertices('A-hole', 5, 5, 20);
    const store = createVertexStore([...outer, ...hole]);

    const outerRing = createTerritoryRing(
      asRingId('A-rt'),
      outer.map((v) => v.id),
    );
    // parentRingId points at a ring id absent from the shape (dangling).
    const danglingHole = createHoleRing(
      asRingId('A-rh'),
      hole.map((v) => v.id),
      asRingId('A-MISSING'),
    );
    const shape = createShape([outerRing, danglingHole]);

    // 穴を黙って落として塗りつぶした形を返さず、頂点が欠けたときと同じく解決できないとする。
    expect(resolveLeafShape(shape, store)).toBeUndefined();
  });

  it('returns undefined when a hole parent exists but is itself a hole (alternation broken)', () => {
    const outer = squareVertices('B-out', 0, 0, 40);
    const hole1 = squareVertices('B-h1', 5, 5, 30);
    const hole2 = squareVertices('B-h2', 8, 8, 10);
    const store = createVertexStore([...outer, ...hole1, ...hole2]);

    const outerRing = createTerritoryRing(
      asRingId('B-rt'),
      outer.map((v) => v.id),
    );
    const holeRing1 = createHoleRing(
      asRingId('B-rh1'),
      hole1.map((v) => v.id),
      asRingId('B-rt'),
    );
    // A hole whose parent is ANOTHER hole: no territory ring carries this id, so
    // the bucket would never be consumed → phantom-solid risk. Must be refused.
    const holeRing2 = createHoleRing(
      asRingId('B-rh2'),
      hole2.map((v) => v.id),
      asRingId('B-rh1'),
    );
    const shape = createShape([outerRing, holeRing1, holeRing2]);

    expect(resolveLeafShape(shape, store)).toBeUndefined();
  });

  it('still resolves a VALID holed leaf (no over-rejection)', () => {
    const outer = squareVertices('C-out', 0, 0, 30);
    const hole = squareVertices('C-hole', 10, 10, 8);
    const store = createVertexStore([...outer, ...hole]);
    const outerRing = createTerritoryRing(
      asRingId('C-rt'),
      outer.map((v) => v.id),
    );
    const holeRing = createHoleRing(
      asRingId('C-rh'),
      hole.map((v) => v.id),
      asRingId('C-rt'),
    );
    const mp = resolveLeafShape(createShape([outerRing, holeRing]), store);
    expect(mp).toBeDefined();
    expect(mp).toHaveLength(1);
    expect(mp?.[0]).toHaveLength(2); // outer + hole, hole NOT dropped.
  });
});

describe('no phantom overlap from a dangling-hole leaf (bug-hunt 2 cross-subsystem)', () => {
  it('A with a dangling hole and B inside the hole region produce NO terminal overlap', () => {
    // A: a big square 0..30 with a hole 5..25 whose parentRingId is dangling.
    const aOuter = squareVertices('A-out', 0, 0, 30);
    const aHole = squareVertices('A-hole', 5, 5, 20);
    const aOuterRing = createTerritoryRing(
      asRingId('A-rt'),
      aOuter.map((v) => v.id),
    );
    const aDanglingHole = createHoleRing(
      asRingId('A-rh'),
      aHole.map((v) => v.id),
      asRingId('A-MISSING'), // dangling
    );
    const aFeature = createLeafFeature(
      asFeatureId('A'),
      ATTRS,
      COLOR,
      createShape([aOuterRing, aDanglingHole]),
    );

    // B: a small square 10..18 that sits ENTIRELY inside A's (intended) hole, so
    // with the hole honoured there is NO positive-area overlap — only the dropped
    // hole would make A solid there and fabricate one.
    const bVerts = squareVertices('B', 10, 10, 8);
    const bRing = createTerritoryRing(
      asRingId('B-rt'),
      bVerts.map((v) => v.id),
    );
    const bFeature = createLeafFeature(
      asFeatureId('B'),
      ATTRS,
      COLOR,
      createShape([bRing]),
    );

    const forest = buildForest([aFeature, bFeature]);
    const store = createVertexStore([...aOuter, ...aHole, ...bVerts]);

    const terminals = extractTerminalShapes(forest, store);
    // A is unresolvable (dangling hole) → not a terminal; B remains a terminal.
    const ids = new Set(terminals.map((t) => t.id));
    expect(ids.has(asFeatureId('A'))).toBe(false);
    expect(ids.has(asFeatureId('B'))).toBe(true);

    const pairs = detectTerminalOverlaps(terminals, { seamTurns: [0] });
    // No phantom terminal-exclusion / anchor-spatial-overlap between A and B.
    expect(pairs).toHaveLength(0);
  });
});
