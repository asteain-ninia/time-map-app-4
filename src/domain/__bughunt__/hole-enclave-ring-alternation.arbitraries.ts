// hole / enclave / ring-alternation invariants (FR-24/FR-25) under deletion
// and edit streams. Do not relax these checks to paint over a real defect.
//
// 検査の本体は hole-enclave-ring-alternation.property.test.ts と hole-enclave-ring-alternation-N.property.test.ts に割ってある。
// vitest はファイル単位でしか並列に分配しないので、1 本に詰めると全件の待ち時間がその 1 本で決まる。
// ここには各ファイルが共有する生成器・補助だけを置く。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { expect } from '../../test-support/fast-expect';
import { createCoordinate } from '../coordinate';
import { asRingId, asVertexId, type RingId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, isAlternationValid, isTopLevelRing, RING_KIND, type Ring, type Shape } from '../ring';
import { childrenOf, validateAlternation, validateGeometry } from '../ring-hierarchy';
import { getVertex, createVertex, createVertexStore, setVertex, withVertexCoordinate, type VertexStore } from '../vertex';
import { ringSelfIntersects, type GeoRing } from '../geometry/index';

export const SEED = fcSeed(2001);
export const RUNS = 500;
export const cfg = { seed: SEED, numRuns: RUNS } as const;

// Kept separate from `cfg` so a regression is attributable to one seed.
export const SEED2 = fcSeed(2002);
export const RUNS2 = 600;
export const cfg2 = { seed: SEED2, numRuns: RUNS2 } as const;

export function noDanglingParents(shape: Shape): boolean {
  const ids = new Set(shape.rings.map((r) => r.id));
  for (const r of shape.rings) {
    const p = r.parentRingId;
    if (p !== undefined && !ids.has(p)) return false;
  }
  return true;
}

export function noCycles(shape: Shape): boolean {
  const byId = new Map(shape.rings.map((r) => [r.id, r] as const));
  const limit = shape.rings.length + 1;
  for (const start of shape.rings) {
    let cur: Ring | undefined = start;
    let steps = 0;
    while (cur !== undefined) {
      const p = cur.parentRingId;
      if (p === undefined) break;
      cur = byId.get(p);
      steps += 1;
      if (steps > limit) return false;
    }
  }
  return true;
}

export function uniqueIds(shape: Shape): boolean {
  return new Set(shape.rings.map((r) => r.id)).size === shape.rings.length;
}

export function assertStructurallyValid(shape: Shape): void {
  expect(uniqueIds(shape)).toBe(true);
  expect(noDanglingParents(shape)).toBe(true);
  expect(noCycles(shape)).toBe(true);
  expect(isAlternationValid(shape)).toBe(true);
  expect(validateAlternation(shape).valid).toBe(true);
}

export interface GeoShape {
  readonly shape: Shape;
  readonly store: VertexStore;
}

export function rectRing(
  id: RingId,
  cx: number,
  cy: number,
  halfW: number,
  halfH: number,
  kind: typeof RING_KIND.Territory | typeof RING_KIND.Hole,
  parentId: RingId | undefined,
  vertices: { id: VertexId; lon: number; lat: number }[],
): Ring {
  const corners: ReadonlyArray<readonly [number, number]> = [
    [cx - halfW, cy - halfH],
    [cx + halfW, cy - halfH],
    [cx + halfW, cy + halfH],
    [cx - halfW, cy + halfH],
  ];
  const vids: VertexId[] = corners.map(([lon, lat], i) => {
    const vid = asVertexId(`${id}-v${i}`);
    vertices.push({ id: vid, lon, lat });
    return vid;
  });
  return kind === RING_KIND.Territory
    ? createTerritoryRing(id, vids, parentId)
    : createHoleRing(id, vids, parentId ?? asRingId('UNREACHABLE'));
}

export function geoShapeArb(): fc.Arbitrary<GeoShape> {
  return fc
    .array(
      fc.record({
        halfW: fc.double({ min: 4, max: 8, noNaN: true, noDefaultInfinity: true }),
        halfH: fc.double({ min: 4, max: 8, noNaN: true, noDefaultInfinity: true }),
        hasHole: fc.boolean(),
        hasEnclave: fc.boolean(),
        enclaveHasHole: fc.boolean(),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((specs) => {
      const rings: Ring[] = [];
      const vertices: { id: VertexId; lon: number; lat: number }[] = [];
      let counter = 0;
      const fresh = (): RingId => asRingId(`g${counter++}`);

      let bandCenter = -120;
      for (const spec of specs) {
        const cx = bandCenter;
        const cy = 0;
        bandCenter += 40;

        const tId = fresh();
        rings.push(
          rectRing(tId, cx, cy, spec.halfW, spec.halfH, RING_KIND.Territory, undefined, vertices),
        );

        if (!spec.hasHole) continue;
        const hHalfW = spec.halfW * 0.5;
        const hHalfH = spec.halfH * 0.5;
        const hId = fresh();
        rings.push(rectRing(hId, cx, cy, hHalfW, hHalfH, RING_KIND.Hole, tId, vertices));

        if (!spec.hasEnclave) continue;
        const eHalfW = hHalfW * 0.5;
        const eHalfH = hHalfH * 0.5;
        const eId = fresh();
        rings.push(
          rectRing(eId, cx, cy, eHalfW, eHalfH, RING_KIND.Territory, hId, vertices),
        );

        if (!spec.enclaveHasHole) continue;
        const ehId = fresh();
        rings.push(
          rectRing(ehId, cx, cy, eHalfW * 0.5, eHalfH * 0.5, RING_KIND.Hole, eId, vertices),
        );
      }

      const store = createVertexStore(
        vertices.map((v) => createVertex(v.id, createCoordinate(v.lon, v.lat))),
      );
      return { shape: createShape(rings), store };
    });
}

export function storeFinite(store: VertexStore): boolean {
  for (const v of store.byId.values()) {
    if (!Number.isFinite(v.coordinate.lon) || !Number.isFinite(v.coordinate.lat)) {
      return false;
    }
  }
  return true;
}

/** Raw stored geometry via the public store API (no seam unwrap / quantization).
 * Undefined if any vertex is missing (not geometrically checkable). */
export function rawRing(store: VertexStore, ring: Ring): GeoRing | undefined {
  const out: { lon: number; lat: number }[] = [];
  for (const vid of ring.vertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) return undefined;
    out.push(v.coordinate);
  }
  return out;
}

export function allRingsFinite(shape: Shape, store: VertexStore): boolean {
  for (const ring of shape.rings) {
    const geo = rawRing(store, ring);
    if (geo === undefined) continue;
    for (const c of geo) {
      if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return false;
    }
  }
  return true;
}

export function noRingSelfIntersects(shape: Shape, store: VertexStore): boolean {
  for (const ring of shape.rings) {
    const geo = rawRing(store, ring);
    if (geo === undefined) continue;
    if (ringSelfIntersects(geo)) return false;
  }
  return true;
}

// Rich geometry (seed 2004): deletion manufacturing an overlap by absorbing/
// lifting siblings only fires with multiple same-parent siblings, so generate
// up to 3 holes/enclaves per parent in disjoint sub-columns.

export const SEED3 = fcSeed(2004);
export const RUNS3 = 700;
export const cfg3 = { seed: SEED3, numRuns: RUNS3 } as const;

export interface Rect {
  readonly cx: number;
  readonly cy: number;
  readonly halfW: number;
  readonly halfH: number;
}

/** Split into `n` disjoint child rectangles strictly inside the parent, with
 * gutters so siblings never touch and clearance from the top/bottom edge. */
export function disjointChildRects(parent: Rect, n: number): readonly Rect[] {
  if (n <= 0) return [];
  const margin = parent.halfW * 0.15;
  const innerHalfW = parent.halfW - margin;
  const cellWidth = (2 * innerHalfW) / n;
  const childHalfW = cellWidth * 0.3;
  const childHalfH = parent.halfH * 0.4;
  const out: Rect[] = [];
  for (let i = 0; i < n; i += 1) {
    const cellCenter = parent.cx - innerHalfW + cellWidth * (i + 0.5);
    out.push({ cx: cellCenter, cy: parent.cy, halfW: childHalfW, halfH: childHalfH });
  }
  return out;
}

export interface GeoPlan {
  readonly rect: Rect;
  readonly kind: typeof RING_KIND.Territory | typeof RING_KIND.Hole;
  readonly children: readonly GeoPlan[];
}

export function buildTerritoryPlan(
  rect: Rect,
  holeCounts: readonly number[],
  enclaveHoles: number,
): GeoPlan {
  const holeRects = disjointChildRects(rect, holeCounts.length);
  const holes: GeoPlan[] = holeRects.map((hr, i) => {
    const enclaveCount = holeCounts[i] ?? 0;
    const enclaveRects = disjointChildRects(hr, enclaveCount);
    const enclaves: GeoPlan[] = enclaveRects.map((er) => {
      const innerHoleRects = disjointChildRects(er, enclaveHoles);
      const innerHoles: GeoPlan[] = innerHoleRects.map((ihr) => ({
        rect: ihr,
        kind: RING_KIND.Hole,
        children: [],
      }));
      return { rect: er, kind: RING_KIND.Territory, children: innerHoles };
    });
    return { rect: hr, kind: RING_KIND.Hole, children: enclaves };
  });
  return { rect, kind: RING_KIND.Territory, children: holes };
}

export function materializePlan(
  plan: GeoPlan,
  parentId: RingId | undefined,
  fresh: () => RingId,
  rings: Ring[],
  vertices: { id: VertexId; lon: number; lat: number }[],
): void {
  const id = fresh();
  rings.push(
    rectRing(id, plan.rect.cx, plan.rect.cy, plan.rect.halfW, plan.rect.halfH, plan.kind, parentId, vertices),
  );
  for (const child of plan.children) {
    materializePlan(child, id, fresh, rings, vertices);
  }
}

export function richGeoShapeArb(): fc.Arbitrary<GeoShape> {
  return fc
    .array(
      fc.record({
        halfW: fc.double({ min: 10, max: 16, noNaN: true, noDefaultInfinity: true }),
        halfH: fc.double({ min: 10, max: 16, noNaN: true, noDefaultInfinity: true }),
        holeCounts: fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 0, maxLength: 3 }),
        enclaveHoles: fc.integer({ min: 0, max: 2 }),
      }),
      { minLength: 1, maxLength: 3 },
    )
    .map((specs) => {
      const rings: Ring[] = [];
      const vertices: { id: VertexId; lon: number; lat: number }[] = [];
      let counter = 0;
      const fresh = (): RingId => asRingId(`x${counter++}`);
      // Bands 80 apart: top territories of half-width <=16 never touch.
      let bandCenter = -160;
      for (const spec of specs) {
        const rect: Rect = { cx: bandCenter, cy: 0, halfW: spec.halfW, halfH: spec.halfH };
        bandCenter += 80;
        const plan = buildTerritoryPlan(rect, spec.holeCounts, spec.enclaveHoles);
        materializePlan(plan, undefined, fresh, rings, vertices);
      }
      const store = createVertexStore(
        vertices.map((v) => createVertex(v.id, createCoordinate(v.lon, v.lat))),
      );
      return { shape: createShape(rings), store };
    });
}

/** JSON round-trip (plain-data model, lesson 5.20/5.31): a non-plain field
 * (class instance, Map, function, -0, non-finite) surfaces as a mismatch. */
export function jsonRoundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

// Stateful edit stream (seed 22001): translating a top-level subtree by at
// most ±15 cannot collide bands 80 apart with half-width ≤16
// (min gap 80-30-30 = 20 > 0), so validateGeometry must stay clean.

export const SEED4 = fcSeed(22001);
export const RUNS4 = 500;
export const cfg4 = { seed: SEED4, numRuns: RUNS4 } as const;

export interface EditState {
  readonly shape: Shape;
  readonly store: VertexStore;
}

export function subtreeRingIds(shape: Shape, ringId: RingId): ReadonlySet<RingId> {
  const childrenByParent = new Map<RingId, RingId[]>();
  for (const r of shape.rings) {
    const p = r.parentRingId;
    if (p === undefined) continue;
    const bucket = childrenByParent.get(p);
    if (bucket === undefined) childrenByParent.set(p, [r.id]);
    else bucket.push(r.id);
  }
  const out = new Set<RingId>();
  const stack: RingId[] = [ringId];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || out.has(id)) continue;
    out.add(id);
    for (const c of childrenByParent.get(id) ?? []) stack.push(c);
  }
  return out;
}

/** Translate a subtree's vertices by (dLon, dLat) into a NEW store; the shape
 * is unchanged (geometry lives in the store, parent links in the shape). */
export function translateSubtree(
  state: EditState,
  ringId: RingId,
  dLon: number,
  dLat: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const movedVertexIds = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) movedVertexIds.add(vid);
  }
  let store = state.store;
  for (const vid of movedVertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const moved = withVertexCoordinate(
      v,
      createCoordinate(v.coordinate.lon + dLon, v.coordinate.lat + dLat),
    );
    store = setVertex(store, moved);
  }
  return store;
}

export function saveLoadState(state: EditState): EditState {
  const savedShape = JSON.parse(JSON.stringify(state.shape)) as Shape;
  const vertexArray = [...state.store.byId.values()].map((v) => ({
    id: v.id,
    coordinate: { lon: v.coordinate.lon, lat: v.coordinate.lat },
  }));
  const reloadedVertices = (JSON.parse(JSON.stringify(vertexArray)) as typeof vertexArray).map(
    (v) => createVertex(v.id as VertexId, createCoordinate(v.coordinate.lon, v.coordinate.lat)),
  );
  return { shape: savedShape, store: createVertexStore(reloadedVertices) };
}

export function assertFullBundle(state: EditState): void {
  assertStructurallyValid(state.shape);
  expect(storeFinite(state.store)).toBe(true);
  expect(allRingsFinite(state.shape, state.store)).toBe(true);
  expect(noRingSelfIntersects(state.shape, state.store)).toBe(true);
  expect(validateGeometry(state.shape, state.store).violations).toEqual([]);
  // childrenOf must agree with the stored parent links.
  if (state.shape.rings.length > 0) {
    expect(state.shape.rings.filter(isTopLevelRing).length).toBeGreaterThan(0);
  }
  for (const r of state.shape.rings) {
    for (const k of childrenOf(state.shape, r.id)) {
      expect(k.parentRingId).toBe(r.id);
    }
  }
  const reloaded = saveLoadState(state);
  expect(reloaded.shape).toEqual(state.shape);
  for (const v of state.store.byId.values()) {
    const rv = reloaded.store.byId.get(v.id);
    expect(rv).not.toBeUndefined();
    expect(Object.is(rv?.coordinate.lon, v.coordinate.lon)).toBe(true);
    expect(Object.is(rv?.coordinate.lat, v.coordinate.lat)).toBe(true);
  }
}

export type EditCommand =
  | { readonly tag: 'delete'; readonly sel: number }
  | {
      readonly tag: 'translate';
      readonly sel: number;
      readonly dLon: number;
      readonly dLat: number;
    }
  | { readonly tag: 'saveLoad' }
  | { readonly tag: 'noop-delete-absent' };

export function editCommandArb(): fc.Arbitrary<EditCommand> {
  const off = (): fc.Arbitrary<number> =>
    fc.double({ min: -15, max: 15, noNaN: true, noDefaultInfinity: true });
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('delete' as const), sel: sel() }),
    fc.record({
      tag: fc.constant('translate' as const),
      sel: sel(),
      dLon: off(),
      dLat: off(),
    }),
    fc.record({ tag: fc.constant('saveLoad' as const) }),
    fc.record({ tag: fc.constant('noop-delete-absent' as const) }),
  );
}

/** Pick a top-level ring ID from a selector in [0,1). undefined when empty. */
export function pickTopLevel(shape: Shape, sel: number): RingId | undefined {
  const tops = shape.rings.filter(isTopLevelRing);
  if (tops.length === 0) return undefined;
  const idx = Math.min(tops.length - 1, Math.floor(sel * tops.length));
  return tops[idx]?.id;
}

/** Pick any ring ID from a selector in [0,1). undefined when empty. */
export function pickAny(shape: Shape, sel: number): RingId | undefined {
  if (shape.rings.length === 0) return undefined;
  const idx = Math.min(shape.rings.length - 1, Math.floor(sel * shape.rings.length));
  return shape.rings[idx]?.id;
}

export const SEED5 = fcSeed(22002);
export const RUNS5 = 400;
export const cfg5 = { seed: SEED5, numRuns: RUNS5 } as const;

export function translateAnySubtree(
  state: EditState,
  ringId: RingId,
  dLon: number,
  dLat: number,
): VertexStore {
  return translateSubtree(state, ringId, dLon, dLat);
}

/** Extract a TERRITORY subtree as a standalone shape, re-rooted. Territory
 * roots only: re-rooting a hole would need lifting its territory children,
 * which is deletion, not extraction. Callers must pass a territory. */
export function extractTerritorySubtree(shape: Shape, rootId: RingId): Shape {
  const ids = subtreeRingIds(shape, rootId);
  const out: Ring[] = [];
  for (const r of shape.rings) {
    if (!ids.has(r.id)) continue;
    if (r.id === rootId) {
      out.push(createTerritoryRing(r.id, r.vertexIds, undefined));
      continue;
    }
    out.push(r);
  }
  return createShape(out);
}

/** Pick a TERRITORY ring id via a [0,1) selector; undefined only for an
 * empty / all-hole malformed shape. */
export function pickTerritory(shape: Shape, sel: number): RingId | undefined {
  const territories = shape.rings.filter((r) => r.kind === RING_KIND.Territory);
  if (territories.length === 0) return undefined;
  const idx = Math.min(territories.length - 1, Math.floor(sel * territories.length));
  return territories[idx]?.id;
}

export function descendantsLeafFirst(shape: Shape, rootId: RingId): readonly RingId[] {
  const ids = [...subtreeRingIds(shape, rootId)].filter((id) => id !== rootId);
  // A descendant's subtree is strictly smaller than its ancestor's, so sort by subtree size.
  return ids
    .map((id) => ({ id, size: subtreeRingIds(shape, id).size }))
    .sort((a, b) => a.size - b.size)
    .map((x) => x.id);
}

/**
 * Upper cap on a nudge, binding only for a ring with neither parent nor
 * sibling. A fixed 0.4 exceeds the clearance at depth (rings shrink
 * ~0.17-0.51x per level; a level-3 inner hole has clearance ≈0.09, and
 * grown children are 0.2x their parent), so the bound must be derived
 * per target ({@link nudgeClearance}); a fixed bound lets a deep ring be
 * pushed out of its parent while staying green on shallow samples.
 */
export const NUDGE_CAP = 0.4;

/** Fraction of the derived clearance a nudge is allowed to consume. Strictly < 1 so
 * the moved subtree keeps a real margin (never a boundary-contact coin-flip). */
export const NUDGE_FRACTION = 0.5;

export type Bounds = { minLon: number; maxLon: number; minLat: number; maxLat: number };

/** Bounds of a ring's whole subtree (rectangles, so bounds are exact). */
export function subtreeBounds(state: EditState, ringId: RingId): Bounds | undefined {
  const ids = subtreeRingIds(state.shape, ringId);
  let out: Bounds | undefined;
  for (const r of state.shape.rings) {
    if (!ids.has(r.id)) continue;
    const b = ringBounds(state.store, r);
    if (b === undefined) continue;
    out =
      out === undefined
        ? b
        : {
            minLon: Math.min(out.minLon, b.minLon),
            maxLon: Math.max(out.maxLon, b.maxLon),
            minLat: Math.min(out.minLat, b.minLat),
            maxLat: Math.max(out.maxLat, b.maxLat),
          };
  }
  return out;
}

/**
 * Largest translation keeping the subtree inside its parent and clear of
 * siblings, derived from the rectangles: vs the parent, the smallest axis
 * distance to the parent box; vs each sibling, the LARGER axis gap (one
 * separating axis suffices for disjointness). Non-siblings need no term:
 * the subtree stays inside its parent, which separates it from the rest.
 */
export function nudgeClearance(state: EditState, ringId: RingId): number {
  const self = subtreeBounds(state, ringId);
  const ring = state.shape.rings.find((r) => r.id === ringId);
  if (self === undefined || ring === undefined) return 0;
  let limit = Number.POSITIVE_INFINITY;

  const parentId = ring.parentRingId;
  if (parentId !== undefined) {
    const parent = state.shape.rings.find((r) => r.id === parentId);
    const p = parent === undefined ? undefined : ringBounds(state.store, parent);
    if (p === undefined) return 0; // unresolvable parent: refuse to move at all
    limit = Math.min(
      limit,
      self.minLon - p.minLon,
      p.maxLon - self.maxLon,
      self.minLat - p.minLat,
      p.maxLat - self.maxLat,
    );
  }

  for (const other of state.shape.rings) {
    if (other.id === ringId) continue;
    if (other.parentRingId !== parentId) continue;
    const o = subtreeBounds(state, other.id);
    if (o === undefined) continue;
    const gapLon = Math.max(o.minLon - self.maxLon, self.minLon - o.maxLon);
    const gapLat = Math.max(o.minLat - self.maxLat, self.minLat - o.maxLat);
    limit = Math.min(limit, Math.max(gapLon, gapLat));
  }

  if (!Number.isFinite(limit)) return NUDGE_CAP;
  return Math.max(0, Math.min(NUDGE_CAP, limit));
}

export function scaledNudge(state: EditState, ringId: RingId, fraction: number): number {
  return fraction * NUDGE_FRACTION * nudgeClearance(state, ringId);
}

/** A fifth-campaign edit command. `fLon` / `fLat` are FRACTIONS of the target's
 * derived clearance (see {@link scaledNudge}), not absolute degrees. */
export type EditCommand5 =
  | { readonly tag: 'delete-any'; readonly sel: number }
  | {
      readonly tag: 'nudge-any';
      readonly sel: number;
      readonly fLon: number;
      readonly fLat: number;
    }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand5Arb(): fc.Arbitrary<EditCommand5> {
  const nudge = (): fc.Arbitrary<number> =>
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true });
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({
      tag: fc.constant('nudge-any' as const),
      sel: sel(),
      fLon: nudge(),
      fLat: nudge(),
    }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}

// Grow stream (seed 22003): add a centered hole/enclave at 0.2x the leaf
// parent's half-size (strictly contained, no sibling), plus an ascending
// duplicate-free anchor series (FR-54) carried alongside the state.

export const SEED6 = fcSeed(22003);
export const RUNS6 = 350;
export const cfg6 = { seed: SEED6, numRuns: RUNS6 } as const;

export function ringBounds(
  store: VertexStore,
  ring: Ring,
): { minLon: number; maxLon: number; minLat: number; maxLat: number } | undefined {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let any = false;
  for (const vid of ring.vertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) return undefined;
    any = true;
    if (v.coordinate.lon < minLon) minLon = v.coordinate.lon;
    if (v.coordinate.lon > maxLon) maxLon = v.coordinate.lon;
    if (v.coordinate.lat < minLat) minLat = v.coordinate.lat;
    if (v.coordinate.lat > maxLat) maxLat = v.coordinate.lat;
  }
  if (!any) return undefined;
  return { minLon, maxLon, minLat, maxLat };
}

export function isLeafRing(shape: Shape, ringId: RingId): boolean {
  return childrenOf(shape, ringId).length === 0;
}

/** Grow state: shape, store, fresh-id counter (added ids never collide),
 * and an ascending duplicate-free anchor series. */
export interface GrowState {
  readonly shape: Shape;
  readonly store: VertexStore;
  readonly nextId: number;
  readonly anchors: readonly number[];
}

export function anchorsAscendingUnique(anchors: readonly number[]): boolean {
  for (let i = 1; i < anchors.length; i += 1) {
    const prev = anchors[i - 1];
    const cur = anchors[i];
    if (prev === undefined || cur === undefined) return false;
    if (!(cur > prev)) return false;
  }
  return true;
}

/** Insert keeping the list sorted & unique; an existing value is a no-op
 * (at most one anchor per position). */
export function insertAnchor(anchors: readonly number[], value: number): readonly number[] {
  if (anchors.includes(value)) return anchors;
  const out = [...anchors, value].sort((a, b) => a - b);
  return out;
}

export function removeAnchorAt(anchors: readonly number[], idx: number): readonly number[] {
  if (idx < 0 || idx >= anchors.length) return anchors;
  return anchors.filter((_, i) => i !== idx);
}

/** Add a centered hole at 0.2x into a LEAF territory; undefined if not an
 * addable leaf territory (no children, resolvable bounds). */
export function addHoleToLeafTerritory(
  state: GrowState,
  territoryId: RingId,
): { state: GrowState; addedId: RingId } | undefined {
  const territory = state.shape.rings.find((r) => r.id === territoryId);
  if (territory === undefined || territory.kind !== RING_KIND.Territory) return undefined;
  if (!isLeafRing(state.shape, territoryId)) return undefined;
  const b = ringBounds(state.store, territory);
  if (b === undefined) return undefined;
  const cx = (b.minLon + b.maxLon) / 2;
  const cy = (b.minLat + b.maxLat) / 2;
  const halfW = ((b.maxLon - b.minLon) / 2) * 0.2;
  const halfH = ((b.maxLat - b.minLat) / 2) * 0.2;
  if (!(halfW > 0) || !(halfH > 0)) return undefined;

  const counter = state.nextId;
  const addedId = asRingId(`add${counter}`);
  const vertices: { id: VertexId; lon: number; lat: number }[] = [];
  const ring = rectRing(addedId, cx, cy, halfW, halfH, RING_KIND.Hole, territoryId, vertices);
  let store = state.store;
  for (const v of vertices) {
    store = setVertex(store, createVertex(v.id, createCoordinate(v.lon, v.lat)));
  }
  const shape = createShape([...state.shape.rings, ring]);
  return {
    state: { shape, store, nextId: counter + 1, anchors: state.anchors },
    addedId,
  };
}

export function addEnclaveToLeafHole(
  state: GrowState,
  holeId: RingId,
): { state: GrowState; addedId: RingId } | undefined {
  const hole = state.shape.rings.find((r) => r.id === holeId);
  if (hole === undefined || hole.kind !== RING_KIND.Hole) return undefined;
  if (!isLeafRing(state.shape, holeId)) return undefined;
  const b = ringBounds(state.store, hole);
  if (b === undefined) return undefined;
  const cx = (b.minLon + b.maxLon) / 2;
  const cy = (b.minLat + b.maxLat) / 2;
  const halfW = ((b.maxLon - b.minLon) / 2) * 0.2;
  const halfH = ((b.maxLat - b.minLat) / 2) * 0.2;
  if (!(halfW > 0) || !(halfH > 0)) return undefined;

  const counter = state.nextId;
  const addedId = asRingId(`add${counter}`);
  const vertices: { id: VertexId; lon: number; lat: number }[] = [];
  const ring = rectRing(addedId, cx, cy, halfW, halfH, RING_KIND.Territory, holeId, vertices);
  let store = state.store;
  for (const v of vertices) {
    store = setVertex(store, createVertex(v.id, createCoordinate(v.lon, v.lat)));
  }
  const shape = createShape([...state.shape.rings, ring]);
  return {
    state: { shape, store, nextId: counter + 1, anchors: state.anchors },
    addedId,
  };
}

export function saveLoadGrowState(state: GrowState): GrowState {
  const reloadedShapeStore = saveLoadState({ shape: state.shape, store: state.store });
  const reloadedAnchors = JSON.parse(JSON.stringify(state.anchors)) as readonly number[];
  return {
    shape: reloadedShapeStore.shape,
    store: reloadedShapeStore.store,
    nextId: state.nextId,
    anchors: reloadedAnchors,
  };
}

export function assertGrowBundle(state: GrowState): void {
  assertFullBundle({ shape: state.shape, store: state.store });
  expect(anchorsAscendingUnique(state.anchors)).toBe(true);
  const reloaded = saveLoadGrowState(state);
  expect(reloaded.shape).toEqual(state.shape);
  expect(reloaded.anchors).toEqual(state.anchors);
  for (const v of state.store.byId.values()) {
    const rv = reloaded.store.byId.get(v.id);
    expect(rv).not.toBeUndefined();
    expect(Object.is(rv?.coordinate.lon, v.coordinate.lon)).toBe(true);
    expect(Object.is(rv?.coordinate.lat, v.coordinate.lat)).toBe(true);
  }
}

export type EditCommand6 =
  | { readonly tag: 'add-hole'; readonly sel: number }
  | { readonly tag: 'add-enclave'; readonly sel: number }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | { readonly tag: 'nudge-any'; readonly sel: number; readonly fLon: number; readonly fLat: number }
  | { readonly tag: 'anchor-insert'; readonly value: number }
  | { readonly tag: 'anchor-remove'; readonly sel: number }
  | { readonly tag: 'save-load' };

export function editCommand6Arb(): fc.Arbitrary<EditCommand6> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  const nudge = (): fc.Arbitrary<number> =>
    fc.double({ min: -1, max: 1, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('add-hole' as const), sel: sel() }),
    fc.record({ tag: fc.constant('add-enclave' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({
      tag: fc.constant('nudge-any' as const),
      sel: sel(),
      fLon: nudge(),
      fLat: nudge(),
    }),
    fc.record({ tag: fc.constant('anchor-insert' as const), value: fc.integer({ min: -50, max: 50 }) }),
    fc.record({ tag: fc.constant('anchor-remove' as const), sel: sel() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
  );
}

// Scale + selection stream (seed 22004): contracting a subtree toward its
// centroid keeps children contained and siblings disjoint; scaling back by
// 1/k restores coordinates only within a float epsilon (not bit-exact).
// A selection must never dangle after its ring is deleted/absorbed.

export const SEED7 = fcSeed(22004);
export const RUNS7 = 450;
export const cfg7 = { seed: SEED7, numRuns: RUNS7 } as const;

export interface SelState {
  readonly shape: Shape;
  readonly store: VertexStore;
  readonly selected: RingId | undefined;
}

/** Selection validity: undefined, or a ring present in the shape. */
export function selectionValid(state: SelState): boolean {
  if (state.selected === undefined) return true;
  return state.shape.rings.some((r) => r.id === state.selected);
}

/** Re-resolve a selection after an edit: keep it if present, else clear it
 * (never leave a dangling selection). */
export function reresolveSelection(
  shape: Shape,
  selected: RingId | undefined,
): RingId | undefined {
  if (selected === undefined) return undefined;
  return shape.rings.some((r) => r.id === selected) ? selected : undefined;
}

export function subtreeCentroid(
  state: SelState,
  ringId: RingId,
): { lon: number; lat: number } | undefined {
  const ids = subtreeRingIds(state.shape, ringId);
  let sumLon = 0;
  let sumLat = 0;
  let n = 0;
  const seen = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) {
      if (seen.has(vid)) continue;
      seen.add(vid);
      const v = getVertex(state.store, vid);
      if (v === undefined) continue;
      sumLon += v.coordinate.lon;
      sumLat += v.coordinate.lat;
      n += 1;
    }
  }
  if (n === 0) return undefined;
  return { lon: sumLon / n, lat: sumLat / n };
}

/** Scale a subtree about a fixed center by k into a NEW store. The center
 * is captured before scaling so forward/inverse share the same pivot. */
export function scaleSubtreeAbout(
  state: SelState,
  ringId: RingId,
  center: { lon: number; lat: number },
  k: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const movedVertexIds = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) movedVertexIds.add(vid);
  }
  let store = state.store;
  for (const vid of movedVertexIds) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const scaled = withVertexCoordinate(
      v,
      createCoordinate(
        center.lon + k * (v.coordinate.lon - center.lon),
        center.lat + k * (v.coordinate.lat - center.lat),
      ),
    );
    store = setVertex(store, scaled);
  }
  return store;
}

export function saveLoadSelState(state: SelState): SelState {
  const reloaded = saveLoadState({ shape: state.shape, store: state.store });
  // The selection is a primitive id (string brand); round-trip it as JSON too so
  // a non-plain selection field would surface as a mismatch.
  const reloadedSel = JSON.parse(JSON.stringify(state.selected ?? null)) as string | null;
  return {
    shape: reloaded.shape,
    store: reloaded.store,
    selected: reloadedSel === null ? undefined : (reloadedSel as RingId),
  };
}

export function assertSelBundle(state: SelState): void {
  assertFullBundle({ shape: state.shape, store: state.store });
  expect(selectionValid(state)).toBe(true);
  const reloaded = saveLoadSelState(state);
  expect(reloaded.shape).toEqual(state.shape);
  expect(reloaded.selected).toEqual(state.selected);
}

export type EditCommand7 =
  | { readonly tag: 'select'; readonly sel: number }
  | { readonly tag: 'delete-selected' }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | { readonly tag: 'scale-any'; readonly sel: number; readonly k: number }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand7Arb(): fc.Arbitrary<EditCommand7> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  // Contraction factor strictly in [0.5, 1.0): never expands (would risk pushing
  // a subtree out of its cell), never collapses below half (keeps geometry simple).
  const factor = (): fc.Arbitrary<number> =>
    fc.double({ min: 0.5, max: 0.999, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('select' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-selected' as const) }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({ tag: fc.constant('scale-any' as const), sel: sel(), k: factor() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}

// Rotate/reflect stream (seed 32002): bands start 80 apart and a rotated
// half-width/height ≤16 rectangle has half-diagonal 16·√2 ≈ 22.6, so two
// bands' extents (≤45.3) never reach across the gap. Reflection is its own
// inverse; assert with a tight epsilon against rounding.

export const SEED8 = fcSeed(32002);
export const RUNS8 = 500;
export const cfg8 = { seed: SEED8, numRuns: RUNS8 } as const;

export interface FullState {
  readonly shape: Shape;
  readonly store: VertexStore;
  readonly selected: RingId | undefined;
  readonly anchors: readonly number[];
}

/** Rotate a subtree about a fixed pivot into a NEW store; the pivot is
 * captured before rotation so forward/inverse share the same center. */
export function rotateSubtreeAbout(
  state: FullState,
  ringId: RingId,
  pivot: { lon: number; lat: number },
  angle: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const dx = v.coordinate.lon - pivot.lon;
    const dy = v.coordinate.lat - pivot.lat;
    const rotated = withVertexCoordinate(
      v,
      createCoordinate(pivot.lon + dx * cos - dy * sin, pivot.lat + dx * sin + dy * cos),
    );
    store = setVertex(store, rotated);
  }
  return store;
}

/** Reflect a subtree across lon = axisLon into a NEW store; its own inverse. */
export function reflectSubtreeAbout(
  state: FullState,
  ringId: RingId,
  axisLon: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const reflected = withVertexCoordinate(
      v,
      createCoordinate(2 * axisLon - v.coordinate.lon, v.coordinate.lat),
    );
    store = setVertex(store, reflected);
  }
  return store;
}

export function saveLoadFullState(state: FullState): FullState {
  const reloaded = saveLoadState({ shape: state.shape, store: state.store });
  const reloadedSel = JSON.parse(JSON.stringify(state.selected ?? null)) as string | null;
  const reloadedAnchors = JSON.parse(JSON.stringify(state.anchors)) as readonly number[];
  return {
    shape: reloaded.shape,
    store: reloaded.store,
    selected: reloadedSel === null ? undefined : (reloadedSel as RingId),
    anchors: reloadedAnchors,
  };
}

export function assertFullStateBundle(state: FullState): void {
  assertFullBundle({ shape: state.shape, store: state.store });
  expect(selectionValid({ shape: state.shape, store: state.store, selected: state.selected })).toBe(
    true,
  );
  expect(anchorsAscendingUnique(state.anchors)).toBe(true);
  const reloaded = saveLoadFullState(state);
  expect(reloaded.shape).toEqual(state.shape);
  expect(reloaded.selected).toEqual(state.selected);
  expect(reloaded.anchors).toEqual(state.anchors);
  for (const v of state.store.byId.values()) {
    const rv = reloaded.store.byId.get(v.id);
    expect(rv).not.toBeUndefined();
    expect(Object.is(rv?.coordinate.lon, v.coordinate.lon)).toBe(true);
    expect(Object.is(rv?.coordinate.lat, v.coordinate.lat)).toBe(true);
  }
}

export function pickTopLevelId(shape: Shape, sel: number): RingId | undefined {
  return pickTopLevel(shape, sel);
}

export type EditCommand8 =
  | { readonly tag: 'select'; readonly sel: number }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | { readonly tag: 'rotate-top'; readonly sel: number; readonly angle: number }
  | { readonly tag: 'reflect-top'; readonly sel: number }
  | { readonly tag: 'anchor-insert'; readonly value: number }
  | { readonly tag: 'anchor-remove'; readonly sel: number }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand8Arb(): fc.Arbitrary<EditCommand8> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  const angle = (): fc.Arbitrary<number> =>
    fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('select' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({ tag: fc.constant('rotate-top' as const), sel: sel(), angle: angle() }),
    fc.record({ tag: fc.constant('reflect-top' as const), sel: sel() }),
    fc.record({ tag: fc.constant('anchor-insert' as const), value: fc.integer({ min: -40, max: 40 }) }),
    fc.record({ tag: fc.constant('anchor-remove' as const), sel: sel() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}

// Shear + rekey stream (seed 32003): vertical shear changes only lat, and
// bands are separated in lon, so bands cannot collide. Rekey-commutes-with-
// delete catches accidental id-string-order dependence in the reorganizer
// (e.g. a localeCompare tie-break).

export const SEED9 = fcSeed(32003);
export const RUNS9 = 500;
export const cfg9 = { seed: SEED9, numRuns: RUNS9 } as const;

/** Vertical shear about a fixed longitude pivot into a NEW store; the pivot
 * is captured before shearing so forward/inverse share the same axis. */
export function shearSubtreeAbout(
  state: FullState,
  ringId: RingId,
  pivotLon: number,
  s: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const sheared = withVertexCoordinate(
      v,
      createCoordinate(v.coordinate.lon, v.coordinate.lat + s * (v.coordinate.lon - pivotLon)),
    );
    store = setVertex(store, sheared);
  }
  return store;
}

/** Consistent renaming of every ring/vertex id by a fixed prefix swap,
 * injective on the generator's id strings, plus the target's image. */
export function rekeyState(
  state: EditState,
  targetId: RingId,
): { state: EditState; targetId: RingId } {
  const ringRename = (id: RingId): RingId => asRingId(`Z__${id}`);
  const vertexRename = (id: VertexId): VertexId => asVertexId(`Z__${id}`);
  const rings: Ring[] = state.shape.rings.map((r) => {
    const newId = ringRename(r.id);
    const newVids = r.vertexIds.map(vertexRename);
    const newParent = r.parentRingId === undefined ? undefined : ringRename(r.parentRingId);
    return r.kind === RING_KIND.Territory
      ? createTerritoryRing(newId, newVids, newParent)
      : createHoleRing(newId, newVids, newParent ?? asRingId('UNREACHABLE'));
  });
  const vertices = [...state.store.byId.values()].map((v) =>
    createVertex(vertexRename(v.id), createCoordinate(v.coordinate.lon, v.coordinate.lat)),
  );
  return {
    state: { shape: createShape(rings), store: createVertexStore(vertices) },
    targetId: ringRename(targetId),
  };
}

/** Structural signature with the `Z__` rekey prefix stripped, so renamed
 * and unrenamed forests compare equal. */
export function structuralSignature(shape: Shape, stripPrefix: boolean): string {
  const strip = (id: string): string =>
    stripPrefix && id.startsWith('Z__') ? id.slice(3) : id;
  return JSON.stringify(
    [...shape.rings]
      .map((r) => ({
        id: strip(r.id),
        kind: r.kind,
        parent: r.parentRingId === undefined ? null : strip(r.parentRingId),
      }))
      .sort((x, y) => x.id.localeCompare(y.id)),
  );
}

export type EditCommand9 =
  | { readonly tag: 'select'; readonly sel: number }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | { readonly tag: 'shear-top'; readonly sel: number; readonly s: number }
  | { readonly tag: 'anchor-insert'; readonly value: number }
  | { readonly tag: 'anchor-remove'; readonly sel: number }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand9Arb(): fc.Arbitrary<EditCommand9> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  // Shear factor: bounded but non-trivial. Affine bijectivity preserves geometry
  // for any finite factor; we cap it to keep coordinates comfortably finite.
  const shear = (): fc.Arbitrary<number> =>
    fc.double({ min: -2, max: 2, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('select' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({ tag: fc.constant('shear-top' as const), sel: sel(), s: shear() }),
    fc.record({ tag: fc.constant('anchor-insert' as const), value: fc.integer({ min: -40, max: 40 }) }),
    fc.record({ tag: fc.constant('anchor-remove' as const), sel: sel() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}

// Anisotropic-scale + absorption stream (seed 32004): both factors < 1, so
// a band's bounding box only shrinks and bands 80 apart cannot collide.
// Deletion removes a ring and its direct children and lifts grandchildren
// (ring-hierarchy.ts deleteHole/deleteTerritory; 教訓5.21).

export const SEED10 = fcSeed(32004);
export const RUNS10 = 450;
export const cfg10 = { seed: SEED10, numRuns: RUNS10 } as const;

/** Scale a subtree by independent factors (kx, ky) about a fixed center
 * into a NEW store; the center is captured before scaling so the inverse
 * shares the same pivot. */
export function scaleSubtreeAnisotropic(
  state: FullState,
  ringId: RingId,
  center: { lon: number; lat: number },
  kx: number,
  ky: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const scaled = withVertexCoordinate(
      v,
      createCoordinate(
        center.lon + kx * (v.coordinate.lon - center.lon),
        center.lat + ky * (v.coordinate.lat - center.lat),
      ),
    );
    store = setVertex(store, scaled);
  }
  return store;
}

export type EditCommand10 =
  | { readonly tag: 'select'; readonly sel: number }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | {
      readonly tag: 'aniso-scale-top';
      readonly sel: number;
      readonly kx: number;
      readonly ky: number;
    }
  | { readonly tag: 'anchor-insert'; readonly value: number }
  | { readonly tag: 'anchor-remove'; readonly sel: number }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand10Arb(): fc.Arbitrary<EditCommand10> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  // Contraction in [0.5, 1.0): never expands, never collapses below half.
  const factor = (): fc.Arbitrary<number> =>
    fc.double({ min: 0.5, max: 0.999, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('select' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({ tag: fc.constant('aniso-scale-top' as const), sel: sel(), kx: factor(), ky: factor() }),
    fc.record({ tag: fc.constant('anchor-insert' as const), value: fc.integer({ min: -40, max: 40 }) }),
    fc.record({ tag: fc.constant('anchor-remove' as const), sel: sel() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}

// Composite-place stream (seed 42001): rotate ∘ uniform-scale about the
// band centroid; a half-width ≤16 square has circumradius ≤16√2≈22.6 <
// the 40 half-gap between 80-spaced bands, so the composite is band-safe.

export const SEED11 = fcSeed(42001);
export const RUNS11 = 600;
export const cfg11 = { seed: SEED11, numRuns: RUNS11 } as const;
// The interleaved stream is the heaviest property (many sub-assertions per step);
// give it a still-large but bounded budget so the campaign stays runnable.
export const cfg11Stream = { seed: SEED11, numRuns: 220 } as const;

/** Scale by k then rotate about the same center into a NEW store; center
 * and (k, angle) are captured before the move so unplaceSubtree inverts it. */
export function placeSubtree(
  state: FullState,
  ringId: RingId,
  center: { lon: number; lat: number },
  k: number,
  angle: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const sx = k * (v.coordinate.lon - center.lon);
    const sy = k * (v.coordinate.lat - center.lat);
    const placed = withVertexCoordinate(
      v,
      createCoordinate(center.lon + sx * cos - sy * sin, center.lat + sx * sin + sy * cos),
    );
    store = setVertex(store, placed);
  }
  return store;
}

/** Inverse of placeSubtree for the same center/k/angle: un-rotate, then
 * un-scale; restores coordinates to a tight float epsilon. */
export function unplaceSubtree(
  state: FullState,
  ringId: RingId,
  center: { lon: number; lat: number },
  k: number,
  angle: number,
): VertexStore {
  const ids = subtreeRingIds(state.shape, ringId);
  const moved = new Set<VertexId>();
  for (const ring of state.shape.rings) {
    if (!ids.has(ring.id)) continue;
    for (const vid of ring.vertexIds) moved.add(vid);
  }
  const cos = Math.cos(-angle);
  const sin = Math.sin(-angle);
  const invK = 1 / k;
  let store = state.store;
  for (const vid of moved) {
    const v = getVertex(store, vid);
    if (v === undefined) continue;
    const dx = v.coordinate.lon - center.lon;
    const dy = v.coordinate.lat - center.lat;
    const rx = dx * cos - dy * sin;
    const ry = dx * sin + dy * cos;
    const restored = withVertexCoordinate(
      v,
      createCoordinate(center.lon + invK * rx, center.lat + invK * ry),
    );
    store = setVertex(store, restored);
  }
  return store;
}

/** Uniform contraction of any subtree about its own centroid (captured
 * here so the inverse is exact); undefined if no resolvable centroid. */
export function uniformScaleAnySubtree(
  state: FullState,
  ringId: RingId,
  k: number,
): { store: VertexStore; center: { lon: number; lat: number } } | undefined {
  const center = subtreeCentroid(
    { shape: state.shape, store: state.store, selected: undefined },
    ringId,
  );
  if (center === undefined) return undefined;
  const store = scaleSubtreeAbout(
    { shape: state.shape, store: state.store, selected: undefined },
    ringId,
    center,
    k,
  );
  return { store, center };
}

export type EditCommand11 =
  | { readonly tag: 'select'; readonly sel: number }
  | { readonly tag: 'delete-selected' }
  | { readonly tag: 'delete-any'; readonly sel: number }
  | {
      readonly tag: 'place-top';
      readonly sel: number;
      readonly k: number;
      readonly angle: number;
    }
  | { readonly tag: 'uscale-any'; readonly sel: number; readonly k: number }
  | { readonly tag: 'anchor-insert'; readonly value: number }
  | { readonly tag: 'anchor-remove'; readonly sel: number }
  | { readonly tag: 'save-load' }
  | { readonly tag: 'rekey-commutes'; readonly sel: number }
  | { readonly tag: 'delete-absent-noop' };

export function editCommand11Arb(): fc.Arbitrary<EditCommand11> {
  const sel = (): fc.Arbitrary<number> =>
    fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true });
  // Contraction in [0.5, 1.0): never expands past parent/cell, never below half.
  const factor = (): fc.Arbitrary<number> =>
    fc.double({ min: 0.5, max: 0.999, noNaN: true, noDefaultInfinity: true });
  const angle = (): fc.Arbitrary<number> =>
    fc.double({ min: -Math.PI, max: Math.PI, noNaN: true, noDefaultInfinity: true });
  return fc.oneof(
    fc.record({ tag: fc.constant('select' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-selected' as const) }),
    fc.record({ tag: fc.constant('delete-any' as const), sel: sel() }),
    fc.record({ tag: fc.constant('place-top' as const), sel: sel(), k: factor(), angle: angle() }),
    fc.record({ tag: fc.constant('uscale-any' as const), sel: sel(), k: factor() }),
    fc.record({ tag: fc.constant('anchor-insert' as const), value: fc.integer({ min: -40, max: 40 }) }),
    fc.record({ tag: fc.constant('anchor-remove' as const), sel: sel() }),
    fc.record({ tag: fc.constant('save-load' as const) }),
    fc.record({ tag: fc.constant('rekey-commutes' as const), sel: sel() }),
    fc.record({ tag: fc.constant('delete-absent-noop' as const) }),
  );
}
