// 描きかけや対象を手放した知らせと、確定の結果を状態行へつなぐ。
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import type { StoreApi } from 'zustand/vanilla';
import type { FeatureId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';
import { ADD_STRINGS, type SaveNavigationKind } from './add/strings';
import type { DomainRoot } from './consistency-context';
import { featureByIdAt } from './live-lookup';
import { useDragYearHost } from './map/useDragYearHost';
import type { OptionBarStore, OptionBarAction } from './shell/option-bar';
import { moveTrailerKey, stageDraftDiscardMoveTrailer, type StatusMessageStore, type StatusMessage } from './shell/status-message';
import { APP_STRINGS, DRAFT_DISCARD_STRINGS } from './shell/strings';
import { DRAFT_LOSS_CAUSE, type DraftLossCause } from './shell/useDraftTimeGate';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { formatTimePoint } from './timeline/time-display';

export interface DeleteToolResult {
  readonly targetId: FeatureId;
  readonly domain: DomainRoot;
  readonly time: TimePoint;
  readonly message: StatusMessage;
}

export function useDraftLossNotices(
  store: StoreApi<SessionStore<DomainRoot>>,
  statusMessageStore: StatusMessageStore,
  dragCancelledByLoadRef: MutableRefObject<boolean>,
) {
  // 設定の補正で年が動いた先。同じ補正をほかの文（捨てた下書き・取り消したドラッグ）で表示したら、
  // 重複して表示しないよう null に戻す。
  const rangeClampMovedToRef = useRef<TimePoint | null>(null);
  useEffect(
    () =>
      store.getState().addTimeChangeGate((time, source) => {
        if (source === TIME_CHANGE_SOURCE.RangeClamp) rangeClampMovedToRef.current = time;
        return false;
      }),
    [store],
  );
  const { dragYearHostRef, stopPlaybackRef, refusePlaybackStartRef } = useDragYearHost(
    statusMessageStore, dragCancelledByLoadRef, rangeClampMovedToRef,
  );
  // 下書きを捨てたときの文。続けて選択を解除したときは、同じ文の後ろへ続ける。
  const selectionDiscardNoticeRef = useRef<string | null>(null);
  // 終了や歴史の錨の作成で選択が変わると、次の描画で下書きの破棄の知らせが届く。それを確定の結果の
  // 後ろへ続けるために控える。
  const operationResultRef = useRef<StatusMessage | null>(null);
  // すべての年からの削除でツールが同じ面を手放す描画では、削除を知らせた文を残す。
  const deleteResultRef = useRef<DeleteToolResult | null>(null);
  const onToolDraftDiscarded = useCallback(
    (count: number) => {
      const text = ADD_STRINGS.draftDiscarded(count);
      const operationResult = operationResultRef.current;
      if (operationResult !== null && statusMessageStore.get() === operationResult) {
        statusMessageStore.noticeAfter(text);
        operationResultRef.current = statusMessageStore.get();
      } else {
        statusMessageStore.notice(text);
      }
      selectionDiscardNoticeRef.current = statusMessageStore.get()?.text ?? null;
    },
    [statusMessageStore],
  );
  // 設定の補正で出した文とその年（同じ補正で起きたことを、同じ文の後ろへ続けるために覚える）。
  const rangeClampNoticeRef = useRef<{ readonly text: string; readonly timeKey: string } | null>(null);
  /**
   * 年の補正と同時に起きたこと（チェックが外れた、対象を手放した）を、同じ年にいる間なら補正の
   * 文の後ろへ続ける。別々に出すと、補正の文が上書きされて読めない。
   */
  const noticeAfterRangeClamp = useCallback(
    (text: string, time: TimePoint): void => {
      const clamp = rangeClampNoticeRef.current;
      const timeKey = moveTrailerKey(time);
      if (clamp === null || clamp.timeKey !== timeKey || statusMessageStore.get()?.text !== clamp.text) {
        statusMessageStore.notice(text);
        return;
      }
      const joined = `${clamp.text}${text}`;
      rangeClampNoticeRef.current = { text: joined, timeKey };
      statusMessageStore.notice(joined);
    },
    [statusMessageStore],
  );
  /**
   * 確定（設定の［保存］・取り消し・やり直し）を実行し、途中で年の補正の文が出ていたら、結果の文の
   * 後で出し直す。補正の文は処理の途中で出るので、そのままでは結果の文に上書きされる。補正で年が
   * 動いたのにまだ表示されていなければ、結果の文の後ろへ、動いた先の年を続ける。
   */
  const keepRangeClampNotice = useCallback(
    (commit: () => void): void => {
      const before = rangeClampNoticeRef.current;
      rangeClampMovedToRef.current = null;
      commit();
      const clamp = rangeClampNoticeRef.current;
      if (clamp !== null && clamp !== before) {
        statusMessageStore.notice(clamp.text);
        return;
      }
      const movedTo = rangeClampMovedToRef.current;
      if (movedTo === null) return;
      statusMessageStore.noticeAfter(APP_STRINGS.yearMovedByRange(formatTimePoint(movedTo)));
      const said = statusMessageStore.get();
      if (said !== null) rangeClampNoticeRef.current = { text: said.text, timeKey: moveTrailerKey(movedTo) };
    },
    [statusMessageStore],
  );
  // 年の移動・設定の補正・読み込みで捨てた下書きを知らせる。年の移動では、移動の知らせに
  // 上書きされないよう、後ろへ続ける文としても控える。
  const onToolDraftLost = useCallback(
    (what: string, cause: DraftLossCause, time: TimePoint) => {
      switch (cause) {
        case DRAFT_LOSS_CAUSE.TimeMoved:
          statusMessageStore.notice(what);
          stageDraftDiscardMoveTrailer(statusMessageStore, time, what);
          return;
        case DRAFT_LOSS_CAUSE.RangeClamped: {
          const text = DRAFT_DISCARD_STRINGS.rangeClampedDiscarded(formatTimePoint(time), what);
          rangeClampNoticeRef.current = { text, timeKey: moveTrailerKey(time) };
          statusMessageStore.notice(text);
          return;
        }
        case DRAFT_LOSS_CAUSE.ProjectSwitched:
          // いま出ている文は同じ読み込みのものなので、上書きせず後ろへ続ける。複数の下書きを同時に
          // 捨てても、全部読める。
          statusMessageStore.noticeAfter(DRAFT_DISCARD_STRINGS.projectSwitchedDiscarded(what));
          return;
        case DRAFT_LOSS_CAUSE.SelectionMoved:
        case DRAFT_LOSS_CAUSE.ToolSwitched:
          selectionDiscardNoticeRef.current = what;
          statusMessageStore.notice(what);
          return;
      }
    },
    [statusMessageStore],
  );
  const onAddPendingNavigationLost = useCallback((kind: SaveNavigationKind) => {
    // 地物の追加の結果の後ろへ続け、保存自体は成功したという文も残す。
    statusMessageStore.noticeAfter(ADD_STRINGS.saveNavigationNotApplied(kind));
  }, [statusMessageStore]);
  // ツールの対象がこの年に存在しなくなり、手放したことを知らせる。移動の知らせに
  // 上書きされないよう、後ろへ続ける文としても控える。
  const announceToolTargetGone = useCallback(
    (targetId: FeatureId, goneText: string) => {
      const s = store.getState();
      const time = s.currentTime;
      // 面がこの年に存在するなら、消えたのではなく非表示で描かれなくなっただけなので、文を分ける。
      const hidden = featureByIdAt(s.domain, time, targetId) !== undefined;
      const result = statusMessageStore.get();
      const deletion = deleteResultRef.current;
      if (!hidden && deletion !== null && deletion.targetId === targetId &&
          deletion.domain === s.domain && deletion.time === time && deletion.message === result) {
        deleteResultRef.current = null;
        return;
      }
      const text = hidden ? APP_STRINGS.toolTargetReleasedHidden : goneText;
      const shown = result?.text;
      if (operationResultRef.current !== null && result === operationResultRef.current) {
        statusMessageStore.noticeAfter(text);
        operationResultRef.current = statusMessageStore.get();
      } else if (hidden && shown !== undefined && shown === selectionDiscardNoticeRef.current) {
        // 一覧で選んで下書きを捨てた直後なら、捨てたことが読めるように同じ文の後ろへ続ける。
        statusMessageStore.notice(`${shown}${text}`);
      } else {
        noticeAfterRangeClamp(text, time);
      }
      statusMessageStore.stageMoveTrailer(moveTrailerKey(time), text);
    },
    [noticeAfterRangeClamp, statusMessageStore, store],
  );
  const onToolTargetGone = useCallback(
    (targetId: FeatureId) => announceToolTargetGone(targetId, APP_STRINGS.toolTargetGoneByTime),
    [announceToolTargetGone],
  );
  // 所属変更の対象は国（集約地物）のことが多いので、面でなく地物と書く。
  const onReparentTargetGone = useCallback(
    (targetId: FeatureId) => announceToolTargetGone(targetId, APP_STRINGS.toolFeatureTargetGoneByTime),
    [announceToolTargetGone],
  );
  return {
    dragYearHostRef,
    stopPlaybackRef,
    refusePlaybackStartRef,
    operationResultRef,
    deleteResultRef,
    onToolDraftDiscarded,
    noticeAfterRangeClamp,
    keepRangeClampNotice,
    onToolDraftLost,
    onAddPendingNavigationLost,
    onToolTargetGone,
    onReparentTargetGone,
  };
}

export function useResultNotices(
  statusMessageStore: StatusMessageStore,
  optionBarStore: OptionBarStore,
) {
  // 編集の結果を状態行へ渡す唯一の口。
  const announceResult = useCallback(
    (text: string): void => {
      statusMessageStore.success(text);
    },
    [statusMessageStore],
  );
  /** 直前に出した結果の後ろへ文を続ける（{@link announceResult} の直後に使う）。 */
  const announceAfterResult = useCallback(
    (text: string): void => {
      statusMessageStore.noticeAfter(text);
    },
    [statusMessageStore],
  );

  /**
   * 断りの理由を、状態行の「直前の結果」と、長い文も読めるオプションバーの両方に出す。
   * ツールを選んでいなくても出る。
   */
  const announceRefusal = useCallback(
    (text: string | null, actions: readonly OptionBarAction[] = []): void => {
      // `null` は前の断りを取り下げる。やり直して通ったのに理由が残ると、直っていないように読める。
      // 状態行の「直前の結果」は消さない。
      if (text === null) {
        optionBarStore.setNextStep(null);
        return;
      }
      statusMessageStore.failure(text);
      optionBarStore.setNextStep(text, actions, null, true);
    },
    [statusMessageStore, optionBarStore],
  );
  return { announceResult, announceAfterResult, announceRefusal };
}
