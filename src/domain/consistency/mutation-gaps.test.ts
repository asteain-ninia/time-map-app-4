// 変異検査で見つけたテストの抜け漏れ: 解決の組の両側が競合の 2 地物であること、削りの進みの番号、1
// つの年だけの行を渡された順に適用すること、区切りながら削る関数が最後の状態を返すこと。

import { immediateSteps } from '../../test-support/immediate-steps';
import { describe, expect, it } from 'vitest';

import { createCompositeCommand, type Command } from '../command/index';
import { asFeatureId, type FeatureId } from '../ids';
import { timePointYear } from '../time/time-point';
import {
  CONFLICT_KIND,
  PROCESS_STATUS,
  applyResolutionSteps,
  conflictIdFor,
  createEditProposal,
  finishProcessSteps,
  type Conflict,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessProgress,
  type Resolution,
} from './index';

interface State {
  readonly applied: readonly string[];
}

type Snapshot = { readonly mark: string };

const EMPTY_STATE: State = { applied: [] };
const FA = asFeatureId('feat-A');
const FB = asFeatureId('feat-B');
const FC = asFeatureId('feat-C');

function proposal(): EditProposal<Snapshot> {
  return createEditProposal(FA, timePointYear(1000), { mark: 'a' });
}

function conflict(a: FeatureId, b: FeatureId, slices?: readonly number[]): Conflict {
  return {
    id: conflictIdFor(a, b),
    kind: CONFLICT_KIND.TerminalOverlap,
    time: { kind: 'point', at: timePointYear(1000) },
    ...(slices === undefined ? {} : { slices: slices.map((y) => timePointYear(y)) }),
    a: { featureId: a, displayName: `name-${a}` },
    b: { featureId: b, displayName: `name-${b}` },
    overlap: [[[]]],
  };
}

function resolution(c: Conflict, priority: FeatureId, adjust: FeatureId): Resolution {
  return { conflictId: c.id, priorityFeatureId: priority, adjustFeatureId: adjust };
}

function makePorts(
  conflicts: readonly Conflict[],
  overrides: Partial<ConsistencyPorts<State, Snapshot>> = {},
): ConsistencyPorts<State, Snapshot> {
  let firstDetect = true;
  return {
    applyProposal(current, p) {
      return { applied: [...current.applied, `proposal:${p.snapshot.mark}`] };
    },
    checkTime: () => ({ ok: true }),
    checkConstraints: () => [],
    detectSpatial() {
      if (firstDetect) {
        firstDetect = false;
        return conflicts;
      }
      return [];
    },
    applyResolutionSteps: immediateSteps((state, c) => {
      return { applied: [...state.applied, `trim:${c.id}`] };
    }),
    makeCommand(): Command<State> {
      return createCompositeCommand<State>('整合性維持', []);
    },
    ...overrides,
  };
}

describe('解決の組は競合の2地物そのものでなければならない', () => {
  it.each([
    { name: '同じ地物を残す側と削る側に指定した場合', choice: resolution(conflict(FA, FB), FA, FA) },
    { name: '両側が合っていても別の重なりの番号で指定した場合', choice: resolution(conflict(FA, FC), FA, FB) },
  ])('$name、削らずに選び直す', ({ choice }) => {
    const c = conflict(FA, FB);
    const result = finishProcessSteps(
      applyResolutionSteps(EMPTY_STATE, proposal(), [choice], makePorts([c])),
    );
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts).toEqual([c]);
    expect(result.trialState.applied).toEqual(['proposal:a']);
  });

  it('残す側だけが競合の地物で、削る側が別の地物なら未解決のまま', () => {
    const c = conflict(FA, FB);
    const result = finishProcessSteps(
      applyResolutionSteps(EMPTY_STATE, proposal(), [resolution(c, FA, FC)], makePorts([c])),
    );
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts).toEqual([c]);
  });

  it('削る側だけが競合の地物で、残す側が別の地物なら未解決のまま', () => {
    const c = conflict(FA, FB);
    const result = finishProcessSteps(
      applyResolutionSteps(EMPTY_STATE, proposal(), [resolution(c, FC, FB)], makePorts([c])),
    );
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
    if (result.status !== PROCESS_STATUS.ConflictsPending) return;
    expect(result.conflicts).toEqual([c]);
  });
});

describe('削りの進み', () => {
  it('回と何行目かは1から数える', () => {
    const c1 = conflict(FA, FB);
    const c2 = conflict(FB, FC);
    const steps = applyResolutionSteps(
      EMPTY_STATE,
      proposal(),
      [resolution(c1, FA, FB), resolution(c2, FB, FC)],
      makePorts([c1, c2]),
    );
    const progress: ProcessProgress[] = [];
    for (;;) {
      const step = steps.next();
      if (step.done) {
        expect(step.value.status).toBe(PROCESS_STATUS.Committed);
        break;
      }
      progress.push(step.value);
    }
    expect(progress.filter((p) => p.stage === 'trim')).toEqual([
      { stage: 'trim', round: 1, current: 1, total: 2 },
      { stage: 'trim', round: 1, current: 2, total: 2 },
    ]);
  });

  it('区切りながら削る口は、区切りの後で返した状態で確定する', () => {
    const c = conflict(FA, FB);
    const ports = makePorts([c], {
      *applyResolutionSteps(state) {
        yield;
        yield;
        return { applied: [...state.applied, 'trimmed-in-steps'] };
      },
    });
    const result = finishProcessSteps(
      applyResolutionSteps(EMPTY_STATE, proposal(), [resolution(c, FA, FB)], ports),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(result.state.applied).toEqual(['proposal:a', 'trimmed-in-steps']);
  });
});

describe('残す側が別の行で削られるときの順', () => {
  it.each([
    { name: '1 年分なら渡された順に削る', years: [1000], reorder: false },
    { name: '2 年分の形があれば、B を削った形で A を削る', years: [1000, 1100], reorder: true },
  ])('$name', ({ years, reorder }) => {
    const c1 = conflict(FA, FB, [1000]);
    const c2 = conflict(FB, FC, years);
    const result = finishProcessSteps(
      applyResolutionSteps(
        EMPTY_STATE,
        proposal(),
        [resolution(c1, FB, FA), resolution(c2, FC, FB)],
        makePorts([c1, c2]),
      ),
    );
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    const order = reorder ? [c2, c1] : [c1, c2];
    expect(result.state.applied).toEqual(['proposal:a', ...order.map((c) => `trim:${c.id}`)]);
  });
});
