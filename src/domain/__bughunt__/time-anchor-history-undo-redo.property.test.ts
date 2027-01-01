// time-anchor-history-undo-redo の検査 1/3。全体の説明と共有の生成器は time-anchor-history-undo-redo.arbitraries.ts。
// ファイル単位でしか並列に分配されないので割ってある。

import { describe, it } from 'vitest';

import { expect } from '../../test-support/fast-expect';
import fc from 'fast-check';
import { createAnchor } from '../anchor';
import {
  changeStart,
  createAnchorEntry,
  deleteAnchor,
  effectiveEnd,
  setEnd,
  withEntryEnd,
  type AnchorSeries,
} from '../anchor-series';
import { applyPastEdit } from '../anchor-series';
import { anchorSeriesArb, makeAnchor, makeSnapshot } from '../anchor-series.arbitraries';
import { type Command } from '../command/command';
import { canUndo, createHistory, execute, redo, undo, withLimit, type History } from '../command/history';
import { createCompositeCommand } from '../command/command';
import { asAnchorId } from '../ids';
import { timePointYear } from '../time/time-point';
import { compare } from '../time/normalized';
import {
  type Model,
  NUM_RUNS,
  NUM_RUNS_24001,
  NUM_RUNS_24002,
  NUM_RUNS_24003,
  NUM_RUNS_24004,
  NUM_RUNS_4002,
  NUM_RUNS_4004,
  SEED,
  SEED_24001,
  SEED_24002,
  SEED_24003,
  SEED_24004,
  SEED_4002,
  SEED_4004,
  type SeriesPair,
  actionArb,
  applyEdit,
  applyMixedEdit,
  applyRichEdit,
  assertPairInvariants,
  assertRichStepInvariants,
  assertStepInvariants,
  boundedActionArb,
  cal,
  editOpArb,
  entrySnapshotView,
  expectAggregateForestValid,
  expectAllInvariants,
  expectHistoryMatchesModel,
  expectProbeSelectionValid,
  expectRichSaveLoadIdentity,
  expectRingHierarchyValid,
  expectSaveLoadIdentity,
  expectSelectionValid,
  makePairCommand,
  makeSeriesCommand,
  mixedActionArb,
  mixedAnchorSeriesArb,
  mixedEditOpArb,
  modelExecute,
  modelRedo,
  modelUndo,
  modelWithLimit,
  nonTargetEntriesEqual,
  pairActionArb,
  probeTimeArb,
  richAnchorSeriesArb,
  seriesViewEqual,
  viewPair,
  readSeries,
  viewSeries,
} from './time-anchor-history-undo-redo.arbitraries';

describe('time-anchor + history undo/redo — invariants under random edit streams', () => {
  it('every history state (after edit/undo/redo) satisfies all invariants', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(actionArb, { maxLength: 24 }),
        (initial, actions) => {
          assertStepInvariants(initial);

          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op) {
              const before = history.state;
              const after = applyEdit(before, action.op);
              if (after === undefined) continue;
              history = execute(
                history,
                makeSeriesCommand(action.op.kind, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('metamorphic: undo ∘ execute restores the exact pre-execute state', () => {
    fc.assert(
      fc.property(anchorSeriesArb(cal), editOpArb, (initial, op) => {
        const history0 = createHistory(initial, 50);
        const after = applyEdit(history0.state, op);
        if (after === undefined) return;
        const executed = execute(
          history0,
          makeSeriesCommand(op.kind, history0.state, after),
        ).history;
        expect(viewSeries(executed.state)).toEqual(viewSeries(after));
        const undone = undo(executed).history;
        expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
        const redone = redo(undone).history;
        expect(viewSeries(redone.state)).toEqual(viewSeries(after));
      }),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('metamorphic: undoing every executed edit returns to the root state', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 16 }),
        (initial, ops) => {
          let history = createHistory(initial, 100);
          let pushed = 0;
          for (const op of ops) {
            const after = applyEdit(history.state, op);
            if (after === undefined) continue;
            history = execute(
              history,
              makeSeriesCommand(op.kind, history.state, after),
            ).history;
            pushed += 1;
          }
          for (let i = 0; i < pushed; i += 1) {
            history = undo(history).history;
          }
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('metamorphic: save ∘ load == identity for any reachable series', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 16 }),
        (initial, ops) => {
          let s = initial;
          for (const op of ops) {
            const after = applyEdit(s, op);
            if (after !== undefined) s = after;
          }
          expectSaveLoadIdentity(s);
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });

  it('op ∘ inverse-op == identity: setEnd(end) then setEnd(null) round-trips through normalize', () => {
    // 終端を付けると、より新しい錨に合わせて短くされることがある。付けた終端を外せば、
    // 元の開いた形に戻ることを見る。
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.nat(),
        fc.integer({ min: -600, max: 600 }),
        (initial, targetN, endYear) => {
          const target = initial.entries[targetN % initial.entries.length]!;
          const cleared = setEnd(initial, target.anchor.id, null, cal);
          if (!cleared.ok) return;
          const base = cleared.series;
          const set = setEnd(base, target.anchor.id, timePointYear(endYear), cal);
          if (!set.ok) return;
          expectAllInvariants(set.series);
          const recleared = setEnd(set.series, target.anchor.id, null, cal);
          expect(recleared.ok).toBe(true);
          if (recleared.ok) {
            expectAllInvariants(recleared.series);
            expect(viewSeries(recleared.series)).toEqual(viewSeries(base));
          }
        },
      ),
      { seed: SEED, numRuns: NUM_RUNS },
    );
  });
});

describe('time-anchor + history undo/redo — seed 4002 expansion', () => {
  it('every history state (edit/undo/redo) satisfies all invariants (seed 4002)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(actionArb, { maxLength: 30 }),
        (initial, actions) => {
          assertStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op) {
              const before = history.state;
              const after = applyEdit(before, action.op);
              if (after === undefined) continue;
              history = execute(
                history,
                makeSeriesCommand(action.op.kind, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_4002, numRuns: NUM_RUNS_4002 },
    );
  });

  it('metamorphic: changeStart then changeStart-back round-trips (seed 4002)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.nat(),
        fc.integer({ min: -600, max: 600 }),
        (initial, targetN, newYear) => {
          const target = initial.entries[targetN % initial.entries.length]!;
          const originalStart = target.start;
          const id = target.anchor.id;

          // 1 つ古い錨（開始が対象より古いうち最も新しいもの。changeStart の選び方と同じ）。
          let older: (typeof initial.entries)[number] | undefined;
          for (const entry of initial.entries) {
            if (compare(entry.start, originalStart, cal) >= 0) continue;
            if (older === undefined || compare(entry.start, older.start, cal) > 0) {
              older = entry;
            }
          }
          // 動かす前は 1 つ古い錨との間に途切れがあり、動かした先がその錨の終わり
          // ちょうどだった回。動かした後の記録は途切れずに続く形になり、途切れが
          // あったことは残らない。元の開始へ戻すと、決まりどおり 1 つ古い錨が元の
          // 開始まで続くので、元とは等しくならない（種 4018）。この形は種をずらしても
          // 滅多に起きないため、次の固定の例でも毎回見る。
          const gapClosedExactly =
            older !== undefined &&
            older.end !== null &&
            compare(older.end, originalStart, cal) < 0 &&
            compare(timePointYear(newYear), older.end, cal) === 0;
          const olderId = older?.anchor.id;

          const moved = changeStart(initial, id, timePointYear(newYear), cal);
          if (!moved.ok) return;
          expectAllInvariants(moved.series);

          const back = changeStart(moved.series, id, originalStart, cal);
          if (!back.ok) return;
          expectAllInvariants(back.series);

          // changeStart で隣の錨を越えて動かすと、その錨の終端が短くなったり記録が落ちたりして、
          // 戻しても元に戻らない。そのため、対象以外が全て同じ場合にだけ、戻した結果が元と
          // 等しいことを見る。数だけでは、数が同じまま隣が短くなる場合を見逃す。
          const othersUnchanged = nonTargetEntriesEqual(initial, moved.series, id);
          if (othersUnchanged && gapClosedExactly) {
            // 代わりに、1 つ古い錨が元の開始まで途切れずに続くことと、それ以外が
            // 元と同じことを見る。
            const backOlderIndex = back.series.entries.findIndex(
              (entry) => entry.anchor.id === olderId,
            );
            expect(backOlderIndex).toBeGreaterThanOrEqual(0);
            expect(effectiveEnd(back.series.entries, backOlderIndex, cal)).toEqual(
              originalStart,
            );
            const expected: AnchorSeries = {
              entries: initial.entries.map((entry) =>
                entry.anchor.id === olderId ? withEntryEnd(entry, originalStart) : entry,
              ),
            };
            expect(readSeries(back.series)).toEqual(readSeries(expected));
          } else if (othersUnchanged) {
            expect(readSeries(back.series)).toEqual(readSeries(initial));
          }
        },
      ),
      { seed: SEED_4002, numRuns: NUM_RUNS_4002 },
    );
  });

  it('fixed example (seed 4018): closing a gap exactly, then moving back, fills the gap; undo restores it', () => {
    // 種 4018 の形。-74 年の錨は -73 年で終わり、65 年の錨との間に途切れがある。
    const initial: AnchorSeries = {
      entries: [
        createAnchorEntry(makeAnchor(-74, '-0'), timePointYear(-74), timePointYear(-73)),
        createAnchorEntry(makeAnchor(65, '-1'), timePointYear(65), null),
      ],
    };
    expectAllInvariants(initial);
    expect(effectiveEnd(initial.entries, 0, cal)).toEqual(timePointYear(-73));
    const id = initial.entries[1]!.anchor.id;

    // 65 年の錨の開始を -73 年（1 つ古い錨の終わりちょうど）へ動かすと、途切れずに
    // 続く記録になる。1 つ古い錨は変わらない。
    const moved = changeStart(initial, id, timePointYear(-73), cal);
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expectAllInvariants(moved.series);
    expect(nonTargetEntriesEqual(initial, moved.series, id)).toBe(true);

    // 65 年へ戻すと、1 つ古い錨が 65 年まで途切れずに続き、途切れは戻らない。
    // それ以外は元と同じ。
    const back = changeStart(moved.series, id, timePointYear(65), cal);
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expectAllInvariants(back.series);
    expect(effectiveEnd(back.series.entries, 0, cal)).toEqual(timePointYear(65));
    const expected: AnchorSeries = {
      entries: initial.entries.map((entry, i) =>
        i === 0 ? withEntryEnd(entry, timePointYear(65)) : entry,
      ),
    };
    expect(readSeries(back.series)).toEqual(readSeries(expected));

    // 元に戻す（undo）では、途切れも含めて元の記録どおりになる。
    let history = createHistory(initial, 50);
    history = execute(history, makeSeriesCommand('changeStart', initial, moved.series)).history;
    history = execute(history, makeSeriesCommand('changeStart', moved.series, back.series)).history;
    history = undo(history).history;
    expect(viewSeries(history.state)).toEqual(viewSeries(moved.series));
    history = undo(history).history;
    expect(viewSeries(history.state)).toEqual(viewSeries(initial));
    expect(effectiveEnd(history.state.entries, 0, cal)).toEqual(timePointYear(-73));
  });

  it('metamorphic: undoing every executed edit returns to the root (seed 4002)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 20 }),
        (initial, ops) => {
          let history = createHistory(initial, 200);
          let pushed = 0;
          for (const op of ops) {
            const after = applyEdit(history.state, op);
            if (after === undefined) continue;
            history = execute(
              history,
              makeSeriesCommand(op.kind, history.state, after),
            ).history;
            pushed += 1;
          }
          for (let i = 0; i < pushed; i += 1) {
            history = undo(history).history;
          }
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
        },
      ),
      { seed: SEED_4002, numRuns: NUM_RUNS_4002 },
    );
  });

  it('metamorphic: execute∘undo∘redo restores post-execute state across a stream (seed 4002)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 20 }),
        (initial, ops) => {
          let history = createHistory(initial, 200);
          for (const op of ops) {
            const before = history.state;
            const after = applyEdit(before, op);
            if (after === undefined) continue;
            const executed = execute(
              history,
              makeSeriesCommand(op.kind, before, after),
            ).history;
            const postExecute = executed.state;
            const undone = undo(executed).history;
            expect(viewSeries(undone.state)).toEqual(viewSeries(before));
            const redone = redo(undone).history;
            expect(viewSeries(redone.state)).toEqual(viewSeries(postExecute));
            history = redone;
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_4002, numRuns: NUM_RUNS_4002 },
    );
  });

  it('save ∘ load == identity for any reachable series (seed 4002)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 20 }),
        (initial, ops) => {
          let s = initial;
          for (const op of ops) {
            const after = applyEdit(s, op);
            if (after !== undefined) s = after;
          }
          expectSaveLoadIdentity(s);
        },
      ),
      { seed: SEED_4002, numRuns: NUM_RUNS_4002 },
    );
  });
});

describe('time-anchor + history undo/redo — seed 24002 bounded-limit + model', () => {
  it('bounded history agrees with a reference model under random edit/undo/redo/limit streams', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.integer({ min: 1, max: 4 }), // 小さい上限にして、より古い取り消し単位が落ちる場面を多くする
        fc.array(boundedActionArb, { maxLength: 40 }),
        (initial, limit, actions) => {
          assertStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, limit);
          let model: Model = {
            current: viewSeries(initial),
            undo: [],
            redo: [],
            limit: Math.max(1, Math.floor(limit)),
          };
          expectHistoryMatchesModel(history, model);

          for (const action of actions) {
            if (action.t === 'edit') {
              const before = history.state;
              const after = applyEdit(before, action.op);
              if (after === undefined) {
                expectHistoryMatchesModel(history, model);
                continue;
              }
              history = execute(history, makeSeriesCommand(action.op.kind, before, after)).history;
              model = modelExecute(model, viewSeries(before), viewSeries(after));
            } else if (action.t === 'undo') {
              history = undo(history).history;
              model = modelUndo(model);
            } else if (action.t === 'redo') {
              history = redo(history).history;
              model = modelRedo(model);
            } else {
              history = withLimit(history, action.limit);
              model = modelWithLimit(model, action.limit);
            }
            expectHistoryMatchesModel(history, model);
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_24002, numRuns: NUM_RUNS_24002 },
    );
  });

  it('FR-74: after overflowing the limit, undoing the WHOLE retained stack lands on the oldest retained pre-state', () => {
    // 上限を越えると、より古い取り消し単位から落ちる。残った分を全て取り消しても元には戻らず、
    // 残った中で最も古い編集の直前の状態に戻る。モデルと比べ、落とす側や数のずれを見る。
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.integer({ min: 1, max: 3 }),
        fc.array(editOpArb, { minLength: 1, maxLength: 16 }),
        (initial, limit, ops) => {
          let history = createHistory(initial, limit);
          let model: Model = {
            current: viewSeries(initial),
            undo: [],
            redo: [],
            limit: Math.max(1, Math.floor(limit)),
          };
          for (const op of ops) {
            const before = history.state;
            const after = applyEdit(before, op);
            if (after === undefined) continue;
            history = execute(history, makeSeriesCommand(op.kind, before, after)).history;
            model = modelExecute(model, viewSeries(before), viewSeries(after));
          }
          const retained = model.undo.length;
          for (let i = 0; i < retained; i += 1) {
            history = undo(history).history;
            model = modelUndo(model);
          }
          expectHistoryMatchesModel(history, model);
          assertStepInvariants(history.state);
          const expectedFloor =
            model.undo.length === 0 && retained === 0
              ? viewSeries(initial)
              : model.current;
          expect(viewSeries(history.state)).toEqual(expectedFloor);
          const extra = undo(history).history;
          expect(viewSeries(extra.state)).toEqual(viewSeries(history.state));
          expect(extra.undoStack.length).toBe(history.undoStack.length);
        },
      ),
      { seed: SEED_24002, numRuns: NUM_RUNS_24002 },
    );
  });

  it('composite command of an edit-chain is ONE indivisible undo unit (FR-73/FR-94)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { minLength: 1, maxLength: 6 }),
        (initial, ops) => {
          const subCommands: Command<AnchorSeries>[] = [];
          let cursor = initial;
          for (const op of ops) {
            const after = applyEdit(cursor, op);
            if (after === undefined) continue;
            subCommands.push(makeSeriesCommand(op.kind, cursor, after));
            cursor = after;
          }
          if (subCommands.length === 0) return;
          const postChain = cursor;

          const composite = createCompositeCommand('bughunt/edit-chain', subCommands);
          let history = createHistory(initial, 10);

          history = execute(history, composite).history;
          expect(history.undoStack.length).toBe(1);
          expect(viewSeries(history.state)).toEqual(viewSeries(postChain));
          assertStepInvariants(history.state);

          const undone = undo(history).history;
          expect(undone.undoStack.length).toBe(0);
          expect(undone.redoStack.length).toBe(1);
          expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
          assertStepInvariants(undone.state);

          const redone = redo(undone).history;
          expect(viewSeries(redone.state)).toEqual(viewSeries(postChain));
          assertStepInvariants(redone.state);
        },
      ),
      { seed: SEED_24002, numRuns: NUM_RUNS_24002 },
    );
  });

});

describe('time-anchor + history undo/redo — seed 4004 rich-snapshot expansion', () => {
  it('rich snapshots keep ring-alternation + hierarchy-forest + save/load through edit/undo/redo', () => {
    fc.assert(
      fc.property(
        richAnchorSeriesArb(),
        fc.array(actionArb, { maxLength: 24 }),
        (initial, actions) => {
          assertRichStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op) {
              const before = history.state;
              const after = applyRichEdit(before, action.op);
              if (after === undefined) continue;
              history = execute(
                history,
                makeSeriesCommand(action.op.kind, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertRichStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_4004, numRuns: NUM_RUNS_4004 },
    );
  });

  it('metamorphic: undo∘execute == identity and redo restores post-execute (rich, seed 4004)', () => {
    fc.assert(
      fc.property(richAnchorSeriesArb(), editOpArb, (initial, op) => {
        const history0 = createHistory(initial, 50);
        const after = applyRichEdit(history0.state, op);
        if (after === undefined) return;
        const executed = execute(
          history0,
          makeSeriesCommand(op.kind, history0.state, after),
        ).history;
        expect(viewSeries(executed.state)).toEqual(viewSeries(after));
        expectRingHierarchyValid(executed.state);
        expectAggregateForestValid(executed.state);
        const undone = undo(executed).history;
        expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
        expectRingHierarchyValid(undone.state);
        expectAggregateForestValid(undone.state);
        const redone = redo(undone).history;
        expect(viewSeries(redone.state)).toEqual(viewSeries(after));
        expectRingHierarchyValid(redone.state);
        expectAggregateForestValid(redone.state);
      }),
      { seed: SEED_4004, numRuns: NUM_RUNS_4004 },
    );
  });

  it('metamorphic: undoing every executed edit returns to the root (rich, seed 4004)', () => {
    fc.assert(
      fc.property(
        richAnchorSeriesArb(),
        fc.array(editOpArb, { maxLength: 16 }),
        (initial, ops) => {
          let history = createHistory(initial, 100);
          let pushed = 0;
          for (const op of ops) {
            const after = applyRichEdit(history.state, op);
            if (after === undefined) continue;
            history = execute(
              history,
              makeSeriesCommand(op.kind, history.state, after),
            ).history;
            pushed += 1;
          }
          for (let i = 0; i < pushed; i += 1) {
            history = undo(history).history;
          }
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
          expectRingHierarchyValid(history.state);
          expectAggregateForestValid(history.state);
        },
      ),
      { seed: SEED_4004, numRuns: NUM_RUNS_4004 },
    );
  });

  it('full-fidelity save∘load == identity for any reachable rich series (seed 4004)', () => {
    fc.assert(
      fc.property(
        richAnchorSeriesArb(),
        fc.array(editOpArb, { maxLength: 16 }),
        (initial, ops) => {
          let s = initial;
          for (const op of ops) {
            const after = applyRichEdit(s, op);
            if (after !== undefined) s = after;
          }
          expectRichSaveLoadIdentity(s);
        },
      ),
      { seed: SEED_4004, numRuns: NUM_RUNS_4004 },
    );
  });
});

describe('time-anchor + history undo/redo — seed 24001 mixed-granularity expansion', () => {
  it('mixed-granularity series keep every invariant through edit/undo/redo (seed 24001)', () => {
    fc.assert(
      fc.property(
        mixedAnchorSeriesArb(),
        fc.array(mixedActionArb, { maxLength: 28 }),
        (initial, actions) => {
          assertStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op) {
              const before = history.state;
              const after = applyMixedEdit(before, action.op);
              if (after === undefined) continue;
              history = execute(
                history,
                makeSeriesCommand(action.op.kind, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_24001, numRuns: NUM_RUNS_24001 },
    );
  });

  it('resolveAt over arbitrary probe times is always selection-valid (mixed, seed 24001)', () => {
    fc.assert(
      fc.property(
        mixedAnchorSeriesArb(),
        fc.array(mixedEditOpArb, { maxLength: 14 }),
        fc.array(probeTimeArb, { minLength: 1, maxLength: 8 }),
        (initial, ops, probes) => {
          let s = initial;
          for (const op of ops) {
            const after = applyMixedEdit(s, op);
            if (after !== undefined) s = after;
          }
          expectAllInvariants(s);
          for (const probe of probes) {
            expectProbeSelectionValid(s, probe);
          }
          expectSelectionValid(s);
        },
      ),
      { seed: SEED_24001, numRuns: NUM_RUNS_24001 },
    );
  });

  it('metamorphic: undo∘execute == identity over mixed-granularity edits (seed 24001)', () => {
    fc.assert(
      fc.property(mixedAnchorSeriesArb(), mixedEditOpArb, (initial, op) => {
        const history0 = createHistory(initial, 50);
        const after = applyMixedEdit(history0.state, op);
        if (after === undefined) return;
        const executed = execute(
          history0,
          makeSeriesCommand(op.kind, history0.state, after),
        ).history;
        expect(viewSeries(executed.state)).toEqual(viewSeries(after));
        const undone = undo(executed).history;
        expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
        const redone = redo(undone).history;
        expect(viewSeries(redone.state)).toEqual(viewSeries(after));
      }),
      { seed: SEED_24001, numRuns: NUM_RUNS_24001 },
    );
  });

  it('history branch divergence: execute after undo drops the redo branch (seed 24001)', () => {
    fc.assert(
      fc.property(
        mixedAnchorSeriesArb(),
        mixedEditOpArb,
        mixedEditOpArb,
        (initial, opA, opB) => {
          let history: History<AnchorSeries> = createHistory(initial, 50);

          const afterA = applyMixedEdit(history.state, opA);
          if (afterA === undefined) return;
          history = execute(
            history,
            makeSeriesCommand(opA.kind, history.state, afterA),
          ).history;
          const stateAfterA = history.state;

          history = undo(history).history;
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
          expect(history.redoStack.length).toBe(1);

          // 取り消したあと別の編集をすると、やり直しの分は捨てられ、取り消した編集を
          // 新しい側へ再生できない。
          const afterB = applyMixedEdit(history.state, opB);
          if (afterB === undefined) {
            const redoneA = redo(history).history;
            expect(viewSeries(redoneA.state)).toEqual(viewSeries(stateAfterA));
            assertStepInvariants(redoneA.state);
            return;
          }
          history = execute(
            history,
            makeSeriesCommand(opB.kind, history.state, afterB),
          ).history;

          expect(history.redoStack.length).toBe(0);
          expect(viewSeries(history.state)).toEqual(viewSeries(afterB));
          assertStepInvariants(history.state);

          const afterRedoAttempt = redo(history).history;
          expect(viewSeries(afterRedoAttempt.state)).toEqual(viewSeries(afterB));
          assertStepInvariants(afterRedoAttempt.state);

          const undoneB = undo(history).history;
          expect(viewSeries(undoneB.state)).toEqual(viewSeries(initial));
          assertStepInvariants(undoneB.state);
        },
      ),
      { seed: SEED_24001, numRuns: NUM_RUNS_24001 },
    );
  });

  it('save∘load == identity for any reachable mixed-granularity series (seed 24001)', () => {
    fc.assert(
      fc.property(
        mixedAnchorSeriesArb(),
        fc.array(mixedEditOpArb, { maxLength: 18 }),
        (initial, ops) => {
          let s = initial;
          for (const op of ops) {
            const after = applyMixedEdit(s, op);
            if (after !== undefined) s = after;
          }
          expectSaveLoadIdentity(s);
        },
      ),
      { seed: SEED_24001, numRuns: NUM_RUNS_24001 },
    );
  });
});

describe('time-anchor + history undo/redo — seed 24003 in-place replace + laws', () => {
  it('applyPastEdit at an EXISTING start replaces ONLY the snapshot; count/start/end preserved; undo/redo round-trips (seed 24003)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.nat(),
        fc.integer({ min: 0, max: 100000 }),
        (initial, targetN, seed) => {
          assertStepInvariants(initial);
          const target = initial.entries[targetN % initial.entries.length]!;
          const baseTime = target.start; // 既にある開始と一致するので置き換えになる

          const next = applyPastEdit(
            initial,
            baseTime,
            () => makeAnchor(seed, `-rep-${seed}`),
            cal, 'userEdit',
          );

          expect(next.entries.length).toBe(initial.entries.length);
          assertStepInvariants(next);

          // baseTime を持つ記録は開始と終端を保ち、写しだけが変わりうる。開始で探す（開始は重ならない）。
          const newTarget = next.entries.find(
            (e) => compare(e.start, baseTime, cal) === 0,
          );
          expect(newTarget).toBeDefined();
          if (newTarget) {
            expect(compare(newTarget.start, target.start, cal)).toBe(0);
            if (target.end === null) {
              expect(newTarget.end).toBeNull();
            } else {
              expect(newTarget.end).not.toBeNull();
              if (newTarget.end) {
                expect(compare(newTarget.end, target.end, cal)).toBe(0);
              }
            }
          }

          const otherKey = (s: AnchorSeries) =>
            JSON.stringify(
              s.entries
                .filter((e) => compare(e.start, baseTime, cal) !== 0)
                .map((e) => ({
                  id: e.anchor.id,
                  start: e.start,
                  end: e.end,
                  snap: entrySnapshotView(e),
                })),
            );
          expect(otherKey(next)).toBe(otherKey(initial));

          if (seriesViewEqual(next, initial)) return;
          let history = createHistory(initial, 20);
          history = execute(
            history,
            makeSeriesCommand('pastEdit-replace', initial, next),
          ).history;
          expect(viewSeries(history.state)).toEqual(viewSeries(next));
          const undone = undo(history).history;
          expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
          assertStepInvariants(undone.state);
          const redone = redo(undone).history;
          expect(viewSeries(redone.state)).toEqual(viewSeries(next));
          assertStepInvariants(redone.state);
        },
      ),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });

  it('idempotency: setEnd(null) twice == once; in-place pastEdit with identical snapshot twice == once (seed 24003)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.nat(),
        fc.integer({ min: 0, max: 100000 }),
        (initial, targetN, seed) => {
          const target = initial.entries[targetN % initial.entries.length]!;
          const id = target.anchor.id;

          const c1 = setEnd(initial, id, null, cal);
          expect(c1.ok).toBe(true);
          if (c1.ok) {
            expectAllInvariants(c1.series);
            const c2 = setEnd(c1.series, id, null, cal);
            expect(c2.ok).toBe(true);
            if (c2.ok) {
              expect(viewSeries(c2.series)).toEqual(viewSeries(c1.series));
            }
          }

          const make = () => makeAnchor(seed, `-idem-${seed}`);
          const r1 = applyPastEdit(initial, target.start, make, cal, 'userEdit');
          expectAllInvariants(r1);
          const r2 = applyPastEdit(r1, target.start, make, cal, 'userEdit');
          expectAllInvariants(r2);
          expect(viewSeries(r2)).toEqual(viewSeries(r1));
        },
      ),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });

  it('no-resurrection: deleting an id then deleting it again rejects with anchorNotFound (seed 24003)', () => {
    fc.assert(
      fc.property(anchorSeriesArb(cal), fc.nat(), (initial, targetN) => {
        // 最初の削除を許すため、記録が2件以上要る。
        if (initial.entries.length < 2) return;
        const target = initial.entries[targetN % initial.entries.length]!;
        const id = target.anchor.id;

        const first = deleteAnchor(initial, id, cal);
        expect(first.ok).toBe(true);
        if (!first.ok) return;
        expectAllInvariants(first.series);
        expect(first.series.entries.some((e) => e.anchor.id === id)).toBe(false);

        // 同じ id をもう一度消すと断られ、別の記録を消さない。
        const second = deleteAnchor(first.series, id, cal);
        expect(second.ok).toBe(false);
        if (!second.ok) {
          expect(second.reason.code).toBe('anchorNotFound');
        }
        expectAllInvariants(first.series);
      }),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });

  it('commutativity: deleting two distinct ids in either order yields the same series (seed 24003)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.nat(),
        fc.nat(),
        (initial, aN, bN) => {
        // 2件消しても1件残るよう、最初に3件以上要る。
          if (initial.entries.length < 3) return;
          const n = initial.entries.length;
          const i = aN % n;
          let j = bN % n;
          if (j === i) j = (j + 1) % n;
          const idA = initial.entries[i]!.anchor.id;
          const idB = initial.entries[j]!.anchor.id;
          if (idA === idB) return;

          const ab1 = deleteAnchor(initial, idA, cal);
          if (!ab1.ok) return;
          const ab2 = deleteAnchor(ab1.series, idB, cal);
          if (!ab2.ok) return;

          const ba1 = deleteAnchor(initial, idB, cal);
          if (!ba1.ok) return;
          const ba2 = deleteAnchor(ba1.series, idA, cal);
          if (!ba2.ok) return;

          expectAllInvariants(ab2.series);
          expectAllInvariants(ba2.series);
          expect(viewSeries(ab2.series)).toEqual(viewSeries(ba2.series));
        },
      ),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });

  it('accepted edits are one undo unit and full undo returns to root (seed 24003)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { maxLength: 24 }),
        (initial, ops) => {
          assertStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const op of ops) {
            const before = history.state;
            const after = applyEdit(before, op);
            if (after === undefined) continue;
            const depthBefore = history.undoStack.length;
            history = execute(history, makeSeriesCommand(op.kind, before, after)).history;
            expect(history.undoStack.length).toBe(depthBefore + 1);
            expect(viewSeries(history.state)).toEqual(viewSeries(after));
            assertStepInvariants(history.state);
          }

          while (canUndo(history)) {
            history = undo(history).history;
          }
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
        },
      ),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });

  it('every history state (edit/undo/redo) satisfies all invariants (seed 24003, fresh stream)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(actionArb, { maxLength: 32 }),
        (initial, actions) => {
          assertStepInvariants(initial);
          let history: History<AnchorSeries> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op) {
              const before = history.state;
              const after = applyEdit(before, action.op);
              if (after === undefined) continue;
              history = execute(
                history,
                makeSeriesCommand(action.op.kind, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_24003, numRuns: NUM_RUNS_24003 },
    );
  });
});

describe('time-anchor + history undo/redo — seed 24004 multi-feature + inverse + pointer-walk', () => {
  it('two features share ONE history: every state keeps both halves valid; undo/redo restores both (seed 24004)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        anchorSeriesArb(cal),
        fc.array(pairActionArb, { maxLength: 30 }),
        (initialA, initialB, actions) => {
          const initial: SeriesPair = { a: initialA, b: initialB };
          assertPairInvariants(initial);

          let history: History<SeriesPair> = createHistory(initial, 50);
          for (const action of actions) {
            if (action.t === 'edit' && action.op && action.which) {
              const before = history.state;
              const target = action.which === 'a' ? before.a : before.b;
              const edited = applyEdit(target, action.op);
              if (edited === undefined) continue;
              const after: SeriesPair =
                action.which === 'a'
                  ? { a: edited, b: before.b }
                  : { a: before.a, b: edited };
              history = execute(
                history,
                makePairCommand(`${action.which}:${action.op.kind}`, before, after),
              ).history;
            } else if (action.t === 'undo') {
              history = undo(history).history;
            } else {
              history = redo(history).history;
            }
            assertPairInvariants(history.state);
          }
        },
      ),
      { seed: SEED_24004, numRuns: NUM_RUNS_24004 },
    );
  });

  it('multi-feature metamorphic: undo∘execute restores BOTH halves; the untouched half is byte-identical (seed 24004)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        anchorSeriesArb(cal),
        fc.constantFrom('a' as const, 'b' as const),
        editOpArb,
        (initialA, initialB, which, op) => {
          const initial: SeriesPair = { a: initialA, b: initialB };
          const target = which === 'a' ? initial.a : initial.b;
          const edited = applyEdit(target, op);
          if (edited === undefined) return;
          const after: SeriesPair =
            which === 'a' ? { a: edited, b: initial.b } : { a: initial.a, b: edited };

          let history: History<SeriesPair> = createHistory(initial, 50);
          history = execute(history, makePairCommand(`${which}:${op.kind}`, initial, after)).history;

          expect(viewPair(history.state)).toEqual(viewPair(after));
          const otherBefore = which === 'a' ? viewSeries(initial.b) : viewSeries(initial.a);
          const otherAfter =
            which === 'a' ? viewSeries(history.state.b) : viewSeries(history.state.a);
          expect(otherAfter).toEqual(otherBefore);

          const undone = undo(history).history;
          expect(viewPair(undone.state)).toEqual(viewPair(initial));
          const redone = redo(undone).history;
          expect(viewPair(redone.state)).toEqual(viewPair(after));
        },
      ),
      { seed: SEED_24004, numRuns: NUM_RUNS_24004 },
    );
  });

  it('op∘inverse-op == identity: applyPastEdit INSERT then deleteAnchor of the inserted id restores the series (seed 24004)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.integer({ min: -1200, max: 1200 }),
        fc.integer({ min: 0, max: 100000 }),
        (initial, year, seed) => {
          assertStepInvariants(initial);
          const at = timePointYear(year);
          // 既にある開始と一致する場合は置き換えになるので、ここでは入れない。
          const collides = initial.entries.some(
            (e) => compare(e.start, at, cal) === 0,
          );
          if (collides) return;

          const insertedId = asAnchorId(`a-${seed}-ins24004`);
          const inserted = applyPastEdit(
            initial,
            at,
            () => createAnchor(insertedId, makeSnapshot(seed)),
            cal, 'userEdit',
          );
          const present = inserted.entries.some((e) => e.anchor.id === insertedId);
          if (!present) {
            // 入れた id が無い場合を黙って飛ばさず、失敗として出す。開いた終端で入れた記録は、
            // normalize で落とされる形にはならないはずである。
            expect(present).toBe(true);
            return;
          }
          expect(inserted.entries.length).toBe(initial.entries.length + 1);
          assertStepInvariants(inserted);

          // より古い錨の終端が at より新しい場合、at へ入れるとその終端が at まで短くなる。
          // 入れた錨を消しても短くなった終端は戻らない。また、入れる年が既にある錨の
          // 終わりちょうどの場合、入れた錨を消すと前の錨がその先まで延びる（錨の削除は
          // 前の記録を続ける決まり）。どちらの場合も往復は元に戻らないため、既にある
          // 記録が全て同じで、入れる年が既存錨の終わりと一致しない場合にだけ、
          // 入れて消す往復が元に戻ることを見る。
          const originalKey = JSON.stringify(
            initial.entries.map((e) => ({ id: e.anchor.id, start: e.start, end: e.end })),
          );
          const preservedKey = JSON.stringify(
            inserted.entries
              .filter((e) => e.anchor.id !== insertedId)
              .map((e) => ({ id: e.anchor.id, start: e.start, end: e.end })),
          );
          const noNeighborShortened = originalKey === preservedKey;
          const insertedAtExistingEnd = initial.entries.some(
            (e) => e.end !== null && compare(e.end, at, cal) === 0,
          );
          const restoresExactly = noNeighborShortened && !insertedAtExistingEnd;

          // 入れたあとは記録が2件以上あるので、入れた id の削除は通るはず。
          const back = deleteAnchor(inserted, insertedId, cal);
          expect(back.ok).toBe(true);
          if (back.ok) {
            assertStepInvariants(back.series);
            if (restoresExactly) {
              expect(viewSeries(back.series)).toEqual(viewSeries(initial));
            }
          }
          if (!restoresExactly) return;

          // 同じ入れて消す組を、1つの取り消し単位として履歴へ入れる。
          const cInsert = makeSeriesCommand('pastEdit-insert', initial, inserted);
          if (!back.ok) return;
          const cDelete = makeSeriesCommand('delete-inserted', inserted, back.series);
          const composite = createCompositeCommand('bughunt/insert-then-delete', [
            cInsert,
            cDelete,
          ]);
          let history = createHistory(initial, 10);
          history = execute(history, composite).history;
          // 入れて消すと元と同じ状態だが、取り消し単位は1つである。
          expect(history.undoStack.length).toBe(1);
          expect(viewSeries(history.state)).toEqual(viewSeries(initial));
          const undone = undo(history).history;
          expect(viewSeries(undone.state)).toEqual(viewSeries(initial));
          expect(undone.undoStack.length).toBe(0);
        },
      ),
      { seed: SEED_24004, numRuns: NUM_RUNS_24004 },
    );
  });

  it('history pointer-walk coherence: any undo/redo-only walk lands on the recorded state for that pointer (seed 24004)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { minLength: 1, maxLength: 14 }),
        fc.array(fc.boolean(), { minLength: 1, maxLength: 40 }), // walk: true=redo,false=undo
        (initial, ops, walk) => {
          let history: History<AnchorSeries> = createHistory(initial, 200);
          const line: unknown[] = [viewSeries(initial)]; // line[k] = state at pointer k
          for (const op of ops) {
            const before = history.state;
            const after = applyEdit(before, op);
            if (after === undefined) continue;
            history = execute(history, makeSeriesCommand(op.kind, before, after)).history;
            line.push(viewSeries(after));
          }
          const top = line.length - 1;
          if (top === 0) return;

          // 現在の位置は取り消しの深さと等しい。取り消しで1つ減り（0で止まる）、
          // やり直しで1つ増える（top で止まる）。
          let pointer = history.undoStack.length;
          expect(pointer).toBe(top);
          for (const goRedo of walk) {
            if (goRedo) {
              history = redo(history).history;
              pointer = Math.min(top, pointer + 1);
            } else {
              history = undo(history).history;
              pointer = Math.max(0, pointer - 1);
            }
            expect(history.undoStack.length).toBe(pointer);
            expect(viewSeries(history.state)).toEqual(line[pointer]);
            expect(history.redoStack.length).toBe(top - pointer);
            assertStepInvariants(history.state);
          }
        },
      ),
      { seed: SEED_24004, numRuns: NUM_RUNS_24004 },
    );
  });

  it('withLimit grow-then-shrink agrees with the model and never drops the redo stack (seed 24004)', () => {
    fc.assert(
      fc.property(
        anchorSeriesArb(cal),
        fc.array(editOpArb, { minLength: 1, maxLength: 12 }),
        fc.integer({ min: 1, max: 8 }), // undos to populate a redo stack
        fc.array(fc.integer({ min: 1, max: 50 }), { minLength: 1, maxLength: 6 }), // limit walk
        (initial, ops, undoN, limitWalk) => {
          let history = createHistory(initial, 100);
          let model: Model = {
            current: viewSeries(initial),
            undo: [],
            redo: [],
            limit: 100,
          };
          for (const op of ops) {
            const before = history.state;
            const after = applyEdit(before, op);
            if (after === undefined) continue;
            history = execute(history, makeSeriesCommand(op.kind, before, after)).history;
            model = modelExecute(model, viewSeries(before), viewSeries(after));
          }
          const pushed = history.undoStack.length;
          const undos = Math.min(pushed, undoN);
          for (let i = 0; i < undos; i += 1) {
            history = undo(history).history;
            model = modelUndo(model);
          }
          expectHistoryMatchesModel(history, model);
          const redoDepthBefore = history.redoStack.length;

          // 上限を変えるときは、新しい上限が取り消しの深さより小さい場合に、より古い
          // 取り消し単位だけを落とす。やり直しの分と現在の状態には触れない。
          for (const lim of limitWalk) {
            const stateBefore = viewSeries(history.state);
            history = withLimit(history, lim);
            model = modelWithLimit(model, lim);
            expectHistoryMatchesModel(history, model);
            expect(viewSeries(history.state)).toEqual(stateBefore);
            expect(history.redoStack.length).toBe(redoDepthBefore);
            assertStepInvariants(history.state);
          }

          const retained = history.undoStack.length;
          for (let i = 0; i < retained; i += 1) {
            history = undo(history).history;
            model = modelUndo(model);
            expectHistoryMatchesModel(history, model);
            assertStepInvariants(history.state);
          }
          const extra = undo(history).history;
          expect(extra.undoStack.length).toBe(0);
          expect(viewSeries(extra.state)).toEqual(viewSeries(history.state));
        },
      ),
      { seed: SEED_24004, numRuns: NUM_RUNS_24004 },
    );
  });
});
