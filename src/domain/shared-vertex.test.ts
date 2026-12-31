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
  isZeroLengthVertexEdge,
  containerKey,
  createSharedVertexState,
  referencesOf,
  SHARED_VERTEX_OUTCOME,
  shouldLiftSuppression,
  unshareReference,
  type ContainerEntry,
  type SharedVertexState,
  type ShapeContainer,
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

describe('isZeroLengthVertexEdge (FR-32)', () => {
  const isZero = (a: readonly [number, number], b: readonly [number, number]): boolean =>
    isZeroLengthVertexEdge(state([['p', ...a], ['q', ...b]], []).vertices, V('p'), V('q'));

  it('同じ id と、同じ座標の別の id は長さ 0', () => {
    expect(isZero([0, 0], [0, 0])).toBe(true);
    expect(isZeroLengthVertexEdge(state([['p', 0, 0]], []).vertices, V('p'), V('p'))).toBe(true);
  });

  it('隣り合う頂点が同じ点の別の表記（経度 180 と -180）でも長さ 0 の辺と言う', () => {
    // 読み込んだ記録は経度 180 をそのまま持ち、動かした頂点の体は -180 に畳む（開発ガイド §5.107）。
    expect(isZero([180, 0], [-180, 0])).toBe(true);
    // 目盛りに揃えると 180 になる経度（179.99999996）と -180 も同じ点。
    expect(isZero([179.99999996, 0], [-180, 0])).toBe(true);
  });

  it('継ぎ目の両側の別の点（緯度が違う・経度が 1 目盛り違う）を長さ 0 の辺と言わない', () => {
    expect(isZero([180, 0], [-180, 1])).toBe(false);
    expect(isZero([-180, 1], [-179.9999999, 1])).toBe(false);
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

it('FR-33: 共有解除の抑制は吸着半径を厳密に越えてから解く', () => {
  expect(shouldLiftSuppression(40, 50)).toBe(false);
  expect(shouldLiftSuppression(50, 50)).toBe(false);
  expect(shouldLiftSuppression(60, 50)).toBe(true);
});

// ---------------------------------------------------------------------------
// The reverse index (技術方針 R6).
// ---------------------------------------------------------------------------

describe('reverse index', () => {
  it('B1310: 地物と輪の id に区切り文字があっても両輪を逆引きし、選んだ輪だけ共有解除する', () => {
    const a = { container: ring('a', 'b:c'), vertexIds: [V('x'), V('a1'), V('a2')] };
    const b = { container: ring('a:b', 'c'), vertexIds: [V('x'), V('b1'), V('b2')] };
    const l = { container: line('a:b:c'), vertexIds: [V('x'), V('l1')] };
    const coords = [['x', 0, 0], ['a1', -10, 0], ['a2', 0, 10], ['b1', 10, 0], ['b2', 0, -10], ['l1', 10, -10]] as const;
    for (const entries of [[a, b, l], [b, a, l]]) {
      const s = state(coords, entries);
      expect(s.containers.size).toBe(3);
      expect(referencesOf(s, V('x')).map((r) => r.container)).toEqual(entries.map((e) => e.container));
      for (const [selected, other] of [[a, b], [b, a]] as const) {
        const result = unshareReference(s, V('x'), { container: selected.container, position: 0 }, createIdGeneratorState(), () => 1);
        expect(result.result.status).toBe(SHARED_VERTEX_OUTCOME.Applied);
        if (result.result.status !== SHARED_VERTEX_OUTCOME.Applied) throw new Error('unshare rejected');
        expect(result.result.state.containers.get(containerKey(selected.container))?.vertexIds).toEqual([
          result.newVertexId, ...selected.vertexIds.slice(1),
        ]);
        expect(result.result.state.containers.get(containerKey(other.container))).toBe(other);
        expect(result.result.state.containers.get(containerKey(l.container))).toBe(l);
        expect(referencesOf(result.result.state, V('x')).map((r) => r.container)).toEqual(entries.filter((e) => e !== selected).map((e) => e.container));
        expect(s.containers.get(containerKey(selected.container))).toBe(selected);
      }
    }
  });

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

it('B177: 頂点を絞った逆引きも、全部の逆引きから該当する鍵を抜いたものと同じ', () => {
  const s = state([], [
    {container:ring('A','r'),vertexIds:[V('old'),V('x'),V('x')]},
    {container:ring('B','r'),vertexIds:[V('x'),V('y')]},
    {container:line('C'),vertexIds:[V('y'),V('x'),V('z')]},
    {container:ring('A','r'),vertexIds:[V('x'),V('k'),V('y')]},
  ]);
  const full = buildReverseIndex(s);
  for(const ids of [[],['x'],['x','y','missing'],['old','k','z']]) {
    const wanted = new Set(ids.map(V));
    expect(buildReverseIndex(s,wanted)).toEqual(new Map([...full].filter(([id])=>wanted.has(id))));
  }
});
