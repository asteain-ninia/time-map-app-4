// 分割・結合・穴あけの画面と同じ確定処理の入口で、検算を毎回行う版と、読み直した結果が一致すれば
// 省く版を比べる。
import { describe, expect, it, vi } from 'vitest';

import { parentNone } from '../domain/affiliation/decision';
import { createBasicAttributes } from '../domain/attributes';
import type { Command } from '../domain/command/command';
import { PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { DRILL_STATUS, toEditProposal as drillEdit } from '../domain/drill/index';
import { FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import {
  checkSplittable, createClosedKnifeLine, createInheritanceChoiceAt,
  createOpenKnifeLine, prepareSplit, SPLIT_CHECK_STATUS, toEditProposal as splitEdit,
} from '../domain/knife/index';
import { PROPERTY_DECISION } from '../domain/merge/decision';
import { MERGE_STATUS, toMergeEditProposal } from '../domain/merge/index';
import { serialize } from '../domain/persistence/serialize';
import { shapeCirclesWorld } from '../domain/ring';
import { createVertexStore } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';

import { createLiveDrillBinding, createLiveKnifeBinding, createLiveMergeBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { issues, project, reopen, Y } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { drillOnScreen, mergeOnScreen, splitOnScreen } from '../test-support/screen-proposals';

const switching = vi.hoisted(() => ({ legacy: false, calls: 0 }));
vi.mock('../domain/world-ring/world-land', async (importActual) => {
  const actual = await importActual<typeof import('../domain/world-ring/world-land')>();
  return {
    ...actual,
    shapeKeepsWorldLand: (...args: Parameters<typeof actual.shapeKeepsWorldLand>): boolean => {
      switching.calls += 1;
      if (!switching.legacy) return actual.shapeKeepsWorldLand(...args);
      const [shape, vertices, area] = args;
      const recorded = resolveWorldArea(shape, createVertexStore(vertices));
      return recorded !== undefined && actual.isCalculable(recorded) && actual.sameWorldLand(recorded, area);
    },
  };
});

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const material = (seed: number): DomainRoot => {
  const side = seed % 2 === 0 ? N : S;
  const sign = side === N ? 1 : -1;
  return project([
    face('A', seed % 3 === 0 ? { at: [], side: N } : circle(40 * sign, side),
      [box(80, 50 * sign - 3, 90, 50 * sign + 3)]),
    ...(seed % 3 === 0 ? [] : [face('B', box(-40, 40 * sign - (sign === 1 ? 15 : 0), -20, 40 * sign + (sign === -1 ? 15 : 0)))]),
  ].map(oneYear));
};

function run(seed: number, legacy: boolean) {
  switching.legacy = legacy;
  switching.calls = 0;
  const next = random(seed);
  let root = material(seed);
  const rows: unknown[] = [];
  const undo: Command<DomainRoot>[] = [], redo: Command<DomainRoot>[] = [];
  let commits = 0, rejects = 0, undoes = 0, redoes = 0;
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`Q${n++}`),
    nextVertexId: () => asVertexId(`qv${n++}`),
    nextRingId: () => asRingId(`qr${n++}`),
  };
  const sign = seed % 2 === 0 ? 1 : -1;
  const year = Y(1000);
  const accept = (result: ProcessResult<DomainRoot>) => {
    if (result.status === PROCESS_STATUS.Committed) {
      root = result.state;
      undo.push(result.command);
      redo.length = 0;
      commits += 1;
      return { status: result.status };
    }
    if (result.status === PROCESS_STATUS.Rejected) {
      rejects += 1;
      return { status: result.status, kind: result.kind, message: result.message };
    }
    return { status: result.status, conflicts: result.conflicts, trial: serialize(result.trialState) };
  };
  const refusal = (status: string, message: string, reason: string) => {
    rejects += 1;
    return { status, message, reason };
  };
  for (let step = 0; step < 12; step += 1) {
    const leaves = featuresAt(root, year).filter((f): f is LeafFeature => f.kind === FEATURE_KIND.Leaf);
    const circling = leaves.filter((f) => shapeCirclesWorld(f.shape));
    const target = circling[Math.floor(next() * circling.length)] ?? leaves[Math.floor(next() * leaves.length)]!;
    const others = leaves.filter((f) => f.id !== target.id);
    const peer = others[Math.floor(next() * others.length)];
    const lon = (Math.floor(next() * 18) - 9) * 20 + (seed % 4 === 0 ? 170 : 0);
    const lat = sign * (next() < 0.7 ? 55 : 25);
    const region: LonLat[] = [[lon, lat - 4], [lon + 10, lat - 4], [lon + 10, lat + 4], [lon, lat + 4]];
    const coords = region.map(([x, y]) => createCoordinate(x, y));
    const props = { attributes: createBasicAttributes('新', 0, 9999), color: target.color };
    const operation = Math.floor(next() * 6);
    const ports = { getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId };
    let outcome: unknown;
    if (operation === 0 && undo.length > 0) {
      const command = undo.pop()!;
      root = command.undo(root).state;
      redo.push(command);
      undoes += 1;
      outcome = 'undo';
    } else if (operation === 1 && redo.length > 0) {
      const command = redo.pop()!;
      root = command.redo(root).state;
      undo.push(command);
      redoes += 1;
      outcome = 'redo';
    } else if ((operation === 2 || operation === 1) && peer !== undefined) {
      const built = mergeOnScreen(root, year, {
        features: leaves, vertices: verticesAt(root, year), targetIds: [target.id, peer.id],
        parentDecision: parentNone, propertyDecision: { kind: PROPERTY_DECISION.New, properties: props }, ids,
      });
      outcome = built.status === MERGE_STATUS.Proposal
        ? accept(createLiveMergeBinding(ports).startProcess(toMergeEditProposal(built.proposal, year)))
        : refusal(built.status, built.message, built.kind);
    } else if (operation === 3 || operation === 4) {
      const line = operation === 3 ? createClosedKnifeLine(coords) : createOpenKnifeLine([
        createCoordinate(lon, sign * 20), createCoordinate(lon, sign * 80),
        createCoordinate(lon + 10, sign * 80), createCoordinate(lon + 10, sign * 20),
      ]);
      const store = verticesAt(root, year);
      const check = checkSplittable(target, store, line);
      if (check.status !== SPLIT_CHECK_STATUS.Splittable) {
        outcome = refusal(check.status, check.message, check.reason);
      } else {
        const result = prepareSplit(target, store, line).result!;
        const proposal = splitOnScreen(root, year, { target, store: store.byId, result,
          choice: createInheritanceChoiceAt(Math.floor(next() * (result.pieces?.length ?? 2))),
          nonInherited: props, ids });
        outcome = accept(createLiveKnifeBinding(ports).startProcess(splitEdit(proposal, year)));
      }
    } else {
      const built = drillOnScreen(root, { target, store: verticesAt(root, year), region: coords,
        editBaseTime: year, newProperties: props, ids });
      outcome = built.status === DRILL_STATUS.Drilled
        ? accept(createLiveDrillBinding(ports).startProcess(drillEdit(built.proposal, year)))
        : refusal(built.status, built.message, built.reason);
    }
    const saved = serialize(root);
    expect(issues(root)).toEqual([]);
    expect(serialize(reopen(root))).toEqual(saved);
    rows.push({ operation, target: target.id, peer: peer?.id, region, outcome, saved });
  }
  return { rows, calls: switching.calls, commits, rejects, undoes, redoes };
}

describe('世界を一周する土地の保存値と断りの文', () => {
  it('乱数の操作列を検算の前後で比べ、番号と並びを含む全記録が一致する', () => {
    const counts = { calls: 0, commits: 0, rejects: 0, undoes: 0, redoes: 0 };
    try {
      for (let seed = 1; seed <= 64; seed += 1) {
        const before = run(seed, true);
        const after = run(seed, false);
        expect(after, `seed=${seed}`).toEqual(before);
        for (const key of Object.keys(counts) as (keyof typeof counts)[]) counts[key] += after[key];
      }
    } finally {
      switching.legacy = false;
    }
    console.info("Q114 comparison", counts);
    expect(counts.calls).toBeGreaterThan(50);
    expect(counts.commits).toBeGreaterThan(50);
    expect(counts.rejects).toBeGreaterThan(10);
    expect(counts.undoes).toBeGreaterThan(5);
    expect(counts.redoes).toBeGreaterThan(0);
  }, 120_000);
});
