// U40↔U24 — the after-state snapshot builder for an FR-87 edge-add release. Proves
// buildEditSnapshot turns an EDIT_TOOL.EdgeAdd DragSession into a FeatureSnapshot whose
// feature record has the new vertex spliced onto the pressed edge (via the domain
// addVertexToLine / addVertexToLeafRing ops) and whose vertex body sits at the drag's
// final preview. Built from the REAL domain factories (教訓 5.39).

import { describe, expect, it } from 'vitest';

import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, getVertex } from '../../domain/vertex';
import type { DomainProject } from '../../domain/persistence/index';
import {
  DEFAULT_BASEMAP,
  DEFAULT_SETTINGS,
  lineFeature,
  squareLeaf,
  singleAnchorHistory,
} from '../../domain/persistence/fixtures';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  EDIT_TOOL,
  beginDrag,
  updateDrag,
  type DragTarget,
} from '../../domain/editing/drag-session';
import { FEATURE_KIND } from '../../domain/feature';
import { squareWithHoleLeaf } from '../../domain/ring-edit/fixtures';

import { buildEditSnapshot, type EditSnapshotContext } from './edit-session-snapshot';

function ctxFor(root: DomainProject): EditSnapshotContext {
  return { getRoot: () => root, getTime: () => timePointYear(10) };
}

describe('buildEditSnapshot — EDIT_TOOL.EdgeAdd (FR-87)', () => {
  it('adds a new vertex on a LINE edge, splicing the id between the endpoints', () => {
    const ln = lineFeature('ln-1', '街道'); // vertices ln-1-a (0,0) → ln-1-b (5,5)
    const root: DomainProject = {
      histories: [
        singleAnchorHistory('ln-1', [ln.feature], createVertexStore(ln.vertices), 0),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const target: DragTarget = {
      tool: EDIT_TOOL.EdgeAdd,
      featureId: asFeatureId('ln-1'),
      startVertexId: asVertexId('ln-1-a'),
      endVertexId: asVertexId('ln-1-b'),
      newVertexId: asVertexId('new-1'),
    };
    // Press at the edge midpoint, drag the new vertex to (3, 2).
    let session = beginDrag(target, { lon: 2.5, lat: 2.5 });
    session = updateDrag(session, { preview: { lon: 3, lat: 2 } });

    const snapshot = buildEditSnapshot(ctxFor(root), session);
    expect(snapshot.feature).toBeDefined();
    expect(snapshot.feature!.kind).toBe(FEATURE_KIND.Line);
    if (snapshot.feature!.kind === FEATURE_KIND.Line) {
      // The new id is spliced between a and b: [a, new, b].
      expect(snapshot.feature!.vertexIds).toEqual([
        asVertexId('ln-1-a'),
        asVertexId('new-1'),
        asVertexId('ln-1-b'),
      ]);
    }
    // The new vertex body is carried at the drag's final preview.
    expect(snapshot.vertices).toHaveLength(1);
    expect(snapshot.vertices[0]!.id).toBe(asVertexId('new-1'));
    expect(snapshot.vertices[0]!.coordinate).toEqual({ lon: 3, lat: 2 });
  });

  it('adds a new vertex on a LEAF ring edge, splicing between the ring endpoints', () => {
    const leaf = squareLeaf('leaf-1', 'A国', 0, 0, 10); // ring leaf-1-r, verts leaf-1-0..3
    const root: DomainProject = {
      histories: [
        singleAnchorHistory('leaf-1', [leaf.feature], createVertexStore(leaf.vertices), 0),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const target: DragTarget = {
      tool: EDIT_TOOL.EdgeAdd,
      featureId: asFeatureId('leaf-1'),
      ringId: asRingId('leaf-1-r'),
      startVertexId: asVertexId('leaf-1-0'),
      endVertexId: asVertexId('leaf-1-1'),
      newVertexId: asVertexId('new-1'),
    };
    let session = beginDrag(target, { lon: 5, lat: 0 });
    session = updateDrag(session, { preview: { lon: 5, lat: 1 } });

    const snapshot = buildEditSnapshot(ctxFor(root), session);
    expect(snapshot.feature).toBeDefined();
    expect(snapshot.feature!.kind).toBe(FEATURE_KIND.Leaf);
    if (snapshot.feature!.kind === FEATURE_KIND.Leaf) {
      const ring = snapshot.feature!.shape.rings.find((r) => r.id === asRingId('leaf-1-r'));
      expect(ring!.vertexIds).toEqual([
        asVertexId('leaf-1-0'),
        asVertexId('new-1'),
        asVertexId('leaf-1-1'),
        asVertexId('leaf-1-2'),
        asVertexId('leaf-1-3'),
      ]);
    }
    expect(snapshot.vertices).toHaveLength(1);
    const store = createVertexStore(snapshot.vertices);
    expect(getVertex(store, asVertexId('new-1'))!.coordinate).toEqual({ lon: 5, lat: 1 });
  });

  it('adds a new vertex on a HOLE ring edge the same way, its body on the quantize grid (FR-87 / FR-89 / B148)', () => {
    // 穴の辺の追加も外周と同じ経路を通る（穴の輪だけ別の命令を持たない）。
    const { feature, vertices } = squareWithHoleLeaf(); // T0 (0..100)², hole H0 [h0..h3] (40..60)²
    const root: DomainProject = {
      histories: [singleAnchorHistory('F', [feature], vertices, 0)],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const target: DragTarget = {
      tool: EDIT_TOOL.EdgeAdd,
      featureId: asFeatureId('F'),
      ringId: asRingId('H0'),
      startVertexId: asVertexId('h0'),
      endVertexId: asVertexId('h1'),
      newVertexId: asVertexId('new-h'),
    };
    let session = beginDrag(target, { lon: 50, lat: 40 });
    session = updateDrag(session, { preview: { lon: 50.000000049, lat: 38.123456789 } });

    const snapshot = buildEditSnapshot(ctxFor(root), session);
    expect(snapshot.feature!.kind).toBe(FEATURE_KIND.Leaf);
    if (snapshot.feature!.kind === FEATURE_KIND.Leaf) {
      const hole = snapshot.feature!.shape.rings.find((r) => r.id === asRingId('H0'));
      expect(hole!.vertexIds).toEqual([
        asVertexId('h0'),
        asVertexId('new-h'),
        asVertexId('h1'),
        asVertexId('h2'),
        asVertexId('h3'),
      ]);
      // 外周は変わらない。
      const outer = snapshot.feature!.shape.rings.find((r) => r.id === asRingId('T0'));
      expect(outer!.vertexIds).toHaveLength(4);
    }
    expect(snapshot.vertices.map((v) => [v.id, v.coordinate])).toEqual([
      [asVertexId('new-h'), { lon: 50, lat: 38.1234568 }],
    ]);
  });

  it('returns an EMPTY snapshot for a stale edge (endpoints not adjacent) — no half insert', () => {
    const ln = lineFeature('ln-1', '街道');
    const root: DomainProject = {
      histories: [
        singleAnchorHistory('ln-1', [ln.feature], createVertexStore(ln.vertices), 0),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const target: DragTarget = {
      tool: EDIT_TOOL.EdgeAdd,
      featureId: asFeatureId('ln-1'),
      // Reversed endpoints: b→a is not a forward edge of the open line, so no insert.
      startVertexId: asVertexId('ln-1-b'),
      endVertexId: asVertexId('ln-1-a'),
      newVertexId: asVertexId('new-1'),
    };
    let session = beginDrag(target, { lon: 2.5, lat: 2.5 });
    session = updateDrag(session, { preview: { lon: 3, lat: 2 } });

    const snapshot = buildEditSnapshot(ctxFor(root), session);
    expect(snapshot.feature).toBeUndefined();
    expect(snapshot.vertices).toHaveLength(0);
  });

  it('returns an EMPTY snapshot when a leaf edge-add has no ringId (safe no-op)', () => {
    const leaf = squareLeaf('leaf-1', 'A国', 0, 0, 10);
    const root: DomainProject = {
      histories: [
        singleAnchorHistory('leaf-1', [leaf.feature], createVertexStore(leaf.vertices), 0),
      ],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
    const target: DragTarget = {
      tool: EDIT_TOOL.EdgeAdd,
      featureId: asFeatureId('leaf-1'),
      startVertexId: asVertexId('leaf-1-0'),
      endVertexId: asVertexId('leaf-1-1'),
      newVertexId: asVertexId('new-1'),
      // ringId omitted → leaf edge-add cannot resolve the ring → empty snapshot.
    };
    let session = beginDrag(target, { lon: 5, lat: 0 });
    session = updateDrag(session, { preview: { lon: 5, lat: 1 } });

    const snapshot = buildEditSnapshot(ctxFor(root), session);
    expect(snapshot.feature).toBeUndefined();
    expect(snapshot.vertices).toHaveLength(0);
  });
});

describe('buildEditSnapshot — 移動で新しい番号へ付け替える（頂点不変化 塊1b）', () => {
  function leafRoot(): DomainProject {
    const leaf = squareLeaf('leaf-1', 'A国', 0, 0, 10); // leaf-1-0 (0,0) … leaf-1-3 (0,10)
    return {
      histories: [singleAnchorHistory('leaf-1', [leaf.feature], createVertexStore(leaf.vertices), 0)],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
    };
  }

  it('頂点の移動: 動いた主頂点と連れは新しい番号の体になり、対応が載る。地物の記録は旧番号のまま', () => {
    const target: DragTarget = {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId('leaf-1'),
      vertexId: asVertexId('leaf-1-0'),
      companionVertexIds: new Set([asVertexId('leaf-1-1')]),
      movedVertexRenames: new Map([
        [asVertexId('leaf-1-0'), asVertexId('moved-0')],
        [asVertexId('leaf-1-1'), asVertexId('moved-1')],
      ]),
    };
    let session = beginDrag(target, { lon: 0, lat: 0 });
    session = updateDrag(session, { preview: { lon: 2, lat: 3 } });

    const snapshot = buildEditSnapshot(ctxFor(leafRoot()), session);
    expect(snapshot.vertices.map((v) => [v.id, v.coordinate])).toEqual([
      [asVertexId('moved-0'), { lon: 2, lat: 3 }],
      [asVertexId('moved-1'), { lon: 12, lat: 3 }],
    ]);
    expect(snapshot.movedVertexRenames).toEqual(target.movedVertexRenames);
    // 地物の記録は旧番号のまま渡す（付け替えは確定側が全履歴に対して行う）。
    expect(snapshot.feature!.kind).toBe(FEATURE_KIND.Leaf);
    if (snapshot.feature!.kind === FEATURE_KIND.Leaf) {
      expect(snapshot.feature!.shape.rings[0]!.vertexIds[0]).toBe(asVertexId('leaf-1-0'));
    }
  });

  it('動いていない頂点は旧番号のまま（予約を使わない）', () => {
    const target: DragTarget = {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId('leaf-1'),
      vertexId: asVertexId('leaf-1-0'),
      movedVertexRenames: new Map([[asVertexId('leaf-1-0'), asVertexId('moved-0')]]),
    };
    let session = beginDrag(target, { lon: 0, lat: 0 });
    session = updateDrag(session, { preview: { lon: 0, lat: 0 } });

    const snapshot = buildEditSnapshot(ctxFor(leafRoot()), session);
    expect(snapshot.vertices.map((v) => v.id)).toEqual([asVertexId('leaf-1-0')]);
    expect(snapshot.movedVertexRenames).toBeUndefined();
  });

  it('吸着が成立した主頂点は新しい番号を使わず、連れだけが新しい番号になる', () => {
    const target: DragTarget = {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId('leaf-1'),
      vertexId: asVertexId('leaf-1-0'),
      companionVertexIds: new Set([asVertexId('leaf-1-1')]),
      movedVertexRenames: new Map([
        [asVertexId('leaf-1-0'), asVertexId('moved-0')],
        [asVertexId('leaf-1-1'), asVertexId('moved-1')],
      ]),
    };
    let session = beginDrag(target, { lon: 0, lat: 0 });
    session = updateDrag(session, {
      preview: { lon: 20, lat: 20 },
      snap: { vertexId: asVertexId('other-0'), screenDistance: 1 },
    });

    const snapshot = buildEditSnapshot(ctxFor(leafRoot()), session);
    expect(snapshot.sharePair).toEqual({ dragged: asVertexId('leaf-1-0'), target: asVertexId('other-0') });
    expect(snapshot.vertices.map((v) => v.id)).toEqual([asVertexId('leaf-1-0'), asVertexId('moved-1')]);
    expect(snapshot.movedVertexRenames).toEqual(new Map([[asVertexId('leaf-1-1'), asVertexId('moved-1')]]));
  });

  it('地物の移動: 全頂点が新しい番号になる。差分ゼロなら全部旧番号のまま', () => {
    const renames = new Map([
      [asVertexId('leaf-1-0'), asVertexId('moved-0')],
      [asVertexId('leaf-1-1'), asVertexId('moved-1')],
      [asVertexId('leaf-1-2'), asVertexId('moved-2')],
      [asVertexId('leaf-1-3'), asVertexId('moved-3')],
    ]);
    const target: DragTarget = {
      tool: EDIT_TOOL.FeatureMove,
      featureId: asFeatureId('leaf-1'),
      movedVertexRenames: renames,
    };
    let session = beginDrag(target, { lon: 5, lat: 5 });
    session = updateDrag(session, { preview: { lon: 7, lat: 5 } });
    const snapshot = buildEditSnapshot(ctxFor(leafRoot()), session);
    expect(snapshot.vertices.map((v) => v.id)).toEqual([
      asVertexId('moved-0'),
      asVertexId('moved-1'),
      asVertexId('moved-2'),
      asVertexId('moved-3'),
    ]);
    expect(snapshot.movedVertexRenames).toEqual(renames);

    let still = beginDrag(target, { lon: 5, lat: 5 });
    still = updateDrag(still, { preview: { lon: 5, lat: 5 } });
    const stillSnapshot = buildEditSnapshot(ctxFor(leafRoot()), still);
    expect(stillSnapshot.movedVertexRenames).toBeUndefined();
    expect(stillSnapshot.vertices.map((v) => v.id)).toContain(asVertexId('leaf-1-0'));
  });

  it('予約が無い移動は従来どおり同じ番号で動く', () => {
    const target: DragTarget = {
      tool: EDIT_TOOL.VertexMove,
      featureId: asFeatureId('leaf-1'),
      vertexId: asVertexId('leaf-1-0'),
    };
    let session = beginDrag(target, { lon: 0, lat: 0 });
    session = updateDrag(session, { preview: { lon: 2, lat: 3 } });
    const snapshot = buildEditSnapshot(ctxFor(leafRoot()), session);
    expect(snapshot.vertices.map((v) => v.id)).toEqual([asVertexId('leaf-1-0')]);
    expect(snapshot.movedVertexRenames).toBeUndefined();
  });
});
