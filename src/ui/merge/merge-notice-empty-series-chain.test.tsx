// 同じ結合の操作列に、空の予告も現在年の和から作る版と、和を省く版を当てる。
import { isAreaFeature } from '../../domain/feature';
import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import type { Command } from '../../domain/command/command';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import * as leafUnion from '../../domain/merge/leaf-union';
import { MERGE_STATUS, propertyNew, toMergeEditProposal } from '../../domain/merge/index';
import { serialize } from '../../domain/persistence/serialize';

import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { calendar, hist, issues, project, reopen, Y } from '../fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type Face } from '../fixtures-world-circling';
import { featuresAt, verticesAt } from '../live-lookup';
import { mergeLaterNotice } from './merge-later-anchors-notice';
import { mergeOnScreen } from '../../test-support/screen-proposals';

const switchPlan = vi.hoisted(() => ({ full: false }));
vi.mock('../../domain/merge/result-series', async (importActual) => {
  const actual = await importActual<typeof import('../../domain/merge/result-series')>();
  return {
    ...actual,
    previewMergeResultSeries: (...args: Parameters<typeof actual.previewMergeResultSeries>) =>
      switchPlan.full ? actual.previewMergeResultSeries(args[0], args[1], args[2], args[3]) : actual.previewMergeResultSeries(...args),
  };
});

const rng = (seed: number) => () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const entry = (f: Face, year: number, end?: number) => ({
  year, ...(end === undefined ? {} : { end }), features: [f.feature], vertices: f.vertices,
});
function material(seed: number): DomainRoot {
  const a = face('A', seed % 4 === 1 ? box(-160, 50, -140, 70) : circle(60, N));
  const b = face('B', box(-130, 35, -110, 60));
  const c = face('C', seed % 4 === 0 ? circle(-60, S) : box(170, -50, -170, -35));
  const d = face('D', box(-40, 0, -20, 20));
  const e = face('E', box(60, 0, 80, 20));
  if (seed % 3 === 0) return project([a, b, c, d, e].map(oneYear));
  const moved = face('B', box(-130, 30, -110, 60));
  const renamed = { ...d, feature: { ...d.feature, attributes: { ...d.feature.attributes, name: '後の名' } } };
  return project([
    oneYear(a),
    hist('B', [entry(b, 1000), entry(moved, 1100)]),
    hist('C', [entry(c, 1000, 1200), ...(seed % 2 === 0 ? [entry(c, 1300)] : [])]),
    hist('D', [entry(d, 1000), entry(renamed, 1100)]),
    hist('E', [entry(e, 1000, 1200)]),
  ]);
}

function run(seed: number, full: boolean) {
  switchPlan.full = full;
  let root = material(seed);
  let n = 0;
  const next = rng(seed);
  const ids = {
    nextFeatureId: () => asFeatureId(`m${n++}`),
    nextVertexId: () => asVertexId(`mv${n++}`),
    nextRingId: () => asRingId(`mr${n++}`),
  };
  const undo: Command<DomainRoot>[] = [], redo: Command<DomainRoot>[] = [];
  const rows: unknown[] = [];
  let notices = 0, calls = 0, empty = 0, commits = 0, rejects = 0, undoes = 0, redoes = 0;
  const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
  try {
    for (let step = 0; step < 10; step += 1) {
      const year = Y(seed % 3 === 0 ? 1000 : [1000, 1050, 1100, 1250, 1350][Math.floor(next() * 5)]!);
      const operation = Math.floor(next() * 6);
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
      } else {
        const features = featuresAt(root, year);
        const store = verticesAt(root, year);
        const areas = features.filter(isAreaFeature);
        const first = areas[Math.floor(next() * areas.length)]!;
        const others = features.filter((f) => f.id !== first.id);
        const second = others[Math.floor(next() * others.length)];
        const targets = second === undefined || operation === 5 ? [first.id] : [first.id, second.id];
        let said;
        if (targets.length === 2) {
          unite.mockClear();
          said = mergeLaterNotice(root.histories, features, targets, year, calendar);
          notices += 1;
          calls += unite.mock.calls.length;
          if (unite.mock.calls.length === 0) empty += 1;
        }
        const built = mergeOnScreen(root, year, {
          features, vertices: store, targetIds: targets, parentDecision: parentNone,
          propertyDecision: propertyNew({ attributes: createBasicAttributes('結果', 0, 9999), color: first.color }),
          ids,
        });
        if (built.status === MERGE_STATUS.Rejected) {
          rejects += 1;
          outcome = { targets, said, status: built.status, reason: built.kind, message: built.message };
        } else {
          const result = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId })
            .startProcess(toMergeEditProposal(built.proposal, year));
          if (result.status === PROCESS_STATUS.Committed) {
            root = result.state;
            undo.push(result.command);
            redo.length = 0;
            commits += 1;
            outcome = { targets, said, status: result.status };
          } else if (result.status === PROCESS_STATUS.Rejected) {
            rejects += 1;
            outcome = { targets, said, status: result.status, reason: result.kind, message: result.message };
          } else {
            outcome = { targets, said, status: result.status, conflicts: result.conflicts, trial: serialize(result.trialState) };
          }
        }
      }
      const saved = serialize(root);
      expect(issues(root)).toEqual([]);
      expect(serialize(reopen(root))).toEqual(saved);
      rows.push({ year, operation, outcome, saved });
    }
  } finally {
    unite.mockRestore();
  }
  return { rows, notices, calls, empty, commits, rejects, undoes, redoes };
}

it('結合予告の和を省いた前後で、乱数の操作列の予告・確定内容・断りの文が同じ', () => {
  const beforeHash = createHash('sha256'), afterHash = createHash('sha256');
  const counts = { notices: 0, oldCalls: 0, newCalls: 0, empty: 0, commits: 0, rejects: 0, undoes: 0, redoes: 0 };
  try {
    for (let seed = 1; seed <= 48; seed += 1) {
      const { calls: oldCalls, empty: oldEmpty, ...before } = run(seed, true);
      const { calls: newCalls, empty, ...after } = run(seed, false);
      expect(oldEmpty).toBe(0);
      expect(after, `seed=${seed}`).toEqual(before);
      beforeHash.update(JSON.stringify(before));
      afterHash.update(JSON.stringify(after));
      counts.oldCalls += oldCalls;
      counts.newCalls += newCalls;
      counts.empty += empty;
      for (const key of ['notices', 'commits', 'rejects', 'undoes', 'redoes'] as const) counts[key] += after[key];
    }
  } finally {
    switchPlan.full = false;
  }
  const hash = afterHash.digest('hex');
  expect(hash).toBe(beforeHash.digest('hex'));
  console.info('Q114 notice comparison', hash, counts);
  expect(counts.notices).toBeGreaterThan(100);
  expect(counts.commits).toBeGreaterThan(50);
  expect(counts.rejects).toBeGreaterThan(50);
  expect(counts.undoes).toBeGreaterThan(5);
  expect(counts.redoes).toBeGreaterThan(0);
  expect(counts.oldCalls - counts.newCalls).toBeGreaterThan(50);
}, 120_000);
