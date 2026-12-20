// U11 shared-vertex system tests: the reverse-index derivation, the zero-length-edge
// judgement, unshare, and the resharing-suppression predicates.
//
// 共有にする（吸着）・共有頂点の連動した移動・分割と合体での共有の引き継ぎは、編集の確定の側で
// 確かめる（`editing/apply-proposal.share-landing.test.ts`・`ui/shared-vertex-linkage.property.test.tsx`・
// `editing/apply-proposal.split-carry.test.ts` など）。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createCoordinate } from './coordinate';
import { createIdGeneratorState } from './id-generator';
import { asFeatureId, asVertexId } from './ids';
import { sharedVertexStateArb } from './shared-vertex.arbitraries';
import {
  buildReverseIndex,
  containerKey,
  createSharedVertexState,
  isResharingSuppressed,
  liftSuppressionIfMoved,
  referencesOf,
  RESULT_VIOLATION,
  SHARED_VERTEX_OUTCOME,
  shouldLiftSuppression,
  unshareReference,
  zeroLengthEdgeValidator,
  type ContainerEntry,
  type SharedVertexState,
  type ShapeContainer,
  type SuppressionEntry,
} from './shared-vertex';
import { createVertex, createVertexStore, getVertex } from './vertex';

// --- builders ---------------------------------------------------------------

const F = (n: string) => asFeatureId(n);
const V = (n: string) => asVertexId(n);

function ring(featureId: string, ringId: string): ShapeContainer {
  return { kind: 'ring', featureId: F(featureId), ringId };
}
function line(featureId: string): ShapeContainer {
  return { kind: 'line', featureId: F(featureId) };
}

function state(
  vertices: ReadonlyArray<readonly [string, number, number]>,
  containers: readonly ContainerEntry[],
): SharedVertexState {
  return createSharedVertexState(
    createVertexStore(vertices.map(([id, lon, lat]) => createVertex(V(id), createCoordinate(lon, lat)))),
    containers,
  );
}

// A baseline state: ring A (vA1,vA2,vA3), ring B (vB1,vB2,vB3), line L (vL1,vL2).
function baseline(): SharedVertexState {
  return state(
    [
      ['vA1', 0, 0],
      ['vA2', 10, 0],
      ['vA3', 5, 10],
      ['vB1', 20, 0],
      ['vB2', 30, 0],
      ['vB3', 25, 10],
      ['vL1', 0, 50],
      ['vL2', 10, 50],
    ],
    [
      { container: ring('A', 'r0'), vertexIds: [V('vA1'), V('vA2'), V('vA3')] },
      { container: ring('B', 'r0'), vertexIds: [V('vB1'), V('vB2'), V('vB3')] },
      { container: line('L'), vertexIds: [V('vL1'), V('vL2')] },
    ],
  );
}

// Ring A and ring B both cite vA2 (B's first corner sits on A's).
function sharedState(): SharedVertexState {
  return state(
    [
      ['vA1', 0, 0],
      ['vA2', 10, 0],
      ['vA3', 5, 10],
      ['vB2', 30, 0],
      ['vB3', 25, 10],
    ],
    [
      { container: ring('A', 'r0'), vertexIds: [V('vA1'), V('vA2'), V('vA3')] },
      { container: ring('B', 'r0'), vertexIds: [V('vA2'), V('vB2'), V('vB3')] },
    ],
  );
}

// ---------------------------------------------------------------------------
// The zero-length-edge judgement (FR-32).
// ---------------------------------------------------------------------------

describe('zeroLengthEdgeValidator (FR-32)', () => {
  it('flags adjacent same-id and coincident ids', () => {
    const coincident = state(
      [
        ['p', 0, 0],
        ['q', 0, 0], // coincident with p
        ['t', 5, 10],
      ],
      [{ container: ring('P', 'r0'), vertexIds: [V('p'), V('q'), V('t')] }],
    );
    const v = zeroLengthEdgeValidator(coincident);
    expect(v.some((x) => x.kind === RESULT_VIOLATION.ZeroLengthEdge)).toBe(true);
  });

  it('隣り合う頂点が同じ点の別の表記（経度 180 と -180）でも長さ 0 の辺と言う', () => {
    // 読み込んだ記録は経度 180 をそのまま持ち、動かした頂点の体は -180 に畳む（開発ガイド §5.107）。
    const acrossSeam = state(
      [
        ['p', 180, 0],
        ['q', -180, 0],
        ['t', 170, 10],
      ],
      [{ container: ring('P', 'r0'), vertexIds: [V('p'), V('q'), V('t')] }],
    );
    expect(zeroLengthEdgeValidator(acrossSeam).map((x) => x.kind)).toEqual([RESULT_VIOLATION.ZeroLengthEdge]);
    // 目盛りに揃えると 180 になる経度（179.99999996）と -180 も同じ点。
    const snapsOntoSeam = state(
      [
        ['p', 179.99999996, 0],
        ['q', -180, 0],
        ['t', 170, 10],
      ],
      [{ container: ring('P', 'r0'), vertexIds: [V('p'), V('q'), V('t')] }],
    );
    expect(zeroLengthEdgeValidator(snapsOntoSeam).map((x) => x.kind)).toEqual([RESULT_VIOLATION.ZeroLengthEdge]);
  });

  it('継ぎ目の両側の別の点（緯度が違う・経度が 1 目盛り違う）を長さ 0 の辺と言わない', () => {
    const distinct = state(
      [
        ['p', 180, 0],
        ['q', -180, 1],
        ['r', -179.9999999, 1],
        ['t', 170, 10],
      ],
      [{ container: ring('P', 'r0'), vertexIds: [V('p'), V('q'), V('r'), V('t')] }],
    );
    expect(zeroLengthEdgeValidator(distinct)).toEqual([]);
  });

  it('a ring that, after sharing, cites two coincident ids next to each other is caught', () => {
    // Ring R's u was shared onto ring P's q; R's next vertex w sits on the same point.
    const merged = state(
      [
        ['p', 0, 0],
        ['q', 10, 0],
        ['t', 5, 10],
        ['w', 10, 0], // coincident with q
        ['x', 7, 9],
      ],
      [
        { container: ring('P', 'r0'), vertexIds: [V('p'), V('q'), V('t')] },
        { container: ring('R', 'r0'), vertexIds: [V('q'), V('w'), V('x')] },
      ],
    );
    expect(zeroLengthEdgeValidator(merged).map((x) => x.kind)).toEqual([RESULT_VIOLATION.ZeroLengthEdge]);
  });

  it('線情報でも、隣り合う頂点が同じ点なら長さ 0 の辺と言う（線は閉じていないので、両端は隣でない）', () => {
    const collapsed = state(
      [
        ['l0', 10, 0],
        ['l1', 10, 0],
        ['l2', 20, 0],
      ],
      [{ container: line('L'), vertexIds: [V('l0'), V('l1'), V('l2')] }],
    );
    expect(zeroLengthEdgeValidator(collapsed).map((x) => x.kind)).toEqual([RESULT_VIOLATION.ZeroLengthEdge]);
    const endsMeet = state(
      [
        ['l0', 0, 0],
        ['l1', 10, 0],
        ['l2', 0, 0],
      ],
      [{ container: line('L'), vertexIds: [V('l0'), V('l1'), V('l2')] }],
    );
    expect(zeroLengthEdgeValidator(endsMeet)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Unshare + suppression (FR-33).
// ---------------------------------------------------------------------------

describe('unshare (FR-33 §4.6)', () => {
  it('splits one reference into a fresh same-coordinate vertex; others keep original', () => {
    const s = sharedState();
    const refB = referencesOf(s, V('vA2')).find(
      (x) => x.container.kind === 'ring' && x.container.featureId === F('B'),
    );
    expect(refB).toBeDefined();
    if (refB === undefined) return;

    const ur = unshareReference(s, V('vA2'), refB, createIdGeneratorState(), () => 1);
    expect(ur.result.status).toBe(SHARED_VERTEX_OUTCOME.Applied);
    if (ur.result.status !== SHARED_VERTEX_OUTCOME.Applied) return;
    const newId = ur.newVertexId;
    expect(newId).toBeDefined();
    if (newId === undefined) return;

    // New vertex has the same coordinate as the original.
    expect(getVertex(ur.result.state.vertices, newId)?.coordinate).toEqual(
      getVertex(s.vertices, V('vA2'))?.coordinate,
    );
    // Ring A still cites vA2; it now has only 1 reference => no longer shared.
    expect(referencesOf(ur.result.state, V('vA2')).length).toBe(1);
    // Ring B cites the new id.
    expect(referencesOf(ur.result.state, newId).length).toBe(1);
  });

  it('records the created vertex id in the change set', () => {
    const s = sharedState();
    const refB = referencesOf(s, V('vA2')).find(
      (x) => x.container.kind === 'ring' && x.container.featureId === F('B'),
    );
    if (refB === undefined) throw new Error('no ref');
    const ur = unshareReference(s, V('vA2'), refB, createIdGeneratorState(), () => 1);
    if (ur.result.status !== SHARED_VERTEX_OUTCOME.Applied) throw new Error('apply');
    expect(ur.newVertexId).toBeDefined();
    expect([...ur.result.change.createdVertexIds]).toEqual([ur.newVertexId]);
  });
});

describe('auto-resharing suppression (FR-33 §4.6.3)', () => {
  const entries: SuppressionEntry[] = [{ vertexId: V('vA2'), suppressed: true }];

  it('reports a vertex as suppressed right after unshare', () => {
    expect(isResharingSuppressed(entries, V('vA2'))).toBe(true);
    expect(isResharingSuppressed(entries, V('vA1'))).toBe(false);
  });

  it('lifts suppression once moved beyond the snap distance', () => {
    expect(shouldLiftSuppression(60, 50)).toBe(true);
    expect(shouldLiftSuppression(40, 50)).toBe(false);
    const lifted = liftSuppressionIfMoved(entries, V('vA2'), 60, 50);
    expect(isResharingSuppressed(lifted, V('vA2'))).toBe(false);
    const kept = liftSuppressionIfMoved(entries, V('vA2'), 40, 50);
    expect(isResharingSuppressed(kept, V('vA2'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The reverse index (技術方針 R6).
// ---------------------------------------------------------------------------

describe('reverse index', () => {
  it('property: the reverse index is consistent with referencesOf', () => {
    fc.assert(
      fc.property(sharedVertexStateArb, (s) => {
        const index = buildReverseIndex(s);
        for (const [vid, refs] of index) {
          expect(referencesOf(s, vid)).toHaveLength(refs.length);
          for (const ref of refs) {
            expect(s.containers.get(containerKey(ref.container))?.vertexIds[ref.position]).toBe(vid);
          }
        }
      }),
    );
  });

  // バグハント3 回帰: referencesOf(state, vid) rebuilt buildReverseIndex() from scratch on
  // every call. With a supplied index it must not scan the containers at all.
  it('referencesOf with a supplied index does not scan the containers', () => {
    const base = baseline();
    const index = buildReverseIndex(base);
    let scans = 0;
    const real = base.containers;
    const proxy = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === 'values') {
          return () => {
            scans += 1;
            return target.values();
          };
        }
        const v = Reflect.get(target, prop, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const s: SharedVertexState = { vertices: base.vertices, containers: proxy as typeof real };
    for (const id of ['vA1', 'vA2', 'vA3', 'vB1', 'vB2', 'vB3']) {
      referencesOf(s, V(id), index);
    }
    expect(scans).toBe(0);
    // Equivalence with the unindexed path.
    expect(referencesOf(base, V('vA2'), index)).toEqual(referencesOf(base, V('vA2')));
  });
});
