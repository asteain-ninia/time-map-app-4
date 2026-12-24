// 実際の確定用の束ねを Node から呼び、画面や模擬の命令を通さずに記録を往復させる。
// 間違っていても一貫している形はこの検査では見つけられない: 動かした頂点の書き置きの向きを
// 逆にする、同じ年の書き置きを畳まない、全部の年の削除で書き置きを全部落とす、の3通りは通る。
// 第53キューでは、常駐の履歴と、確定ごとに ZIP を開き直す記録を並べて走らせる。
// 実際に記録を変える 20〜40 回を数え、対象の無い操作・取り消せる無変更は別の空いた区画の追加へ置き換える。
// 画面でファイルを開き直しても取り消し履歴が保たれる、とは検査していない。常駐の履歴だけを全て往復させる。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { parentCreate, parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createHistory, execute, undo, redo, canUndo, canRedo, type Command } from '../domain/command/index';
import { createEditProposal, PROCESS_STATUS, REJECTION_KIND, type ProcessResult, type Resolution } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, withAttributes, withLeafShape, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { serialize, manifestToProject, projectsEqual, checkConsistency } from '../domain/persistence/index';
import { addHole, deleteHoleRing, RING_COMMAND_STATUS, RING_DELETE_OUTCOME } from '../domain/ring-edit/commands';
import { snapshotForLeaf } from '../domain/ring-edit/confirm';
import { createShape, createTerritoryRing, RING_KIND, withRingVertexIds } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { createOpenKnifeLine } from '../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoice, INHERITANCE_SIDE, toEditProposal as toSplitEditProposal } from '../domain/knife/proposal';
import { executeSplit } from '../domain/knife/split-geometry';
import { DRILL_STATUS, drillRegion } from '../domain/drill/drill';
import { toEditProposal as toDrillEditProposal } from '../domain/drill/proposal';
import { buildMergeProposal, MERGE_STATUS, propertyNew, toMergeEditProposal } from '../domain/merge/index';
import { createVertexReuseCheck, createMergeVertexReuseCheck } from '../domain/vertex-reuse';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import { createLiveAddBinding, createLiveAffiliationBinding, createLiveDrillBinding, createLiveEditBinding, createLiveKnifeBinding, createLiveMergeBinding, createLiveShapeEditBinding, createVertexDeleteBinding } from '../ui/consistency-binding';
import { createLiveIntervalBinding } from '../ui/consistency-interval-binding';
import type { DomainRoot } from '../ui/consistency-context';
import { tryCreateDeleteFeatureCommandForRoot } from '../ui/delete-feature-command';
import { featuresAt, verticesAt } from '../ui/live-lookup';
import { buildSetEndIntent } from '../ui/property/index';
import { UI_COMMAND_LABEL } from '../ui/shell/command-result';
import { buildVertexDeletePlan } from '../ui/vertex-delete';
import { applyToEnd } from './apply-to-end';

const y = timePointYear;
const color = createColorInfo(false, '#101010', '#202020', '#303030');
const kinds = ['add', 'rename', 'move', 'insert', 'deleteVertex', 'hole', 'deleteHole', 'extend', 'group', 'detach', 'deleteFeature'] as const;
const longKinds = [...kinds, 'split', 'drill', 'merge'] as const;
type Kind = typeof longKinds[number];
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
    nextFeatureId: () => asFeatureId(`q16-${step}-f-${++n}`),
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

/** 競合を画面と同じ束ねで明示的に解く。取り消された/断られた操作は確定数に入れない。 */
function settle(result: ProcessResult<DomainRoot>, resolve: (decisions: readonly Resolution[]) => ProcessResult<DomainRoot>, edited: readonly FeatureId[], keepEdited: boolean): Prepared | undefined {
  for (let i = 0; result.status === PROCESS_STATUS.ConflictsPending && i < 8; i++) {
    result = resolve(result.conflicts.map(c => {
      const aWins = edited.includes(c.a.featureId) === keepEdited;
      return { conflictId: c.id, priorityFeatureId: aWins ? c.a.featureId : c.b.featureId, adjustFeatureId: aWins ? c.b.featureId : c.a.featureId };
    }));
  }
  return committed(result);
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
    case 'split':
    case 'drill': {
      const coords = referencedVertexIds(feature).map(id => store.byId.get(id)!.coordinate);
      const west = Math.min(...coords.map(c => c.lon)), east = Math.max(...coords.map(c => c.lon));
      const south = Math.min(...coords.map(c => c.lat)), north = Math.max(...coords.map(c => c.lat));
      if (west >= east || south >= north) return undefined;
      const at = y(op.year);
      const cal = getCalendar(root.settings.calendarId);
      const reusable = createVertexReuseCheck(root.histories, at, cal, root.snapMarks);
      const properties = { attributes: createBasicAttributes(`${op.kind}-${step}`, op.year, op.year), color };
      if (op.kind === 'split') {
        const x = west + (east - west) / 2, phi = south + (north - south) / 2;
        const line = createOpenKnifeLine(step % 2 === 0
          ? [createCoordinate(x, south - 1), createCoordinate(x, north + 1)]
          : [createCoordinate(west - 1, phi), createCoordinate(east + 1, phi)]);
        const divided = executeSplit(feature, store, line);
        if (divided === undefined) return undefined;
        const split = assembleSplitProposal({ target: feature, store: store.byId, result: divided,
          choice: createInheritanceChoice(INHERITANCE_SIDE.A), nonInherited: properties, ids, reusable });
        const planned = toSplitEditProposal(split, at);
        const binding = createLiveKnifeBinding(ids);
        return settle(binding.startProcess(planned), applyToEnd(binding, planned), split.newFeatures.map(f => f.id), step % 2 === 0);
      }
      const x = (west + east) / 2, phi = (south + north) / 2;
      const r = Math.min(east - west, north - south) * 0.15;
      const region = [[x-r, phi-r], [x+r, phi-r], [x+r, phi+r], [x-r, phi+r]]
        .map(([lon, lat]) => createCoordinate(lon!, lat!));
      const drilled = drillRegion({ target: feature, store, region, editBaseTime: at, newProperties: properties, ids, reusable });
      if (drilled.status !== DRILL_STATUS.Drilled) return undefined;
      const planned = toDrillEditProposal(drilled.proposal, drilled.anchorTime);
      const binding = createLiveDrillBinding(ids);
      return settle(binding.startProcess(planned), applyToEnd(binding, planned), [drilled.newFeatureId], step % 2 === 0);
    }
    case 'merge': {
      const mine = new Set(referencedVertexIds(feature));
      const others = choices.filter(f => f.id !== feature.id);
      const neighbors = others.filter(f => referencedVertexIds(f).some(id => mine.has(id)));
      const other = (neighbors.length > 0 ? neighbors : others)[0];
      if (other === undefined) return undefined;
      const at = y(op.year);
      const merged = buildMergeProposal({ features: featuresAt(root, at), vertices: store,
        targetIds: [feature.id, other.id], parentDecision: parentNone,
        propertyDecision: propertyNew({ attributes: createBasicAttributes(`merge-${step}`, op.year, op.year), color }), ids,
        reusable: createMergeVertexReuseCheck(root.histories, at, getCalendar(root.settings.calendarId)) });
      if (merged.status !== MERGE_STATUS.Proposal) return undefined;
      const planned = toMergeEditProposal(merged.proposal, at);
      const binding = createLiveMergeBinding(ids);
      return settle(binding.startProcess(planned), applyToEnd(binding, planned), [merged.proposal.resultFeatureId], step % 2 === 0);
    }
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

function checkZip(root: DomainRoot, expected: Snapshot, everyCommit = false) {
  if (everyCommit) {
    expect(checkBeforeSave(root, getCalendar(root.settings.calendarId))).toEqual([]);
    expect(checkConsistency(root, getCalendar(root.settings.calendarId)).inconsistencies).toEqual([]);
  }
  const baseMapImage = new Uint8Array([1, 2, 3, 255]);
  const bytes = buildTmap({ manifest: serialize(root), baseMapImage });
  const loaded = loadTmapBytes('/property.gimoza', bytes);
  expect(loaded.ok, loaded.ok ? undefined : JSON.stringify(loaded)).toBe(true);
  if (!loaded.ok) throw new Error('read rejected');
  expect(loaded.baseMapImage).toEqual(baseMapImage);
  const reopened = manifestToProject(loaded.manifest);
  equalRecord(reopened, expected);
  if (everyCommit) {
    expect(reopened).not.toBe(root);
    expect(loaded.manifest).toEqual(expected);
    expect(reopened.settings).toEqual(root.settings);
    expect(reopened.baseMap).toEqual(root.baseMap);
    expect(reopened.uiSettings).toEqual(root.uiSettings);
  }
  expect(projectsEqual(root, reopened)).toBe(true);
  expect(checkConsistency(reopened, getCalendar('gregorian')).inconsistencies).toEqual([]);
  return reopened;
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

type LongStats = { accepted: number; fallback: number; kinds: Set<Kind>; years: Set<number>; byKind: Map<Kind, number> };

/** 直前のZIPを開いた別の根でも、同じ操作と確定可否を確かめる。
 * 常駐側だけに履歴を保つので、画面でファイルを開き直すとUndoが消える話とは区別する。 */
function fromReopened(root: DomainRoot, op: Op, step: number, expectedKind: Kind, expectedRecord: Snapshot): DomainRoot {
  const before = recorded(root);
  const chosen = prepare(root, op, step);
  let next = chosen?.command.execute(root).state;
  if (next !== undefined && chosen?.preview !== undefined) equalRecord(next, recorded(chosen.preview));
  let kind = op.kind;
  if (next === undefined || JSON.stringify(serialize(next)) === JSON.stringify(before)) {
    kind = 'add';
    const fallback = add(root, step, op.year);
    if (fallback === undefined) throw new Error('reopened fallback rejected');
    next = fallback.command.execute(root).state;
    if (fallback.preview !== undefined) equalRecord(next, recorded(fallback.preview));
  }
  equalRecord(root, before);
  expect(kind).toBe(expectedKind);
  equalRecord(next, expectedRecord);
  return checkZip(next, expectedRecord, true);
}
function checkSequence(ops: readonly Op[], long?: LongStats): Set<Kind> {
  // Two initial recorded faces, then one single-entry history for each
  // accepted nontrivial command. These initial additions are not in the history.
  let initial = empty();
  if (long !== undefined) initial = { ...initial, settings: { ...initial.settings, gridSpacingDeg: 15, snapDistancePx: 41 },
    uiSettings: { project: {
      projectName: '操作列', projectDescription: '保存のたびの照合', equatorLengthKm: 40000, flattening: 0.0034,
      timelineMinYear: 900, timelineMaxYear: 1200, gridVisible: true, gridSpacingDeg: 15, gridColor: '#abcdef',
      gridOpacity: 0.5, baseMapId: '@preset/equirectangular-world', areaLabelOccupancyThreshold: 0.3,
      newAreaAutoColorDefault: false, defaultPaletteTheme: 'default', customPalette: ['#446688'], zoomMin: 1, zoomMax: 50,
    } } };
  for (const step of [0, 1]) {
    const added = add(initial, step, 1000);
    if (added === undefined) throw new Error('initial face rejected');
    initial = added.command.execute(initial).state;
  }
  let history = createHistory(initial, ops.length + 1);
  const snapshots = [recorded(initial)];
  const accepted = new Set<Kind>();
  let reopened = long === undefined ? undefined : checkZip(initial, snapshots[0]!, true);
  for (const [i, op] of ops.entries()) {
    const before = history.state;
    const beforeRecord = recorded(before);
    let result = prepare(before, op, i + 2);
    equalRecord(before, beforeRecord);
    let next = result === undefined ? undefined : execute(history, result.command).history;
    if (next !== undefined && result?.preview !== undefined) equalRecord(next.state, recorded(result.preview));
    let kind = op.kind;
    // No-op proposals are not real editing coverage. Long sequences fill the
    // unaccepted slot from its own unused cell, keeping exactly 20–40 commits.
    if (next === undefined || JSON.stringify(serialize(next.state)) === JSON.stringify(beforeRecord)) {
      if (long === undefined) continue;
      long.fallback++;
      kind = 'add';
      result = add(before, i + 2, op.year);
      if (result === undefined) throw new Error('long-sequence fallback add rejected');
      next = execute(history, result.command).history;
      if (result.preview !== undefined) equalRecord(next.state, recorded(result.preview));
      expect(serialize(next.state)).not.toEqual(beforeRecord);
    }
    history = next;
    accepted.add(kind);
    snapshots.push(recorded(history.state));
    if (long !== undefined) {
      long.accepted++;
      long.kinds.add(kind);
      long.years.add(op.year);
      long.byKind.set(kind, (long.byKind.get(kind) ?? 0) + 1);
      // 次の操作はこの戻り値（前の確定を保存・開き直した根）から行う。
      reopened = fromReopened(reopened!, op, i + 2, kind, snapshots.at(-1)!);
    }
    equalRecord(before, beforeRecord);
    expect(history.undoStack).toHaveLength(snapshots.length - 1);
  }
  const final = snapshots.at(-1)!;
  checkZip(history.state, final, long !== undefined);
  for (let i = snapshots.length - 2; i >= 0; i--) {
    expect(canUndo(history)).toBe(true);
    history = undo(history).history;
    equalRecord(history.state, snapshots[i]!);
  }
  expect(canUndo(history)).toBe(false);
  equalRecord(initial, snapshots[0]!);
  checkZip(history.state, snapshots[0]!, long !== undefined);
  for (const snapshot of snapshots.slice(1)) {
    expect(canRedo(history)).toBe(true);
    history = redo(history).history;
    equalRecord(history.state, snapshot);
  }
  expect(canRedo(history)).toBe(false);
  checkZip(history.state, final, long !== undefined);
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


describe('第53キュー：20〜40回の確定ごとに保存・開き直す', () => {
  const stats = (): LongStats => ({ accepted: 0, fallback: 0, kinds: new Set(), years: new Set(), byKind: new Map() });
  const longArb = fc.record({ kind: fc.constantFrom(...longKinds), target: fc.nat({ max: 15 }), year: fc.constantFrom(1000, 1010, 1020, 1030) });
  it('追加・分割・穴あけ・結合などの確定を年を動かしながら重ねる', () => {
    const operations: Op[] = [
      { kind: 'split', target: 0, year: 1000 },
      { kind: 'drill', target: 1, year: 1010 },
      { kind: 'merge', target: 0, year: 1020 },
      ...kinds.map(kind => ({ kind, target: 0, year: 1000 })),
      ...kinds.slice(0, 8).map(kind => ({ kind, target: 1, year: 1030 })),
    ];
    const count = stats();
    checkSequence(operations, count);
    expect(count.accepted).toBe(operations.length);
    expect(count.years.size).toBeGreaterThan(1);
    for (const kind of ['add', 'split', 'drill', 'merge', 'group', 'extend', 'move', 'deleteVertex', 'deleteFeature'] as const) expect(count.kinds.has(kind), kind).toBe(true);
  });
  it.each([53001, 53002])('種 %i の長い列をすべて保存・復元する', seed => {
    const totals = stats();
    let minSteps = Infinity, maxSteps = 0;
    const property = fc.property(fc.array(longArb, { minLength: 20, maxLength: 40 }), ops => {
      const count = stats();
      checkSequence(ops, count);
      expect(count.accepted).toBe(ops.length);
      expect(count.years.size).toBeGreaterThan(1);
      minSteps = Math.min(minSteps, count.accepted);
      maxSteps = Math.max(maxSteps, count.accepted);
      totals.accepted += count.accepted;
      totals.fallback += count.fallback;
      for (const kind of count.kinds) totals.kinds.add(kind);
      for (const [kind, n] of count.byKind) totals.byKind.set(kind, (totals.byKind.get(kind) ?? 0) + n);
      for (const year of count.years) totals.years.add(year);
    });
    const params = { seed, numRuns: 80, verbose: true };
    const run = fc.check(property, params);
    if (run.failed && run.counterexample !== null) {
      const [original] = run.counterexample;
      const failureAt = (ops: readonly Op[]) => {
        try { checkSequence(ops, stats()); return undefined; }
        catch (error) { return error instanceof Error ? error.stack?.split('\n').slice(1, 5).join('\n') : String(error); }
      };
      const site = failureAt(original);
      const minimal = deletionMinimal(original, candidate => site !== undefined && failureAt(candidate) === site);
      console.error('fast-check', { seed, path: run.counterexamplePath, shrinks: run.numShrinks });
      console.error('最小操作列（1操作ずつ削除して確認）', JSON.stringify(minimal));
      fc.assert(property, { ...params, path: run.counterexamplePath ?? '' });
      throw new Error('first failure did not reproduce');
    }
    expect(run.failed).toBe(false);
    expect([...totals.kinds].sort()).toEqual([...longKinds].sort());
    expect(totals.years.size).toBe(4);
    console.log(JSON.stringify({ seed, accepted: totals.accepted, fallback: totals.fallback, minSteps, maxSteps, kinds: Object.fromEntries([...totals.byKind].sort()) }));
  }, 120000);
});
