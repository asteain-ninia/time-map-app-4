// HB-15 — live map hit-test unit lens. Asserts the screen click → U22 HitResult
// rule: 頂点優先 (nearest vertex within the screen-px radius), then leaf body (world
// containment), then point/line proximity, then empty (受け入れ基準: 頂点→地物). The
// resolution reuses live-lookup's featuresAt/verticesAt/leafAtPoint, so what is hit
// matches what is drawn / resolved (二重真実源を作らない, 教訓 5.29).

import { afterEach, describe, expect, it } from 'vitest';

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
import { buildCommittedFeatures, clearCommittedFeaturesCache } from './committed-features';
import { clearDisplayResolutionCache, resolveDisplayFor } from './display-resolution-cache';
import { clearFilteredDisplayCache, vertexOwnersUnderFilter } from './filtered-display';
import { createLiveGrabbabilityResolver } from '../live-grabbability';
import { DEFAULT_DISPLAY_CONTROL } from '../state/session';
import type { GeoMultiPolygon } from '../../domain/geometry/index';
import { pointInPolygon, POINT_LOCATION } from '../../domain/geometry/predicates';
import { activeColor } from '../../render/feature-layer';
import { HIT_KIND } from '../../domain/selection';
import type { DomainRoot } from '../consistency-context';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { createEditProposal } from '../../domain/consistency/index';
import { timePointYear } from '../../domain/time/time-point';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  withParentId,
  type Feature, type LeafFeature,
} from '../../domain/feature';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import type { AddSnapshot } from '../../domain/add/index';
import { worldToScreen, screenToWorld, wrapTurnsForLonSpan } from '../../render';
import type { Camera, Viewport } from '../../render';
import type { DisplayControlInput } from '../../render/display-pipeline';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** A 4×4 square leaf with origin offset; corners at (ox,oy)…(ox+4,oy+4). */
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

/** A `size`×`size` square leaf with origin offset; corners at (ox,oy)…(ox+size,oy+size). */
function bigSquareLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  oy: number,
  size: number,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [size, 0],
    [size, size],
    [0, size],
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

function pointFeature(
  idRaw: string,
  vRaw: string,
  lon: number,
  lat: number,
): { feature: Feature; vertices: Vertex[] } {
  const vertex = createVertex(asVertexId(vRaw), { lon, lat });
  const feature = createPointFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    vertex.id,
  );
  return { feature, vertices: [vertex] };
}

/** A polyline through the given (lon,lat) world points. */
function lineFeature(
  idRaw: string,
  vPrefix: string,
  pts: readonly (readonly [number, number])[],
): { feature: Feature; vertices: Vertex[] } {
  const vertices = pts.map((p, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: p[0]!, lat: p[1]! }),
  );
  const feature = createLineFeature(
    asFeatureId(idRaw),
    createBasicAttributes(idRaw, 0, 0),
    color,
    vertices.map((v) => v.id),
  );
  return { feature, vertices };
}

function commit(
  root: DomainRoot,
  f: { feature: Feature; vertices: Vertex[] },
  year: number,
): DomainRoot {
  const snapshot: AddSnapshot = {
    feature: f.feature,
    vertices: f.vertices,
    sharedCandidateIds: new Map(),
  };
  return applyAddProposal(
    root,
    createEditProposal(f.feature.id, timePointYear(year), snapshot),
  );
}

// A camera centred on the world origin, 10 px/deg, 200×200 viewport.
const camera: Camera = { centerLon: 2, centerLat: 2, zoom: 10 };
const viewport: Viewport = { widthCss: 200, heightCss: 200, devicePixelRatio: 1 };
const toScreen = (w: { lon: number; lat: number }) => worldToScreen(w, camera, viewport);

describe('liveHitTestAt', () => {
  const time = timePointYear(1000);

  it('returns a VERTEX hit when the click is within the screen-px radius of a vertex (頂点優先)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0); // corner v at (0,0)
    const root = commit(emptyProject(), a, 1000);
    // Screen position of the (0,0) corner vertex.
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
    const a = squareLeaf('f-a', 'va', 0, 0); // covers [0,4]×[0,4]
    const root = commit(emptyProject(), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const screen = toScreen(centre);
    const hit = liveHitTestAt({ root, time, toScreen, point: screen }, centre);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('returns EMPTY when the click is in empty space', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const far = { lon: 50, lat: 50 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(far) }, far);
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('prefers a vertex over the enclosing body when both are under the cursor', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    // The (4,4) corner vertex is inside the leaf body too; the vertex must win.
    const corner = { lon: 4, lat: 4 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(corner) }, corner);
    expect(hit.kind).toBe(HIT_KIND.Vertex);
  });

  it.each([true, false])('excludeVertexIds の頂点は候補から外し、その後ろの頂点を拾う（索引 %s）', (indexed) => {
    // a の角 (4,4) と、そのすぐ隣の b の角 (4.3,4.3)。カーソルは a の角の真上。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 4.3, 4.3);
    const root = commit(commit(emptyProject(), a, 1000), b, 1000);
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

  it('selects a stand-alone POINT feature as a body when clicked near it', () => {
    const p = pointFeature('f-p', 'vp', 3, 3);
    const root = commit(emptyProject(), p, 1000);
    const at = { lon: 3, lat: 3 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(at) }, at);
    // A point's own vertex is the nearest vertex → vertex hit on its owner.
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
  });

  // --- bughunt: 前面に描かれた line をクリックしても背面の area が選ばれる -------------
  //
  // The renderer paints AREAS first, then LINES, then POINTS (feature-layer
  // buildFeaturePrimitives `[...areas, ...lines, ...points, ...labels]`), so a line drawn
  // over an area sits visually ON TOP of it. Before the fix the body hit-test probed the
  // AREA body first and returned immediately, so a click on the middle of a line crossing
  // the area selected the BACK area, not the FRONT line (『見えている＝掴める』違反: 描画順
  // と hit-test 優先順位の不一致). The fix probes point / line bodies in REVERSE draw order
  // (before the area body), so the on-top feature is grabbed. Vertices still win over all.
  describe('body hit order = reverse draw order (line over area, point over area)', () => {
    it('clicking the middle of a LINE crossing an area selects the LINE, not the back area', () => {
      // A 10×10 area covering [0,10]², and a horizontal line at lat 5 crossing through
      // its interior from lon 1 to lon 9 (endpoints inside the area too).
      const area = bigSquareLeaf('f-area', 'var', 0, 0, 10); // [0,10]×[0,10]
      const line = lineFeature('f-line', 'vln', [
        [1, 5],
        [9, 5],
      ]);
      let root = commit(emptyProject(), area, 1000);
      root = commit(root, line, 1000);
      // Mid of the line segment (lon 5, lat 5): inside the area body AND on the line,
      // far (>8px at zoom 10) from every line endpoint and every area corner vertex.
      const mid = { lon: 5, lat: 5 };
      const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(mid) }, mid);
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(line.feature.id);
    });

    it('clicking a POINT drawn over an area selects the POINT, not the back area', () => {
      // The point's own vertex is the nearest drawn vertex, so this also exercises the
      // vertex-first path landing on the point rather than the area body underneath.
      const area = bigSquareLeaf('f-area', 'var', 0, 0, 10); // [0,10]×[0,10]
      const point = pointFeature('f-pt', 'vpt', 5, 5); // inside the area
      let root = commit(emptyProject(), area, 1000);
      root = commit(root, point, 1000);
      const at = { lon: 5, lat: 5 };
      const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(at) }, at);
      expect([HIT_KIND.Vertex, HIT_KIND.FeatureBody]).toContain(hit.kind);
      if (hit.kind === HIT_KIND.Vertex || hit.kind === HIT_KIND.FeatureBody) {
        expect(hit.featureId).toBe(point.feature.id);
      }
    });

    it('clicking the area where NO line/point overlaps still selects the area (no regression)', () => {
      // Same area + line, but click a spot inside the area well away (>8px) from the
      // line: the area body is the only thing under the cursor and must still be hit.
      const area = bigSquareLeaf('f-area', 'var', 0, 0, 10); // [0,10]×[0,10]
      const line = lineFeature('f-line', 'vln', [
        [1, 5],
        [9, 5],
      ]);
      let root = commit(emptyProject(), area, 1000);
      root = commit(root, line, 1000);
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

  // --- bughunt: 日付変更線を跨ぐ line の描画位置と hit-test を一致させる ----------
  //
  // A line whose stored vertices straddle the antimeridian ([179, -179]) is DRAWN by
  // committed-features after U04 `unwrapLonSequence` → [179, 181] (a short ~2° run near
  // the seam). The line body hit-test must project that SAME unwrapped geometry. Before
  // the fix it projected the raw stored lon (-179), making the body a ~358° segment that
  // crossed the screen centre: a click on the drawn seam segment missed, and a click far
  // away (mid-screen) false-hit the line. These two assertions pin both halves.
  describe('antimeridian-straddling line (seam unwrap parity with the renderer)', () => {
    // Camera centred on the seam so the unwrapped run [179,181] sits on screen.
    const seamCamera = { centerLon: 180, centerLat: 0, zoom: 10 } as const;
    const seamToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, seamCamera, viewport);

    it('grabs the line where it is DRAWN (at the unwrapped seam position)', () => {
      const ln = lineFeature('f-seam', 'vseam', [
        [179, 0],
        [-179, 0], // stored representative; drawn unwrapped at lon 181
      ]);
      const root = commit(emptyProject(), ln, 1000);
      // The midpoint of the DRAWN segment is lon 180 (between 179 and 181), lat 0.
      const drawnMid = { lon: 180, lat: 0 };
      const hit = liveHitTestAt(
        { root, time, toScreen: seamToScreen, point: seamToScreen(drawnMid) },
        drawnMid,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
    });

    it('does NOT false-hit the line far from where it is drawn', () => {
      const ln = lineFeature('f-seam', 'vseam', [
        [179, 0],
        [-179, 0],
      ]);
      const root = commit(emptyProject(), ln, 1000);
      // lon 175 is ~4° (40 px at zoom 10) from the drawn run [179,181] — well outside the
      // 8 px grab radius, and far from either drawn endpoint. With the WRONGLY-unwrapped
      // ~358° body [179,-179] this point sits squarely ON the giant segment (a false hit,
      // the bug's symptom). With the correctly drawn geometry it is empty space.
      const away = { lon: 175, lat: 0 };
      const hit = liveHitTestAt(
        { root, time, toScreen: seamToScreen, point: seamToScreen(away) },
        away,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });
  });

  // --- Codex #2: 集約表示中は描画(集約形状)と hit-test を一致させる ----------------
  //
  // An aggregate parent over two child leaves, displayed at N=0 (the default): the
  // renderer draws the parent's 集約形状 and OMITS the children. The hit-test must
  // resolve the SAME set — a body click selects the AGGREGATE, and a hidden child's
  // vertex is NOT pickable (描画されていないものはクリックで選ばれない).
  describe('aggregate display (displayControl honoured)', () => {
    /** An aggregate `agg` over two child leaves at [0,4]² and [6,10]² (parented). */
    function aggregateHierarchy(): {
      root: DomainRoot;
      aggId: Feature['id'];
      childAId: Feature['id'];
      childBId: Feature['id'];
    } {
      const childA = squareLeaf('f-childA', 'vca', 0, 0); // [0,4]×[0,4]
      const childB = squareLeaf('f-childB', 'vcb', 6, 0); // [6,10]×[0,4]
      const aggId = asFeatureId('f-agg');
      // The display forest links parent↔child via parentId; set it on each child.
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
      let root = commit(emptyProject(), { feature: agg, vertices: [] }, 1000);
      root = commit(root, childAp, 1000);
      root = commit(root, childBp, 1000);
      return { root, aggId, childAId: childAp.feature.id, childBId: childBp.feature.id };
    }

    const aggregatedControl = {
      globalDepth: 0,
      focus: { originId: null, depth: 0, emphasize: false },
    };

    it('a click on a hidden child body selects the AGGREGATE, not the child leaf', () => {
      const { root, aggId } = aggregateHierarchy();
      const inChildA = { lon: 2, lat: 2 }; // inside child A's drawn-as-aggregate area
      const hit = liveHitTestAt(
        { root, time, displayControl: aggregatedControl, toScreen, point: toScreen(inChildA) },
        inChildA,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
    });

    it('a click on a hidden child VERTEX does NOT select the vertex (falls to the aggregate body)', () => {
      const { root, aggId } = aggregateHierarchy();
      // Just INSIDE child A's (4,4) corner vertex (within the screen-px grab radius of
      // it): if that vertex were drawn it would win as a vertex hit. But the child is
      // OMITTED, so its vertex is not drawn / not grabbable, and the cursor sits inside
      // the aggregate body → it resolves to the aggregate, never a vertex hit.
      const corner = { lon: 3.9, lat: 3.9 };
      const hit = liveHitTestAt(
        { root, time, displayControl: aggregatedControl, toScreen, point: toScreen(corner) },
        corner,
      );
      expect(hit.kind).not.toBe(HIT_KIND.Vertex);
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
    });

    it('expanded (N high enough) restores child vertex + child body selection', () => {
      const { root, childAId } = aggregateHierarchy();
      const expandedControl = {
        globalDepth: 5, // deeper than the children → they draw their OWN shape
        focus: { originId: null, depth: 0, emphasize: false },
      };
      // Now child A draws its own shape: its (4,4) vertex is grabbable again, so a
      // click within the grab radius of it returns a vertex hit on the child.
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
      // N stays 0 (everything else rolled up), but the focus vertical region of the
      // aggregate follows M=5, so its children expand to their OWN real shape.
      const focusedControl = {
        globalDepth: 0,
        focus: { originId: aggId, depth: 5, emphasize: false },
      };
      // Child A body (centre, away from its vertices) → the now-Real child is selected.
      const inChildA = { lon: 2, lat: 2 };
      const bodyHit = liveHitTestAt(
        { root, time, displayControl: focusedControl, toScreen, point: toScreen(inChildA) },
        inChildA,
      );
      expect(bodyHit.kind).toBe(HIT_KIND.FeatureBody);
      if (bodyHit.kind === HIT_KIND.FeatureBody) expect(bodyHit.featureId).toBe(childAId);
      // And its (4,4) vertex is grabbable again under the focus.
      const corner = { lon: 3.9, lat: 3.9 };
      const vertHit = liveHitTestAt(
        { root, time, displayControl: focusedControl, toScreen, point: toScreen(corner) },
        corner,
      );
      expect(vertHit.kind).toBe(HIT_KIND.Vertex);
      if (vertHit.kind === HIT_KIND.Vertex) expect(vertHit.featureId).toBe(childAId);
    });

    it('a FOCUS on ONE tree leaves an UNFOCUSED tree still aggregated (its child not pickable)', () => {
      // Two independent aggregate trees: agg1{child1A,child1B} and agg2{child2}.
      const child1A = squareLeaf('f-c1a', 'v1a', 0, 0); // [0,4]²
      const child1B = squareLeaf('f-c1b', 'v1b', 6, 0); // [6,10]²
      const child2 = squareLeaf('f-c2', 'v2', 0, 20); // [0,4]×[20,24] (far away)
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
      let root = commit(emptyProject(), { feature: agg1, vertices: [] }, 1000);
      root = commit(root, { feature: agg2, vertices: [] }, 1000);
      root = commit(root, { feature: withParentId(child1A.feature, agg1Id), vertices: child1A.vertices }, 1000);
      root = commit(root, { feature: withParentId(child1B.feature, agg1Id), vertices: child1B.vertices }, 1000);
      root = commit(root, { feature: withParentId(child2.feature, agg2Id), vertices: child2.vertices }, 1000);

      // Focus agg1 (expand its subtree). agg2's subtree is OUTSIDE the focus region, so
      // it stays at global N=0 → agg2 aggregated, child2 omitted.
      const focusAgg1 = {
        globalDepth: 0,
        focus: { originId: agg1Id, depth: 5, emphasize: false },
      };
      // A click in agg2's child2 footprint selects the AGGREGATE agg2, never child2.
      const inChild2 = { lon: 2, lat: 22 };
      const hit = liveHitTestAt(
        { root, time, displayControl: focusAgg1, toScreen, point: toScreen(inChild2) },
        inChild2,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(agg2Id);
    });

    // 不具合（マニュアルの見本 03 の録画）: 深さ 1 で下位領域を選ぶと、必ず描く道筋の上位領域が
    // 選んだ面の上に重なり、選んだ面を押し直すと上位領域が選ばれた。当たり判定は描画と同じ重ね順
    // （設計書 §D.6 の規則 3）で判定する。
    it('必ず描く: 深さ 1 で選んだ下位領域を押し直しても、その下位領域のまま', () => {
      const { root, childAId } = aggregateHierarchy();
      const depthOne = { globalDepth: 1, focus: { originId: null, depth: 0, emphasize: false } };
      const inChildA = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        {
          root,
          time,
          displayControl: depthOne,
          activeFeature: childAId,
          toScreen,
          point: toScreen(inChildA),
        },
        inChildA,
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(childAId);
    });

    /** 共同体 → 連邦 → 2 国。連邦は後から作った形（地物の並びで 2 国より後ろ）。 */
    function threeLevel(): { root: DomainRoot; senId: Feature['id']; maliId: Feature['id'] } {
      const sen = squareLeaf('f-sen', 'vsen', 0, 0); // [0,4]²
      const sud = squareLeaf('f-sud', 'vsud', 6, 0); // [6,10]×[0,4]
      const fcId = asFeatureId('f-fc');
      const maliId = asFeatureId('f-mali');
      const fc = createAggregateFeature(fcId, createBasicAttributes('f-fc', 0, 0), color);
      const mali = withParentId(
        createAggregateFeature(maliId, createBasicAttributes('f-mali', 0, 0), color),
        fcId,
      );
      let root = commit(emptyProject(), { feature: fc, vertices: [] }, 1000);
      root = commit(root, { feature: withParentId(sen.feature, maliId), vertices: sen.vertices }, 1000);
      root = commit(root, { feature: withParentId(sud.feature, maliId), vertices: sud.vertices }, 1000);
      root = commit(root, { feature: mali, vertices: [] }, 1000);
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

    // 途中の集約地物を選んでいるときも同じである。今の深さで塗りつぶして描画している（深さ 0 は
    // 畳まれて自分の形で足す、深さ 1 は集約の形）ため、選んだ集約地物はいちばん上に描かれ、その中を
    // 押しても上の上位領域へ移らない。深さ 2 では下位領域が描かれていて、選んだ集約地物は
    // 枠線だけになり当たり判定に入らない（B128。設計案 2026-11-08 §2.2 の案 A）ので、下の別の it
    // で確認する。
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

  // --- drawnAreaAt は「ユーザーが見ている地物」を返す (表示解決 displayControl に従う) ---
  //
  // `live-lookup.leafAtPoint` tests every committed leaf body regardless of what is
  // DRAWN. With the default N=0 集約表示 the renderer draws the parent's 集約形状 and OMITS
  // the children, so a raw-leaf lookup answers with a HIDDEN child leaf. `drawnAreaAt` —
  // the SAME resolveDisplayControl-based drawn-area set the renderer fills and the main
  // click hit-test (`liveHitTestAt`) picks — answers with the AGGREGATE the user actually
  // SEES (単一真実源: 描画==ヒット). These assertions pin that contract exactly: a body
  // click in a hidden child's footprint resolves to the aggregate, and once the child is
  // expanded (N high enough) the SAME click resolves to the child leaf.
  //
  // NOTE (HB3-16 / W3-A): this is the rule of CLICK-SELECTION, 結合 and 所属変更. The
  // leaf tools (knife / ring-edit / drill) pick through the raw
  // `leafAtPoint` + an FR-113 visibility gate so a leaf inside an aggregate stays directly
  // targetable at N=0, and each draws its own target emphasis from the same `leafShapeAt`.
  describe('drawnAreaAt — 描画されている地物を返す (displayControl に従う, 単一真実源)', () => {
    /** An aggregate `agg` over two child leaves at [0,4]² and [6,10]² (parented). */
    function aggregateHierarchy(): {
      root: DomainRoot;
      aggId: Feature['id'];
      childAId: Feature['id'];
    } {
      const childA = squareLeaf('f-childA', 'vca', 0, 0); // [0,4]×[0,4]
      const childB = squareLeaf('f-childB', 'vcb', 6, 0); // [6,10]×[0,4]
      const aggId = asFeatureId('f-agg');
      const childAp = { feature: withParentId(childA.feature, aggId), vertices: childA.vertices };
      const childBp = { feature: withParentId(childB.feature, aggId), vertices: childB.vertices };
      const agg = createAggregateFeature(
        aggId,
        createBasicAttributes('f-agg', 0, 0),
        color,
      );
      let root = commit(emptyProject(), { feature: agg, vertices: [] }, 1000);
      root = commit(root, childAp, 1000);
      root = commit(root, childBp, 1000);
      return { root, aggId, childAId: childAp.feature.id };
    }

    const aggregatedControl = {
      globalDepth: 0,
      focus: { originId: null, depth: 0, emphasize: false },
    };

    it('a click on a hidden child body resolves to the AGGREGATE, never the child leaf', () => {
      const { root, aggId, childAId } = aggregateHierarchy();
      // Inside child A's footprint, which at N=0 is drawn as the aggregate's 集約形状.
      const inChildA = { lon: 2, lat: 2 };
      const fid = drawnAreaAt(
        { root, time, displayControl: aggregatedControl },
        inChildA,
      );
      expect(fid).toBe(aggId);
      // The raw-leaf lookup (leafAtPoint, the TOOL-target rule) returns the child here —
      // this drawn-area rule must NOT (描画==ヒット for the click-selection path).
      expect(fid).not.toBe(childAId);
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

  // --- bughunt: ±360°ラップ複製で表示される点/頂点/線/面が掴めない -----------------
  //
  // The renderer draws every primitive once per ±360° turn its continuous-longitude
  // span overlaps the viewport (canvas2d-renderer drawBatch → wrapTurnsForLonSpan). A
  // feature whose CANONICAL longitude is off-screen but whose wrap REPLICA is on-screen
  // is therefore visible. Before the fix the hit-test projected ONLY the canonical
  // longitude for vertex/point/line proximity (and probed the area body at a fixed ±1
  // turn only), so a click on the visible replica resolved to nothing — 見えているのに
  // 掴めない. With `wrap` carrying the frame's camera/viewport the hit-test enumerates
  // the SAME turns the renderer drew (clip ⊇ draw ⊇ hit), so the replica is grabbable.
  //
  // Setup: camera centred a FULL world turn east (centerLon 360), so the on-screen lon
  // window is [350, 370]. A feature stored at canonical lon ~0–4 is OFF this window, but
  // its +360° replica lands at lon 360–364 — squarely on screen. Every assertion clicks
  // the REPLICA's screen position and expects the feature to be hit.
  describe('±360° wrap-replica is grabbable (renderer/hit-test wrap parity)', () => {
    // centerLon = 360 (one turn east); view window lon ∈ [350, 370] at zoom 10, w=200.
    const wrapCamera: Camera = { centerLon: 360, centerLat: 2, zoom: 10 };
    const wrapViewport: Viewport = viewport;
    const wrapToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, wrapCamera, wrapViewport);
    const wrap = { camera: wrapCamera, viewport: wrapViewport };

    it('grabs a VERTEX shown only as a +360° replica', () => {
      const a = squareLeaf('f-a', 'va', 0, 0); // canonical corner at lon 0; replica at 360
      const root = commit(emptyProject(), a, 1000);
      // The (0,0) corner's REPLICA is at lon 360, lat 0 — on screen under wrapCamera.
      const replicaCorner = wrapToScreen({ lon: 360, lat: 0 });
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: { x: replicaCorner.x + 1, y: replicaCorner.y - 1 } },
        // World coordinate of the click (canonical, off-window): screenToWorld returns
        // ~lon 360 here, but the body/vertex math wraps it — the click lands on the replica.
        screenToWorldFor({ x: replicaCorner.x + 1, y: replicaCorner.y - 1 }),
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) {
        expect(hit.featureId).toBe(a.feature.id);
        expect(hit.vertexId).toBe(asVertexId('va-0'));
      }
    });

    it('grabs an AREA BODY shown only as a +360° replica', () => {
      const a = squareLeaf('f-a', 'va', 0, 0); // covers canonical [0,4]²; replica [360,364]²
      const root = commit(emptyProject(), a, 1000);
      // Centre of the replica body (lon 362, lat 2), away from any vertex.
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
      const p = pointFeature('f-p', 'vp', 3, 3); // canonical lon 3; replica lon 363
      const root = commit(emptyProject(), p, 1000);
      const at = { lon: 363, lat: 3 };
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: wrapToScreen(at) },
        screenToWorldFor(wrapToScreen(at)),
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
    });

    it('grabs a LINE BODY (mid-segment) shown only as a +360° replica', () => {
      const ln = lineFeature('f-l', 'vl', [
        [0, 2],
        [4, 2],
      ]); // canonical horizontal seg lon 0→4; replica lon 360→364
      const root = commit(emptyProject(), ln, 1000);
      // Mid of the replica segment (lon 362, lat 2) — not near an endpoint.
      const mid = { lon: 362, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen: wrapToScreen, wrap, point: wrapToScreen(mid) },
        screenToWorldFor(wrapToScreen(mid)),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
    });

    it('grabs a deep zoom-out replica AREA BODY at +720° (turns are span-derived, not fixed ±1)', () => {
      // Zoom far OUT so the viewport spans more than two world turns: the area body must
      // be probed at the +2 turn, which the OLD fixed ±1 probe missed (lon=720 取りこぼし).
      // A WIDE square (160° across) so its replica centre is well clear of any corner
      // vertex in screen px — a genuine body hit, not a vertex hit. Width is kept
      // under 180° so the area's resolved ring is unambiguous: the display pipeline
      // now seam-UNWRAPS every area ring (parity with the line path), so a >180°
      // single edge would be re-read as the short way round — a genuinely wide area
      // is represented with each edge ≤ 180°.
      const big = bigSquareLeaf('f-big', 'vbig', 0, -80, 160); // canonical [0,160]×[-80,80]
      const root = commit(emptyProject(), big, 1000);
      const wideCamera: Camera = { centerLon: 820, centerLat: 0, zoom: 0.2 }; // view spans ~1000° (>2 turns)
      const wideToScreen = (w: { lon: number; lat: number }) =>
        worldToScreen(w, wideCamera, wrapViewport);
      const wideWrap = { camera: wideCamera, viewport: wrapViewport };
      // Centre of the +720° replica body (canonical centre lon 80 → replica lon 800).
      const replicaCentre = { lon: 800, lat: 0 };
      const screen = wideToScreen(replicaCentre);
      const hit = liveHitTestAt(
        { root, time, toScreen: wideToScreen, wrap: wideWrap, point: screen },
        worldToScreen2(screen, wideCamera),
      );
      expect(hit.kind).toBe(HIT_KIND.FeatureBody);
      if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(big.feature.id);
    });

    // --- bughunt3: drawnAreaAtPoint inline-probe parity (no probes[] allocation) -------
    //
    // drawnAreaAtPoint no longer materialises a per-area `probes[]` array; it probes each
    // ±360° offset INLINE and exits on the first matching (offset, polygon) pair. The
    // reorganised loop nests offset-OUTER / polygon-INNER (the original was
    // polygon-outer / probe-inner). Both are the SAME existential over (offset, polygon)
    // pairs, but the most demanding case to keep green is a MULTI-polygon area whose hit
    // is in a NON-first polygon at a NON-zero offset: it forces the inner polygon `.some`
    // past index 0 AND the outer offset `.some` past the canonical turn. An aggregate at
    // N=0 over two DISJOINT child squares draws exactly such a multi-polygon集約形状.
    it('grabs the SECOND polygon of a multi-polygon aggregate shown only as a +360° replica', () => {
      // Two disjoint child squares → aggregate集約形状 is a multi-polygon: [0,4]² and
      // [6,10]². The click lands in the SECOND polygon ([6,10]²), under the +360° replica.
      const childA = squareLeaf('f-mpa', 'vmpa', 0, 0); // first polygon [0,4]²
      const childB = squareLeaf('f-mpb', 'vmpb', 6, 0); // second polygon [6,10]²
      const aggId = asFeatureId('f-mpagg');
      const agg = createAggregateFeature(
        aggId,
        createBasicAttributes('f-mpagg', 0, 0),
        color,
      );
      let root = commit(emptyProject(), { feature: agg, vertices: [] }, 1000);
      root = commit(root, { feature: withParentId(childA.feature, aggId), vertices: childA.vertices }, 1000);
      root = commit(root, { feature: withParentId(childB.feature, aggId), vertices: childB.vertices }, 1000);
      // Centre of the SECOND polygon's +360° replica body (canonical lon 8 → replica 368),
      // away from any vertex so it is a genuine body containment hit.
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

  // --- bughunt2: 病的ズームアウトでも hit-test は O(features × cursor-window) に収まる ---
  //
  // `wrapTurnsForLonSpan` is BOUNDED (MAX_WRAP_REPLICAS = 100_000) but at a pathological
  // full zoom-out (tiny zoom over a very wide covered span) it can still return TENS OF
  // THOUSANDS of turns. The hit-test used to probe EVERY such replica for EVERY vertex /
  // line-vertex / polygon-ring on every pointerdown — tens of millions of synchronous
  // projections that jank the UI thread. The fix clamps the per-drawable turn enumeration
  // to the few replicas whose footprint can reach the cursor (drawnLonOffsets TAIL-LATENCY
  // CLAMP), so the probe count is independent of how many turns the viewport spans — while
  // still resolving the SAME replica the renderer drew (clip ⊇ draw ⊇ hit unchanged).
  describe('extreme zoom-out hit-test is bounded (bughunt2 tail-latency clamp)', () => {
    it('probes only a handful of replicas yet still grabs the on-screen one', () => {
      // A point at canonical lon 0. A tiny-zoom frame whose covered span is millions of
      // degrees → `wrapTurnsForLonSpan` returns thousands of turns (well below the cap).
      const p = pointFeature('f-zp', 'vzp', 0, 0);
      const root = commit(emptyProject(), p, 1000);
      // A tiny zoom whose covered span is ~7.2 million degrees → tens of thousands of turns,
      // yet the 8px grab radius is only a small fraction of that span (so the cursor window
      // is a SMALL slice of the drawn turn list — the clamp's win is unambiguous here).
      const tinyCamera: Camera = { centerLon: 3_600_000, centerLat: 0, zoom: 5e-5 };
      const tinyViewport: Viewport = { widthCss: 360, heightCss: 360, devicePixelRatio: 1 };
      // Sanity: the renderer's own turn enumeration for this point's span is enormous, so
      // the OLD code would have done ~that many projections for this single vertex alone.
      const drawnTurns = wrapTurnsForLonSpan(0, 0, tinyCamera, tinyViewport);
      expect(drawnTurns.length).toBeGreaterThan(10_000);

      // Count projector invocations during ONE hit-test.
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

      // Still resolves the on-screen replica (clip ⊇ draw ⊇ hit unchanged).
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(p.feature.id);
      // The probe count is BOUNDED by the cursor window, NOT the turn list: the cursor
      // window is ~1 + 2·(radius/zoom)/period turns wide (a small fraction of the span), so
      // the projection count is a SMALL FRACTION of what the OLD full-turn probe did. The
      // point is probed in two passes (vertex-owner step 1 + point-body step 2), so the OLD
      // cost was ~2·drawnTurns.length; assert we are an order of magnitude below that.
      expect(projections).toBeLessThan(drawnTurns.length / 10);
    });

    it('still returns EMPTY when no replica lands under the cursor (no false hit from the clamp)', () => {
      // Same pathological frame, but click FAR from any replica of the point (a lat far off
      // the point's lat so no replica is within the grab radius). The clamp must not invent
      // a hit, and must not iterate the whole turn list to decide so.
      const p = pointFeature('f-zp2', 'vzp2', 0, 0);
      const root = commit(emptyProject(), p, 1000);
      const tinyCamera: Camera = { centerLon: 3_600_000, centerLat: 0, zoom: 5e-5 };
      const tinyViewport: Viewport = { widthCss: 360, heightCss: 360, devicePixelRatio: 1 };
      const drawnTurns = wrapTurnsForLonSpan(0, 0, tinyCamera, tinyViewport);
      const wrap = { camera: tinyCamera, viewport: tinyViewport };
      let projections = 0;
      const countingToScreen = (w: { lon: number; lat: number }) => {
        projections += 1;
        return worldToScreen(w, tinyCamera, tinyViewport);
      };
      // Click at the TOP edge: far in the y axis (lat) from the lat-0 point, so no replica
      // is within the grab radius regardless of longitude. The clamp must not invent a hit,
      // and must still bound the probe count rather than walking the whole turn list.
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

  // --- bughunt: 一部の頂点が解決できない line は描画もヒットもされない ---------------
  //
  // committed-features draws a LINE all-or-nothing: if ANY of its vertexIds fails to
  // resolve in the live vertex store it sets resolvable=false and drops the WHOLE
  // primitive (a line [v1, missing, v2] is NOT drawn). The hit-test must mirror that
  // rule, but it used to diverge: vertexOwners claimed EVERY line vertexId (incl. the
  // surviving v1/v2) and the body path built per-contiguous-run geometry skipping the
  // gap — so an INVISIBLE, partially-corrupt line stayed selectable by clicking a
  // surviving endpoint or segment (描画とヒットの不一致, clip ⊇ draw ⊇ hit 違反).
  //
  // Repro: commit a 3-vertex line, then drop its MIDDLE vertex from the resolved store
  // (a partially-corrupt snapshot). The line is undrawn; neither its surviving
  // endpoints (vertex hit) nor its surviving segment (body hit) may select it.
  describe('partially-resolvable line (renderer/hit-test all-or-nothing parity)', () => {
    /** Rebuild `root` with `vid` removed from every anchor snapshot's vertex store. */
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

    // A 3-vertex horizontal line at lat 2: endpoints lon 0 & 4, middle lon 2.
    function corruptLineRoot(): { root: DomainRoot; lineId: ReturnType<typeof asFeatureId> } {
      const ln = lineFeature('f-corrupt', 'vcl', [
        [0, 2],
        [2, 2], // middle vertex — this one we drop
        [4, 2],
      ]);
      const committed = commit(emptyProject(), ln, 1000);
      const root = dropVertex(committed, asVertexId('vcl-1'));
      return { root, lineId: ln.feature.id };
    }

    it('does NOT select the line via a surviving ENDPOINT vertex', () => {
      const { root } = corruptLineRoot();
      // Click right on the surviving (0,2) endpoint. If vertexOwners still claimed it
      // this would be a vertex hit on the (invisible) line — the bug.
      const endpoint = { lon: 0, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(endpoint) },
        endpoint,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });

    it('does NOT select the line via a surviving BODY segment', () => {
      const { root } = corruptLineRoot();
      // Click the midpoint of the SURVIVING 0→? run. With the middle vertex gone the
      // only resolvable run that the old per-run body path built was the lone endpoint
      // at lon 0 / lon 4 (no drawable segment), but a 4-vertex variant would expose a
      // real surviving segment; either way the body must not hit. Probe lon 3.5 lat 2,
      // which lies on the original 2→4 drawn segment yet is far (>8px) from lon 4's
      // endpoint — a clean body-only probe.
      const onSegment = { lon: 3.5, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(onSegment) },
        onSegment,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });

    it('a FULLY-resolvable line IS still selectable (no regression)', () => {
      // Sanity: with NO vertex dropped the same line is drawn and grabbable, so the
      // all-or-nothing guard only suppresses the corrupt case.
      const ln = lineFeature('f-ok', 'vok', [
        [0, 2],
        [2, 2],
        [4, 2],
      ]);
      const root = commit(emptyProject(), ln, 1000);
      const endpoint = { lon: 0, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(endpoint) },
        endpoint,
      );
      expect(hit.kind).toBe(HIT_KIND.Vertex);
      if (hit.kind === HIT_KIND.Vertex) expect(hit.featureId).toBe(ln.feature.id);
    });
  });

  // --- bughunt: 1 頂点だけの line は描画されないのに頂点として掴める -------------------
  //
  // committed-features draws a line all-or-nothing AND only when it has ≥2 resolved
  // vertices (feature-layer.buildLinePrimitives needs points.length≥2). A degenerate
  // 1-vertex line (corrupt load / mid-edit transient) therefore renders to NOTHING.
  // But the hit-test's lineFullyResolved used to return true for it (its single vertex
  // resolves), so vertexOwners registered that invisible vertex as grabbable and a
  // click near it selected the undrawn line (clip ⊇ draw ⊇ hit 違反). The fix shares
  // the SINGLE domain predicate isDrawableLineVertexCount(≥2) with committed-features,
  // so a sub-2-vertex line contributes NEITHER a grabbable vertex NOR a body.
  describe('degenerate 1-vertex line (renderer/hit-test minimum-vertex parity)', () => {
    /** A root holding one committed line with a SINGLE vertex at (lon,lat). */
    function soloLineRoot(
      lon: number,
      lat: number,
    ): { root: DomainRoot; lineId: ReturnType<typeof asFeatureId> } {
      // lineFeature builds a vertex per point; one point ⇒ a 1-vertex line.
      const ln = lineFeature('f-solo', 'vsolo', [[lon, lat]]);
      expect(ln.feature.kind === 'line' && ln.feature.vertexIds.length).toBe(1);
      return { root: commit(emptyProject(), ln, 1000), lineId: ln.feature.id };
    }

    it('does NOT select the line via its single (invisible) VERTEX', () => {
      const { root } = soloLineRoot(2, 2);
      // Click right on the lone vertex. With the bug this returned a vertex hit on the
      // undrawn line; the fix makes it empty (nothing drawn is grabbable here).
      const at = { lon: 2, lat: 2 };
      const hit = liveHitTestAt(
        { root, time, toScreen, point: toScreen(at) },
        at,
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });

    it('does NOT select the line via a BODY probe at its single vertex', () => {
      const { root } = soloLineRoot(2, 2);
      // A 1-vertex line has no segment, so even the body path must contribute nothing.
      // Probe a hair off the vertex (still inside the grab radius) — still empty.
      const near = toScreen({ lon: 2, lat: 2 });
      const hit = liveHitTestAt(
        { root, time, toScreen, point: { x: near.x + 1, y: near.y + 1 } },
        { lon: 2, lat: 2 },
      );
      expect(hit.kind).toBe(HIT_KIND.Empty);
    });
  });
});

describe('multiPolygonLonSpan memoization (bughunt3 #medium)', () => {
  // drawnAreaAtPoint calls multiPolygonLonSpan(area.shape) for EVERY area on EVERY
  // pointer event that reaches the area-body probe; the span is a triple-nested walk
  // over every vertex. The fix caches it keyed by the IMMUTABLE shape array reference
  // (the resolved shapes are shared across frames via the display-resolution memo). This
  // regression pins BOTH halves of that contract, mirroring feature-layer's shapeRect:
  //  (1) CORRECTNESS — the span equals a fresh full computation, AND
  //  (2) REFERENCE-KEYED CACHE — the SAME array reference returns the IDENTICAL result
  //      object (cache hit, no re-walk), while a structurally-equal but DIFFERENT
  //      reference yields an equal-but-distinct object (cache miss — never a stale span
  //      after the domain rebuilds the shape).
  it('caches the span per shape reference without serving a stale value', () => {
    const shape: GeoMultiPolygon = [
      [
        // Outer ring spanning lon [-10, 20].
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
    // Same reference ⇒ exact same object back (proves it was cached, not re-walked).
    expect(multiPolygonLonSpan(shape)).toBe(first);

    // Structurally identical but a NEW reference ⇒ recomputed (equal, not same).
    const cloned: GeoMultiPolygon = shape.map((piece) =>
      piece.map((ring) => ring.map((c) => ({ ...c }))),
    );
    const cloneSpan = multiPolygonLonSpan(cloned);
    expect(cloneSpan).toEqual(expected);
    expect(cloneSpan).not.toBe(first);

    // Empty shape caches `undefined` (教訓 5.18 absence, not a crash) — the sentinel
    // `.has` path must treat undefined as a real cached result, not a miss.
    const empty: GeoMultiPolygon = [];
    expect(multiPolygonLonSpan(empty)).toBeUndefined();
    expect(multiPolygonLonSpan(empty)).toBeUndefined();
  });
});

// --- FR-87: active-feature EDGE-midpoint handles ------------------------------
//
// The ACTIVE feature exposes grabbable edge-midpoint handles (add-a-new-vertex, U24
// EDIT_TOOL.EdgeAdd). A click on an edge midpoint returns an HIT_KIND.Edge carrying the
// edge's endpoint ids (and ringId for a leaf), probed AFTER vertices (頂点優先) and
// BEFORE the body. An edge handle is selection-scoped, so it is only returned when the
// clicked feature is the active feature.
describe('liveHitTestAt — active-feature edge-midpoint handles (FR-87)', () => {
  const time = timePointYear(1000);

  it('returns an EDGE hit at a leaf edge midpoint of the ACTIVE feature (ring + endpoints)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0); // corners (0,0)(4,0)(4,4)(0,4)
    const root = commit(emptyProject(), a, 1000);
    // Midpoint of the bottom edge va-0(0,0)→va-1(4,0) is (2,0), inside the body but far
    // (>8px at zoom 10) from every corner vertex.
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
    const root = commit(emptyProject(), a, 1000);
    // An interior point near the bottom edge but strictly inside the body: with NO active
    // feature the edge handles are not probed, so this resolves to the body (not an Edge).
    const inside = { lon: 2, lat: 1 };
    const hit = liveHitTestAt({ root, time, toScreen, point: toScreen(inside) }, inside);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('prefers a VERTEX over an edge midpoint within the same radius (頂点優先)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    // Click exactly on the corner vertex va-0 (0,0): the vertex handle must win over any
    // edge handle whose midpoint is also nearby.
    const corner = { lon: 0, lat: 0 };
    const hit = liveHitTestAt(
      { root, time, toScreen, point: toScreen(corner), activeFeature: a.feature.id },
      corner,
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) expect(hit.vertexId).toBe(asVertexId('va-0'));
  });

  it('returns an EDGE hit for a LINE active feature (no ringId)', () => {
    const ln = lineFeature('f-l', 'vl', [
      [0, 0],
      [10, 0],
    ]);
    const root = commit(emptyProject(), ln, 1000);
    // Midpoint of the single segment vl-0(0,0)→vl-1(10,0) is (5,0), far from both ends.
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

// --- active-leaf-handles-draw-hit: 集約で省略された active leaf の頂点ハンドルは掴める ---
//
// active-feature-handles.ts draws the ACTIVE feature's OWN vertex handles via
// computeHandles(activeFeature) REGARDLESS of its display verdict — a user who explicitly
// selected a leaf sees its handles even when the leaf is aggregation-OMITTED (drawn as the
// parent's 集約形状). But the hit-test's vertex step iterated ONLY the `owners` map, which
// carries verdict-Real vertices — so an omitted active leaf's DRAWN vertex handle could NOT
// be grabbed (描画 ⊋ ヒット). FR-87 already fixed this for EDGE midpoints by probing
// computeHandles(activeFeature) directly; this extends the SAME pattern to VERTICES, so the
// active feature's drawn vertices are grabbable at exactly the position they are drawn
// (draw ⊇ hit). A NON-active omitted leaf's vertices stay ungrabbable (no over-grab).
describe('liveHitTestAt — aggregation-omitted ACTIVE leaf vertex handles (active-leaf-handles-draw-hit)', () => {
  const time = timePointYear(1000);
  const aggregatedControl = {
    globalDepth: 0,
    focus: { originId: null, depth: 0, emphasize: false },
  };

  /** An aggregate `agg` over two child leaves at [0,4]² and [6,10]² (parented). */
  function aggregateHierarchy(): {
    root: DomainRoot;
    aggId: Feature['id'];
    childAId: Feature['id'];
    childBId: Feature['id'];
  } {
    const childA = squareLeaf('f-childA', 'vca', 0, 0); // [0,4]×[0,4]
    const childB = squareLeaf('f-childB', 'vcb', 6, 0); // [6,10]×[0,4]
    const aggId = asFeatureId('f-agg');
    const childAp = { feature: withParentId(childA.feature, aggId), vertices: childA.vertices };
    const childBp = { feature: withParentId(childB.feature, aggId), vertices: childB.vertices };
    const agg = createAggregateFeature(
      aggId,
      createBasicAttributes('f-agg', 0, 0),
      color,
    );
    let root = commit(emptyProject(), { feature: agg, vertices: [] }, 1000);
    root = commit(root, childAp, 1000);
    root = commit(root, childBp, 1000);
    return { root, aggId, childAId: childAp.feature.id, childBId: childBp.feature.id };
  }

  it('grabs the DRAWN vertex handle of an omitted ACTIVE leaf (its child is not verdict-Real)', () => {
    const { root, childAId } = aggregateHierarchy();
    // Child A is aggregation-omitted at N=0, but it IS the active feature, so its own
    // handles are drawn. Its (4,4) corner handle must be grabbable at its drawn position.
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
      expect(hit.vertexId).toBe(asVertexId('vca-2')); // corner (4,4) = index 2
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
    const marker = pointFeature('independent', 'vp', 4, 4);
    const root = commit(hierarchy, marker, 1000);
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
    // Child A is active, but we click just INSIDE child B's (6,0) corner (within the grab
    // radius of it: ~2.8px at zoom 10). Child B is omitted and NOT active, so its vertex is
    // not grabbable — the click falls through to the drawn aggregate body (its 集約形状
    // covers child B's footprint). If child B's vertex were wrongly grabbable this would be
    // a Vertex hit on child B.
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
    expect(hit.kind).not.toBe(HIT_KIND.Vertex);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
  });

  it('with NO active feature the omitted leaf vertex stays ungrabbable (regression: verdict gate intact)', () => {
    const { root, aggId } = aggregateHierarchy();
    // Same click on child A's (4,4) corner, but no active feature: the omitted child's
    // vertex is not drawn/grabbable, so the cursor resolves to the aggregate body.
    const corner = { lon: 3.9, lat: 3.9 };
    const hit = liveHitTestAt(
      { root, time, displayControl: aggregatedControl, toScreen, point: toScreen(corner) },
      corner,
    );
    expect(hit.kind).not.toBe(HIT_KIND.Vertex);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(aggId);
  });

  it('a VERTEX of the omitted active leaf still wins over its own EDGE midpoint (頂点優先)', () => {
    const { root, childAId } = aggregateHierarchy();
    // Click exactly on child A's (0,0) corner: the vertex handle must win over any edge
    // handle whose midpoint is nearby, matching the vertex-first priority.
    const corner = { lon: 0, lat: 0 };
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
      expect(hit.vertexId).toBe(asVertexId('vca-0'));
    }
  });
});

/** screenToWorld against the wrap test camera (centerLon 360). */
function screenToWorldFor(s: { x: number; y: number }): { lon: number; lat: number } {
  const w = screenToWorld(s, { centerLon: 360, centerLat: 2, zoom: 10 }, {
    widthCss: 200,
    heightCss: 200,
    devicePixelRatio: 1,
  });
  return { lon: w.lon, lat: w.lat };
}

/** screenToWorld against an arbitrary camera (for the wide zoom-out case). */
function worldToScreen2(
  s: { x: number; y: number },
  cam: Camera,
): { lon: number; lat: number } {
  const w = screenToWorld(s, cam, { widthCss: 200, heightCss: 200, devicePixelRatio: 1 });
  return { lon: w.lon, lat: w.lat };
}

// --- FR-80 rubber-band rectangle: the vertices inside a world box -------------------
//
// The rubber-band resolver enumerates the SAME grabbable (drawn) vertices the click
// hit-test grabs, over the shared display resolution — so a rectangle selects exactly
// what the user sees (描画 ⊇ ヒット, 単一真実源 5.29). One owner (FR-81): the first
// grabbable owner with a vertex in the box wins.
describe('verticesInRectangle (FR-80 rubber-band)', () => {
  const time = timePointYear(1000);

  it('returns the vertices of a leaf inside the world box', () => {
    // A 4×4 square leaf with corners at (0,0)..(4,4).
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    // A box that encloses the two lower corners (0,0) and (4,0) but not the upper ones.
    const hit = verticesInRectangle({ root, time }, { lon: -1, lat: -1 }, { lon: 5, lat: 1 });
    expect(hit).not.toBeNull();
    expect(hit!.ownerFeatureId).toBe(a.feature.id);
    expect(hit!.vertexIds).toEqual(new Set([asVertexId('va-0'), asVertexId('va-1')]));
  });

  it('returns all four corners when the box encloses the whole leaf (corner order agnostic)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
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
    const root = commit(emptyProject(), a, 1000);
    const hit = verticesInRectangle({ root, time }, { lon: 50, lat: 50 }, { lon: 60, lat: 60 });
    expect(hit).toBeNull();
  });

  it('returns only ONE owner when the box spans vertices of two features (FR-81)', () => {
    // Two disjoint square leaves; a box that encloses BOTH must resolve to a single owner.
    const a = squareLeaf('f-a', 'va', 0, 0); // [0,4]²
    const b = squareLeaf('f-b', 'vb', 10, 0); // [10,14]×[0,4]
    let root = commit(emptyProject(), a, 1000);
    root = commit(root, b, 1000);
    const hit = verticesInRectangle({ root, time }, { lon: -1, lat: -1 }, { lon: 20, lat: 5 });
    expect(hit).not.toBeNull();
    // Exactly one owner, and every returned vertex belongs to it (never a mix).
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
    const root = commit(commit(emptyProject(), a, 1000), b, 1000);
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

  // --- bughunt (敵対レビュー CONFIRMED): 矩形選択が ±360° ラップ複製を取りこぼす ------
  //
  // The renderer draws every vertex once per ±360° turn its longitude overlaps the view
  // (canvas2d-renderer → wrapTurnsForLonSpan), and the CLICK hit-test grabs any drawn
  // replica (liveHitTestAt uses `drawnLonOffsets` per vertex). But `verticesInRectangle`
  // compared the vertex's RAW canonical lon against the box's [lonMin, lonMax] — it never
  // enumerated the ±360° replicas. So when the map is panned/wrapped so a vertex is VISIBLE
  // (and click-grabbable) only as a +360° replica, a rubber-band drawn around that VISIBLE
  // replica selected NOTHING — the rectangle-hit and click-hit parity broke (描画 ⊇ クリック
  // ⊋ 矩形). The fix enumerates the SAME `drawnLonOffsets` the click path uses, so a replica
  // inside the box counts (single truth source).
  //
  // Setup mirrors the click wrap-parity block above: a camera centred one world turn east
  // (centerLon 360) so the on-screen window is lon ∈ [350, 370]; a leaf stored at canonical
  // [0,4]² is OFF this window but its +360° replica lands at [360,364]² — on screen. The
  // rubber-band's world corners come from the renderer inverse, so they carry the CONTINUOUS
  // lon at the replica (≈360–364), not the canonical 0–4.
  describe('±360° wrap-replica is rubber-band selectable (rectangle/click wrap parity)', () => {
    const wrapCamera: Camera = { centerLon: 360, centerLat: 2, zoom: 10 };
    const wrapViewport: Viewport = viewport;
    const wrapToScreen = (w: { lon: number; lat: number }) =>
      worldToScreen(w, wrapCamera, wrapViewport);
    const wrap = { camera: wrapCamera, viewport: wrapViewport };

    it('a box around a +360° replica selects the leaf (same set the click hit-test grabs)', () => {
      const a = squareLeaf('f-a', 'va', 0, 0); // canonical [0,4]²; replica [360,364]²
      const root = commit(emptyProject(), a, 1000);
      // Box drawn around the replica: continuous world lon [359, 365], lat [-1, 5]. It
      // encloses all four replica corners (lon 360/364, lat 0/4) yet no canonical vertex
      // lon (0..4) lies in [359,365] — so the raw-lon compare finds nothing (the bug).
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
      const a = squareLeaf('f-a', 'va', 0, 0); // replica [360,364]²
      const root = commit(emptyProject(), a, 1000);
      // A box that hugs ONLY the replica's lower-left corner region [359,361]×[-1,1]:
      // it must contain exactly the replica of the (0,0) corner (lon 360), and none of
      // the other replica corners (lon 364) nor any spurious replica.
      const hit = verticesInRectangle(
        { root, time, wrap },
        { lon: 359, lat: -1 },
        { lon: 361, lat: 1 },
      );
      expect(hit).not.toBeNull();
      expect(hit!.vertexIds).toEqual(new Set([asVertexId('va-0')]));
    });

    it('unpanned box still selects by canonical lon (no regression when a wrap frame is present)', () => {
      const a = squareLeaf('f-a', 'va', 0, 0); // [0,4]²
      const root = commit(emptyProject(), a, 1000);
      // A CANONICAL-frame box (lon [-1,5]) with the DEFAULT (unpanned) camera as the wrap
      // frame: the canonical position IS on-screen, so the renderer draws offset 0 and the
      // enumeration includes it — the leaf is selected exactly as the pre-wrap code did.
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

// FR-113 — a filter-hidden feature is NOT selectable (draw == hit == 単一解決): the click
// falls through to whatever is drawn beneath it, and re-showing restores selectability.
describe('liveHitTestAt — FR-113 display filter (hidden features are click-through)', () => {
  const time = timePointYear(1000);

  afterEachClearCaches();

  it('個別非表示: clicking a hidden stand-alone leaf selects nothing (消したのに掴めない)', () => {
    const a = squareLeaf('f-a', 'va', 0, 0); // [0,4]×[0,4]
    const root = commit(emptyProject(), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, point: toScreen(centre) },
      centre,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('種別オフ: hiding the POINT over an area makes the click fall through to the AREA body', () => {
    const area = bigSquareLeaf('f-area', 'var', 0, 0, 10); // [0,10]²
    const point = pointFeature('f-pt', 'vpt', 5, 5); // drawn on top, inside the area
    let root = commit(emptyProject(), area, 1000);
    root = commit(root, point, 1000);
    const at = { lon: 5, lat: 5 };

    // Baseline (no filter): the point (its vertex) is grabbed.
    const plain = liveHitTestAt({ root, time, toScreen, point: toScreen(at) }, at);
    expect(plain.kind).toBe(HIT_KIND.Vertex);
    if (plain.kind === HIT_KIND.Vertex) expect(plain.featureId).toBe(point.feature.id);

    // 点オフ: the point is not drawn → not grabbable → the click resolves to the AREA body.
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
      const root = commit(commit(emptyProject(), a, 1000), b, 1000);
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
    const root = commit(emptyProject(), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const hidden = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    expect(
      liveHitTestAt({ root, time, toScreen, filter: hidden, point: toScreen(centre) }, centre).kind,
    ).toBe(HIT_KIND.Empty);
    // Re-show (hidden:false) → the body is grabbable once more.
    const shown = setIndividualHidden(hidden, a.feature.id, false);
    const hit = liveHitTestAt({ root, time, toScreen, filter: shown, point: toScreen(centre) }, centre);
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  // **手直し B7（旧 `docs/現状.md` B47）/ 設計書 §D.6 の規則 1・3。**
  //
  // 「選択中の地物と親までの道筋は、表示条件・深さ・個別非表示のいずれに関わらず必ず描く」
  // を入れたとき、**入れたのは描画列だけ**だった。当たり判定は表示条件の判定をそのまま
  // 読んでいたので、**画面に見えているのに押しても掴めない**（親が代わりに選ばれる）。
  // 見えているものは掴める、を当たり判定の側でも固定する。
  it('必ず描く: 隠れていても「選んでいる」地物は本体を掴める（手直し B7 / §D.6）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0); // [0,4]×[0,4]
    const root = commit(emptyProject(), a, 1000);
    const centre = { lon: 2, lat: 2 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);

    // 選んでいないときは掴めない（隠れているとはそういうこと）。
    expect(
      liveHitTestAt({ root, time, toScreen, filter, point: toScreen(centre) }, centre).kind,
    ).toBe(HIT_KIND.Empty);

    // **選んでいるあいだは描かれる**（規則 1）ので、**掴める**（B7）。
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: a.feature.id, point: toScreen(centre) },
      centre,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('必ず描く: 選んでいるのが別の地物なら、隠れているものは掴めないまま', () => {
    // 「選んでいるあいだだけ」であることの確認。必ず描く集合は選択から導くので、別のものを
    // 選んでいるあいだは隠れたままである（不要な地物まで選択できるようになっていない）。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 20, 20);
    let root = commit(emptyProject(), a, 1000);
    root = commit(root, b, 1000);
    const centre = { lon: 2, lat: 2 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: b.feature.id, point: toScreen(centre) },
      centre,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });

  it('F2: a hidden ACTIVE feature exposes NO grabbable handles (activeHandles gated)', () => {
    // The active feature's OWN handles are normally probed even for aggregation-omitted
    // leaves (FR-87); but an FR-113-HIDDEN active feature must expose none — so clicking
    // its vertex resolves to EMPTY, not a Vertex hit (defense-in-depth for the heal).
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const corner = { lon: 0, lat: 0 };
    const filter = setIndividualHidden(DEFAULT_FILTER_STATE, a.feature.id, true);
    const hit = liveHitTestAt(
      { root, time, toScreen, filter, activeFeature: a.feature.id, point: toScreen(corner) },
      corner,
    );
    expect(hit.kind).toBe(HIT_KIND.Empty);
  });
});

// --- B128: 選んでいる地物の上位領域は、押しても選ばれない ----------------------------
//
// 設計書 §D.6 の規則 1（選んでいる地物と上位領域までの道筋を必ず描く）は、深さで開いていて
// 描かれていない上位領域を、下位領域を合わせた形で塗って描画列のいちばん上に重ねていた。
// 当たり判定も同じ列を上から見るので、**横の地物を押しても上位領域が選ばれた**。
// 直しの規則（設計案 2026-11-08 §2.2 の案 A）: 選んでいる地物の上位領域は、今の深さで描かれて
// いないときは枠線だけで示し、押しても選ばれない。今の深さで描かれているものは選択によって
// 覆われない。地図で押すと、いま描かれているもののうち、押した所にあるものが選ばれる。
describe('liveHitTestAt — B128: 選んでいる地物の上位領域は押しても選ばれない', () => {
  const time = timePointYear(1000);
  afterEachClearCaches();

  /** 集約地物 agg の下に A [0,4]² と B [6,10]×[0,4]。 */
  function twoLevel(): { root: DomainRoot; agg: FeatureId; a: FeatureId; b: FeatureId } {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 6, 0);
    const agg = asFeatureId('f-agg');
    let root = commit(
      emptyProject(),
      { feature: createAggregateFeature(agg, createBasicAttributes('f-agg', 0, 0), color), vertices: [] },
      1000,
    );
    root = commit(root, { feature: withParentId(a.feature, agg), vertices: a.vertices }, 1000);
    root = commit(root, { feature: withParentId(b.feature, agg), vertices: b.vertices }, 1000);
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
    let root = commit(
      emptyProject(),
      { feature: createAggregateFeature(fed, createBasicAttributes('f-fed', 0, 0), color), vertices: [] },
      1000,
    );
    root = commit(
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
    root = commit(root, { feature: withParentId(s1.feature, rep), vertices: s1.vertices }, 1000);
    root = commit(root, { feature: withParentId(s2.feature, rep), vertices: s2.vertices }, 1000);
    root = commit(root, { feature: withParentId(nor.feature, fed), vertices: nor.vertices }, 1000);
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
    // 深さ 0 で畳まれている A は、選んでいるあいだ自分の形で塗って描くので掴める（手直し B7）。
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
    // 共和国そのものは深さ 1 で集約の形として描かれているので、押せば共和国。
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

  // 審査で見つかった組: 全体の深さ 2 で、王国（または S1）に「この地物の上下だけ見る」を深さ 0 で
  // 当てると、連邦は上下だけ見るの深さ 0 で集約の形として描かれ、共和国は全体の深さ 2 で開いている。
  // 共和国を（一覧から）選んで S2 を押すと、描かれている連邦を道筋として上へ積んでいたので、連邦の
  // 塗りが S1・S2 を覆い、連邦が選ばれた。今の深さで描かれている上位領域は上へ積まない。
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
  // ヒット判定は、非選択時のヒット判定か、選んでいる地物そのものだけ。選んでいる地物そのものになるのは、
  // 深さで畳まれていて塗って描いている（手直し B7）とき。(2) ヒット判定の結果は、描画リストで押した
  // 位置にある **塗った** 面のうちいちばん上のもの（枠線だけは当たらない）。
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

  // 審査の低 1: 集約地物の下位領域が全部表示条件で隠れていると、選んだ集約地物は「開いている」
  // のではなく描かれる下位領域が無いので、自分の形で塗りつぶして描画し、クリックすれば当たり判定に
  // 入る。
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

// --- A6: ハンドルが描かれていない局面では、頂点も辺中点も掴ませない ---------------
//
// 増分 5 の手直し A6 / GPT #2 / バグ狩り #15。ハンドルを描く条件は「鍵が開いていて、
// 掴める道具（頂点・動かす）を構えている」ときだけ（`mount/render.ts` の
// `editHandles`）。ところが当たり判定は同じ条件を見ておらず、**読むだけのときも頂点を
// 最優先で返していた** ―― 見えていない頂点の近くを押すと地物ではなく頂点が選ばれ、
// 辺中点では選択が変わらないことすらあった。しかも `app-active-vertex` が立つので
// Escape の階段が「見えない頂点を外す」ぶんだけ 1 段増えていた。
//
// `handlesDrawn: false` は「描かれていない」＝「掴めない」を 1 つの入力で言う。返るのは
// **地物の本体だけ**である（何も返らない、ではない ―― 読むだけでも地物は選べる＝裁定 N-4）。

describe('liveHitTestAt — handlesDrawn（A6: 描かれていないハンドルは掴めない）', () => {
  const time = timePointYear(1000);
  afterEachClearCaches();

  /** 角の頂点 va-0(0,0) のすぐ内側。掴み半径(8px)の内で、かつ本体の内部。 */
  const nearCorner = { lon: 0.2, lat: 0.2 };
  /** 下辺 va-0(0,0)→va-1(4,0) の中点(2,0)のすぐ内側。 */
  const nearEdgeMid = { lon: 2, lat: 0.2 };

  it('省略すれば従来どおり頂点が返る（既定は true。既存の契約が生きている）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, point: toScreen(nearCorner) },
      nearCorner,
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
    if (hit.kind === HIT_KIND.Vertex) expect(hit.vertexId).toBe(asVertexId('va-0'));
  });

  it('handlesDrawn:false ⇒ 頂点の真上でも、その頂点を持つ地物の本体が返る', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(nearCorner) },
      nearCorner,
    );
    // 「何も返さない」ではない ―― 読むだけでも見えている地物は選べる（裁定 N-4）。
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('handlesDrawn:true を明示しても従来どおり頂点（true/false が対称に効く）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: true, point: toScreen(nearCorner) },
      nearCorner,
    );
    expect(hit.kind).toBe(HIT_KIND.Vertex);
  });

  it('省略すれば辺中点は従来どおり Edge が返る（FR-87 の既存の契約）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const hit = liveHitTestAt(
      { root, time, toScreen, activeFeature: a.feature.id, point: toScreen(nearEdgeMid) },
      nearEdgeMid,
    );
    expect(hit.kind).toBe(HIT_KIND.Edge);
  });

  it('handlesDrawn:false ⇒ 辺中点の真上でも本体が返る（辺の掴みも消える）', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root = commit(emptyProject(), a, 1000);
    const hit = liveHitTestAt(
      {
        root,
        time,
        toScreen,
        activeFeature: a.feature.id,
        handlesDrawn: false,
        point: toScreen(nearEdgeMid),
      },
      nearEdgeMid,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(a.feature.id);
  });

  it('handlesDrawn:false でも線の本体は掴める（消えるのはハンドルだけ）', () => {
    // 線の中ほど（端点から遠い所）は線本体のヒット判定なので、ハンドルの可否とは無関係に返り
    // 続けなければならない ―― ここまで消すと、閲覧だけでは線が選べなくなる。
    const ln = lineFeature('f-l', 'vl', [
      [0, 0],
      [10, 0],
    ]);
    const root = commit(emptyProject(), ln, 1000);
    const mid = { lon: 5, lat: 0 };
    const hit = liveHitTestAt(
      { root, time, toScreen, handlesDrawn: false, point: toScreen(mid) },
      mid,
    );
    expect(hit.kind).toBe(HIT_KIND.FeatureBody);
    if (hit.kind === HIT_KIND.FeatureBody) expect(hit.featureId).toBe(ln.feature.id);
  });

  it('handlesDrawn:false でも点の地物は掴める（頂点ではなく本体として返る）', () => {
    // 点は「頂点しか持たない地物」なので、頂点を返さなくする直しが行き過ぎると
    // **点が丸ごと選べなくなる**。本体として返ることを固定する。
    const p = pointFeature('f-p', 'vp', 3, 3);
    const root = commit(emptyProject(), p, 1000);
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
    const root = commit(emptyProject(), a, 1000);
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
    const a = squareLeaf('f-a', 'va', 0, 0); // 角 (0,0)(4,0)(4,4)(0,4)
    const root = commit(emptyProject(), a, 1000);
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

/** Clear the shared display / filter memos between cases (fresh roots make this defensive). */
function afterEachClearCaches(): void {
  afterEach(() => {
    clearFilteredDisplayCache();
    clearDisplayResolutionCache();
    clearCommittedFeaturesCache();
  });
}

describe('B1291: 周回した点・線が画面の端に見えるときも掴める', () => {
  it.each([-1,0,1])('%i 周目の左右両端', turn => {
    const viewport={widthCss:480,heightCss:360,devicePixelRatio:1},camera={centerLon:360*turn,centerLat:0,zoom:4};
    const screen=(p:{lon:number;lat:number})=>worldToScreen(p,camera,viewport);
    for(const side of [-1,1]){
      const at = (outside:number) => side*(viewport.widthCss/2+outside)/camera.zoom;
      const point = pointFeature('pt','vpt',at(4),0);
      const line = lineFeature('line','vl',[[at(.5),-10],[at(.5),10]]);
      const edge = side<0?0:viewport.widthCss;
      const pos = {x:edge-side*.25,y:180},world=screenToWorld(pos,camera,viewport);
      const pRoot=commit(emptyProject(),point,1000), lRoot=commit(emptyProject(),line,1000);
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
