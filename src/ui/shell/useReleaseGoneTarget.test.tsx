// 掴んだ面が居なくなったら手放す見張り（輪郭・穴あけが共有する）。

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import type { DraftSwitchGuard } from './useDraftSwitchGuard';
import { useReleaseGoneTarget } from './useReleaseGoneTarget';

const TARGET = asFeatureId('f1');

function setup(initial: { readonly armed?: boolean; readonly watching?: boolean; readonly boardOpen?: boolean } = {}) {
  const store = createSessionStore<object>({ initialDomain: {}, initial: { currentTime: timePointYear(0) } });
  const releaseTarget = vi.fn();
  const forgetOwnPromotion = vi.fn();
  const onTargetGone = vi.fn();
  // 100 年から後には居ない面。
  const resolveFeature = (): object | undefined => (store.getState().currentTime.year < 100 ? {} : undefined);
  const view = renderHook(
    ({ armed = true, watching = true, boardOpen = false }) => {
      const guard = {
        armed,
        pending: boardOpen ? 'tool' : null,
        isBoardOpen: () => boardOpen,
      } as unknown as DraftSwitchGuard;
      useReleaseGoneTarget({
        store, targetId: TARGET, resolveFeature, guard, watching, releaseTarget, forgetOwnPromotion, onTargetGone,
      });
    },
    { initialProps: initial },
  );
  const leave = (): void => act(() => store.getState().setCurrentTime(timePointYear(100), TIME_CHANGE_SOURCE.NumericJump));
  return { view, leave, releaseTarget, forgetOwnPromotion, onTargetGone };
}

describe('useReleaseGoneTarget', () => {
  it('居るあいだは手放さず、居ない年へ移ると 1 回だけ手放して知らせる', () => {
    const s = setup();
    expect(s.releaseTarget).not.toHaveBeenCalled();
    s.leave();
    expect(s.releaseTarget).toHaveBeenCalledTimes(1);
    expect(s.forgetOwnPromotion).toHaveBeenCalledTimes(1);
    expect(s.onTargetGone.mock.calls).toEqual([[TARGET]]);
  });

  it('板が出ているあいだは待ち、板が閉じてもまだ居なければ手放す', () => {
    const s = setup({ boardOpen: true });
    s.leave();
    expect(s.releaseTarget).not.toHaveBeenCalled();
    s.view.rerender({ boardOpen: false });
    expect(s.releaseTarget).toHaveBeenCalledTimes(1);
  });

  it.each([{ armed: false }, { watching: false }])('道具を構えていない・見張る局面でないときは手放さない（%o）', (props) => {
    const s = setup(props);
    s.leave();
    expect(s.releaseTarget).not.toHaveBeenCalled();
    expect(s.onTargetGone).not.toHaveBeenCalled();
  });
});
