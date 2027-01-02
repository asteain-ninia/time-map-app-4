// save-load-roundtrip-and-conflict-resolution の検査 2/3。全体の説明と共有の生成器は save-load-roundtrip-and-conflict-resolution.arbitraries.ts。
// ファイル単位でしか並列に分配されないので割ってある（開発ガイド §1.12）。

import fc from 'fast-check';
import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, changeStart, setEnd, normalizeSeries, resolveAt } from '../anchor-series';
import { createBasicAttributes, pointLineColorOf } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, createPointFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing } from '../ring';
import { createHistory, execute, redo, undo } from '../command/history';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';
import { serialize, projectsEqual, type DomainProject } from '../persistence/serialize';
import { checkConsistency, INCONSISTENCY, type Inconsistency } from '../persistence/consistency';
import {
  BASEMAP,
  CAL,
  COLOR,
  EditStatefulCmd,
  type ProjectModel,
  type ProjectReal,
  SEED10,
  SEED7,
  SEED8,
  SEED9,
  SETTINGS,
  SaveLoadStatefulCmd,
  StructStatefulCmd,
  StructThenSaveLoadStatefulCmd,
  UndoOpStatefulCmd,
  applyCmd,
  boundaryRoundTrips,
  boundedGapHistory,
  checkAllInvariants,
  checkBaseInvariants,
  cmdArb,
  corrupt,
  corruptDegenerateEnd,
  corruptRepairCmdArb,
  corruptThenRepairStep,
  corruptionArb,
  layoutBoundedWindows,
  nonGeometricCmdArb,
  projectArb,
  projectArb2,
  projectArbBounded,
  projectArbMixed,
  repairToFixpoint,
  loadReadyReport,
  addedInconsistencies,
  onlyNewKeepRows,
  reversibleEdit,
  saveLoadCorruptCmdArb,
  squareLeaf,
  structCmdArb,
} from './save-load-roundtrip-and-conflict-resolution.arbitraries';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

describe('bug hunt #3 / mixed-granularity round-trip (seed 36002)', () => {
  it('generated mixed-granularity base satisfies every load invariant (incl. month/day starts)', () => {
    fc.assert(
      fc.property(projectArbMixed(), (project) => {
        const check = checkBaseInvariants(project);
        if (!check.ok) throw new Error(`mixed-granularity base failed: ${check.failed}`);
      }),
      { seed: SEED7, numRuns: 400 },
    );
  });

  it('a mixed-granularity start survives the ACTUAL JSON+Zod boundary unchanged', () => {
    fc.assert(
      fc.property(projectArbMixed(), (project) => {
        const rt = boundaryRoundTrips(project);
        if (!rt.ok) throw new Error(`mixed-granularity base boundary round-trip failed: ${rt.reason}`);
        const manifest = serialize(project);
        for (const h of manifest.histories) {
          for (const e of h.entries) {
            expect(['year', 'yearMonth', 'yearMonthDay']).toContain(e.start.granularity);
          }
        }
      }),
      { seed: SEED7, numRuns: 400 },
    );
  });

  it('all invariants + in-memory round-trip survive an edit sequence over mixed-granularity starts', () => {
    fc.assert(
      fc.property(
        projectArbMixed(),
        fc.array(cmdArb(), { minLength: 1, maxLength: 24 }),
        (initial, cmds) => {
          let project = initial;
          const base = checkBaseInvariants(project);
          if (!base.ok) throw new Error(`mixed base invalid: ${base.failed}`);
          for (const cmd of cmds) {
            project = applyCmd(project, cmd);
            const check = checkAllInvariants(project);
            if (!check.ok) {
              throw new Error(
                `invariant "${check.failed}" broke after cmd ${JSON.stringify(cmd)} (mixed-granularity)`,
              );
            }
            const rt = boundaryRoundTrips(project);
            if (!rt.ok) {
              throw new Error(
                `boundary round-trip broke (${rt.reason}) after ${JSON.stringify(cmd)} (mixed-granularity)`,
              );
            }
          }
        },
      ),
      { seed: SEED7, numRuns: 700 },
    );
  });
});

describe('bug hunt #3 / stateful model (seed 36002)', () => {
  it('a random stateful command sequence preserves every invariant + round-trip + undo/redo laws', () => {
    const allCommands = fc.commands(
      [
        cmdArb().map((c) => new EditStatefulCmd(c)),
        fc.constant(new SaveLoadStatefulCmd()),
        cmdArb().map((c) => new UndoOpStatefulCmd(c)),
      ],
      { maxCommands: 24 },
    );
    fc.assert(
      fc.property(projectArbMixed(), allCommands, (initial, cmds) => {
        const base = checkBaseInvariants(initial);
        if (!base.ok) throw new Error(`stateful base invalid: ${base.failed}`);
        const real = (): { model: ProjectModel; real: ProjectReal } => ({
          model: { historyCount: initial.histories.length },
          real: { project: initial },
        });
        fc.modelRun(real, cmds);
      }),
      { seed: SEED7, numRuns: 300 },
    );
  });
});

describe('bug hunt #3 / degenerate-bounded-interval corruption (seed 36002)', () => {
  it('a zero/negative-span entry (INV-3) is DETECTED as TimeConflict', () => {
    fc.assert(
      fc.property(projectArbMixed(), fc.nat(), (project, pick) => {
        const inj = corruptDegenerateEnd(project, pick);
        if (inj === null) return;
        const report = checkConsistency(inj.project, CAL);
        if (report.ok) throw new Error('degenerate-bounded-interval corruption was NOT detected');
        const kinds = new Set(report.inconsistencies.map((i) => i.kind));
        if (!kinds.has(inj.expectKind as Inconsistency['kind'])) {
          throw new Error(`expected ${inj.expectKind} but got: ${[...kinds].join(', ')}`);
        }
      }),
      { seed: SEED7, numRuns: 600 },
    );
  });

  it('degenerate-interval repair is HONEST, converges, and round-trips through Zod', () => {
    fc.assert(
      fc.property(projectArbMixed(), fc.nat(), (project, pick) => {
        const inj = corruptDegenerateEnd(project, pick);
        if (inj === null) return;
        const fix = repairToFixpoint(inj.project);
        if (fix.honestyViolated) {
          throw new Error('repairAndRecheck reported resolved:true while growing/leaving target');
        }
        if (!fix.converged) {
          throw new Error(`degenerate-interval repair did not converge (stuck=${fix.stuck})`);
        }
        const finalReport = checkConsistency(fix.project, CAL);
        if (!loadReadyReport(finalReport)) {
          throw new Error(
            `post-repair still inconsistent: ${finalReport.inconsistencies.map((i) => i.kind).join(', ')}`,
          );
        }
        const rt = boundaryRoundTrips(fix.project);
        if (!rt.ok) throw new Error(`repaired project failed boundary round-trip (${rt.reason})`);
      }),
      { seed: SEED7, numRuns: 600 },
    );
  });
});

describe('bug hunt #3 / dual-corruption fixpoint (seed 36002)', () => {
  it('two independent corruptions injected together still repair to a load-ready, round-tripping fixpoint', () => {
    fc.assert(
      fc.property(
        projectArbMixed(),
        corruptionArb,
        corruptionArb,
        fc.nat(),
        fc.nat(),
        (project, tagA, tagB, pickA, pickB) => {
          const injA = corrupt(project, tagA, pickA);
          if (injA === null) return;
          // Non-vacuity: the first corruption alone must be detected.
          if (checkConsistency(injA.project, CAL).ok) {
            throw new Error(`first corruption (${tagA}) alone was NOT detected — invalid precondition`);
          }
          // A later injection can overwrite the structure the first relied on (e.g.
          // vertex-divergence, then missing-vertex), yielding a genuinely consistent
          // project, so the combined project need not be inconsistent.
          const injB = corrupt(injA.project, tagB, pickB);
          const target = injB === null ? injA.project : injB.project;

          const fix = repairToFixpoint(target);
          if (fix.honestyViolated) {
            throw new Error(`dual corruption (${tagA}+${tagB}) repair was DISHONEST (resolved while unsafe)`);
          }
          if (!fix.converged) {
            throw new Error(
              `dual corruption (${tagA}+${tagB}) did NOT converge to a load-ready fixpoint (stuck=${fix.stuck})`,
            );
          }
          const finalReport = checkConsistency(fix.project, CAL);
          if (!loadReadyReport(finalReport)) {
            throw new Error(
              `post-dual-repair still inconsistent (${tagA}+${tagB}): ${finalReport.inconsistencies
                .map((i) => i.kind)
                .join(', ')}`,
            );
          }
          const rt = boundaryRoundTrips(fix.project);
          if (!rt.ok) {
            throw new Error(`dual-repaired project failed boundary round-trip (${rt.reason}) for ${tagA}+${tagB}`);
          }
        },
      ),
      { seed: SEED7, numRuns: 1000 },
    );
  });
});

describe('bug hunt #3 / undo-redo over mixed-granularity (seed 36002)', () => {
  it('undo ∘ op = identity AND redo ∘ undo ∘ op = op (month/day starts survive byte-for-byte)', () => {
    fc.assert(
      fc.property(projectArbMixed(), cmdArb(), (initial, cmd) => {
        const h0 = createHistory<DomainProject>(initial);
        const cmdObj = reversibleEdit(initial, cmd);
        const afterExec = execute(h0, cmdObj);
        const executed = afterExec.history.state;
        const afterUndo = undo(afterExec.history);
        expect(projectsEqual(afterUndo.history.state, initial)).toBe(true);
        // Undo must not silently re-level a mixed-granularity start.
        expect(JSON.stringify(serialize(afterUndo.history.state))).toBe(
          JSON.stringify(serialize(initial)),
        );
        const afterRedo = redo(afterUndo.history);
        expect(JSON.stringify(serialize(afterRedo.history.state))).toBe(
          JSON.stringify(serialize(executed)),
        );
      }),
      { seed: SEED7, numRuns: 500 },
    );
  });
});

// シード36019の最小構成（第274）。地物aの穴の角(20,20)が外周の三角形の辺x+y=30の外にあり、壊す
// 前から輪の行が出ていて読み込めない。ここへ頂点の食い違いを加えると輪の行が隠れ、修復の途中で再び
// 出て収束しなかった。壊す前に輪の行があれば、その回はスキップする（食い違いの行が一緒に出ていても
// スキップする）。食い違いの行だけのケースと、それ以外の行が妨げているケースは例外になる。
describe('bug hunt #3 / corrupt→repair precondition (seed 36019 minimal form)', () => {
  it('skips when a ring row blocks loading, throws on divergence only and otherwise', () => {
    const aVerts = [
      createVertex(asVertexId('a-o0'), createCoordinate(0, 0)),
      createVertex(asVertexId('a-o1'), createCoordinate(30, 0)),
      createVertex(asVertexId('a-o3'), createCoordinate(0, 30)),
      createVertex(asVertexId('a-h0'), createCoordinate(10, 10)),
      createVertex(asVertexId('a-h1'), createCoordinate(20, 10)),
      createVertex(asVertexId('a-h2'), createCoordinate(20, 20)),
    ];
    const aLeaf = createLeafFeature(
      asFeatureId('a'),
      createBasicAttributes('a', 0, 100),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('a-tr'), ['a-o0', 'a-o1', 'a-o3'].map(asVertexId)),
        createHoleRing(asRingId('a-hr'), ['a-h0', 'a-h1', 'a-h2'].map(asVertexId), asRingId('a-tr')),
      ]),
    );
    const bVertex = createVertex(asVertexId('b-v'), createCoordinate(100, 0));
    const bPoint = createPointFeature(
      asFeatureId('b'),
      createBasicAttributes('b', 0, 50),
      pointLineColorOf(COLOR),
      bVertex.id,
      { kindLabel: '都市' },
    );
    const historyOf = (
      owner: string,
      feature: typeof aLeaf | typeof bPoint,
      vertices: readonly typeof bVertex[],
    ): DomainProject['histories'][number] => ({
      featureId: asFeatureId(owner),
      series: normalizeSeries(
        [
          createAnchorEntry(
            createAnchor(
              asAnchorId(`${owner}-0`),
              createAnchorSnapshot([feature], createVertexStore([...vertices])),
            ),
            timePointYear(0),
            null,
          ),
        ],
        CAL,
      ),
    });
    const project: DomainProject = {
      histories: [historyOf('a', aLeaf, aVerts), historyOf('b', bPoint, [bVertex])],
      settings: SETTINGS,
      baseMap: BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };

    const before = checkConsistency(project, CAL);
    expect(loadReadyReport(before)).toBe(false);
    expect(before.inconsistencies.map((i) => i.kind)).toEqual([
      INCONSISTENCY.RingHierarchyInvalid,
    ]);
    // pick=1 は a-o1 を対象にする（写しは(55,25)になる）壊し方で、種36019と同じ対象。
    expect(corruptThenRepairStep(project, 'vertex-divergence', 1)).toBeNull();

    // 輪の行と食い違いの行が一緒に出ているケースもスキップする。食い違いは輪と無関係な b-v の写しで
    // 作る（輪の頂点 a-o1 の写しだと輪の行そのものが隠れてしまう）。
    const divergentCopy = createVertex(asVertexId('a-o1'), createCoordinate(55, 25));
    const unrelatedDivergentCopy = createVertex(asVertexId('b-v'), createCoordinate(125, 25));
    const ringAndDivergent: DomainProject = {
      ...project,
      histories: [
        historyOf('a', aLeaf, [...aVerts, unrelatedDivergentCopy]),
        historyOf('b', bPoint, [bVertex]),
      ],
    };
    expect(
      checkConsistency(ringAndDivergent, CAL).inconsistencies.map((i) => i.kind).sort(),
    ).toEqual([INCONSISTENCY.RingHierarchyInvalid, INCONSISTENCY.VertexCoordinateDivergence]);
    expect(corruptThenRepairStep(ringAndDivergent, 'vertex-divergence', 1)).toBeNull();

    // 食い違いの行だけの形（穴の無い a）は飛ばさず、例外になる。
    const aLeafNoHole = createLeafFeature(
      asFeatureId('a'),
      createBasicAttributes('a', 0, 100),
      COLOR,
      createShape([
        createTerritoryRing(asRingId('a-tr'), ['a-o0', 'a-o1', 'a-o3'].map(asVertexId)),
      ]),
    );
    const divergentOnly: DomainProject = {
      ...project,
      histories: [
        historyOf('a', aLeafNoHole, aVerts.slice(0, 3)),
        historyOf('b', bPoint, [bVertex, divergentCopy]),
      ],
    };
    expect(checkConsistency(divergentOnly, CAL).inconsistencies.map((i) => i.kind)).toEqual([
      INCONSISTENCY.VertexCoordinateDivergence,
    ]);
    expect(() => corruptThenRepairStep(divergentOnly, 'vertex-divergence', 1)).toThrow(
      /not load-ready before corruption.*vertex-coordinate-divergence/,
    );

    // それ以外の行（同じ地物の歴史が2本）が妨げているケースは、スキップせず例外になる。
    const duplicated: DomainProject = {
      ...project,
      histories: [
        historyOf('a', aLeaf, aVerts),
        historyOf('a', aLeaf, aVerts),
        historyOf('b', bPoint, [bVertex]),
      ],
    };
    expect(() => corruptThenRepairStep(duplicated, 'vertex-divergence', 1)).toThrow(
      /not load-ready before corruption.*duplicate-owner-history/,
    );
  });
});

// 共有頂点を動かす処理（第277・第279）。同じ番号を同じ座標で持つほかの記録（ほかの地物の歴史と、
// 同じ歴史のほかの歴史の錨）にも同じ新しい座標を書き込むため、食い違いの行は出ない。
describe('bug hunt #3 / moveVertex writes every record holding the vertex', () => {
  it('moves the shared vertex in the other history and the other anchor too', () => {
    const shared = createVertex(asVertexId('s'), createCoordinate(10, 0));
    const aVertex = createVertex(asVertexId('a-v'), createCoordinate(0, 0));
    const bVertex = createVertex(asVertexId('b-v'), createCoordinate(20, 0));
    const point = (id: string, vertexId: string) =>
      createPointFeature(
        asFeatureId(id),
        createBasicAttributes(id, 0, 50),
        pointLineColorOf(COLOR),
        asVertexId(vertexId),
        { kindLabel: '都市' },
      );
    const entry = (
      owner: string,
      start: number,
      feature: ReturnType<typeof point>,
      vertices: readonly (typeof shared)[],
    ) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`${owner}-${start}`),
          createAnchorSnapshot([feature], createVertexStore([...vertices])),
        ),
        timePointYear(start),
        null,
      );
    const project: DomainProject = {
      histories: [
        {
          featureId: asFeatureId('a'),
          series: normalizeSeries(
            [
              entry('a', 0, point('a', 'a-v'), [aVertex, shared]),
              entry('a', 100, point('a', 'a-v'), [aVertex, shared]),
            ],
            CAL,
          ),
        },
        {
          featureId: asFeatureId('b'),
          series: normalizeSeries([entry('b', 0, point('b', 'b-v'), [shared, bVertex])], CAL),
        },
      ],
      settings: SETTINGS,
      baseMap: BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };
    // anchorIdx=1 は a の100年の錨と、その表の2番目の頂点 s を選ぶ。
    const moved = applyCmd(project, { tag: 'moveVertex', hi: 0, anchorIdx: 1, dLon: 1, dLat: 2 });
    for (const history of moved.histories) {
      for (const e of history.series.entries) {
        expect(e.anchor.snapshot.vertices.byId.get(asVertexId('s'))?.coordinate).toEqual({
          lon: 11,
          lat: 2,
        });
      }
    }
    expect(
      checkConsistency(moved, CAL).inconsistencies.filter(
        (i) => i.kind === INCONSISTENCY.VertexCoordinateDivergence,
      ),
    ).toEqual([]);
  });
});

describe('bug hunt #3 / FIFTH exploration (seed 36003) — stateful with conflict-resolution', () => {
  it('a stateful sequence of edits / struct-edits / save→load / undo / corrupt→repair holds every law', () => {
    const allCommands = fc.commands(
      [
        cmdArb().map((c) => new EditStatefulCmd(c)),
        structCmdArb().map((c) => new StructStatefulCmd(c)),
        fc.constant(new SaveLoadStatefulCmd()),
        cmdArb().map((c) => new UndoOpStatefulCmd(c)),
        corruptRepairCmdArb,
      ],
      { maxCommands: 28 },
    );
    fc.assert(
      // projectArb2() so STRUCTURAL edits (line/leaf vertex ops) have material to work on.
      fc.property(projectArb2(), allCommands, (initial, cmds) => {
        const base = checkBaseInvariants(initial);
        if (!base.ok) throw new Error(`stateful base invalid: ${base.failed}`);
        const setup = (): { model: ProjectModel; real: ProjectReal } => ({
          model: { historyCount: initial.histories.length },
          real: { project: initial },
        });
        fc.modelRun(setup, cmds);
      }),
      { seed: SEED8, numRuns: 350 },
    );
  });
});

describe('bug hunt #3 / triple-corruption fixpoint (seed 36003)', () => {
  it('three independent corruptions injected together still repair to a load-ready, round-tripping fixpoint', () => {
    fc.assert(
      fc.property(
        projectArbMixed(),
        corruptionArb,
        corruptionArb,
        corruptionArb,
        fc.nat(),
        fc.nat(),
        fc.nat(),
        (project, tagA, tagB, tagC, pickA, pickB, pickC) => {
          const injA = corrupt(project, tagA, pickA);
          if (injA === null) return;
          // Non-vacuity: the first corruption alone must be detected.
          if (checkConsistency(injA.project, CAL).ok) {
            throw new Error(`first corruption (${tagA}) alone was NOT detected — invalid precondition`);
          }
          // Later injections can overwrite structure an earlier one relied on, so the
          // combined project need not be inconsistent.
          const injB = corrupt(injA.project, tagB, pickB);
          const afterB = injB === null ? injA.project : injB.project;
          const injC = corrupt(afterB, tagC, pickC);
          const target = injC === null ? afterB : injC.project;

          const fix = repairToFixpoint(target);
          if (fix.honestyViolated) {
            throw new Error(
              `triple corruption (${tagA}+${tagB}+${tagC}) repair was DISHONEST (resolved while unsafe)`,
            );
          }
          if (!fix.converged) {
            throw new Error(
              `triple corruption (${tagA}+${tagB}+${tagC}) did NOT converge (stuck=${fix.stuck})`,
            );
          }
          const finalReport = checkConsistency(fix.project, CAL);
          if (!loadReadyReport(finalReport)) {
            throw new Error(
              `post-triple-repair still inconsistent (${tagA}+${tagB}+${tagC}): ${finalReport.inconsistencies
                .map((i) => i.kind)
                .join(', ')}`,
            );
          }
          const rt = boundaryRoundTrips(fix.project);
          if (!rt.ok) {
            throw new Error(
              `triple-repaired project failed boundary round-trip (${rt.reason}) for ${tagA}+${tagB}+${tagC}`,
            );
          }
        },
      ),
      { seed: SEED8, numRuns: 1000 },
    );
  });
});

// Cross-history missing-vertex masking: `checkConsistency` resolves references
// against the merged vertex store of all histories at a time slice, so a feature
// whose own snapshot omits a referenced vertex is not flagged when another
// history defines the same id at the same time. Vertex ids are per-feature: a
// snapshot must carry the vertices it cites.
// Expected: A is reported as MissingVertexReference.

describe('bug hunt #3 / FR-106(a) cross-history missing-vertex masking (seed 36003)', () => {
  it('a feature whose OWN snapshot lacks a referenced vertex IS detected even when another history defines that id', () => {
    // A's ring references mvm-a0, omitted from its own snapshot store.
    const aVerts = [
      createVertex(asVertexId('mvm-a0'), createCoordinate(10, 0)),
      createVertex(asVertexId('mvm-a1'), createCoordinate(20, 0)),
      createVertex(asVertexId('mvm-a2'), createCoordinate(20, 10)),
      createVertex(asVertexId('mvm-a3'), createCoordinate(10, 10)),
    ];
    const aRing = createTerritoryRing(asRingId('mvm-a-r'), aVerts.map((v) => v.id));
    const aLeaf = createLeafFeature(
      asFeatureId('mvm-A'),
      createBasicAttributes('A', 0, 100),
      COLOR,
      createShape([aRing]),
    );
    const aStore = createVertexStore([aVerts[1]!, aVerts[2]!, aVerts[3]!]);

    // B's store defines the same id `mvm-a0` as an unreferenced stray vertex.
    const bVertex = createVertex(asVertexId('mvm-b-v'), createCoordinate(500, 0));
    const strayA0 = createVertex(asVertexId('mvm-a0'), createCoordinate(10, 0));
    const bPoint = createPointFeature(
      asFeatureId('mvm-B'),
      createBasicAttributes('B', 0, 50),
      pointLineColorOf(COLOR),
      bVertex.id,
      { kindLabel: '都市' },
    );
    const bStore = createVertexStore([bVertex, strayA0]);

    const project: DomainProject = {
      histories: [
        {
          featureId: asFeatureId('mvm-A'),
          series: normalizeSeries(
            [
              createAnchorEntry(
                createAnchor(asAnchorId('mvm-A-0'), createAnchorSnapshot([aLeaf], aStore)),
                timePointYear(0),
                null,
              ),
            ],
            CAL,
          ),
        },
        {
          featureId: asFeatureId('mvm-B'),
          series: normalizeSeries(
            [
              createAnchorEntry(
                createAnchor(asAnchorId('mvm-B-0'), createAnchorSnapshot([bPoint], bStore)),
                timePointYear(0),
                null,
              ),
            ],
            CAL,
          ),
        },
      ],
      settings: SETTINGS,
      baseMap: BASEMAP,
      uiSettings: DEFAULT_UI_SETTINGS,
    };

    const report = checkConsistency(project, CAL);
    const flaggedA = report.inconsistencies.some(
      (i) =>
        i.kind === INCONSISTENCY.MissingVertexReference &&
        i.featureIds.includes(asFeatureId('mvm-A')),
    );
    if (!flaggedA) {
      throw new Error(
        `FR-106(a) false-negative: A references mvm-a0 absent from its OWN snapshot, ` +
          `but checkConsistency did not flag it (masked by history B's same-id vertex). ` +
          `report=[${report.inconsistencies.map((i) => `${i.kind}/${i.detail}`).join(', ')}]`,
      );
    }
  });
});

describe('bug hunt #3 / inverse-op on the time axes (seed 36003)', () => {
  it('setEnd(e) then setEnd(null) restores the series (clear is the inverse of set) — END axis', () => {
    fc.assert(
      fc.property(projectArbMixed(), fc.nat(), fc.integer({ min: 1, max: 40 }), (project, hiPick, span) => {
        const n = project.histories.length;
        if (n === 0) return;
        const hi = hiPick % n;
        const history = project.histories[hi]!;
        const entries = history.series.entries;
        // Target the last entry, already open-ended, so no newer anchor bounds the
        // end setEnd sets; clearing it must restore the original exactly.
        const target = entries[entries.length - 1]!;
        if (target.end !== null) return; // only the open-ended case is a clean inverse.
        const startYear = target.start.granularity === 'year'
          ? target.start.year
          : target.start.year; // year field exists on every granularity.
        const newEnd = timePointYear(startYear + span);
        const set = setEnd(history.series, target.anchor.id, newEnd, CAL);
        if (!set.ok) return; // rejected (e.g. endNotAfterStart on a degenerate pick) — skip.
        const cleared = setEnd(set.series, target.anchor.id, null, CAL);
        expect(cleared.ok).toBe(true);
        if (cleared.ok) {
          const restored: DomainProject = {
            ...project,
            histories: project.histories.map((h, i) =>
              i === hi ? { featureId: h.featureId, series: cleared.series } : h,
            ),
          };
          expect(projectsEqual(restored, project)).toBe(true);
          expect(JSON.stringify(serialize(restored))).toBe(JSON.stringify(serialize(project)));
        }
      }),
      { seed: SEED8, numRuns: 600 },
    );
  });

  it('changeStart(y2) then changeStart(y1) restores the series (self-inverse) — START axis', () => {
    fc.assert(
      fc.property(projectArbMixed(), fc.nat(), (project, hiPick) => {
        const n = project.histories.length;
        if (n === 0) return;
        const hi = hiPick % n;
        const history = project.histories[hi]!;
        const entries = history.series.entries;
        // Target the last anchor, so no newer anchor is perturbed on either hop.
        const target = entries[entries.length - 1]!;
        if (target.start.granularity !== 'year') return; // restore-to-year is exact only for a year start.
        if (target.end !== null) return; // an own-end could trip startNotBeforeEnd; keep it clean.
        const y1 = target.start.year;
        // Fresh intermediate year far from existing starts, avoiding dedup-collapse.
        const usedYears = new Set(
          entries
            .map((e) => (e.start.granularity === 'year' ? e.start.year : null))
            .filter((y): y is number => y !== null),
        );
        let y2 = y1 + 1000;
        while (usedYears.has(y2)) y2 += 1;
        const out = changeStart(history.series, target.anchor.id, timePointYear(y2), CAL);
        if (!out.ok) return;
        const back = changeStart(out.series, target.anchor.id, timePointYear(y1), CAL);
        expect(back.ok).toBe(true);
        if (back.ok) {
          const restored: DomainProject = {
            ...project,
            histories: project.histories.map((h, i) =>
              i === hi ? { featureId: h.featureId, series: back.series } : h,
            ),
          };
          expect(projectsEqual(restored, project)).toBe(true);
          expect(JSON.stringify(serialize(restored))).toBe(JSON.stringify(serialize(project)));
        }
      }),
      { seed: SEED8, numRuns: 600 },
    );
  });
});

describe('bug hunt #3 / SIXTH exploration (seed 36004) — corrupt a RELOADED graph + arity-4', () => {
  it('a stateful interleaving of edit / struct→save→load / undo / save→load→corrupt→repair holds every law', () => {
    const allCommands = fc.commands(
      [
        cmdArb().map((c) => new EditStatefulCmd(c)),
        structCmdArb().map((c) => new StructThenSaveLoadStatefulCmd(c)),
        fc.constant(new SaveLoadStatefulCmd()),
        cmdArb().map((c) => new UndoOpStatefulCmd(c)),
        saveLoadCorruptCmdArb,
      ],
      { maxCommands: 30 },
    );
    fc.assert(
      // projectArb2() so STRUCTURAL edits (line/leaf vertex ops) have material to work on.
      fc.property(projectArb2(), allCommands, (initial, cmds) => {
        const base = checkBaseInvariants(initial);
        if (!base.ok) throw new Error(`stateful base invalid: ${base.failed}`);
        const setup = (): { model: ProjectModel; real: ProjectReal } => ({
          model: { historyCount: initial.histories.length },
          real: { project: initial },
        });
        fc.modelRun(setup, cmds);
      }),
      { seed: SEED9, numRuns: 350 },
    );
  });

  it('QUADRUPLE corruption injected together still repairs to a load-ready, round-tripping, HONEST fixpoint', () => {
    fc.assert(
      fc.property(
        projectArbMixed(),
        corruptionArb,
        corruptionArb,
        corruptionArb,
        corruptionArb,
        fc.nat(),
        fc.nat(),
        fc.nat(),
        fc.nat(),
        (project, tagA, tagB, tagC, tagD, pickA, pickB, pickC, pickD) => {
          const injA = corrupt(project, tagA, pickA);
          if (injA === null) return;
          // Non-vacuity: the first corruption alone must be detected.
          if (checkConsistency(injA.project, CAL).ok) {
            throw new Error(`first corruption (${tagA}) alone was NOT detected — invalid precondition`);
          }
          // Stacking B, C, D can overwrite structure an earlier injection relied on,
          // so the combined project need not be inconsistent.
          const injB = corrupt(injA.project, tagB, pickB);
          const afterB = injB === null ? injA.project : injB.project;
          const injC = corrupt(afterB, tagC, pickC);
          const afterC = injC === null ? afterB : injC.project;
          const injD = corrupt(afterC, tagD, pickD);
          const target = injD === null ? afterC : injD.project;

          const fix = repairToFixpoint(target);
          const combo = `${tagA}+${tagB}+${tagC}+${tagD}`;
          if (fix.honestyViolated) {
            throw new Error(`quadruple corruption (${combo}) repair was DISHONEST (resolved while unsafe)`);
          }
          if (!fix.converged) {
            throw new Error(`quadruple corruption (${combo}) did NOT converge (stuck=${fix.stuck})`);
          }
          const finalReport = checkConsistency(fix.project, CAL);
          if (!loadReadyReport(finalReport)) {
            throw new Error(
              `post-quadruple-repair still inconsistent (${combo}): ${finalReport.inconsistencies
                .map((i) => i.kind)
                .join(', ')}`,
            );
          }
          const rt = boundaryRoundTrips(fix.project);
          if (!rt.ok) {
            throw new Error(`quadruple-repaired project failed boundary round-trip (${rt.reason}) for ${combo}`);
          }
        },
      ),
      { seed: SEED9, numRuns: 1000 },
    );
  });

  it('HEAL → EDIT → RE-HEAL: a healed project stays consistent through an edit walk and a SECOND corruption', () => {
    fc.assert(
      fc.property(
        projectArb(),
        corruptionArb,
        fc.nat(),
        fc.array(nonGeometricCmdArb(), { maxLength: 10 }),
        corruptionArb,
        fc.nat(),
        (project, tag1, pick1, editCmds, tag2, pick2) => {
          const inj1 = corrupt(project, tag1, pick1);
          if (inj1 === null) return; // inapplicable — skip.
          const fix1 = repairToFixpoint(inj1.project);
          if (fix1.honestyViolated) {
            throw new Error(`first repair DISHONEST for "${tag1}"`);
          }
          if (!fix1.converged) return; // only continue from a clean heal.
          const healed = fix1.project;
          const healedReport = checkConsistency(healed, CAL);
          if (!loadReadyReport(healedReport)) {
            throw new Error(`post-repair-1 project NOT clean for "${tag1}"`);
          }

          // Geometry-preserving edits to a healed project must not add an inconsistency.
          let edited = healed;
          for (const c of editCmds) {
            edited = applyCmd(edited, c);
            const check = checkAllInvariants(edited);
            if (!check.ok) {
              throw new Error(`invariant "${check.failed}" broke editing a HEALED project after ${JSON.stringify(c)}`);
            }
          }
          const editedReport = checkConsistency(edited, CAL);
          // 期間編集は集約地物と子のどちらか一方の歴史にだけ適用されるため、集約地物が子を持つ年が
          // 無くなり shape-preservation / aggregate-never-exists の行が新規に出ることがある。この
          // 行は「そのまま残す」だけが許可されて読み込みを完了できるため、新規のこの種類の行だけは
          // 許容する（onlyNewKeepRows は aggregate-never-exists の行だけを許容し、他の種類の
          // 新規行や同じ行の水増しは許容しない）。
          const addedByEdit = addedInconsistencies(healedReport.inconsistencies, editedReport.inconsistencies);
          if (!loadReadyReport(editedReport) ||
              (addedByEdit.length > 0 &&
                !onlyNewKeepRows(healedReport.inconsistencies, editedReport.inconsistencies))) {
            throw new Error(
              `editing a HEALED project produced an inconsistency (${tag1}→edit): ${editedReport.inconsistencies
                .map((i) => i.kind)
                .join(', ')}`,
            );
          }
          const rtEdited = boundaryRoundTrips(edited);
          if (!rtEdited.ok) {
            throw new Error(`healed-then-edited project failed boundary round-trip (${rtEdited.reason})`);
          }

          const inj2 = corrupt(edited, tag2, pick2);
          if (inj2 === null) return; // second corruption inapplicable to this edited shape — skip.
          const report2 = checkConsistency(inj2.project, CAL);
          // 編集後に「そのまま残す」行が残っていると、報告全体で見たときにその行だけで検出確認が
          // 通ってしまうため、壊したことで増えた行を対象に確認する。
          if (addedInconsistencies(editedReport.inconsistencies, report2.inconsistencies).length === 0) {
            throw new Error(`second corruption "${tag2}" on a healed-then-edited project was NOT detected`);
          }
          const fix2 = repairToFixpoint(inj2.project);
          if (fix2.honestyViolated) {
            throw new Error(`second repair DISHONEST for "${tag1}→edit→${tag2}"`);
          }
          if (!fix2.converged) {
            throw new Error(`second repair did NOT converge for "${tag1}→edit→${tag2}" (stuck=${fix2.stuck})`);
          }
          const finalReport = checkConsistency(fix2.project, CAL);
          if (!loadReadyReport(finalReport)) {
            throw new Error(
              `post-re-heal project still inconsistent (${tag1}→edit→${tag2}): ${finalReport.inconsistencies
                .map((i) => i.kind)
                .join(', ')}`,
            );
          }
          const rt2 = boundaryRoundTrips(fix2.project);
          if (!rt2.ok) {
            throw new Error(`re-healed project failed boundary round-trip (${rt2.reason}) for "${tag1}→edit→${tag2}"`);
          }
        },
      ),
      { seed: SEED9, numRuns: 900 },
    );
  });
});

describe('bug hunt #4 / bounded-interval + gap round-trip (seed 46001)', () => {
  it('generated bounded-end + gap base satisfies every load invariant (non-null ends + enclaves)', () => {
    fc.assert(
      fc.property(projectArbBounded(), (project) => {
        const check = checkBaseInvariants(project);
        if (!check.ok) throw new Error(`bounded-gap base failed: ${check.failed}`);
        // Non-vacuity: some entry must carry a non-null end, not degrade to all-open.
        const hasBoundedEnd = project.histories.some((hh) =>
          hh.series.entries.some((e) => e.end !== null),
        );
        if (!hasBoundedEnd) {
          throw new Error('bounded-gap generator produced no non-null end (degraded to all-open)');
        }
      }),
      { seed: SEED10, numRuns: 400 },
    );
  });

  it('a bounded end + interior gap survives the ACTUAL JSON+Zod boundary unchanged', () => {
    fc.assert(
      fc.property(projectArbBounded(), (project) => {
        const rt = boundaryRoundTrips(project);
        if (!rt.ok) throw new Error(`bounded-gap base boundary round-trip failed: ${rt.reason}`);
        const manifest = serialize(project);
        let sawBoundedEnd = false;
        for (const hh of manifest.histories) {
          for (const e of hh.entries) {
            if (e.end !== null && e.end !== undefined) sawBoundedEnd = true;
          }
        }
        if (!sawBoundedEnd) throw new Error('serialize dropped every bounded end');
      }),
      { seed: SEED10, numRuns: 400 },
    );
  });

  it('resolveAt is ABSENT inside a non-existence enclave and PRESENT inside a window (選択 over time)', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            count: fc.integer({ min: 2, max: 4 }),
            spans: fc.array(fc.integer({ min: 1, max: 20 }), { minLength: 4, maxLength: 4 }),
            // Force gap ≥ 2 so every interior enclave has an integer midpoint to probe.
            gaps: fc.array(fc.integer({ min: 2, max: 20 }), { minLength: 4, maxLength: 4 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        (specs) => {
          for (let i = 0; i < specs.length; i += 1) {
            const spec = specs[i]!;
            const id = `r${i}`;
            const { feature, vertices } = squareLeaf(id, 1000 + i * 300, 0, 10);
            const { windows, gapMidpoints } = layoutBoundedWindows(spec.count, spec.spans, spec.gaps);
            const history = boundedGapHistory(id, id, [feature], vertices, windows);
            // A gap midpoint must resolve absent, not paint a ghost.
            for (const mid of gapMidpoints) {
              const res = resolveAt(history.series, timePointYear(mid), CAL);
              if (res.kind !== 'absent') {
                throw new Error(`resolveAt PRESENT inside enclave at year ${mid} (should be absent)`);
              }
            }
            for (const w of windows) {
              if (w.end === null) {
                const res = resolveAt(history.series, timePointYear(w.start), CAL);
                if (res.kind !== 'present') {
                  throw new Error(`resolveAt ABSENT inside open window starting ${w.start}`);
                }
              } else if (w.end - w.start >= 1) {
                const within = w.start; // start is inclusive, end exclusive.
                const res = resolveAt(history.series, timePointYear(within), CAL);
                if (res.kind !== 'present') {
                  throw new Error(`resolveAt ABSENT inside window [${w.start},${w.end})`);
                }
              }
            }
          }
        },
      ),
      { seed: SEED10, numRuns: 500 },
    );
  });

  it('all invariants + in-memory round-trip survive an edit sequence over bounded-gap series', () => {
    fc.assert(
      fc.property(
        projectArbBounded(),
        fc.array(cmdArb(), { minLength: 1, maxLength: 24 }),
        (initial, cmds) => {
          let project = initial;
          const base = checkBaseInvariants(project);
          if (!base.ok) throw new Error(`bounded base invalid: ${base.failed}`);
          for (const cmd of cmds) {
            project = applyCmd(project, cmd);
            const check = checkAllInvariants(project);
            if (!check.ok) {
              throw new Error(
                `invariant "${check.failed}" broke after cmd ${JSON.stringify(cmd)} (bounded-gap)`,
              );
            }
            const rt = boundaryRoundTrips(project);
            if (!rt.ok) {
              throw new Error(
                `boundary round-trip broke (${rt.reason}) after ${JSON.stringify(cmd)} (bounded-gap)`,
              );
            }
          }
        },
      ),
      { seed: SEED10, numRuns: 700 },
    );
  });
});
