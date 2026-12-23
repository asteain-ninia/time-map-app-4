// 実際の確定用の束ねを Node から呼び、画面や模擬の命令を通さずに記録を往復させる。
// 間違っていても一貫している形はこの検査では見つけられない: 動かした頂点の書き置きの向きを
// 逆にする、同じ年の書き置きを畳まない、全部の年の削除で書き置きを全部落とす、の3通りは通る。
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parentCreate, parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createHistory, execute, undo, redo, canUndo, canRedo, type Command } from '../domain/command/index';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, withAttributes, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { serialize, manifestToProject, projectsEqual, checkConsistency } from '../domain/persistence/index';
import { addHole, deleteHoleRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { createShape, createTerritoryRing, RING_KIND, withRingVertexIds } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveEditBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from '../ui/consistency-binding';
import { createLiveIntervalBinding } from '../ui/consistency-interval-binding';
import type { DomainRoot } from '../ui/consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from '../ui/delete-feature-command';
import { featuresAt, verticesAt } from '../ui/live-lookup';
import { buildSetEndIntent } from '../ui/property/index';
import { UI_COMMAND_LABEL } from '../ui/shell/command-result';
import { buildVertexDeletePlan } from '../ui/vertex-delete';

const y = timePointYear;
const color = createColorInfo(false, '#101010', '#202020', '#303030');
const kinds = ['add', 'rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole', 'extend', 'group', 'detach', 'deleteFeature'] as const;
type Kind = typeof kinds[number];
type Op = { kind: Kind; target: number; year: number };
const opArb = fc.record({
  kind: fc.constantFrom(...kinds),
  target: fc.nat({ max: 15 }),
  year: fc.constantFrom(1000, 1000, 1000, 1010, 1020, 1030),
});
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
});
type Snapshot = ReturnType<typeof serialize>;
// Serialize makes a copy; clone separately so the test would detect mutation of
// the returned manifest or of the retained pre-edit project, not just compare aliases.
const recorded = (root: DomainRoot): Snapshot => structuredClone(serialize(root));
function equalRecord(root: DomainRoot, expected: Snapshot) {
  expect(serialize(root)).toEqual(expected);
}
function access(root: DomainRoot, step: number) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`q16-${step}-v-${++n}`),
    nextRingId: () => asRingId(`q16-${step}-r-${++n}`),
  };
}

type Prepared = { command: Command<DomainRoot>; preview?: DomainRoot };
function committed(result: ProcessResult<DomainRoot>): Prepared | undefined {
  if (result.status === PROCESS_STATUS.Rejected && result.kind === REJECTION_KIND.Internal) {
    throw new Error(`unexpected internal rejection: ${result.message}`);
  }
  if (result.status !== PROCESS_STATUS.Committed) return undefined;
  return { command: result.command, preview: result.state };
}
function add(root: DomainRoot, step: number, year: number): Prepared | undefined {
  const id = asFeatureId(`q16-face-${step}`);
  // Each add has a private 12-degree cell. No hidden collision resolver or
  // generated random GUID is involved; all generated IDs are step-qualified.
  const x = -150 + (step % 24) * 12;
  const lat = step < 24 ? -50 : -20;
  const ids = access(root, step);
  const vertices = [[x, lat], [x + 8, lat], [x + 8, lat + 8], [x, lat + 8]].map(([lon, phi]) =>
    createVertex(ids.nextVertexId(), createCoordinate(lon!, phi!)));
  const feature = createLeafFeature(id, createBasicAttributes(id, year, year), color,
    createShape([createTerritoryRing(ids.nextRingId(), vertices.map(v => v.id))]));
  return committed(createLiveAddBinding(ids).startProcess(createEditProposal(id, y(year), {
    feature, vertices, sharedCandidateIds: new Map(),
  })));
}

function prepare(root: DomainRoot, op: Op, step: number): Prepared | undefined {
  if (op.kind === 'add') return add(root, step, op.year);
  const choices = featuresAt(root, y(op.year)).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
  const feature = choices[op.target % choices.length];
  if (feature === undefined) return undefined;
  const ids = access(root, step);
  const store = verticesAt(root, y(op.year));
  const ring = feature.shape.rings.find(r => r.kind === RING_KIND.Territory)!;
  const edit = createLiveShapeEditBinding(ids, UI_COMMAND_LABEL.Edit);
  const proposal = (snapshot: Parameters<typeof edit.startProcess>[0]['snapshot']) =>
    createEditProposal(feature.id, y(op.year), snapshot);
  switch (op.kind) {
    case 'rename': {
      const attrs = { ...feature.attributes, name: `q16-name-${step}` };
      return committed(createLiveEditBinding(ids, UI_COMMAND_LABEL.Edit).startProcess(proposal({
        feature: withAttributes(feature, attrs), vertices: [],
      })));
    }
    case 'move': {
      const from = ring.vertexIds[0]!;
      const c = store.byId.get(from)!.coordinate;
      const next = createVertex(ids.nextVertexId(), createCoordinate(c.lon + 0.01, c.lat + 0.01));
      return committed(edit.startProcess(proposal({
        feature, vertices: [next], movedVertexRenames: new Map([[from, next.id]]),
      })));
    }
    case 'insert': {
      const [start, end] = ring.vertexIds;
      const a = store.byId.get(start!)!.coordinate;
      const b = store.byId.get(end!)!.coordinate;
      const mid = createVertex(ids.nextVertexId(), createCoordinate((a.lon + b.lon) / 2, (a.lat + b.lat) / 2));
      const nextRing = withRingVertexIds(ring, [start!, mid.id, ...ring.vertexIds.slice(1)]);
      return committed(edit.startProcess(proposal({
        feature: withLeafShape(feature, createShape(feature.shape.rings.map(r => r.id === ring.id ? nextRing : r))),
        vertices: [mid], edgeInsert: { startVertexId: start!, endVertexId: end!, vertexId: mid.id },
      })));
    }
    case 'deleteVertex': {
      if (ring.vertexIds.length <= 4) return undefined;
      const plan = buildVertexDeletePlan({ getRoot: () => root, getTime: () => y(op.year) },
        { ownerFeatureId: feature.id, vertexIds: new Set([ring.vertexIds[1]!]) });
      return plan?.kind === 'survive'
        ? committed(createVertexDeleteBinding(ids).startProcess(proposal(plan.snapshot))) : undefined;
    }
    case 'hole': {
      if (feature.shape.rings.some(r => r.kind === RING_KIND.Hole)) return undefined;
      const coordinates = ring.vertexIds.map(id => store.byId.get(id)!.coordinate);
      const x = Math.min(...coordinates.map(c => c.lon)) + 2;
      const lat = Math.min(...coordinates.map(c => c.lat)) + 2;
      const hole = addHole(feature, [[x, lat], [x + 2, lat], [x + 2, lat + 2], [x, lat + 2]]
        .map(([lon, phi]) => createCoordinate(lon!, phi!)), store, ids);
      return hole.status === RING_COMMAND_STATUS.Ok
        ? committed(edit.startProcess(proposal(snapshotForLeaf(hole.feature, hole.vertices)))) : undefined;
    }
    case 'deleteHole': {
      const hole = feature.shape.rings.find(r => r.kind === RING_KIND.Hole);
      if (hole === undefined) return undefined;
      const result = deleteHoleRing(feature, hole.id, store);
      return result.kind === RING_DELETE_OUTCOME.FeatureSurvives
        ? committed(edit.startProcess(proposal(snapshotForLeaf(result.feature, [])))) : undefined;
    }
    case 'extend': {
      const history = root.histories.find(h => h.featureId === feature.id)!;
      const last = history.series.entries.at(-1)!;
      const result = createLiveIntervalBinding(ids).start(buildSetEndIntent(feature.id, last.anchor.id, y(1040 + step)));
      return result.ok ? committed(result.result) : undefined;
    }
    case 'group':
    case 'detach': {
      const other = choices.find(f => f.id !== feature.id && f.parentId === undefined);
      if (op.kind === 'group' && (other === undefined || feature.parentId !== undefined)) return undefined;
      if (op.kind === 'detach' && feature.parentId === undefined) return undefined;
      const planned = buildAffiliationProposalForTargets(
        featuresAt(root, y(op.year)),
        op.kind === 'group' ? [feature.id, other!.id] : [feature.id],
        op.kind === 'group' ? parentCreate({ name: `q16-group-${step}` }, parentNone) : parentNone,
        { idState: createIdGeneratorState(step, 0), now: () => step, vertexStore: store },
      );
      if (planned.status !== 'proposal') return undefined;
      return committed(createLiveAffiliationBinding(ids).startProcess(toAffiliationEditProposal(planned.proposal, y(op.year))));
    }
    case 'deleteFeature': {
      const result = tryCreateDeleteFeatureCommandForRoot(root, feature.id);
      if (result.kind === 'refused') throw new Error(`delete command unexpectedly refused: ${result.message}`);
      return result.kind === 'ready' ? { command: result.command } : undefined;
    }
  }
}

function checkZip(root: DomainRoot, expected: Snapshot) {
  const baseMapImage = new Uint8Array([1, 2, 3, 255]);
  const bytes = buildTmap({ manifest: serialize(root), baseMapImage });
  const loaded = loadTmapBytes('/property.gimoza', bytes);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error('read rejected');
  expect(loaded.baseMapImage).toEqual(baseMapImage);
  const reopened = manifestToProject(loaded.manifest);
  equalRecord(reopened, expected);
  expect(projectsEqual(root, reopened)).toBe(true);
  expect(checkConsistency(reopened, getCalendar('gregorian')).inconsistencies).toEqual([]);
}

// fast-check shrinks values and arrays first. Then remove individual operations
// until none can be removed while keeping a failure at the same assertion site.
// This is deletion-minimal, not a claim that all possible shorter sequences
// or parameter choices have been enumerated.
function deletionMinimal<T>(items: readonly T[], fails: (candidate: readonly T[]) => boolean): T[] {
  let current = [...items];
  for (let i = 0; i < current.length;) {
    const candidate = current.filter((_, index) => index !== i);
    if (fails(candidate)) {
      current = candidate;
      i = 0;
    } else {
      i++;
    }
  }
  return current;
}

function checkSequence(ops: readonly Op[]): Set<Kind> {
  // Two initial recorded faces, then one single-entry history for each
  // accepted nontrivial command. These initial additions are not in the history.
  let initial = empty();
  for (const step of [0, 1]) {
    const added = add(initial, step, 1000);
    if (added === undefined) throw new Error('initial face rejected');
    initial = added.command.execute(initial).state;
  }
  let history = createHistory(initial, ops.length + 1);
  const snapshots = [recorded(initial)];
  const accepted = new Set<Kind>();
  for (const [i, op] of ops.entries()) {
    const before = history.state;
    const beforeRecord = recorded(before);
    const result = prepare(before, op, i + 2);
    equalRecord(before, beforeRecord);
    if (result === undefined) continue;
    const next = execute(history, result.command).history;
    if (result.preview !== undefined) equalRecord(next.state, recorded(result.preview));
    // No-op proposals are not real editing coverage.
    if (JSON.stringify(serialize(next.state)) === JSON.stringify(beforeRecord)) continue;
    history = next;
    accepted.add(op.kind);
    snapshots.push(recorded(history.state));
    equalRecord(before, beforeRecord);
    expect(history.undoStack).toHaveLength(snapshots.length - 1);
  }
  const final = snapshots.at(-1)!;
  checkZip(history.state, final);
  for (let i = snapshots.length - 2; i >= 0; i--) {
    expect(canUndo(history)).toBe(true);
    history = undo(history).history;
    equalRecord(history.state, snapshots[i]!);
  }
  expect(canUndo(history)).toBe(false);
  equalRecord(initial, snapshots[0]!);
  checkZip(history.state, snapshots[0]!);
  for (const snapshot of snapshots.slice(1)) {
    expect(canRedo(history)).toBe(true);
    history = redo(history).history;
    equalRecord(history.state, snapshot);
  }
  expect(canRedo(history)).toBe(false);
  checkZip(history.state, final);
  equalRecord(initial, snapshots[0]!);
  return accepted;
}

describe('混在する確定の命令を全取り消し・全やり直し・ZIP往復', () => {
  it('不要な操作を1つも外せない列まで縮める', () => {
    const fails = (ops: readonly string[]) => ops.includes('insert') && ops.includes('deleteVertex');
    const minimal = deletionMinimal(['rename', 'insert', 'move', 'deleteVertex', 'rename'], fails);
    expect(minimal).toEqual(['insert', 'deleteVertex']);
    expect(fails(minimal)).toBe(true);
    expect(minimal.every((_, i) => !fails(minimal.filter((_, j) => i !== j)))).toBe(true);
  });
  it('どの種類も実際に記録を動かす', () => {
    const ops: Op[] = kinds.map(kind => ({ kind, target: 0, year: 1000 }));
    expect([...checkSequence(ops)].sort()).toEqual([...kinds].sort());
  });
  it.each([464, 465, 17316])('種 %i の操作列（失敗時は fast-check が縮めた操作列と path を表示）', seed => {
    const coverage = new Set<Kind>();
    const property = fc.property(fc.array(opArb, { minLength: 0, maxLength: 30 }), ops => {
      for (const kind of checkSequence(ops)) coverage.add(kind);
    });
    const parameters = { seed, numRuns: 180, verbose: true };
    const run = fc.check(property, parameters);
    if (run.failed && run.counterexample !== null) {
      // The fixed seed/path reproduces fast-check's first minimized failure.
      // Extra deletion pass uses the same assertion site to avoid switching
      // to a different unrelated failure during simplification.
      const [original] = run.counterexample;
      const failureAt = (ops: readonly Op[]) => {
        try {
          checkSequence(ops);
          return undefined;
        } catch (error) {
          return error instanceof Error ? error.stack?.split('\n').slice(1, 5).join('\n') : String(error);
        }
      };
      const site = failureAt(original);
      const minimal = deletionMinimal(original, candidate => site !== undefined && failureAt(candidate) === site);
      console.error('fast-check', { seed: run.seed, path: run.counterexamplePath, shrinks: run.numShrinks });
      console.error('最小操作列（1操作ずつ削除して確認）', JSON.stringify(minimal));
      fc.assert(property, { ...parameters, path: run.counterexamplePath ?? '' });
      throw new Error('First failure did not reproduce');
    }
    expect(run.failed).toBe(false);
    expect([...coverage].sort()).toEqual([...kinds].sort());
  }, 120000);
});
