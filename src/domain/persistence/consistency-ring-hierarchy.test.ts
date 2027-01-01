// 読み込みの検査は輪の入れ子の検査（validateRingHierarchy）を通し、形の schema は輪の id の重複を断る。
//
//   1. 穴の parentRingId がどの輪も指さないと、resolveLeafShape はその穴を黙って落とす。
//      checkConsistency が RingHierarchyInvalid として知らせ、修復で解けること。
//   2. 輪の id が重なると、輪の索引は後の 1 本だけになる。schema が構造の段階で断ること。
//
// 本物の不具合を通すためにこの検査を緩めない。

import { fcSeed } from '../../test-setup';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import {
  INCONSISTENCY,
  checkConsistency,
  repairOptionsFor,
  type DomainProject,
  type Inconsistency,
} from './index';
import { repairAndRecheck } from './fixtures-repair';
import { shapeSchema } from './schema';
import { CAL, singleAnchorHistory, squareVertices, projectOf } from './fixtures';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createLeafFeature } from '../feature';
import { asFeatureId, asRingId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createVertexStore } from '../vertex';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

function find(report: { inconsistencies: readonly Inconsistency[] }, kind: string) {
  return report.inconsistencies.find((i) => i.kind === kind);
}

/**
 * A leaf whose single hole ring's parentRingId references a ring id that does NOT
 * exist in the shape (orphan hole). Structurally this is a perfectly legal
 * persisted shape (a hole carries a parentRingId string); the alternation +
 * resolveLeafShape drop only manifest at runtime. The vertex store is complete so
 * the MissingVertexReference check does NOT fire — the ONLY thing that can catch
 * this is the ring-hierarchy check.
 */
function projectWithOrphanHole(): DomainProject {
  const outer = squareVertices('oh-outer', 0, 0, 30);
  const hole = squareVertices('oh-hole', 10, 10, 5);

  const outerRing = createTerritoryRing(
    asRingId('oh-r-outer'),
    outer.map((v) => v.id),
  );
  // parentRingId points at a ring id that is absent from the shape.
  const orphanHole = createHoleRing(
    asRingId('oh-r-hole'),
    hole.map((v) => v.id),
    asRingId('oh-r-NONEXISTENT'),
  );
  const feature = createLeafFeature(
    asFeatureId('oh-1'),
    createBasicAttributes('孤児穴国', 0, 100),
    COLOR,
    createShape([outerRing, orphanHole]),
  );
  const verts = createVertexStore([...outer, ...hole]);
  return projectOf([singleAnchorHistory('oh-1', [feature], verts)]);
}

describe('load-time consistency wires ring-hierarchy validation (bug-hunt regression)', () => {
  it('flags a leaf whose hole parentRingId names no existing ring', () => {
    const report = checkConsistency(projectWithOrphanHole(), CAL);
    const inc = find(report, INCONSISTENCY.RingHierarchyInvalid);
    expect(inc).toBeDefined();
    expect(inc!.featureIds).toContain('oh-1');
    expect(inc!.atTime).toBeDefined();
    // The sub-cause is the dangling parent ring reference.
    expect(inc!.detail).toBe('dangling-parent');
  });

  it('offers a repair that resolves it and re-validates clean', () => {
    const project = projectWithOrphanHole();
    const inc = find(checkConsistency(project, CAL), INCONSISTENCY.RingHierarchyInvalid)!;
    const options = repairOptionsFor(inc);
    expect(options.length).toBeGreaterThan(0);
    const applied = repairAndRecheck(project, inc, options[0]!.id, CAL);
    expect(applied.resolved).toBe(true);
    expect(applied.remaining.ok).toBe(true);
  });
});

describe('schema rejects duplicate ring ids (bug-hunt regression)', () => {
  it('rejects a shape with two rings sharing one id', () => {
    const dup = {
      rings: [
        { kind: 'territory', id: 'dup', vertexIds: ['a', 'b', 'c'] },
        { kind: 'territory', id: 'dup', vertexIds: ['d', 'e', 'f'] },
      ],
    };
    const parsed = shapeSchema.safeParse(dup);
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.some((i) => i.path.join('.') === 'rings.1.id')).toBe(true);
    }
  });

  it('property: any shape with a repeated ring id is rejected', () => {
    const ringIdArb = fc.constantFrom('r0', 'r1', 'r2', 'r3');
    fc.assert(
      fc.property(fc.array(ringIdArb, { minLength: 1, maxLength: 8 }), (ids) => {
        const shape = {
          rings: ids.map((id) => ({
            kind: 'territory' as const,
            id,
            vertexIds: ['a', 'b', 'c'],
          })),
        };
        const hasDup = new Set(ids).size !== ids.length;
        expect(shapeSchema.safeParse(shape).success).toBe(!hasDup);
      }),
      { seed: fcSeed(4242), numRuns: 300 },
    );
  });
});
