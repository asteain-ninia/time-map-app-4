// U44 — live consistency binding tests: the add binding runs the REAL U13
// pipeline over the live domain root (commit on no conflict, ConflictsPending on
// terminal overlap), reads the root at process-start, and the committed command
// swaps state. This closes the namespace-vs-default gap the prior type骨格 left:
// it asserts applyProposal / detectSpatial / makeCommand actually execute.

import { describe, expect, it, vi } from 'vitest';

import {
  createLiveAddBinding,
  createLiveKnifeBinding,
  createLiveDrillBinding,
  createLiveEditBinding,
  createLiveShapeEditBinding,
  createLiveMergeBinding,
  setConsistencyProcessGate,
  rejectionOfThrow,
} from './consistency-binding';
import {
  createLiveIntervalBinding,
  intervalEffectTime,
  anchorIntervalUndoLabelTime,
  previewAnchorIntervalForRoot,
} from './consistency-interval-binding';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import type { DomainRoot } from './consistency-context';
import { createUndoFrameLabels, soleTouchedFeatureName } from './state/undo-frame-label';
import { createHistory, execute, redo, undo } from '../domain/command/index';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { APP_STRINGS } from './shell/strings';
import {
  createEditProposal,
  PROCESS_STATUS,
  type ProcessResult,
  REJECTION_KIND,
} from '../domain/consistency/index';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import { deriveAnchorId } from '../domain/anchor-id';
import { featuresAt, featureByIdAt, verticesAt } from './live-lookup';
import { sharedVertexIdsOf } from './map/shared-vertex-derivation';
import { checkConsistency } from '../domain/persistence/consistency';
import { isCompositeCommand } from '../domain/command/index';
import type { TimePoint } from '../domain/time/time-point';
import {
  buildChangeStartIntent,
  buildSetEndIntent,
  buildDeleteAnchorIntent,
  type AnchorIntervalEditIntent,
} from './property/index';
import type { SplitEditProposal } from '../domain/knife/index';
import type { DrillEditProposal } from '../domain/drill/index';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createLeafFeature, createLineFeature, referencedVertexIds, type LeafFeature, type LineFeature } from '../domain/feature';
import { resolveAt } from '../domain/anchor-series';
import { getCalendar } from '../domain/time/calendar';
import { createShape, createTerritoryRing, createHoleRing } from '../domain/ring';
import { createVertex, type Vertex } from '../domain/vertex';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { AddSnapshot } from '../domain/add/index';
import type { UiSettings } from '../domain/persistence/index';
import { DEFAULT_PROJECT_SETTINGS } from './state/settings';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { buildSnapshot, type FeatureSnapshot } from '../domain/editing/edit-flow';
import { moveVertexSet, planAggregateMove } from '../domain/editing/move';
import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createAggregateFeature } from '../domain/feature';
import { asAnchorId, type AnchorId, type FeatureId } from '../domain/ids';
import { createVertexStore, withVertexCoordinate } from '../domain/vertex';
import { RING_BREAK_PHRASE_TEXT, RING_HIERARCHY_GATE_STRINGS } from './strings';
import { editRejectionMessage, ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { formatTimePoint } from './timeline/time-display';
import { applyToEnd } from '../test-support/apply-to-end';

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
  };
}

/** A unit square leaf at the given lon/lat offset. */
function squareLeaf(
  idRaw: string,
  vPrefix: string,
  ox: number,
  oy: number,
  name = idRaw,
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [0, 0],
    [2, 0],
    [2, 2],
    [0, 2],
  ];
  const vertices = corners.map((c, i) =>
    createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]! + ox, lat: c[1]! + oy }),
  );
  const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(idRaw),
    createBasicAttributes(name, 0, 0),
    color,
    createShape([ring]),
  );
  return { feature, vertices };
}

function addSnapshot(feature: LeafFeature, vertices: Vertex[]): AddSnapshot {
  return { feature, vertices, sharedCandidateIds: new Map() };
}

// REGRESSION (bughunt2): conflictState (U35 modal) was never cleared on LOAD / NEW.
// App holds the paused-conflict modal in React state (setConflictState) set ONLY in
// onAddConflicts/onKnifeConflicts and cleared ONLY in onConflictCommitted/onConflictCancel.
// A LOAD / NEW / drag-drop swaps the domain wholesale through the store
// (reflectLoadedProject, which LOAD and NEW both use), re-rooting App's history via the
// store.subscribe bridge — but that bridge did NOT clear conflictState. So a modal
// left open over the OLD project survived the load, still bound to the OLD proposal +
// OLD root; a 確定/取消 then replayed a foreign baseline (mismatched feature/vertex ids)
// into recordCommit / reArmActiveTool — state corruption or a throw. The fix clears
// conflictState in the SAME subscribe branch that detects the swap (教訓 5.2 全経路で破棄).
//
// This drives App's bridge assembled EXACTLY as App.tsx installs it (mirroring the
// "tool switch mid-drag" regression test's approach): the SAME createSessionStore, the
// SAME lastCommittedDomainRef compare, the SAME createHistory re-root, and the SAME
// setConflictState(null) that App.tsx now performs — over a REAL reflectLoadedProject load.
describe('conflict modal is dismissed on an external whole-state swap (bughunt2 教訓5.2)', () => {
  it('a LOAD (reflectLoadedProject) clears a paused-conflict modal AND re-roots the history', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useEffect, useRef, useState } = await import('react');
    const { createSessionStore } = await import('./state/store');
    const { createHistory } = await import('../domain/command/history');

    // A real project A (seeded leaf) and a DIFFERENT real project B to load.
    const a = squareLeaf('f-a', 'va', 0, 0);
    const projectA: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: a.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    const b = squareLeaf('f-b', 'vb', 50, 50);
    const projectB: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: b.feature.id,
      anchorTime: timePointYear(2000),
      snapshot: addSnapshot(b.feature, b.vertices),
    });

    const store = createSessionStore<DomainRoot>({ initialDomain: projectA });

    // The harness reproduces App's conflict-state holder + its load/new subscribe
    // bridge VERBATIM (App.tsx: const [conflictState] = useState; the store.subscribe
    // that re-roots history on s.domain !== lastCommittedDomainRef.current and now
    // also calls setConflictState(null)).
    const { result } = renderHook(() => {
      const [conflictState, setConflictState] = useState<{ tag: string } | null>(null);
      const lastCommittedDomainRef = useRef<DomainRoot>(store.getState().domain);
      const historyRef = useRef(createHistory(store.getState().domain));
      useEffect(() => {
        return store.subscribe((s) => {
          if (s.domain === lastCommittedDomainRef.current) return;
          lastCommittedDomainRef.current = s.domain;
          historyRef.current = createHistory(s.domain);
          // THE FIX under test (教訓 5.2): the swap dismisses any paused modal.
          setConflictState(null);
        });
      }, []);
      return { conflictState, setConflictState, historyRef };
    });

    // 1) A confirmation pauses on conflicts → the modal is open (state non-null),
    //    bound to project A's proposal.
    act(() => {
      result.current.setConflictState({ tag: 'paused-on-A' });
    });
    expect(result.current.conflictState).not.toBeNull();
    const historyBefore = result.current.historyRef.current;

    // 2) The user loads a DIFFERENT project while the modal is still open.
    act(() => {
      store.getState().reflectLoadedProject(projectB, {});
    });

    // THE proof: the load atomically dismissed the stale modal (no 確定/取消 can now
    // replay a foreign baseline) AND re-rooted the history to the new project.
    expect(result.current.conflictState).toBeNull();
    expect(store.getState().domain).toBe(projectB);
    expect(result.current.historyRef.current).not.toBe(historyBefore);
    expect(result.current.historyRef.current.state).toBe(projectB);
  });
});

describe('createLiveAddBinding', () => {
  it('commits a non-overlapping add and the command swaps state', () => {
    let root = emptyProject();
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('vx'),
      nextRingId: () => asRingId('rx'),
    });

    const { feature, vertices } = squareLeaf('f-1', 'v1', 0, 0);
    const proposal = createEditProposal(feature.id, timePointYear(1000), addSnapshot(feature, vertices));

    const result = binding.startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(result.state.histories).toHaveLength(1);
    // The single composite command replays to the committed state.
    const outcome = result.command.execute(root);
    expect(outcome.state.histories).toHaveLength(1);
    // Simulate the store write so a subsequent add sees the live root.
    root = result.state;

    // A second non-overlapping add also commits and accumulates.
    const b = squareLeaf('f-2', 'v2', 10, 10);
    const r2 = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    expect(r2.status).toBe(PROCESS_STATUS.Committed);
    if (r2.status === PROCESS_STATUS.Committed) {
      expect(r2.state.histories).toHaveLength(2);
      // B387: 先に作った地物の記録は変わらない。確定・取り消し・やり直しで同じ対象だけを数える。
      const added = r2.command.execute(root);
      const undone = r2.command.undo(added.state);
      const redone = r2.command.redo(undone.state);
      expect(added.result.created).toEqual(new Set([b.feature.id]));
      expect(undone.result.deleted).toEqual(new Set([b.feature.id]));
      expect(redone.result.created).toEqual(new Set([b.feature.id]));
      for (const outcome of [added, undone, redone]) {
        expect(outcome.result.survived).toEqual(new Set());
        expect(outcome.result.touched).toEqual(new Set([b.feature.id]));
      }
    }
  });

  it('returns ConflictsPending when the add overlaps an existing terminal', () => {
    // Seed a committed feature, then add an overlapping one at the same time.
    let root = emptyProject();
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('vx'),
      nextRingId: () => asRingId('rx'),
    });
    const a = squareLeaf('f-a', 'va', 0, 0);
    const first = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    if (first.status === PROCESS_STATUS.Committed) root = first.state;

    // Overlapping square (shares positive area with f-a).
    const b = squareLeaf('f-b', 'vb', 1, 1);
    const second = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    expect(second.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (second.status === PROCESS_STATUS.ConflictsPending) {
      expect(second.conflicts.length).toBeGreaterThan(0);
    }
  });

  // REGRESSION (bughunt R2): the conflict modal showed BLANK feature labels —
  // the priority radios read "優先: " and the overlap row read "／" with no
  // identifier — for UNNAMED faces (the default: the add form commits an empty
  // name). Root cause: displayNamesAt used `byId.get(id) ?? String(id)`, and the
  // `??` only fires when the id is ABSENT; a present-but-empty name ('') returned
  // '' and never fell back. This drives the REAL U13 pipeline.
  //
  // 増分 8E（N-18）: 空白にしないための代わりの呼び名は **内部 ID ではなくなった**。以前は
  // `f-a` のような id を出していたが、利用者には何の手がかりにもならない（設計書 §H.1 の
  // 「内部語を出さない」）。いまは「名前のない面（1000年に作成）」と呼ぶ。2 件が同じ呼び名に
  // なりうるのは、板の側の色見本（地図の塗りの色）で見分ける。
  it('conflict display names are never blank and never the internal id when the name is EMPTY (FR-62 / N-18)', () => {
    let root = emptyProject();
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('vx'),
      nextRingId: () => asRingId('rx'),
    });
    // Two overlapping squares, BOTH with an empty name (unnamed faces default).
    const a = squareLeaf('f-a', 'va', 0, 0, '');
    const first = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    if (first.status === PROCESS_STATUS.Committed) root = first.state;

    const b = squareLeaf('f-b', 'vb', 1, 1, '');
    const second = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    expect(second.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (second.status !== PROCESS_STATUS.ConflictsPending) return;
    const conflict = second.conflicts[0]!;
    // Neither side renders blank, and neither is the internal id.
    expect(conflict.a.displayName.trim().length).toBeGreaterThan(0);
    expect(conflict.b.displayName.trim().length).toBeGreaterThan(0);
    expect([conflict.a.displayName, conflict.b.displayName]).toEqual([
      '名前のない面（1000年に作成）',
      '名前のない面（1000年に作成）',
    ]);
    expect(`${conflict.a.displayName}${conflict.b.displayName}`).not.toMatch(/f-[ab]/);
  });

  it('rejects a split whose inheritor is not effective at the anchor time as a TIME violation', () => {
    // A split whose inheritor history EXISTS but is ABSENT at the (earlier) anchor
    // time used to drive applySplitProposal into a throw ('inheritor feature not
    // found') that the live seam surfaced as a generic Internal error. The U09
    // checkTime gate now verifies the inheritor IS effective at the anchor time and
    // returns a typed TIME violation, so the user sees a time-domain reason rather
    // than a generic internal error (Codex U44 error-path true-positive).
    const inheritor = squareLeaf('f-inh', 'vi', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: inheritor.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(inheritor.feature, inheritor.vertices),
    });

    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('vx'),
      nextRingId: () => asRingId('rx'),
    });

    const newSide = squareLeaf('f-new', 'vn', 20, 20);
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: inheritor.feature.id,
      inheritorShape: newSide.feature.shape,
      newFeatures: [newSide.feature],
      newFeature: newSide.feature,
      vertices: [...inheritor.vertices, ...newSide.vertices],
      vertexRemap: new Map(),
      sharedEdgeCuts: [],
      touchedFeatureIds: [inheritor.feature.id, newSide.feature.id],
    };
    // anchorTime 500 < the inheritor's first anchor (1000) → absent at base time.
    const proposal = createEditProposal(inheritor.feature.id, timePointYear(500), snapshot);

    const result = binding.startProcess(proposal);

    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status === PROCESS_STATUS.Rejected) {
      expect(result.kind).toBe(REJECTION_KIND.TimeViolation);
    }
  });

  it('穴あけでも、元の地物がその年に居なければ「内部エラー」でなく時刻の断りになる（B58-4b）', () => {
    // 確定の口は時刻の関門より前に試しの確定を作る。穴あけの確定がその年に居ない地物で投げると、時刻の断りが
    // 「内部エラー」の断りに変わる。分割の上の単体と対の形。
    const original = squareLeaf('f-orig', 'vo', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: original.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(original.feature, original.vertices),
    });
    const binding = createLiveDrillBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('vx'),
      nextRingId: () => asRingId('rx'),
    });
    const hole = squareLeaf('f-hole', 'vh', 20, 20);
    const snapshot: DrillEditProposal = {
      originalFeatureId: original.feature.id,
      holedShape: original.feature.shape,
      newFeature: hole.feature,
      inheritedParentId: undefined,
      vertices: [...original.vertices, ...hole.vertices],
      vertexRemap: new Map(),
      sharedEdgeCuts: [],
      touchedFeatureIds: [original.feature.id, hole.feature.id],
    };
    const result = binding.startProcess(createEditProposal(original.feature.id, timePointYear(500), snapshot));
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status === PROCESS_STATUS.Rejected) {
      expect(result.kind).toBe(REJECTION_KIND.TimeViolation);
    }
  });

  it('rejects an invalid anchor time (U09 temporal check executes)', () => {
    const root = emptyProject();
    const binding = createLiveAddBinding({ getRoot: () => root });
    const { feature, vertices } = squareLeaf('f-1', 'v1', 0, 0);
    // A non-integer year is an invalid TimePoint (U02 validate).
    const badTime = { granularity: 'year', year: 1.5 } as const;
    const result = binding.startProcess(
      createEditProposal(feature.id, badTime, addSnapshot(feature, vertices)),
    );
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
  });
});

describe('applyResolutionsWithProgressFor (U35 proposal-bound adapter)', () => {
  it('commits an overlapping add once a priority/adjust policy is supplied', () => {
    // Seed f-a, then propose an OVERLAPPING f-b → ConflictsPending; resolving with
    // f-a priority / f-b adjust must commit (U06 trims f-b, U10 re-detects clean).
    let root = emptyProject();
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: (() => {
        let n = 0;
        return () => asVertexId(`rv-${(n += 1)}`);
      })(),
      nextRingId: (() => {
        let n = 0;
        return () => asRingId(`rr-${(n += 1)}`);
      })(),
    });
    const a = squareLeaf('f-a', 'va', 0, 0); // [0,2]×[0,2]
    const first = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    if (first.status === PROCESS_STATUS.Committed) root = first.state;

    const b = squareLeaf('f-b', 'vb', 1, 1); // overlaps f-a
    const proposal = createEditProposal(
      b.feature.id,
      timePointYear(1000),
      addSnapshot(b.feature, b.vertices),
    );
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const apply = applyToEnd(binding, proposal);
    const committed = apply([
      {
        conflictId: conflict.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status === PROCESS_STATUS.Committed) {
      // Both features survive (f-b trimmed, not deleted).
      const result = committed.command.execute(root).result;
      expect(result.created.has(b.feature.id)).toBe(true);
      expect(result.survived.has(a.feature.id)).toBe(true);
    }
  });

  // REGRESSION (bughunt-t2): applyResolutionAt indexes featuresAt ONCE into a
  // Map<FeatureId, Feature> for O(1) adjust/priority lookups instead of two
  // Array.find scans per call. This guards the behavioural contract that the
  // Map keyed by feature id still resolves the CORRECT adjust + priority per
  // call when the convergence loop invokes applyResolutionAt multiple times for
  // DISTINCT priority features in a single round: a single wide adjust leaf f-n
  // overlapping two separate priorities f-a and f-b, both policies supplied in
  // ONE apply, must commit with f-n trimmed away from BOTH and both priorities
  // surviving un-trimmed (a mis-keyed lookup would trim the wrong feature or
  // refuse). The O(1) lookup must not change which feature each round picks.
  it('resolves two conflicts with distinct priorities in one apply — each picks the right adjust/priority (bughunt-t2)', async () => {
    const { featureByIdAt, verticesAt } = await import('./live-lookup');
    const { resolveLeafShape } = await import('../domain/hierarchy/resolve-shape');
    const { pointInPolygon, POINT_LOCATION } = await import('../domain/geometry/predicates');

    let root = emptyProject();
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    });

    // Two disjoint priority leaves: f-a [0,2]² and f-b [10,12]².
    const a = squareLeaf('f-a', 'va', 0, 0);
    const ra = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    if (ra.status === PROCESS_STATUS.Committed) root = ra.state;
    const b = squareLeaf('f-b', 'vb', 10, 0);
    const rb = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    if (rb.status === PROCESS_STATUS.Committed) root = rb.state;

    // A wide adjust leaf x∈[1,11], y∈[0,2] overlaps BOTH priorities at once.
    const nVerts = [
      [1, 0],
      [11, 0],
      [11, 2],
      [1, 2],
    ].map((c, i) => createVertex(asVertexId(`vn-${i}`), { lon: c[0]!, lat: c[1]! }));
    const nRing = createTerritoryRing(asRingId('r-f-n'), nVerts.map((v) => v.id));
    const nFeature = createLeafFeature(
      asFeatureId('f-n'),
      createBasicAttributes('f-n', 0, 0),
      color,
      createShape([nRing]),
    );
    const proposal = createEditProposal(
      nFeature.id,
      timePointYear(1000),
      addSnapshot(nFeature, nVerts),
    );
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(pending.conflicts.length).toBe(2);

    // BOTH policies in ONE apply: f-n is the adjust side of each conflict, with
    // the OTHER participant (f-a or f-b) as priority — distinct per conflict, so
    // the inner loop calls applyResolutionAt twice and the Map must key each to
    // its own priority feature.
    const policyFor = (conflict: (typeof pending.conflicts)[number]) => {
      const priorityFeatureId =
        conflict.a.featureId === nFeature.id ? conflict.b.featureId : conflict.a.featureId;
      return { conflictId: conflict.id, priorityFeatureId, adjustFeatureId: nFeature.id };
    };
    const committed = applyToEnd(binding, proposal)(pending.conflicts.map(policyFor));
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;

    root = committed.command.execute(root).state;
    const time = timePointYear(1000);
    const vertices = verticesAt(root, time);

    // All three features survive (f-n trimmed, not deleted).
    const fa = featureByIdAt(root, time, a.feature.id);
    const fb = featureByIdAt(root, time, b.feature.id);
    const fn = featureByIdAt(root, time, nFeature.id);
    expect(fa?.kind).toBe('leaf');
    expect(fb?.kind).toBe('leaf');
    expect(fn?.kind).toBe('leaf');
    if (fa?.kind !== 'leaf' || fb?.kind !== 'leaf' || fn?.kind !== 'leaf') return;

    // The trimmed adjust f-n no longer covers the interior of EITHER priority —
    // proving each applyResolutionAt call subtracted the RIGHT priority (a
    // mis-keyed Map lookup would leave one overlap behind or trim a priority).
    // resolveLeafShape yields a GeoMultiPolygon (array of polygons); a point is
    // inside the feature when it is inside ANY of its polygons.
    const nArea = resolveLeafShape(fn.shape, vertices)!;
    const insideAt = (
      area: typeof nArea,
      pt: { lon: number; lat: number },
    ): boolean => area.some((poly) => pointInPolygon(pt, poly) === POINT_LOCATION.Inside);
    expect(insideAt(nArea, { lon: 1, lat: 1 })).toBe(false); // f-a interior carved out
    expect(insideAt(nArea, { lon: 11, lat: 1 })).toBe(false); // f-b interior carved out
    // The priorities themselves are intact: their own centres stay inside them.
    const aArea = resolveLeafShape(fa.shape, vertices)!;
    const bArea = resolveLeafShape(fb.shape, vertices)!;
    expect(insideAt(aArea, { lon: 1, lat: 1 })).toBe(true);
    expect(insideAt(bArea, { lon: 11, lat: 1 })).toBe(true);
  });

  // 第7波 LOW (vertex-store-prune): the conflict-resolution trim (reshapeInOwnHistory) writes the trimmed adjust
  // feature back carrying the difference's NEW vertices, merged over the effective
  // snapshot's store. The trim replaces the adjust ring with a smaller one, so its
  // FORMER ring vertices become unreferenced. Without pruning to what the new snapshot
  // actually cites, those orphans linger in the write-back store and accrue across
  // successive conflict-convergence rounds (the wide f-n is trimmed against TWO
  // priorities in one apply → two rewrite passes). This asserts the resulting f-n
  // history snapshot carries NO orphan vertex — every stored id is cited by a feature
  // in that same snapshot.
  it('the conflict-resolution trim leaves no orphan (unreferenced) vertices after multi-round trim', () => {
    const calendar = getCalendar('gregorian');
    let root = emptyProject();
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    });

    // Two disjoint priorities f-a [0,2]² and f-b [10,12]², then a wide adjust f-n
    // x∈[1,11] overlapping BOTH — trimmed against each in one apply (two rewrites).
    const a = squareLeaf('f-a', 'va', 0, 0);
    const ra = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    if (ra.status === PROCESS_STATUS.Committed) root = ra.state;
    const b = squareLeaf('f-b', 'vb', 10, 0);
    const rb = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    if (rb.status === PROCESS_STATUS.Committed) root = rb.state;

    const nVerts = [
      [1, 0],
      [11, 0],
      [11, 2],
      [1, 2],
    ].map((c, i) => createVertex(asVertexId(`vn-${i}`), { lon: c[0]!, lat: c[1]! }));
    const nRing = createTerritoryRing(asRingId('r-f-n'), nVerts.map((v) => v.id));
    const nFeature = createLeafFeature(
      asFeatureId('f-n'),
      createBasicAttributes('f-n', 0, 0),
      color,
      createShape([nRing]),
    );
    const proposal = createEditProposal(nFeature.id, timePointYear(1000), addSnapshot(nFeature, nVerts));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const committed = applyToEnd(binding, proposal)(
      pending.conflicts.map((conflict) => ({
        conflictId: conflict.id,
        priorityFeatureId:
          conflict.a.featureId === nFeature.id ? conflict.b.featureId : conflict.a.featureId,
        adjustFeatureId: nFeature.id,
      })),
    );
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    // Inspect f-n's history snapshot store at the resolution time: NO stored vertex may
    // be an orphan (uncited by any feature in the same snapshot).
    const history = root.histories.find((h) => h.featureId === nFeature.id)!;
    const at = resolveAt(history.series, timePointYear(1000), calendar);
    expect(at.kind).toBe('present');
    if (at.kind !== 'present') return;
    const snap = at.entry.anchor.snapshot;
    const cited = new Set<string>();
    for (const f of snap.features) for (const v of referencedVertexIds(f)) cited.add(v as string);
    const orphans = [...snap.vertices.byId.keys()].map(String).filter((id) => !cited.has(id));
    expect(orphans).toEqual([]);
    // Sanity: the trimmed f-n still cites vertices that all resolve in its own store.
    for (const id of cited) expect(snap.vertices.byId.has(asVertexId(id))).toBe(true);
  });

  it('returns conflicts-pending again when no policy is supplied (部分確定の禁止)', () => {
    let root = emptyProject();
    const binding = createLiveAddBinding({ getRoot: () => root });
    const a = squareLeaf('f-a', 'va', 0, 0);
    const first = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    if (first.status === PROCESS_STATUS.Committed) root = first.state;
    const b = squareLeaf('f-b', 'vb', 1, 1);
    const proposal = createEditProposal(
      b.feature.id,
      timePointYear(1000),
      addSnapshot(b.feature, b.vertices),
    );
    binding.startProcess(proposal);
    const again = applyToEnd(binding, proposal)([]);
    expect(again.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('ACCUMULATES policies across successive apply calls (re-競合 stopping property)', () => {
    // Stopping-property regression: U13 re-runs the WHOLE pipeline from the live
    // baseline on every apply, so a SECOND apply that carries only the new round's
    // policy used to forget the first round's choice — re-detecting the original
    // conflict and oscillating forever. The proposal-bound adapter must remember
    // each chosen policy by conflict id and pass the CUMULATIVE set every call.
    //
    // Seed two non-overlapping leaves f-a [0,2]² and f-b [10,12]²; then propose a
    // wide new leaf f-n that overlaps BOTH → two simultaneous conflicts. Supplying
    // ONE policy at a time across two apply calls must converge to Committed.
    let root = emptyProject();
    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    });

    const a = squareLeaf('f-a', 'va', 0, 0); // [0,2]×[0,2]
    const ra = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    if (ra.status === PROCESS_STATUS.Committed) root = ra.state;
    const b = squareLeaf('f-b', 'vb', 10, 0); // [10,12]×[0,2]
    const rb = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(1000), addSnapshot(b.feature, b.vertices)),
    );
    if (rb.status === PROCESS_STATUS.Committed) root = rb.state;

    // A wide new leaf spanning x∈[1,11], y∈[0,2] overlaps BOTH f-a and f-b.
    const nVerts = [
      [1, 0],
      [11, 0],
      [11, 2],
      [1, 2],
    ].map((c, i) => createVertex(asVertexId(`vn-${i}`), { lon: c[0]!, lat: c[1]! }));
    const nRing = createTerritoryRing(asRingId('r-f-n'), nVerts.map((v) => v.id));
    const nFeature = createLeafFeature(
      asFeatureId('f-n'),
      createBasicAttributes('f-n', 0, 0),
      color,
      createShape([nRing]),
    );
    const proposal = createEditProposal(
      nFeature.id,
      timePointYear(1000),
      addSnapshot(nFeature, nVerts),
    );

    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(pending.conflicts.length).toBe(2);

    const apply = applyToEnd(binding, proposal);
    const [c1, c2] = pending.conflicts;

    // f-n is always the adjust side; the OTHER participant keeps priority.
    const policyFor = (conflict: (typeof pending.conflicts)[number]) => {
      const priorityFeatureId =
        conflict.a.featureId === nFeature.id ? conflict.b.featureId : conflict.a.featureId;
      return { conflictId: conflict.id, priorityFeatureId, adjustFeatureId: nFeature.id };
    };

    // Round 1: resolve ONLY the first conflict. Still pending (the OTHER conflict
    // has no policy yet).
    const round1 = apply([policyFor(c1!)]);
    expect(round1.status).toBe(PROCESS_STATUS.ConflictsPending);

    // Round 2: send ONLY the second conflict's policy. Without accumulation the
    // first conflict would re-appear and this would stay pending forever; WITH
    // accumulation the adapter re-sends round 1's policy too, so it commits.
    const round2 = apply([policyFor(c2!)]);
    expect(round2.status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('createLiveKnifeBinding — a clean axis-aligned split commits without conflict', () => {
  it('a real assembled split of a seeded leaf commits (no seam-overlap conflict)', async () => {
    const { unitSquare, freshIdPorts, ATTRS, COLOR } = await import('../domain/knife/fixtures');
    const { createOpenKnifeLine } = await import('../domain/knife/knife-line');
    const { executeSplit } = await import('../domain/knife/split-geometry');
    const {
      assembleSplitProposal,
      createInheritanceChoice,
      toEditProposal,
      INHERITANCE_SIDE,
    } = await import('../domain/knife/proposal');
    const { createCoordinate } = await import('../domain/coordinate');

    const { feature, store } = unitSquare('sq'); // [0,10]² leaf
    let root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: feature.id,
      anchorTime: timePointYear(1000),
      snapshot: {
        feature,
        vertices: [...store.byId.values()],
        sharedCandidateIds: new Map(),
      },
    });

    // A clean vertical cut at x=4 (outside→outside) bisects the square.
    const line = createOpenKnifeLine([createCoordinate(4, -5), createCoordinate(4, 15)]);
    const result = executeSplit(feature, store, line);
    expect(result).toBeDefined();
    if (!result) return;
    const split = assembleSplitProposal({
      target: feature,
      store: store.byId,
      result,
      choice: createInheritanceChoice(INHERITANCE_SIDE.A),
      nonInherited: { attributes: ATTRS, color: COLOR },
      ids: freshIdPorts(),
    });
    const edit = toEditProposal(split, timePointYear(1000));

    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('kvx'),
      nextRingId: () => asRingId('krx'),
    });
    const outcome = binding.startProcess(edit);
    // The two halves share the cut edge (zero-area contact), so U10 detects NO
    // positive-area overlap → the split commits directly (FR-26 / 教訓 5.30).
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.status === PROCESS_STATUS.Committed) {
      root = outcome.state;
      const cmdResult = outcome.command.execute(root).result;
      expect(cmdResult.created.has(split.newFeature.id)).toBe(true);
      expect(cmdResult.survived.has(feature.id)).toBe(true);
    }
  });
});

describe('makeCommand finding5 — split created set includes the new feature', () => {
  it('a committing split records BOTH the inheritor (survived) and the new feature (created)', () => {
    // Seed the inheritor leaf at year 1000.
    const inheritor = squareLeaf('f-inh', 'vi', 0, 0); // [0,2]×[0,2]
    let root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: inheritor.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(inheritor.feature, inheritor.vertices),
    });

    const binding = createLiveKnifeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('kvx'),
      nextRingId: () => asRingId('krx'),
    });

    // Inheritor keeps a sub-square; the non-inherited new feature is a DISJOINT
    // square so U10 finds no residual overlap and the split commits cleanly.
    const inheritorSub = squareLeaf('ignored-a', 'isa', 0, 0); // [0,2]×[0,2] (subset shape carrier)
    const newSide = squareLeaf('f-new', 'vn', 10, 10); // disjoint [10,12]×[10,12]
    const snapshot: SplitEditProposal = {
      inheritorFeatureId: inheritor.feature.id,
      inheritorShape: inheritorSub.feature.shape,
      newFeatures: [newSide.feature],
      newFeature: newSide.feature,
      vertices: [...inheritor.vertices, ...newSide.vertices],
      vertexRemap: new Map(),
      sharedEdgeCuts: [],
      touchedFeatureIds: [inheritor.feature.id, newSide.feature.id],
    };
    const proposal = createEditProposal(inheritor.feature.id, timePointYear(1000), snapshot);
    const result = binding.startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;

    const cmdResult = result.command.execute(root).result;
    // finding5: the new non-inherited feature is in `created` even though the
    // orchestrator's touched set keys only on proposal.featureId (the inheritor).
    expect(cmdResult.created.has(newSide.feature.id)).toBe(true);
    // The inheritor pre-existed, so it survived (not created).
    expect(cmdResult.survived.has(inheritor.feature.id)).toBe(true);
    expect(cmdResult.created.has(inheritor.feature.id)).toBe(false);
    // The undo (backward) deletes the created new feature.
    const undoResult = result.command.undo(result.state).result;
    expect(undoResult.deleted.has(newSide.feature.id)).toBe(true);

    root = result.state;
  });
});

// 整合レビュー穴2 (ring-edit deletion ghost の根治): the SHARED makeCommand must fill the
// forward result's `deleted` set from the baseline↔final history-id delta, not only
// `created`. A ring-edit last-territory delete goes through the SAME edit binding +
// confirmRingEdit chain as an add/move; before the fix makeCommand reported no `deleted`,
// so reresolveAfterStructureChange Step 1 could never drop the removed leaf from the
// selection and it lingered as a ghost activeFeature. The undo (backward) result is
// symmetric — what forward deleted is created again — so the restored leaf can be
// re-promoted. Driven through the REAL createLiveEditBinding chain (not a mock).
describe('makeCommand — deleted set is filled from the history delta (ring-edit deletion ghost 根治)', () => {
  it('a committed feature deletion reports the removed feature in `deleted` (Step 1 can drop the ghost)', async () => {
    const { confirmRingEdit, snapshotForDeletedFeature } = await import(
      '../domain/ring-edit/index'
    );
    const { RELEASE_OUTCOME } = await import('../domain/editing/index');

    // Seed a single-territory leaf at year 1000 (the live root the binding reads).
    const seed = squareLeaf('f-del', 'vd', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    expect(root.histories).toHaveLength(1);

    // The SAME live edit binding + confirm entry the ring-edit bootstrap assembles.
    const binding = createLiveEditBinding({ getRoot: () => root });
    const outcome = confirmRingEdit<DomainRoot>({
      snapshot: snapshotForDeletedFeature(seed.feature.id),
      anchorTime: timePointYear(1000),
      current: root,
      ports: binding.ports,
      changed: true,
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    expect(outcome.result.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.result.status !== PROCESS_STATUS.Committed) return;

    const forward = outcome.result.command.execute(root).result;
    // THE root-fix proof: the removed leaf is in `deleted` so selection re-resolution
    // (reresolveAfterStructureChange Step 1) drops the ghost activeFeature.
    expect(forward.deleted.has(seed.feature.id)).toBe(true);
    expect(forward.created.has(seed.feature.id)).toBe(false);
    expect(forward.survived.has(seed.feature.id)).toBe(false);
    expect(forward.touched.has(seed.feature.id)).toBe(true);

    // Symmetric backward: undo brings the leaf back → reported as created so it can
    // be re-promoted (教訓 5.23).
    const backward = outcome.result.command.undo(outcome.result.state).result;
    expect(backward.created.has(seed.feature.id)).toBe(true);
    expect(backward.deleted.has(seed.feature.id)).toBe(false);

    // Prove Step 1 of the shared selection re-resolution actually drops the ghost when
    // the deleted feature is the active selection (no preference — a last-territory
    // delete has no next target, exactly as onRingEditCommitted passes it).
    const { reresolveAfterStructureChange } = await import('../domain/selection/index');
    const { EMPTY_SELECTION, withActiveFeature } = await import('../domain/selection/state');
    const selected = withActiveFeature(EMPTY_SELECTION, seed.feature.id);
    const reresolved = reresolveAfterStructureChange(selected, forward);
    expect(reresolved.activeFeature).toBeNull();
  });

  // NON-REGRESSION (敵対的検証): the SAME shared makeCommand runs for MERGE. A leaf-only
  // N→1 merge folds the N targets away (they leave the histories) and mints a NEW result
  // feature. The new `deleted` set now reports the N targets — this MUST NOT break merge
  // selection: the merge commit promotes its resultFeatureId via the caller's preference
  // (reresolve Step 2), which runs AFTER the deleted-prune (Step 1). Prove the end state
  // is activeFeature === resultFeatureId even when a merged-away target was selected.
  it('merge (N→1) reports the folded targets as deleted yet the result stays selected (Step 2 preference wins)', async () => {
    const { buildMergeProposal, toMergeEditProposal, MERGE_STATUS } = await import(
      '../domain/merge/index'
    );
    const { PARENT_DECISION } = await import('../domain/affiliation/decision');
    const { PROPERTY_DECISION } = await import('../domain/merge/decision');
    const { reresolveAfterStructureChange } = await import('../domain/selection/index');
    const { EMPTY_SELECTION, withActiveFeature } = await import('../domain/selection/state');
    const { featuresAt: featuresAtLive, verticesAt: verticesAtLive } = await import('./live-lookup');

    // Two edge-adjacent leaves a [0,2]×[0,2] and b [2,4]×[0,2] at year 1000. Built with
    // a valid existence period (1000,1000) so the merge precondition「対象時間に存在」
    // passes (squareLeaf's endYear=0 would be rejected as not-present-at-time).
    const rectLeaf = (idRaw: string, vPrefix: string, ox: number): { feature: LeafFeature; vertices: Vertex[] } => {
      const corners = [
        [ox, 0],
        [ox + 2, 0],
        [ox + 2, 2],
        [ox, 2],
      ];
      const vertices = corners.map((c, i) =>
        createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]!, lat: c[1]! }),
      );
      const ring = createTerritoryRing(asRingId(`r-${idRaw}`), vertices.map((v) => v.id));
      const feature = createLeafFeature(
        asFeatureId(idRaw),
        createBasicAttributes(idRaw, 1000, 1000),
        color,
        createShape([ring]),
      );
      return { feature, vertices };
    };

    let root: DomainRoot = emptyProject();
    const a = rectLeaf('m-a', 'ma', 0); // [0,2]×[0,2]
    const bFeature2 = rectLeaf('m-b', 'mb', 2); // [2,4]×[0,2] — adjacent on x=2
    const bFeature = bFeature2.feature;
    root = applyAddProposal(root, {
      featureId: a.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    root = applyAddProposal(root, {
      featureId: bFeature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(bFeature, bFeature2.vertices),
    });

    let n = 0;
    const merge = buildMergeProposal({
      features: featuresAtLive(root, timePointYear(1000)),
      vertices: verticesAtLive(root, timePointYear(1000)),
      targetIds: [a.feature.id, bFeature.id],
      parentDecision: { kind: PARENT_DECISION.None },
      propertyDecision: {
        kind: PROPERTY_DECISION.New,
        properties: { attributes: createBasicAttributes('merged', 1000, 1000), color },
      },
      ids: {
        nextFeatureId: () => asFeatureId(`mf-${(n += 1)}`),
        nextVertexId: () => asVertexId(`mv-${(n += 1)}`),
        nextRingId: () => asRingId(`mr-${(n += 1)}`),
      },
    });
    expect(merge.status).toBe(MERGE_STATUS.Proposal);
    if (merge.status !== MERGE_STATUS.Proposal) return;
    const resultFeatureId = merge.proposal.resultFeatureId;

    const binding = createLiveMergeBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`mvx-${(n += 1)}`),
      nextRingId: () => asRingId(`mrx-${(n += 1)}`),
    });
    const outcome = binding.startProcess(toMergeEditProposal(merge.proposal, timePointYear(1000)));
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.status !== PROCESS_STATUS.Committed) return;

    const forward = outcome.command.execute(root).result;
    // The two folded targets are gone from the histories → reported deleted.
    expect(forward.deleted.has(a.feature.id)).toBe(true);
    expect(forward.deleted.has(bFeature.id)).toBe(true);
    // The new result feature is created (and disjoint from the deleted set — invariant).
    expect(forward.created.has(resultFeatureId)).toBe(true);
    expect(forward.deleted.has(resultFeatureId)).toBe(false);

    // With a merged-away target selected, reresolution (Step 1 prune + Step 2 promote)
    // lands the merged RESULT selected — the merge preference wins, no ghost, no
    // regression from the new `deleted` set.
    const selected = withActiveFeature(EMPTY_SELECTION, a.feature.id);
    const reresolved = reresolveAfterStructureChange(selected, forward, {
      featureId: resultFeatureId,
    });
    expect(reresolved.activeFeature).toBe(resultFeatureId);
  });
});

// REGRESSION (bughunt: 実アプリで頂点/地物のドラッグ編集が PointerDispatcher に未結線 —
// confirmRelease 到達不能, 教訓5.7). The pure U24 adapter + the new live EDIT binding
// must, when assembled exactly as App.tsx assembles them, turn a real edit-mode vertex
// drag — routed through the PointerDispatcher — into a COMMITTED geometry change. Before
// the fix the dispatcher had no `editSession`, so a drag reached only U22 selection
// (which excludes a drag) and the committed shape never changed (repro: 頂点をドラッグ
// しても形状が変化しない). This drives the WHOLE wired path and asserts the move lands.
describe('wired edit-session: an edit-mode vertex drag commits a real geometry change (教訓5.7)', () => {
  it('dragging a committed leaf vertex through the dispatcher moves it in the committed state', async () => {
    const { PointerDispatcher } = await import('./map/PointerDispatcher');
    const { POINTER_BUTTON } = await import('./map/dispatch');
    const { createEditSessionPort } = await import('./map/edit-session-adapter');
    const { buildEditSnapshot, ringIdForLeafVertex } = await import('./map/edit-session-snapshot');
    const { createLiveEditBinding } = await import('./consistency-binding');
    const { RELEASE_OUTCOME } = await import('../domain/editing/index');
    const { NO_MODIFIERS } = await import('./map/ports');
    const { vertexHit } = await import('../domain/selection');
    const { verticesAt, featureByIdAt } = await import('./live-lookup');
    const { resolveLeafShape } = await import('../domain/hierarchy/resolve-shape');
    const { EDIT_MODE } = await import('./state/session');

    // Seed one committed leaf at year 1000 (the live root the binding reads).
    const seed = squareLeaf('f-1', 'v1', 0, 0); // corners (0,0)(2,0)(2,2)(0,2)
    let root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const time = timePointYear(1000);
    const draggedVertexId = seed.vertices[0]!.id; // the (0,0) corner

    // 1:1 screen↔world so a screen drag is a world drag of the same magnitude.
    const screenToWorld = (p: { x: number; y: number }) => ({ lon: p.x, lat: p.y });

    const editBinding = createLiveEditBinding({ getRoot: () => root });
    const ctx = { getRoot: () => root, getTime: () => time };
    let lastOutcomeKind = '';
    const editSession = createEditSessionPort<DomainRoot>({
      screenToWorld,
      ringIdForVertex: (hit) => ringIdForLeafVertex(ctx, hit.featureId, hit.vertexId),
      featureMoveAllowed: () => false,
      anchorTime: () => time,
      currentState: () => root,
      ports: editBinding.ports,
      buildSnapshot: (session) => buildEditSnapshot(ctx, session),
      onReleased: (outcome) => {
        lastOutcomeKind = outcome.kind;
        if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
        if (outcome.result.status !== PROCESS_STATUS.Committed) return;
        // Mimic the store write App's recordCommit performs (single write path).
        root = outcome.result.command.execute(root).state;
      },
    });

    const dispatcher = new PointerDispatcher({
      getMode: () => EDIT_MODE.Edit,
      camera: {
        read: () => ({
          camera: { centerLon: 0, centerLat: 0, zoom: 1 },
          viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
        }),
        write: () => {},
      },
      // The hit-test resolves the dragged corner vertex (vertex-first priority).
      hitTester: { hitTest: () => vertexHit(seed.feature.id, draggedVertexId) },
      selection: { start: () => {}, move: () => {}, end: () => {}, cancel: () => {} },
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });

    // The committed (0,0) corner before the drag (sanity: the seed is in place).
    expect(verticesAt(root, time).byId.get(draggedVertexId)!.coordinate).toEqual({
      lon: 0,
      lat: 0,
    });

    // Press on the corner, drag it well past the 4px threshold to (5,5), release.
    const ptr = (x: number, y: number) => ({
      pointerId: 1,
      x,
      y,
      button: POINTER_BUTTON.Left,
      modifiers: NO_MODIFIERS,
    });
    dispatcher.pointerDown(ptr(0, 0));
    dispatcher.pointerMove({ ...ptr(5, 5), button: POINTER_BUTTON.Left });
    dispatcher.pointerUp(ptr(5, 5));

    // THE proof: the confirm trigger ran AND the committed geometry actually moved
    // (was unreachable before the dispatcher was given an editSession).
    expect(lastOutcomeKind).toBe(RELEASE_OUTCOME.Processed);
    const movedVertex = verticesAt(root, time).byId.get(draggedVertexId);
    expect(movedVertex).toBeDefined();
    expect(movedVertex!.coordinate).toEqual({ lon: 5, lat: 5 });
    // The leaf's resolved shape reflects the moved corner (single truth source).
    const leaf = featureByIdAt(root, time, seed.feature.id)!;
    expect(leaf.kind).toBe('leaf');
    if (leaf.kind === 'leaf') {
      const after = resolveLeafShape(leaf.shape, verticesAt(root, time))!;
      expect(after[0]![0]).toContainEqual({ lon: 5, lat: 5 });
    }
  });

  it('a zero-move click on a vertex commits nothing (no ghost edit — wasDrag guard)', async () => {
    const { PointerDispatcher } = await import('./map/PointerDispatcher');
    const { POINTER_BUTTON } = await import('./map/dispatch');
    const { createEditSessionPort } = await import('./map/edit-session-adapter');
    const { buildEditSnapshot } = await import('./map/edit-session-snapshot');
    const { createLiveEditBinding } = await import('./consistency-binding');
    const { NO_MODIFIERS } = await import('./map/ports');
    const { vertexHit } = await import('../domain/selection');
    const { EDIT_MODE } = await import('./state/session');

    const seed = squareLeaf('f-1', 'v1', 0, 0);
    // `root` is never reassigned here: a click must NOT trigger a commit, so the
    // onReleased write path (which would reassign in a real drag) is never reached.
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const time = timePointYear(1000);
    const editBinding = createLiveEditBinding({ getRoot: () => root });
    const ctx = { getRoot: () => root, getTime: () => time };
    let outcomes = 0;
    const editSession = createEditSessionPort<DomainRoot>({
      screenToWorld: (p) => ({ lon: p.x, lat: p.y }),
      anchorTime: () => time,
      currentState: () => root,
      ports: editBinding.ports,
      buildSnapshot: (session) => buildEditSnapshot(ctx, session),
      // A click should never reach this (the wasDrag guard discards it). If it did,
      // this counter would catch the ghost edit / ghost undo (受け入れ基準9 / 教訓5.24).
      onReleased: () => {
        outcomes += 1;
      },
    });
    const dispatcher = new PointerDispatcher({
      getMode: () => EDIT_MODE.Edit,
      camera: {
        read: () => ({
          camera: { centerLon: 0, centerLat: 0, zoom: 1 },
          viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
        }),
        write: () => {},
      },
      hitTester: { hitTest: () => vertexHit(seed.feature.id, seed.vertices[0]!.id) },
      selection: { start: () => {}, move: () => {}, end: () => {}, cancel: () => {} },
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });
    const ptr = (x: number, y: number) => ({
      pointerId: 1,
      x,
      y,
      button: POINTER_BUTTON.Left,
      modifiers: NO_MODIFIERS,
    });
    dispatcher.pointerDown(ptr(0, 0));
    dispatcher.pointerUp(ptr(0, 0)); // same position → click, not a drag

    expect(outcomes).toBe(0); // no confirm, no commit, no ghost undo.
    // The committed corner is untouched (no ghost geometry edit on a click).
    const { verticesAt } = await import('./live-lookup');
    expect(verticesAt(root, time).byId.get(seed.vertices[0]!.id)!.coordinate).toEqual({
      lon: 0,
      lat: 0,
    });
  });
});

// REGRESSION (bughunt: tool switch mid-edit-drag did not abort the in-flight edit —
// the drag still committed on release). App.tsx subscribed only to `mode` and called
// dispatcher.onModeChange() (→ abortAll) when `mode` changed. A TOOL switch
// (store.setActiveTool) runs the SAME reset契約 — it wipes the selection context — but
// leaves `mode` untouched, so the abort never fired: an edit session begun in Edit mode
// survived a mid-drag toolbar switch and PointerDispatcher.pointerUp still ran
// editSession.release → confirmRelease → recordCommit, landing a stray commit whose
// selection context was already cleared (violates 教訓5.2 全経路で破棄 / 受け入れ基準6).
// The fix tracks prevActiveTool alongside prevMode in the App subscription and aborts on
// EITHER change. This drives the REAL store + REAL dispatcher assembled as App wires them.
describe('tool switch mid-drag aborts the in-flight edit (no stray commit — 教訓5.2 / 受け入れ基準6)', () => {
  it('switching the active tool during an edit-drag discards the session so release commits NOTHING', async () => {
    const { PointerDispatcher } = await import('./map/PointerDispatcher');
    const { POINTER_BUTTON } = await import('./map/dispatch');
    const { createEditSessionPort } = await import('./map/edit-session-adapter');
    const { buildEditSnapshot, ringIdForLeafVertex } = await import(
      './map/edit-session-snapshot'
    );
    const { createLiveEditBinding } = await import('./consistency-binding');
    const { RELEASE_OUTCOME } = await import('../domain/editing/index');
    const { NO_MODIFIERS } = await import('./map/ports');
    const { vertexHit } = await import('../domain/selection');
    const { verticesAt } = await import('./live-lookup');
    const { createSessionStore } = await import('./state/store');
    const { EDIT_MODE, asToolId } = await import('./state/session');

    // Seed one committed leaf at year 1000 (the live root the binding reads).
    const seed = squareLeaf('f-1', 'v1', 0, 0); // corners (0,0)(2,0)(2,2)(0,2)
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const time = timePointYear(1000);
    const draggedVertexId = seed.vertices[0]!.id; // the (0,0) corner

    // Live store, started in Edit mode (as a vertex edit-drag requires).
    const store = createSessionStore<DomainRoot>({
      initialDomain: root,
      initial: { mode: EDIT_MODE.Edit, activeTool: asToolId('edit.vertex') },
    });

    const screenToWorld = (p: { x: number; y: number }) => ({ lon: p.x, lat: p.y });
    const editBinding = createLiveEditBinding({ getRoot: () => store.getState().domain });
    const ctx = { getRoot: () => store.getState().domain, getTime: () => time };
    let releaseOutcomes = 0;
    const editSession = createEditSessionPort<DomainRoot>({
      screenToWorld,
      ringIdForVertex: (hit) => ringIdForLeafVertex(ctx, hit.featureId, hit.vertexId),
      featureMoveAllowed: () => false,
      anchorTime: () => time,
      currentState: () => store.getState().domain,
      ports: editBinding.ports,
      buildSnapshot: (session) => buildEditSnapshot(ctx, session),
      // If this fires, a commit straddled the tool switch — exactly the bug.
      onReleased: (outcome) => {
        if (outcome.kind === RELEASE_OUTCOME.Processed) releaseOutcomes += 1;
      },
    });

    const dispatcher = new PointerDispatcher({
      getMode: () => store.getState().mode,
      camera: {
        read: () => ({
          camera: { centerLon: 0, centerLat: 0, zoom: 1 },
          viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
        }),
        write: () => {},
      },
      hitTester: { hitTest: () => vertexHit(seed.feature.id, draggedVertexId) },
      selection: { start: () => {}, move: () => {}, end: () => {}, cancel: () => {} },
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });

    // Wire the SAME subscription App.tsx installs: abort the dispatcher's transient on
    // a mode OR active-tool change (the fix — pre-fix this watched `mode` alone).
    let prevMode = store.getState().mode;
    let prevActiveTool = store.getState().activeTool;
    const unsubscribe = store.subscribe((s) => {
      if (s.mode === prevMode && s.activeTool === prevActiveTool) return;
      prevMode = s.mode;
      prevActiveTool = s.activeTool;
      dispatcher.onModeChange();
    });

    const ptr = (x: number, y: number) => ({
      pointerId: 1,
      x,
      y,
      button: POINTER_BUTTON.Left,
      modifiers: NO_MODIFIERS,
    });

    // 1) Begin a real vertex drag: press the corner, move past the 4px threshold.
    dispatcher.pointerDown(ptr(0, 0));
    dispatcher.pointerMove({ ...ptr(5, 5), button: POINTER_BUTTON.Left });

    // 2) Switch the active tool mid-drag (a separate DOM pointer, e.g. the toolbar).
    //    This runs the reset契約 and — via the subscription — must abort the session.
    store.getState().setActiveTool(asToolId('edit.knife'));

    // 3) Release the ORIGINAL pointer over the map.
    dispatcher.pointerUp(ptr(5, 5));

    // The session was aborted by the tool switch: NO confirm/commit ever ran.
    expect(releaseOutcomes).toBe(0);
    // The committed geometry is untouched — the (0,0) corner never moved.
    expect(verticesAt(store.getState().domain, time).byId.get(draggedVertexId)!.coordinate).toEqual(
      { lon: 0, lat: 0 },
    );

    unsubscribe();
  });
});

describe('applyEditProposal (U44 — FeatureSnapshot in-place anchor rewrite / deletion)', () => {
  it('a deletion snapshot removes the feature from the committed state', async () => {
    const { applyEditProposal } = await import('../domain/editing/apply-proposal');
    const { buildSnapshot } = await import('../domain/editing/edit-flow');
    const { getCalendar } = await import('../domain/time/calendar');
    const { featureByIdAt } = await import('./live-lookup');

    const seed = squareLeaf('f-del', 'vd', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const time = timePointYear(1000);
    expect(featureByIdAt(root, time, seed.feature.id)).toBeDefined();

    const deleted = applyEditProposal(
      root,
      createEditProposal(
        seed.feature.id,
        time,
        buildSnapshot({ vertices: [], deletedFeatureId: seed.feature.id }),
      ),
      getCalendar('gregorian'),
    );
    // The feature is gone AND the original root is unmutated (purity).
    expect(featureByIdAt(deleted, time, seed.feature.id)).toBeUndefined();
    expect(featureByIdAt(root, time, seed.feature.id)).toBeDefined();
  });
});

// REGRESSION (bughunt2): 編集→削除 menu command AND the Delete keyboard accelerator
// were DEAD — COMMAND_ID.EditDelete was declared, placed in the 編集 menu with the
// Delete chord, gated as an EDITING_COMMAND, labelled and listed in the
// ショートカット一覧, but NO unit registered a handler, so registry.isRunnable was
// false: the menu item was permanently disabled and the Delete key was a silent
// no-op (registry.dispatch returned false). Deletion was unreachable from any live
// UI 導線 (教訓 5.7), exactly the HB-4 ViewToggleViewMode defect class. The fix wires
// U31's indivisible 全錨 delete (createDeleteFeatureCommandForRoot) so the menu and
// the Delete key both delete the active feature as ONE undo unit.
describe('createDeleteFeatureCommandForRoot (bughunt2 — U31 全錨削除 over DomainRoot)', () => {
  it.each([false, true])('見ている年に居ない地物の全錨削除を、残る側の名前では呼ばない (集約=%s)', (dropParent) => {
    const zero = timePointYear(0);
    const end = timePointYear(500);
    const view = timePointYear(1000);
    const child = leafTile('child', 0, 0, 10, 10, 'parent');
    const sibling = leafTile('sibling', 10, 0, 10, 10, 'parent');
    const childHistory = {
      featureId: fid('child'), series: { entries: [{
        anchor: anchorOf('old-child', [child.feature], child.vertices), start: zero, end: dropParent ? null : end,
      }] },
    };
    const parentHistory = {
      featureId: fid('parent'), series: { entries: [{
        anchor: anchorOf('old-parent', [aggregate('parent')], []),
        start: zero, end: dropParent ? end : null,
      }] },
    };
    const root: DomainRoot = { ...emptyProject(), histories: [parentHistory, childHistory, ...(dropParent ? [] : [{
      featureId: fid('sibling'), series: { entries: [{
        anchor: anchorOf('old-sibling', [sibling.feature], sibling.vertices), start: zero, end: null,
      }] },
    }])] };
    const target = fid(dropParent ? 'parent' : 'child');
    const other = fid(dropParent ? 'child' : 'parent');
    expect(featureByIdAt(root, view, target)).toBeUndefined();
    expect(featureByIdAt(root, view, other)).toBeDefined();
    const command = createDeleteFeatureCommandForRoot(root, target);
    if (command === null) throw new Error('削除の命令が無い');
    const step = execute(createHistory(root), command);
    expect(step.result.touched).toEqual(new Set(dropParent ? [target, other] : [target]));
    const labels = createUndoFrameLabels<DomainRoot>();
    labels.remember(command, soleTouchedFeatureName(step.result.touched, root, step.history.state, view));
    expect(labels.frameLabel(step.history, false)).toBe('地物の削除');
    const undone = undo(step.history).history;
    expect(undone.state).toBe(root);
    expect(labels.labelOf(undone.redoStack.at(-1))).toBe('地物の削除');
    const redone = redo(undone).history;
    expect(redone.state).toEqual(step.history.state);
    expect(labels.frameLabel(redone, false)).toBe('地物の削除');
  });

  it('builds a command that removes the target feature from the committed state', () => {
    const seed = squareLeaf('f-del', 'vd', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    expect(root.histories).toHaveLength(1);

    const command = createDeleteFeatureCommandForRoot(root, seed.feature.id);
    expect(command).not.toBeNull();
    if (command === null) return;

    const after = command.execute(root);
    // The feature's history is dropped wholesale (its sole anchor was emptied).
    expect(after.state.histories).toHaveLength(0);
    // The command reports the feature as deleted so selection re-resolution drops it.
    expect(after.result.deleted.has(seed.feature.id)).toBe(true);
    // Purity: the original root is unmutated.
    expect(root.histories).toHaveLength(1);
  });

  it('undo restores the deleted feature exactly (one indivisible undo unit, 教訓 5.20)', () => {
    const seed = squareLeaf('f-del', 'vd', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const command = createDeleteFeatureCommandForRoot(root, seed.feature.id);
    if (command === null) throw new Error('expected a delete command');

    const after = command.execute(root);
    const undone = command.undo(after.state);
    // Undo brings the feature back and reports it created so selection re-resolves.
    expect(undone.state.histories).toHaveLength(1);
    expect(undone.state.histories[0]!.featureId).toBe(seed.feature.id);
    expect(undone.result.created.has(seed.feature.id)).toBe(true);
  });

  it('returns null for a feature absent everywhere (教訓 5.24 no幽霊 undo entry)', () => {
    const seed = squareLeaf('f-1', 'v1', 0, 0);
    const root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    expect(createDeleteFeatureCommandForRoot(root, asFeatureId('ghost'))).toBeNull();
  });

  it('deletes only the target, leaving sibling features (and their histories) intact', () => {
    let root: DomainRoot = emptyProject();
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 10, 10);
    root = applyAddProposal(root, {
      featureId: a.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    root = applyAddProposal(root, {
      featureId: b.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(b.feature, b.vertices),
    });
    expect(root.histories).toHaveLength(2);

    const command = createDeleteFeatureCommandForRoot(root, a.feature.id);
    if (command === null) throw new Error('expected a delete command');
    const after = command.execute(root);

    const ids = after.state.histories.map((h) => h.featureId);
    expect(ids).toEqual([b.feature.id]);
    expect(after.result.deleted.has(a.feature.id)).toBe(true);
    // B387: 離れた b は残るが、記録は変わらない。
    const undone = command.undo(after.state);
    const redone = command.redo(undone.state);
    expect(undone.result.created).toEqual(new Set([a.feature.id]));
    expect(redone.result.deleted).toEqual(new Set([a.feature.id]));
    for (const outcome of [after, undone, redone]) {
      expect(outcome.result.survived).toEqual(new Set());
      expect(outcome.result.touched).toEqual(new Set([a.feature.id]));
    }
  });

  // 所有者の裁定 2026-09-07「直す」: 集約地物 P を消しても、P から外の集約地物 Q へ移した
  // 子 a の行き先 Q は消えない（下位領域が居るかを Q の歴史の錨だけで見ると、Q まで落とす）。
  // 取り消しは構築時の根をそのまま戻す（全体差し替えの命令）。
  it('keeps the destination aggregate of a moved child alive, and undo restores the root identity', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'Q');
    const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
    const at = timePointYear(1000);
    const root: DomainRoot = {
      ...emptyProject(),
      histories: [
        {
          featureId: fid('P'),
          series: { entries: [{ anchor: anchorOf('anchor-P', [aggregate('P')], []), start: at, end: null }] },
        },
        {
          featureId: fid('b'),
          series: { entries: [{ anchor: anchorOf('anchor-b', [b.feature], b.vertices), start: at, end: null }] },
        },
        {
          featureId: fid('Q'),
          series: { entries: [{ anchor: anchorOf('anchor-Q', [aggregate('Q')], []), start: at, end: null }] },
        },
        {
          featureId: fid('a'),
          series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: at, end: null }] },
        },
      ],
    };

    const command = createDeleteFeatureCommandForRoot(root, fid('P'));
    if (command === null) throw new Error('expected a delete command');
    const after = command.execute(root);
    const owners = after.state.histories.map((h) => h.featureId);
    expect(owners).toContain(fid('Q'));
    expect(owners).toContain(fid('a'));
    expect(owners).toContain(fid('b')); // P の下位領域だった b は最上位として生き残る
    expect(owners).not.toContain(fid('P'));
    expect(after.result.deleted.has(fid('Q'))).toBe(false);
    const aAfter = after.state.histories.find((h) => h.featureId === fid('a'))!.series.entries[0]!
      .anchor.snapshot.features[0]!;
    expect(aAfter.parentId).toBe(fid('Q'));
    const bAfter = after.state.histories.find((h) => h.featureId === fid('b'))!.series.entries[0]!
      .anchor.snapshot.features[0]!;
    expect(bAfter.parentId).toBeUndefined();

    const undone = command.undo(after.state);
    expect(undone.state).toBe(root);
    const redone = command.redo(undone.state);
    // B387: 親が外れた b だけが書き換わり、Q と a は変わらない。
    expect(after.result.deleted).toEqual(new Set([fid('P')]));
    expect(undone.result.created).toEqual(new Set([fid('P')]));
    expect(redone.result.deleted).toEqual(new Set([fid('P')]));
    for (const outcome of [after, undone, redone]) {
      expect(outcome.result.survived).toEqual(new Set([fid('b')]));
      expect(outcome.result.touched).toEqual(new Set([fid('P'), fid('b')]));
    }
    expect(redone.state).toBe(after.state);
  });
});

// HB3-12 — the WIRED存続期間編集 path (教訓 5.7 配線漏れ修正). The U09 ops
// changeStart / setEnd / deleteAnchor that move WHEN a feature appears / disappears on
// the time axis existed + were unit-tested, but NOTHING called them. This proves the
// dispatch seam: building + executing the command actually MOVES the existence interval
// (the feature is absent before the new start / after the new end, present otherwise),
// as observed through `featuresAt` — the exact live-truth set the renderer + 地物一覧 use.
describe('存続期間の編集の組み立て (HB3-12 — 存続期間編集 over DomainRoot)', () => {
  // A feature added at year 1000 is present from 1000 onward (open-ended).
  function seededAt1000(): { root: DomainRoot; featureId: ReturnType<typeof asFeatureId>; anchorId: ReturnType<typeof deriveAnchorId> } {
    const seed = squareLeaf('f-existence', 've', 0, 0);
    const root = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    return {
      root,
      featureId: seed.feature.id,
      anchorId: deriveAnchorId(seed.feature.id, timePointYear(1000)),
    };
  }

  /** 確定の手続きに掛ける。 */
  function startInterval(root: DomainRoot, intent: AnchorIntervalEditIntent) {
    const begun = createLiveIntervalBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId('unused-v'),
      nextRingId: () => asRingId('unused-r'),
    }).start(intent);
    if (!begun.ok) throw new Error(`組み立てが断った: ${begun.reason.code}`);
    return begun;
  }

  it('changeStart moves WHEN the feature appears (absent before the new start, present after)', () => {
    const { root, featureId, anchorId } = seededAt1000();
    // Baseline: present at 1000, present at 1500 (open-ended from 1000).
    expect(featuresAt(root, timePointYear(1000)).some((f) => f.id === featureId)).toBe(true);
    expect(featuresAt(root, timePointYear(1500)).some((f) => f.id === featureId)).toBe(true);

    const result = previewAnchorIntervalForRoot(
      root,
      buildChangeStartIntent(featureId, anchorId, timePointYear(1500)),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const after = result.finalState;

    // THE PROOF: the feature no longer exists before 1500, but does from 1500 onward.
    expect(featuresAt(after, timePointYear(1000)).some((f) => f.id === featureId)).toBe(false);
    expect(featuresAt(after, timePointYear(1499)).some((f) => f.id === featureId)).toBe(false);
    expect(featuresAt(after, timePointYear(1500)).some((f) => f.id === featureId)).toBe(true);
    // Purity: the original root is unmutated.
    expect(featuresAt(root, timePointYear(1000)).some((f) => f.id === featureId)).toBe(true);
  });

  it('setEnd moves WHEN the feature disappears (present before the end, absent after)', () => {
    const { root, featureId, anchorId } = seededAt1000();
    expect(featuresAt(root, timePointYear(2000)).some((f) => f.id === featureId)).toBe(true);

    const result = previewAnchorIntervalForRoot(
      root,
      buildSetEndIntent(featureId, anchorId, timePointYear(1800)),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const after = result.finalState;

    // Present at 1700 (within [1000, 1800)), absent at 1800 (end is exclusive) and 2000.
    expect(featuresAt(after, timePointYear(1700)).some((f) => f.id === featureId)).toBe(true);
    expect(featuresAt(after, timePointYear(1800)).some((f) => f.id === featureId)).toBe(false);
    expect(featuresAt(after, timePointYear(2000)).some((f) => f.id === featureId)).toBe(false);
  });

  it('undo restores the original existence interval (one indivisible undo unit, 教訓 5.23)', () => {
    const { root, featureId, anchorId } = seededAt1000();
    const { result } = startInterval(root, buildChangeStartIntent(featureId, anchorId, timePointYear(1500)));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
    const after = result.command.execute(root);
    // The feature SURVIVES (identity unchanged — only its interval moved).
    expect(after.result.survived.has(featureId)).toBe(true);
    const undone = result.command.undo(after.state);
    // The original interval is back: present at 1000 again.
    expect(featuresAt(undone.state, timePointYear(1000)).some((f) => f.id === featureId)).toBe(true);
  });

  it('rejects deleting the SOLE anchor with U09 wouldBeEmpty (INV-5, feature stays resolvable)', () => {
    const { root, featureId, anchorId } = seededAt1000();
    const result = previewAnchorIntervalForRoot(
      root,
      buildDeleteAnchorIntent(featureId, anchorId),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason.code).toBe('wouldBeEmpty');
    // The feature is still present (no command was built; the caller pushes nothing).
    expect(featuresAt(root, timePointYear(1000)).some((f) => f.id === featureId)).toBe(true);
  });

  it('rejects a start at/after the anchor own end with U09 startNotBeforeEnd', () => {
    const { root, featureId, anchorId } = seededAt1000();
    // First bound the anchor: end at 1800. Then try to move start past it.
    const bounded = previewAnchorIntervalForRoot(
      root,
      buildSetEndIntent(featureId, anchorId, timePointYear(1800)),
    );
    if (!bounded.ok) throw new Error('expected setEnd to succeed');
    const boundedRoot = bounded.finalState;

    const result = previewAnchorIntervalForRoot(
      boundedRoot,
      buildChangeStartIntent(featureId, anchorId, timePointYear(1900)),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason.code).toBe('startNotBeforeEnd');
  });

  it('rejects an unknown feature with anchorNotFound (no command built)', () => {
    const { root, anchorId } = seededAt1000();
    const result = previewAnchorIntervalForRoot(
      root,
      buildChangeStartIntent(asFeatureId('ghost'), anchorId, timePointYear(1500)),
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason.code).toBe('anchorNotFound');
  });

  it('B392: 末端地物の錨を延ばすとき、枠の名前だけは元の終了日から引く（後に別の錨があっても）', () => {
    const { root, featureId, anchorId } = seededAt1000();
    const own = root.histories.find((h) => h.featureId === featureId)!;
    const end = timePointYearMonthDay(1500, 6, 15);
    const newEnd = timePointYearMonthDay(1500, 6, 16);
    const target = { ...own.series.entries[0]!, end };
    const withEntries = (entries: typeof own.series.entries): DomainRoot => ({
      ...root,
      histories: root.histories.map((h) => h === own ? { ...own, series: { entries } } : h),
    });
    const before = withEntries([target]);
    const extension = buildSetEndIntent(featureId, anchorId, newEnd);
    expect(anchorIntervalUndoLabelTime(before, extension)).toBe(end);
    expect(intervalEffectTime(before, extension)).toBe(end);

    const earlier = timePointYearMonthDay(1500, 6, 14);
    expect(anchorIntervalUndoLabelTime(before, buildSetEndIntent(featureId, anchorId, earlier))).toBeUndefined();
    expect(anchorIntervalUndoLabelTime(before, buildSetEndIntent(featureId, anchorId, null))).toBe(target.start);
    const later = { ...target, anchor: { ...target.anchor, id: asAnchorId('b392-later') }, start: timePointYear(1600), end: null };
    expect(anchorIntervalUndoLabelTime(withEntries([target, later]), extension)).toBe(end);
  });

  it('B392: 集約地物の錨を延ばすときも、枠の名前を引ける時点を返す', () => {
    // 集約地物 P（1000〜1500 年）の下位領域 a も 1500 年で終わる。新しい終了年（1600 年）でも
    // 元の終了年（1500 年）でも P は存在しないので、名前は P が存在していた区間から引く。
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const root: DomainRoot = {
      ...emptyProject(),
      histories: [
        {
          featureId: fid('P'),
          series: {
            entries: [
              createAnchorEntry(
                anchorOf('anchor-P', [aggregate('P')], []),
                timePointYear(1000),
                timePointYear(1500),
              ),
            ],
          },
        },
        {
          featureId: fid('a'),
          series: {
            entries: [
              createAnchorEntry(
                anchorOf('anchor-a', [a.feature], a.vertices),
                timePointYear(1000),
                timePointYear(1500),
              ),
            ],
          },
        },
      ],
    };
    const at = anchorIntervalUndoLabelTime(
      root,
      buildSetEndIntent(fid('P'), asAnchorId('anchor-P'), timePointYear(1600)),
    );
    expect(at).toEqual(timePointYear(1000));
    // その時点で名前が実際に引けること（枠の文が操作名だけにならない）。
    expect(at === undefined ? undefined : featureByIdAt(root, at, fid('P'))?.attributes.name).toBe('agg-P');

    // この錨の区間では存在せず、延ばした先で下位領域と重なって存在する形は、元の終了時点で引く。
    const b = leafTile('b', 20, 0, 10, 10, 'P');
    const laterChild: DomainRoot = {
      ...root,
      histories: [
        root.histories[0]!,
        {
          featureId: fid('b'),
          series: {
            entries: [
              createAnchorEntry(anchorOf('anchor-b', [b.feature], b.vertices), timePointYear(1500)),
            ],
          },
        },
      ],
    };
    expect(
      anchorIntervalUndoLabelTime(
        laterChild,
        buildSetEndIntent(fid('P'), asAnchorId('anchor-P'), timePointYear(1600)),
      ),
    ).toEqual(timePointYear(1500));
  });

  // 確定の手続きが切れ目を見始める年と、自動配色を合わせる年（FR-100）。隣り合いが変わる期間の始まりで、
  // 動かした先の境（地物がもう居ない年など）ではない（B634）。
  it.each<readonly [string, number | null, (id: FeatureId, anchor: AnchorId) => AnchorIntervalEditIntent, number]>([
    ['開始を早める → 新しい開始', null, (f, a) => buildChangeStartIntent(f, a, timePointYear(500)), 500],
    ['開始を遅らせる → 元の開始', null, (f, a) => buildChangeStartIntent(f, a, timePointYear(1500)), 1000],
    ['終わりを後ろへ延ばす → 元の終わり', 1600, (f, a) => buildSetEndIntent(f, a, timePointYear(1800)), 1600],
    ['終わりを外す → 元の終わり', 1600, (f, a) => buildSetEndIntent(f, a, null), 1600],
    ['終わりを早める → 新しい終わり', 1600, (f, a) => buildSetEndIntent(f, a, timePointYear(1400)), 1400],
    ['継続中の地物を終わらせる → 新しい終わり', null, (f, a) => buildSetEndIntent(f, a, timePointYear(1800)), 1800],
    ['歴史の錨を消す → その開始', null, (f, a) => buildDeleteAnchorIntent(f, a), 1000],
  ])('intervalEffectTime: %s', (_name, end, intentOf, expected) => {
    const { root, featureId, anchorId } = seededAt1000();
    const bounded = end === null ? null
      : previewAnchorIntervalForRoot(root, buildSetEndIntent(featureId, anchorId, timePointYear(end)));
    if (bounded?.ok === false) throw new Error('終わりを置けなかった');
    const before = bounded === null ? root : bounded.finalState;
    expect(intervalEffectTime(before, intentOf(featureId, anchorId))).toEqual(timePointYear(expected));
  });
});

// REGRESSION (bughunt2): the WIRED 編集→削除 / Delete key path. Assembling the
// registry + keymap exactly as the shell does, registering the EditDelete handler
// exactly as App.tsx does, and dispatching the Delete chord through the SAME
// dispatchChord the keyboard hook uses must DELETE the active feature. Before the
// fix the chord resolved to an UNREGISTERED id → DISPATCH_RESULT.Disabled (silent
// no-op) and the feature stayed (the e2e BUGHUNT:delete-count repro: 3→3, expected
// 3→2). This drives the real registry / permissions / keymap, not a mock.
describe('wired 編集→削除 / Delete key deletes the active feature (bughunt2 教訓5.13)', () => {
  it('the Delete chord dispatches EditDelete and removes the active feature in Edit mode', async () => {
    const { CommandRegistry, COMMAND_ID } = await import('./shell/commands');
    const { buildDefaultKeymap } = await import('./shell/default-keymap');
    const { dispatchChord, keyChordFromEvent, DISPATCH_RESULT } = await import(
      './shell/shortcuts'
    );
    const { EDIT_MODE } = await import('./state/session');
    const { featureByIdAt } = await import('./live-lookup');

    const seed = squareLeaf('f-del', 'vd', 0, 0);
    let root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: seed.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(seed.feature, seed.vertices),
    });
    const time = timePointYear(1000);

    // Mimic App.tsx: the active feature is the delete target; the handler records
    // the U31 command back into the live root (the store-write App performs).
    let activeFeature: ReturnType<typeof asFeatureId> | null = seed.feature.id;
    const registry = new CommandRegistry();
    registry.register(COMMAND_ID.EditDelete, {
      run: () => {
        if (activeFeature === null) return;
        const command = createDeleteFeatureCommandForRoot(root, activeFeature);
        if (command === null) return;
        root = command.execute(root).state;
        activeFeature = null; // selection re-resolution drops the deleted feature.
      },
      canRun: () => activeFeature !== null,
    });

    const keymap = buildDefaultKeymap();
    // The Delete key event the renderer would deliver (no modifiers).
    const deleteChord = keyChordFromEvent({ key: 'Delete' } as KeyboardEvent);

    // Sanity: the feature exists before the Delete key.
    expect(featureByIdAt(root, time, seed.feature.id)).toBeDefined();

    // In Edit mode the chord resolves → EditDelete → runs (the dead path is alive).
    const ran = dispatchChord(deleteChord, keymap, registry, EDIT_MODE.Edit);
    expect(ran).toBe(DISPATCH_RESULT.Ran);
    expect(featureByIdAt(root, time, seed.feature.id)).toBeUndefined();
  });

  it('the EditDelete chord is DISABLED (not unbound, not a no-op) in 表示専用 mode (教訓5.13)', async () => {
    const { CommandRegistry, COMMAND_ID } = await import('./shell/commands');
    const { buildDefaultKeymap } = await import('./shell/default-keymap');
    const { dispatchChord, keyChordFromEvent, DISPATCH_RESULT } = await import(
      './shell/shortcuts'
    );
    const { EDIT_MODE } = await import('./state/session');

    const registry = new CommandRegistry();
    // Registered + runnable, so a Disabled result can only come from the permission
    // axis (view-only), proving the editing-command gate covers the Delete key.
    registry.register(COMMAND_ID.EditDelete, { run: () => {}, canRun: () => true });
    const keymap = buildDefaultKeymap();
    const deleteChord = keyChordFromEvent({ key: 'Delete' } as KeyboardEvent);

    expect(dispatchChord(deleteChord, keymap, registry, EDIT_MODE.View)).toBe(
      DISPATCH_RESULT.Disabled,
    );
  });
});

// ---------------------------------------------------------------------------
// F1 regression (Codex HIGH): the UI-layer root reconstructions (consistency-resolution.ts /
// delete-feature-command.ts) MUST preserve DomainProject.uiSettings (FR-109/110) —
// the same class anchor-write.ts's withHistories already spreads for. Two
// sites rebuilt the root as a `{ histories, settings, baseMap }` literal,
// silently DROPPING uiSettings:
//   - the U06 difference write-back on conflict resolution
//   - createDeleteFeatureCommandForRoot (:966, 全錨削除)
// On a loaded project carrying a persisted palette (ocean), that drop made
// paletteFromRoot fall back to DEFAULT_PALETTE (recolor-binding.ts の
// paletteFromRoot) and, since readDomainPalette returns undefined for a
// uiSettings-less root, the store mirror SKIPPED — so a later auto-recolor
// painted with DEFAULT and a save wrote
// "ocean 設定 + default 色" to disk. These FAIL on the pre-fix literals.
const UI_OCEAN: UiSettings = {
  project: {
    ...DEFAULT_PROJECT_SETTINGS,
    defaultPaletteTheme: 'ocean',
    customPalette: ['#112244', '#334466'],
  },
};
function withUi(project: DomainRoot): DomainRoot {
  return { ...project, uiSettings: UI_OCEAN };
}

describe('F1 — consistency-binding root reconstructions preserve uiSettings (FR-109/110)', () => {
  it('conflict-resolution difference write-back keeps uiSettings', () => {
    let n = 0;
    let root = withUi(emptyProject());
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    });
    const a = squareLeaf('f-a', 'va', 0, 0);
    const first = binding.startProcess(
      createEditProposal(a.feature.id, timePointYear(1000), addSnapshot(a.feature, a.vertices)),
    );
    expect(first.status).toBe(PROCESS_STATUS.Committed);
    if (first.status === PROCESS_STATUS.Committed) root = first.state;
    // The add preserved uiSettings (guarded by apply-proposal's own regression).
    expect(root.uiSettings?.project.defaultPaletteTheme).toBe('ocean');

    const b = squareLeaf('f-b', 'vb', 1, 1); // overlaps f-a → conflict + difference trim
    const proposal = createEditProposal(
      b.feature.id,
      timePointYear(1000),
      addSnapshot(b.feature, b.vertices),
    );
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const committed = applyToEnd(binding, proposal)([
      { conflictId: conflict.id, priorityFeatureId: a.feature.id, adjustFeatureId: b.feature.id },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    // THE FIX: the difference write-back must carry uiSettings through (was dropped by
    // the `{ histories, settings, baseMap }` literal). Red on the pre-fix code.
    const finalState = committed.command.execute(root).state;
    expect(finalState.uiSettings).toBeDefined();
    expect(finalState.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    expect(finalState.uiSettings?.project.customPalette).toEqual(['#112244', '#334466']);
  });

  it('全錨削除 (createDeleteFeatureCommandForRoot :966) keeps uiSettings — execute AND undo', () => {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const root: DomainRoot = applyAddProposal(withUi(emptyProject()), {
      featureId: a.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    expect(root.uiSettings?.project.defaultPaletteTheme).toBe('ocean');

    const cmd = createDeleteFeatureCommandForRoot(root, a.feature.id);
    expect(cmd).not.toBeNull();
    // THE FIX: the whole-state-swap finalState must not drop uiSettings. Red on pre-fix.
    const out = cmd!.execute(root);
    expect(out.state.uiSettings).toBeDefined();
    expect(out.state.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
    // Symmetric: undo restores the original root (uiSettings intact).
    expect(cmd!.undo(out.state).state.uiSettings?.project.defaultPaletteTheme).toBe('ocean');
  });
});

// ===========================================================================
// HB3-10 — 競合解決後の共有頂点溶接 (conflict-resolution vertex weld)
// ===========================================================================
//
// REQUIREMENT (ユーザー裁定): after a spatial conflict is resolved, the ADJUST
// feature's trimmed boundary is rebuilt from the U06 `difference` output. Those
// output coordinates that coincide (on the U06 quantization grid — the ONE shared
// tolerance; no new epsilon is invented) with an existing vertex of the PRIORITY
// feature must REFERENCE that feature's VertexId (a real共有頂点 — FR-30 琥珀 /
// FR-31 連動移動) instead of minting a fresh independent vertex that merely happens
// to sit at the same place. Before this change `shapeFromMultiPolygon` re-minted
// EVERY boundary coordinate unconditionally, so the resolved boundary was two
// coincident-but-unlinked vertex runs: dragging one side tore the boundary open.
//
// The weld sources are, in priority order, the PRIORITY leaf's vertices and the
// ADJUST leaf's OWN vertices — never a third feature (that would manufacture
// sharing the user never asked for). Including the adjust's own vertices keeps a
// multi-round convergence from re-minting (and thereby destroying) the previous
// round's weld and the adjust's pre-existing shares (FR-95 継続規則の解決への拡張).
describe('HB3-10 共有頂点溶接 — 競合解決の調整後境界が優先地物の頂点を共有参照する', () => {
  const T = timePointYear(1000);
  const gregorian = getCalendar('gregorian');

  /** An axis-aligned rectangle leaf with explicit corners (CCW from (x0,y0)). */
  function rectLeaf(
    idRaw: string,
    vPrefix: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { feature: LeafFeature; vertices: Vertex[] } {
    const corners: readonly (readonly [number, number])[] = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    const vertices = corners.map((c, i) =>
      createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0]!, lat: c[1]! }),
    );
    const ring = createTerritoryRing(
      asRingId(`r-${idRaw}`),
      vertices.map((v) => v.id),
    );
    const feature = createLeafFeature(
      asFeatureId(idRaw),
      createBasicAttributes(idRaw, 0, 0),
      color,
      createShape([ring]),
    );
    return { feature, vertices };
  }

  /** A live add binding over a mutable root cell, with the id ports injected. */
  function makeBinding(getRoot: () => DomainRoot) {
    let n = 0;
    return createLiveAddBinding({
      getRoot,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    });
  }

  /** Every VertexId a leaf's rings cite at `time` (as raw strings). */
  function leafVertexIdsAt(root: DomainRoot, time: TimePoint, id: string): string[] {
    const f = featureByIdAt(root, time, asFeatureId(id));
    if (f === undefined || f.kind !== 'leaf') return [];
    return referencedVertexIds(f).map(String);
  }

  /** The vertex bodies stored in `featureId`'s OWN history snapshot at `time`. */
  function ownSnapshotStore(root: DomainRoot, featureId: string, time: TimePoint) {
    const history = root.histories.find((h) => String(h.featureId) === featureId);
    if (history === undefined) return undefined;
    const at = resolveAt(history.series, time, gregorian);
    return at.kind === 'present' ? at.entry.anchor.snapshot.vertices : undefined;
  }

  const sortedSharedIds = (root: DomainRoot, time: TimePoint): string[] =>
    [...sharedVertexIdsOf(verticesAt(root, time), featuresAt(root, time))].map(String).sort();

  it('溶接する: 調整後境界の一致頂点が優先地物と同一 VertexId を共有する (核心)', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // Priority f-a = [0,2]×[0,2]; its corners va-1 = (2,0) and va-2 = (2,2).
    const a = squareLeaf('f-a', 'va', 0, 0);
    const seeded = binding.startProcess(
      createEditProposal(a.feature.id, T, addSnapshot(a.feature, a.vertices)),
    );
    expect(seeded.status).toBe(PROCESS_STATUS.Committed);
    if (seeded.status === PROCESS_STATUS.Committed) root = seeded.state;

    // Adjust f-b = [1,3]×[0,2] — overlaps f-a on [1,2]×[0,2]. The difference is
    // [2,3]×[0,2], whose left corners are EXACTLY f-a's (2,0) and (2,2).
    const b = rectLeaf('f-b', 'vb', 1, 0, 3, 2);
    const proposal = createEditProposal(b.feature.id, T, addSnapshot(b.feature, b.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    // An INDEPENDENT structural snapshot (a distinct object graph, NOT the reference
    // the command captures) of the pre-resolution root, so the FR-94 undo assertion
    // below is a genuine DEEP comparison and not the tautology of comparing the
    // command's own captured baseline to itself (LOW-3).
    const baseline = structuredClone(root);
    const committed = applyToEnd(binding, proposal)([
      { conflictId: conflict.id, priorityFeatureId: a.feature.id, adjustFeatureId: b.feature.id },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    // B387: 優先側の記録は変わらなくても、競合の解決に参加したので通知する。
    const added = committed.command.execute(root);
    const undone = committed.command.undo(added.state);
    const redone = committed.command.redo(undone.state);
    root = added.state;
    const priority = (state: DomainRoot) => state.histories.find((h) => h.featureId === a.feature.id);
    expect(priority(root)).toEqual(priority(baseline));
    for (const { result } of [added, undone, redone]) {
      expect(result.survived).toEqual(new Set([a.feature.id]));
      expect(result.touched).toEqual(new Set([a.feature.id, b.feature.id]));
    }


    // (1) The trimmed adjust cites the PRIORITY's own vertex ids at the shared edge.
    const bIds = leafVertexIdsAt(root, T, 'f-b');
    expect(bIds).toContain('va-1');
    expect(bIds).toContain('va-2');
    // The priority itself is untouched (all four of its own ids still cited).
    expect(leafVertexIdsAt(root, T, 'f-a').sort()).toEqual(['va-0', 'va-1', 'va-2', 'va-3']);

    // (2) FR-30 の琥珀表示・FR-31 連動移動の根拠となる導出が「共有」と判定する。
    expect(sortedSharedIds(root, T)).toEqual(['va-1', 'va-2']);

    // (3) No dangling reference: f-b's OWN snapshot store carries the welded bodies,
    // byte-identical to the priority's (教訓5.31 / FR-106(a) は per-snapshot 判定).
    const bStore = ownSnapshotStore(root, 'f-b', T)!;
    expect(bStore.byId.get(asVertexId('va-1'))).toEqual(
      createVertex(asVertexId('va-1'), { lon: 2, lat: 0 }),
    );
    expect(bStore.byId.get(asVertexId('va-2'))).toEqual(
      createVertex(asVertexId('va-2'), { lon: 2, lat: 2 }),
    );

    // (4) FR-106: the welded project stays load-clean (0 findings).
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);

    // (5) FR-94: ONE indivisible undo unit whose undo restores the pre-resolution
    // project — deep-compared against the INDEPENDENT `baseline` snapshot, so a broken
    // round-trip (or an in-place mutation of the baseline) would fail here (LOW-3).
    expect(isCompositeCommand(committed.command)).toBe(true);
    expect(undone.state).toEqual(baseline);
  });

  it('一致頂点ゼロ: 優先地物の頂点 id は漏れず、辺の途中に乗る削った角は優先地物の辺にも入って共有頂点になる（B198）', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // Priority f-a = [0,2]². Adjust f-c = [1,3]×[0.5,1.5] — a THIN band whose
    // difference [2,3]×[0.5,1.5] touches f-a's right EDGE but at NO f-a vertex.
    const a = squareLeaf('f-a', 'va', 0, 0);
    const seeded = binding.startProcess(
      createEditProposal(a.feature.id, T, addSnapshot(a.feature, a.vertices)),
    );
    if (seeded.status === PROCESS_STATUS.Committed) root = seeded.state;

    const c = rectLeaf('f-c', 'vc', 1, 0.5, 3, 1.5);
    const proposal = createEditProposal(c.feature.id, T, addSnapshot(c.feature, c.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    const committed = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: c.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    // NO priority vertex id leaked into the adjust (no priority vertex sits on its boundary)…
    const cIds = leafVertexIdsAt(root, T, 'f-c');
    for (const vid of ['va-0', 'va-1', 'va-2', 'va-3']) expect(cIds).not.toContain(vid);
    // …but the trimmed corners (2,0.5)・(2,1.5) lie mid-edge on f-a's right edge, so the trim inserts
    // them into that edge too (B198: no T-junction). They are the only shared ids.
    const shared = sortedSharedIds(root, T);
    expect(shared).toHaveLength(2);
    for (const id of shared) {
      expect(cIds).toContain(id);
      expect(leafVertexIdsAt(root, T, 'f-a')).toContain(id);
    }
    expect(leafVertexIdsAt(root, T, 'f-a')).toHaveLength(6);
    // The adjust's OWN untouched right-hand corners keep their original ids
    // (weld source (B): the adjust's own vertices, so a round never re-mints them).
    expect(cIds).toContain('vc-1');
    expect(cIds).toContain('vc-2');
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });

  it('複数一致 + 多ピース: 優先地物が調整地物を二分しても両断片の一致角が溶接される', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // Priority f-p = [1,3]×[0,2] sits INSIDE the span of adjust f-w = [0,4]×[0,2],
    // so difference(f-w, f-p) = [0,1]×[0,2] ∪ [3,4]×[0,2] — TWO pieces, and all
    // FOUR of f-p's corners are boundary vertices of the result.
    const p = rectLeaf('f-p', 'vp', 1, 0, 3, 2);
    const seeded = binding.startProcess(
      createEditProposal(p.feature.id, T, addSnapshot(p.feature, p.vertices)),
    );
    if (seeded.status === PROCESS_STATUS.Committed) root = seeded.state;

    const w = rectLeaf('f-w', 'vw', 0, 0, 4, 2);
    const proposal = createEditProposal(w.feature.id, T, addSnapshot(w.feature, w.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    const committed = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: p.feature.id,
        adjustFeatureId: w.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    const wIds = leafVertexIdsAt(root, T, 'f-w');
    for (const vid of ['vp-0', 'vp-1', 'vp-2', 'vp-3']) expect(wIds).toContain(vid);
    expect(sortedSharedIds(root, T)).toEqual(['vp-0', 'vp-1', 'vp-2', 'vp-3']);
    // 片落とし禁止 (教訓5.1): both surviving pieces are still there.
    const wf = featureByIdAt(root, T, asFeatureId('f-w'));
    expect(wf?.kind).toBe('leaf');
    if (wf?.kind !== 'leaf') return;
    expect(wf.shape.rings.length).toBe(2);
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });

  it('R2 (HB4-2 同型): 優先頂点が非グリッド raw 座標でも量子化キーで溶接される', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // f-a's right edge sits 4e-9° off the quantization grid — LESS than half a grid
    // cell (5e-8°), so `difference` snaps it to exactly 2.0 in its output while the
    // STORED priority vertex keeps the raw 2.000000004. Comparing raw-vs-quantized
    // would never match (the HB4-2 failure mode); the weld key must quantize BOTH.
    const off = 2 + 4e-9;
    const a = rectLeaf('f-a', 'va', 0, 0, off, 2);
    const seeded = binding.startProcess(
      createEditProposal(a.feature.id, T, addSnapshot(a.feature, a.vertices)),
    );
    if (seeded.status === PROCESS_STATUS.Committed) root = seeded.state;

    const b = rectLeaf('f-b', 'vb', 1, 0, 3, 2);
    const proposal = createEditProposal(b.feature.id, T, addSnapshot(b.feature, b.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    const committed = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    const bIds = leafVertexIdsAt(root, T, 'f-b');
    expect(bIds).toContain('va-1');
    expect(bIds).toContain('va-2');
    // The welded body is the priority's ORIGINAL value object — the priority's own
    // geometry must not be nudged onto the grid by the weld (教訓 HB4-2), and both
    // snapshots must hold the SAME body (⇒ no VertexCoordinateDivergence).
    expect(ownSnapshotStore(root, 'f-b', T)!.byId.get(asVertexId('va-1'))?.coordinate.lon).toBe(off);
    expect(ownSnapshotStore(root, 'f-a', T)!.byId.get(asVertexId('va-1'))?.coordinate.lon).toBe(off);
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });

  it('多錨: 解決は錨時刻以降だけを書き換え、それ以前の錨は溶接前の独立頂点のまま', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // f-b is born at year 500 (alone → no conflict), f-a at year 1000 overlapping it.
    const b = rectLeaf('f-b', 'vb', 1, 0, 3, 2);
    const seedB = binding.startProcess(
      createEditProposal(b.feature.id, timePointYear(500), addSnapshot(b.feature, b.vertices)),
    );
    expect(seedB.status).toBe(PROCESS_STATUS.Committed);
    if (seedB.status === PROCESS_STATUS.Committed) root = seedB.state;

    const a = squareLeaf('f-a', 'va', 0, 0);
    const proposal = createEditProposal(a.feature.id, T, addSnapshot(a.feature, a.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    // f-a is the PRIORITY, f-b the ADJUST — the write-back INSERTS a new anchor in
    // f-b's series at year 1000 (applyPastEdit), leaving the year-500 anchor alone.
    const committed = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    // Year 1000: welded.
    expect(leafVertexIdsAt(root, T, 'f-b')).toContain('va-1');
    // Year 500: the ORIGINAL anchor — original ids, original geometry, and NO body
    // of the priority's vertices leaked into that snapshot's store.
    const early = timePointYear(500);
    expect(leafVertexIdsAt(root, early, 'f-b')).toEqual(['vb-0', 'vb-1', 'vb-2', 'vb-3']);
    expect([...ownSnapshotStore(root, 'f-b', early)!.byId.keys()].map(String).sort()).toEqual([
      'vb-0',
      'vb-1',
      'vb-2',
      'vb-3',
    ]);
    expect(sortedSharedIds(root, early)).toEqual([]);
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });

  it('多ラウンド: 2つの優先地物へ順に trim しても前ラウンドの溶接が消えない', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // Priorities f-a = [0,2]×[0,2] and f-b = [10,12]×[0,2]; the wide adjust f-n =
    // [1,11]×[0,2] overlaps BOTH, so it is trimmed twice in one apply. Round 2 must
    // NOT re-mint the boundary round 1 welded (weld source (B) = the adjust's own).
    const a = squareLeaf('f-a', 'va', 0, 0);
    const ra = binding.startProcess(
      createEditProposal(a.feature.id, T, addSnapshot(a.feature, a.vertices)),
    );
    if (ra.status === PROCESS_STATUS.Committed) root = ra.state;
    const b = squareLeaf('f-b', 'vb', 10, 0);
    const rb = binding.startProcess(
      createEditProposal(b.feature.id, T, addSnapshot(b.feature, b.vertices)),
    );
    if (rb.status === PROCESS_STATUS.Committed) root = rb.state;

    const n = rectLeaf('f-n', 'vn', 1, 0, 11, 2);
    const proposal = createEditProposal(n.feature.id, T, addSnapshot(n.feature, n.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(pending.conflicts.length).toBe(2);
    const committed = applyToEnd(binding, proposal)(
      pending.conflicts.map((conflict) => ({
        conflictId: conflict.id,
        priorityFeatureId:
          conflict.a.featureId === n.feature.id ? conflict.b.featureId : conflict.a.featureId,
        adjustFeatureId: n.feature.id,
      })),
    );
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    // BOTH priorities' shared corners survive on the twice-trimmed adjust.
    const nIds = leafVertexIdsAt(root, T, 'f-n');
    expect(nIds).toContain('va-1'); // (2,0)
    expect(nIds).toContain('va-2'); // (2,2)
    expect(nIds).toContain('vb-0'); // (10,0)
    expect(nIds).toContain('vb-3'); // (10,2)
    expect(sortedSharedIds(root, T)).toEqual(['va-1', 'va-2', 'vb-0', 'vb-3']);
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });

  it('傍観地物ガード: 第三の隣接地物は溶接候補に含めない (M8 — 優先/調整のみを溶接源とする)', () => {
    let root = emptyProject();
    const binding = makeBinding(() => root);

    // Priority f-p = [0,4]². Bystander f-by = [4,5]×[0,2] — touches f-p ONLY along the
    // zero-area edge x=4 (boundary contact ≠ overlap, FR-26 → no conflict) and, the
    // load-bearing part, owns a vertex at (4,2). Adjust f-adj = [2,6]²; overlaps ONLY
    // f-p (on [2,4]²), and difference(f-adj, f-p) is the L-shape whose boundary passes
    // through (4,2) — a coordinate NEITHER conflict participant owns. Correct code
    // MINTS a fresh vertex there; a mutant that widened the weld-candidate set to a
    // third feature (M8) would instead cite the bystander's vby-3, leaking an unrelated
    // feature's id into the trimmed boundary and manufacturing sharing no one asked for.
    const p = rectLeaf('f-p', 'vp', 0, 0, 4, 4);
    const rp = binding.startProcess(
      createEditProposal(p.feature.id, T, addSnapshot(p.feature, p.vertices)),
    );
    expect(rp.status).toBe(PROCESS_STATUS.Committed);
    if (rp.status === PROCESS_STATUS.Committed) root = rp.state;

    const by = rectLeaf('f-by', 'vby', 4, 0, 5, 2);
    const rby = binding.startProcess(
      createEditProposal(by.feature.id, T, addSnapshot(by.feature, by.vertices)),
    );
    // The pure edge touch with f-p is NOT an overlap — the bystander commits, no conflict.
    expect(rby.status).toBe(PROCESS_STATUS.Committed);
    if (rby.status === PROCESS_STATUS.Committed) root = rby.state;

    const adj = rectLeaf('f-adj', 'vadj', 2, 2, 6, 6);
    const proposal = createEditProposal(adj.feature.id, T, addSnapshot(adj.feature, adj.vertices));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    // ONLY the priority overlaps the adjust; the bystander's edge touch is not a conflict.
    expect(pending.conflicts.length).toBe(1);
    const committed = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: p.feature.id,
        adjustFeatureId: adj.feature.id,
      },
    ]);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    root = committed.command.execute(root).state;

    const adjIds = leafVertexIdsAt(root, T, 'f-adj');
    // The LEGITIMATE weld still fires: the L-shape's inner corner (4,4) cites the
    // PRIORITY's own vp-2 — so this is not a vacuous "welded nothing" pass.
    expect(adjIds).toContain('vp-2');
    // But NO bystander vertex id leaks into the trimmed adjust ring (kills M8)…
    for (const vid of ['vby-0', 'vby-1', 'vby-2', 'vby-3']) expect(adjIds).not.toContain(vid);
    // …and the derived sharing set names ONLY the two conflict participants, never the bystander: the
    // priority weld vp-2, and the trimmed corners (4,2)・(2,4) that lie mid-edge on f-p and are inserted
    // into its edges (B198). The bystander's own vby-3 at (4,2) is not on f-p's edge a–b (it cites its own
    // ids), so it is left alone.
    const shared = sortedSharedIds(root, T);
    for (const id of shared) expect(id).not.toMatch(/^vby-/);
    expect(shared).toHaveLength(3);
    expect(shared).toContain('vp-2');
    for (const id of shared) {
      expect(adjIds).toContain(id);
      expect(leafVertexIdsAt(root, T, 'f-p')).toContain(id);
    }
    expect(leafVertexIdsAt(root, T, 'f-by').sort()).toEqual(['vby-0', 'vby-1', 'vby-2', 'vby-3']);
    expect(checkConsistency(root, gregorian).inconsistencies).toEqual([]);
  });
});

// U4 study fix — the EDIT binding (edit-drag / vertex-delete / property edit / ring-edit
// confirm) must carry the U06 id minters: applyResolutionAt refuses EVERY resolution when
// nextVertexId/nextRingId are absent (return undefined), so a spatial conflict raised on
// those paths was a structural dead-end — the modal offered priorities but Apply always
// failed. App.tsx now injects the shared minters into all four createLiveEditBinding
// call sites; this locks the behaviour at the binding layer for both wirings.
describe('createLiveEditBinding — conflict resolution needs the id minters (U4 study fix)', () => {
  const T = timePointYear(1000);

  /** Seed two disjoint leaves (f-a at [0,2]², f-b at [3,5]×[0,2]) into one root. */
  function seedTwoLeaves(): {
    root: DomainRoot;
    a: ReturnType<typeof squareLeaf>;
    b: ReturnType<typeof squareLeaf>;
  } {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 3, 0);
    let root = applyAddProposal(emptyProject(), {
      featureId: a.feature.id,
      anchorTime: T,
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    root = applyAddProposal(root, {
      featureId: b.feature.id,
      anchorTime: T,
      snapshot: addSnapshot(b.feature, b.vertices),
    });
    return { root, a, b };
  }

  /** A FeatureSnapshot moving f-b two degrees west so it overlaps f-a in x∈[1,2]. */
  function overlappingMoveSnapshot(b: ReturnType<typeof squareLeaf>): {
    feature: LeafFeature;
    vertices: Vertex[];
  } {
    const moved = b.vertices.map((v) =>
      createVertex(v.id, { lon: v.coordinate.lon - 2, lat: v.coordinate.lat }),
    );
    return { feature: b.feature, vertices: moved };
  }

  it('WITH minters: an edit-drag overlap pends, then a priority/adjust policy commits (行き止まり解消)', () => {
    const { root, a, b } = seedTwoLeaves();
    let n = 0;
    const binding = createLiveEditBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`ev-${(n += 1)}`),
      nextRingId: () => asRingId(`er-${(n += 1)}`),
    });
    const proposal = createEditProposal(b.feature.id, T, overlappingMoveSnapshot(b));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const outcome = applyToEnd(binding, proposal)([
      {
        conflictId: conflict.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    // THE fix proof: the resolution APPLIES (previously refused unconditionally).
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.status !== PROCESS_STATUS.Committed) return;
    const result = outcome.command.execute(root);
    // Both features survive — f-b is trimmed back, not deleted — and the resolved
    // root is internally consistent.
    const after = featuresAt(result.state, T).map((f) => f.id);
    expect(after).toContain(a.feature.id);
    expect(after).toContain(b.feature.id);
    expect(checkConsistency(result.state, getCalendar('gregorian')).inconsistencies).toEqual([]);
  });

  it('WITHOUT minters (the old wiring): the same policy is refused — documents the dead-end the fix removes', () => {
    const { root, a, b } = seedTwoLeaves();
    const binding = createLiveEditBinding({ getRoot: () => root });
    const proposal = createEditProposal(b.feature.id, T, overlappingMoveSnapshot(b));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const outcome = applyToEnd(binding, proposal)([
      {
        conflictId: conflict.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    expect(outcome.status).not.toBe(PROCESS_STATUS.Committed);
  });
});

// U4 review 根治 — シーム(±180°)跨ぎ重複の競合解決は「検出→提示→必ず convergence-failure」
// の行き止まりだった: applyResolutionAt の difference が operand を共通 world-turn へ整列
// せず (resolveLeafShape は各地物を自身の branch へ unwrap する)、シーム跨ぎの adjust と
// priority は連続フレームで ~360° 離れて評価され、difference が何も削らない → 書き戻し後の
// 再検出で同じ重複 → maxRounds 到達で失敗、が毎回成立していた。整列 (alignMultiPolygon /
// referenceLonForMultiPolygon の単一真実源、D35 の残り1経路) を挟んだことで解決が適用できる。
describe('applyResolutionsWithProgressFor — シーム跨ぎ重複の解決が収束する (U4 review 根治)', () => {
  const T = timePointYear(1000);

  /** A 2°×2° leaf from explicit representative corner lons. */
  function leafFromLons(
    idRaw: string,
    vPrefix: string,
    lons: readonly [number, number],
  ): { feature: LeafFeature; vertices: Vertex[] } {
    const [w, e] = lons;
    const corners: readonly (readonly [number, number])[] = [
      [w, 0],
      [e, 0],
      [e, 2],
      [w, 2],
    ];
    const vertices = corners.map((c, i) =>
      createVertex(asVertexId(`${vPrefix}-${i}`), { lon: c[0], lat: c[1] }),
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

  it('シーム跨ぎ adjust (179..181) × 西枝 priority (-179.5..-177.5) の重複が解決 Committed になる', () => {
    // Priority a: [-179.5,-177.5]×[0,2] (west branch, no seam crossing itself).
    // Adjust b: crosses the seam — stored corners 179 / −179 unwrap to [179,181].
    // Geometric overlap: [180.5,181]×[0,2] (b's east edge ∩ a's west strip).
    const a = leafFromLons('f-sa', 'vsa', [-179.5, -177.5]);
    let root = applyAddProposal(emptyProject(), {
      featureId: a.feature.id,
      anchorTime: T,
      snapshot: addSnapshot(a.feature, a.vertices),
    });

    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`sv-${(n += 1)}`),
      nextRingId: () => asRingId(`sr-${(n += 1)}`),
    });

    const b = leafFromLons('f-sb', 'vsb', [179, -179]);
    const proposal = createEditProposal(b.feature.id, T, addSnapshot(b.feature, b.vertices));
    const pending = binding.startProcess(proposal);
    // U10's seam-aware detection sees the cross-seam overlap (D34 root cause A側は済).
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const outcome = applyToEnd(binding, proposal)([
      {
        conflictId: conflict.id,
        priorityFeatureId: a.feature.id,
        adjustFeatureId: b.feature.id,
      },
    ]);
    // THE fix proof: previously convergence-failure (difference removed nothing —
    // operands ~360° apart), now the aligned difference trims and the loop converges.
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.status !== PROCESS_STATUS.Committed) return;

    root = outcome.command.execute(root).state;
    // Both survive; the adjust is trimmed, not deleted.
    const after = featuresAt(root, T).map((f) => f.id);
    expect(after).toContain(a.feature.id);
    expect(after).toContain(b.feature.id);
    // Every stored vertex is REPRESENTATIVE ([-180,180)) — the aligned continuous
    // (>180°) difference output must not leak into the persisted store.
    for (const v of verticesAt(root, T).byId.values()) {
      expect(v.coordinate.lon).toBeGreaterThanOrEqual(-180);
      expect(v.coordinate.lon).toBeLessThan(180);
    }
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
  });
});

// GPT-5.6 Sol レビュー #3 — 多成分 adjust のシーム競合: 参照経度を第1片から取る方式だと
// (第1片の平均が 0 付近のとき) ±180 窓の両端がシームを挟む operand を ~360° 離れたまま
// にし、検出済み競合が again 解決不能になる。per-piece 参照で根治したことをロックする。
describe('applyResolutionsWithProgressFor — 多成分 adjust のシーム跨ぎ片も解決できる (Sol review #3)', () => {
  const T = timePointYear(1000);

  it('第1片が経度0付近+第2片がシーム跨ぎ(東起点) × 西起点 priority の競合が Committed になる', () => {
    // Priority a: WEST-anchored seam-hugging square — stored order starts at −179.2,
    // so its own unwrap sits on the −180 branch (mean ≈ −179.8).
    const aVerts = [
      [-179.2, 0],
      [-179.2, 2],
      [179.6, 2],
      [179.6, 0],
    ].map((c, i) => createVertex(asVertexId(`vpa-${i}`), { lon: c[0]!, lat: c[1]! }));
    const aRing = createTerritoryRing(asRingId('r-pa'), aVerts.map((v) => v.id));
    const aFeature = createLeafFeature(
      asFeatureId('f-pa'),
      createBasicAttributes('f-pa', 0, 0),
      color,
      createShape([aRing]),
    );
    let root = applyAddProposal(emptyProject(), {
      featureId: aFeature.id,
      anchorTime: T,
      snapshot: addSnapshot(aFeature, aVerts),
    });

    let n = 0;
    const binding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`mv-${(n += 1)}`),
      nextRingId: () => asRingId(`mr-${(n += 1)}`),
    });

    // Adjust b: TWO territory pieces — piece1 symmetric about lon 0 (mean 0, the
    // review's trigger), piece2 EAST-anchored seam-hugging (overlaps a in
    // [179.6, 180.4] ≡ [−180.4, −179.2]).
    const p1Verts = [
      [-1, 10],
      [1, 10],
      [1, 12],
      [-1, 12],
    ].map((c, i) => createVertex(asVertexId(`vb1-${i}`), { lon: c[0]!, lat: c[1]! }));
    const p2Verts = [
      [179.2, 0],
      [-179.6, 0],
      [-179.6, 2],
      [179.2, 2],
    ].map((c, i) => createVertex(asVertexId(`vb2-${i}`), { lon: c[0]!, lat: c[1]! }));
    const bShape = createShape([
      createTerritoryRing(asRingId('r-b1'), p1Verts.map((v) => v.id)),
      createTerritoryRing(asRingId('r-b2'), p2Verts.map((v) => v.id)),
    ]);
    const bFeature = createLeafFeature(
      asFeatureId('f-b2p'),
      createBasicAttributes('f-b2p', 0, 0),
      color,
      bShape,
    );
    const proposal = createEditProposal(bFeature.id, T, addSnapshot(bFeature, [...p1Verts, ...p2Verts]));
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;

    const conflict = pending.conflicts[0]!;
    const outcome = applyToEnd(binding, proposal)([
      {
        conflictId: conflict.id,
        priorityFeatureId: aFeature.id,
        adjustFeatureId: bFeature.id,
      },
    ]);
    // Fix proof: with the OLD single whole-multipolygon reference (piece1's mean 0)
    // this was convergence-failure — the seam piece and the priority stayed ~360°
    // apart. Per-piece references keep the overlap representable → Committed.
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
    if (outcome.status !== PROCESS_STATUS.Committed) return;
    root = outcome.command.execute(root).state;
    const after = featuresAt(root, T).map((f) => f.id);
    expect(after).toContain(aFeature.id);
    expect(after).toContain(bFeature.id);
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
  });
});

// B97 — 輪郭の道具の束ね。その面の重なりが確定済みの形より増えたときだけ止める。
describe('createLiveShapeEditBinding — 形の変わった面の、増えた重なりだけを止める (B97 / B98)', () => {
  const T = timePointYear(1000);

  /** f-a [0,2]² と f-b [1,3]×[0,2] は前から重なっている。f-c [5,7]×[0,2] は離れている。 */
  function seed(): {
    root: DomainRoot;
    a: ReturnType<typeof squareLeaf>;
    b: ReturnType<typeof squareLeaf>;
    c: ReturnType<typeof squareLeaf>;
  } {
    const a = squareLeaf('f-a', 'va', 0, 0);
    const b = squareLeaf('f-b', 'vb', 1, 0);
    const c = squareLeaf('f-c', 'vc', 5, 0);
    let root = emptyProject();
    for (const leaf of [a, b, c]) {
      root = applyAddProposal(root, {
        featureId: leaf.feature.id,
        anchorTime: T,
        snapshot: addSnapshot(leaf.feature, leaf.vertices),
      });
    }
    return { root, a, b, c };
  }

  function bindingOver(root: DomainRoot): ReturnType<typeof createLiveShapeEditBinding> {
    let n = 0;
    return createLiveShapeEditBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`rv-${(n += 1)}`),
      nextRingId: () => asRingId(`rr-${(n += 1)}`),
    }, UI_COMMAND_LABEL.FeatureMove);
  }

  /** 地物の頂点を `move` で動かした提案（形の変化の代わり）。 */
  function moved(
    leaf: ReturnType<typeof squareLeaf>,
    move: (lon: number, lat: number, index: number) => readonly [number, number],
  ): ReturnType<typeof createEditProposal<{ feature: LeafFeature; vertices: Vertex[] }>> {
    const vertices = leaf.vertices.map((v, i) => {
      const [lon, lat] = move(v.coordinate.lon, v.coordinate.lat, i);
      return createVertex(v.id, { lon, lat });
    });
    return createEditProposal(leaf.feature.id, T, { feature: leaf.feature, vertices });
  }

  it('他の組の古い重なりでは止めない（編集の束ねの全組検出なら止まる形）', () => {
    const { root, c } = seed();
    const proposal = moved(c, (lon, lat) => [lon + 0.5, lat]);
    expect(createLiveEditBinding({ getRoot: () => root }).startProcess(proposal).status).toBe(
      PROCESS_STATUS.ConflictsPending,
    );
    expect(bindingOver(root).startProcess(proposal).status).toBe(PROCESS_STATUS.Committed);
  });

  it('同じ相手との古い重なりが変わらない・減るなら止めない', () => {
    const { root, a } = seed();
    // 重なりから遠い左下の頂点だけ動かす。
    const same = moved(a, (lon, lat, i) => (i === 0 ? [lon + 0.2, lat] : [lon, lat]));
    expect(bindingOver(root).startProcess(same).status).toBe(PROCESS_STATUS.Committed);
    // 離れる向きへ動かす。
    const less = moved(a, (lon, lat) => [lon - 0.5, lat]);
    expect(bindingOver(root).startProcess(less).status).toBe(PROCESS_STATUS.Committed);
  });

  it('同じ相手との古い重なりが増えたら止める（前からの組だからと素通りさせない）', () => {
    const { root, a } = seed();
    const more = moved(a, (lon, lat) => [lon + 0.5, lat]);
    const result = bindingOver(root).startProcess(more);
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('新しい相手との重なりは止まり、板に出るのはその組だけで、適用で確定する', () => {
    const { root, b, c } = seed();
    const proposal = moved(c, (lon, lat) => [lon - 3, lat]);
    const binding = bindingOver(root);
    const pending = binding.startProcess(proposal);
    expect(pending.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (pending.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(pending.conflicts.map((x) => x.id)).toEqual(['f-b__f-c']);
    const outcome = applyToEnd(binding, proposal)([
      {
        conflictId: pending.conflicts[0]!.id,
        priorityFeatureId: b.feature.id,
        adjustFeatureId: c.feature.id,
      },
    ]);
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  });

  it('面を消す提案では止めない', () => {
    const { root, a } = seed();
    const proposal = createEditProposal(a.feature.id, T, {
      vertices: [],
      deletedFeatureId: a.feature.id,
    });
    expect(bindingOver(root).startProcess(proposal).status).toBe(PROCESS_STATUS.Committed);
  });

  function adjacentLeaves() {
    const a = squareLeaf('f-a', 'va', 0, 0);
    // f-b は f-a の右辺の 2 頂点（va-1 (2,0) と va-2 (2,2)）を共有する [2,4]×[0,2]。
    const bOwn = [createVertex(asVertexId('vb-2'), { lon: 4, lat: 0 }), createVertex(asVertexId('vb-3'), { lon: 4, lat: 2 })];
    const bRing = createTerritoryRing(asRingId('r-f-b'), [
      asVertexId('va-1'),
      bOwn[0]!.id,
      bOwn[1]!.id,
      asVertexId('va-2'),
    ]);
    const b = createLeafFeature(asFeatureId('f-b'), createBasicAttributes('f-b', 0, 0), color, createShape([bRing]));
    let root = emptyProject();
    root = applyAddProposal(root, { featureId: a.feature.id, anchorTime: T, snapshot: addSnapshot(a.feature, a.vertices) });
    root = applyAddProposal(root, { featureId: b.id, anchorTime: T, snapshot: addSnapshot(b, [...bOwn, a.vertices[1]!, a.vertices[2]!]) });
    return { root, a, b };
  }

  it.each([
    ['相手の輪', 'vb-3'],
    ['動かす面の輪', 'va-1'],
  ] as const)('B483: %sの別頂点に共有角を吸着させると、理由を言って断る', (_case, target) => {
    const { root, a } = adjacentLeaves();
    const id = asVertexId('va-2');
    const targetId = asVertexId(target);
    const at = verticesAt(root, T).byId.get(targetId)!.coordinate;
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const proposal = createEditProposal(a.feature.id, T, {
      feature: a.feature,
      vertices: [createVertex(id, at)],
      sharePair: { dragged: id, target: targetId },
    });
    const result = bindingOver(root).startProcess(proposal);
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('同じ輪の吸着を通した');
    expect(result.message).toBe(APP_STRINGS.vertexShareRefusedSameRing(null));
    expect(result.detail).toContain('collapses a ring');
    expect(result.detail).toContain(target === 'vb-3' ? 'f-b' : 'f-a');
  });

  it('B387: 共有頂点の座標だけが変わる隣の面も確定・取り消し・やり直しで数える', () => {
    const { root, a, b } = adjacentLeaves();
    const id = asVertexId('va-2');
    const proposal = createEditProposal(a.feature.id, T, {
      feature: a.feature,
      vertices: [createVertex(id, { lon: 2, lat: 3 })],
    });
    const committed = bindingOver(root).startProcess(proposal);
    expect(committed.status).toBe(PROCESS_STATUS.Committed);
    if (committed.status !== PROCESS_STATUS.Committed) return;
    const moved = committed.command.execute(root);
    const undone = committed.command.undo(moved.state);
    const redone = committed.command.redo(undone.state);
    for (const [{ state, result }, lat] of [[moved, 3], [undone, 2], [redone, 3]] as const) {
      expect(featureByIdAt(state, T, b.id)).toEqual(b);
      const neighbor = state.histories.find((h) => h.featureId === b.id);
      const store = neighbor?.series.entries[0]?.anchor.snapshot.vertices;
      expect(store?.byId.get(id)?.coordinate).toEqual({ lon: 2, lat });
      expect(result.survived).toEqual(new Set([a.feature.id, b.id]));
      expect(result.touched).toEqual(new Set([a.feature.id, b.id]));
    }
  });

  // B98: 形の変わった面は結果の状態から決める。共有頂点を動かすと、掴んでいない隣の面の形も
  // 変わるので、その面と第三の面の重なりも止める（提案の地物だけを見ていると見逃す）。
  it('共有頂点を動かして、提案の地物でない隣の面が第三の面に重なっても止める', () => {
    const { root: pair, a } = adjacentLeaves();
    // f-d は [3,5]×[2.5,4.5]。いまはどの面にも触れない。
    const d = squareLeaf('f-d', 'vd', 3, 2.5);
    const root = applyAddProposal(pair, { featureId: d.feature.id, anchorTime: T, snapshot: addSnapshot(d.feature, d.vertices) });

    // f-a を掴んで共有頂点 va-2 を (2,4) へ。f-a は f-d に触れないが、f-b の上の辺 (2,4)→(4,2) が f-d を横切る。
    const proposal = createEditProposal(a.feature.id, T, {
      feature: a.feature,
      vertices: [createVertex(asVertexId('va-2'), { lon: 2, lat: 4 })],
    });
    const result = bindingOver(root).startProcess(proposal);
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts.map((x) => x.id)).toEqual(['f-b__f-d']);
  });
});

describe('形を変える確定の関門（FR-32。自己交差と長さ 0 の辺）', () => {
  const YEAR = timePointYear(1000);
  const access = (root: DomainRoot) => ({
    getRoot: () => root,
    nextVertexId: () => asVertexId('unused-v'),
    nextRingId: () => asRingId('unused-r'),
  });
  const body = (id: string, lon: number, lat: number): Vertex =>
    createVertex(asVertexId(id), { lon, lat });
  const leafOf = (id: string, vertices: readonly string[], parentId?: string): LeafFeature =>
    createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(`${id}の名`, 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => asVertexId(v)))]),
      parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
    );
  const historyOf = (features: readonly (LeafFeature | LineFeature | ReturnType<typeof createAggregateFeature>)[], vertices: readonly Vertex[]) => ({
    featureId: features[0]!.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${String(features[0]!.id)}`), {
            features,
            vertices: createVertexStore(vertices),
          }),
          YEAR,
        ),
      ],
    },
  });

  /** 前の担当が再現した形: 州の輪郭の凹みの点 s を隣の国と共有する。s は動かないので、引くと輪が裏返る。 */
  function notchedCountry(): { root: DomainRoot; country: ReturnType<typeof createAggregateFeature> } {
    const country = createAggregateFeature(asFeatureId('国'), createBasicAttributes('国', 0, 9999), color);
    const state = leafOf('州', ['a', 'c', 'd', 's', 'e'], '国');
    const neighbour = leafOf('隣', ['s', 'n1', 'n2']);
    return {
      country,
      root: {
        ...emptyProject(),
        histories: [
          historyOf([country], []),
          historyOf(
            [state],
            [body('a', 0, 0), body('c', 10, 0), body('d', 10, 10), body('e', 0, 10), body('s', 2, 5)],
          ),
          historyOf([neighbour], [body('s', 2, 5), body('n1', -5, 4), body('n2', -5, 6)]),
        ],
      },
    };
  }

  it.each([
    ['国ごと', (a: Parameters<typeof createLiveEditBinding>[0]) => createLiveShapeEditBinding(a, UI_COMMAND_LABEL.FeatureMove)],
    ['素性の保存と同じ束ね', createLiveEditBinding],
  ] as const)('集約地物を不動の頂点の向こうへ引くと断り、理由を言う（%s）', (_name, create) => {
    const { root, country } = notchedCountry();
    const plan = planAggregateMove(country.id, featuresAt(root, YEAR));
    const moved = moveVertexSet(plan.movingVertexIds, verticesAt(root, YEAR), { dLon: 20, dLat: 0 });
    const result = create(access(root)).startProcess(
      createEditProposal(country.id, YEAR, buildSnapshot({ feature: country, vertices: moved })),
    );
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(editRejectionMessage(result)).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
  });

  it('B483: 相手の穴の輪が両頂点を引く場合も内部エラーではなく断る', () => {
    const corners = [
      ['o0', 0, 0], ['o1', 20, 0], ['o2', 20, 20], ['o3', 0, 20],
      ['s', 4, 4], ['t', 16, 4], ['h2', 16, 16], ['h3', 4, 16],
      ['a1', 8, 6], ['a2', 7, 8],
    ] as const;
    const vertices = corners.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat }));
    const outer = asRingId('outer');
    const parent = createLeafFeature(asFeatureId('with-hole'), createBasicAttributes('穴のある面', 0, 9999), color, createShape([
      createTerritoryRing(outer, ['o0','o1','o2','o3'].map(asVertexId)),
      createHoleRing(asRingId('hole'), ['s','h3','h2','t'].map(asVertexId), outer),
    ]));
    const inside = createLeafFeature(asFeatureId('inside'), createBasicAttributes('内側', 0, 9999), color,
      createShape([createTerritoryRing(asRingId('inside-ring'), ['s','a1','a2'].map(asVertexId))]));
    const root = {
      ...emptyProject(),
      histories: [
        historyOf([parent], vertices.slice(0, 8)),
        historyOf([inside], [vertices[4]!, ...vertices.slice(8)]),
      ],
    };
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(inside.id, YEAR, {
        feature: inside,
        vertices: [createVertex(asVertexId('s'), { lon: 16, lat: 4 })],
        sharePair: { dragged: asVertexId('s'), target: asVertexId('t') },
      }),
    );
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('同じ穴の輪の吸着を通した');
    expect(result.message).toBe(APP_STRINGS.vertexShareRefusedSameRing('穴のある面'));

    // 穴の別の角を既に引いていない面なら、角だけ接する吸着は可能。
    const unsharedId = asVertexId('inner-start');
    const freeInside = createLeafFeature(inside.id, inside.attributes, color,
      createShape([createTerritoryRing(asRingId('inside-ring'), [unsharedId, asVertexId('a1'), asVertexId('a2')])]));
    const freeRoot = { ...root, histories: [
      root.histories[0]!,
      historyOf([freeInside], [createVertex(unsharedId, { lon: 6, lat: 6 }), ...vertices.slice(8)]),
    ] };
    const allowed = createLiveShapeEditBinding(access(freeRoot), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(freeInside.id, YEAR, {
        feature: freeInside,
        vertices: [createVertex(unsharedId, { lon: 4, lat: 4 })],
        sharePair: { dragged: unsharedId, target: asVertexId('s') },
      }),
    );
    expect(allowed.status, allowed.status === PROCESS_STATUS.Rejected ? editRejectionMessage(allowed) : undefined).toBe(PROCESS_STATUS.Committed);
    if (allowed.status !== PROCESS_STATUS.Committed) throw new Error('別の面から穴の角への吸着を断った');
    const next = allowed.command.execute(freeRoot).state;
    expect(referencedVertexIds(featureByIdAt(next, YEAR, freeInside.id)!)).toContain(asVertexId('s'));
    expect(checkConsistency(next, getCalendar('gregorian')).inconsistencies).toEqual([]);

  });

  it('B483: 共有角を第3の面の角へ移すことはでき、両方の持ち主が新しい番号を引く', () => {
    const shared = body('s', 0, 0);
    const target = body('t', 0, 4);
    const a = leafOf('a', ['s','a1','a2']);
    const b = leafOf('b', ['s','b1','b2']);
    const c = leafOf('c', ['t','c1','c2']);
    const root = {
      ...emptyProject(),
      histories: [
        historyOf([a], [shared, body('a1', -12, -12), body('a2', -2, -12)]),
        historyOf([b], [shared, body('b1', 2, -12), body('b2', 12, -12)]),
        historyOf([c], [target, body('c1', 2, 8), body('c2', -2, 8)]),
      ],
    };
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(a.id, YEAR, {
        feature: a, vertices: [body('s', 0.1, 3.9)],
        sharePair: { dragged: shared.id, target: target.id },
      }),
    );
    expect(result.status, result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : undefined).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('第3の角への吸着を断った');
    const next = result.command.execute(root).state;
    for (const feature of [a, b, c]) {
      const ids = referencedVertexIds(featureByIdAt(next, YEAR, feature.id)!);
      expect(ids).toContain(target.id);
      expect(ids).not.toContain(shared.id);
    }
    expect(checkConsistency(next, getCalendar('gregorian')).inconsistencies).toEqual([]);
  });

  it('B483: 同じ文を持つ想定外の例外は内部エラーのまま', () => {
    expect(rejectionOfThrow(new Error('share pair collapses a ring: unknown'))).toMatchObject({
      status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.Internal,
    });
  });

  it('B483: 同じ線の2頂点を1つにする吸着には線の理由を返す', () => {
    const vs = [body('a', 0, 0), body('b', 5, 0), body('c', 8, 2)];
    const line = createLineFeature(asFeatureId('line'), createBasicAttributes('国境線', 0, 9999), color, vs.map((v) => v.id));
    const root = { ...emptyProject(), histories: [historyOf([line], vs)] };
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(line.id, YEAR, {
        feature: line, vertices: [body('a', 5, 0)],
        sharePair: { dragged: asVertexId('a'), target: asVertexId('b') },
      }),
    );
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (result.status !== PROCESS_STATUS.Rejected) throw new Error('同じ線の吸着を通した');
    expect(result.message).toBe(APP_STRINGS.vertexShareRefusedSameLine('国境線'));
  });

  it('B483: 同じ面の別の輪なら同じ頂点を両方が引ける（1本の輪に2回は並ばない）', () => {
    const vertices = [
      body('a', 0, 0), body('b', 10, 0), body('c', 5, 10),
      body('d', 12, 0), body('e', 20, 0), body('f', 16, 8),
    ];
    const face = createLeafFeature(asFeatureId('islands'), createBasicAttributes('両島', 0, 9999), color,
      createShape([
        createTerritoryRing(asRingId('left-ring'), ['a','b','c'].map(asVertexId)),
        createTerritoryRing(asRingId('right-ring'), ['d','e','f'].map(asVertexId)),
      ]));
    const root = { ...emptyProject(), histories: [historyOf([face], vertices)] };
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(face.id, YEAR, {
        feature: face, vertices: [body('d', 10, 0)],
        sharePair: { dragged: asVertexId('d'), target: asVertexId('b') },
      }),
    );
    expect(result.status, result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : undefined).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error('別の輪への吸着を断った');
    const next = result.command.execute(root).state;
    const changed = featureByIdAt(next, YEAR, face.id);
    if (changed?.kind !== 'leaf') throw new Error('面がない');
    expect(changed.shape.rings.map(r => r.vertexIds)).toEqual([
      ['a','b','c'].map(asVertexId), ['b','e','f'].map(asVertexId),
    ]);
    expect(checkConsistency(next, getCalendar('gregorian')).inconsistencies).toEqual([]);
  });

  it('動かせる量なら通る', () => {
    const { root, country } = notchedCountry();
    const plan = planAggregateMove(country.id, featuresAt(root, YEAR));
    const moved = moveVertexSet(plan.movingVertexIds, verticesAt(root, YEAR), { dLon: 1, dLat: 0 });
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(country.id, YEAR, buildSnapshot({ feature: country, vertices: moved })),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('共有頂点を動かして隣の面の輪郭が交わるなら、提案の地物でない隣の名前で断る', () => {
    const left = leafOf('左', ['p', 'q', 's']);
    const right = leafOf('右', ['s', 'x', 'y', 'z']);
    const root: DomainRoot = {
      ...emptyProject(),
      histories: [
        historyOf([left], [body('p', -10, 0), body('q', 0, 0), body('s', 0, 10)]),
        historyOf([right], [body('s', 0, 10), body('x', 1, 0), body('y', 10, 0), body('z', 10, 10)]),
      ],
    };
    const dragged = withVertexCoordinate(body('s', 0, 10), { lon: 5, lat: -5 });
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(left.id, YEAR, buildSnapshot({ feature: left, vertices: [dragged] })),
    );
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(editRejectionMessage(result)).toContain('「右の名」');
  });

  describe('重なりの板が出る引きでは、解決のあとの形だけを見る（B127）', () => {
    // 面を東へ 11 度引くと、共有頂点 s を引かれた隣の輪郭が交わり、面と隣も重なる。
    function crossingNeighbour() {
      const face = leafOf('面', ['s', 'c', 'd', 'e']);
      const neighbour = leafOf('隣', ['s', 'x', 'y', 'z', 't']);
      const faceBodies = [body('s', 0, 5), body('c', -5, 10), body('d', -10, 5), body('e', -5, 0)];
      const root: DomainRoot = {
        ...emptyProject(),
        histories: [
          historyOf([face], faceBodies),
          historyOf(
            [neighbour],
            [body('s', 0, 5), body('x', 1, 0), body('y', 10, 0), body('z', 10, 10), body('t', 1, 10)],
          ),
        ],
      };
      const moved = moveVertexSet(new Set(faceBodies.map((v) => v.id)), verticesAt(root, YEAR), { dLon: 11, dLat: 0 });
      const proposal = createEditProposal(face.id, YEAR, buildSnapshot({ feature: face, vertices: moved }));
      let n = 0;
      const live = {
        getRoot: () => root,
        nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
        nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
      };
      return { root, face, neighbour, proposal, binding: createLiveShapeEditBinding(live, UI_COMMAND_LABEL.FeatureMove) };
    }

    it('交わった形でも重なりがあれば板を出す。検査はしない', () => {
      const { binding, proposal, root } = crossingNeighbour();
      expect(ringShapeViolationsIntroduced(root, createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).ports.applyProposal(root, proposal))).not.toEqual([]);
      const result = binding.startProcess(proposal);
      expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    });

    it('交わった隣を削る解決は交差が消えるので確定する。確定した形に新しい傷は無い', () => {
      const { binding, proposal, root, face, neighbour } = crossingNeighbour();
      const paused = binding.startProcess(proposal);
      if (paused.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
      const result = applyToEnd(binding, proposal)(
        paused.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: face.id, adjustFeatureId: neighbour.id })),
      );
      expect(result.status).toBe(PROCESS_STATUS.Committed);
      if (result.status !== PROCESS_STATUS.Committed) return;
      expect(ringShapeViolationsIntroduced(root, result.state)).toEqual([]);
    });

    it('交わった隣を残す解決は交差が残るので断り、理由を言う。記録も取り消しの項目も作らない', () => {
      const { binding, proposal, root, face, neighbour } = crossingNeighbour();
      const paused = binding.startProcess(proposal);
      if (paused.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
      const result = applyToEnd(binding, proposal)(
        paused.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: neighbour.id, adjustFeatureId: face.id })),
      );
      expect(result.status).toBe(PROCESS_STATUS.Rejected);
      if (result.status !== PROCESS_STATUS.Rejected) return;
      expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
      // 板は `message` をそのまま出すので、どの面の形かをここで言う。
      expect(result.message).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
      expect(result.message).toContain('「隣の名」');
      // 面を残す選び方なら確定する（上の検査）。板の中では「動かしてください」ではなく、選び方を変える手を言う（B468）。
      expect(result.message).toBe(
        RING_HIERARCHY_GATE_STRINGS.refusedInResolution(
          RING_BREAK_PHRASE_TEXT.selfCross,
          RING_HIERARCHY_GATE_STRINGS.where('隣の名', formatTimePoint(YEAR)),
        ),
      );
      expect(root.histories).toHaveLength(2);
    });

    it('重なりを調べた後に根が替わっていたら、進み具合つきの適用は計算せず、結果を渡さない', () => {
      const { root: examined, proposal, face, neighbour } = crossingNeighbour();
      let root = examined;
      const binding = createLiveShapeEditBinding({ ...access(root), getRoot: () => root }, UI_COMMAND_LABEL.FeatureMove);
      const paused = binding.startProcess(proposal);
      if (paused.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
      const apply = binding.applyResolutionsWithProgressFor(proposal);
      root = { ...root };
      const finished = vi.fn();
      apply(
        paused.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: face.id, adjustFeatureId: neighbour.id })),
        { isCurrent: () => true, onProgress: () => undefined, onFinished: finished },
      );
      expect(finished.mock.calls).toEqual([[undefined]]);
    });

    it('進み具合つきの適用でも、同じ文で断る（追加の道具の画面が通る道）', async () => {
      const { binding, proposal, face, neighbour } = crossingNeighbour();
      const paused = binding.startProcess(proposal);
      if (paused.status !== PROCESS_STATUS.ConflictsPending) throw new Error('板が出ない');
      const result = await new Promise<ProcessResult<DomainRoot>>((done, fail) =>
        binding.applyResolutionsWithProgressFor(proposal)(
          paused.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: neighbour.id, adjustFeatureId: face.id })),
          {
            isCurrent: () => true,
            onProgress: () => undefined,
            onFinished: (value) => (value === undefined ? fail(new Error('stale')) : done(value)),
          },
        ),
      );
      if (result.status !== PROCESS_STATUS.Rejected) throw new Error('断られるはず');
      expect(result.message).toBe(
        RING_HIERARCHY_GATE_STRINGS.refusedInResolution(
          RING_BREAK_PHRASE_TEXT.selfCross,
          RING_HIERARCHY_GATE_STRINGS.where('隣の名', formatTimePoint(YEAR)),
        ),
      );
    });
  });

  it('頂点を隣の頂点の真上へ動かすと、長さ 0 の辺で断る', () => {
    const face = leafOf('面', ['a', 'b', 'c', 'd']);
    const root: DomainRoot = {
      ...emptyProject(),
      histories: [historyOf([face], [body('a', 0, 0), body('b', 10, 0), body('c', 10, 10), body('d', 0, 10)])],
    };
    const dragged = withVertexCoordinate(body('b', 10, 0), { lon: 10, lat: 10 });
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(face.id, YEAR, buildSnapshot({ feature: face, vertices: [dragged] })),
    );
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(editRejectionMessage(result)).toContain(RING_BREAK_PHRASE_TEXT.zeroLengthEdge);
  });

  it.each([
    ['継ぎ目で同じ点', [179, 180, 170], 0, -180, PROCESS_STATUS.Rejected],
    ['継ぎ目の別の点', [179, 180, 170], 0, -179.9999999, PROCESS_STATUS.Committed],
    ['隣でない終点と同じ点', [0, 10, 20], 0, 20, PROCESS_STATUS.Committed],
    ['既存の長さ 0 の辺はそのまま別の頂点を動かす', [0, 10, 10], 0, 2, PROCESS_STATUS.Committed],
    ['別の辺が直っても新しい長さ 0 の辺は断る', [0, 10, 10], 1, 0, PROCESS_STATUS.Rejected],
  ] as const)('B420: %s', (name, lons, movedIndex, to, status) => {
    const vertices = lons.map((lon, i) => body(`line-${i}`, lon, 0));
    const line = createLineFeature(asFeatureId('line'), createBasicAttributes(name, 0, 9999), color,
      vertices.map((v) => v.id));
    const root = { ...emptyProject(), histories: [historyOf([line], vertices)] };
    const moving = vertices[movedIndex]!;
    const dragged = withVertexCoordinate(moving, { lon: to, lat: 0 });
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(line.id, YEAR, buildSnapshot({ feature: line, vertices: [dragged] })),
    );
    expect(result.status).toBe(status);
    if (result.status === PROCESS_STATUS.Rejected) {
      expect(editRejectionMessage(result)).toContain(RING_BREAK_PHRASE_TEXT.lineZeroLengthEdge);
    }
  });

  it.each([
    ['もとから重なった辺を残す', 0, 0, false, PROCESS_STATUS.Committed],
    ['共有によって辺が新しく重なる', -3, 0, false, PROCESS_STATUS.Rejected],
    ['古い自己辺だけが吸着で付け替わる', -3, 2, true, PROCESS_STATUS.Committed],
    ['古い自己辺とは別の辺が新しく重なる', -3, 0, true, PROCESS_STATUS.Rejected],
  ] as const)('B420: 別の線の頂点との共有: %s', (_case, startLon, nextLon, repeated, status) => {
    const a = body('a', startLon, 0);
    const b = body('b', nextLon, 0);
    const c = body('c', 0, 0);
    const d = body('d', 10, 0);
    const e = body('e', 0, 10);
    const line = (id: string, vertices: readonly Vertex[]) => createLineFeature(
      asFeatureId(id), createBasicAttributes(id, 0, 9999), color, vertices.map((v) => v.id),
    );
    const west = line('west', repeated ? [a, a, b, d] : [a, b, d]);
    const north = line('north', [c, e]);
    const root = { ...emptyProject(), histories: [historyOf([west], [a, b, d]), historyOf([north], [c, e])] };
    expect(checkConsistency(root, getCalendar('gregorian')).inconsistencies).toEqual([]);
    const snapshot: FeatureSnapshot = {
      feature: west, vertices: [withVertexCoordinate(a, { lon: 0, lat: 0.01 })],
      sharePair: { dragged: a.id, target: c.id },
    };
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(west.id, YEAR, snapshot),
    );
    expect(result.status, result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : undefined)
      .toBe(status);
    if (result.status === PROCESS_STATUS.Rejected) {
      expect(editRejectionMessage(result)).toContain(RING_BREAK_PHRASE_TEXT.lineZeroLengthEdge);
    }
    if (result.status !== PROCESS_STATUS.Committed) return;
    const after = result.command.execute(root).state;
    const stored = featureByIdAt(after, YEAR, west.id);
    expect(stored).toMatchObject({ vertexIds: repeated ? [c.id, c.id, b.id, d.id] : [c.id, b.id, d.id] });
    expect(verticesAt(after, YEAR).byId.get(c.id)?.coordinate).toEqual(c.coordinate);
    expect(verticesAt(after, YEAR).byId.get(b.id)?.coordinate).toEqual(b.coordinate);
  });

  it.each([
    ['同じ頂点を 2 度続けて引く角だけを動かす', ['a'], [0, 1], PROCESS_STATUS.Committed],
    ['線の全体を動かす', ['a', 'b', 'd'], [0, 1], PROCESS_STATUS.Committed],
    ['動かした角が隣の角に重なる', ['a'], [2, 0], PROCESS_STATUS.Rejected],
  ] as const)('B420: 同じ頂点が 2 度続く線の角を、番号を付け替えて動かす: %s', (_case, moved, [dLon, dLat], status) => {
    const bodies = new Map([['a', [0, 0]], ['b', [2, 0]], ['d', [10, 0]]] as const);
    const vertices = [...bodies].map(([id, [lon, lat]]) => body(id, lon, lat));
    const line = createLineFeature(
      asFeatureId('line'), createBasicAttributes('線', 0, 9999), color, ['a', 'a', 'b', 'd'].map(asVertexId),
    );
    const root = { ...emptyProject(), histories: [historyOf([line], vertices)] };
    const snapshot: FeatureSnapshot = {
      feature: line,
      vertices: moved.map((id) => body(`${id}-moved`, bodies.get(id)![0] + dLon, bodies.get(id)![1] + dLat)),
      movedVertexRenames: new Map(moved.map((id) => [asVertexId(id), asVertexId(`${id}-moved`)])),
    };
    const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.FeatureMove).startProcess(
      createEditProposal(line.id, YEAR, snapshot),
    );
    expect(result.status, result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : undefined).toBe(status);
  });

  it('もとから交差している面の名前を直すのは止めない', () => {
    const face = leafOf('面', ['a', 'b', 'c', 'd']);
    const root: DomainRoot = {
      ...emptyProject(),
      histories: [historyOf([face], [body('a', 0, 0), body('b', 10, 10), body('c', 10, 0), body('d', 0, 10)])],
    };
    const renamed = { ...face, attributes: createBasicAttributes('新しい名前', 0, 9999) };
    const result = createLiveEditBinding(access(root)).startProcess(
      createEditProposal(face.id, YEAR, buildSnapshot({ feature: renamed, vertices: [] })),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('確定の手続きの入口の関門（読み込みの間。B120）', () => {
  it('関門が理由を返す間は、どの束ねも手続きへ入らず断り、外せば通る', () => {
    const { feature, vertices } = squareLeaf('face', 'v', 0, 0);
    const root = emptyProject();
    const access = {
      getRoot: () => root,
      nextVertexId: () => asVertexId('unused-v'),
      nextRingId: () => asRingId('unused-r'),
    };
    const binding = createLiveAddBinding(access);
    const proposal = createEditProposal(feature.id, timePointYear(1000), addSnapshot(feature, vertices));
    const release = setConsistencyProcessGate(() => '読み込みの間です');
    try {
      const refused = binding.startProcess(proposal);
      expect(refused.status).toBe(PROCESS_STATUS.Rejected);
      if (refused.status === PROCESS_STATUS.Rejected) {
        expect(refused.message).toBe('読み込みの間です');
        expect(refused.kind).toBe(REJECTION_KIND.ConstraintViolation);
      }
    } finally {
      release();
    }
    expect(binding.startProcess(proposal).status).toBe(PROCESS_STATUS.Committed);
  });
});

describe('ドラッグ中の拘束は予告で、確定の守りは重なりの検出（B163 / 教訓 5.102）', () => {
  it('拘束を通り抜けた頂点の移動でも、確定では重なりの検出が板で止め、記録は変わらない', async () => {
    const { PointerDispatcher } = await import('./map/PointerDispatcher');
    const { POINTER_BUTTON } = await import('./map/dispatch');
    const { createEditSessionPort } = await import('./map/edit-session-adapter');
    const { buildEditSnapshot, ringIdForLeafVertex } = await import('./map/edit-session-snapshot');
    const { createLiveEditBinding } = await import('./consistency-binding');
    const { RELEASE_OUTCOME } = await import('../domain/editing/index');
    const { NO_MODIFIERS } = await import('./map/ports');
    const { vertexHit } = await import('../domain/selection');
    const { EDIT_MODE } = await import('./state/session');

    // A は (0,0)-(2,2)、T は (4,0)-(6,2)。拘束（neighboursAt）を渡さない = 滑りが何も止めない状態。
    const a = squareLeaf('f-a', 'va', 0, 0);
    const t = squareLeaf('f-t', 'vt', 4, 0);
    let root: DomainRoot = applyAddProposal(emptyProject(), {
      featureId: a.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(a.feature, a.vertices),
    });
    root = applyAddProposal(root, {
      featureId: t.feature.id,
      anchorTime: timePointYear(1000),
      snapshot: addSnapshot(t.feature, t.vertices),
    });
    const before = root;
    const time = timePointYear(1000);
    const dragged = a.vertices[2]!.id; // A の (2,2)

    const editBinding = createLiveEditBinding({ getRoot: () => root });
    const ctx = { getRoot: () => root, getTime: () => time };
    let status = '';
    const editSession = createEditSessionPort<DomainRoot>({
      screenToWorld: (p) => ({ lon: p.x, lat: p.y }),
      ringIdForVertex: (hit) => ringIdForLeafVertex(ctx, hit.featureId, hit.vertexId),
      featureMoveAllowed: () => false,
      anchorTime: () => time,
      currentState: () => root,
      startProcessFor: () => (proposal, onFinished) => onFinished(editBinding.startProcess(proposal)),
      buildSnapshot: (session) => buildEditSnapshot(ctx, session),
      onReleased: (outcome) => {
        if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
        status = outcome.result.status;
        if (outcome.result.status === PROCESS_STATUS.Committed) {
          root = outcome.result.command.execute(root).state;
        }
      },
    });
    const dispatcher = new PointerDispatcher({
      getMode: () => EDIT_MODE.Edit,
      camera: {
        read: () => ({
          camera: { centerLon: 0, centerLat: 0, zoom: 1 },
          viewport: { widthCss: 800, heightCss: 600, devicePixelRatio: 1 },
        }),
        write: () => {},
      },
      hitTester: { hitTest: () => vertexHit(a.feature.id, dragged) },
      selection: { start: () => {}, move: () => {}, end: () => {}, cancel: () => {} },
      editSession,
      add: { press: () => {} },
      contextMenu: { request: () => {} },
    });
    const ptr = (x: number, y: number) => ({
      pointerId: 1,
      x,
      y,
      button: POINTER_BUTTON.Left,
      modifiers: NO_MODIFIERS,
    });
    // (2,2) を (6,2) へ。A の辺 (2,0)-(6,2) が T の中を通る。
    dispatcher.pointerDown(ptr(2, 2));
    dispatcher.pointerMove({ ...ptr(6, 2), button: POINTER_BUTTON.Left });
    dispatcher.pointerUp(ptr(6, 2));

    expect(status).toBe(PROCESS_STATUS.ConflictsPending);
    expect(root).toBe(before);
  });
});
