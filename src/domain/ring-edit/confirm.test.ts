// U25 — the confirm path into U13's single integrity pipeline (FR-57 / FR-59 /
// FR-61〜63 / FR-73 / FR-94, 受け入れ基準 6 / 8).

import { describe, expect, it } from 'vitest';
import { type Command } from '../command/command';
import { createCommandResult } from '../command/result';
import {
  PROCESS_STATUS,
  type ConsistencyPorts,
} from '../consistency/types';
import { RELEASE_OUTCOME, type FeatureSnapshot } from '../editing/edit-flow';
import { timePointYear } from '../time/time-point';
import { RING_ADD_MODE } from './auto-mode';
import { RING_COMMAND_STATUS, addRing, deleteTerritoryRing, RING_DELETE_OUTCOME } from './commands';
import {
  confirmRingEdit,
  snapshotForDeletedFeature,
  snapshotForLeaf,
} from './confirm';
import { coord, idPorts, rid, squareLeaf } from './fixtures';

// 検査用の小さな状態。いまの写しだけを持つ。
interface TestState {
  readonly snapshot: FeatureSnapshot | null;
}

/** 競合なしで確定する手続きの差し替え。 */
function passThroughPorts(): ConsistencyPorts<TestState, FeatureSnapshot> {
  return {
    applyProposal: (_current, proposal) => ({ snapshot: proposal.snapshot }),
    checkTime: () => ({ ok: true }),
    checkConstraints: () => [],
    detectSpatial: () => [],
    applyResolution: (state) => state,
    makeCommand: (baseline, finalState): Command<TestState> => ({
      label: '穴・飛び地',
      execute: () => ({ state: finalState, result: createCommandResult({}) }),
      undo: () => ({ state: baseline, result: createCommandResult({}) }),
      redo: () => ({ state: finalState, result: createCommandResult({}) }),
    }),
  };
}

describe('confirmRingEdit — drives the single pipeline (FR-61)', () => {
  it('a real change commits as ONE command, recording the anchor time', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(feature, RING_ADD_MODE.Hole, [coord(40, 40), coord(60, 40), coord(50, 60)], vertices, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;

    const anchorTime = timePointYear(1500);
    const outcome = confirmRingEdit<TestState>({
      snapshot: snapshotForLeaf(res.feature, res.vertices),
      anchorTime,
      current: { snapshot: null },
      ports: passThroughPorts(),
      changed: true,
    });

    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    // FR-57: the proposal carries the current timeline time as the anchor.
    expect(outcome.proposal.anchorTime).toEqual(anchorTime);
    expect(outcome.result.status).toBe(PROCESS_STATUS.Committed);
  });

  it('a no-op confirm (changed:false) records NO history (教訓 5.24)', () => {
    const { feature } = squareLeaf();
    const outcome = confirmRingEdit<TestState>({
      snapshot: snapshotForLeaf(feature, []),
      anchorTime: timePointYear(1500),
      current: { snapshot: null },
      ports: passThroughPorts(),
      changed: false,
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.NoOp);
  });

  it('a territory-delete that empties the leaf confirms an indivisible deletion', () => {
    const { feature, vertices } = squareLeaf();
    const del = deleteTerritoryRing(feature, rid('T0'), vertices);
    expect(del.kind).toBe(RING_DELETE_OUTCOME.FeatureDeleted);
    if (del.kind !== RING_DELETE_OUTCOME.FeatureDeleted) return;
    const outcome = confirmRingEdit<TestState>({
      snapshot: snapshotForDeletedFeature(feature.id),
      anchorTime: timePointYear(1500),
      current: { snapshot: null },
      ports: passThroughPorts(),
      changed: true,
    });
    expect(outcome.kind).toBe(RELEASE_OUTCOME.Processed);
    if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
    expect(outcome.proposal.snapshot.deletedFeatureId).toBe(feature.id);
  });
});

