// 時間軸。上から、読み取り・歴史の帯・目盛り・操作のボタンの 4 段で、高さは 112px に固定する。
// 変わると地図が動く。
//
// 年の変更は、全部 `useTimeline` を通る。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MutableRefObject,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { compare, normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { publishRailObservation } from '../e2e/rail-observation';
import type { AnchorStartEditOrigin } from '../property/anchor-start-edit';
import { decideEditPlan, EDIT_PLAN_STRINGS } from '../property/edit-plan';
import { absenceKindOf, existenceStatusAt } from '../property/existence-status';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { moveTrailerKey, stageDraftDiscardMoveTrailer, type StatusMessageStore } from '../shell/status-message';
import { TIME_CHANGE_SOURCE, type MoveTime, type SessionStore, type TimeChangeSource, type TimeMoveOptions } from '../state/store';
import { nextAnchorIndex, previousAnchorIndex, type LaneLabel } from '../time/anchor-lane';
import { railFoldOf, type RailFoldLevel } from '../time/rail-fold';
import { viewMaxTime, viewMinTime, viewSpanDays } from '../time/timebar';

import type { AnchorEntry } from '../../domain/anchor-series';
import { canEdit } from '../shell/permissions';

import { AnchorLane, type LaneContextRequest } from './AnchorLane';
import { endAtAnchorTime } from './end-at-anchor';
import { RailContextMenu } from './RailContextMenu';
import { RAIL_MENU_ITEM, composeRailMenu, type RailMenuItemId } from './rail-menu';
import { RailControls } from './RailControls';
import { RailTicks } from './RailTicks';
import { RAIL_STRINGS, railSpanNote } from './rail-strings';
import { clampToRange, formatTimePoint, formatYear, granularityNote } from './time-display';
import { STEP_UNIT, stepTimePoint, type StepDirection, type StepUnit } from './step';
import { useAnchorLane } from './useAnchorLane';
import { useRailView } from './useRailView';
import { useTimeline } from './useTimeline';
import { usePlayback, type PlaybackEdgeNotice } from './usePlayback';
import { useYearHistory, YEAR_RUN } from './useYearHistory';

/** ホイール 1 段のズームの刻み（`timebar.ZOOM_STEP` の指数）。 */
const WHEEL_NOTCHES = 1;
/** 拡大ボタン 1 押しぶんの刻み（ホイールより大きく動かす）。 */
const BUTTON_NOTCHES = 4;
/** Shift＋ホイールの横スクロール量（軸の幅に対する割合）。 */
const SCROLL_FRACTION = 0.15;

export interface TimelineProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /** 目盛りラベルの目標本数。 */
  readonly targetTicks?: number;
  /** コマンドの登録先。登録しないと、メニューの項目が押せない。省けば登録しない。 */
  readonly registry?: CommandRegistry;
  /** 断りの文の行き先（状態行の「直前の結果」枠）。 */
  readonly statusMessages?: StatusMessageStore;
  /** ポップオーバーの開閉を合成ルートへ報せる（鍵盤の持ち主の導出）。 */
  readonly onPopoverOpenChange?: (open: boolean) => void;
  /** プロジェクトを引く関数。歴史の帯に使う。無ければ帯は空。 */
  readonly getRoot?: () => DomainProject;
  /**
   * ダイアログかメニューが開いているか。開いたら再生を止める。後ろで年が進むと、
   * 何年の話に答えたのか分からなくなる。閉じても、再生は始めない。
   */
  readonly modalOpen?: boolean;
  /** 再生を止める関数の置き場。止めたら true。地図で頂点や面をつかんだときに呼ぶ。 */
  readonly stopPlaybackRef?: MutableRefObject<(() => boolean) | null>;
  /** 頂点や面を引いている間なら知らせを出して真を返す関数。再生を始める前に呼ぶ。 */
  readonly refusePlaybackStartRef?: MutableRefObject<(() => boolean) | null>;
  /** ほかの所（Ctrl+P・右サイドバー・一覧）から年を動かす関数の置き場。 */
  readonly moveTimeRef?: MutableRefObject<MoveTime | null>;
  /** 右クリックのメニューの開閉を伝える。 */
  readonly onMenuOpenChange?: (open: boolean) => void;
  /** 右クリック「この年に歴史の錨を作成」。`move` は、作成を決めた後でその年へ移る関数。 */
  readonly onRequestCreateAnchor?: (featureId: FeatureId, at: TimePoint, move: (afterMove: () => void, discardedDraft?: string) => void) => void;
  readonly onRequestAnchorDelete?: (featureId: FeatureId, entry: AnchorEntry) => void;
  /** 右クリック「この錨の開始年を変える」: 素性欄の存続期間の欄を開いてフォーカスを移す。 */
  readonly onRequestAnchorStartEdit?: (featureId: FeatureId, entry: AnchorEntry, origin: AnchorStartEditOrigin) => void;
  /** 「ほかの錨から項目を写す」。その歴史の錨の年へ移ってから、確認の画面を出す。 */
  readonly onRequestAnchorItemsEdit?: (featureId: FeatureId, entry: AnchorEntry) => void;
  /**
   * 「○年に終わったことにする」。右サイドバーの「この年で終了する」と同じことを、その歴史の錨の
   * 年で行う。
   */
  readonly onRequestEndAtAnchor?: (featureId: FeatureId, entry: AnchorEntry) => void;
  /** 同じ項目を押せない理由（押せるなら null）。無ければ、押せる形で出す。 */
  readonly endAtAnchorRefusal?: (featureId: FeatureId, entry: AnchorEntry) => string | null;
  /** 作成操作と同じ可否の判定。右クリックした年に地物が存在しない場合など。 */
  readonly createAnchorRefusalFor?: (featureId: FeatureId | null, at: TimePoint) => string | null;
}

export function Timeline<S>(props: TimelineProps<S>): JSX.Element {
  const {
    store,
    targetTicks = 10,
    registry,
    statusMessages,
    onPopoverOpenChange,
    getRoot,
    modalOpen = false,
    stopPlaybackRef,
    refusePlaybackStartRef,
    moveTimeRef,
    onMenuOpenChange,
    onRequestCreateAnchor,
    onRequestAnchorDelete,
    onRequestAnchorStartEdit,
    onRequestAnchorItemsEdit,
    onRequestEndAtAnchor,
    endAtAnchorRefusal,
    createAnchorRefusalFor,
  } = props;
  const t = useTimeline(store);
  // 再生が端で止まったときの理由を、状態行に出す。`refuse` は後で作るので、参照で渡す。
  const playbackEdgeNoticeRef = useRef<(notice: PlaybackEdgeNotice) => void>(() => {});
  const playback = usePlayback(store, t.calendar, 1, (notice) => {
    playbackEdgeNoticeRef.current(notice);
  });
  const rail = useRailView(store, t.calendar, t.currentTime);
  const lane = useAnchorLane(store, rail.view, t.calendar, t.timelineMin, getRoot);
  const activeTool = useStore(store, (s) => s.activeTool);
  const mode = useStore(store, (s) => s.mode);
  // プロジェクトを開き直した回数。開き直したら、ポップオーバーを閉じ、表示範囲を戻す。
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);
  const undoRedoNonce = useStore(store, (s) => s.undoRedoNonce);

  // 板が開いたら再生を止める（閉じても自動では再開しない）。
  const pausePlayback = playback.pause;
  const wasPlayingRef = useRef(false);
  wasPlayingRef.current = playback.isPlaying;
  // 頂点や面を引いている間は再生を始めない（Space とボタンの両入口）。止めるのはいつでもできる。
  const playbackToggle = playback.toggle;
  const togglePlayback = useCallback(() => {
    if (!wasPlayingRef.current && refusePlaybackStartRef?.current?.() === true) return;
    playbackToggle();
  }, [playbackToggle, refusePlaybackStartRef]);
  useEffect(() => {
    if (!modalOpen) return;
    if (!wasPlayingRef.current) return;
    pausePlayback();
  }, [modalOpen, pausePlayback]);

  const stopIfRunning = playback.stopIfRunning;
  useEffect(() => {
    if (stopPlaybackRef === undefined) return;
    stopPlaybackRef.current = stopIfRunning;
    return () => {
      stopPlaybackRef.current = null;
    };
  }, [stopPlaybackRef, stopIfRunning]);

  const [fold, setFold] = useState<RailFoldLevel>(() =>
    railFoldOf(typeof window === 'undefined' ? 1280 : window.innerWidth),
  );
  const [focusYearSignal, setFocusYearSignal] = useState(0);

  // ウィンドウの幅を見る。ボタンの並びの幅を見ると、一度畳んだ後に戻らなくなる。
  useEffect(() => {
    const onResize = (): void => {
      setFold(railFoldOf(window.innerWidth));
    };
    onResize();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, []);

  // 軸の長さ（px）。歴史の帯の枠を測る。目盛りも同じ幅。
  const laneBoxRef = useRef<HTMLDivElement | null>(null);
  const { setPixelLength } = rail;
  useEffect(() => {
    const el = laneBoxRef.current;
    if (el === null) return;
    const measure = (): void => {
      setPixelLength(Math.max(0, Math.round(el.getBoundingClientRect().width)));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [setPixelLength]);

  // 送りの単位。ボタンと矢印キーの両方が使う。
  const [stepUnit, setStepUnit] = useState<StepUnit>(STEP_UNIT.Year);

  const refuse = useCallback(
    (message: string): void => {
      statusMessages?.failure(message);
    },
    [statusMessages],
  );
  playbackEdgeNoticeRef.current = (notice) => {
    const edge = formatTimePoint(notice.edge);
    refuse(
      notice.kind === 'at-edge'
        ? RAIL_STRINGS.alreadyAtEdge(edge)
        : RAIL_STRINGS.playbackReachedEnd(edge),
    );
  };

  /** 移動できたら、前の断りの文を置き換える。状態行の文は時間では消えない。 */
  const succeeded = useCallback(
    (message: string): void => {
      statusMessages?.notice(message);
    },
    [statusMessages],
  );

  /**
   * 「移動しました」は、本当に年が動いてから言う。下書きの確認が出ると、年は動かない。
   *
   * 印は、移動が通ったときだけ置く（{@link moveAnnounced}）。先に置くと、止められた印が残り、
   * 後で別の操作でその年に着いたときに文が出る。
   */
  const pendingMoveRef = useRef<{
    readonly point: TimePoint;
    /** 移動の知らせの文と出し方。端の送りは「これより先はありません」を断りの色で出す。 */
    readonly say: (trailers: string) => void;
  } | null>(null);
  const announceMove = useCallback(
    (point: TimePoint): void => {
      // すでにその時刻にいるなら、これ以上何も動かないため、その場で通知してよい。
      if (compare(t.currentTime, point, t.calendar) === 0) {
        succeeded(
          RAIL_STRINGS.movedTo(formatTimePoint(point)) +
            (statusMessages?.takeMoveTrailers(moveTrailerKey(point)) ?? ''),
        );
        return;
      }
      // 実際に動いたかは、下で確かめる。
      pendingMoveRef.current = {
        point,
        say: (trailers) => {
          succeeded(RAIL_STRINGS.movedTo(formatTimePoint(point)) + trailers);
        },
      };
    },
    [t.currentTime, t.calendar, succeeded, statusMessages],
  );

  /** 今の年を見て、頼んだ年になっていれば言う。 */
  useEffect(() => {
    const pending = pendingMoveRef.current;
    if (pending === null) return;
    pendingMoveRef.current = null;
    const live = store.getState().currentTime;
    if (compare(live, pending.point, t.calendar) !== 0) return;
    // 移動と同時に起きたこと（選択を外した・下書きを捨てたなど）は、同じ文の後ろに続ける。
    pending.say(statusMessages?.takeMoveTrailers(moveTrailerKey(pending.point)) ?? '');
  }, [t.currentTime, t.calendar, store, statusMessages]);

  /**
   * 年を移動し、移動したら通知する。`andThen` は移動後の処理。確認で止まったら、［破棄する］を
   * 選ぶと実行される。
   */
  const moveAnnounced = useCallback(
    (point: TimePoint, andThen?: () => void, source?: TimeChangeSource, options?: TimeMoveOptions): void => {
      t.jumpToTime(point, source, () => {
        andThen?.();
        announceMove(point);
      }, options);
    },
    [t, announceMove],
  );

  // レールの外から年を移る口。
  useEffect(() => {
    if (moveTimeRef === undefined) return;
    moveTimeRef.current = (time, source, andThen, options) => {
      // 時間軸の範囲外の記録の行は、ストアと同じく端へ寄せる。通知するのは実際に移動する時点。
      const target = clampToRange(time, t.timelineMin, t.timelineMax, t.calendar);
      // 記録の行を選んだだけで年が動かないときは、直前の結果の文を消さない。
      if (source === TIME_CHANGE_SOURCE.AnchorSync && compare(store.getState().currentTime, target, t.calendar) === 0) {
        t.jumpToTime(target, source, andThen, options);
        return;
      }
      moveAnnounced(
        target,
        andThen === undefined || statusMessages === undefined
          ? andThen
          : () => statusMessages.runMoveContinuation(moveTrailerKey(target), andThen),
        source,
        options,
      );
    };
    return () => {
      moveTimeRef.current = null;
    };
  }, [moveTimeRef, moveAnnounced, statusMessages, store, t]);

  const jumpTo = useCallback(
    // `andThen` は移動の続き。下書きの板で止まったら走らず、［破棄する］で走る。
    (point: TimePoint, andThen?: () => void) => {
      const message = t.outOfRangeMessage(point);
      if (message !== null) {
        refuse(message);
        return;
      }
      moveAnnounced(point, andThen);
    },
    [t, refuse, moveAnnounced],
  );

  // 押した年や月の始めが画面の外なら、移った後に表示範囲を寄せる。
  const jumpToLaneTime = useCallback((point: TimePoint) => {
    const target = clampToRange(point, t.timelineMin, t.timelineMax, t.calendar);
    jumpTo(target, () => rail.revealTime(target));
  }, [jumpTo, rail.revealTime, t.timelineMin, t.timelineMax, t.calendar]);

  /**
   * 送り。端を越えるときは、端まで動かしてそう言う。打った年が範囲の外なら断るが、送りは「その
   * 向きへ進む」操作なので。
   *
   * `amount` 分を一度に計算する。途中の短い月では日を切り詰めず、着いた月でだけ合わせる。
   */
  const step = useCallback(
    (unit: StepUnit, direction: StepDirection, amount: number) => {
      const next = stepTimePoint(t.currentTime, unit, direction, t.calendar, amount);
      if (t.outOfRangeMessage(next) !== null) {
        const edge = direction < 0 ? t.timelineMin : t.timelineMax;
        // もう端に居れば、動いたとは言わない。
        if (compare(t.currentTime, edge, t.calendar) === 0) {
          refuse(RAIL_STRINGS.alreadyAtEdge(formatTimePoint(edge)));
          return;
        }
        // 確認で止まったら、動いたとは言わない。
        t.jumpToTime(edge, undefined, () => {
          pendingMoveRef.current = {
            point: edge,
            say: (trailers) => {
              refuse(RAIL_STRINGS.stepClampedTo(formatTimePoint(edge)) + trailers);
            },
          };
        });
        return;
      }
      moveAnnounced(next);
    },
    [t, refuse, moveAnnounced],
  );

  const jumpYear = useCallback(
    (point: TimePoint, onMoved: () => void, onNavigationKept: () => void): string | null => {
      const message = t.outOfRangeMessage(point);
      if (message !== null) {
        refuse(message);
        return message;
      }
      moveAnnounced(point, onMoved, TIME_CHANGE_SOURCE.NumericJump, { onNavigationKept });
      return null;
    },
    [t, refuse, moveAnnounced],
  );

  const jumpAnchor = useCallback(
    (direction: -1 | 1) => {
      if (lane.featureId === null) {
        refuse(RAIL_STRINGS.noSelectionForAnchorJump);
        return;
      }
      const day = normalize(t.currentTime, t.calendar) as number;
      const index =
        direction < 0
          ? previousAnchorIndex(lane.source.starts, day)
          : nextAnchorIndex(lane.source.starts, day);
      if (index < 0 || index >= lane.entries.length) {
        refuse(direction < 0 ? RAIL_STRINGS.noPreviousAnchor : RAIL_STRINGS.noNextAnchor);
        return;
      }
      const entry = lane.entries[index];
      if (entry === undefined) return;
      // 表示範囲を寄せるのも、移動の続き。確認の画面の間は動かさない。
      jumpTo(entry.start, () => {
        rail.revealTime(entry.start);
      });
    },
    [lane, t, rail, jumpTo, refuse],
  );

  const history = useYearHistory(store, t.calendar);
  useEffect(() => {
    if (!playback.isPlaying) return;
    history.beginRun(YEAR_RUN.Playback);
    return () => {
      history.endRun(YEAR_RUN.Playback);
    };
  }, [playback.isPlaying, history]);
  const onStepHoldChange = useCallback(
    (held: boolean): void => {
      if (held) history.beginRun(YEAR_RUN.Press);
      else history.endRun(YEAR_RUN.Press);
    },
    [history],
  );

  const goBack = useCallback(() => {
    const previous = history.previous();
    if (previous === undefined) {
      refuse(RAIL_STRINGS.noBackHistory);
      return;
    }
    const message = t.outOfRangeMessage(previous);
    if (message !== null) {
      // 範囲を狭めて行けなくなった年は、履歴から外す。残すと、Alt+← がここで止まり続ける。
      history.dropPrevious();
      refuse(message);
      return;
    }
    // 履歴を減らすのと表示範囲を動かすのは、移動の続き。［続ける］を選んだら、どちらもしない。
    moveAnnounced(previous, () => {
      history.wentBack();
      rail.revealTime(previous);
    });
  }, [t, rail, refuse, moveAnnounced, history]);

  // コマンドの登録は 1 回だけにする。中身は ref で読む。依存に入れると、再生の 1 コマごとに登録し
  // 直す。
  const actionsRef = useRef({ step, jumpAnchor, goBack, toggle: togglePlayback });
  actionsRef.current = { step, jumpAnchor, goBack, toggle: togglePlayback };

  useEffect(() => {
    if (registry === undefined) return;
    const a = actionsRef;
    registry.register(COMMAND_ID.TimeStepBack1, {
      run: () => a.current.step(STEP_UNIT.Year, -1, 1),
    });
    registry.register(COMMAND_ID.TimeStepForward1, {
      run: () => a.current.step(STEP_UNIT.Year, 1, 1),
    });
    registry.register(COMMAND_ID.TimeStepBack10, {
      run: () => a.current.step(STEP_UNIT.Year, -1, 10),
    });
    registry.register(COMMAND_ID.TimeStepForward10, {
      run: () => a.current.step(STEP_UNIT.Year, 1, 10),
    });
    registry.register(COMMAND_ID.TimeStepBack100, {
      run: () => a.current.step(STEP_UNIT.Year, -1, 100),
    });
    registry.register(COMMAND_ID.TimeStepForward100, {
      run: () => a.current.step(STEP_UNIT.Year, 1, 100),
    });
    registry.register(COMMAND_ID.TimePrevAnchor, { run: () => a.current.jumpAnchor(-1) });
    registry.register(COMMAND_ID.TimeNextAnchor, { run: () => a.current.jumpAnchor(1) });
    registry.register(COMMAND_ID.TimeFocusYear, {
      run: () => setFocusYearSignal((n) => n + 1),
    });
    registry.register(COMMAND_ID.TimeTogglePlay, { run: () => a.current.toggle() });
    registry.register(COMMAND_ID.TimeBack, { run: () => a.current.goBack() });
    return () => {
      registry.unregister(COMMAND_ID.TimeStepBack1);
      registry.unregister(COMMAND_ID.TimeStepForward1);
      registry.unregister(COMMAND_ID.TimeStepBack10);
      registry.unregister(COMMAND_ID.TimeStepForward10);
      registry.unregister(COMMAND_ID.TimeStepBack100);
      registry.unregister(COMMAND_ID.TimeStepForward100);
      registry.unregister(COMMAND_ID.TimePrevAnchor);
      registry.unregister(COMMAND_ID.TimeNextAnchor);
      registry.unregister(COMMAND_ID.TimeFocusYear);
      registry.unregister(COMMAND_ID.TimeTogglePlay);
      registry.unregister(COMMAND_ID.TimeBack);
    };
  }, [registry]);

  const currentDay = useMemo(
    () => normalize(t.currentTime, t.calendar) as number,
    [t.currentTime, t.calendar],
  );
  const featurePresent = useMemo(
    () =>
      lane.source.runs.some(
        (r) => currentDay >= r.startDay && (r.endDay === null || currentDay < r.endDay),
      ),
    [lane.source, currentDay],
  );
  const editPlan = useMemo(() => {
    // 存在しない理由を、見出しでも言い分ける。
    const absence = absenceKindOf(existenceStatusAt(lane.existenceIndex, lane.featureId, t.currentTime));
    return decideEditPlan({
      currentTime: t.currentTime,
      series: lane.governingSeries,
      featurePresent: lane.featureId !== null && featurePresent,
      ...(absence === null ? {} : { featureAbsence: absence }),
      calendar: t.calendar,
      // 右サイドバーと同じものを渡す。渡さないと、同じはずの文が食い違う。
      snapshotSize: lane.snapshotSizeAt(t.currentTime),
      viewOnly: !canEdit(mode),
    });
  }, [
    t.currentTime,
    t.calendar,
    lane.featureId,
    lane.governingSeries,
    lane.existenceIndex,
    lane.snapshotSizeAt,
    featurePresent,
    mode,
  ]);

  const editTimeText =
    lane.featureId === null
      ? editPlan.badgeTime
      : `${editPlan.badgeTime}${EDIT_PLAN_STRINGS.badgeSeparator}${editPlan.badgeNote}`;
  // テストが読む値は、1 回だけ登録し、中身は ref で読む。
  const observedRef = useRef({
    stats: lane.stats,
    marks: lane.markPositions,
    view: rail.view,
    calendar: t.calendar,
    currentYear: t.currentTime.year,
    fold,
    editTime: editTimeText,
  });
  /** 歴史の帯が最後に描いた名前（`getAnchorLaneLabels`）。 */
  const laneLabelsRef = useRef<readonly LaneLabel[]>([]);
  const recordLaneLabels = useCallback((labels: readonly LaneLabel[]) => {
    laneLabelsRef.current = labels;
  }, []);
  observedRef.current = {
    stats: lane.stats,
    marks: lane.markPositions,
    view: rail.view,
    calendar: t.calendar,
    currentYear: t.currentTime.year,
    fold,
    editTime: editTimeText,
  };
  useEffect(() => {
    publishRailObservation({
      getAnchorLaneStats: () => observedRef.current.stats(),
      getAnchorMarkPositions: () => observedRef.current.marks(),
      getAnchorLaneLabels: () =>
        laneLabelsRef.current.map((l) => ({ x: l.x, width: l.width, text: l.text })),
      getRailView: () => {
        const o = observedRef.current;
        return {
          minYear: viewMinTime(o.view, o.calendar).year,
          maxYear: viewMaxTime(o.view, o.calendar).year,
          spanDays: viewSpanDays(o.view),
          pixelLength: o.view.pixelLength,
          fold: o.fold,
          currentYear: o.currentYear,
          editTime: o.editTime,
        };
      },
    });
    return () => {
      publishRailObservation(null);
    };
  }, []);

  // ホイールは自分で `{ passive: false }` で付ける。React の `onWheel` では `preventDefault()` が
  // 効かない。
  const railWheelRef = useRef<HTMLDivElement | null>(null);
  const wheelStateRef = useRef({ scrollByPixels: rail.scrollByPixels, zoomAt: rail.zoomAt, pixelLength: rail.view.pixelLength });
  wheelStateRef.current = {
    scrollByPixels: rail.scrollByPixels,
    zoomAt: rail.zoomAt,
    pixelLength: rail.view.pixelLength,
  };
  useEffect(() => {
    const el = railWheelRef.current;
    if (el === null) return;
    const onWheelNative = (e: WheelEvent): void => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      // レーンと目盛りの上だけ（操作列の `select` のホイールは奪わない）。
      const zone = (target as Element).closest?.('[data-rail-wheel="true"]');
      if (zone === null || zone === undefined) return;
      e.preventDefault();
      const rect = zone.getBoundingClientRect();
      const focusPx = e.clientX - rect.left;
      const w = wheelStateRef.current;
      if (e.shiftKey) {
        // Shift を押している間のホイールは、縦の量が横の量として届くことがある。
        const delta = e.deltaY === 0 ? e.deltaX : e.deltaY;
        if (delta !== 0) w.scrollByPixels((delta > 0 ? 1 : -1) * w.pixelLength * SCROLL_FRACTION);
        return;
      }
      // 横だけのホイールでは、拡大も縮小もしない（地図と同じ）。
      if (e.deltaY === 0) return;
      w.zoomAt(e.deltaY > 0 ? WHEEL_NOTCHES : -WHEEL_NOTCHES, focusPx);
    };
    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheelNative);
    };
  }, []);

  // 右クリックのメニュー。項目は、どれも前からある操作を呼ぶ（`rail-menu.ts`）。
  const [railMenuContext, setRailMenu] = useState<{
    readonly request: LaneContextRequest;
    readonly featureId: FeatureId | null;
  } | null>(null);
  // 選択が変わった描画でも、前の帯の錨を新しい地物に対して実行しない。
  const railMenu = railMenuContext !== null && railMenuContext.featureId === lane.featureId
    ? railMenuContext.request : null;
  const closeRailMenu = useCallback(() => {
    setRailMenu(null);
  }, []);
  // 選択・ツール・プロジェクトが変わったときと、元に戻す・やり直すで記録が変わったときも閉じる。
  const railMenuKey = `${mode}|${String(activeTool)}|${String(projectLoadNonce)}|${String(lane.featureId)}|${String(undoRedoNonce)}`;
  useLayoutEffect(() => {
    setRailMenu(null);
  }, [railMenuKey]);
  const openRailMenu = useCallback(
    (request: LaneContextRequest) => {
      // ダイアログが出ている間は開かない。
      if (modalOpen) return;
      setRailMenu({ request, featureId: lane.featureId });
    },
    [modalOpen, lane.featureId],
  );
  const editable = canEdit(mode);
  /**
   * 「○年に終わったことにする」を押せない理由。全部の歴史を調べるので、開いたときに
   * 1 回だけ計算する。
   */
  const railEndRefusal = useMemo(
    () =>
      railMenu?.kind === 'anchor' && lane.featureId !== null
        ? (endAtAnchorRefusal?.(lane.featureId, railMenu.entry) ?? null) : null,
    [railMenu, lane.featureId, endAtAnchorRefusal],
  );
  const railMenuItems = useMemo(() => {
    if (railMenu === null) return [];
    if (railMenu.kind === 'anchor') {
      return composeRailMenu({
        kind: 'anchor',
        editable,
        soleAnchor: (lane.governingSeries?.entries.length ?? 0) <= 1,
        // その歴史の錨の時点で終わらせる。月日があれば月日まで出す。
        endLabel: formatTimePoint(endAtAnchorTime(railMenu.entry)),
        endRefusal: railEndRefusal,
      });
    }
    const at = railMenu.time;
    return composeRailMenu({
      kind: 'empty',
      editable,
      hasSelection: lane.featureId !== null,
      anchorAtYear:
        lane.governingSeries?.entries.some((e) => compare(e.start, at, t.calendar) === 0) ??
        false,
      createRefusal: createAnchorRefusalFor?.(lane.featureId, at) ?? null,
      canScrollRight: rail.canScrollRight,
    });
  }, [railMenu, editable, lane, t.calendar, railEndRefusal, rail.canScrollRight, createAnchorRefusalFor]);
  const onRailMenuSelect = useCallback(
    (id: RailMenuItemId) => {
      const request = railMenu;
      if (request === null) return;
      const featureId = lane.featureId;
      switch (id) {
        case RAIL_MENU_ITEM.JumpToAnchor:
          if (request.kind === 'anchor') jumpTo(request.entry.start);
          return;
        case RAIL_MENU_ITEM.ChangeAnchorStart:
          if (request.kind === 'anchor' && featureId !== null) {
            const { selection, currentTime, projectLoadNonce } = store.getState();
            const origin = { selection, time: currentTime, projectLoadNonce };
            jumpTo(request.entry.start, () => {
              onRequestAnchorStartEdit?.(featureId, request.entry, origin);
            });
          }
          return;
        case RAIL_MENU_ITEM.EditAnchorItems:
          if (request.kind === 'anchor' && featureId !== null) {
            // 移動先の年に頂点が無いこともある。移動前に帯が指していた地物と錨を渡す。
            jumpTo(request.entry.start, () => {
              onRequestAnchorItemsEdit?.(featureId, request.entry);
            });
          }
          return;
        case RAIL_MENU_ITEM.EndAtAnchor:
          if (request.kind === 'anchor' && featureId !== null) onRequestEndAtAnchor?.(featureId, request.entry);
          return;
        case RAIL_MENU_ITEM.DeleteAnchor:
          if (request.kind === 'anchor' && featureId !== null) onRequestAnchorDelete?.(featureId, request.entry);
          return;
        case RAIL_MENU_ITEM.JumpHere:
          if (request.kind === 'empty') jumpTo(request.time);
          return;
        case RAIL_MENU_ITEM.CreateAnchorHere:
          if (request.kind !== 'empty' || lane.featureId === null) return;
          // 許可を得るまではクリックした年へ移動しない。
          onRequestCreateAnchor?.(lane.featureId, request.time, (commit, discardedDraft) => {
            jumpTo(request.time, () => {
              const before = statusMessages?.get() ?? null;
              commit();
              const after = statusMessages?.get() ?? null;
              if (after !== null && after !== before) {
                statusMessages?.stageMoveTrailer(moveTrailerKey(request.time), after.text);
              }
              if (discardedDraft && statusMessages) {
                stageDraftDiscardMoveTrailer(statusMessages, request.time, discardedDraft);
              }
            });
          });
          return;
        case RAIL_MENU_ITEM.MakeLeftEdge:
          if (request.kind === 'empty') rail.scrollByPixels(request.px);
          return;
        case RAIL_MENU_ITEM.FitAll:
          rail.fitAll();
          return;
      }
    },
    [
      railMenu,
      jumpTo,
      store,
      onRequestAnchorStartEdit,
      onRequestAnchorItemsEdit,
      onRequestAnchorDelete,
      onRequestEndAtAnchor,
      onRequestCreateAnchor,
      lane.featureId,
      rail,
      statusMessages,
    ],
  );

  const spanDays = viewSpanDays(rail.view);
  const currentTimeLabel = formatTimePoint(t.currentTime);
  /**
   * 変わったらポップオーバーを閉じる文字列。プロジェクトも入れる。入れないと、別のファイルを
   * 開いても、前の年が入った欄が残る。年は入れない。
   */
  const popoverCloseKey = `${mode}|${String(activeTool)}|${fold}|${String(projectLoadNonce)}|${String(lane.featureId)}`;
  const zoomFocusPx = rail.playheadOutside ? rail.view.pixelLength / 2 : rail.playheadPx;

  return (
    <div
      className="rail timeline"
      data-testid="timeline"
      aria-label={RAIL_STRINGS.railLabel}
      ref={railWheelRef}
    >
      {/* (a) 読み取り 24px */}
      <div className="rail__readout" data-testid="rail-readout">
        {/* 表示範囲の左端。年だけを出す。日付まで出すと、枠に入らない。 */}
        <span className="rail__view-min" data-testid="rail-view-min">
          {formatYear(viewMinTime(rail.view, t.calendar).year)}
        </span>
        {/* 今の年に編集すると、どこに記録されるか。地物を選んでいなければ、年だけを出す。 */}
        <span
          className="rail__badge"
          data-testid="rail-edit-time-badge"
          data-plan={lane.featureId === null ? 'none' : editPlan.kind}
          title={granularityNote(t.currentTime)}
        >
          <span className="rail__badge-time" data-testid="timeline-current">
            {currentTimeLabel}
          </span>
          {lane.featureId !== null && (
            <>
              <span className="rail__badge-sep" aria-hidden="true">
                {EDIT_PLAN_STRINGS.badgeSeparator}
              </span>
              <span
                className="rail__badge-note"
                data-testid="rail-edit-time-note"
                title={editPlan.badgeNote}
              >
                {editPlan.badgeNote}
              </span>
            </>
          )}
        </span>
        <span
          className="rail__span-note"
          data-testid="rail-span-note"
          title={railSpanNote(spanDays, rail.view.pixelLength)}
        >
          {railSpanNote(spanDays, rail.view.pixelLength)}
        </span>
        {/* 表示範囲の右端。左端と同じく年だけ。 */}
        <span className="rail__view-max" data-testid="rail-view-max">
          {formatYear(viewMaxTime(rail.view, t.calendar).year)}
        </span>
        {/* テストが読むための隠し要素。 */}
        <span data-testid="app-edit-time" hidden>
          {editTimeText}
        </span>
      </div>

      {/* 歴史の帯。ホイールは帯の上でも効かせる。 */}
      <div className="rail__lane-box" ref={laneBoxRef} data-rail-wheel="true">
        <AnchorLane
          source={lane.source}
          aggregate={lane.aggregate}
          entries={lane.entries}
          names={lane.names}
          view={rail.view}
          calendar={t.calendar}
          targetTicks={targetTicks}
          hasSelection={lane.featureId !== null}
          onlyOrigin={lane.onlyOrigin ? t.timelineMin : null}
          onJumpTo={jumpTo}
          onJumpToEmpty={jumpToLaneTime}
          onView={rail.setView}
          onHitTestMs={lane.recordHitTestMs}
          onLaneHeight={lane.recordLaneHeight}
          closeKey={popoverCloseKey}
          {...(onPopoverOpenChange ? { onPopoverOpenChange } : {})}
          onContextMenuAt={openRailMenu}
          onLabelsDrawn={recordLaneLabels}
        />
      </div>
      {railMenu !== null && (
        <RailContextMenu
          clientX={railMenu.clientX}
          clientY={railMenu.clientY}
          target={railMenu.kind}
          items={railMenuItems}
          onSelect={onRailMenuSelect}
          onClose={closeRailMenu}
          onModalChange={onMenuOpenChange}
        />
      )}

      {/* (c) 目盛り＋再生ヘッド 22px */}
      <RailTicks
        view={rail.view}
        calendar={t.calendar}
        targetTicks={targetTicks}
        fraction={rail.fraction}
        currentTimeLabel={currentTimeLabel}
        playheadOutside={rail.playheadOutside}
        onDragStart={() => { history.beginRun(YEAR_RUN.Drag); }}
        onFraction={(f) => { jumpTo(rail.timeAtFraction(f)); }}
        onArrowStep={(direction) => { step(stepUnit, direction, 1); }}
      />

      {/* 操作のボタン。 */}
      <RailControls
        fold={fold}
        onStep={step}
        onStepHoldChange={onStepHoldChange}
        unit={stepUnit}
        onUnitChange={setStepUnit}
        onRefuse={refuse}
        playback={{ ...playback, toggle: togglePlayback }}
        currentTime={t.currentTime}
        calendar={t.calendar}
        onJumpTime={jumpYear}
        /* 今の年を中心に拡大する。軸の中央を中心にすると、今の年が画面の外へ出てしまう。
           今の年が画面の外なら、中央を使う。 */
        onZoomIn={() => rail.zoomAt(-BUTTON_NOTCHES, zoomFocusPx)}
        onZoomOut={() => rail.zoomAt(BUTTON_NOTCHES, zoomFocusPx)}
        onZoomFit={rail.fitAll}
        onPrevAnchor={() => jumpAnchor(-1)}
        onNextAnchor={() => jumpAnchor(1)}
        focusYearSignal={focusYearSignal}
        closeKey={popoverCloseKey}
        projectLoadNonce={projectLoadNonce}
        {...(onPopoverOpenChange ? { onPopoverOpenChange } : {})}
      />
    </div>
  );
}
