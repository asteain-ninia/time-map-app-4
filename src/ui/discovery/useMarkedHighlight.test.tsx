import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useStore } from 'zustand';
import { history, leafTile } from '../../domain/deletion/fixtures';
import type { DomainProject } from '../../domain/persistence/serialize';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { buildEmptyProject } from '../file-ops/save-context';
import { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS } from '../shell/strings';
import { createSessionStore, TIME_CHANGE_SOURCE } from '../state/store';
import { useMarkedHighlight } from './useMarkedHighlight';

it('チェックが同じなら地図だけを描き直し、存在しない年ではチェックを外し、閉じると購読を外す', () => {
  const { feature, vertices } = leafTile('a', 0, 0, 20, 20);
  const store = createSessionStore<DomainProject>({
    initialDomain: {
      ...buildEmptyProject(),
      histories: [history('a', [{ year: 1000, features: [feature], vertices }])],
    },
    initial: { currentTime: timePointYear(1100) },
  });
  store.getState().setFeatureMarks([feature.id]);
  const drawMarked = vi.fn();
  const rendererRef = { current: { drawMarked } };
  const status = new StatusMessageStore();
  const notice = vi.fn();
  const render = vi.fn();
  const { unmount } = renderHook(() => {
    render();
    const marked = useStore(store, (s) => s.ledger.marked);
    useMarkedHighlight(store, marked, rendererRef, status, notice, getCalendar('gregorian'));
  });
  const move = (year: number): void => {
    act(() => { store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump); });
  };
  expect(drawMarked).toHaveBeenCalledWith(expect.arrayContaining([expect.anything()]));
  move(1200);
  expect(drawMarked).toHaveBeenCalledTimes(2);
  expect(render).toHaveBeenCalledOnce();
  expect(notice).not.toHaveBeenCalled();
  move(900);
  expect(store.getState().ledger.marked.size).toBe(0);
  expect(notice).toHaveBeenCalledWith(APP_STRINGS.markDroppedByTime(1), timePointYear(900));
  expect(drawMarked).toHaveBeenLastCalledWith([]);
  expect(render).toHaveBeenCalledTimes(2);
  unmount();
  drawMarked.mockClear();
  move(1100);
  expect(drawMarked).not.toHaveBeenCalled();
});
