// ランダムな編集を加え、各編集の後に、輪の交互、錨の並び、親子関係、座標や数値が有限であること、
// 頂点の参照を解決できること、保存して読み戻すと元と同じであることを確認する。選択が
// 有効なままかは、最後の検査で確認する。undo、逆の操作、保存と読み戻しの組み合わせでも元に
// 戻ることを確認する。seed は 6004 に固定する。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  changeStart,
  deleteAnchor,
  setEnd,
  applyPastEdit,
  normalizeSeries,
  validateSeries,
  type AnchorSeries,
} from '../anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { quantizeCoordinate } from '../geometry/quantize';
import {
  createAggregateFeature,
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  withColorValues,
  type Feature,
} from '../feature';
import { buildForest } from '../hierarchy/forest';
import { validateHierarchy } from '../hierarchy/validate';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  isAlternationValid,
} from '../ring';
import { createHistory, execute, redo, undo } from '../command/history';
import { type Command } from '../command/command';
import { EMPTY_COMMAND_RESULT } from '../command/result';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, getVertex, setVertex, withVertexCoordinate, type Vertex } from '../vertex';
import {
  serialize,
  projectsEqual,
  type DomainProject,
  type FeatureHistory,
  type ProjectSettings,
  type BaseMapReference,
} from '../persistence/serialize';
// deserializeは内部用で、未検証の外部入力には使わない。ここでは自分で保存した
// ものだけを読み戻す（round-trip.test.tsと同じ使い方）ため、
// 次の行でimport制限をこの箇所だけ外す。
// eslint-disable-next-line no-restricted-imports
import { deserialize } from '../persistence/serialize';
import { parseManifest, PARSE_OUTCOME } from '../persistence';
import { resolveAt } from '../anchor-series';
import { EMPTY_SELECTION, withActiveFeature } from '../selection/state';
import { revalidateForTime, type ExistenceAtTime } from '../selection/reresolve';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const CAL = getCalendar('gregorian');
const SEED = fcSeed(6004);

const SETTINGS: ProjectSettings = {
  calendarId: 'gregorian',
  gridSpacingDeg: 10,
  snapDistancePx: 50,
  autoColorDefault: true,
};

const BASEMAP: BaseMapReference = {
  source: '@preset/equirectangular-world',
  meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 },
};

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 0.5, 0.75);

function squareLeaf(id: string, ox: number, oy: number, size: number): {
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

function pointFeature(id: string, lon: number, lat: number): { feature: Feature; vertex: Vertex } {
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

function lineFeature(id: string): { feature: Feature; vertices: Vertex[] } {
  const a = createVertex(asVertexId(`${id}-a`), createCoordinate(0, 0));
  const b = createVertex(asVertexId(`${id}-b`), createCoordinate(5, 5));
  const feature = createLineFeature(
    asFeatureId(id),
    createBasicAttributes(`線${id}`, -50, 0),
    pointLineColorOf(COLOR),
    [a.id, b.id],
  );
  return { feature, vertices: [a, b] };
}

type FeatureKindTag = 'leaf' | 'point' | 'line';

/** A history with N anchors (distinct years), each carrying the same snapshot. */
function multiAnchorHistory(
  id: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  startYears: readonly number[],
): FeatureHistory {
  const store = createVertexStore([...vertices]);
  const entries = startYears.map((y, i) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`${id}-anc-${i}`), createAnchorSnapshot(features, store)),
      timePointYear(y),
      null,
    ),
  );
  return { featureId: asFeatureId(id), series: normalizeSeries(entries, CAL) };
}

/** Generate a valid, spatially-disjoint project. */
function projectArb(): fc.Arbitrary<DomainProject> {
  // Each history is one of leaf / point / line; leaves get a multi-anchor series.
  const kindArb: fc.Arbitrary<FeatureKindTag> = fc.constantFrom('leaf', 'point', 'line');
  return fc
    .array(
      fc.record({
        kind: kindArb,
        // Strictly ascending distinct anchor years (so the series is already valid).
        years: fc
          .uniqueArray(fc.integer({ min: -200, max: 200 }), { minLength: 1, maxLength: 4 })
          .map((ys) => [...ys].sort((a, b) => a - b)),
      }),
      { minLength: 1, maxLength: 5 },
    )
    .map((specs) => {
      const histories: FeatureHistory[] = specs.map((spec, i) => {
        const id = `f${i}`;
        // Place each feature far apart so no spatial overlap at any time slice.
        const ox = i * 100;
        if (spec.kind === 'leaf') {
          const { feature, vertices } = squareLeaf(id, ox, 0, 10);
          return multiAnchorHistory(id, [feature], vertices, spec.years);
        }
        if (spec.kind === 'point') {
          const { feature, vertex } = pointFeature(id, ox, 0);
          return multiAnchorHistory(id, [feature], [vertex], spec.years);
        }
        const { vertices } = lineFeature(id);
        // shift line vertices apart per index to avoid coincidence
        const shifted = vertices.map((v) =>
          createVertex(v.id, createCoordinate(v.coordinate.lon + ox, v.coordinate.lat)),
        );
        const lf = createLineFeature(
          asFeatureId(id),
          createBasicAttributes(`線${id}`, -50, 0),
          pointLineColorOf(COLOR),
          shifted.map((v) => v.id),
        );
        return multiAnchorHistory(id, [lf], shifted, spec.years);
      });
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

function allCoordsFinite(project: DomainProject): boolean {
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

function seriesValid(project: DomainProject): boolean {
  return project.histories.every((h) => validateSeries(h.series, CAL).ok);
}

function ringsAlternationValid(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.kind === 'leaf' && !isAlternationValid(f.shape)) return false;
      }
    }
  }
  return true;
}

function hierarchyValid(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      const features = e.anchor.snapshot.features;
      buildForest(features); // cycle-safe construction
      const res = validateHierarchy(features, { flagEmptyAggregates: false });
      // 親子関係の形だけを見る。集約地物の形の判定は別に扱う。
      const topo = res.violations.filter(
        (v) => v.kind !== 'aggregate-shape-mismatch' && v.kind !== 'shape-unresolved',
      );
      if (topo.length > 0) return false;
    }
  }
  return true;
}

function refsResolve(project: DomainProject): boolean {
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

function roundTripsClean(project: DomainProject): boolean {
  return projectsEqual(project, deserialize(serialize(project)));
}

function saveLoadSaveStable(project: DomainProject): boolean {
  const m1 = serialize(project);
  const m2 = serialize(deserialize(m1));
  return JSON.stringify(m1) === JSON.stringify(m2);
}

function checkAllInvariants(project: DomainProject): { ok: boolean; failed: string } {
  if (!allCoordsFinite(project)) return { ok: false, failed: 'finite-coords' };
  if (!seriesValid(project)) return { ok: false, failed: 'series-invariants' };
  if (!ringsAlternationValid(project)) return { ok: false, failed: 'ring-alternation' };
  if (!hierarchyValid(project)) return { ok: false, failed: 'hierarchy-topology' };
  if (!refsResolve(project)) return { ok: false, failed: 'vertex-refs' };
  if (!roundTripsClean(project)) return { ok: false, failed: 'roundtrip-identity' };
  if (!saveLoadSaveStable(project)) return { ok: false, failed: 'save-load-save-stable' };
  return { ok: true, failed: '' };
}

type EditCmd =
  | { tag: 'changeStart'; hi: number; anchorIdx: number; year: number }
  | { tag: 'setEnd'; hi: number; anchorIdx: number; year: number | null }
  | { tag: 'deleteAnchor'; hi: number; anchorIdx: number }
  | { tag: 'insertPastEdit'; hi: number; year: number }
  | { tag: 'recolor'; hi: number; opacity: number }
  | { tag: 'moveVertex'; hi: number; anchorIdx: number; dLon: number; dLat: number };

function cmdArb(): fc.Arbitrary<EditCmd> {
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
    // 頂点移動は日常の編集として、有限で地図内に収まる範囲の移動量にする。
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
function applyCmd(project: DomainProject, cmd: EditCmd): DomainProject {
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
      // 新しいidの錨を、その年の有効な姿を引き継いで入れる。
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
      // 色は錨に保存される属性なので、この履歴の全ての錨で替える。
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
      const moved = withVertexCoordinate(cur, quantizeCoordinate({
        lon: cur.coordinate.lon + cmd.dLon,
        lat: cur.coordinate.lat + cmd.dLat,
      }));
      const newStore = setVertex(store, moved);
      const newEntries = entries.map((e, i) =>
        i === eIdx
          ? {
              anchor: createAnchor(
                e.anchor.id,
                createAnchorSnapshot(e.anchor.snapshot.features, newStore),
              ),
              start: e.start,
              end: e.end,
              secondary: false,
            }
          : e,
      );
      return replaceSeries({ entries: newEntries });
    }
  }
}

/**
 * 実際の保存・読み込みの境界（JSON化とZodの検証を通す処理）で読み戻す。メモリ内だけの往復では
 * 通っても、ここで失敗する場合がある（例: 有限でない座標）。
 */
function boundaryRoundTrips(project: DomainProject): { ok: boolean; reason: string } {
  const json = JSON.parse(JSON.stringify(serialize(project)));
  const parsed = parseManifest(json);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) return { ok: false, reason: `parse:${parsed.outcome}` };
  if (!projectsEqual(project, deserialize(parsed.manifest))) return { ok: false, reason: 'not-equal' };
  return { ok: true, reason: '' };
}

describe('save-load-roundtrip-identity (bug hunt)', () => {
  it('round-trip identity holds for any generated valid project', () => {
    fc.assert(
      fc.property(projectArb(), (project) => {
        const check = checkAllInvariants(project);
        if (!check.ok) {
          throw new Error(`base project failed: ${check.failed}`);
        }
      }),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('every invariant + round-trip identity survives a random edit-command sequence', () => {
    fc.assert(
      fc.property(
        projectArb(),
        fc.array(cmdArb(), { minLength: 1, maxLength: 20 }),
        (initial, cmds) => {
          let project = initial;
          const base = checkAllInvariants(project);
          if (!base.ok) throw new Error(`generated base invalid: ${base.failed}`);

          for (const cmd of cmds) {
            project = applyCmd(project, cmd);
            const check = checkAllInvariants(project);
            if (!check.ok) {
              throw new Error(
                `invariant "${check.failed}" broke after cmd ${JSON.stringify(cmd)}`,
              );
            }
          }
        },
      ),
      { seed: SEED, numRuns: 600 },
    );
  });

  it('metamorphic: save∘load is the identity on the manifest (serialize=deserialize mirror)', () => {
    fc.assert(
      fc.property(projectArb(), fc.array(cmdArb(), { maxLength: 12 }), (initial, cmds) => {
        let project = initial;
        for (const cmd of cmds) project = applyCmd(project, cmd);
        expect(projectsEqual(project, deserialize(serialize(project)))).toBe(true);
        const m = serialize(project);
        expect(JSON.stringify(serialize(deserialize(m)))).toBe(JSON.stringify(m));
      }),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('save→load through the ACTUAL boundary (JSON + Zod) is the identity after edits', () => {
    fc.assert(
      fc.property(projectArb(), fc.array(cmdArb(), { maxLength: 20 }), (initial, cmds) => {
        let project = initial;
        for (const cmd of cmds) {
          project = applyCmd(project, cmd);
          const rt = boundaryRoundTrips(project);
          if (!rt.ok) {
            throw new Error(`boundary round-trip broke (${rt.reason}) after ${JSON.stringify(cmd)}`);
          }
        }
      }),
      { seed: SEED, numRuns: 600 },
    );
  });

  it('metamorphic: serialize output always re-parses through the Zod boundary', () => {
    fc.assert(
      fc.property(projectArb(), fc.array(cmdArb(), { maxLength: 12 }), (initial, cmds) => {
        let project = initial;
        for (const cmd of cmds) project = applyCmd(project, cmd);
        const json = JSON.parse(JSON.stringify(serialize(project)));
        const parsed = parseManifest(json);
        if (parsed.outcome !== PARSE_OUTCOME.Ok) {
          throw new Error(`manifest failed to re-parse: ${parsed.outcome}`);
        }
        expect(projectsEqual(project, deserialize(parsed.manifest))).toBe(true);
      }),
      { seed: SEED, numRuns: 400 },
    );
  });
});

// 穴のある葉、集約地物、共有頂点、実際のundoまで対象を広げた検査。上の単純な生成では届かない範囲を
// 確認する。

/** 穴のある葉。外側は30、穴は10だけ内側に置く。 */
function holedLeaf(
  id: string,
  ox: number,
  oy: number,
): { feature: Feature; vertices: Vertex[] } {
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
  const holeRing = createHoleRing(
    asRingId(`${id}-hr`),
    hole.map((v) => v.id),
    terrId,
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(`穴地物${id}`, 0, 100),
    COLOR,
    createShape([territory, holeRing]),
  );
  return { feature, vertices: [...outer, ...hole] };
}

/** 隣り合う2つの子が隙間なく並ぶ集約地物。子は辺を共有する
 * （共有頂点は x = ox+10）。 */
function aggregateWithChildren(
  id: string,
  ox: number,
): { features: Feature[]; vertices: Vertex[] } {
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
  return {
    features: [aggregate, childA, childB],
    vertices: [sTop, sBot, aTL, aBL, bTR, bBR],
  };
}

/** Project whose histories include a holed leaf and an aggregate-with-children. */
function richProjectArb(): fc.Arbitrary<DomainProject> {
  return fc
    .record({
      holes: fc.integer({ min: 0, max: 2 }),
      aggs: fc.integer({ min: 0, max: 2 }),
      plains: fc.integer({ min: 0, max: 2 }),
      years: fc
        .uniqueArray(fc.integer({ min: -150, max: 150 }), { minLength: 1, maxLength: 3 })
        .map((ys) => [...ys].sort((a, b) => a - b)),
    })
    .map((spec) => {
      const histories: FeatureHistory[] = [];
      let slot = 0;
      const place = (): number => 1000 + slot++ * 200; // far apart, never overlapping

      for (let i = 0; i < spec.holes; i += 1) {
        const id = `hole${i}`;
        const { feature, vertices } = holedLeaf(id, place(), 0);
        histories.push(multiAnchorHistory(id, [feature], vertices, spec.years));
      }
      for (let i = 0; i < spec.aggs; i += 1) {
        const id = `agg${i}`;
        const { features, vertices } = aggregateWithChildren(id, place());
        histories.push(multiAnchorHistory(id, features, vertices, spec.years));
      }
      for (let i = 0; i < spec.plains; i += 1) {
        const id = `plain${i}`;
        const { feature, vertices } = squareLeaf(id, place(), 0, 10);
        histories.push(multiAnchorHistory(id, [feature], vertices, spec.years));
      }
      if (histories.length === 0) {
        const { feature, vertices } = squareLeaf('plain0', place(), 0, 10);
        histories.push(multiAnchorHistory('plain0', [feature], vertices, spec.years));
      }
      return { histories, settings: SETTINGS, baseMap: BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    });
}

/**
 * 集約地物の面積が子の和と一致するかを確認する。頂点の記録も渡し、形の判定を実際に実行する。
 */
function aggregateUnionValid(project: DomainProject): boolean {
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      const features = e.anchor.snapshot.features;
      const res = validateHierarchy(features, {
        flagEmptyAggregates: false,
        vertexStore: e.anchor.snapshot.vertices,
      });
      // ここでは集約地物の形の判定だけを確認する。隙間や解けない形は不具合として扱う。
      const aggViolations = res.violations.filter(
        (v) => v.kind === 'aggregate-shape-mismatch' || v.kind === 'shape-unresolved',
      );
      if (aggViolations.length > 0) return false;
    }
  }
  return true;
}

describe('save-load-roundtrip-identity — extended surface (holes / aggregates / shared vertices)', () => {
  it('rich base projects satisfy every load invariant + round-trip identity', () => {
    fc.assert(
      fc.property(richProjectArb(), (project) => {
        const check = checkAllInvariants(project);
        if (!check.ok) throw new Error(`rich base failed: ${check.failed}`);
        if (!aggregateUnionValid(project)) {
          throw new Error('aggregate union (子の和) invalid in base project');
        }
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('all invariants + round-trip survive edits over rich (holed/aggregate) projects', () => {
    fc.assert(
      fc.property(
        richProjectArb(),
        fc.array(cmdArb(), { minLength: 1, maxLength: 20 }),
        (initial, cmds) => {
          let project = initial;
          const base = checkAllInvariants(project);
          if (!base.ok) throw new Error(`generated rich base invalid: ${base.failed}`);
          for (const cmd of cmds) {
            project = applyCmd(project, cmd);
            const check = checkAllInvariants(project);
            if (!check.ok) {
              throw new Error(
                `invariant "${check.failed}" broke after cmd ${JSON.stringify(cmd)}`,
              );
            }
            // 頂点移動で子の並びが崩れる場合があるため、編集後も子の和を確認する。
            if (!aggregateUnionValid(project)) {
              throw new Error(`aggregate-union (子の和) broke after cmd ${JSON.stringify(cmd)}`);
            }
          }
        },
      ),
      { seed: SEED, numRuns: 600 },
    );
  });

  it('save→load through the ACTUAL Zod boundary is identity on rich projects after edits', () => {
    fc.assert(
      fc.property(richProjectArb(), fc.array(cmdArb(), { maxLength: 20 }), (initial, cmds) => {
        let project = initial;
        for (const cmd of cmds) {
          project = applyCmd(project, cmd);
          const rt = boundaryRoundTrips(project);
          if (!rt.ok) {
            throw new Error(`boundary round-trip broke (${rt.reason}) after ${JSON.stringify(cmd)}`);
          }
        }
      }),
      { seed: SEED, numRuns: 600 },
    );
  });
});

// undoで元に戻り、redoで編集後に戻ることを確認する。applyCmdをラップし、undo用の状態を
// 保持しておく。redo後の保存結果も比較する。

/** undoで捕えた元の状態へ正確に戻る、反転できる編集。 */
function reversibleEdit(prior: DomainProject, cmd: EditCmd): Command<DomainProject> {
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

describe('save-load-roundtrip-identity — metamorphic undo/redo (via U12 history)', () => {
  it('undo ∘ op = identity: history.undo(execute(h, cmd)) restores the exact project', () => {
    fc.assert(
      fc.property(richProjectArb(), cmdArb(), (initial, cmd) => {
        const h0 = createHistory<DomainProject>(initial);
        const cmdObj = reversibleEdit(initial, cmd);
        const afterExec = execute(h0, cmdObj);
        const afterUndo = undo(afterExec.history);
        expect(projectsEqual(afterUndo.history.state, initial)).toBe(true);
        const check = checkAllInvariants(afterUndo.history.state);
        if (!check.ok) throw new Error(`undo produced invalid project: ${check.failed}`);
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('redo ∘ undo ∘ op = op: redo restores the executed project byte-for-byte (save∘load stable)', () => {
    fc.assert(
      fc.property(richProjectArb(), cmdArb(), (initial, cmd) => {
        const h0 = createHistory<DomainProject>(initial);
        const cmdObj = reversibleEdit(initial, cmd);
        const afterExec = execute(h0, cmdObj);
        const executed = afterExec.history.state;
        const afterUndo = undo(afterExec.history);
        const afterRedo = redo(afterUndo.history);
        expect(projectsEqual(afterRedo.history.state, executed)).toBe(true);
        expect(JSON.stringify(serialize(afterRedo.history.state))).toBe(
          JSON.stringify(serialize(executed)),
        );
      }),
      { seed: SEED, numRuns: 500 },
    );
  });

  it('op ∘ inverse-op = identity: deleteAnchor after insertPastEdit restores the series', () => {
    fc.assert(
      fc.property(
        richProjectArb(),
        fc.integer({ min: 0, max: 50 }),
        fc.integer({ min: 500, max: 900 }),
        (initial, hiPick, newYear) => {
          const project = initial;
          const n = project.histories.length;
          if (n === 0) return;
          const hi = hiPick % n;
          const before = project.histories[hi]!;
          // 既存の開始年（-150から150）と重ならない年に入れる。
          const inserted = applyCmd(project, { tag: 'insertPastEdit', hi, year: newYear });
          const insSeries = inserted.histories[hi]!.series;
          expect(insSeries.entries.length).toBe(before.series.entries.length + 1);
          const newAnchor = insSeries.entries.find(
            (e) => e.start.granularity === 'year' && e.start.year === newYear,
          );
          expect(newAnchor).toBeDefined();
          const del = deleteAnchor(insSeries, newAnchor!.anchor.id, CAL);
          expect(del.ok).toBe(true);
          if (del.ok) {
            const restored: DomainProject = {
              ...inserted,
              histories: inserted.histories.map((h, i) =>
                i === hi ? { featureId: h.featureId, series: del.series } : h,
              ),
            };
            expect(projectsEqual(restored, project)).toBe(true);
          }
        },
      ),
      { seed: SEED, numRuns: 500 },
    );
  });
});

// 選択が常に有効かを確認する。編集のたびに選択を再確認し、残った選択はその年に実際に存在する地物を
// 指すか、空になるかだけを許容する。存在しない地物を指したまま残る状態を不具合とする。

function allFeatureIds(project: DomainProject): string[] {
  const ids = new Set<string>();
  for (const h of project.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) ids.add(f.id);
    }
  }
  return [...ids];
}

/** その年に地物が居るか。本番の選択の確かめ直しと同じ解決で見る。 */
function featureExistsAtYear(
  project: DomainProject,
  featureId: string,
  year: number,
): boolean {
  for (const h of project.histories) {
    const res = resolveAt(h.series, timePointYear(year), CAL);
    if (res.kind !== 'present') continue;
    if (res.entry.anchor.snapshot.features.some((f) => f.id === featureId)) return true;
  }
  return false;
}

/** 頂点の有無は地物の有無と同じ扱いとする。選択中の地物を確認するにはそれで足りる。 */
function existenceFor(project: DomainProject, year: number): ExistenceAtTime<number> {
  return {
    featureExistsAt: (fid) => featureExistsAtYear(project, fid, year),
    vertexExistsAt: (fid) => featureExistsAtYear(project, fid, year),
  };
}

describe('save-load-roundtrip-identity — selection always valid (via U22 revalidate)', () => {
  it('a tracked selection is never left dangling after a random edit sequence', () => {
    fc.assert(
      fc.property(
        richProjectArb(),
        fc.array(cmdArb(), { minLength: 1, maxLength: 20 }),
        fc.integer({ min: -200, max: 200 }),
        (initial, cmds, probeYear) => {
          let project = initial;
          // その年に存在する地物があればそれを選び、無ければ任意の地物を選んで、外れた場合も
          // 確認する。
          const ids = allFeatureIds(project);
          const seedId =
            ids.find((id) => featureExistsAtYear(project, id, probeYear)) ?? ids[0];
          let selection =
            seedId === undefined
              ? EMPTY_SELECTION
              : withActiveFeature(EMPTY_SELECTION, asFeatureId(seedId));

          for (const cmd of cmds) {
            project = applyCmd(project, cmd);
            selection = revalidateForTime(selection, probeYear, existenceFor(project, probeYear));
            if (selection.activeFeature !== null) {
              if (!featureExistsAtYear(project, selection.activeFeature, probeYear)) {
                throw new Error(
                  `selection points at non-existent feature ${selection.activeFeature} ` +
                    `at year ${probeYear} after cmd ${JSON.stringify(cmd)}`,
                );
              }
            }
            const check = checkAllInvariants(project);
            if (!check.ok) {
              throw new Error(`invariant "${check.failed}" broke after cmd ${JSON.stringify(cmd)}`);
            }
          }
        },
      ),
      { seed: SEED, numRuns: 500 },
    );
  });
});
