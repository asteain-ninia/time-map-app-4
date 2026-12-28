// 探索の E2E（explore-r1）が B136 の取り込みで赤になった形の再現。
//
// 面の道具で描いた面の頂点は量子化の目盛りの上に無い（画面→世界の換算のまま）。B136 で分割が座標の
// 変わらない頂点の id と体を使い回すようになると、継ぐ側の角が目盛りの外の体のまま、切り口の点だけが
// 目盛りの上という混ざった形になる。その状態で切り口の辺の中点（目盛りのちょうど半分の位置）に頂点を
// 足すと、重なりの検出が 2 片の間に細い重なりを見つけ、確定が板で止まる（直す前の 75b310f は分割の
// 頂点を全部目盛りの上に作り直していたので起きなかった）。
//
// 直し: 目盛りの上に無い体は新しくできた地物に使い回さない（新しい id と目盛りの上の体に作り直す）。継ぐ側だけが引く角は、
// 元の id と元の体のまま（B368 の S6。作り直すと隣の面の歴史の錨を書き換えることになる）。切り口の 2 点は目盛りの上にある。
// B148 の直しのあとは、面の道具が保存する体も目盛りに揃う（`storedCoordinate`）ので、新しく描いた面の角は
// 使い回される。目盛りの外の体が残るのは、手で書き換えたファイルなどだけである。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { createLeafFeature, withLeafShape, type Feature, type LeafFeature } from '../feature';
import { quantizeCoordinate } from '../geometry/quantize';
import { buildForest } from '../hierarchy/forest';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { freshIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import {
  createInheritanceChoiceAt,
  toEditProposal,
} from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject } from '../persistence/index';
import { RING_KIND, createShape, createTerritoryRing, withTerritoryRingVertexIds } from '../ring';
import { detectTerminalOverlaps } from '../spatial/overlap';
import { extractTerminalShapes } from '../spatial/terminals';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex, type VertexStore } from '../vertex';
import { storedCoordinate } from '../geo/seam';
import { applyEditProposal } from './apply-proposal';
import { applySplitProposal } from './apply-carve-proposal';
import { computeHandles } from './handles';
import { createGeoParams } from '../geo/geo-params';
import { splitOnScreen } from '../../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const T = timePointYear(0);

// 探索の E2E が描いた面（画面→世界の換算のままの座標。書き出した状態から写した）。
const CORNERS: readonly WorldCoordinate[] = [
  createCoordinate(-32.22818559556787, -14.906509695290854),
  createCoordinate(12.491343490304693, -14.906509695290854),
  createCoordinate(12.491343490304693, 29.813019390581708),
  createCoordinate(-32.22818559556787, 29.813019390581708),
];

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

function split(corners: readonly WorldCoordinate[] = CORNERS): { root: DomainProject; after: DomainProject; inheritorId: string } {
  const vs = corners.map((c, i) => createVertex(asVertexId(`c${String(i)}`), c));
  const a = createLeafFeature(
    asFeatureId('A'),
    createBasicAttributes('A', 0, 3000),
    COLOR,
    createShape([createTerritoryRing(asRingId('A-r'), vs.map((v) => v.id))]),
  );
  const root: DomainProject = {
    histories: [
      {
        featureId: a.id,
        series: normalizeSeries(
          [createAnchorEntry(createAnchor(asAnchorId('A-0'), createAnchorSnapshot([a], createVertexStore(vs))), T, null)],
          CAL,
        ),
      },
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  // 探索と同じ切り口（書き出した状態の切り口の 2 点 (-9.5626465, 29.8130194)・(-10.4226374, -14.9065097) を
  // 通る、少し斜めの線）。切り口の辺の中点が目盛りのちょうど半分の位置に来る。
  const top = createCoordinate(-9.5626465 + 0.2 * 0.8599909, 29.8130194 + 0.2 * 44.7195291);
  const bottom = createCoordinate(-10.4226374 - 0.2 * 0.8599909, -14.9065097 - 0.2 * 44.7195291);
  const result = executeSplit(a, world(root).store, createOpenKnifeLine([top, bottom]));
  if (result === undefined) throw new Error('分けられない');
  const proposal = splitOnScreen(root, T, {
    target: a,
    store: world(root).store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
    nonInherited: { attributes: createBasicAttributes('片', 0, 3000), color: COLOR },
    ids: freshIdPorts(),
  });
  return { root, after: applySplitProposal(root, toEditProposal(proposal, T), CAL), inheritorId: String(a.id) };
}

describe('分ける — 目盛りの上に無い頂点は使い回さない（探索 explore-r1 の赤の再現）', () => {
  it('新しくできた片の頂点の体は全部、量子化の目盛りの上にある。継ぐ側だけが引く角は、元の頂点のまま', () => {
    const { root, after, inheritorId } = split();
    const original = world(root).store;
    const w = world(after);
    for (const f of w.features) {
      if (f.kind !== 'leaf') continue;
      for (const ring of f.shape.rings) {
        for (const id of ring.vertexIds) {
          const body = getVertex(w.store, id)!;
          const before = getVertex(original, id);
          if (String(f.id) === inheritorId && before !== undefined) {
            expect(body, `${String(f.id)} の ${String(id)}`).toEqual(before);
            continue;
          }
          expect(body.coordinate, `${String(f.id)} の ${String(id)}`).toEqual(quantizeCoordinate(body.coordinate));
        }
      }
    }
  });

  it('切り口の辺の中点に頂点を足しても、2 片は重ならない', () => {
    const { after } = split();
    const w = world(after);
    const leaves = w.features.filter((f): f is LeafFeature => f.kind === 'leaf');
    expect(leaves.length).toBe(2);
    const [p, q] = leaves as [LeafFeature, LeafFeature];
    const pIds = p.shape.rings[0]!.vertexIds.map(String);
    const qIds = q.shape.rings[0]!.vertexIds.map(String);
    const shared = pIds.filter((id) => qIds.includes(id));
    expect(shared.length).toBe(2);
    // 辺の中点の印のクリックと同じ: 切り口の辺の中点（目盛りの半分の位置になる）に頂点を足す。
    const edge = computeHandles(p, w.store).edges.find(
      (e) => shared.includes(String(e.startVertexId)) && shared.includes(String(e.endVertexId)),
    )!;
    const mid = createVertex(asVertexId('mid'), edge.midpoint);
    const i = pIds.indexOf(String(edge.startVertexId));
    const insertAfter = pIds[(i + 1) % pIds.length] === String(edge.endVertexId) ? i : (i - 1 + pIds.length) % pIds.length;
    const newIds = [...pIds.slice(0, insertAfter + 1), 'mid', ...pIds.slice(insertAfter + 1)].map((x) => asVertexId(x));
    const ring0 = p.shape.rings[0]!;
    if (ring0.kind !== RING_KIND.Territory) throw new Error('外周の輪ではない');
    const pAfter = withLeafShape(p, createShape([withTerritoryRingVertexIds(ring0, newIds)]));
    const inserted = applyEditProposal(
      after,
      createEditProposal(p.id, T, {
        feature: pAfter,
        vertices: [mid],
        edgeInsert: { startVertexId: edge.startVertexId, endVertexId: edge.endVertexId, vertexId: mid.id },
      }),
      CAL,
    );
    const w2 = world(inserted);
    const pairs = detectTerminalOverlaps(extractTerminalShapes(buildForest(w2.features), w2.store));
    expect(pairs.map((x) => `${String(x.a)}/${String(x.b)}`)).toEqual([]);
  });

  it('面の道具が保存する形（目盛りに揃えた角）の面を分けると、角の頂点は id ごと使い回される（B148）', () => {
    const { after } = split(CORNERS.map(storedCoordinate));
    const w = world(after);
    const ids = new Set<string>();
    for (const f of w.features) {
      if (f.kind !== 'leaf') continue;
      for (const ring of f.shape.rings) for (const id of ring.vertexIds) ids.add(String(id));
    }
    for (const corner of ['c0', 'c1', 'c2', 'c3']) expect(ids.has(corner), corner).toBe(true);
  });
});
