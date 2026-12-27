// UI layer (timeline): 一覧の行（右サイドバーの歴史の錨・一覧の通史）から、その歴史の錨の開始へ年を動かす手。
//
// 店の `setCurrentTime` は範囲の外の年を端へ寄せるので、行からそのまま呼ぶと、押した行と違う年へ黙って
// 移る。ここで先に範囲を見て、外なら年を動かさずに理由を言う。判定と文は時間軸の年の欄・前後の錨への
// 移動と同じ 1 本（{@link outOfRangeMessageFor}）。

import { useCallback, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { StatusMessageStore } from '../shell/status-message';
import { TIME_CHANGE_SOURCE, type MoveTime, type SessionStore } from '../state/store';

import { RAIL_STRINGS } from './rail-strings';
import { formatTimePoint } from './time-display';
import { outOfRangeMessageFor } from './useTimeline';

/**
 * `move(point, onArrived, onStayed)`。`onArrived` は年が動いた後の続き（下書きの確認で止まったら走らず、
 * ［破棄する］で走る）。`onStayed` は範囲の外で年を動かさなかったときに、理由を言う前に走る。
 *
 * 断りは時間軸の断りと同じく状態行だけに出す。画面上部の「次の一手」にも出すと、ほかの入口で年を動かした
 * 後も残り、構えている道具の案内も隠れる。
 *
 * `moveTime` は年を移ったことを言う口（B541）。省略すると店の `setCurrentTime` を直接呼ぶ。
 */
export function useRowTimeMove<S>(
  store: StoreApi<SessionStore<S>>,
  calendar: Calendar,
  statusMessages: StatusMessageStore | undefined,
  moveTime?: MoveTime,
): (point: TimePoint, onArrived: () => void, onStayed?: () => void) => void {
  // ここで表示した拒否メッセージ。状態行の表示は自動では消えないため、まだ残っていれば、移動が
  // 完了した時点で置き換える。
  const refusedRef = useRef<string | null>(null);
  return useCallback(
    (point, onArrived, onStayed) => {
      const s = store.getState();
      const message = outOfRangeMessageFor(point, s.timelineMin, s.timelineMax, calendar);
      if (message !== null) {
        onStayed?.();
        refusedRef.current = message;
        statusMessages?.failure(message);
        return;
      }
      // 移ったことを口が言うなら、同じ文を重ねない。もうその時点に居るときは、口は何も言わない。
      const announced = moveTime !== undefined && compare(s.currentTime, point, calendar) !== 0;
      (moveTime ?? s.setCurrentTime)(point, TIME_CHANGE_SOURCE.AnchorSync, () => {
        onArrived();
        const refused = refusedRef.current;
        refusedRef.current = null;
        if (announced || refused === null || statusMessages?.get()?.text !== refused) return;
        statusMessages.notice(RAIL_STRINGS.movedTo(formatTimePoint(point)));
      });
    },
    [store, calendar, statusMessages, moveTime],
  );
}
