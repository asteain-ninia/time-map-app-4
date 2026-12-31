import { useEffect, type RefObject } from 'react';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { buildMarkedHighlight } from '../../render/reaffiliation-batch';
import type { AddHostPorts } from '../add/host-ports';
import type { DomainRoot } from '../consistency-context';
import { featuresAt } from '../live-lookup';
import { moveTrailerKey, type StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS } from '../shell/strings';
import { TIME_CHANGE_SOURCE, type createSessionStore } from '../state/store';
import { formatTimePoint } from '../timeline/time-display';
import { absentSelectionAt } from '../tool-bootstraps';
import { markedDrawInputs } from './marked-shapes';

export function useMarkedHighlight(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  markedFeatures: ReadonlySet<FeatureId>,
  rendererRef: RefObject<Pick<AddHostPorts, 'drawMarked'>>,
  statusMessageStore: StatusMessageStore,
  noticeAfterRangeClamp: (text: string, time: TimePoint) => void,
  calendar: Calendar,
): void {
  // 年と記録の変化は App 全体を描き直さずに地図へ反映する。
  useEffect(() => {
    const paint = (): void => {
      const s = store.getState();
      rendererRef.current?.drawMarked(
        buildMarkedHighlight(markedDrawInputs(s.domain, s.currentTime, s.ledger.marked)),
      );
    };
    paint();
    let lastDomain = store.getState().domain;
    let lastTime = store.getState().currentTime;
    return store.subscribe((s) => {
      if (s.domain === lastDomain && s.currentTime === lastTime) return;
      const timeMoved = s.currentTime !== lastTime;
      lastDomain = s.domain;
      lastTime = s.currentTime;
      // 再生中は年の移動の通知がないため、外した件数はここでも知らせる。
      if (timeMoved) statusMessageStore.clearMoveTrailers();
      // ファイルを開いた直後に古いチェックを書き戻さないよう、ストアから読む。
      const marked = s.ledger.marked;
      if (marked.size > 0) {
        const alive = new Set(featuresAt(s.domain, s.currentTime).map((f) => f.id));
        const kept = [...marked].filter((id) => alive.has(id));
        const dropped = marked.size - kept.length;
        if (dropped > 0) s.setFeatureMarks(kept);
        if (dropped > 0 && timeMoved) {
          const text = APP_STRINGS.markDroppedByTime(dropped);
          noticeAfterRangeClamp(text, s.currentTime);
          statusMessageStore.stageMoveTrailer(moveTrailerKey(s.currentTime), text);
        }
      }
      // 再生中はコマごとの通知を避ける。
      if (timeMoved && s.lastTimeChangeSource !== TIME_CHANGE_SOURCE.Playback) {
        const absent = absentSelectionAt(s.domain, s.selection.activeFeature, s.currentTime, calendar);
        if (absent !== null) {
          statusMessageStore.stageMoveTrailer(
            moveTrailerKey(s.currentTime),
            absent.merged === undefined
              ? APP_STRINGS.selectionAbsentAtYear(absent.name, formatTimePoint(s.currentTime))
              : APP_STRINGS.selectionAbsentMerged(
                  absent.merged.name,
                  absent.merged.side,
                  formatTimePoint(s.currentTime),
                  formatTimePoint(absent.merged.at),
                ),
            // 続けて別の地物を選び直したら、もう当てはまらない。
            () => store.getState().activeFeature === s.activeFeature,
          );
        }
      }
      paint();
    });
  }, [store, markedFeatures, statusMessageStore, noticeAfterRangeClamp, calendar]);
}
