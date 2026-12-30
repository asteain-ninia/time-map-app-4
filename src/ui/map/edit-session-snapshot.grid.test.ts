// B148: 頂点のドラッグ・面の移動・辺への頂点の追加が記録に入れる体は、量子化の目盛りの上にある。
//
// 以前は画面→世界の換算のまま記録に入れていた。目盛りの外の角と目盛りの上の点（分けた切り口など）が
// 1 つの面に混ざると、切り口の辺の中点（目盛りのちょうど半分）が片ごとに別の向きへ丸まり、隣り合う
// 2 片のあいだに幅 1 目盛りの細い重なりが検出されて、確定が止まった。丸めの向きが片ごとに違うのは、
// 重なりの検出が輪を連続の経度へ戻すとき、前の頂点からの差を足し直して座標を作り直すからである。
// 末尾の桁が輪の中の並びで変わり、ちょうど半分の点はその桁で丸めの向きが決まる。
// 下の 2 片は、B136 の取り込み後に探索 explore-r1 で見つかった形（分けた片の角は目盛りの外、切り口は
// 目盛りの上）をそのまま組んだもの。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createEditProposal } from '../../domain/consistency/types';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { EDIT_TOOL, beginDrag, updateDrag, type DragSession } from '../../domain/editing/drag-session';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import { computeHandles } from '../../domain/editing/handles';
import { createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { quantizeCoordinate } from '../../domain/geometry/quantize';
import { buildForest } from '../../domain/hierarchy/forest';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS, singleAnchorHistory } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { detectTerminalOverlaps } from '../../domain/spatial/overlap';
import { extractTerminalShapes } from '../../domain/spatial/terminals';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../../domain/vertex';

import { buildEditSnapshot } from './edit-session-snapshot';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const T = timePointYear(10);

function onGrid(c: WorldCoordinate): boolean {
  const q = quantizeCoordinate(c);
  return q.lon === c.lon && q.lat === c.lat;
}

// 切り口（目盛りの上）と、面の道具で描いたままの角（目盛りの外）。
const BOTTOM = createVertex(asVertexId('cb'), createCoordinate(-10.4226374, -14.9065097));
const TOP = createVertex(asVertexId('ct'), createCoordinate(-9.5626465, 29.8130194));
const P1 = createVertex(asVertexId('p1'), createCoordinate(12.491343490304693, -14.906509695290854));
const P2 = createVertex(asVertexId('p2'), createCoordinate(12.491343490304693, 29.813019390581708));
const Q0 = createVertex(asVertexId('q0'), createCoordinate(-32.22818559556787, -14.906509695290854));
const Q3 = createVertex(asVertexId('q3'), createCoordinate(-32.22818559556787, 29.813019390581708));

function leaf(id: string, vertices: readonly Vertex[]): LeafFeature {
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 100),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
  );
}

function twoPieces(): DomainProject {
  const p = leaf('P', [BOTTOM, P1, P2, TOP]);
  const q = leaf('Q', [Q0, BOTTOM, TOP, Q3]);
  return {
    histories: [
      singleAnchorHistory('P', [p], createVertexStore([BOTTOM, P1, P2, TOP])),
      singleAnchorHistory('Q', [q], createVertexStore([Q0, BOTTOM, TOP, Q3])),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function world(root: DomainProject): { features: Feature[]; store: VertexStore } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, T, CAL);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, store: createVertexStore(vertices) };
}

function overlaps(root: DomainProject): string[] {
  const w = world(root);
  return detectTerminalOverlaps(extractTerminalShapes(buildForest(w.features), w.store)).map(
    (x) => `${String(x.a)}/${String(x.b)}`,
  );
}

const ctx = (root: DomainProject) => ({ getRoot: () => root, getTime: () => T });

describe('辺への頂点の追加（B148）', () => {
  it('切り口の辺の中点をクリックして足しても、2 片のあいだに重なりは出ない', () => {
    const root = twoPieces();
    expect(overlaps(root)).toEqual([]);
    const w = world(root);
    const p = w.features.find((f) => f.id === asFeatureId('P')) as LeafFeature;
    const edge = computeHandles(p, w.store).edges.find(
      (e) => [e.startVertexId, e.endVertexId].every((id) => id === BOTTOM.id || id === TOP.id),
    )!;
    // 中点は目盛りのちょうど半分に来る（経度は -99926419.5 目盛り）。
    expect(Math.abs((edge.midpoint.lon * 1e7) % 1)).toBeCloseTo(0.5, 6);
    let session: DragSession = beginDrag(
      {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: p.id,
        startVertexId: edge.startVertexId,
        endVertexId: edge.endVertexId,
        ringId: edge.ringId ?? asRingId('P-r'),
        newVertexId: asVertexId('mid'),
      },
      edge.midpoint,
    );
    session = updateDrag(session, { preview: edge.midpoint });
    const snapshot = buildEditSnapshot(ctx(root), session);
    expect(snapshot.vertices.map((v) => v.id)).toEqual([asVertexId('mid')]);
    expect(onGrid(snapshot.vertices[0]!.coordinate)).toBe(true);
    const after = applyEditProposal(root, createEditProposal(p.id, T, snapshot), CAL);
    // 隣の片にも同じ頂点が入っている（足した辺を共有している）。
    const q = world(after).features.find((f) => f.id === asFeatureId('Q')) as LeafFeature;
    expect(q.shape.rings[0]!.vertexIds).toContain(asVertexId('mid'));
    expect(overlaps(after)).toEqual([]);
  });
});

describe('頂点のドラッグ・面の移動（B148）', () => {
  it('動かした頂点の体は目盛りの上', () => {
    const root = twoPieces();
    const session = updateDrag(
      beginDrag({ tool: EDIT_TOOL.VertexMove, featureId: asFeatureId('P'), vertexId: P1.id }, P1.coordinate),
      { preview: createCoordinate(13.123456789, -15.00000004) },
    );
    const snapshot = buildEditSnapshot(ctx(root), session);
    expect(snapshot.vertices.map((v) => [v.id, v.coordinate])).toEqual([
      [P1.id, createCoordinate(13.1234568, -15)],
    ]);
  });

  it('面を動かすと全部の頂点が目盛りの上に乗り、全部が同じだけ動く（目盛りの半分の移動でも）', () => {
    const square = [
      createVertex(asVertexId('s0'), createCoordinate(1, 1)),
      createVertex(asVertexId('s1'), createCoordinate(1.0000001, 1)),
      createVertex(asVertexId('s2'), createCoordinate(1.0000001, 1.0000001)),
      createVertex(asVertexId('s3'), createCoordinate(1, 1.0000001)),
    ];
    const root: DomainProject = {
      histories: [singleAnchorHistory('S', [leaf('S', square)], createVertexStore(square))],
      settings: DEFAULT_SETTINGS,
      baseMap: DEFAULT_BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    for (const half of [0.00000005, 0.00000015, 0.12345675]) {
      const session = updateDrag(
        beginDrag({ tool: EDIT_TOOL.FeatureMove, featureId: asFeatureId('S') }, createCoordinate(0, 0)),
        { preview: createCoordinate(half, half) },
      );
      const moved = buildEditSnapshot(ctx(root), session).vertices;
      expect(moved).toHaveLength(4);
      const steps = moved.map((v, i) => {
        expect(onGrid(v.coordinate), `${String(v.id)} ${String(half)}`).toBe(true);
        const before = square[i]!.coordinate;
        return [Math.round((v.coordinate.lon - before.lon) * 1e7), Math.round((v.coordinate.lat - before.lat) * 1e7)];
      });
      // 4 つの頂点の移動量（目盛りの数）がすべて同じ: 形が崩れない（長さ 0 の辺もできない）。
      expect(new Set(steps.map((s) => s.join(','))).size, String(half)).toBe(1);
    }
  });
});
