import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS, SENTENCE_END } from '../shell/strings';
import { TIME_CHANGE_SOURCE } from '../state/store';
import { DRAG_CANCEL_CAUSE } from './drag-year';
import { useDragYearHost } from './useDragYearHost';

it('地図と時間軸が同じ参照を保ち、ドラッグ中に再生を始めても停止する', () => {
  const status = new StatusMessageStore();
  const cancelled = { current: false };
  const movedTo = { current: null };
  const { result, rerender } = renderHook(() => useDragYearHost(status, cancelled, movedTo));
  const { dragYearHostRef, stopPlaybackRef } = result.current;
  const stop = vi.fn(() => true);
  stopPlaybackRef.current = stop;
  dragYearHostRef.current?.pressBegan();
  expect(status.get()?.text).toBe(APP_STRINGS.dragStoppedPlayback);
  rerender();
  expect(result.current.dragYearHostRef).toBe(dragYearHostRef);
  expect(result.current.stopPlaybackRef).toBe(stopPlaybackRef);
  dragYearHostRef.current?.timeMoveRefused(TIME_CHANGE_SOURCE.NumericJump);
  expect(status.get()?.text).toBe(APP_STRINGS.dragHoldsTime);
  expect(stop).toHaveBeenCalledOnce();
  dragYearHostRef.current?.timeMoveRefused(TIME_CHANGE_SOURCE.Playback);
  expect(stop).toHaveBeenCalledTimes(2);
  expect(status.get()?.text).toBe(APP_STRINGS.dragStoppedPlayback);
});

it('B1540: 引いている間は再生の開始を断って知らせ、引いていなければ断らない', () => {
  const status = new StatusMessageStore();
  const { result } = renderHook(() => useDragYearHost(status, { current: false }, { current: null }));
  const { dragYearHostRef, refusePlaybackStartRef } = result.current;
  expect(refusePlaybackStartRef.current?.()).toBe(false);
  dragYearHostRef.current?.registerEditPressProbe(() => true);
  expect(refusePlaybackStartRef.current?.()).toBe(true);
  expect(status.get()?.text).toBe(APP_STRINGS.dragStoppedPlayback);
  dragYearHostRef.current?.registerEditPressProbe(() => false);
  expect(refusePlaybackStartRef.current?.()).toBe(false);
  dragYearHostRef.current?.registerEditPressProbe(null);
  expect(refusePlaybackStartRef.current?.()).toBe(false);
});

it('記録の変更では結果に続けて中止を知らせ、読み込みでは反映用の印を残す', async () => {
  const status = new StatusMessageStore();
  const cancelled = { current: false };
  const movedTo = { current: null };
  const { result } = renderHook(() => useDragYearHost(status, cancelled, movedTo));
  const host = result.current.dragYearHostRef.current;
  const year = timePointYear(1500);
  host?.cancelled(DRAG_CANCEL_CAUSE.Document, year);
  status.success('OK');
  await Promise.resolve();
  expect(status.get()?.text).toBe(`OK${SENTENCE_END}${APP_STRINGS.dragCancelledByDocument}`);
  expect(cancelled.current).toBe(false);
  host?.cancelled(DRAG_CANCEL_CAUSE.LoadStarted, year);
  expect(status.get()?.text).toBe(APP_STRINGS.dragCancelledByLoadStart);
  expect(cancelled.current).toBe(true);
});

it('年の補正でドラッグを取り消したら、年が動いたことを別の文で重ねて言わせない', async () => {
  const status = new StatusMessageStore();
  const year = timePointYear(1500);
  const movedTo: { current: TimePoint | null } = { current: year };
  const { result } = renderHook(() => useDragYearHost(status, { current: false }, movedTo));
  result.current.dragYearHostRef.current?.cancelled(DRAG_CANCEL_CAUSE.Time, year);
  expect(movedTo.current).toBeNull();
  status.success('OK');
  await Promise.resolve();
  expect(status.get()?.text).toBe(`OK${SENTENCE_END}${APP_STRINGS.dragCancelledByRange('1500年')}`);
});
