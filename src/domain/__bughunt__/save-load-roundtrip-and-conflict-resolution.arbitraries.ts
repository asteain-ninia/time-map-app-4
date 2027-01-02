// Save-load round-trip + conflict resolution. Seeds are pinned
// disjoint from save-load-roundtrip-identity.property.test.ts (1000–6004);
// each section below adds generators / command kinds the earlier ones never reach.
//
// 検査の本体は save-load-roundtrip-and-conflict-resolution.property.test.ts と save-load-roundtrip-and-conflict-resolution-N.property.test.ts に割ってある。
// vitest はファイル単位でしか並列に分配しないので、1 本に詰めると全件の待ち時間がその 1 本で決まる。
// ここには各ファイルが共有する生成器・補助だけを置く。

import { FAST_CHECK_SEED_OFFSET, fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, changeStart, deleteAnchor, setEnd, applyPastEdit, normalizeSeries, validateSeries, type AnchorSeries, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import { createAggregateFeature, createLeafFeature, createLineFeature, createPointFeature, withColorValues, withParentId, isAreaFeature, type Feature, type LeafFeature, type LineFeature } from '../feature';
import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { eachInOwnSeries } from '../deletion/fixtures';
import { validateHierarchy } from '../hierarchy/validate';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, isAlternationValid, RING_KIND, type Ring } from '../ring';
import { addVertexToLeafRing, deleteLeafVertex, deleteLineVertex } from '../editing/edit-ops';
import { validateRingHierarchy } from '../ring-hierarchy';
import { createHistory, execute, redo, undo } from '../command/history';
import { type Command } from '../command/command';
import { EMPTY_COMMAND_RESULT } from '../command/result';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, setVertex, withVertexCoordinate, type Vertex } from '../vertex';
import { insertVertexIntoAreaEdge } from '../editing/shared-edge-insert';
import { serialize, projectsEqual, type DomainProject, type FeatureHistory, type ProjectSettings, type BaseMapReference } from '../persistence/serialize';
// eslint-disable-next-line no-restricted-imports
import { deserialize } from '../persistence/serialize';
import { parseManifest, PARSE_OUTCOME } from '../persistence';
import {
  checkConsistency, distinctAnchorTimes, INCONSISTENCY, NEVER_EXISTS_DETAIL, type Inconsistency,
} from '../persistence/consistency';
import { repairOptionsFor, REPAIR_OPTION } from '../persistence/repair';
import { repairAndRecheck } from '../persistence/fixtures-repair';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

export const CAL = getCalendar('gregorian');
export const SEED = fcSeed(26001);

export const SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};

export const BASEMAP: BaseMapReference = {
  source: '@preset/equirectangular-world',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

export const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 0.5, 0.75);

export function squareLeaf(id: string, ox: number, oy: number, size: number): {
  feature: Feature;
  vertices: Vertex[];
} {
  const verts = [
    createVertex(asVertexId(`${id}-0`), createCoordinate(ox, oy)),
    createVertex(asVertexId(`${id}-1`), createCoordinate(ox + size, oy)),
    createVertex(asVertexId(`${id}-2`), createCoordinate(ox + size, oy + size)),
    createVertex(asVertexId(`${id}-3`), createCoordinate(ox, oy + size)),
  ];
  const ring = createTerritoryRing(
    asRingId(`${id}-r`),
    verts.map((v) => v.id),
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`地物${id}`, 0, 100),
    COLOR,
    createShape([ring]),
  );
  return { feature, vertices: verts };
}

export function pointFeature(id: string, lon: number, lat: number): { feature: Feature; vertex: Vertex } {
  const v = createVertex(asVertexId(`${id}-v`), createCoordinate(lon, lat));
  const feature = createPointFeature(
    asFeatureId(id),
    createBasicAttributes(`点${id}`, 0, 50),
    pointLineColorOf(COLOR),
    v.id,
    { kindLabel: '都市' },
  );
  return { feature, vertex: v };
}

/** A holed leaf: outer territory + inner hole (FR-24/25 alternation). */
export function holedLeaf(id: string, ox: number, oy: number): { feature: LeafFeature; vertices: Vertex[] } {
  const size = 30;
  const inset = 10;
  const outer = [
    createVertex(asVertexId(`${id}-o0`), createCoordinate(ox, oy)),
    createVertex(asVertexId(`${id}-o1`), createCoordinate(ox + size, oy)),
    createVertex(asVertexId(`${id}-o2`), createCoordinate(ox + size, oy + size)),
    createVertex(asVertexId(`${id}-o3`), createCoordinate(ox, oy + size)),
  ];
  const hole = [
    createVertex(asVertexId(`${id}-h0`), createCoordinate(ox + inset, oy + inset)),
    createVertex(asVertexId(`${id}-h1`), createCoordinate(ox + size - inset, oy + inset)),
    createVertex(asVertexId(`${id}-h2`), createCoordinate(ox + size - inset, oy + size - inset)),
    createVertex(asVertexId(`${id}-h3`), createCoordinate(ox + inset, oy + size - inset)),
  ];
  const terrId = asRingId(`${id}-tr`);
  const territory = createTerritoryRing(terrId, outer.map((v) => v.id));
  const holeRing = createHoleRing(asRingId(`${id}-hr`), hole.map((v) => v.id), terrId);
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`穴地物${id}`, 0, 100),
    COLOR,
    createShape([territory, holeRing]),
  );
  return { feature, vertices: [...outer, ...hole] };
}

/** Two adjacent child leaves tiling a rectangle with no gap, sharing an edge (派生集約 = 子の和, FR-35). */
export function aggregateWithChildren(id: string, ox: number): { features: Feature[]; vertices: Vertex[] } {
  const oy = 0;
  const sTop = createVertex(asVertexId(`${id}-sT`), createCoordinate(ox + 10, oy));
  const sBot = createVertex(asVertexId(`${id}-sB`), createCoordinate(ox + 10, oy + 10));
  const aTL = createVertex(asVertexId(`${id}-aTL`), createCoordinate(ox, oy));
  const aBL = createVertex(asVertexId(`${id}-aBL`), createCoordinate(ox, oy + 10));
  const bTR = createVertex(asVertexId(`${id}-bTR`), createCoordinate(ox + 20, oy));
  const bBR = createVertex(asVertexId(`${id}-bBR`), createCoordinate(ox + 20, oy + 10));
  const parentId = asFeatureId(`${id}-agg`);
  const childAId = asFeatureId(`${id}-cA`);
  const childBId = asFeatureId(`${id}-cB`);
  const ringA = createTerritoryRing(asRingId(`${id}-rA`), [aTL.id, sTop.id, sBot.id, aBL.id]);
  const ringB = createTerritoryRing(asRingId(`${id}-rB`), [sTop.id, bTR.id, bBR.id, sBot.id]);
  const childA = createLeafFeature(
    childAId,
    createBasicAttributes(`子A${id}`, 0, 100),
    COLOR,
    createShape([ringA]),
    { parentId },
  );
  const childB = createLeafFeature(
    childBId,
    createBasicAttributes(`子B${id}`, 0, 100),
    COLOR,
    createShape([ringB]),
    { parentId },
  );
  const aggregate = createAggregateFeature(
    parentId,
    createBasicAttributes(`集約${id}`, 0, 100),
    COLOR,
  );
  return { features: [aggregate, childA, childB], vertices: [sTop, sBot, aTL, aBL, bTR, bBR] };
}

/**
 * The history is OWNED by `ownerId`, which MUST be a feature present in the
 * snapshots (OrphanHistory rule) — for an aggregate that is the aggregate's id,
 * not the synthetic history-slot name, hence the explicit parameter.
 */
export function multiAnchorHistory(
  ownerId: string,
  idForAnchors: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  startYears: readonly number[],
): FeatureHistory {
  const store = createVertexStore([...vertices]);
  const entries = startYears.map((y, i) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`${idForAnchors}-anc-${i}`), createAnchorSnapshot(features, store)),
      timePointYear(y),
      null,
    ),
  );
  return { featureId: asFeatureId(ownerId), series: normalizeSeries(entries, CAL) };
}

export type FeatureKindTag = 'leaf' | 'point' | 'hole' | 'aggregate';

function projectArbRaw(): fc.Arbitrary<DomainProject> {
  const kindArb: fc.Arbitrary<FeatureKindTag> = fc.constantFrom(
    'leaf',
    'point',
    'hole',
    'aggregate',
  );
  return fc
    .array(
      fc.record({
        kind: kindArb,
        years: fc
          .uniqueArray(fc.integer({ min: -200, max: 200 }), { minLength: 1, maxLength: 4 })
          .map((ys) => [...ys].sort((a, b) => a - b)),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((specs) => {
      const histories: FeatureHistory[] = specs.map((spec, i) => {
        const id = `f${i}`;
        // Place each feature 1000 units apart so no spatial overlap at any slice.
        const ox = 1000 + i * 300;
        if (spec.kind === 'leaf') {
          const { feature, vertices } = squareLeaf(id, ox, 0, 10);
          return multiAnchorHistory(id, id, [feature], vertices, spec.years);
        }
        if (spec.kind === 'point') {
          const { feature, vertex } = pointFeature(id, ox, 0);
          return multiAnchorHistory(id, id, [feature], [vertex], spec.years);
        }
        if (spec.kind === 'hole') {
          const { feature, vertices } = holedLeaf(id, ox, 0);
          return multiAnchorHistory(id, id, [feature], vertices, spec.years);
        }
        const { features, vertices } = aggregateWithChildren(id, ox);
        return multiAnchorHistory(`${id}-agg`, id, features, vertices, spec.years);
      });
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

export function allCoordsFinite(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const v of e.anchor.snapshot.vertices.byId.values()) {
        if (!Number.isFinite(v.coordinate.lon) || !Number.isFinite(v.coordinate.lat)) return false;
      }
    }
  }
  for (const m of [
    project.baseMap.meta.lonWest,
    project.baseMap.meta.lonEast,
    project.baseMap.meta.latNorth,
    project.baseMap.meta.latSouth,
    project.settings.gridSpacingDeg,
    project.settings.snapDistancePx,
  ]) {
    if (!Number.isFinite(m)) return false;
  }
  return true;
}

export function seriesValid(project: DomainProject): boolean {
  return project.histories.every((h) => validateSeries(h.series, CAL).ok);
}

/**
 * Ring alternation is structural: a coordinate move never changes ring kinds,
 * so it must hold after EVERY edit.
 */
export function ringsAlternationValid(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind === 'leaf' && !isAlternationValid(f.shape)) return false;
      }
    }
  }
  return true;
}

/**
 * Ring geometry (U07 validateRingHierarchy) is base-only: a raw vertex drag CAN
 * legitimately self-intersect / let a hole escape, which the load-time layer
 * surfaces as RingHierarchyInvalid — the edit op does not forbid it.
 */
export function ringGeometryValid(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind === 'leaf' && !validateRingHierarchy(f.shape, e.anchor.snapshot.vertices).valid) {
          return false;
        }
      }
    }
  }
  return true;
}

/**
 * Hierarchy topology only: structural, so it holds after EVERY edit. The
 * aggregate-shape verdict is excluded (a drag can open an inter-child gap);
 * that is base-only via {@link aggregateUnionValid}.
 */
function presentIds(project: DomainProject): ReadonlySet<FeatureId> {
  return new Set(project.histories.flatMap((h) =>
    h.series.entries.flatMap((e) => e.anchor.snapshot.features.map((f) => f.id)),
  ));
}
export function hierarchyTopologyValid(project: DomainProject): boolean {
  const presentInSomeYear = presentIds(project);
  for (const time of distinctAnchorTimes(project.histories, CAL)) {
    const slice = existingSliceAt(project.histories, time, CAL);
    const res = validateHierarchy(slice.features, { flagEmptyAggregates: false, presentInSomeYear });
    if (res.violations.some((v) => v.kind !== 'aggregate-shape-mismatch' && v.kind !== 'shape-unresolved')) {
      return false;
    }
  }
  return true;
}

export function aggregateUnionValid(project: DomainProject): boolean {
  const presentInSomeYear = presentIds(project);
  for (const time of distinctAnchorTimes(project.histories, CAL)) {
    const slice = existingSliceAt(project.histories, time, CAL);
    const res = validateHierarchy(slice.features, {
      flagEmptyAggregates: false,
      presentInSomeYear,
      vertexStore: sliceVertexStore(slice),
    });
    if (res.violations.some((v) => v.kind === 'aggregate-shape-mismatch' || v.kind === 'shape-unresolved')) {
      return false;
    }
  }
  return true;
}

export function refsResolve(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      const store = e.anchor.snapshot.vertices;
      for (const f of e.anchor.snapshot.features) {
        const refs: string[] = [];
        if (f.kind === 'point') refs.push(f.vertexId);
        if (f.kind === 'line') refs.push(...f.vertexIds);
        if (f.kind === 'leaf') for (const r of f.shape.rings) refs.push(...r.vertexIds);
        for (const vid of refs) if (!store.byId.has(asVertexId(vid))) return false;
      }
    }
  }
  return true;
}

export function roundTripsClean(project: DomainProject): boolean {
  return projectsEqual(project, deserialize(serialize(project)));
}

/**
 * Per-edit battery. Geometric self-intersection / aggregate-gap / containment
 * are NOT here: a drag can create them and the load-time layer surfaces them
 * (see ringGeometryValid / aggregateUnionValid, base-only).
 */
export function checkAllInvariants(project: DomainProject): { ok: boolean; failed: string } {
  if (!allCoordsFinite(project)) return { ok: false, failed: 'finite-coords' };
  if (!seriesValid(project)) return { ok: false, failed: 'series-invariants' };
  if (!ringsAlternationValid(project)) return { ok: false, failed: 'ring-alternation' };
  if (!hierarchyTopologyValid(project)) return { ok: false, failed: 'hierarchy-topology' };
  if (!refsResolve(project)) return { ok: false, failed: 'vertex-refs' };
  if (!roundTripsClean(project)) return { ok: false, failed: 'roundtrip-identity' };
  return { ok: true, failed: '' };
}

export function checkBaseInvariants(project: DomainProject): { ok: boolean; failed: string } {
  const core = checkAllInvariants(project);
  if (!core.ok) return core;
  if (!ringGeometryValid(project)) return { ok: false, failed: 'ring-geometry' };
  if (!aggregateUnionValid(project)) return { ok: false, failed: 'aggregate-union' };
  return { ok: true, failed: '' };
}

export function boundaryRoundTrips(project: DomainProject): { ok: boolean; reason: string } {
  const json = JSON.parse(JSON.stringify(serialize(project)));
  const parsed = parseManifest(json);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) return { ok: false, reason: `parse:${parsed.outcome}` };
  if (!projectsEqual(project, deserialize(parsed.manifest))) return { ok: false, reason: 'not-equal' };
  return { ok: true, reason: '' };
}

export type EditCmd =
  | { tag: 'changeStart'; hi: number; anchorIdx: number; year: number }
  | { tag: 'setEnd'; hi: number; anchorIdx: number; year: number | null }
  | { tag: 'deleteAnchor'; hi: number; anchorIdx: number }
  | { tag: 'insertPastEdit'; hi: number; year: number }
  | { tag: 'recolor'; hi: number; opacity: number }
  | { tag: 'moveVertex'; hi: number; anchorIdx: number; dLon: number; dLat: number };

export function cmdArb(): fc.Arbitrary<EditCmd> {
  return fc.oneof(
    fc.record({
      tag: fc.constant('changeStart' as const),
      hi: fc.nat(),
      anchorIdx: fc.nat(),
      year: fc.integer({ min: -300, max: 300 }),
    }),
    fc.record({
      tag: fc.constant('setEnd' as const),
      hi: fc.nat(),
      anchorIdx: fc.nat(),
      year: fc.option(fc.integer({ min: -300, max: 300 }), { nil: null }),
    }),
    fc.record({ tag: fc.constant('deleteAnchor' as const), hi: fc.nat(), anchorIdx: fc.nat() }),
    fc.record({
      tag: fc.constant('insertPastEdit' as const),
      hi: fc.nat(),
      year: fc.integer({ min: -300, max: 300 }),
    }),
    fc.record({
      tag: fc.constant('recolor' as const),
      hi: fc.nat(),
      opacity: fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
    }),
    fc.record({
      tag: fc.constant('moveVertex' as const),
      hi: fc.nat(),
      anchorIdx: fc.nat(),
      dLon: fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
      dLat: fc.double({ min: -50, max: 50, noNaN: true, noDefaultInfinity: true }),
    }),
  );
}

/** Apply one command to a project; invalid/rejected ops leave the project as-is. */
export function applyCmd(project: DomainProject, cmd: EditCmd): DomainProject {
  const histories = [...project.histories];
  const n = histories.length;
  if (n === 0) return project;
  const hi = cmd.hi % n;
  const history = histories[hi]!;
  const entries = history.series.entries;
  const replaceSeries = (series: AnchorSeries): DomainProject => {
    histories[hi] = { featureId: history.featureId, series };
    return { ...project, histories };
  };

  switch (cmd.tag) {
    case 'changeStart': {
      if (entries.length === 0) return project;
      const target = entries[cmd.anchorIdx % entries.length]!;
      const res = changeStart(history.series, target.anchor.id, timePointYear(cmd.year), CAL);
      return res.ok ? replaceSeries(res.series) : project;
    }
    case 'setEnd': {
      if (entries.length === 0) return project;
      const target = entries[cmd.anchorIdx % entries.length]!;
      const end = cmd.year === null ? null : timePointYear(cmd.year);
      const res = setEnd(history.series, target.anchor.id, end, CAL);
      return res.ok ? replaceSeries(res.series) : project;
    }
    case 'deleteAnchor': {
      if (entries.length === 0) return project;
      const target = entries[cmd.anchorIdx % entries.length]!;
      const res = deleteAnchor(history.series, target.anchor.id, CAL);
      return res.ok ? replaceSeries(res.series) : project;
    }
    case 'insertPastEdit': {
      const newAnchorId = asAnchorId(`${history.featureId}-ins-${cmd.year}`);
      const series = applyPastEdit(
        history.series,
        timePointYear(cmd.year),
        (effective) => {
          const snap =
            effective.kind === 'present'
              ? effective.entry.anchor.snapshot
              : entries[0]!.anchor.snapshot;
          return createAnchor(newAnchorId, snap);
        },
        CAL, 'userEdit',
      );
      return replaceSeries(series);
    }
    case 'recolor': {
      const newColor = createColorInfo(
        true,
        '#102030',
        '#405060',
        '#708090',
        cmd.opacity,
        0.75,
      );
      const newEntries = entries.map((e) => ({
        anchor: createAnchor(
          e.anchor.id,
          createAnchorSnapshot(
            e.anchor.snapshot.features.map((f) => withColorValues(f, newColor)),
            e.anchor.snapshot.vertices,
          ),
        ),
        start: e.start,
        end: e.end,
        secondary: false,
      }));
      return replaceSeries({ entries: newEntries });
    }
    case 'moveVertex': {
      if (entries.length === 0) return project;
      const eIdx = cmd.anchorIdx % entries.length;
      const entry = entries[eIdx]!;
      const store = entry.anchor.snapshot.vertices;
      const vids = [...store.byId.keys()];
      if (vids.length === 0) return project;
      const vid = vids[cmd.anchorIdx % vids.length]!;
      const cur = getVertex(store, vid)!;
      const movedCoordinate = quantizeCoordinate({
        lon: cur.coordinate.lon + cmd.dLon,
        lat: cur.coordinate.lat + cmd.dLat,
      });
      // 1つの番号は1つの座標を指す。同じ番号を移動前と同じ座標で持つほかの記録（ほかの地物の
      // 歴史と、同じ歴史のほかの歴史の錨）にも、同じ新しい座標を書き込む。片方の記録だけ書き
      // 換えると、共有頂点の座標が食い違う状態になる（第277）。
      let targetRingBroke = false;
      let otherRingBroke = false;
      const newHistories = histories.map((h, hIdx) => {
        let changed = false;
        const newEntries = h.series.entries.map((e, i) => {
          const existing = getVertex(e.anchor.snapshot.vertices, vid);
          if (
            existing === undefined ||
            existing.coordinate.lon !== cur.coordinate.lon ||
            existing.coordinate.lat !== cur.coordinate.lat
          ) {
            return e;
          }
          changed = true;
          const newStore = setVertex(
            e.anchor.snapshot.vertices,
            withVertexCoordinate(existing, movedCoordinate),
          );
          // 輪が崩れる操作の扱いは従来どおり（対象の側が崩れても進める）。ただし共有相手の側だけが
          // 新たに崩れる場合は、その操作を何もしない操作にする。
          const broke = e.anchor.snapshot.features.some(
            (f) =>
              f.kind === 'leaf' &&
              validateRingHierarchy(f.shape, e.anchor.snapshot.vertices).valid &&
              !validateRingHierarchy(f.shape, newStore).valid,
          );
          if (broke) {
            if (hIdx === hi && i === eIdx) targetRingBroke = true;
            else otherRingBroke = true;
          }
          return {
            anchor: createAnchor(
              e.anchor.id,
              createAnchorSnapshot(e.anchor.snapshot.features, newStore),
            ),
            start: e.start,
            end: e.end,
            secondary: hIdx === hi && i === eIdx ? false : e.secondary,
          };
        });
        return changed ? { featureId: h.featureId, series: { entries: newEntries } } : h;
      });
      if (otherRingBroke && !targetRingBroke) return project;
      return { ...project, histories: newHistories };
    }
  }
}

// Section 2 — conflict resolution: corrupt into each FR-106 class, drive U14 repair.

export type CorruptionTag =
  | 'missing-vertex'
  | 'duplicate-owner'
  | 'orphan-history'
  | 'parent-cycle'
  | 'dangling-parent'
  | 'vertex-divergence'
  | 'time-conflict';

export function cloneHistories(project: DomainProject): FeatureHistory[] {
  return project.histories.map((h) => ({
    featureId: h.featureId,
    series: {
      entries: h.series.entries.map((e) => ({
        anchor: createAnchor(
          e.anchor.id,
          createAnchorSnapshot(
            [...e.anchor.snapshot.features],
            createVertexStore([...e.anchor.snapshot.vertices.byId.values()]),
          ),
        ),
        start: e.start,
        end: e.end,
        secondary: false,
      })),
    },
  }));
}

export function mapFirstEntryFeatures(
  histories: FeatureHistory[],
  hi: number,
  transform: (features: readonly Feature[]) => Feature[],
): void {
  const h = histories[hi]!;
  const e0 = h.series.entries[0]!;
  histories[hi] = {
    featureId: h.featureId,
    series: {
      entries: h.series.entries.map((e, i) =>
        i === 0
          ? {
              anchor: createAnchor(
                e.anchor.id,
                createAnchorSnapshot(transform(e.anchor.snapshot.features), e.anchor.snapshot.vertices),
              ),
              start: e.start,
              end: e.end,
              secondary: false,
            }
          : e,
      ),
    },
  };
  void e0;
}

/**
 * Inject one corruption class; returns null when it cannot apply to this
 * project shape (caller skips — never assert on an inapplicable injection).
 */
export function corrupt(
  project: DomainProject,
  tag: CorruptionTag,
  pick: number,
): { project: DomainProject; expectKind: string } | null {
  const histories = cloneHistories(project);
  if (histories.length === 0) return null;
  const hi = pick % histories.length;

  switch (tag) {
    case 'missing-vertex': {
      // Restrict to a STANDALONE single-feature history: the
      // DropFeatureWithMissingVertex repair then converges by dropping the one
      // feature. The shared-aggregate-vertex variant is intentionally excluded
      // (no single drop resolves it); the HONESTY law still exercises it.
      const h = histories[hi]!;
      const e0 = h.series.entries[0]!;
      if (e0.anchor.snapshot.features.length !== 1) return null;
      const only = e0.anchor.snapshot.features[0]!;
      if (only.kind === 'aggregate') return null;
      const store = e0.anchor.snapshot.vertices;
      const cited = e0.anchor.snapshot.features.flatMap((f) => {
        if (f.kind === 'point') return [f.vertexId];
        if (f.kind === 'line') return [...f.vertexIds];
        if (f.kind === 'leaf') return f.shape.rings.flatMap((r) => [...r.vertexIds]);
        return [];
      });
      if (cited.length === 0) return null;
      const victim = cited[pick % cited.length]!;
      const kept = [...store.byId.values()].filter((v) => v.id !== victim);
      if (kept.length === [...store.byId.values()].length) return null;
      histories[hi] = {
        featureId: h.featureId,
        series: {
          entries: h.series.entries.map((e, i) =>
            i === 0
              ? {
                  anchor: createAnchor(
                    e.anchor.id,
                    createAnchorSnapshot(e.anchor.snapshot.features, createVertexStore(kept)),
                  ),
                  start: e.start,
                  end: e.end,
                  secondary: false,
                }
              : e,
          ),
        },
      };
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.MissingVertexReference };
    }
    case 'duplicate-owner': {
      const h = histories[hi]!;
      histories.push({ featureId: h.featureId, series: h.series });
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.DuplicateOwnerHistory };
    }
    case 'orphan-history': {
      const h = histories[hi]!;
      const owner = h.featureId;
      histories[hi] = {
        featureId: owner,
        series: {
          entries: h.series.entries.map((e) => ({
            anchor: createAnchor(
              e.anchor.id,
              createAnchorSnapshot(
                e.anchor.snapshot.features.filter((f) => f.id !== owner),
                e.anchor.snapshot.vertices,
              ),
            ),
            start: e.start,
            end: e.end,
            secondary: false,
          })),
        },
      };
      const stillPresent = histories[hi]!.series.entries.some((e) =>
        e.anchor.snapshot.features.some((f) => f.id === owner),
      );
      if (stillPresent) return null;
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.OrphanHistory };
    }
    case 'parent-cycle': {
      const h = histories[hi]!;
      const feats = h.series.entries[0]!.anchor.snapshot.features;
      if (feats.length < 2) return null;
      const a = feats[0]!;
      const b = feats[1]!;
      if (!isAreaFeature(a) || !isAreaFeature(b)) return null;
      mapFirstEntryFeatures(histories, hi, (features) =>
        features.map((f) => {
          if (isAreaFeature(f) && f.id === a.id) return withParentId(f, b.id);
          if (isAreaFeature(f) && f.id === b.id) return withParentId(f, a.id);
          return f;
        }),
      );
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.TreeTopology };
    }
    case 'dangling-parent': {
      const ghost = asFeatureId('ghost-parent-xyz');
      const h = histories[hi]!;
      const first = h.series.entries[0]!.anchor.snapshot.features[0];
      if (first === undefined || !isAreaFeature(first)) return null;
      mapFirstEntryFeatures(histories, hi, (features) =>
        features.map((f) => (isAreaFeature(f) && f.id === first.id ? withParentId(f, ghost) : f)),
      );
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.TreeTopology };
    }
    case 'vertex-divergence': {
      // The detector compares same-id vertices across histories effective at one
      // slice, so both histories are collapsed to a single entry at year 0 to
      // certainly co-resolve there.
      if (histories.length < 2) return null;
      const hA = histories[0]!;
      const hB = histories[1]!;
      const eA = hA.series.entries[0]!;
      const eB = hB.series.entries[0]!;
      const aVerts = [...eA.anchor.snapshot.vertices.byId.values()];
      if (aVerts.length === 0) return null;
      const shared = aVerts[pick % aVerts.length]!;
      const at = timePointYear(0);
      histories[0] = {
        featureId: hA.featureId,
        series: { entries: [{ anchor: eA.anchor, start: at, end: null, secondary: false }] },
      };
      // B: single entry at year 0, store augmented with the SAME id at a divergent
      // coordinate (+25,+25 — far beyond the U06 quantization grid, so not noise).
      const divergent = createVertex(
        shared.id,
        createCoordinate(shared.coordinate.lon + 25, shared.coordinate.lat + 25),
      );
      const bStore = createVertexStore([...eB.anchor.snapshot.vertices.byId.values(), divergent]);
      histories[1] = {
        featureId: hB.featureId,
        series: {
          entries: [
            {
              anchor: createAnchor(
                eB.anchor.id,
                createAnchorSnapshot(eB.anchor.snapshot.features, bStore),
              ),
              start: at,
              end: null,
              secondary: false,
            },
          ],
        },
      };
      return {
        project: { ...project, histories },
        expectKind: INCONSISTENCY.VertexCoordinateDivergence,
      };
    }
    case 'time-conflict': {
      // Bypass normalizeSeries to hand-build an INV-1 violation. Needs ≥2 entries.
      const h = histories[hi]!;
      if (h.series.entries.length < 2) return null;
      const reversed: AnchorEntry[] = [];
      const e0 = h.series.entries[0]!;
      const e1 = h.series.entries[1]!;
      const badStart = timePointYear(
        (e0.start.granularity === 'year' ? e0.start.year : 0) - 5,
      );
      reversed.push(e0);
      reversed.push({ anchor: e1.anchor, start: badStart, end: e1.end, secondary: false });
      for (let i = 2; i < h.series.entries.length; i += 1) reversed.push(h.series.entries[i]!);
      const candidate: AnchorSeries = { entries: reversed };
      if (validateSeries(candidate, CAL).ok) return null;
      histories[hi] = { featureId: h.featureId, series: candidate };
      return { project: { ...project, histories }, expectKind: INCONSISTENCY.TimeConflict };
    }
  }
}

/**
 * Drive repairs to a fixpoint, committing only repairs the framework certifies
 * safe (受け入れ基準5: a committed repair must not grow the report).
 * `honestyViolated`: `resolved:true` while the report grew or the target stayed.
 * `stuck`: inconsistencies remain but no offered option is certified safe.
 */
/** 所有者の裁定で「そのまま残す」だけが許される集約地物の行。読み込みは完了できるが、検査後もこの行は残る。 */
function keepableEmptyAggregate(i: Inconsistency): boolean {
  if (i.kind !== INCONSISTENCY.ShapePreservation || i.detail !== NEVER_EXISTS_DETAIL.Aggregate) return false;
  const options = repairOptionsFor(i);
  return options.length === 1 && options[0]!.id === REPAIR_OPTION.KeepEmptyAggregate;
}
export function loadReadyReport(report: { readonly inconsistencies: readonly Inconsistency[] }): boolean {
  return report.inconsistencies.every(keepableEmptyAggregate);
}

/** 重複した歴史の行の本数（`detail` の `count:N`）。その行でなければ undefined。 */
function duplicateCount(issue: Inconsistency): number | undefined {
  if (issue.kind !== INCONSISTENCY.DuplicateOwnerHistory) return undefined;
  const match = /^count:(\d+)$/.exec(issue.detail ?? '');
  return match === null ? undefined : Number(match[1]);
}

// 表示名の変更は別の問題として数えない。時刻・対象・欠落の違いは別の行として数える。重複した歴史の
// 行だけは、本数を同一性の判定に含めない（ほかの行の修復で本数が減っても同じ行とみなす）。本数が
// 増えた場合は addedInconsistencies の側で新しい行として数える。
function issueKey(issue: Inconsistency): string {
  return JSON.stringify([
    issue.kind,
    issue.kind === INCONSISTENCY.DuplicateOwnerHistory ? undefined : issue.detail,
    issue.featureIds, issue.atTime, issue.timeRange,
    issue.missingVertexIds, issue.ringId, issue.ringViolations,
  ]);
}

/** 同じ行が二つになった場合も、増えた一行を返す。 */
export function addedInconsistencies(
  before: readonly Inconsistency[],
  after: readonly Inconsistency[],
): readonly Inconsistency[] {
  const available = [...before];
  return after.filter((issue) => {
    const key = issueKey(issue);
    const count = duplicateCount(issue);
    // 重複の本数が増えた行は新しい行と数える（進んだとは数えない）。
    // 候補が複数あるときは、本数が足りる中でいちばん小さいものを先に使う。
    let idx = -1;
    for (let i = 0; i < available.length; i += 1) {
      const candidate = available[i]!;
      if (issueKey(candidate) !== key) continue;
      if (count === undefined) { idx = i; break; }
      const beforeCount = duplicateCount(candidate);
      if (beforeCount === undefined || beforeCount < count) continue;
      if (idx === -1 || beforeCount < duplicateCount(available[idx]!)!) idx = i;
    }
    if (idx === -1) return true;
    available.splice(idx, 1);
    return false;
  });
}

// 明示的な「そのまま残す」行だけは新規を許すが、同じ行の水増しは許さない。
export function onlyNewKeepRows(before: readonly Inconsistency[], after: readonly Inconsistency[]): boolean {
  const added = addedInconsistencies(before, after);
  const seen = new Set(before.map(issueKey));
  return added.length > 0 && added.every((issue) => {
    const key = issueKey(issue);
    if (!keepableEmptyAggregate(issue) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function repairToFixpoint(project: DomainProject): {
  project: DomainProject;
  converged: boolean;
  honestyViolated: boolean;
  stuck: boolean;
} {
  let current = project;
  let honestyViolated = false;
  for (let round = 0; round < 60; round += 1) {
    const report = checkConsistency(current, CAL);
    if (loadReadyReport(report)) return { project: current, converged: true, honestyViolated, stuck: false };
    const before = report.inconsistencies.length;

    let committed: DomainProject | null = null;
    for (const inc of report.inconsistencies.filter((i) => !keepableEmptyAggregate(i))) {
      for (const option of repairOptionsFor(inc)) {
        const applied = repairAndRecheck(current, inc, option.id, CAL);
        const afterLen = applied.remaining.inconsistencies.length;
        const grew = afterLen > before;
        const targetGone = !applied.remaining.inconsistencies.some(
          (o) =>
            o.kind === inc.kind &&
            // 重複した歴史の行は本数が減っても同じ行が残っている（消えたとは数えない）。
            (inc.kind === INCONSISTENCY.DuplicateOwnerHistory || o.detail === inc.detail) &&
            o.featureIds.length === inc.featureIds.length &&
            o.featureIds.every((id, i) => id === inc.featureIds[i]),
        );
        if (applied.resolved && (grew || !targetGone)) honestyViolated = true;
        // UI は、利用者が欠けた地物の除外・所属解除などの明示的な修復を選んだ後、最後の下位領域を失った
        // 集約地物を別の「そのまま残す」行で確認する。repairAndRecheck はこの新しい行のため
        // resolved=false を返す。ほかの問題を増やす修復はこれまでどおり採用しない。
        const previousActionable = report.inconsistencies.filter((i) => !keepableEmptyAggregate(i));
        const nextActionable = applied.remaining.inconsistencies.filter((i) => !keepableEmptyAggregate(i));
        const added = addedInconsistencies(report.inconsistencies, applied.remaining.inconsistencies);
        const leavesOnlyAllowedNewRows = targetGone &&
          nextActionable.length < previousActionable.length &&
          onlyNewKeepRows(report.inconsistencies, applied.remaining.inconsistencies);
        if (applied.resolved && added.length > 0) honestyViolated = true;
        if (committed === null && (
          (applied.resolved && afterLen < before && added.length === 0) || leavesOnlyAllowedNewRows
        )) {
          committed = applied.project;
        }
      }
      if (committed !== null) break;
    }
    if (committed === null) {
      return { project: current, converged: false, honestyViolated, stuck: true };
    }
    current = committed;
  }
  return {
    project: current,
    converged: loadReadyReport(checkConsistency(current, CAL)),
    honestyViolated,
    stuck: false,
  };
}

export const corruptionArb: fc.Arbitrary<CorruptionTag> = fc.constantFrom(
  'missing-vertex',
  'duplicate-owner',
  'orphan-history',
  'parent-cycle',
  'dangling-parent',
  'vertex-divergence',
  'time-conflict',
);

// Section 3 — metamorphic undo/redo + inverse-op (U12 history).

export function reversibleEdit(prior: DomainProject, cmd: EditCmd): Command<DomainProject> {
  const after = applyCmd(prior, cmd);
  return {
    label: `edit:${cmd.tag}`,
    execute() {
      return { state: after, result: EMPTY_COMMAND_RESULT };
    },
    undo() {
      return { state: prior, result: EMPTY_COMMAND_RESULT };
    },
    redo() {
      return { state: after, result: EMPTY_COMMAND_RESULT };
    },
  };
}

// Section 4 — seed 26002: structural vertex add/delete (U24 edit-ops) and the
// RingHierarchyInvalid corruption class.

export const SEED2 = fcSeed(26002);

export function lineFeature(id: string, ox: number, oy: number): { feature: Feature; vertices: Vertex[] } {
  const verts = [
    createVertex(asVertexId(`${id}-l0`), createCoordinate(ox, oy)),
    createVertex(asVertexId(`${id}-l1`), createCoordinate(ox + 5, oy + 5)),
    createVertex(asVertexId(`${id}-l2`), createCoordinate(ox + 10, oy)),
  ];
  const feature = createLineFeature(
    asFeatureId(id),
    createBasicAttributes(`線${id}`, 0, 80),
    pointLineColorOf(COLOR),
    verts.map((v) => v.id),
  );
  return { feature, vertices: verts };
}

export type FeatureKindTag2 = 'leaf' | 'point' | 'hole' | 'line' | 'aggregate';

function projectArb2Raw(): fc.Arbitrary<DomainProject> {
  const kindArb: fc.Arbitrary<FeatureKindTag2> = fc.constantFrom(
    'leaf',
    'point',
    'hole',
    'line',
    'aggregate',
  );
  return fc
    .array(
      fc.record({
        kind: kindArb,
        years: fc
          .uniqueArray(fc.integer({ min: -200, max: 200 }), { minLength: 1, maxLength: 3 })
          .map((ys) => [...ys].sort((a, b) => a - b)),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((specs) => {
      const histories: FeatureHistory[] = specs.map((spec, i) => {
        const id = `g${i}`;
        const ox = 1000 + i * 300;
        if (spec.kind === 'leaf') {
          const { feature, vertices } = squareLeaf(id, ox, 0, 10);
          return multiAnchorHistory(id, id, [feature], vertices, spec.years);
        }
        if (spec.kind === 'point') {
          const { feature, vertex } = pointFeature(id, ox, 0);
          return multiAnchorHistory(id, id, [feature], [vertex], spec.years);
        }
        if (spec.kind === 'hole') {
          const { feature, vertices } = holedLeaf(id, ox, 0);
          return multiAnchorHistory(id, id, [feature], vertices, spec.years);
        }
        if (spec.kind === 'line') {
          const { feature, vertices } = lineFeature(id, ox, 0);
          return multiAnchorHistory(id, id, [feature], vertices, spec.years);
        }
        const { features, vertices } = aggregateWithChildren(id, ox);
        return multiAnchorHistory(`${id}-agg`, id, features, vertices, spec.years);
      });
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

export type StructCmd =
  | { tag: 'addLeafVertex'; hi: number; pick: number }
  | { tag: 'delLeafVertex'; hi: number; pick: number }
  | { tag: 'delLineVertex'; hi: number; pick: number };

export function structCmdArb(): fc.Arbitrary<StructCmd> {
  return fc.oneof(
    fc.record({ tag: fc.constant('addLeafVertex' as const), hi: fc.nat(), pick: fc.nat() }),
    fc.record({ tag: fc.constant('delLeafVertex' as const), hi: fc.nat(), pick: fc.nat() }),
    fc.record({ tag: fc.constant('delLineVertex' as const), hi: fc.nat(), pick: fc.nat() }),
  );
}

/**
 * 辺に頂点を追加するときだけは、アプリの確定処理と同じ関数（`insertVertexIntoAreaEdge`。形を変えない頂点追加の
 * 処理）を使い、同じ辺を同じ座標で持つすべての面（別の系列・前後の歴史の錨も含む）に頂点を入れる。その関数が
 * 頂点を入れなかったとき（辺の上に乗らない、または同じ id が別の座標で記録にあるとき）は何もしない。条件に
 * 当てはまらない指定のときも何もしない。
 */
export function applyStructCmd(
  project: DomainProject,
  cmd: StructCmd,
): DomainProject {
  const histories = [...project.histories];
  const n = histories.length;
  if (n === 0) return project;
  const hi = cmd.hi % n;
  const history = histories[hi]!;
  const entries = history.series.entries;
  if (entries.length === 0) return project;
  const e0 = entries[0]!;
  const features = e0.anchor.snapshot.features;
  const store = e0.anchor.snapshot.vertices;

  const removeFeature = (features0: readonly Feature[], removeId: string): Feature[] =>
    features0.filter((f) => f.id !== removeId);

  const commit = (
    newFeatures: readonly Feature[],
    newStore = store,
  ): DomainProject => {
    const newEntries = entries.map((e, i) =>
      i === 0
        ? {
            anchor: createAnchor(e.anchor.id, createAnchorSnapshot(newFeatures, newStore)),
            start: e.start,
            end: e.end,
            secondary: false,
          }
        : e,
    );
    histories[hi] = { featureId: history.featureId, series: { entries: newEntries } };
    return { ...project, histories };
  };

  switch (cmd.tag) {
    case 'addLeafVertex': {
      const leaves = features.filter((f): f is LeafFeature => f.kind === 'leaf');
      if (leaves.length === 0) return project;
      const leaf = leaves[cmd.pick % leaves.length]!;
      const ring = leaf.shape.rings[cmd.pick % leaf.shape.rings.length]!;
      if (ring.vertexIds.length < 2) return project;
      const si = cmd.pick % ring.vertexIds.length;
      const startV = ring.vertexIds[si]!;
      const endV = ring.vertexIds[(si + 1) % ring.vertexIds.length]!;
      const sCoord = getVertex(store, startV)!.coordinate;
      const eCoord = getVertex(store, endV)!.coordinate;
      const newId = asVertexId(`${leaf.id}-add-${ring.id}-${si}`);
      // Skip if the id already exists: re-adding would mint a duplicate vertex id
      // the store cannot represent.
      if (store.byId.has(newId)) return project;
      const res = addVertexToLeafRing(leaf, ring.id, startV, endV, newId);
      if (res === undefined || res.kind !== 'feature') return project;
      const mid = createVertex(
        newId,
        quantizeCoordinate(createCoordinate((sCoord.lon + eCoord.lon) / 2, (sCoord.lat + eCoord.lat) / 2)),
      );
      // 同じ辺を持つ面（共有辺で隣り合う面。別の系列にあっても）にも同じ頂点を入れる。重なりの競合解決で削った角を
      // 入れるのと同じ関数（`insertVertexIntoAreaEdge`）を使い、新しい錨は挿入せずに、その辺を同じ座標で持つすべての
      // 錨に入れる。押した面にだけ入れると、隣の辺の途中に頂点が乗る T 字の継ぎ目になる。経度 ±180 をまたぐ辺では、
      // 座標の単純な平均が辺の上に乗らないので入らない。
      const inserted = insertVertexIntoAreaEdge(
        project.histories,
        { startVertexId: startV, endVertexId: endV },
        mid,
        e0.start,
        CAL,
      );
      if (inserted.every((h, i) => h === project.histories[i])) return project;
      return { ...project, histories: inserted };
    }
    case 'delLeafVertex': {
      const leaves = features.filter((f): f is LeafFeature => f.kind === 'leaf');
      if (leaves.length === 0) return project;
      const leaf = leaves[cmd.pick % leaves.length]!;
      const ring = leaf.shape.rings[cmd.pick % leaf.shape.rings.length]!;
      if (ring.vertexIds.length === 0) return project;
      const victim = ring.vertexIds[cmd.pick % ring.vertexIds.length]!;
      const res = deleteLeafVertex(leaf, ring.id, victim);
      if (res === undefined) return project;
      if (res.kind === 'delete-feature') {
        // Only remove the feature when it is NOT this history's owner; an owner
        // self-deletion would orphan the history (deletion-flow's concern, not
        // this walk), so that case is a no-op.
        if (res.featureId === history.featureId) return project;
        return commit(removeFeature(features, res.featureId));
      }
      // Drop vertices no longer in the leaf's rings (keep the store ref-tight).
      const newFeatures = features.map((f) => (f.id === leaf.id ? res.feature : f));
      const stillCited = new Set<string>();
      for (const f of newFeatures) {
        if (f.kind === 'leaf') for (const r of f.shape.rings) for (const v of r.vertexIds) stillCited.add(v);
        if (f.kind === 'line') for (const v of f.vertexIds) stillCited.add(v);
        if (f.kind === 'point') stillCited.add(f.vertexId);
      }
      const keptVerts = [...store.byId.values()].filter((v) => stillCited.has(v.id));
      return commit(newFeatures, createVertexStore(keptVerts));
    }
    case 'delLineVertex': {
      const lines = features.filter((f): f is LineFeature => f.kind === 'line');
      if (lines.length === 0) return project;
      const line = lines[cmd.pick % lines.length]!;
      const victim = line.vertexIds[cmd.pick % line.vertexIds.length]!;
      const res = deleteLineVertex(line, victim);
      if (res === undefined) return project;
      if (res.kind === 'delete-feature') {
        if (res.featureId === history.featureId) return project;
        return commit(removeFeature(features, res.featureId));
      }
      const newFeatures = features.map((f) => (f.id === line.id ? res.feature : f));
      const stillCited = new Set<string>();
      for (const f of newFeatures) {
        if (f.kind === 'leaf') for (const r of f.shape.rings) for (const v of r.vertexIds) stillCited.add(v);
        if (f.kind === 'line') for (const v of f.vertexIds) stillCited.add(v);
        if (f.kind === 'point') stillCited.add(f.vertexId);
      }
      const keptVerts = [...store.byId.values()].filter((v) => stillCited.has(v.id));
      return commit(newFeatures, createVertexStore(keptVerts));
    }
  }
}

/**
 * Point a hole's `parentRingId` at a non-existent territory ring: Zod accepts
 * it, U07 validateRingHierarchy rejects it. Null when no holed leaf applies.
 */
export function corruptRingHierarchy(
  project: DomainProject,
): { project: DomainProject; expectKind: string } | null {
  const histories = cloneHistories(project);
  for (let hi = 0; hi < histories.length; hi += 1) {
    const h = histories[hi]!;
    const e0 = h.series.entries[0]!;
    const feats = e0.anchor.snapshot.features;
    if (feats.length !== 1) continue;
    const leaf = feats[0]!;
    if (leaf.kind !== 'leaf') continue;
    const hole = leaf.shape.rings.find((r) => r.kind === RING_KIND.Hole);
    if (hole === undefined || hole.kind !== RING_KIND.Hole) continue;
    const ghostRing = asRingId('ghost-territory-ring-zzz');
    const brokenHole = createHoleRing(hole.id, hole.vertexIds, ghostRing, hole.circlingSide);
    const newRings: Ring[] = leaf.shape.rings.map((r) => (r.id === hole.id ? brokenHole : r));
    const brokenLeaf: LeafFeature = { ...leaf, shape: createShape(newRings) };
    mapFirstEntryFeatures(histories, hi, (features) =>
      features.map((f) => (f.id === leaf.id ? brokenLeaf : f)),
    );
    const checkLeaf = histories[hi]!.series.entries[0]!.anchor.snapshot;
    if (validateRingHierarchy(brokenLeaf.shape, checkLeaf.vertices).valid) return null;
    return {
      project: { ...project, histories },
      expectKind: INCONSISTENCY.RingHierarchyInvalid,
    };
  }
  return null;
}

// Section 5 — seed 26003: ShapePreservation / TerminalExclusion repair paths
// and repair-order independence.
// (i) aggregate-never-exists → KeepEmptyAggregate only (所有者の裁定:
//     どの年にも下位領域の無い集約地物は除外しない。修復で消えないので、繰り返しの修復はこの行だけを残して止まる)
// (集約地物の下位領域の和の中の穴は隙間と数えない（所有者の答えの問 6）ので、隙間の種類は無い。)

export const SEED3 = fcSeed(26003);

export type Corruption3Tag =
  | 'leaf-empty-shape'
  | 'aggregate-never-exists'
  | 'terminal-overlap';

export function allFeatureIds(project: DomainProject): Set<string> {
  const out = new Set<string>();
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) out.add(f.id as string);
    }
  }
  return out;
}

export function corrupt3(
  project: DomainProject,
  tag: Corruption3Tag,
  pick: number,
): { project: DomainProject; expectKind: string } | null {
  const histories = cloneHistories(project);
  if (histories.length === 0) return null;
  const hi = pick % histories.length;

  switch (tag) {
    case 'leaf-empty-shape': {
      // Restrict to a single-feature leaf history so DropShapeRoleFeature
      // converges without colliding with aggregate/shared-vertex state.
      const h = histories[hi]!;
      const e0 = h.series.entries[0]!;
      if (e0.anchor.snapshot.features.length !== 1) return null;
      const only = e0.anchor.snapshot.features[0]!;
      if (only.kind !== 'leaf') return null;
      const emptied: LeafFeature = { ...only, shape: createShape([]) };
      mapFirstEntryFeatures(histories, hi, (features) =>
        features.map((f) => (f.id === only.id ? emptied : f)),
      );
      return {
        project: { ...project, histories },
        expectKind: INCONSISTENCY.ShapePreservation,
      };
    }
    case 'aggregate-never-exists': {
      // Detach the aggregate's children in EVERY entry of EVERY history (so no
      // dangling parentId) → no children in ANY year (どの年にも存在しない集約地物。
      // 年ごとの「下位領域の居ない年」は、その年に存在しないだけなので言わない。問 2 の段 Q2-3)。
      let targetAgg: string | null = null;
      for (let i = 0; i < histories.length; i += 1) {
        const agg = histories[i]!.series.entries[0]!.anchor.snapshot.features.find((f) => f.kind === 'aggregate');
        if (agg !== undefined) {
          targetAgg = agg.id as string;
          break;
        }
      }
      if (targetAgg === null) return null;
      const aggId = targetAgg;
      for (let i = 0; i < histories.length; i += 1) {
        const h = histories[i]!;
        histories[i] = {
          featureId: h.featureId,
          series: {
            entries: h.series.entries.map((e) => ({
              anchor: createAnchor(
                e.anchor.id,
                createAnchorSnapshot(
                  e.anchor.snapshot.features.map((f) => {
                    if (f.parentId !== undefined && (f.parentId as string) === aggId) return withParentId(f, undefined);
                    return f;
                  }),
                  e.anchor.snapshot.vertices,
                ),
              ),
              start: e.start,
              end: e.end,
              secondary: false,
            })),
          },
        };
      }
      return {
        project: { ...project, histories },
        expectKind: INCONSISTENCY.ShapePreservation,
      };
    }
    case 'terminal-overlap': {
      // Two single-leaf histories collapsed to one entry at the same year, the
      // second translated onto the first: surfaces BOTH TerminalExclusion (d)
      // and AnchorSpatialOverlap (g). Needs ≥2 single-leaf histories.
      const leafHist: number[] = [];
      for (let i = 0; i < histories.length; i += 1) {
        const feats = histories[i]!.series.entries[0]!.anchor.snapshot.features;
        if (feats.length === 1 && feats[0]!.kind === 'leaf' && feats[0]!.parentId === undefined) leafHist.push(i);
        if (leafHist.length === 2) break;
      }
      if (leafHist.length < 2) return null;
      const [iA, iB] = leafHist as [number, number];
      const hA = histories[iA]!;
      const hB = histories[iB]!;
      const eA = hA.series.entries[0]!;
      const eB = hB.series.entries[0]!;
      const at = timePointYear(0);
      const aVerts = [...eA.anchor.snapshot.vertices.byId.values()];
      const aFirst = aVerts[0]!;
      const bVerts = [...eB.anchor.snapshot.vertices.byId.values()];
      const bFirst = bVerts[0]!;
      const movedB = bVerts.map((v) =>
        createVertex(
          v.id,
          createCoordinate(
            aFirst.coordinate.lon + (v.coordinate.lon - bFirst.coordinate.lon),
            aFirst.coordinate.lat + (v.coordinate.lat - bFirst.coordinate.lat),
          ),
        ),
      );
      histories[iA] = {
        featureId: hA.featureId,
        series: { entries: [{ anchor: eA.anchor, start: at, end: null, secondary: false }] },
      };
      histories[iB] = {
        featureId: hB.featureId,
        series: {
          entries: [
            {
              anchor: createAnchor(
                eB.anchor.id,
                createAnchorSnapshot(eB.anchor.snapshot.features, createVertexStore(movedB)),
              ),
              start: at,
              end: null,
              secondary: false,
            },
          ],
        },
      };
      return {
        project: { ...project, histories },
        expectKind: INCONSISTENCY.TerminalExclusion,
      };
    }
  }
}

export const corruption3Arb: fc.Arbitrary<Corruption3Tag> = fc.constantFrom(
  'leaf-empty-shape',
  'aggregate-never-exists',
  'terminal-overlap',
);

// Section 6 — seed 26004: corrupt-after-edit, repair-fixpoint idempotence on a
// corrupted project, double save→load stability + serialize canonicality, and
// mixed Edit+Struct interleaving.

export const SEED4 = fcSeed(26004);

export function serializeIsCanonical(project: DomainProject): boolean {
  const a = JSON.stringify(serialize(project));
  const b = JSON.stringify(serialize(project));
  return a === b;
}

/**
 * load∘save∘load∘save = load∘save: a re-save of a loaded project is a fixpoint
 * (opening + saving repeatedly never drifts).
 */
export function doubleBoundaryStable(project: DomainProject): { ok: boolean; reason: string } {
  const j1 = JSON.parse(JSON.stringify(serialize(project)));
  const p1 = parseManifest(j1);
  if (p1.outcome !== PARSE_OUTCOME.Ok) return { ok: false, reason: `parse1:${p1.outcome}` };
  const load1 = deserialize(p1.manifest);
  const j2 = JSON.parse(JSON.stringify(serialize(load1)));
  if (JSON.stringify(j2) !== JSON.stringify(j1)) return { ok: false, reason: 'resave-bytes-drift' };
  const p2 = parseManifest(j2);
  if (p2.outcome !== PARSE_OUTCOME.Ok) return { ok: false, reason: `parse2:${p2.outcome}` };
  const load2 = deserialize(p2.manifest);
  if (!projectsEqual(load1, load2)) return { ok: false, reason: 'load2-ne-load1' };
  return { ok: true, reason: '' };
}

export type MixedCmd = { mix: 'edit'; cmd: EditCmd } | { mix: 'struct'; cmd: StructCmd };

export function mixedCmdArb(): fc.Arbitrary<MixedCmd> {
  return fc.oneof(
    cmdArb().map((cmd) => ({ mix: 'edit' as const, cmd })),
    structCmdArb().map((cmd) => ({ mix: 'struct' as const, cmd })),
  );
}

export function applyMixedCmd(project: DomainProject, m: MixedCmd): DomainProject {
  return m.mix === 'edit' ? applyCmd(project, m.cmd) : applyStructCmd(project, m.cmd);
}

/**
 * Geometry-preserving EditCmds only (no moveVertex): dragging a shared boundary
 * vertex can legitimately overlap a neighbour (TerminalExclusion /
 * AnchorSpatialOverlap, surfaced at load, not forbidden), which would break the
 * corrupt-after-edit precondition that the edit walk alone stays consistent.
 * Retime/insert/delete still reach series the generator never emits.
 */
export function nonGeometricCmdArb(): fc.Arbitrary<EditCmd> {
  return fc.oneof(
    fc.record({
      tag: fc.constant('changeStart' as const),
      hi: fc.nat(),
      anchorIdx: fc.nat(),
      year: fc.integer({ min: -300, max: 300 }),
    }),
    fc.record({
      tag: fc.constant('setEnd' as const),
      hi: fc.nat(),
      anchorIdx: fc.nat(),
      year: fc.option(fc.integer({ min: -300, max: 300 }), { nil: null }),
    }),
    fc.record({ tag: fc.constant('deleteAnchor' as const), hi: fc.nat(), anchorIdx: fc.nat() }),
    fc.record({
      tag: fc.constant('insertPastEdit' as const),
      hi: fc.nat(),
      year: fc.integer({ min: -300, max: 300 }),
    }),
    fc.record({
      tag: fc.constant('recolor' as const),
      hi: fc.nat(),
      opacity: fc.double({ min: 0, max: 1, noNaN: true, noDefaultInfinity: true }),
    }),
  );
}

// Section 7 — seed 36002: mixed-granularity TimePoints, fast-check stateful
// model, degenerate bounded interval (INV-3), dual corruption, and undo/redo
// over mixed-granularity projects.

export const SEED7 = fcSeed(36002);

/**
 * Mixed-granularity TimePoint at a base year. Month 1..12, day 1..28, so the
 * point is always calendar-valid regardless of month length / leap year.
 */
export function mixedTimePoint(year: number, g: number): TimePoint {
  const mod = ((g % 3) + 3) % 3;
  if (mod === 0) return timePointYear(year);
  const month = (Math.abs(g) % 12) + 1;
  if (mod === 1) return timePointYearMonth(year, month);
  const day = (Math.abs(g >> 2) % 28) + 1;
  return timePointYearMonthDay(year, month, day);
}

/**
 * Anchors with mixed-granularity starts at base years ≥4 apart: month/day only
 * refine within a year, so no two anchors normalize to the same instant.
 */
export function mixedGranularityHistory(
  ownerId: string,
  idForAnchors: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  specs: readonly { year: number; g: number }[],
): FeatureHistory {
  const store = createVertexStore([...vertices]);
  const entries = specs.map((spec, i) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`${idForAnchors}-mg-${i}`), createAnchorSnapshot(features, store)),
      mixedTimePoint(spec.year, spec.g),
      null,
    ),
  );
  return { featureId: asFeatureId(ownerId), series: normalizeSeries(entries, CAL) };
}

function projectArbMixedRaw(): fc.Arbitrary<DomainProject> {
  const kindArb: fc.Arbitrary<FeatureKindTag> = fc.constantFrom('leaf', 'point', 'hole', 'aggregate');
  return fc
    .array(
      fc.record({
        kind: kindArb,
        anchors: fc
          .uniqueArray(fc.integer({ min: -50, max: 50 }), { minLength: 1, maxLength: 4 })
          .map((slots) =>
            [...slots]
              .sort((a, b) => a - b)
              .map((slot) => slot * 5), // ×5 → gaps of ≥ 5 years.
          )
          .chain((years) =>
            fc
              .array(fc.integer({ min: 0, max: 8 }), {
                minLength: years.length,
                maxLength: years.length,
              })
              .map((gs) => years.map((year, i) => ({ year, g: gs[i]! }))),
          ),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((specs) => {
      const histories: FeatureHistory[] = specs.map((spec, i) => {
        const id = `m${i}`;
        const ox = 1000 + i * 300;
        if (spec.kind === 'leaf') {
          const { feature, vertices } = squareLeaf(id, ox, 0, 10);
          return mixedGranularityHistory(id, id, [feature], vertices, spec.anchors);
        }
        if (spec.kind === 'point') {
          const { feature, vertex } = pointFeature(id, ox, 0);
          return mixedGranularityHistory(id, id, [feature], [vertex], spec.anchors);
        }
        if (spec.kind === 'hole') {
          const { feature, vertices } = holedLeaf(id, ox, 0);
          return mixedGranularityHistory(id, id, [feature], vertices, spec.anchors);
        }
        const { features, vertices } = aggregateWithChildren(id, ox);
        return mixedGranularityHistory(`${id}-agg`, id, features, vertices, spec.anchors);
      });
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

// Section 7 (q) — fast-check stateful model (fc.commands).

export interface ProjectModel {
  readonly historyCount: number;
}

export interface ProjectReal {
  project: DomainProject;
}

export class EditStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly cmd: EditCmd) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    r.project = applyCmd(r.project, this.cmd);
    const check = checkAllInvariants(r.project);
    if (!check.ok) {
      throw new Error(`[stateful] invariant "${check.failed}" broke after ${JSON.stringify(this.cmd)}`);
    }
    const rt = boundaryRoundTrips(r.project);
    if (!rt.ok) {
      throw new Error(`[stateful] boundary round-trip broke (${rt.reason}) after ${JSON.stringify(this.cmd)}`);
    }
  }
  toString(): string {
    return `edit(${this.cmd.tag})`;
  }
}

export class SaveLoadStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    const reloaded = deserialize(serialize(r.project));
    if (!projectsEqual(reloaded, r.project)) {
      throw new Error('[stateful] save→load was not identity');
    }
    // Adopt the reloaded copy: later edits must hold on the freshly-rebuilt
    // instances, not only the original object graph.
    r.project = reloaded;
  }
  toString(): string {
    return 'save→load';
  }
}

export class UndoOpStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly cmd: EditCmd) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    const before = r.project;
    const h0 = createHistory<DomainProject>(before);
    const cmdObj = reversibleEdit(before, this.cmd);
    const afterExec = execute(h0, cmdObj);
    const afterUndo = undo(afterExec.history);
    if (!projectsEqual(afterUndo.history.state, before)) {
      throw new Error(`[stateful] undo∘op ≠ identity for ${JSON.stringify(this.cmd)}`);
    }
    const afterRedo = redo(afterUndo.history);
    if (
      JSON.stringify(serialize(afterRedo.history.state)) !==
      JSON.stringify(serialize(afterExec.history.state))
    ) {
      throw new Error(`[stateful] redo∘undo∘op ≠ op for ${JSON.stringify(this.cmd)}`);
    }
    // Leave the live state unchanged (this command is a metamorphic probe, not an edit).
  }
  toString(): string {
    return `undo∘op(${this.cmd.tag})`;
  }
}

// Section 7 (r) — degenerate bounded interval corruption (INV-3).

/**
 * Set the first entry's end to <= its start, bypassing setEnd's INV-3 guard by
 * writing the entry directly. Null when inapplicable.
 */
export function corruptDegenerateEnd(
  project: DomainProject,
  pick: number,
): { project: DomainProject; expectKind: string } | null {
  const histories = cloneHistories(project);
  if (histories.length === 0) return null;
  const hi = pick % histories.length;
  const h = histories[hi]!;
  const e0 = h.series.entries[0]!;
  const degenerateEnd = e0.start;
  const corruptedEntries: AnchorEntry[] = h.series.entries.map((e, i) =>
    i === 0 ? { anchor: e.anchor, start: e.start, end: degenerateEnd, secondary: false } : e,
  );
  const candidate: AnchorSeries = { entries: corruptedEntries };
  if (validateSeries(candidate, CAL).ok) return null;
  histories[hi] = { featureId: h.featureId, series: candidate };
  return { project: { ...project, histories }, expectKind: INCONSISTENCY.TimeConflict };
}

// Section 8 — seed 36003: stateful model with conflict-resolution as live
// commands, triple corruption, and inverse-op laws on the end/start axes.

export const SEED8 = fcSeed(36003);

/**
 * Inject one corruption and drive the safe-repair fixpoint; returns the healed
 * project to adopt as live state, or null when inapplicable. Throws on any
 * law violation.
 */
export function corruptThenRepairStep(
  project: DomainProject,
  tag: CorruptionTag,
  pick: number,
): DomainProject | null {
  // 前提として、壊す前は読み込み可能な状態であること。構造編集で輪の入れ子が崩れた状態（穴が
  // 外周からはみ出すなど）は画面の編集では確定前に止められるが、ここの操作列はその検証を通らない。
  // そうした状態をさらに壊すと、壊した行が輪の行を隠し、修復の途中で輪の行が再び現れて収束しない
  // （種36019）。読み込みを妨げている行に輪の行があり、ほかの行が頂点の食い違いだけなら、その回を
  // 飛ばす。食い違いだけの場合と、それ以外の行が妨げている場合とでは前提の崩れ方が異なるため、
  // 後者は飛ばさずに例外を投げ、種と行の種類が分かる形で知らせる。
  const beforeReport = checkConsistency(project, CAL);
  if (!loadReadyReport(beforeReport)) {
    const blocking = beforeReport.inconsistencies.filter((i) => !keepableEmptyAggregate(i));
    const hasRingRow = blocking.some((i) => i.kind === INCONSISTENCY.RingHierarchyInvalid);
    const hasOtherRow = blocking.some(
      (i) =>
        i.kind !== INCONSISTENCY.RingHierarchyInvalid &&
        i.kind !== INCONSISTENCY.VertexCoordinateDivergence,
    );
    if (hasRingRow && !hasOtherRow) return null;
    throw new Error(
      `[stateful] project was not load-ready before corruption "${tag}" ` +
        `(pick=${pick}, FC_SEED_OFFSET=${FAST_CHECK_SEED_OFFSET}): blocking rows=[${blocking
          .map((i) => `${i.kind}/${i.detail ?? ''} features=[${i.featureIds.join(',')}]`)
          .join(', ')}]`,
    );
  }
  const inj = corrupt(project, tag, pick);
  if (inj === null) return null;
  const report = checkConsistency(inj.project, CAL);
  if (report.ok) {
    throw new Error(`[stateful] corruption "${tag}" on a live project was NOT detected`);
  }
  const kinds = new Set(report.inconsistencies.map((i) => i.kind));
  if (!kinds.has(inj.expectKind as Inconsistency['kind'])) {
    throw new Error(
      `[stateful] corruption "${tag}" expected ${inj.expectKind} but got: ${[...kinds].join(', ')}`,
    );
  }
  const fix = repairToFixpoint(inj.project);
  if (fix.honestyViolated) {
    throw new Error(`[stateful] repairAndRecheck dishonest for live corruption "${tag}"`);
  }
  if (!fix.converged) {
    throw new Error(`[stateful] live corruption "${tag}" did not converge (stuck=${fix.stuck})`);
  }
  if (!loadReadyReport(checkConsistency(fix.project, CAL))) {
    throw new Error(`[stateful] post-repair live project still inconsistent for "${tag}"`);
  }
  const rt = boundaryRoundTrips(fix.project);
  if (!rt.ok) {
    throw new Error(`[stateful] repaired live project failed boundary round-trip (${rt.reason})`);
  }
  return fix.project;
}

export class StructStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly cmd: StructCmd) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    r.project = applyStructCmd(r.project, this.cmd);
    const check = checkAllInvariants(r.project);
    if (!check.ok) {
      throw new Error(`[stateful] invariant "${check.failed}" broke after struct ${JSON.stringify(this.cmd)}`);
    }
    const rt = boundaryRoundTrips(r.project);
    if (!rt.ok) {
      throw new Error(`[stateful] boundary round-trip broke (${rt.reason}) after struct ${JSON.stringify(this.cmd)}`);
    }
  }
  toString(): string {
    return `struct(${this.cmd.tag})`;
  }
}

export class CorruptRepairStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly tag: CorruptionTag, private readonly pick: number) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    const healed = corruptThenRepairStep(r.project, this.tag, this.pick);
    if (healed === null) return;
    // The healed project must still satisfy the full per-edit battery.
    const check = checkAllInvariants(healed);
    if (!check.ok) {
      throw new Error(`[stateful] healed project failed invariant "${check.failed}" for "${this.tag}"`);
    }
    r.project = healed;
  }
  toString(): string {
    return `corrupt→repair(${this.tag})`;
  }
}

export const corruptRepairCmdArb: fc.Arbitrary<CorruptRepairStatefulCmd> = fc
  .record({ tag: corruptionArb, pick: fc.nat() })
  .map(({ tag, pick }) => new CorruptRepairStatefulCmd(tag, pick));

// Section 9 — seed 36004: corrupt a freshly-reloaded graph (stateful),
// quadruple corruption, and heal → edit → re-heal.

export const SEED9 = fcSeed(36004);

/**
 * save→load first, then corrupt the RELOADED graph and repair to a fixpoint,
 * adopting the healed result: detection/repair must work on freshly-deserialized
 * instances, not only the original in-memory ones.
 */
export class SaveLoadThenCorruptStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly tag: CorruptionTag, private readonly pick: number) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    const reloaded = deserialize(serialize(r.project));
    if (!projectsEqual(reloaded, r.project)) {
      throw new Error('[stateful] save→load was not identity before corruption');
    }
    const healed = corruptThenRepairStep(reloaded, this.tag, this.pick);
    if (healed === null) {
      // Corruption inapplicable to this reloaded shape — still adopt the reloaded
      // copy (a real session continues from the loaded project).
      r.project = reloaded;
      return;
    }
    const check = checkAllInvariants(healed);
    if (!check.ok) {
      throw new Error(
        `[stateful] healed RELOADED project failed invariant "${check.failed}" for "${this.tag}"`,
      );
    }
    r.project = healed;
  }
  toString(): string {
    return `save→load→corrupt→repair(${this.tag})`;
  }
}

export class StructThenSaveLoadStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly cmd: StructCmd) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    r.project = applyStructCmd(r.project, this.cmd);
    const check = checkAllInvariants(r.project);
    if (!check.ok) {
      throw new Error(
        `[stateful] invariant "${check.failed}" broke after struct ${JSON.stringify(this.cmd)}`,
      );
    }
    const reloaded = deserialize(serialize(r.project));
    if (!projectsEqual(reloaded, r.project)) {
      throw new Error(`[stateful] struct→save→load ≠ identity after ${JSON.stringify(this.cmd)}`);
    }
    r.project = reloaded;
  }
  toString(): string {
    return `struct→save→load(${this.cmd.tag})`;
  }
}

export const saveLoadCorruptCmdArb: fc.Arbitrary<SaveLoadThenCorruptStatefulCmd> = fc
  .record({ tag: corruptionArb, pick: fc.nat() })
  .map(({ tag, pick }) => new SaveLoadThenCorruptStatefulCmd(tag, pick));

// Section 10 — seed 46001: bounded [start,end) intervals with temporal-enclave
// gaps (INV-4). Earlier sections generated only open-ended anchors, so bounded
// ends were never the generated base. Adds the bounded+gap generator, the
// resolveAt-at-gap law, INV-2 overlap corruption, and a bounded-series
// stateful model.

export const SEED10 = fcSeed(46001);

/**
 * History with bounded intervals and gaps. The last window may be open-ended
 * so both shapes are exercised.
 */
export function boundedGapHistory(
  ownerId: string,
  idForAnchors: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  windows: readonly { start: number; end: number | null }[],
): FeatureHistory {
  const store = createVertexStore([...vertices]);
  const entries = windows.map((w, i) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`${idForAnchors}-bw-${i}`), createAnchorSnapshot(features, store)),
      timePointYear(w.start),
      w.end === null ? null : timePointYear(w.end),
    ),
  );
  return { featureId: asFeatureId(ownerId), series: normalizeSeries(entries, CAL) };
}

/**
 * Lay out bounded windows [base_i, base_i+span_i) with gap_i ≥ 1 before the next
 * base; the last window is open-ended. Returns the windows and the interior gap
 * midpoints for the resolveAt-at-gap law.
 */
export function layoutBoundedWindows(
  count: number,
  spans: readonly number[],
  gaps: readonly number[],
): { windows: { start: number; end: number | null }[]; gapMidpoints: number[] } {
  const windows: { start: number; end: number | null }[] = [];
  const gapMidpoints: number[] = [];
  let cursor = -100;
  for (let i = 0; i < count; i += 1) {
    const span = Math.max(1, spans[i] ?? 1);
    const start = cursor;
    const isLast = i === count - 1;
    if (isLast) {
      windows.push({ start, end: null });
      break;
    }
    const end = start + span;
    windows.push({ start, end });
    const gap = Math.max(1, gaps[i] ?? 1);
    // A time strictly between `end` (exclusive — feature already gone) and the next
    // start: the interior of the non-existence enclave. gap ≥ 1 guarantees end < next
    // start, so a midpoint exists exactly when gap ≥ 2; for gap === 1 there is no
    // INTEGER interior point, so record the gap midpoint only when gap ≥ 2.
    if (gap >= 2) gapMidpoints.push(end + Math.floor(gap / 2));
    cursor = end + gap;
  }
  return { windows, gapMidpoints };
}

function projectArbBoundedRaw(): fc.Arbitrary<DomainProject> {
  const kindArb: fc.Arbitrary<FeatureKindTag> = fc.constantFrom('leaf', 'point', 'hole', 'aggregate');
  return fc
    .array(
      fc.record({
        kind: kindArb,
        // count ≥ 2 guarantees a bounded window (only the last is open), so the
        // gap laws are not vacuous.
        count: fc.integer({ min: 2, max: 4 }),
        spans: fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 4, maxLength: 4 }),
        gaps: fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 4, maxLength: 4 }),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((specs) => {
      const histories: FeatureHistory[] = specs.map((spec, i) => {
        const id = `b${i}`;
        const ox = 1000 + i * 300;
        const { windows } = layoutBoundedWindows(spec.count, spec.spans, spec.gaps);
        if (spec.kind === 'leaf') {
          const { feature, vertices } = squareLeaf(id, ox, 0, 10);
          return boundedGapHistory(id, id, [feature], vertices, windows);
        }
        if (spec.kind === 'point') {
          const { feature, vertex } = pointFeature(id, ox, 0);
          return boundedGapHistory(id, id, [feature], [vertex], windows);
        }
        if (spec.kind === 'hole') {
          const { feature, vertices } = holedLeaf(id, ox, 0);
          return boundedGapHistory(id, id, [feature], vertices, windows);
        }
        const { features, vertices } = aggregateWithChildren(id, ox);
        return boundedGapHistory(`${id}-agg`, id, features, vertices, windows);
      });
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

/**
 * Extend the first entry's end past the second entry's start, bypassing
 * setEnd's overrun-shorten guard. Null when inapplicable.
 */
export function corruptOverlapEnd(
  project: DomainProject,
  pick: number,
): { project: DomainProject; expectKind: string } | null {
  const histories = cloneHistories(project);
  if (histories.length === 0) return null;
  const hi = pick % histories.length;
  const h = histories[hi]!;
  const entries = h.series.entries;
  if (entries.length < 2) return null;
  const e0 = entries[0]!;
  const e1 = entries[1]!;
  if (e1.start.granularity !== 'year' || e0.start.granularity !== 'year') return null;
  // +5 beyond e1.start guarantees a real overrun (INV-2: end ≤ next start).
  const overrunEnd = timePointYear(e1.start.year + 5);
  const corruptedEntries: AnchorEntry[] = entries.map((e, i) =>
    i === 0 ? { anchor: e.anchor, start: e.start, end: overrunEnd, secondary: false } : e,
  );
  const candidate: AnchorSeries = { entries: corruptedEntries };
  if (validateSeries(candidate, CAL).ok) return null;
  histories[hi] = { featureId: h.featureId, series: candidate };
  return { project: { ...project, histories }, expectKind: INCONSISTENCY.TimeConflict };
}

export class OverlapCorruptRepairStatefulCmd implements fc.Command<ProjectModel, ProjectReal> {
  constructor(private readonly pick: number) {}
  check(): boolean {
    return true;
  }
  run(_m: ProjectModel, r: ProjectReal): void {
    const inj = corruptOverlapEnd(r.project, this.pick);
    if (inj === null) return;
    const report = checkConsistency(inj.project, CAL);
    if (report.ok) {
      throw new Error('[stateful] INV-2 overlap on a live bounded project was NOT detected');
    }
    if (!new Set(report.inconsistencies.map((i) => i.kind)).has(INCONSISTENCY.TimeConflict)) {
      throw new Error('[stateful] INV-2 overlap did not surface TimeConflict');
    }
    const fix = repairToFixpoint(inj.project);
    if (fix.honestyViolated) {
      throw new Error('[stateful] repairAndRecheck dishonest for live INV-2 overlap');
    }
    if (!fix.converged) {
      throw new Error(`[stateful] live INV-2 overlap did not converge (stuck=${fix.stuck})`);
    }
    if (!loadReadyReport(checkConsistency(fix.project, CAL))) {
      throw new Error('[stateful] post-repair live bounded project still inconsistent');
    }
    const rt = boundaryRoundTrips(fix.project);
    if (!rt.ok) throw new Error(`[stateful] repaired live bounded project round-trip failed (${rt.reason})`);
    const check = checkAllInvariants(fix.project);
    if (!check.ok) {
      throw new Error(`[stateful] healed bounded project failed invariant "${check.failed}"`);
    }
    r.project = fix.project;
  }
  toString(): string {
    return 'overlap-corrupt→repair';
  }
}

export function projectArb(): fc.Arbitrary<DomainProject> {
  return projectArbRaw().map((p) => ({ ...p, histories: eachInOwnSeries(p.histories, CAL) }));
}

export function projectArb2(): fc.Arbitrary<DomainProject> {
  return projectArb2Raw().map((p) => ({ ...p, histories: eachInOwnSeries(p.histories, CAL) }));
}

export function projectArbMixed(): fc.Arbitrary<DomainProject> {
  return projectArbMixedRaw().map((p) => ({ ...p, histories: eachInOwnSeries(p.histories, CAL) }));
}

export function projectArbBounded(): fc.Arbitrary<DomainProject> {
  return projectArbBoundedRaw().map((p) => ({ ...p, histories: eachInOwnSeries(p.histories, CAL) }));
}
