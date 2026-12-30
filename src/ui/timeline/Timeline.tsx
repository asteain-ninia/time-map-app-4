// UI layer (U21 / 時刻レール): 112px の 4 段（設計書 §C.7）。
//
// (a) 読み取り 24 ／ (b) 錨レーン 28 ／ (c) 目盛り＋再生ヘッド 22 ／ (d) 操作列 32。
// 上下の余白 2+2 と枠線 1×2 を足して **112px 固定**。旧実装は 201.2px（窓の 25.1%）を
// 占めていて、しかも情報（錨）の描画面積が 0px だった ―― 帯の 35% が「直接ジャンプ」の
// 塊で、入力エラーが出ると帯が 200 → 220px に伸びて地図が動いた（現状分析 §1.3）。
//
// **すべての時刻の変更は `useTimeline` の 1 本（＝ store.setCurrentTime）を通る**
// （技術方針 2.5 の単一真実源）。この部品は地図の描画状態を React に一切持たない。
//
// **編集の意味論には触れない**（増分 6 は読む側だけ）。編集時刻バッジは素性欄と
// **同じ純粋関数**（`decideEditPlan`）から出しており、保存の経路には手を出していない。

import {
  useCallback,
  useEffect,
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
import { decideEditPlan, EDIT_PLAN_STRINGS } from '../property/edit-plan';
import { absenceKindOf, existenceStatusAt } from '../property/existence-status';
import { COMMAND_ID, type CommandRegistry } from '../shell/commands';
import { moveTrailerKey, stageDraftDiscardMoveTrailer, type StatusMessageStore } from '../shell/status-message';
import { TIME_CHANGE_SOURCE, type MoveTime, type SessionStore, type TimeChangeSource } from '../state/store';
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
  /**
   * コマンドの登録簿（時間のコマンドをここへ足す）。**メニューとキーボードショートカットは同じ id
   * を通る**ので、登録しなければメニューは無効（灰色）のままになる（結合点 #10）。省略時は何も
   * 登録しない。
   */
  readonly registry?: CommandRegistry;
  /** 断りの文の行き先（状態行の「直前の結果」枠）。 */
  readonly statusMessages?: StatusMessageStore;
  /** ポップオーバーの開閉を合成ルートへ報せる（鍵盤の持ち主の導出）。 */
  readonly onPopoverOpenChange?: (open: boolean) => void;
  /**
   * ドメインのルートを取得する関数（錨レーンが系列を取得するのに要る）。**合成ルートだけが型を
   * 知っている**ので受け取る形にする。渡さなければレーンは空のまま。
   */
  readonly getRoot?: () => DomainProject;
  /**
   * ダイアログやメニュー（確認・作業ダイアログ・右クリックメニュー）が開いているか。**開いたら
   * 再生を止める**（決定 (8)、2026-09-07）。これらがキーボード入力を受け取ると Space が届かず、裏で
   * 年が進み続けると「何年に対して答えたのか」が変わってしまう。閉じても自動では再開しない。
   */
  readonly modalOpen?: boolean;
  /**
   * 再生を止める関数の参照を保持する場所。停止したら true を返す。地図で頂点や面を掴んだ瞬間に呼び
   * 出し元が呼ぶ（押した年に記録するので、ドラッグ中は年を進めない）。
   */
  readonly stopPlaybackRef?: MutableRefObject<(() => boolean) | null>;
  /**
   * レールの外（Ctrl+P・右サイドバー・地物一覧）から年を移動する関数の参照先（ここへ入れる。B541）。レールの
   * 移動と同じ処理経路を通り、移動したことを同じ文言で通知する。
   */
  readonly moveTimeRef?: MutableRefObject<MoveTime | null>;
  /**
   * レールの右クリックメニューの開閉を通知するコールバック（決定 (13)。開いているあいだキーボードの
   * 占有者は `modal`）。合成ルートでは、ファイルのドロップを止めるダイアログとは分けて持つ。
   */
  readonly onMenuOpenChange?: (open: boolean) => void;
  /** 右クリック「この錨を消す」: 素性欄の錨表と同じ影響の板を合成ルートが出す。 */
  readonly onRequestCreateAnchor?: (featureId: FeatureId, at: TimePoint, move: (afterMove: () => void, discardedDraft?: string) => void) => void;
  readonly onRequestAnchorDelete?: (entry: AnchorEntry) => void;
  /** 右クリック「この錨の開始年を変える」: 素性欄の存続期間の欄を開いて焦点を置く。 */
  readonly onRequestAnchorStartEdit?: (entry: AnchorEntry) => void;
  /** 右クリック「ほかの錨から項目を写す」: その錨の年へ移動してから、確認の画面を合成ルートが出す。 */
  readonly onRequestAnchorItemsEdit?: (entry: AnchorEntry) => void;
  /**
   * 右クリック「○年に終わったことにする」（B66）: その錨の年で、素性欄のボタンと同じ「この年で
   * 終了する」の処理（影響の確認ダイアログ・確定・取り消し 1 回）を合成ルートが実行する。
   */
  readonly onRequestEndAtAnchor?: (entry: AnchorEntry) => void;
  /**
   * 同じ項目を押せない理由（押せるなら null）。合成ルートが確定と同じ判定で出す。
   * 渡さなければ押せる形で出し、押したときの可否は合成ルートの 1 か所が決める。
   */
  readonly endAtAnchorRefusal?: (entry: AnchorEntry) => string | null;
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
  // 4 回目の 1-10: 再生が端で始められない・端で止まったときの理由を状態行に表示する（送りボタンの
  // 「端の状態行」と同じ文言・同じ処理を使う）。`refuse` はこのあとで作るので参照で渡す。
  const playbackEdgeNoticeRef = useRef<(notice: PlaybackEdgeNotice) => void>(() => {});
  const playback = usePlayback(store, t.calendar, 1, (notice) => {
    playbackEdgeNoticeRef.current(notice);
  });
  const rail = useRailView(store, t.calendar, t.currentTime);
  const lane = useAnchorLane(store, rail.view, t.calendar, t.timelineMin, getRoot);
  const activeTool = useStore(store, (s) => s.activeTool);
  const mode = useStore(store, (s) => s.mode);
  // プロジェクトを開き直した回数。**ポップオーバーの指紋と表示範囲の作り直しに使う**。
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);

  // 決定 (8): 板が開いたら再生を止める（閉じても自動では再開しない）。
  const pausePlayback = playback.pause;
  const wasPlayingRef = useRef(false);
  wasPlayingRef.current = playback.isPlaying;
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

  // **畳みは窓幅だけで決まる**（設計書 §B.4）。見張るのは窓そのもの ―― 下限のある器を
  // 見張ると、一度畳んだあと幅が動かなくなって二度と戻らない（教訓 5.69）。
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

  // 軸のピクセル数。レーンのコンテナを測る（同じ内寸を目盛りの軸も使う ―― CSS の
  // `--rail-unit-gutter` を両方の行が参照するので、構造上ずれない）。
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

  // 送りの単位（年・月・日）。**操作列と目盛りの矢印キーが同じ 1 つを読む**。
  const [stepUnit, setStepUnit] = useState<StepUnit>(STEP_UNIT.Year);

  // --- 断りの文（状態行へ） --------------------------------------------------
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

  /**
   * **断りを引っ込める**（2026-09-07 の手直し）。
   *
   * 状態行は時間では消えない（教訓 5.12）ので、範囲外の断りを出したあとに **成功した
   * 移動をしても断りが残り続け**、成功と失敗が見分けられなかった。教訓 5.12 が消してよいと
   * 定める契機のうち **「成功した置換操作」**にあたるので、時刻が動いたら中立の結果へ
   * 置き換える。
   */
  const succeeded = useCallback(
    (message: string): void => {
      statusMessages?.notice(message);
    },
    [statusMessages],
  );

  /**
   * **「移動しました」は、実際に動いたと確かめてから言う**（2026-09-07 の最終手直し）。
   *
   * 時刻の変更は **止められることがある** ―― 作図の下書きを持ったままレールで年を
   * 動かすと、ストアの関門（`shell/useDraftTimeGate`）が「捨てますか」の板を出して
   * **年を動かさない**（教訓 5.71）。旧版はストアへ書いた直後に言い切っていたので、板が
   * 出ているあいだ状態行だけが「5000年へ移動しました」と言い、画面の年は 1500 のままだった。
   *
   * 確かめる相手は **ストアの現物**である。頼んだ時刻がストアにあれば動いた、無ければ黙る。
   *
   * 印は移動が通ったときにだけ置く（`jumpToTime` の続きに渡す。{@link moveAnnounced}）。先に置くと、
   * 関門に止められた印が残り、あとで別の経路でその年へ着いたときに文が出て、控えの文まで消費される。
   */
  const pendingMoveRef = useRef<{
    readonly point: TimePoint;
    /** 移動の知らせの文と出し方。端の送りは「これより先はありません」を断りの色で出す。 */
    readonly say: (trailers: string) => void;
  } | null>(null);
  const announceMove = useCallback(
    (point: TimePoint): void => {
      // すでにその時刻に居るなら、これ以上何も動かない ―― その場で言ってよい。
      if (compare(t.currentTime, point, t.calendar) === 0) {
        succeeded(
          RAIL_STRINGS.movedTo(formatTimePoint(point)) +
            (statusMessages?.takeMoveTrailers(moveTrailerKey(point)) ?? ''),
        );
        return;
      }
      // 動くはずのときは **印だけ置く**。実際に動いたかは下の見張りが確かめる。
      pendingMoveRef.current = {
        point,
        say: (trailers) => {
          succeeded(RAIL_STRINGS.movedTo(formatTimePoint(point)) + trailers);
        },
      };
    },
    [t.currentTime, t.calendar, succeeded, statusMessages],
  );

  /**
   * 頼んだ移動が **本当に効いたか**を見てから言う。
   *
   * 見るのは **ストアの現物**である。板に「捨てる」と答えられて年が動いたときは、印が
   * 残っているのでここで言う。
   */
  useEffect(() => {
    const pending = pendingMoveRef.current;
    if (pending === null) return;
    pendingMoveRef.current = null;
    const live = store.getState().currentTime;
    if (compare(live, pending.point, t.calendar) !== 0) return;
    // 移動と同時に起きたこと（居なくなった印を外した・その年に錨を作った・下書きを捨てた）は、
    // 控えから取り出して **同じ 1 つの文**の後ろへ続ける（上書きして読めなくしない）。
    pending.say(statusMessages?.takeMoveTrailers(moveTrailerKey(pending.point)) ?? '');
  }, [t.currentTime, t.calendar, store, statusMessages]);

  /** 年を動かし、動いたら言う。`andThen` は移動の続き（止められたら走らず、［破棄する］で走る。B112）。 */
  const moveAnnounced = useCallback(
    (point: TimePoint, andThen?: () => void, source?: TimeChangeSource): void => {
      t.jumpToTime(point, source, () => {
        andThen?.();
        announceMove(point);
      });
    },
    [t, announceMove],
  );

  // レールの外から年を移る口（B541）。
  useEffect(() => {
    if (moveTimeRef === undefined) return;
    moveTimeRef.current = (time, source, andThen) => {
      // 時間軸の範囲の外の記録の行は、店と同じく端へ寄せる。言うのは実際に着く時点。
      const target = clampToRange(time, t.timelineMin, t.timelineMax, t.calendar);
      // 記録の行を選んだだけで年が動かないときは、直前の結果の文を消さない（教訓 5.12）。
      if (source === TIME_CHANGE_SOURCE.AnchorSync && compare(store.getState().currentTime, target, t.calendar) === 0) {
        t.jumpToTime(target, source, andThen);
        return;
      }
      moveAnnounced(
        target,
        andThen === undefined || statusMessages === undefined
          ? andThen
          : () => statusMessages.runMoveContinuation(moveTrailerKey(target), andThen),
        source,
      );
    };
    return () => {
      moveTimeRef.current = null;
    };
  }, [moveTimeRef, moveAnnounced, statusMessages, store, t]);

  // --- 時刻を動かす（すべて `useTimeline` の 1 本を通る） ---------------------
  const jumpTo = useCallback(
    // `andThen` は移動の続き。下書きの板で止まったら走らず、［破棄する］で走る（B112）。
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

  // 帯を押した年・月の始めが窓の左側にあることがある。押した時期は変えず、移動が通ってから
  // その時点を窓へ寄せる（B1058）。プロジェクト自体の端に届く場合だけ、端までで止める。
  const jumpToLaneTime = useCallback((point: TimePoint) => {
    const target = clampToRange(point, t.timelineMin, t.timelineMax, t.calendar);
    jumpTo(target, () => rail.revealTime(target));
  }, [jumpTo, rail.revealTime, t.timelineMin, t.timelineMax, t.calendar]);

  /**
   * 送り。**端を越えるときは端まで動かして、そう言う**（決定 (4)、2026-09-07 の手直し）。
   *
   * 直接打った年は「その年へ行きたい」という明確な意図なので動かさずに断るが、送りは
   * 「その向きへ進みたい」なので **端で止めるほうが素直**である。旧版は端を越えると
   * 何も起きず、100 年送りが 9950 年で無反応になった（そこから 10000 年へ行く手が無い）。
   *
   * `amount` ぶんの送りは一度に計算する。途中の短い月では日を切り詰めず、着いた月だけで
   * そろえる（暦の長さの計算は U02 の 1 本に任せる）。
   */
  const step = useCallback(
    (unit: StepUnit, direction: StepDirection, amount: number) => {
      const next = stepTimePoint(t.currentTime, unit, direction, t.calendar, amount);
      if (t.outOfRangeMessage(next) !== null) {
        const edge = direction < 0 ? t.timelineMin : t.timelineMax;
        // **すでに端に居るなら動かないし、動いたとも言わない**（2026-09-07 の最終
        // 手直し）。旧版は端で押すたびに「端の 0 年へ移動しました」と言っていたが、
        // 1 年も動いていないので画面が嘘をつく。
        if (compare(t.currentTime, edge, t.calendar) === 0) {
          refuse(RAIL_STRINGS.alreadyAtEdge(formatTimePoint(edge)));
          return;
        }
        // 下書きの確認ダイアログで止まったら、移動したとは通知しない（B112）。移動したら、端で
        // 止まったことと捨てた下書きを 1 つの文で通知する（普通の送りと同じ監視処理が通知する）。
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
    (point: TimePoint, onMoved: () => void): string | null => {
      // 断りの文は `useTimeline` の 1 本（`RAIL_STRINGS.outOfRange`）から来る ――
      // ここで組み立て直すと写しが 2 枚になる（教訓 5.44）。
      const message = t.outOfRangeMessage(point);
      if (message !== null) {
        refuse(message);
        return message;
      }
      moveAnnounced(point, onMoved);
      return null;
    },
    [t, refuse, moveAnnounced],
  );

  // --- 前後の錨へ（二分探索。対数時間） --------------------------------------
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
      // レールの見える範囲も移動の続き（下書きの板のあいだ視点を動かさない。B112）。
      jumpTo(entry.start, () => {
        rail.revealTime(entry.start);
      });
    },
    [lane, t, rail, jumpTo, refuse],
  );

  // --- 直前にいた年へ戻る（Alt+←） -------------------------------------------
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
      // 範囲を狭めたので、もう行けない年。残すと Alt+← がここで止まり続けるので、履歴から外す。
      history.dropPrevious();
      refuse(message);
      return;
    }
    // 履歴を減らすのも、レールの表示範囲を動かすのも移動の続き。下書きの確認画面で［続ける］を
    // 選ばれた場合は、どちらも行わない（B112）。
    moveAnnounced(previous, () => {
      history.wentBack();
      rail.revealTime(previous);
    });
  }, [t, rail, refuse, moveAnnounced, history]);

  // --- 鍵盤のコマンド（`commands.ts` と `menu.ts` の両方に足してある＝結合点 #10） ---
  //
  // **登録は 1 回だけにする。** 送りもジャンプも現在時刻に依存するので、素直に依存へ
  // 入れると再生の 1 コマごとに 11 個のコマンドを登録し直すことになる。実体は ref 越しに
  // 読み、登録する関数の同一性を保つ（教訓 5.5 の逆側 ―― 変化する値を掴んだまま
  // 登録しっぱなしにしないための ref）。
  const actionsRef = useRef({ step, jumpAnchor, goBack, toggle: playback.toggle });
  actionsRef.current = { step, jumpAnchor, goBack, toggle: playback.toggle };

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

  // --- 編集時刻バッジ（中身 9。素性欄と同じ純粋関数から出す） ------------------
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
    // 存在しない理由（まだ存在しない・すでに終了している・歴史の錨はあるのに存在しない）を、見出しでも区別して
    // 表示する（素性欄と同じ処理を使う）。
    const absence = absenceKindOf(existenceStatusAt(lane.existenceIndex, lane.featureId, t.currentTime));
    return decideEditPlan({
      currentTime: t.currentTime,
      series: lane.governingSeries,
      featurePresent: lane.featureId !== null && featurePresent,
      ...(absence === null ? {} : { featureAbsence: absence }),
      calendar: t.calendar,
      // **素性欄と同じ材料を渡す**（2026-09-07 の手直し）。渡さないと同じ純粋関数から
      // 出た文が画面の 2 か所で食い違う（片方だけ「約 306 KB 増えます」になる）。規模は見ている年で引く。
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

  // --- 観測口（中身 8） -------------------------------------------------------
  //
  // **観測は画面と同じ値を出す**（2026-09-07 の最終手直し）。地物を選んでいないときの
  // バッジは年だけを出す（行き先を指す相手が画面に無いため）のに、観測だけが
  // 「0年｜この年にはまだありません」を返していた ―― 観測が画面と違うものを言うと、
  // 検査は通るのに画面は違う、が起こる（教訓 5.18 の趣旨）。
  const editTimeText =
    lane.featureId === null
      ? editPlan.badgeTime
      : `${editPlan.badgeTime}${EDIT_PLAN_STRINGS.badgeSeparator}${editPlan.badgeNote}`;
  // **観測は 1 回だけ登録する**（毎レンダーで登録し直さない）。中身は ref 越しに読むので、
  // 再生で時刻が動いてもここは走らない。
  const observedRef = useRef({
    stats: lane.stats,
    marks: lane.markPositions,
    view: rail.view,
    calendar: t.calendar,
    currentYear: t.currentTime.year,
    fold,
    editTime: editTimeText,
  });
  /** 錨レーンが最後に描いた名前の札（観測 `getAnchorLaneLabels`。B124）。 */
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

  // --- ホイール（ズーム／Shift で横スクロール） -------------------------------
  //
  // **React の `onWheel` では `preventDefault()` が効かない**（2026-09-07 の手直し）。
  // React 17 以降は wheel を root へ **passive で**張るので、`e.preventDefault()` は
  // 無視され、コンソールに「Unable to preventDefault inside passive event listener」が
  // 1 走行で 96 件出ていた（ページ全体のスクロールも止まらない）。地図側と同じく
  // **自分で `{ passive: false }` で張る**。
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
      // 横だけのホイールでは拡大も縮小もしない（地図と同じ。`PointerDispatcher.wheel`）。
      if (e.deltaY === 0) return;
      w.zoomAt(e.deltaY > 0 ? WHEEL_NOTCHES : -WHEEL_NOTCHES, focusPx);
    };
    el.addEventListener('wheel', onWheelNative, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheelNative);
    };
  }, []);

  // --- 右クリック（設計書 §I.3。増分 7 の申し送り §10 の 1 つ目） ---------------
  //
  // 中身の操作はどれも **既存の経路を呼ぶだけ**（`rail-menu.ts` の注記）。可否と理由は
  // 純粋な組み立て 1 か所で決める。
  const [railMenu, setRailMenu] = useState<LaneContextRequest | null>(null);
  const closeRailMenu = useCallback(() => {
    setRailMenu(null);
  }, []);
  // 閉じる条件は Escape と外側の押下（`RailContextMenu`）。選択・道具・プロジェクトが変わったときも
  // 閉じる（束の吹き出しと同じ判定キーを使う）。
  const railMenuKey = `${mode}|${String(activeTool)}|${String(projectLoadNonce)}|${String(lane.featureId)}`;
  useEffect(() => {
    setRailMenu(null);
  }, [railMenuKey]);
  const openRailMenu = useCallback(
    (request: LaneContextRequest) => {
      // **板が鍵盤を持っているあいだは開かない**（地図の右クリックと同じ＝
      // `suspendsContextMenu`）。
      if (modalOpen) return;
      setRailMenu(request);
    },
    [modalOpen],
  );
  const editable = canEdit(mode);
  /**
   * 「○年に終わったことにする」を押せない理由（B66）。**開いた瞬間に 1 度だけ**計算する。合成
   * ルートの判定は全履歴のドライラン（`planEnding`）なので、メニューを開いている間の再描画ごとに
   * 実行しない。
   */
  const railEndRefusal = useMemo(
    () =>
      railMenu?.kind === 'anchor' ? (endAtAnchorRefusal?.(railMenu.entry) ?? null) : null,
    [railMenu, endAtAnchorRefusal],
  );
  const railMenuItems = useMemo(() => {
    if (railMenu === null) return [];
    if (railMenu.kind === 'anchor') {
      return composeRailMenu({
        kind: 'anchor',
        editable,
        soleAnchor: (lane.governingSeries?.entries.length ?? 0) <= 1,
        // その錨の **時点** で終わらせる（B66 の裁定「その錨の年で地物を終わらせる」）。月日つきの
        // 錨は月日まで表示する（束の吹き出しの行と同じ `formatTimePoint`）。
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
      switch (id) {
        case RAIL_MENU_ITEM.JumpToAnchor:
          if (request.kind === 'anchor') jumpTo(request.entry.start);
          return;
        case RAIL_MENU_ITEM.ChangeAnchorStart:
          if (request.kind === 'anchor') {
            jumpTo(request.entry.start, () => {
              onRequestAnchorStartEdit?.(request.entry);
            });
          }
          return;
        case RAIL_MENU_ITEM.EditAnchorItems:
          if (request.kind === 'anchor') {
            jumpTo(request.entry.start, () => {
              onRequestAnchorItemsEdit?.(request.entry);
            });
          }
          return;
        case RAIL_MENU_ITEM.EndAtAnchor:
          if (request.kind === 'anchor') onRequestEndAtAnchor?.(request.entry);
          return;
        case RAIL_MENU_ITEM.DeleteAnchor:
          if (request.kind === 'anchor') onRequestAnchorDelete?.(request.entry);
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
   * 開いているポップオーバーを閉じる契機を識別するキー（共有コンテナの規約 4）。**プロジェクトを
   * 含める**（2026-09-07 の手直し）。旧版は道具・モード・折りたたみ状態だけだったので、別の
   * ファイルを開いても「年月日 ▾」が開いたままで、**前のプロジェクトの年が入った欄**が残った。
   * 時刻は入れない（再生の 1 コマごとに閉じてしまうため。追認した判断）。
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
        {/* 表示範囲の左端。**年だけ**を出す（司令塔の追認、2026-09-07）―― 拡大すると
            左端は年の途中になるが、全日付を出すと 88px の枠に収まらず読みにくい。 */}
        <span className="rail__view-min" data-testid="rail-view-min">
          {formatYear(viewMinTime(rail.view, t.calendar).year)}
        </span>
        {/* 編集時刻バッジ。**地物を選んでいないときは行き先を言わない**
            （2026-09-07 の手直し）―― 旧版は誰も選んでいないのに
            「この年にはまだありません」と出ており、**何が「まだ無い」のか指す相手が
            画面に無かった**。選んでいないときは年だけを出す。 */}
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
        {/* 表示範囲の右端（B123、2026-11-03 の所有者の裁定）。左端と対になる形で **年だけ**を
            出し、軸の右端（レーンの右端）の真上に右寄せで置く。観測の `getRailView().maxYear`
            と同じ値（`viewMaxTime`）を読む。 */}
        <span className="rail__view-max" data-testid="rail-view-max">
          {formatYear(viewMaxTime(rail.view, t.calendar).year)}
        </span>
        {/* 隠し観測（既存の `app-active-feature` と同じ方式）。 */}
        <span data-testid="app-edit-time" hidden>
          {editTimeText}
        </span>
      </div>

      {/* (b) 錨レーン 28px（窓が低いと 20px）。器はここで測る。
          **ホイールはレーンの上でも効く**（§I.2 は「レールの上」と書いている）。
          目盛りの行だけに付けると、印を見ながら拡大しようとして何も起きない。 */}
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

      {/* (d) 操作列 32px */}
      <RailControls
        fold={fold}
        onStep={step}
        onStepHoldChange={onStepHoldChange}
        unit={stepUnit}
        onUnitChange={setStepUnit}
        onRefuse={refuse}
        playback={playback}
        currentTime={t.currentTime}
        calendar={t.calendar}
        onJumpTime={jumpYear}
        /* **拡大の焦点は再生ヘッド**（2026-09-07 の手直し）。軸の中央を焦点にすると、
           1200 年を見ているのに 1 押しで 2588〜7411 年になり、**現在年も印も視野の外**へ
           出ていた（実測）。現在時刻が視野の外にいるときだけ中央を使う。 */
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
