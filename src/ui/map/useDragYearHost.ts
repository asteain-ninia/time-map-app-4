import { useRef, type MutableRefObject } from 'react';
import type { TimePoint } from '../../domain/time/time-point';
import type { StatusMessageStore } from '../shell/status-message';
import { APP_STRINGS, SENTENCE_END } from '../shell/strings';
import { TIME_CHANGE_SOURCE } from '../state/store';
import { formatTimePoint } from '../timeline/time-display';
import { DRAG_CANCEL_CAUSE, type DragYearHost } from './drag-year';

export function useDragYearHost(
  statusMessageStore: StatusMessageStore,
  dragCancelledByLoadRef: MutableRefObject<boolean>,
  // 設定の補正で年が移動した先。取り消しのメッセージにも年を表示するので、表示したら null に戻す。
  rangeClampMovedToRef: MutableRefObject<TimePoint | null>,
): {
  readonly dragYearHostRef: MutableRefObject<DragYearHost | null>;
  readonly stopPlaybackRef: MutableRefObject<(() => boolean) | null>;
  /** 引いている間なら知らせを出して真を返す。再生を始める前に時間軸が呼ぶ。 */
  readonly refusePlaybackStartRef: MutableRefObject<(() => boolean) | null>;
} {
  const dragYearHostRef = useRef<DragYearHost | null>(null);
  const stopPlaybackRef = useRef<(() => boolean) | null>(null);
  const refusePlaybackStartRef = useRef<(() => boolean) | null>(null);
  const editPressProbeRef = useRef<(() => boolean) | null>(null);

  refusePlaybackStartRef.current = () => {
    if (editPressProbeRef.current?.() !== true) return false;
    statusMessageStore.notice(APP_STRINGS.dragStoppedPlayback);
    return true;
  };

  dragYearHostRef.current = {
    registerEditPressProbe: (probe) => {
      editPressProbeRef.current = probe;
    },
    pressBegan: () => {
      if (stopPlaybackRef.current?.() === true) {
        statusMessageStore.notice(APP_STRINGS.dragStoppedPlayback);
      }
    },
    timeMoveRefused: (source) => {
      // 引いている最中に再生を始めた（Space・ボタン）。最初の 1 コマで止める。
      if (source === TIME_CHANGE_SOURCE.Playback && stopPlaybackRef.current?.() === true) {
        statusMessageStore.notice(APP_STRINGS.dragStoppedPlayback);
        return;
      }
      statusMessageStore.refusalKeepingAction(APP_STRINGS.dragHoldsTime);
    },
    cancelled: (cause, time) => {
      // ストアへの書き込みの途中で呼ばれ、結果の文（「元に戻しました」など）はこの後に出る。
      // 上書きされないよう、いまの処理が終わってから後ろへ続ける。
      const sayAfterResult = (text: string): void => {
        const before = statusMessageStore.get();
        queueMicrotask(() => {
          const now = statusMessageStore.get();
          if (now === null || now === before) {
            statusMessageStore.notice(text);
            return;
          }
          const lead = now.text.endsWith(SENTENCE_END) ? now.text : `${now.text}${SENTENCE_END}`;
          statusMessageStore.notice(`${lead}${text}`);
        });
      };
      switch (cause) {
        case DRAG_CANCEL_CAUSE.Time:
          rangeClampMovedToRef.current = null;
          sayAfterResult(APP_STRINGS.dragCancelledByRange(formatTimePoint(time)));
          return;
        case DRAG_CANCEL_CAUSE.Project:
          // 読み込みは反映の直後に状態行を消すので、描画の後で言う。
          dragCancelledByLoadRef.current = true;
          return;
        case DRAG_CANCEL_CAUSE.LoadStarted:
          // いま言い、反映まで進むと状態行が消えるので、もう一度言う。
          statusMessageStore.notice(APP_STRINGS.dragCancelledByLoadStart);
          dragCancelledByLoadRef.current = true;
          return;
        case DRAG_CANCEL_CAUSE.Document:
          sayAfterResult(APP_STRINGS.dragCancelledByDocument);
          return;
        case DRAG_CANCEL_CAUSE.Board:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByBoard);
          return;
        case DRAG_CANCEL_CAUSE.WindowLeft:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByWindowLeft);
          return;
        case DRAG_CANCEL_CAUSE.LostRelease:
          statusMessageStore.notice(APP_STRINGS.dragCancelledByLostRelease);
          return;
      }
    },
  };
  return { dragYearHostRef, stopPlaybackRef, refusePlaybackStartRef };
}
