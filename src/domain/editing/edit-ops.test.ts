// U24 受け入れ基準3 / 4 / 5 — feature-edit ops: point/line/leaf vertex add &
// delete with thresholds (line<2 deletes line; ring<3 removes ring via U07; leaf
// without territory deletes leaf). FR-88.

import { assert, describe, expect, it } from 'vitest';

import { aggregate } from '../deletion/fixtures';
import {
  addVertexToLine,
  addVertexToLeafRing,
  deleteLineVertex,
  deleteLeafVertex,
  deletePointVertex,
  deleteVertex,
} from './edit-ops';
import { fid, hole, leaf, line, point, rid, territory, vid } from './fixtures';
import { FEATURE_KIND, type LeafFeature, type LineFeature } from '../feature';
import { RING_KIND } from '../ring';

// --- 受け入れ基準4: line edit + 2点未満削除 --------------------------------

describe('line vertex add / delete (受け入れ基準4)', () => {
  it('線の終点から始点へは辺がないので頂点を追加しない', () => {
    const f = line('L', ['a', 'b', 'c']);
    expect(addVertexToLine(f, vid('c'), vid('a'), vid('new'))).toBeUndefined();
  });

  it('辺を分けたら元の辺には追加できず、新しい辺には追加できる', () => {
    const first = addVertexToLine(line('L', ['a', 'b']), vid('a'), vid('b'), vid('c'));
    assert(first?.kind === 'feature' && first.feature.kind === FEATURE_KIND.Line);
    expect(addVertexToLine(first.feature, vid('a'), vid('b'), vid('d'))).toBeUndefined();
    expect(addVertexToLine(first.feature, vid('a'), vid('c'), vid('d'))).toMatchObject({
      feature: { vertexIds: ['a', 'd', 'c', 'b'] },
    });
  });

  it('adds a new vertex on an edge handle between two vertices', () => {
    const f = line('L', ['a', 'b', 'c']);
    const r = addVertexToLine(f, vid('a'), vid('b'), vid('new'))!;
    expect(r.kind).toBe('feature');
    const nf = (r as { feature: LineFeature }).feature as LineFeature;
    expect(nf.vertexIds).toEqual([vid('a'), vid('new'), vid('b'), vid('c')]);
  });

  it('deletes a vertex, line survives when ≥2 remain', () => {
    const r = deleteLineVertex(line('L', ['a', 'b', 'c']), vid('b'))!;
    expect(r.kind).toBe('feature');
    expect((r as { feature: LineFeature }).feature.vertexIds).toEqual([vid('a'), vid('c')]);
  });

  it('deletes the LINE feature itself when fewer than 2 vertices remain', () => {
    const r = deleteLineVertex(line('L', ['a', 'b']), vid('b'))!;
    expect(r.kind).toBe('delete-feature');
    expect((r as { featureId: ReturnType<typeof fid> }).featureId).toBe(fid('L'));
  });
});

// --- 受け入れ基準5: leaf edit + 3点未満削除・リング/面削除 -------------------

describe('leaf vertex add / delete (受け入れ基準5)', () => {
  it('指定したリングに辺がない場合と、リングがない場合は頂点を追加しない', () => {
    const f = leaf('F', [territory('r0', ['a', 'b', 'c', 'd']), hole('r1', ['e', 'f', 'g'], 'r0')]);
    expect(addVertexToLeafRing(f, rid('r1'), vid('a'), vid('b'), vid('new'))).toBeUndefined();
    expect(addVertexToLeafRing(f, rid('r2'), vid('a'), vid('b'), vid('new'))).toBeUndefined();
  });

  it('adds a vertex on a ring edge (closed ring, wrap edge supported)', () => {
    const f = leaf('F', [territory('r0', ['a', 'b', 'c'])]);
    const r = addVertexToLeafRing(f, rid('r0'), vid('c'), vid('a'), vid('new'))!; // closing edge
    expect(r.kind).toBe('feature');
    const nf = (r as { feature: LeafFeature }).feature;
    const ring = nf.shape.rings[0]!;
    expect(ring.vertexIds).toEqual([vid('a'), vid('b'), vid('c'), vid('new')]);
  });

  it('removes a ring (via U07 reorganization) when it drops below 3 vertices', () => {
    // A hole with 3 vertices: deleting one leaves 2 → hole removed; territory stays.
    const f = leaf('F', [
      territory('r0', ['a', 'b', 'c', 'd']),
      hole('r1', ['h0', 'h1', 'h2'], 'r0'),
    ]);
    const r = deleteLeafVertex(f, rid('r1'), vid('h2'))!;
    expect(r.kind).toBe('feature');
    expect(r.removedRingIds).toEqual([rid('r1')]);
    const nf = (r as { feature: LeafFeature }).feature;
    expect(nf.shape.rings.some((x) => x.id === rid('r1'))).toBe(false);
    expect(nf.shape.rings.some((x) => x.kind === RING_KIND.Territory)).toBe(true);
  });

  it('deletes the LEAF feature when no territory ring remains', () => {
    // The single territory ring drops below 3 → removed → no territory → leaf gone.
    const f = leaf('F', [territory('r0', ['a', 'b', 'c'])]);
    const r = deleteLeafVertex(f, rid('r0'), vid('c'))!;
    expect(r.kind).toBe('delete-feature');
  });
});

// --- 受け入れ基準3: point delete ------------------------------------------

describe('point vertex delete (受け入れ基準3)', () => {
  it('deleting the point vertex deletes the point feature', () => {
    const r = deletePointVertex(point('P', 'p0'))!;
    expect(r.kind).toBe('delete-feature');
  });
});

// --- stale-target guards (no ghost edit on a vertex/ring no longer present) ---

describe('stale vertex target guards (no ghost history)', () => {
  it('deleteLineVertex returns undefined for a vertex the line does not reference', () => {
    expect(deleteLineVertex(line('L', ['a', 'b', 'c']), vid('zzz'))).toBeUndefined();
  });

  it('deleteLeafVertex returns undefined for a vertex not in the named ring', () => {
    const f = leaf('F', [territory('r0', ['a', 'b', 'c', 'd'])]);
    // The ring exists but does not reference 'zzz'.
    expect(deleteLeafVertex(f, rid('r0'), vid('zzz'))).toBeUndefined();
    // The ring id is unknown.
    expect(deleteLeafVertex(f, rid('nope'), vid('a'))).toBeUndefined();
  });

  it('deletePointVertex returns undefined when the passed vertex id does not match', () => {
    expect(deletePointVertex(point('P', 'p0'), vid('other'))).toBeUndefined();
    // Matching id still deletes.
    expect(deletePointVertex(point('P', 'p0'), vid('p0'))!.kind).toBe('delete-feature');
  });

  it('deleteVertex dispatch drops a stale point/line/leaf target', () => {
    expect(deleteVertex({ feature: point('P', 'p0'), vertexId: vid('other') })).toBeUndefined();
    expect(deleteVertex({ feature: line('L', ['a', 'b', 'c']), vertexId: vid('zzz') })).toBeUndefined();
    expect(
      deleteVertex({
        feature: leaf('F', [territory('r0', ['a', 'b', 'c', 'd'])]),
        vertexId: vid('zzz'),
        ringId: rid('r0'),
      }),
    ).toBeUndefined();
  });
});

// --- uniform dispatch -------------------------------------------------------

describe('deleteVertex dispatch', () => {
  it('routes by feature variant and requires a ringId for leaves', () => {
    expect(deleteVertex({ feature: point('P', 'p0'), vertexId: vid('p0') })!.kind).toBe('delete-feature');
    expect(deleteVertex({ feature: line('L', ['a', 'b', 'c']), vertexId: vid('b') })!.kind).toBe('feature');
    // leaf without ringId → undefined (cannot decide which ring)
    expect(deleteVertex({ feature: leaf('F', [territory('r0', ['a', 'b', 'c', 'd'])]), vertexId: vid('a') })).toBeUndefined();
    // leaf with ringId → handled
    const lr = deleteVertex({
      feature: leaf('F', [territory('r0', ['a', 'b', 'c', 'd'])]),
      vertexId: vid('a'),
      ringId: rid('r0'),
    });
    expect(lr!.kind).toBe('feature');
  });

  it('aggregate features have no vertex edit (FR-35)', () => {
    expect(deleteVertex({ feature: aggregate('A'), vertexId: vid('a'), ringId: rid('r0') })).toBeUndefined();
  });
});
