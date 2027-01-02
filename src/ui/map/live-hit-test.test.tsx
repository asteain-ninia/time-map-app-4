// 描かれているものだけに当たる（教訓 5.29）。調べる順は製品側 `live-hit-test.ts` の冒頭にある。

import { describe, expect, it } from 'vitest';

import {
  liveHitTestAt,
  drawnAreaAt,
  multiPolygonLonSpan,
  setHitIndexEnabledForTest,
  verticesInRectangle,
  verticesNearPoint,
} from './live-hit-test';
import {
  DEFAULT_FILTER_STATE,
  FEATURE_KIND_AXIS,
  setIndividualHidden,
  setKindVisible,
} from '../discovery/index';
import { buildCommittedFeatures } from './committed-features';
import { resolveDisplayFor } from './display-resolution-cache';
import { vertexOwnersUnderFilter } from './filtered-display';
import { createLiveGrabbabilityResolver } from '../live-grabbability';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import type { GeoMultiPolygon } from '../../domain/geometry/index';
import { pointInPolygon, POINT_LOCATION } from '../../domain/geometry/predicates';
import { activeColor } from '../../render/feature-layer';
import { HIT_KIND } from '../../domain/selection';
import type { DomainRoot } from '../consistency-context';
import { squareLeaf as bigSquareLeaf, pointShape, lineShape, withAdded } from '../fixtures-added-shapes';
import { project } from '../fixtures-project';
import { timePointYear } from '../../domain/time/time-point';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  withParentId,
  type Feature,
  type LeafFeature,
} from '../../domain/feature';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { worldToScreen, screenToWorld, wrapTurnsForLonSpan } from '../../render';
import type { Camera, Viewport } from '../../render';
import type { DisplayControlInput } from '../../render/display-pipeline';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function squareLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  oy: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [4, 0],
    [4, 4],
    [0, 4],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]! + ox, lat: c[1]! + oy }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

const camera: Camera = { centerLon: 2, centerLat: 2, zoom: 10 };
const viewport: Viewport = { widthCss: 200, heightCss: 200, devicePixelRatio: 1 };
const toScreen = (w: { lon: number; lat: number }) => worldToScreen(w, camera, viewport);
/** 1 度 3px。一辺 4 度の面の角と辺の中点が、同時に掴める距離（8px）へ入る。 */
const smallScale = (w: { lon: number; lat: number }) => ({ x: w.lon * 3, y: -w.lat * 3 });
/** `smallScale` で、角 (0,0) から 3.6px、下辺の中点 (2,0) から 2.4px（中点のほうが近い）。 */
const NEAR_BOTH = { lon: 1.2, lat: 0 };

describe('liveHitTestAt', () => {
  const time = timePointYear(1000);

  it('returns a VERTEX hit when the click is within the screen-px radius of a vertex (頂点優先)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const corner = toScreen({ lon: 0, lat: 0 });
    const hit = liveHitTestAt(
      { root, time, toScreen, point: { x: corner.x + 1, y: corner.y - 1 } },
      { lon: 0, lat: 0 },
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) {
      expect(hit.featureId).toBe(a.feature.id);
      expect(hit.vertexId).toBe(asVertexId('va-0'));
    }
  });

  it('returns a FEATURE BODY hit when the click is inside the leaf but not near a vertex', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const screen = toScreen(centre);
    const hit = liveHitTestAt({ root, time, toScreen, point: screen }, centre);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('returns EMPTY when the click is in empty space', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const far = { lon: 50, lat: 50 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(far) }, far);
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('prefers a vertex over the enclosing body when both are under the cursor', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const corner = { lon: 4, lat: 4 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(corner) }, corner);
    expect(hit.kind).toBe(HIT_KIND.Vertex);
  });

  it.each([true, false])('excludeVertexIds の頂点は候補から外し、その後ろの頂点を拾う（索引 %s）', (indexed) => {
    // a の角 (4,4) と、そのすぐ隣の b の角 (4.3,4.3)。カーソルは a の角の真上。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 4.3, 4.3);
    const root = withAdded(withAdded(project([]), a, 1000), b, 1000);
    const corner = { lon: 4, lat: 4 };
    const input = { root, time, toScreen, point: toScreen(corner) };
    setHitIndexEnabledForTest(indexed);
    try {
      const plain = liveHitTestAt(input, corner);
      expect(plain.kind === HIT_KIND.Vertex ? plain.featureId : null).toBe(a.feature.id);
      const excluded = liveHitTestAt({ ...input, excludeVertexIds: new Set(a.vertices.map((v) => v.id)) }, corner);
      expect(excluded.kind === HIT_KIND.Vertex ? excluded.vertexId : null).toBe(asVertexId('vb-0'));
      // 残る候補が無ければ、頂点には当たらない（本体の判定へ進む）。
      const none = liveHitTestAt(
        { ...input, excludeVertexIds: new Set([...a.vertices, ...b.vertices].map((v) => v.id)) },
        corner,
      );
      expect(none.kind).not.toBe(HIT_KIND.Vertex);
    } finally {
      setHitIndexEnabledForTest(true);
    }
  });

  it('hits the VERTEX of a stand-alone POINT feature when clicked near it', () => {
    const p = pointShape('f-p', 'vp', 3, 3);
    const root = withAdded(project([]), p, 1000);
    const at = { lon: 3, lat: 3 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(at) }, at);
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
  });

  // 描画は面→線→点の順なので、本体は逆順に調べる。面を先に返してしまうと、面を横切る線を
  // 押しても背面の面が選ばれる。
  describe('body hit order = reverse draw order (line over area, point over area)', () => {
    it('clicking the middle of a LINE crossing an area selects the LINE, not the back area', () => {
      const area = bigSquareLeaf('f-area', 'var', 0, 0, 10);
      const line = lineShape('f-line', 'vln', [
        [1, 5],
        [9, 5],
      ]);
      let root = withAdded(project([]), area, 1000);
      root = withAdded(root, line, 1000);
      // 線の中点 (5,5)。端点・角から 8px より遠いので、頂点でなく本体の判定になる。
      const mid = { lon: 5, lat: 5 };
      const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(mid) }, mid);
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(line.feature.id);
    });

    it('clicking the area where NO line/point overlaps still selects the area (no regression)', () => {
      const area = bigSquareLeaf('f-area', 'var', 0, 0, 10);
      const line = lineShape('f-line', 'vln', [
        [1, 5],
        [9, 5],
      ]);
      let root = withAdded(project([]), area, 1000);
      root = withAdded(root, line, 1000);
      // lon 5, lat 2: inside the area, ~3° (30 px) below the line at lat 5 — out of reach.
      const inAreaOnly = { lon: 5, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(inAreaOnly) },
        inAreaOnly,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(area.feature.id);
    });
  });

  // 保存値 [179,-179] は描画では [179,181] に補正される。本体も同じ形で調べないと、描かれた位置で
  // 外れ、画面中央で誤って当たる。
  describe('antimeridian-straddling line (seam unwrap parity with the renderer)', () => {
    const seamCamera = { centerLon: 180, centerLat: 0, zoom: 10 } as const;
    const seamToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, seamCamera, viewport);

    it('grabs the line where it is DRAWN (at the unwrapped seam position)', () => {
      const ln = lineShape('f-seam', 'vseam', [
        [179, 0],
        [-179, 0], // stored representative; drawn unwrapped at lon 181
      ]);
      const root = withAdded(project([]), ln, 1000);
      const drawnMid = { lon: 180, lat: 0 };
      const hit = liveHitTestAt(
        { root, time, toScreen: seamToScreen, point: seamToScreen(drawnMid) },
        drawnMid,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
    });

    it('does NOT false-hit the line far from where it is drawn', () => {
      const ln = lineShape('f-seam', 'vseam', [
        [179, 0],
        [-179, 0],
      ]);
      const root = withAdded(project([]), ln, 1000);
      // 経度175は描かれた区間 [179,181] から約40px 離れている。補正していない形 [179,-179] ではこの
      // 点が区間の上に乗って誤って当たる。
      const away = { lon: 175, lat: 0 };
      const hit = liveHitTestAt(
        { root, time, toScreen: seamToScreen, point: seamToScreen(away) },
        away,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });
  });

  // 深さ0では集約形状だけが描かれる。本体は集約地物に当たり、隠れた子の頂点は掴めない。
  describe('aggregate display (displayControl honoured)', () => {
    function aggregateHierarchy(): {
      root: DomainRoot;
      aggId: Feature['id'];
      childAId: Feature['id'];
    } {
      const childA = squareLeaf('f-childA', 'vca', 0, 0);
      const childB = squareLeaf('f-childB', 'vcb', 6, 0);
      const aggId = asFeatureId('f-agg');
      const childAp = {
        feature: withParentId(childA.feature, aggId),
        vertices: childA.vertices,
      };
      const childBp = {
        feature: withParentId(childB.feature, aggId),
        vertices: childB.vertices,
      };
      const agg = createAggregateFeature(
        aggId,
        createBasicAttributes('f-agg', 0, 0),
        color,
      );
      let root = withAdded(project([]), { feature: agg, vertices: [] }, 1000);
      root = withAdded(root, childAp, 1000);
      root = withAdded(root, childBp, 1000);
      return { root, aggId, childAId: childAp.feature.id };
    }

    const aggregatedControl = {
      globalDepth: 0,
      focus: { originId: null, depth: 0, emphasize: false },
    };

    it('a click on a hidden child body selects the AGGREGATE, not the child leaf', () => {
      const { root, aggId } = aggregateHierarchy();
      const inChildA = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, displayControl: aggregatedControl, toScreen, point: toScreen(inChildA) },
        inChildA,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
    });

    it('a click on a hidden child VERTEX does NOT select the vertex (falls to the aggregate body)', () => {
      const { root, aggId } = aggregateHierarchy();
      // 子Aの角 (4,4) のすぐ内側。描かれていれば頂点が優先される位置だが、子は省略されているので
      // 集約地物の本体に当たる。
      const corner = { lon: 3.9, lat: 3.9 };
      const hit = liveHitTestAt(
        { root, time, displayControl: aggregatedControl, toScreen, point: toScreen(corner) },
        corner,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
    });

    it('expanded (N high enough) restores child vertex + child body selection', () => {
      const { root, childAId } = aggregateHierarchy();
      const expandedControl = {
        globalDepth: 5, // deeper than the children → they draw their OWN shape
        focus: { originId: null, depth: 0, emphasize: false },
      };
      const corner = { lon: 3.9, lat: 3.9 };
      const hit = liveHitTestAt(
        { root, time, displayControl: expandedControl, toScreen, point: toScreen(corner) },
        corner,
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(childAId);
    });

    it('a FOCUS on the aggregate (depth M) expands its children → child body + vertex selectable', () => {
      const { root, childAId } = aggregateHierarchy();
      const aggId = asFeatureId('f-agg');
      // 全体は深さ0のまま、注目範囲だけ深さ5で開く。
      const focusedControl = {
        globalDepth: 0,
        focus: { originId: aggId, depth: 5, emphasize: false },
      };
      const inChildA = { lon: 2, lat: 2 };
      const bodyHit = liveHitTestAt(
        { root, time, displayControl: focusedControl, toScreen, point: toScreen(inChildA) },
        inChildA,
      );
      expect(bodyHit.kind).toBe(HIT_KIND.FeatureBody);
      if (bodyHit.kind === HIT_KIND.FeatureBody) expect(bodyHit.featureId).toBe(childAId);
      const corner = { lon: 3.9, lat: 3.9 };
      const vertHit = liveHitTestAt(
        { root, time, displayControl: focusedControl, toScreen, point: toScreen(corner) },
        corner,
      );
      expect(vertHit.kind).toBe(HIT_KIND.Vertex);
      if (vertHit.kind === HIT_KIND.Vertex) expect(vertHit.featureId).toBe(childAId);
    });

    it('a FOCUS on ONE tree leaves an UNFOCUSED tree still aggregated (its child not pickable)', () => {
      const child1A = squareLeaf('f-c1a', 'v1a', 0, 0);
      const child1B = squareLeaf('f-c1b', 'v1b', 6, 0);
      const child2 = squareLeaf('f-c2', 'v2', 0, 20);
      const agg1Id = asFeatureId('f-agg1');
      const agg2Id = asFeatureId('f-agg2');
      const agg1 = createAggregateFeature(
        agg1Id,
        createBasicAttributes('f-agg1', 0, 0),
        color,
      );
      const agg2 = createAggregateFeature(
        agg2Id,
        createBasicAttributes('f-agg2', 0, 0),
        color,
      );
      let root = withAdded(project([]), { feature: agg1, vertices: [] }, 1000);
      root = withAdded(root, { feature: agg2, vertices: [] }, 1000);
      root = withAdded(root, { feature: withParentId(child1A.feature, agg1Id), vertices: child1A.vertices }, 1000);
      root = withAdded(root, { feature: withParentId(child1B.feature, agg1Id), vertices: child1B.vertices }, 1000);
      root = withAdded(root, { feature: withParentId(child2.feature, agg2Id), vertices: child2.vertices }, 1000);

      // agg1 だけ注目して開く。agg2 は全体の深さ0のまま畳まれている。
      const focusAgg1 = {
        globalDepth: 0,
        focus: { originId: agg1Id, depth: 5, emphasize: false },
      };
      const inChild2 = { lon: 2, lat: 22 };
      const hit = liveHitTestAt(
        { root, time, displayControl: focusAgg1, toScreen, point: toScreen(inChild2) },
        inChild2,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(agg2Id);
    });

    /** 共同体 → 連邦 → 2 国。連邦は後から作った形（地物の並びで 2 国より後ろ）。 */
    function threeLevel(): { root: DomainRoot; senId: Feature['id']; maliId: Feature['id'] } {
      const sen = squareLeaf('f-sen', 'vsen', 0, 0);
      const sud = squareLeaf('f-sud', 'vsud', 6, 0);
      const fcId = asFeatureId('f-fc');
      const maliId = asFeatureId('f-mali');
      const fc = createAggregateFeature(fcId, createBasicAttributes('f-fc', 0, 0), color);
      const mali = withParentId(
        createAggregateFeature(maliId, createBasicAttributes('f-mali', 0, 0), color),
        fcId,
      );
      let root = withAdded(project([]), { feature: fc, vertices: [] }, 1000);
      root = withAdded(root, { feature: withParentId(sen.feature, maliId), vertices: sen.vertices }, 1000);
      root = withAdded(root, { feature: withParentId(sud.feature, maliId), vertices: sud.vertices }, 1000);
      root = withAdded(root, { feature: mali, vertices: [] }, 1000);
      return { root, senId: sen.feature.id, maliId };
    }

    it('必ず描く: 深さ 0 で 2 段下の地物を選ぶと、押しても途中の上位領域でなくその地物', () => {
      const { root, senId } = threeLevel();
      const inSen = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        {
          root,
          time,
          displayControl: aggregatedControl,
          activeFeature: senId,
          toScreen,
          point: toScreen(inSen),
        },
        inSen,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(senId);
    });

    // 途中の集約地物を選んでいるときも同じ。深さ0・1では塗って描かれるので押しても上位領域へ
    // 移らず、深さ2では枠線だけになり当たらない（B128、設計案 §2.2 案A）。深さ2は下のテストで
    // 確認する。
    it.each([0, 1])('必ず描く: 深さ %i で途中の集約地物を選び、その中を押しても選んだまま', (depth) => {
      const { root, maliId } = threeLevel();
      const inSen = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        {
          root,
          time,
          displayControl: { globalDepth: depth, focus: { originId: null, depth: 0, emphasize: false } },
          activeFeature: maliId,
          toScreen,
          point: toScreen(inSen),
        },
        inSen,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(maliId);
    });

    it('B128: 深さ 2 で途中の集約地物を選んでいると、その中を押せば描かれている下位領域', () => {
      const { root, senId, maliId } = threeLevel();
      const inSen = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        {
          root,
          time,
          displayControl: { globalDepth: 2, focus: { originId: null, depth: 0, emphasize: false } },
          activeFeature: maliId,
          toScreen,
          point: toScreen(inSen),
        },
        inSen,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(senId);
    });
  });

  // 深さ0で描かれるのは集約形状なので、`drawnAreaAt` は隠れた子でなく集約地物を返す。開けば子を返す。
  // これはクリック選択・結合・所属変更の決まりである。末端地物を扱うツールは `leafAtPoint` と FR-113
  // の表示判定で集約地物の中の末端地物も直接対象にし、強調は同じ `leafShapeAt` から描く。
  describe('drawnAreaAt — 描画されている地物を返す (displayControl に従う, 単一真実源)', () => {
    function aggregateHierarchy(): {
      root: DomainRoot;
      aggId: Feature['id'];
      childAId: Feature['id'];
    } {
      const childA = squareLeaf('f-childA', 'vca', 0, 0);
      const childB = squareLeaf('f-childB', 'vcb', 6, 0);
      const aggId = asFeatureId('f-agg');
      const childAp = { feature: withParentId(childA.feature, aggId), vertices: childA.vertices };
      const childBp = { feature: withParentId(childB.feature, aggId), vertices: childB.vertices };
      const agg = createAggregateFeature(
        aggId,
        createBasicAttributes('f-agg', 0, 0),
        color,
      );
      let root = withAdded(project([]), { feature: agg, vertices: [] }, 1000);
      root = withAdded(root, childAp, 1000);
      root = withAdded(root, childBp, 1000);
      return { root, aggId, childAId: childAp.feature.id };
    }

    const aggregatedControl = {
      globalDepth: 0,
      focus: { originId: null, depth: 0, emphasize: false },
    };

    it('a click on a hidden child body resolves to the AGGREGATE, never the child leaf', () => {
      const { root, aggId } = aggregateHierarchy();
      const inChildA = { lon: 2, lat: 2 };
      const fid = drawnAreaAt(
        { root, time, displayControl: aggregatedControl },
        inChildA,
      );
      // 道具の対象を決める leafAtPoint はここで下位領域を返すが、描かれた面の判定は返さない。
      expect(fid).toBe(aggId);
    });

    it('expanded (N high enough) resolves the child LEAF (it is drawn on its own)', () => {
      const { root, childAId } = aggregateHierarchy();
      const expandedControl = {
        globalDepth: 5, // deeper than the children → they draw their OWN shape
        focus: { originId: null, depth: 0, emphasize: false },
      };
      const inChildA = { lon: 2, lat: 2 };
      const fid = drawnAreaAt(
        { root, time, displayControl: expandedControl },
        inChildA,
      );
      expect(fid).toBe(childAId);
    });

    it('returns null on empty space (no drawn area under the cursor)', () => {
      const { root } = aggregateHierarchy();
      const far = { lon: 50, lat: 50 };
      expect(drawnAreaAt({ root, time, displayControl: aggregatedControl }, far)).toBeNull();
    });
  });

  // 描画は表示範囲に重なる周回ごとに複製を描く。元の経度だけ調べると、複製が見えているのに
  // 掴めない。描いた周回と同じ範囲を調べる。
  // カメラを1周東（中心経度360）に置くと、経度0–4の地物は360–364の複製だけが見える。
  describe('±360° wrap-replica is grabbable (renderer/hit-test wrap parity)', () => {
    const wrapCamera: Camera = { centerLon: 360, centerLat: 2, zoom: 10 };
    const wrapViewport: Viewport = viewport;
    const wrapToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, wrapCamera, wrapViewport);
    const wrap = { camera: wrapCamera, viewport: wrapViewport };

    it('grabs a VERTEX shown only as a +360° replica', () => {
      const a = squareLeaf('f-a', 'va', 0, 0);
      const root = withAdded(project([]), a, 1000);
      const replicaCorner = wrapToScreen({ lon: 360, lat: 0 });
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: { x: replicaCorner.x + 1, y: replicaCorner.y - 1 } },
        // `screenToWorld` は経度約360を返し、複製の位置で判定する。
        screenToWorldFor({ x: replicaCorner.x + 1, y: replicaCorner.y - 1 }),
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) {
        expect(hit.featureId).toBe(a.feature.id);
        expect(hit.vertexId).toBe(asVertexId('va-0'));
      }
    });

    it('grabs an AREA BODY shown only as a +360° replica', () => {
      const a = squareLeaf('f-a', 'va', 0, 0);
      const root = withAdded(project([]), a, 1000);
      const replicaCentre = { lon: 362, lat: 2 };
      const screen = wrapToScreen(replicaCentre);
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: screen },
        screenToWorldFor(screen),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
    });

    it('grabs a POINT shown only as a +360° replica', () => {
      const p = pointShape('f-p', 'vp', 3, 3);
      const root = withAdded(project([]), p, 1000);
      const at = { lon: 363, lat: 3 };
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: wrapToScreen(at) },
        screenToWorldFor(wrapToScreen(at)),
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
    });

    it('grabs a LINE BODY (mid-segment) shown only as a +360° replica', () => {
      const ln = lineShape('f-l', 'vl', [
        [0, 2],
        [4, 2],
      ]);
      const root = withAdded(project([]), ln, 1000);
      const mid = { lon: 362, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: wrapToScreen(mid) },
        screenToWorldFor(wrapToScreen(mid)),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
    });

    it('grabs a deep zoom-out replica AREA BODY at +720° (turns are span-derived, not fixed ±1)', () => {
      // 表示範囲が2周を超えるまで縮小し、+2周の複製を調べる（±1周固定だと取りこぼす）。幅160°は、
      // 複製の中心が角から離れ、かつ各辺が180°以下で短い側の辺として解釈されないようにするため。
      const big = bigSquareLeaf('f-big', 'vbig', 0, -80, 160);
      const root = withAdded(project([]), big, 1000);
      const wideCamera: Camera = { centerLon: 820, centerLat: 0, zoom: 0.2 };
      const wideToScreen = (w: { lon: number; lat: number }) =>
        worldToScreen(w, wideCamera, wrapViewport);
      const wideWrap = { camera: wideCamera, viewport: wrapViewport };
      const replicaCentre = { lon: 800, lat: 0 };
      const screen = wideToScreen(replicaCentre);
      const hit = liveHitTestAt(
        { root, time, toScreen: wideToScreen, wrap: wideWrap, point: screen },
        worldToScreen2(screen, wideCamera),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(big.feature.id);
    });

    // 2つ目の多角形・0でない周回で当たるようにする。多角形の走査が先頭で止まっても、周回の走査が
    // 元の位置で止まっても外れる。
    it('grabs the SECOND polygon of a multi-polygon aggregate shown only as a +360° replica', () => {
      const childA = squareLeaf('f-mpa', 'vmpa', 0, 0);
      const childB = squareLeaf('f-mpb', 'vmpb', 6, 0);
      const aggId = asFeatureId('f-mpagg');
      const agg = createAggregateFeature(
        aggId,
        createBasicAttributes('f-mpagg', 0, 0),
        color,
      );
      let root = withAdded(project([]), { feature: agg, vertices: [] }, 1000);
      root = withAdded(root, { feature: withParentId(childA.feature, aggId), vertices: childA.vertices }, 1000);
      root = withAdded(root, { feature: withParentId(childB.feature, aggId), vertices: childB.vertices }, 1000);
      // 2つ目の多角形の複製の中心。頂点から離れているので本体の判定になる。
      const replicaCentre = { lon: 368, lat: 2 };
      const screen = wrapToScreen(replicaCentre);
      const hit = liveHitTestAt(
        {
          root,
          time,
          displayControl: { globalDepth: 0, focus: { originId: null, depth: 0, emphasize: false } },
          toScreen: wrapToScreen,
          wrap,
          point: screen,
        },
        screenToWorldFor(screen),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
    });
  });

  // 縮小し切ると描く周回は数万になる。全複製を調べるとポインター操作が止まるため、カーソルの
  // 判定範囲に入る複製だけに絞る。描かれた複製はそのまま当たる。
  describe('extreme zoom-out hit-test is bounded (bughunt2 tail-latency clamp)', () => {
    it('probes only a handful of replicas yet still grabs the on-screen one', () => {
      const p = pointShape('f-zp', 'vzp', 0, 0);
      const root = withAdded(project([]), p, 1000);
      // 表示範囲は約720万度で周回は数万になるが、掴み半径8pxはそのごく一部なので、絞り込みの
      // 効果がはっきり出る。
      const tinyCamera: Camera = { centerLon: 3_600_000, centerLat: 0, zoom: 5e-5 };
      const tinyViewport: Viewport = { widthCss: 360, heightCss: 360, devicePixelRatio: 1 };
      const drawnTurns = wrapTurnsForLonSpan(0, 0, tinyCamera, tinyViewport);
      expect(drawnTurns.length).toBeGreaterThan(10_000);
      let projections = 0;
      const countingToScreen = (w: { lon: number; lat: number }) => {
        projections += 1;
        return worldToScreen(w, tinyCamera, tinyViewport);
      };
      const wrap = { camera: tinyCamera, viewport: tinyViewport };
      // The replica nearest the camera centre is turn 10_000 (lon 3_600_000).
      const replica = { lon: 3_600_000, lat: 0 };
      const screen = worldToScreen(replica, tinyCamera, tinyViewport);
      const clickWorld = screenToWorld(screen, tinyCamera, tinyViewport);
      const hit = liveHitTestAt(
        { root, time, toScreen: countingToScreen, wrap, point: screen },
        { lon: clickWorld.lon, lat: clickWorld.lat },
      );

      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
      // 調べる数は周回の数でなくカーソルの判定範囲で決まる。点は頂点と本体の2回調べるので、全周回を
      // 調べると約2×周回数になる。その10分の1未満であることを確認する。
      expect(projections).toBeLessThan(drawnTurns.length / 10);
    });

    it('still returns EMPTY when no replica lands under the cursor (no false hit from the clamp)', () => {
      // 同じ縮小で、複製のどれからも離れた緯度を押す。絞り込みが誤った当たり判定を出さず、全周回を
      // 調べもしないことを確認する。
      const p = pointShape('f-zp2', 'vzp2', 0, 0);
      const root = withAdded(project([]), p, 1000);
      const tinyCamera: Camera = { centerLon: 3_600_000, centerLat: 0, zoom: 5e-5 };
      const tinyViewport: Viewport = { widthCss: 360, heightCss: 360, devicePixelRatio: 1 };
      const drawnTurns = wrapTurnsForLonSpan(0, 0, tinyCamera, tinyViewport);
      const wrap = { camera: tinyCamera, viewport: tinyViewport };
      let projections = 0;
      const countingToScreen = (w: { lon: number; lat: number }) => {
        projections += 1;
        return worldToScreen(w, tinyCamera, tinyViewport);
      };
      // 上端を押す。緯度が離れているので、経度によらず複製は掴み半径の外にある。
      const screen = { x: 180, y: 0 };
      const clickWorld = screenToWorld(screen, tinyCamera, tinyViewport);
      const hit = liveHitTestAt(
        { root, time, toScreen: countingToScreen, wrap, point: screen },
        { lon: clickWorld.lon, lat: clickWorld.lat },
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
      expect(projections).toBeLessThan(drawnTurns.length / 10);
    });
  });

  // 解決できない頂点を含む線は描かれない。残った端点・区間だけ調べると、見えない線が選べてしまう。3
  // 頂点の線の中央の頂点を欠けさせて確かめる。
  describe('partially-resolvable line (renderer/hit-test all-or-nothing parity)', () => {
    function dropVertex(root: DomainRoot, vid: ReturnType<typeof asVertexId>): DomainRoot {
      return {
        ...root,
        histories: root.histories.map((h) => ({
          ...h,
          series: {
            ...h.series,
            entries: h.series.entries.map((e) => {
              const survivors: Vertex[] = [];
              for (const v of e.anchor.snapshot.vertices.byId.values()) {
                if (v.id !== vid) survivors.push(v);
              }
              return {
                ...e,
                anchor: {
                  ...e.anchor,
                  snapshot: {
                    ...e.anchor.snapshot,
                    vertices: createVertexStore(survivors),
                  },
                },
              };
            }),
          },
        })),
      };
    }

    function corruptLineRoot(): DomainRoot {
      const ln = lineShape('f-corrupt', 'vcl', [
        [0, 2],
        [2, 2], // middle vertex — this one we drop
        [4, 2],
      ]);
      const committed = withAdded(project([]), ln, 1000);
      const root = dropVertex(committed, asVertexId('vcl-1'));
      return root;
    }

    it('does NOT select the line via a surviving ENDPOINT vertex', () => {
      const root = corruptLineRoot();
      // 残った端点 (0,2) を押す。候補に入っていれば、見えない線の頂点として当たってしまう。
      const endpoint = { lon: 0, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(endpoint) },
        endpoint,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });

    it('a FULLY-resolvable line IS still selectable (no regression)', () => {
      const ln = lineShape('f-ok', 'vok', [
        [0, 2],
        [2, 2],
        [4, 2],
      ]);
      const root = withAdded(project([]), ln, 1000);
      const endpoint = { lon: 0, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(endpoint) },
        endpoint,
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(ln.feature.id);
    });
  });

  // 頂点が1つだけの線は描かれない。その頂点を候補に入れると、見えない線が選べてしまう。描画と共通の
  // `isDrawableLineVertexCount`（2以上）で、本体も頂点も候補に出さない。
  describe('degenerate 1-vertex line (renderer/hit-test minimum-vertex parity)', () => {
    function soloLineRoot(): DomainRoot {
      const ln = lineShape('f-solo', 'vsolo', [[2, 2]]);
      expect(ln.feature.kind === 'line' && ln.feature.vertexIds.length).toBe(1);
      return withAdded(project([]), ln, 1000);
    }

    it('does NOT select the line via its single (invisible) VERTEX', () => {
      const root = soloLineRoot();
      const at = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(at) },
        at,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });
  });
});

describe('multiPolygonLonSpan memoization (bughunt3 #medium)', () => {
  // 形の配列の参照をキーに経度範囲をキャッシュする（製品側 `live-hit-test.ts` の `lonSpanCache`）。
  // 同じ参照では同じ結果を返し、新しい参照では計算し直すので、古い範囲を返さない。
  it('caches the span per shape reference without serving a stale value', () => {
    const shape: GeoMultiPolygon = [
      [
        [
          { lon: -10, lat: -5 },
          { lon: 20, lat: -5 },
          { lon: 20, lat: 15 },
          { lon: -10, lat: 15 },
        ],
        // A hole ring INSIDE the outer lon range (must not widen the span).
        [
          { lon: 0, lat: 0 },
          { lon: 5, lat: 0 },
          { lon: 5, lat: 5 },
        ],
      ],
      // A second disjoint piece that DOES widen the span to lon=50 (片落とし禁止 教訓 5.1).
      [
        [
          { lon: 40, lat: 30 },
          { lon: 50, lat: 30 },
          { lon: 50, lat: 35 },
        ],
      ],
    ];
    const expected = { min: -10, max: 50 };
    const first = multiPolygonLonSpan(shape);
    expect(first).toEqual(expected);
    expect(multiPolygonLonSpan(shape)).toBe(first);

    const cloned: GeoMultiPolygon = shape.map((piece) =>
      piece.map((ring) => ring.map((c) => ({ ...c }))),
    );
    const cloneSpan = multiPolygonLonSpan(cloned);
    expect(cloneSpan).toEqual(expected);
    expect(cloneSpan).not.toBe(first);

    // 空の形は `undefined` を覚える（教訓 5.18）。覚えた値として扱い、計算し直さない。
    const empty: GeoMultiPolygon = [];
    expect(multiPolygonLonSpan(empty)).toBeUndefined();
    expect(multiPolygonLonSpan(empty)).toBeUndefined();
  });
});

// FR-87: 選択中の地物の辺中点は、頂点の次・本体の前に調べる。選択していない地物には出ない。
describe('liveHitTestAt — active-feature edge-midpoint handles (FR-87)', () => {
  const time = timePointYear(1000);

  it('returns an EDGE hit at a leaf edge midpoint of the ACTIVE feature (ring + endpoints)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const mid = { lon: 2, lat: 0 };
    const hit = liveHitTestAt(
      { root, time, toScreen, point: toScreen(mid), activeFeature: a.feature.id },
      mid,
    );
    expect(hit.kind).toBe(HIT_KIND.Edge);
    if (hit.kind === HIT_KIND.Edge) {
      expect(hit.featureId).toBe(a.feature.id);
      expect(hit.startVertexId).toBe(asVertexId('va-0'));
      expect(hit.endVertexId).toBe(asVertexId('va-1'));
      expect(hit.ringId).toBe(asRingId('r-f-a'));
    }
  });

  it('does NOT return an edge hit when the feature is not the active feature', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const other = squareLeaf('f-b', 'vb', 20, 0);
    const root = withAdded(withAdded(project([]), a, 1000), other, 1000);
    // 下辺の中点 (2,0) から 3px。面 a を選んでいれば、その辺に当たる。
    const nearMid = { lon: 2, lat: 0.3 };
    const kindWith = (activeFeature: FeatureId | null) =>
      liveHitTestAt({ root, time, toScreen, point: toScreen(nearMid), activeFeature }, nearMid);
    expect(kindWith(a.feature.id).kind).toBe(HIT_KIND.Edge);
    for (const active of [null, other.feature.id]) {
      expect(kindWith(active)).toMatchObject({ kind: HIT_KIND.FeatureBody, featureId: a.feature.id });
    }
  });

  it('prefers a VERTEX over an edge midpoint within the same radius (頂点優先)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const input = { root, time, toScreen: smallScale, point: smallScale(NEAR_BOTH), activeFeature: a.feature.id };
    expect(liveHitTestAt(input, NEAR_BOTH)).toMatchObject({ kind: HIT_KIND.Vertex, vertexId: asVertexId('va-0') });
    // 頂点を候補から外すと、同じ点で辺に当たる。
    const excludeVertexIds = new Set(a.vertices.map((v) => v.id));
    expect(liveHitTestAt({ ...input, excludeVertexIds }, NEAR_BOTH).kind).toBe(HIT_KIND.Edge);
  });

  it('returns an EDGE hit for a LINE active feature (no ringId)', () => {
    const ln = lineShape('f-l', 'vl', [
      [0, 0],
      [10, 0],
    ]);
    const root = withAdded(project([]), ln, 1000);
    const mid = { lon: 5, lat: 0 };
    const hit = liveHitTestAt(
      { root, time, toScreen, point: toScreen(mid), activeFeature: ln.feature.id },
      mid,
    );
    expect(hit.kind).toBe(HIT_KIND.Edge);
    if (hit.kind === HIT_KIND.Edge) {
      expect(hit.startVertexId).toBe(asVertexId('vl-0'));
      expect(hit.endVertexId).toBe(asVertexId('vl-1'));
      expect('ringId' in hit).toBe(false);
    }
  });
});

// 集約で省略された選択中の末端地物も、自身の頂点ハンドルは描かれる（`computeHandles`）。頂点も
// 辺中点（FR-87）と同じくその位置で掴めるようにし、選択していない省略された末端地物は掴めない。
describe('liveHitTestAt — aggregation-omitted ACTIVE leaf vertex handles (active-leaf-handles-draw-hit)', () => {
  const time = timePointYear(1000);
  const aggregatedControl = {
    globalDepth: 0,
    focus: { originId: null, depth: 0, emphasize: false },
  };

  function aggregateHierarchy(): {
    root: DomainRoot;
    aggId: Feature['id'];
    childAId: Feature['id'];
    childBId: Feature['id'];
  } {
    const childA = squareLeaf('f-childA', 'vca', 0, 0);
    const childB = squareLeaf('f-childB', 'vcb', 6, 0);
    const aggId = asFeatureId('f-agg');
    const childAp = { feature: withParentId(childA.feature, aggId), vertices: childA.vertices };
    const childBp = { feature: withParentId(childB.feature, aggId), vertices: childB.vertices };
    const agg = createAggregateFeature(
      aggId,
      createBasicAttributes('f-agg', 0, 0),
      color,
    );
    let root = withAdded(project([]), { feature: agg, vertices: [] }, 1000);
    root = withAdded(root, childAp, 1000);
    root = withAdded(root, childBp, 1000);
    return { root, aggId, childAId: childAp.feature.id, childBId: childBp.feature.id };
  }

  it('grabs the DRAWN vertex handle of an omitted ACTIVE leaf (its child is not verdict-Real)', () => {
    const { root, childAId } = aggregateHierarchy();
    const corner = { lon: 4, lat: 4 };
    const hit = liveHitTestAt(
      {
        root,
        time,
        displayControl: aggregatedControl,
        toScreen,
        point: toScreen(corner),
        activeFeature: childAId,
      },
      corner,
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) {
      expect(hit.featureId).toBe(childAId);
      expect(hit.vertexId).toBe(asVertexId('vca-2'));
    }
  });

  it('B1290: 候補一覧にも省略されたアクティブ地物の頂点を含める', () => {
    const { root, childAId, childBId } = aggregateHierarchy();
    const corner = { lon: 4, lat: 4 };
    const input = { root, time, displayControl: aggregatedControl, toScreen,
      point: toScreen(corner), activeFeature: childAId };
    expect(verticesNearPoint(input, corner)).toEqual([
      {featureId: childAId, vertexId: asVertexId('vca-2'), distancePx: 0},
    ]);
    expect(verticesNearPoint({...input, activeFeature: childBId}, corner)).toEqual([]);
    expect(verticesNearPoint({...input, handlesDrawn: false}, corner)).toEqual([]);
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, childAId, true);
    expect(verticesNearPoint({...input, filter: hidden}, corner)).toEqual([]);
    const ordinary = verticesNearPoint({...input, displayControl: {...aggregatedControl, globalDepth: 1}}, corner);
    expect(ordinary.filter(v => v.vertexId === asVertexId('vca-2'))).toHaveLength(1);
  });

  it('B1290: 独立した点と同じ画面位置にある選択面の角を区別する', () => {
    const {root: hierarchy,childAId} = aggregateHierarchy();
    const marker = pointShape('independent', 'vp', 4, 4);
    const root = withAdded(hierarchy, marker, 1000);
    const at = {lon: 4, lat: 4};
    const input = {root,time,point:toScreen(at),toScreen,activeFeature:childAId,displayControl:aggregatedControl};
    for (const indexed of [false,true]) {
      setHitIndexEnabledForTest(indexed);
      try {
        expect(new Set(verticesNearPoint(input,at).map(v=>v.vertexId)))
          .toEqual(new Set([asVertexId('vca-2'),asVertexId('vp')]));
        expect(verticesNearPoint({...input,vertexOwnerKind:'point'},at).map(v=>v.vertexId)).toEqual([asVertexId('vp')]);
        expect(verticesNearPoint({...input,excludeVertexIds:new Set([asVertexId('vp')])},at).map(v=>v.vertexId))
          .toEqual([asVertexId('vca-2')]);
      } finally { setHitIndexEnabledForTest(true); }
    }
  });

  it('B1290: 省略された選択面の二角が同じ範囲に入れば、両方を候補に出す', () => {
    const {root,childAId} = aggregateHierarchy();
    const midpoint = {lon: 2, lat: 0};
    const scale = (p: {lon:number;lat:number}) => ({x:p.lon*3,y:-p.lat*3});
    const input = { root,time,displayControl:aggregatedControl,activeFeature:childAId,
      point:scale(midpoint),toScreen:scale };
    expect(verticesNearPoint(input,midpoint).map(v=>v.vertexId)).toEqual([asVertexId('vca-0'),asVertexId('vca-1')]);
  });

  it('does NOT grab a NON-active omitted leaf vertex (falls to the aggregate body — no over-grab)', () => {
    const { root, aggId, childAId } = aggregateHierarchy();
    // 子Bの角 (6,0) のすぐ内側（約2.8px）。子Bは省略されていて選択中でもないので頂点は掴めず、
    // 描かれている集約地物の本体に当たる。
    const corner = { lon: 6.2, lat: 0.2 };
    const hit = liveHitTestAt(
      {
        root,
        time,
        displayControl: aggregatedControl,
        toScreen,
        point: toScreen(corner),
        activeFeature: childAId,
      },
      corner,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
  });

  it('a VERTEX of the omitted active leaf still wins over its own EDGE midpoint (頂点優先)', () => {
    const { root, childAId } = aggregateHierarchy();
    const input = {
      root,
      time,
      displayControl: aggregatedControl,
      toScreen: smallScale,
      point: smallScale(NEAR_BOTH),
      activeFeature: childAId,
    };
    expect(liveHitTestAt(input, NEAR_BOTH)).toMatchObject({
      kind: HIT_KIND.Vertex,
      featureId: childAId,
      vertexId: asVertexId('vca-0'),
    });
    // 頂点を候補から外すと、同じ点で辺に当たる。
    const excludeVertexIds = new Set(['vca-0', 'vca-1', 'vca-2', 'vca-3'].map(asVertexId));
    expect(liveHitTestAt({ ...input, excludeVertexIds }, NEAR_BOTH).kind).toBe(HIT_KIND.Edge);
  });
});

function screenToWorldFor(s: { x: number; y: number }): { lon: number; lat: number } {
  const w = screenToWorld(s, { centerLon: 360, centerLat: 2, zoom: 10 }, {
    widthCss: 200,
    heightCss: 200,
    devicePixelRatio: 1,
  });
  return { lon: w.lon, lat: w.lat };
}

function worldToScreen2(
  s: { x: number; y: number },
  cam: Camera,
): { lon: number; lat: number } {
  const w = screenToWorld(s, cam, { widthCss: 200, heightCss: 200, devicePixelRatio: 1 });
  return { lon: w.lon, lat: w.lat };
}

// FR-80: 矩形はクリックと同じ掴める頂点を数える。持ち主は1つだけ返す（FR-81）。
describe('verticesInRectangle (FR-80 rubber-band)', () => {
  const time = timePointYear(1000);

  it('returns the vertices of a leaf inside the world box', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    // A box that encloses the two lower corners (0,0) and (4,0) but not the upper ones.
    const hit = verticesInRectangle({ root, time }, { lon: -1, lat: -1 }, { lon: 5, lat: 1 });
    expect(hit).not.toBeNull();
    expect(hit!.ownerFeatureId).toBe(a.feature.id);
    expect(hit!.vertexIds).toEqual(new Set([asVertexId('va-0'), asVertexId('va-1')]));
  });

  it('returns all four corners when the box encloses the whole leaf (corner order agnostic)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    // Opposite corners given in a non-min/max order (the box is normalized internally).
    const hit = verticesInRectangle({ root, time }, { lon: 5, lat: 5 }, { lon: -1, lat: -1 });
    expect(hit).not.toBeNull();
    expect(hit!.vertexIds).toEqual(
      new Set([
        asVertexId('va-0'),
        asVertexId('va-1'),
        asVertexId('va-2'),
        asVertexId('va-3'),
      ]),
    );
  });

  it('returns null when the box contains no vertex (教訓 5.18 nothing-inside)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const hit = verticesInRectangle({ root, time }, { lon: 50, lat: 50 }, { lon: 60, lat: 60 });
    expect(hit).toBeNull();
  });

  it('returns only ONE owner when the box spans vertices of two features (FR-81)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 10, 0);
    let root = withAdded(project([]), a, 1000);
    root = withAdded(root, b, 1000);
    const hit = verticesInRectangle({ root, time }, { lon: -1, lat: -1 }, { lon: 20, lat: 5 });
    expect(hit).not.toBeNull();
    const ownerId = hit!.ownerFeatureId;
    expect([a.feature.id, b.feature.id]).toContain(ownerId);
    const ownerPrefix = ownerId === a.feature.id ? 'va' : 'vb';
    for (const v of hit!.vertexIds) expect(String(v).startsWith(ownerPrefix)).toBe(true);
  });

  describe('境を共有する 2 つの面情報（FR-80）', () => {
    // A = [0,10]×[0,10]、B = [10,20]×[0,10]。(10,0) と (10,10) は共有頂点である。
    const vertex = (name: string, lon: number, lat: number) =>
      createVertex(asVertexId(name), { lon, lat });
    const shared = [vertex('s-0', 10, 0), vertex('s-1', 10, 10)] as const;
    const leaf = (id: string, vertices: Vertex[]): { feature: LeafFeature; vertices: Vertex[] } => ({
      feature: createLeafFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 0),
        color,
        createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
      ),
      vertices,
    });
    const a = leaf('f-a', [vertex('a-0', 0, 0), shared[0], shared[1], vertex('a-1', 0, 10)]);
    const b = leaf('f-b', [shared[0], vertex('b-0', 20, 0), vertex('b-1', 20, 10), shared[1]]);
    const root = withAdded(withAdded(project([]), a, 1000), b, 1000);
    const around = (lon0: number, lon1: number) =>
      [{ lon: lon0, lat: -1 }, { lon: lon1, lat: 11 }] as const;
    const ids = (...names: string[]) => new Set(names.map(asVertexId));

    it.each([
      ['A', a, around(-1, 11), ids('a-0', 'a-1', 's-0', 's-1')],
      ['B', b, around(9, 21), ids('b-0', 'b-1', 's-0', 's-1')],
    ] as const)('選択中の %s を囲むと、共有頂点も含めてその面の頂点を選ぶ', (_name, own, box, expected) => {
      const hit = verticesInRectangle(
        { root, time, activeFeature: own.feature.id },
        box[0],
        box[1],
      );
      expect(hit).toEqual({ ownerFeatureId: own.feature.id, vertexIds: expected });
    });

    it('頂点選択の持ち主だけがあるときも、その地物の頂点を選ぶ（Shift で追加できる）', () => {
      const [from, to] = around(9, 11);
      const hit = verticesInRectangle({ root, time, vertexOwner: b.feature.id }, from, to);
      expect(hit).toEqual({ ownerFeatureId: b.feature.id, vertexIds: ids('s-0', 's-1') });
    });

    it('選択中の地物の頂点が範囲に無ければ、範囲にある地物の頂点を選ぶ', () => {
      const [from, to] = around(19, 21);
      const hit = verticesInRectangle({ root, time, activeFeature: a.feature.id }, from, to);
      expect(hit).toEqual({ ownerFeatureId: b.feature.id, vertexIds: ids('b-0', 'b-1') });
    });
  });

  // 矩形も描かれた複製の経度で比べる。保存された経度だけと比べると、+360°複製を囲んでも何も
  // 選ばれない。矩形の角は複製の連続経度（約360–364）で渡される。
  describe('±360° wrap-replica is rubber-band selectable (rectangle/click wrap parity)', () => {
    const wrapCamera: Camera = { centerLon: 360, centerLat: 2, zoom: 10 };
    const wrapViewport: Viewport = viewport;
    const wrapToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, wrapCamera, wrapViewport);
    const wrap = { camera: wrapCamera, viewport: wrapViewport };

    it('a box around a +360° replica selects the leaf (same set the click hit-test grabs)', () => {
      const a = squareLeaf('f-a', 'va', 0, 0);
      const root = withAdded(project([]), a, 1000);
      const hit = verticesInRectangle(
        { root, time, wrap },
        { lon: 359, lat: -1 },
        { lon: 365, lat: 5 },
      );
      expect(hit).not.toBeNull();
      expect(hit!.ownerFeatureId).toBe(a.feature.id);
      expect(hit!.vertexIds).toEqual(
        new Set([
          asVertexId('va-0'),
          asVertexId('va-1'),
          asVertexId('va-2'),
          asVertexId('va-3'),
        ]),
      );
      // PARITY: the click hit-test grabs the SAME (0,0)-corner replica at lon 360.
      const replicaCorner = wrapToScreen({ lon: 360, lat: 0 });
      const clickHit = liveHitTestAt(
        {
          root,
          time,
          toScreen: wrapToScreen,
          wrap,
          point: { x: replicaCorner.x + 1, y: replicaCorner.y - 1 },
        },
        screenToWorldFor({ x: replicaCorner.x + 1, y: replicaCorner.y - 1 }),
      );
      expect(clickHit.kind).toBe(HIT_KIND.Vertex);
      if (clickHit.kind === HIT_KIND.Vertex) {
        expect(hit!.vertexIds.has(clickHit.vertexId)).toBe(true);
      }
    });

    it('does NOT over-select: a box around the replica does not grab a canonical-only vertex', () => {
      const a = squareLeaf('f-a', 'va', 0, 0);
      const root = withAdded(project([]), a, 1000);
      const hit = verticesInRectangle(
        { root, time, wrap },
        { lon: 359, lat: -1 },
        { lon: 361, lat: 1 },
      );
      expect(hit).not.toBeNull();
      expect(hit!.vertexIds).toEqual(new Set([asVertexId('va-0')]));
    });

    it('unpanned box still selects by canonical lon (no regression when a wrap frame is present)', () => {
      const a = squareLeaf('f-a', 'va', 0, 0);
      const root = withAdded(project([]), a, 1000);
      // 元の位置が見えているときは、ずれ0の複製が矩形に入る。
      const canonicalWrap = { camera, viewport };
      const hit = verticesInRectangle(
        { root, time, wrap: canonicalWrap },
        { lon: -1, lat: -1 },
        { lon: 5, lat: 5 },
      );
      expect(hit).not.toBeNull();
      expect(hit!.vertexIds).toEqual(
        new Set([
          asVertexId('va-0'),
          asVertexId('va-1'),
          asVertexId('va-2'),
          asVertexId('va-3'),
        ]),
      );
    });
  });
});

// FR-113: 表示条件で隠れた地物は選べず、下に描かれたものに当たる。再表示すれば選べる。
describe('liveHitTestAt — FR-113 display filter (hidden features are click-through)', () => {
  const time = timePointYear(1000);

  it('種別オフ: hiding the POINT over an area makes the click fall through to the AREA body', () => {
    const area = bigSquareLeaf('f-area', 'var', 0, 0, 10);
    const point = pointShape('f-pt', 'vpt', 5, 5);
    let root = withAdded(project([]), area, 1000);
    root = withAdded(root, point, 1000);
    const at = { lon: 5, lat: 5 };

    const plain = liveHitTestAt({ root, time, toScreen, point: toScreen(at) }, at);
    expect(plain.kind).toBe(HIT_KIND.Vertex);
    if (plain.kind === HIT_KIND.Vertex) expect(plain.featureId).toBe(point.feature.id);

    const filter = setKindVisible(DEFAULT_FILTER_STATE, FEATURE_KIND_AXIS.Point, false);
    const hit = liveHitTestAt({ root, time, toScreen, filter, point: toScreen(at) }, at);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(area.feature.id);
  });

  // 現状.md B42: 共有頂点の索引は最初の持ち主しか保持しない。その持ち主が隠れていても、見えている
  // 別の地物が同じ頂点を参照していれば、その頂点は見えていて掴める（描かれている == 掴める）。
  describe('共有頂点の最初の持ち主が隠れている（B42）', () => {
    const shared = (): { root: DomainRoot; hiddenId: Feature['id']; visibleId: Feature['id']; at: { lon: number; lat: number } } => {
      const a = squareLeaf('f-a', 'va', 0, 0); // [0,4]×[0,4]。隣と (4,0)・(4,4) を共有する
      const bVertices = [
        a.vertices[1]!,
        createVertex(asVertexId('vb-1'), { lon: 8, lat: 0 }),
        createVertex(asVertexId('vb-2'), { lon: 8, lat: 4 }),
        a.vertices[2]!,
      ];
      const b = {
        feature: createLeafFeature(
          asFeatureId('f-b'),
          createBasicAttributes('f-b', 0, 0),
          color,
          createShape([createTerritoryRing(asRingId('r-f-b'), bVertices.map((v) => v.id))]),
        ),
        vertices: bVertices,
      };
      const root = withAdded(withAdded(project([]), a, 1000), b, 1000);
      return { root, hiddenId: a.feature.id, visibleId: b.feature.id, at: { lon: 4, lat: 0 } };
    };

    it('クリック: 見えている地物の頂点として当たる（索引あり）', () => {
      const { root, hiddenId, visibleId, at } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      const hit = liveHitTestAt({ root, time, toScreen, filter, point: toScreen(at) }, at);
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) {
        expect(hit.featureId).toBe(visibleId);
        expect(hit.vertexId).toBe(asVertexId('va-1'));
      }
    });

    it('クリック: 索引を使わない全走査でも同じ', () => {
      const { root, hiddenId, visibleId, at } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      setHitIndexEnabledForTest(false);
      try {
        const hit = liveHitTestAt({ root, time, toScreen, filter, point: toScreen(at) }, at);
        expect(hit.kind).toBe(HIT_KIND.Vertex);
        if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(visibleId);
      } finally {
        setHitIndexEnabledForTest(true);
      }
    });

    it('候補の一覧にも、見えている地物の頂点として出る', () => {
      const { root, hiddenId, visibleId, at } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      const near = verticesNearPoint({ root, time, toScreen, filter, point: toScreen(at) }, at);
      expect(near.map((c) => [c.featureId, c.vertexId])).toEqual([[visibleId, asVertexId('va-1')]]);
    });

    it('範囲選択にも、見えている地物の頂点として入る', () => {
      const { root, hiddenId, visibleId } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      const rect = verticesInRectangle({ root, time, filter }, { lon: 3.5, lat: -0.5 }, { lon: 4.5, lat: 0.5 });
      expect(rect?.ownerFeatureId).toBe(visibleId);
      expect([...(rect?.vertexIds ?? [])]).toEqual([asVertexId('va-1')]);
    });

    it('選択の見直しと素性欄・右クリックの分類が読む持ち主も、見えている地物（B42 の残り、§5.44）', () => {
      const { root, hiddenId, visibleId } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      const resolution = resolveDisplayFor(root, time, DEFAULT_DISPLAY_CONTROL);
      // 当たり判定が引く表と同じ 1 本。
      expect(vertexOwnersUnderFilter(resolution, filter).get(asVertexId('va-1'))).toBe(visibleId);
      // 絞り込みが効いていなければ最初の持ち主（索引そのもの）。
      expect(vertexOwnersUnderFilter(resolution, DEFAULT_FILTER_STATE)).toBe(resolution.owners);
      // 選択の見直しが読む口（store へ注入する本物）。
      const resolver = createLiveGrabbabilityResolver(() => root);
      expect(resolver.displayOwnersAt(time, DEFAULT_DISPLAY_CONTROL, filter).ownerOf(asVertexId('va-1'))).toBe(visibleId);
      expect(resolver.displayOwnersAt(time, DEFAULT_DISPLAY_CONTROL, DEFAULT_FILTER_STATE).ownerOf(asVertexId('va-1'))).toBe(hiddenId);
    });

    it('隠れている地物しか引いていない頂点は、これまでどおり当たらない', () => {
      const { root, hiddenId } = shared();
      const filter = setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true);
      const at = { lon: 0, lat: 0 };
      const hit = liveHitTestAt({ root, time, toScreen, filter, point: toScreen(at) }, at);
      expect(hit.kind).not.toBe(HIT_KIND.Vertex);
    });

    it('両方隠すと当たらない', () => {
      const { root, hiddenId, visibleId, at } = shared();
      const filter = setIndividualHidden(
        setIndividualHidden(DEFAULT_FILTER_STATE, hiddenId, true),
        visibleId,
        true,
      );
      const hit = liveHitTestAt({ root, time, toScreen, filter, point: toScreen(at) }, at);
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });
  });

  it('再表示: un-hiding a feature makes it selectable again (復活)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    expect(
      liveHitTestAt({ root, time, toScreen, filter: hidden, point: toScreen(centre) }, centre).kind,
    ).toBe(HIT_KIND.Empty);
    const shown = setIndividualHidden(hidden, a.feature.id, false);
    const hit = liveHitTestAt({ root, time, toScreen, filter: shown, point: toScreen(centre) }, centre);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  // B7／設計書 §D.6 規則1・3: 選択中の地物と親までの経路は必ず描く。当たり判定が表示条件だけを
  // 見ると、見えているのに掴めず親が選ばれる。
  it('必ず描く: 隠れていても「選んでいる」地物は本体を掴める（手直し B7 / §D.6）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);

    // 選んでいないときは掴めない（隠れているとはそういうこと）。
    expect(
      liveHitTestAt({ root, time, toScreen, filter, point: toScreen(centre) }, centre).kind,
    ).toBe(HIT_KIND.Empty);

    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: a.feature.id, point: toScreen(centre) },
      centre,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('必ず描く: 選んでいるのが別の地物なら、隠れているものは掴めないまま', () => {
    // 必ず描く集合は選択から決まるので、別のものを選んでいるあいだは隠れたままである。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 20, 20);
    let root = withAdded(project([]), a, 1000);
    root = withAdded(root, b, 1000);
    const centre = { lon: 2, lat: 2 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: b.feature.id, point: toScreen(centre) },
      centre,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('F2: a hidden ACTIVE feature exposes NO grabbable handles (activeHandles gated)', () => {
    // 省略された選択中の末端地物のハンドルは調べる（FR-87）が、表示条件で隠れた選択中の地物は
    // ハンドルを出さない。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const corner = { lon: 0, lat: 0 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: a.feature.id, point: toScreen(corner) },
      corner,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });
});

// B128: 選んでいる地物の上位領域は、今の深さで描かれていなければ枠線だけで示し、押しても
// 選ばれない（設計案 §2.2 案A）。塗って示すと、横の地物を押しても上位領域が選ばれる。
// 今の深さで描かれているものは、選択によって覆われない。
describe('liveHitTestAt — B128: 選んでいる地物の上位領域は押しても選ばれない', () => {
  const time = timePointYear(1000);

  /** 集約地物 agg の下に A [0,4]² と B [6,10]×[0,4]。 */
  function twoLevel(): { root: DomainRoot; agg: FeatureId; a: FeatureId; b: FeatureId } {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 6, 0);
    const agg = asFeatureId('f-agg');
    let root = withAdded(
      project([]),
      { feature: createAggregateFeature(agg, createBasicAttributes('f-agg', 0, 0), color), vertices: [] },
      1000,
    );
    root = withAdded(root, { feature: withParentId(a.feature, agg), vertices: a.vertices }, 1000);
    root = withAdded(root, { feature: withParentId(b.feature, agg), vertices: b.vertices }, 1000);
    return { root, agg, a: a.feature.id, b: b.feature.id };
  }

  /**
   * 3 段: 連邦 fed の下に 共和国 rep（集約地物。S1 [0,4]²・S2 [6,10]×[0,4]）と王国 nor
   * （末端地物 [20,24]×[0,4]）。深さ 1 では rep が集約の形、nor が自分の形で描かれる。
   */
  function threeLevel(): {
    root: DomainRoot;
    fed: FeatureId;
    rep: FeatureId;
    nor: FeatureId;
    s1: FeatureId;
    s2: FeatureId;
  } {
    const s1 = squareLeaf('f-s1', 'v1', 0, 0);
    const s2 = squareLeaf('f-s2', 'v2', 6, 0);
    const nor = squareLeaf('f-nor', 'vn', 20, 0);
    const fed = asFeatureId('f-fed');
    const rep = asFeatureId('f-rep');
    let root = withAdded(
      project([]),
      { feature: createAggregateFeature(fed, createBasicAttributes('f-fed', 0, 0), color), vertices: [] },
      1000,
    );
    root = withAdded(
      root,
      {
        feature: withParentId(
          createAggregateFeature(rep, createBasicAttributes('f-rep', 0, 0), color),
          fed,
        ),
        vertices: [],
      },
      1000,
    );
    root = withAdded(root, { feature: withParentId(s1.feature, rep), vertices: s1.vertices }, 1000);
    root = withAdded(root, { feature: withParentId(s2.feature, rep), vertices: s2.vertices }, 1000);
    root = withAdded(root, { feature: withParentId(nor.feature, fed), vertices: nor.vertices }, 1000);
    return { root, fed, rep, nor: nor.feature.id, s1: s1.feature.id, s2: s2.feature.id };
  }

  const depth = (n: number): DisplayControlInput => ({
    globalDepth: n,
    focus: { originId: null, depth: 0, emphasize: false },
  });
  const IN_A = { lon: 2, lat: 2 };
  const IN_B = { lon: 8, lat: 2 };
  const IN_NOR = { lon: 22, lat: 2 };

  function bodyAt(
    root: DomainRoot,
    displayControl: DisplayControlInput,
    activeFeature: FeatureId | null,
    at: { lon: number; lat: number },
  ): FeatureId | null {
    const hit = liveHitTestAt({ root, time, toScreen, displayControl, activeFeature, point: toScreen(at) }, at);
    return hit.kind === HIT_KIND.FeatureBody ? hit.featureId : null;
  }

  // 設計案 §2.2 の案 A の表を 1 行ずつ。
  it('深さ 1・A を選んでいる・横の B を押す → B（上位領域ではない）', () => {
    const { root, a, b } = twoLevel();
    expect(bodyAt(root, depth(1), a, IN_B)).toBe(b);
  });

  // 重ね順を誤ると、深さ 1 で下位領域を選んだとき、必ず描く経路にある上位領域が選んだ面の上に
  // 重なり、選んだ面を押し直すと上位領域が選ばれる。当たり判定は描画と同じ重ね順（設計書 §D.6 の
  // 規則 3）で判定する。
  it('深さ 1・A を選んでいる・A そのものを押す → A のまま', () => {
    const { root, a } = twoLevel();
    expect(bodyAt(root, depth(1), a, IN_A)).toBe(a);
  });

  it('深さ 1・集約地物を（一覧から）選んでいる・A を押す → A', () => {
    const { root, agg, a } = twoLevel();
    expect(bodyAt(root, depth(1), agg, IN_A)).toBe(a);
  });

  it('深さ 0・選択なし・A を押す → 集約地物（今までどおり）', () => {
    const { root, agg } = twoLevel();
    expect(bodyAt(root, depth(0), null, IN_A)).toBe(agg);
  });

  it('深さ 0・A を（一覧から）選んでいる・B を押す → 集約地物、A を押す → A', () => {
    const { root, agg, a } = twoLevel();
    expect(bodyAt(root, depth(0), a, IN_B)).toBe(agg);
    // 深さ 0 で畳まれている A は、選んでいるあいだ自分の形で塗って描くので掴める（B7）。
    expect(bodyAt(root, depth(0), a, IN_A)).toBe(a);
  });

  it('「この地物の上下だけ見る」で開いた集約地物の中でも、横の B を押せば B', () => {
    const { root, agg, a, b } = twoLevel();
    const focused = { globalDepth: 0, focus: { originId: agg, depth: 1, emphasize: false } };
    expect(bodyAt(root, focused, a, IN_B)).toBe(b);
  });

  it('途中の集約地物（共和国）を選んでいる・横の王国を押す → 王国（連邦ではない）', () => {
    const { root, rep, nor } = threeLevel();
    expect(bodyAt(root, depth(1), rep, IN_NOR)).toBe(nor);
    expect(bodyAt(root, depth(1), rep, IN_A)).toBe(rep);
  });

  it('深さ 2・共和国を選んでいる・S2 を押す → S2。S1 を選んでいて S2 を押す → S2', () => {
    const { root, rep, s1, s2 } = threeLevel();
    expect(bodyAt(root, depth(2), rep, IN_B)).toBe(s2);
    expect(bodyAt(root, depth(2), s1, IN_B)).toBe(s2);
    expect(bodyAt(root, depth(2), s1, IN_A)).toBe(s1);
  });

  it('深さ 0・S1 を選んでいる: S1 を押せば S1、S2 を押せば描かれている連邦（共和国は描かれていない）', () => {
    const { root, fed, s1 } = threeLevel();
    expect(bodyAt(root, depth(0), s1, IN_A)).toBe(s1);
    expect(bodyAt(root, depth(0), s1, IN_B)).toBe(fed);
  });

  // 全体の深さ 2 で、王国（または S1）に「この地物の上下だけ見る」を深さ 0 で適用すると、連邦は
  // 上下だけ見るの深さ 0 で集約の形として描かれ、共和国は全体の深さ 2 で開いている。共和国を
  // （一覧から）選んで S2 を押すとき、描かれている連邦を経路として上に重ねると、連邦の塗りが S1・S2
  // を覆って連邦が選ばれる。今の深さで描かれている上位領域は上に重ねない。
  for (const emphasize of [false, true]) {
    for (const origin of ['nor', 's1'] as const) {
      it(`全体の深さ 2・${origin} に上下だけ見る深さ 0（強調 ${String(emphasize)}）・共和国を選んで S2 を押す → 連邦ではない`, () => {
        const t = threeLevel();
        const control: DisplayControlInput = {
          globalDepth: 2,
          focus: { originId: t[origin], depth: 0, emphasize },
        };
        const none = bodyAt(t.root, control, null, IN_B);
        const got = bodyAt(t.root, control, t.rep, IN_B);
        expect([none, t.rep]).toContain(got);
        // 描く列でも、連邦は S2 より上に積まれない（選んでいないときの並びのまま）。
        const drawn = buildCommittedFeatures(t.root, time, t.rep, control).map((f) => f.id);
        expect(drawn.indexOf(String(t.fed))).toBeLessThan(drawn.indexOf(String(t.s2)));
      });
    }
  }

  // 深さ・「この地物の上下だけ見る」・選択状態を総当たりにして、規則を 2 つの式で確認する: (1) 選択時の
  // ヒット判定の結果は、非選択時のヒット判定と同じか、選んでいる地物そのものだけになる。選んでいる
  // 地物そのものになるのは、深さで畳まれており、塗りつぶして描画している（B7）とき。(2) ヒット判定の
  // 結果は、描画リストで押した位置にある **塗った** 面のうちいちばん上のもの（枠線だけは当たらない）。
  it('総当たり: 選んでいても当たりは規則どおりで、描く列のいちばん上の塗った面と一致する', () => {
    const { root, fed, rep, nor, s1, s2 } = threeLevel();
    const ids = [fed, rep, nor, s1, s2];
    const controls: DisplayControlInput[] = [
      depth(0),
      depth(1),
      depth(2),
      ...[0, 1, 2].flatMap((n) =>
        [fed, rep, nor, s1].flatMap((originId) =>
          [0, 1, 2].map((m) => ({ globalDepth: n, focus: { originId, depth: m, emphasize: false } })),
        ),
      ),
    ];
    const topFilled = (drawn: ReturnType<typeof buildCommittedFeatures>, at: { lon: number; lat: number }) => {
      for (let i = drawn.length - 1; i >= 0; i -= 1) {
        const f = drawn[i]!;
        if (f.kind !== 'area' || activeColor(f.style, f.selected) === 'rgba(0, 0, 0, 0)') continue;
        if (f.shape.some((poly) => pointInPolygon(at, poly) === POINT_LOCATION.Inside)) return f.id;
      }
      return null;
    };
    const failures: string[] = [];
    for (const control of controls) {
      const label = `N=${control.globalDepth} focus=${String(control.focus.originId)}/${control.focus.depth}`;
      for (const at of [IN_A, IN_B, IN_NOR]) {
        const none = bodyAt(root, control, null, at);
        for (const sel of [null, ...ids]) {
          const got = bodyAt(root, control, sel, at);
          if (sel !== null && got !== none && got !== sel) {
            failures.push(`${label} sel=${sel} at=${at.lon} → ${String(got)}（選んでいないとき ${String(none)}）`);
          }
          const top = topFilled(buildCommittedFeatures(root, time, sel, control), at);
          if (top !== (got === null ? null : String(got))) {
            failures.push(`${label} sel=${String(sel)} at=${at.lon} 当たり ${String(got)} / 塗った一番上 ${String(top)}`);
          }
        }
      }
    }
    expect(failures).toEqual([]);
  });

  // B332: 非表示にした上位領域は枠線だけで示すので、押しても選ばれない。
  it.each([true, false])('深さ 0・非表示にした国の州を選んでいる: 州は選べ、国の中のほかの場所は空（索引 %s）', (indexed) => {
    const { root, agg, a } = twoLevel();
    const at = (point: { lon: number; lat: number }, activeFeature: FeatureId, filter = DEFAULT_FILTER_STATE) =>
      liveHitTestAt(
        { root, time, displayControl: depth(0), filter, activeFeature, toScreen, point: toScreen(point) },
        point,
      );
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, agg, true);
    setHitIndexEnabledForTest(indexed);
    try {
      expect(at(IN_B, a, hidden).kind).toBe(HIT_KIND.Empty);
      expect(at(IN_A, a, hidden)).toMatchObject({ kind: HIT_KIND.FeatureBody, featureId: a });
      // 非表示にしていない国と、非表示にしていても選んでいる国そのものは、押せば選ばれる。
      expect(at(IN_B, a)).toMatchObject({ kind: HIT_KIND.FeatureBody, featureId: agg });
      expect(at(IN_B, agg, hidden)).toMatchObject({ kind: HIT_KIND.FeatureBody, featureId: agg });
      // 所属変更と結合が、地図で押した所の対象を探すときも同じ。
      const target = { root, time, displayControl: depth(0), activeFeature: a };
      expect(drawnAreaAt({ ...target, filter: hidden }, IN_B)).toBeNull();
      expect(drawnAreaAt(target, IN_B)).toBe(agg);
    } finally {
      setHitIndexEnabledForTest(true);
    }
  });

  // 下位領域が全部隠れていると、選んだ集約地物は描かれる下位領域が無いので自分の形で塗り、
  // 押せば当たる。
  it('下位領域が全部表示条件で隠れている集約地物を選ぶと、塗って描き、押せば当たる', () => {
    const { root, agg, a, b } = twoLevel();
    let filter = setIndividualHidden(DEFAULT_FILTER_STATE, a, true);
    filter = setIndividualHidden(filter, b, true);
    const hit = liveHitTestAt(
      { root, time, displayControl: depth(1), filter, activeFeature: agg, toScreen, point: toScreen(IN_A) },
      IN_A,
    );
    expect(hit.kind === HIT_KIND.FeatureBody ? hit.featureId : null).toBe(agg);
    const drawn = buildCommittedFeatures(root, time, agg, depth(1), filter).find((f) => f.id === String(agg));
    expect(drawn && activeColor(drawn.style, drawn.selected)).not.toBe('rgba(0, 0, 0, 0)');
  });
});

// A6: ハンドルはロックが解除され、掴めるツールを選択しているときだけ描く（`mount/render.ts` の
// `editHandles`）。当たり判定でも同じ条件を確認しないと、見えていない頂点や辺中点が返り、Escape の
// 解除段階も 1 段増える。`handlesDrawn: false` の場合は本体だけを返し、何も返さないわけではない
// （裁定 N-4）。

describe('liveHitTestAt — handlesDrawn（A6: 描かれていないハンドルは掴めない）', () => {
  const time = timePointYear(1000);

  /** 角の頂点 va-0(0,0) のすぐ内側。掴み半径(8px)の内で、かつ本体の内部。 */
  const nearCorner = { lon: 0.2, lat: 0.2 };
  /** 下辺 va-0(0,0)→va-1(4,0) の中点(2,0)のすぐ内側。 */
  const nearEdgeMid = { lon: 2, lat: 0.2 };

  it('省略すれば従来どおり頂点が返る（既定は true。既存の契約が生きている）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, point: toScreen(nearCorner) },
      nearCorner,
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) expect(hit.vertexId).toBe(asVertexId('va-0'));
  });

  it('handlesDrawn:false ⇒ 頂点の真上でも、その頂点を持つ地物の本体が返る', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(nearCorner) },
      nearCorner,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('省略すれば辺中点は従来どおり Edge が返る（FR-87 の既存の契約）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, activeFeature: a.feature.id, point: toScreen(nearEdgeMid) },
      nearEdgeMid,
    );
    expect(hit.kind).toBe(HIT_KIND.Edge);
  });

  it('handlesDrawn:false でも線の本体は掴める（消えるのはハンドルだけ）', () => {
    // 線の中ほど（端点から遠い所）は線本体のヒット判定なので、ハンドルの可否とは無関係に返り
    // 続けなければならない ―― ここまで消すと、閲覧だけでは線が選べなくなる。
    const ln = lineShape('f-l', 'vl', [
      [0, 0],
      [10, 0],
    ]);
    const root = withAdded(project([]), ln, 1000);
    const mid = { lon: 5, lat: 0 };
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(mid) },
      mid,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
  });

  it('handlesDrawn:false でも点の地物は掴める（頂点ではなく本体として返る）', () => {
    // 点は「頂点しか持たない地物」なので、頂点を返さない範囲を広げ過ぎると
    // **点が丸ごと選べなくなる**。本体として返ることを固定する。
    const p = pointShape('f-p', 'vp', 3, 3);
    const root = withAdded(project([]), p, 1000);
    const at = { lon: 3, lat: 3 };
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(at) },
      at,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(p.feature.id);
  });

  it('handlesDrawn:false でも何も無い所は空のまま（本体を作り出さない）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const far = { lon: 50, lat: 50 };
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(far) },
      far,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('handlesDrawn:false は「頂点／辺は一切返さない」（4 隅と 4 辺の中点を全部見る）', () => {
    // 1 点だけ検証して通すと「たまたまその角だけ落ちた」を見逃す。角 4 つと辺の中点 4 つをすべて
    // 検証し、返るのが本体だけであることを保証する。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = withAdded(project([]), a, 1000);
    const probes = [
      { lon: 0.2, lat: 0.2 },
      { lon: 3.8, lat: 0.2 },
      { lon: 3.8, lat: 3.8 },
      { lon: 0.2, lat: 3.8 },
      { lon: 2, lat: 0.2 },
      { lon: 3.8, lat: 2 },
      { lon: 2, lat: 3.8 },
      { lon: 0.2, lat: 2 },
    ];
    const kinds = probes.map(
      (w) =>
        liveHitTestAt(
          {
            root,
            time,
            toScreen,
            activeFeature: a.feature.id,
            handlesDrawn: false,
            point: toScreen(w),
          },
          w,
        ).kind,
    );
    expect(kinds).toEqual(probes.map(() => HIT_KIND.FeatureBody));
  });
});

describe('B1291: 周回した点・線が画面の端に見えるときも掴める', () => {
  it.each([-1,0,1])('%i 周目の左右両端', turn => {
    const viewport={widthCss:480,heightCss:360,devicePixelRatio:1},camera={centerLon:360*turn,centerLat:0,zoom:4};
    const screen=(p:{lon:number;lat:number})=>worldToScreen(p,camera,viewport);
    for(const side of [-1,1]){
      const at = (outside:number) => side*(viewport.widthCss/2+outside)/camera.zoom;
      const point = pointShape('pt','vpt',at(4),0);
      const line = lineShape('line','vl',[[at(.5),-10],[at(.5),10]]);
      const edge = side<0?0:viewport.widthCss;
      const pos = {x:edge-side*.25,y:180},world=screenToWorld(pos,camera,viewport);
      const pRoot=withAdded(project([]),point,1000), lRoot=withAdded(project([]),line,1000);
      const common={time:timePointYear(1000),point:pos,toScreen:screen,wrap:{camera,viewport}};
      for (const indexed of [false,true]) {
        setHitIndexEnabledForTest(indexed);
        try {
          const pInput={...common,root:pRoot};
          const lInput={...common,root:lRoot,handlesDrawn:false};
          expect(liveHitTestAt(pInput,world)).toMatchObject({kind:HIT_KIND.Vertex,featureId:point.feature.id});
          expect(verticesNearPoint(pInput,world).map(v=>v.vertexId)).toEqual([point.vertices[0]!.id]);
          expect(liveHitTestAt({...pInput,handlesDrawn:false},world)).toMatchObject({kind:HIT_KIND.FeatureBody,featureId:point.feature.id});
          expect(liveHitTestAt(lInput,world)).toMatchObject({kind:HIT_KIND.FeatureBody,featureId:line.feature.id});
          const far={x:edge-side*9,y:180},farWorld=screenToWorld(far,camera,viewport);
          expect(liveHitTestAt({...pInput,point:far},farWorld).kind).toBe(HIT_KIND.Empty);
          expect(liveHitTestAt({...lInput,point:far},farWorld).kind).toBe(HIT_KIND.Empty);
        } finally { setHitIndexEnabledForTest(true); }
      }
    }
  });
});
