// B468: 面・頂点の移動（ドラッグ）が重なりで止まった場面でも、
// 断られた選び方を覚える案内が出るよう、照合の口を必ず渡す。

import { describe, expect, it, vi } from 'vitest';

import { asFeatureId } from '../domain/ids';
import { timePointYear } from '../domain/time/time-point';
import { captureCurrentFor, editConflictPending } from './useConflictHandlers';

describe('移動の入口の重なり解決', () => {
  it('照合の口と、確定後に選び直す地物を板へ渡す', () => {
    const captureCurrent = vi.fn(() => () => true);
    const pending = { conflicts: [], trialState: {} } as never;
    const applyResolutions = vi.fn() as never;
    const applyResolutionsWithProgress = vi.fn();
    const state = editConflictPending({
      pending,
      applyResolutions,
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
