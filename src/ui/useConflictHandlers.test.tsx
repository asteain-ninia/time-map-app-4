// B468: 面・頂点の移動（ドラッグ）が重なりで止まった場面でも、断られた選択を覚える案内が出るよう、
// 照合用の処理を必ず渡す。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PROCESS_STATUS, type Conflict } from '../domain/consistency/index';
import { asFeatureId, asVertexId } from '../domain/ids';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';
import { RESOLVED_STRINGS } from './conflict/strings';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { formatTimePoint } from './timeline/time-display';
import {
  captureCurrentFor,
  editConflictPending,
  useConflictHandlers,
  type ConflictHandlersDeps,
  type ConflictPending,
} from './useConflictHandlers';

describe('移動の入口の重なり解決', () => {
  it('照合の口と、確定後に選び直す地物を板へ渡す', () => {
    const captureCurrent = vi.fn(() => () => true);
    const pending = { conflicts: [], trialState: {} } as never;
    const applyResolutionsWithProgress = vi.fn();
    const state = editConflictPending({
      pending,
      applyResolutionsWithProgress,
      captureCurrent,
      anchorTime: timePointYear(1500),
      featureId: asFeatureId('moved'),
    });
    expect(state.captureCurrent).toBe(captureCurrent);
    expect(state.applyResolutionsWithProgress).toBe(applyResolutionsWithProgress);
    expect(state.pausedTool).toBe(false);
    expect(state.preference).toEqual({ featureId: asFeatureId('moved') });
    expect(state.anchorTime).toEqual(timePointYear(1500));
  });

  it('同じ粒度・年月日の書き直しだけを許し、同日でも粒度が変われば古い扱いにする', () => {
    const live = {
      domain: { v: 1 },
      currentTime: timePointYear(1500),
      projectLoadNonce: 0,
      mode: 'edit',
      activeTool: null,
      activeFeature: null,
    };
    const store = { getState: () => ({ ...live }) } as never;
    const current = captureCurrentFor(store)();
    live.currentTime = timePointYear(1500);
    expect(current()).toBe(true);
    live.currentTime = timePointYearMonthDay(1500, 1, 1);
    expect(current()).toBe(false);
    live.currentTime = timePointYear(1501);
    expect(current()).toBe(false);
  });

  it('照合の基準は適用を押した時点で捕捉し、その後の変化だけを古い扱いにする', () => {
    const live = {
      domain: { v: 1 },
      currentTime: timePointYear(1500),
      projectLoadNonce: 0,
      mode: 'edit',
      activeTool: null,
      activeFeature: null,
    };
    const store = { getState: () => ({ ...live }) } as never;
    const captureCurrent = captureCurrentFor(store);
    // 板を開いてから適用を押すまでの変化では古くならない。
    live.domain = { v: 2 };
    const isCurrent = captureCurrent();
    expect(isCurrent()).toBe(true);
    live.domain = { v: 3 };
    expect(isCurrent()).toBe(false);
  });
});

describe('重なりを解決した後の状態行の文（B662）', () => {
  /** 止まっていた操作の名前を先に言う（B85）。 */
  const SPLIT_DONE = '分割を実行しました。';
  const conflict = (id: string, a: string, b: string, year: number): Conflict => ({
    id,
    kind: 'terminal-overlap',
    time: { kind: 'point', at: timePointYear(year) },
    a: { featureId: asFeatureId(`${id}-a`), displayName: a },
    b: { featureId: asFeatureId(`${id}-b`), displayName: b },
    overlap: [],
  });

  function committedWith(
    first: readonly Conflict[],
    answered: readonly Conflict[],
    followUp: Partial<Pick<ConflictPending, 'onCommitted' | 'draftSettled' | 'preference' | 'vertexRenamesIn'>> = {},
    askBeforeDraftOwnerVanishes = vi.fn(() => false),
    recordCommit = vi.fn<(...args: unknown[]) => string>(() => ''),
  ): string | undefined {
    const before = { histories: [] };
    const after = { histories: [{}] };
    const live = { domain: before, currentTime: timePointYear(1150), activeTool: null, selection: null };
    const success = vi.fn<(text: string) => void>();
    const conflictState = {
      pending: { status: PROCESS_STATUS.ConflictsPending, conflicts: first, unresolvedConflictIds: [], trialState: before },
      pausedTool: false,
      drawnShape: false,
      ...followUp,
    } as unknown as ConflictPending;
    const deps = {
      store: { getState: () => live },
      setConflictState: vi.fn(),
      conflictState,
      historyRef: { current: { undoStack: [] } },
      recordAddCommit: vi.fn(),
      recordCommit,
      askBeforeDraftOwnerVanishes,
      undoFrameLabelsRef: { current: { rename: vi.fn() } },
      statusMessageStoreRef: { current: { success, notice: vi.fn(), noticeAfter: vi.fn() } },
    } as unknown as ConflictHandlersDeps;
    const { result } = renderHook(() => useConflictHandlers(deps));
    act(() => {
      result.current.onConflictCommitted({ status: PROCESS_STATUS.Committed, state: after, command: { label: UI_COMMAND_LABEL.Split } } as never, answered);
    });
    return success.mock.calls.at(-1)?.[0];
  }

  it('2 回目の質問で答えた組も数える。名前と年は最初に答えた組', () => {
    const c1 = conflict('c1', 'ピー 直轄領', 'ワイ', 1150);
    const c2 = conflict('c2', 'ワイ', 'ゼット', 1400);
    expect(committedWith([c1], [c1, c2])).toBe(
      SPLIT_DONE + RESOLVED_STRINGS.many('ピー 直轄領', 'ワイ', 1, formatTimePoint(timePointYear(1150))),
    );
  });

  it('頂点の番号の対応は、解決した記録から作って、選んでいる頂点の付け替えに渡す', () => {
    const c1 = conflict('c1', 'ピー 直轄領', 'ワイ', 1150);
    const renames = new Map([[asVertexId('a0'), asVertexId('n1')]]);
    const vertexRenamesIn = vi.fn(() => renames);
    const recordCommit = vi.fn<(...args: unknown[]) => string>(() => '');
    committedWith([c1], [c1], { preference: { featureId: asFeatureId('A') }, vertexRenamesIn }, undefined, recordCommit);
    expect(vertexRenamesIn).toHaveBeenCalledWith({ histories: [{}] });
    expect(recordCommit.mock.calls[0]?.[1]).toEqual({ featureId: asFeatureId('A'), vertexRenames: renames });
  });

  it('入力を破棄する確認を省くかは、記録した後の受け口の有無でなく、省く理由の有無で決める', () => {
    const c1 = conflict('c1', 'ピー 直轄領', 'ワイ', 1150);
    for (const [followUp, asks] of [
      [{}, 1],
      [{ onCommitted: vi.fn() }, 1],
      [{ onCommitted: vi.fn(), draftSettled: 'recordsDraft' }, 0],
      [{ onCommitted: vi.fn(), draftSettled: 'discardApproved' }, 0],
    ] as const) {
      const ask = vi.fn(() => false);
      committedWith([c1], [c1], followUp, ask);
      expect(ask).toHaveBeenCalledTimes(asks);
    }
  });

  it('1 回で確定したら、その回の組だけを言う', () => {
    const c1 = conflict('c1', 'ピー 直轄領', 'ワイ', 1150);
    expect(committedWith([c1], [c1])).toBe(
      SPLIT_DONE + RESOLVED_STRINGS.one('ピー 直轄領', 'ワイ', formatTimePoint(timePointYear(1150))),
    );
  });
});
