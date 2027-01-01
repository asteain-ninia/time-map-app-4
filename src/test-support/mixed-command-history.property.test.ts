// 実際の確定用の束ねを Node から呼び出し、画面や模擬の命令を通さずに記録を往復させる。間違っていても
// 一貫している状態（動かした頂点の書き置きの向きを逆にする、同じ年の書き置きをまとめない、全部の年の削除で
// 書き置きを全部落とす、の 3 通り）はこの検査では検出できない。第 53 キューでは、常駐の履歴と、確定ごとに
// ZIP を開き直す記録を並べて実行する。実際に記録を変える操作を 20〜40 回数え、対象のない操作や取り消せる
// 無変更は、別の空いた区画の追加へ置き換える。画面でファイルを開き直しても取り消し履歴が保たれるかどうかは
// 検査しておらず、常駐の履歴だけをすべて往復させる。

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createHistory, execute, undo, redo, canUndo, canRedo } from '../domain/command/index';
import { serialize, manifestToProject, projectsEqual, checkConsistency } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';
import type { DomainRoot } from '../ui/consistency-context';
import { add, kinds, longKinds, prepare, type Kind, type Op } from './mixed-operations';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const opArb = fc.record({
  kind: fc.constantFrom(...kinds),
  target: fc.nat({ max: 15 }),
  year: fc.constantFrom(1000, 1000, 1000, 1010, 1020, 1030),
});
const empty = (): DomainRoot => ({
  histories: [],
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});
type Snapshot = ReturnType<typeof serialize>;
// Serialize makes a copy; clone separately so the test would detect mutation of
// the returned manifest or of the retained pre-edit project, not just compare aliases.
const recorded = (root: DomainRoot): Snapshot => structuredClone(serialize(root));
function equalRecord(root: DomainRoot, expected: Snapshot) {
  expect(serialize(root)).toEqual(expected);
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

/**
 * 直前の ZIP を開いた別のルート（DomainRoot）でも、同じ操作と確定可否を確認する。常駐側だけに履歴を
 * 保つため、画面でファイルを開き直すと Undo が消える話とは区別する。
 */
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
      gridOpacity: 0.5, gridEmphasisColor: '#13579b', gridEmphasisOpacity: 0.25, baseMapId: '@preset/equirectangular-world', areaLabelOccupancyThreshold: 0.3,
      newAreaAutoColorDefault: false, customPalette: ['#446688'], zoomMin: 1, zoomMax: 50,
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
    const parameters = { seed: fcSeed(seed), numRuns: 180, verbose: true };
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
    const params = { seed: fcSeed(seed), numRuns: 80, verbose: true };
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
