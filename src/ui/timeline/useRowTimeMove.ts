// 一覧の行（右サイドバーの歴史の錨・一覧の通史）から、その年へ移る。範囲の外なら、動かさずに理由を
// 表示する（{@link outOfRangeMessageFor}）。`setCurrentTime` をそのまま呼ぶと、通知せずに端の年へ
// 移る。

import { useCallback, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { StatusMessageStore } from '../shell/status-message';
import { TIME_CHANGE_SOURCE, type MoveTime, type SessionStore, type TimeMoveOptions } from '../state/store';

import { RAIL_STRINGS } from './rail-strings';
import { formatTimePoint } from './time-display';
import { outOfRangeMessageFor } from './useTimeline';

/**
 * `move(point, onArrived, onStayed)`。`onArrived` は、年が動いた後に呼ぶ。下書きの確認で
 * 止まったら、［破棄する］の後に呼ぶ。`onStayed` は、範囲の外で動かさなかったとき、
 * 理由を言う前に呼ぶ。
 *
 * 理由は状態行だけに出す。「次の一手」にも出すと、ほかの所で年を動かした後も残る。
 *
 * `moveTime` は、年を動かして、動いたと言う関数。省けば `setCurrentTime` を呼ぶ。`options` は、
 * 移動と一緒に選ぶもの（`TimeMoveOptions`）。
 */
export function useRowTimeMove<S>(
  store: StoreApi<SessionStore<S>>,
  calendar: Calendar,
  statusMessages: StatusMessageStore | undefined,
  moveTime?: MoveTime,
): (point: TimePoint, onArrived: () => void, onStayed?: () => void, options?: TimeMoveOptions) => void {
  // ここで出した断りのメッセージ。まだ表示されていれば、移動できたときに置き換える。
  const refusedRef = useRef<string | null>(null);
  return useCallback(
    (point, onArrived, onStayed, options) => {
      const s = store.getState();
      const message = outOfRangeMessageFor(point, s.timelineMin, s.timelineMax, calendar);
      if (message !== null) {
        onStayed?.();
        refusedRef.current = message;
        statusMessages?.failure(message);
        return;
      }
      // `moveTime` が表示するなら、同じメッセージを重ねない。すでにその年にいるときは、`moveTime`
      // は何も表示しない。
      const announced = moveTime !== undefined && compare(s.currentTime, point, calendar) !== 0;
      (moveTime ?? s.setCurrentTime)(point, TIME_CHANGE_SOURCE.AnchorSync, () => {
        onArrived();
        const refused = refusedRef.current;
        refusedRef.current = null;
        if (announced || refused === null || statusMessages?.get()?.text !== refused) return;
        statusMessages.notice(RAIL_STRINGS.movedTo(formatTimePoint(point)));
      }, options);
    },
    [store, calendar, statusMessages, moveTime],
  );
}
