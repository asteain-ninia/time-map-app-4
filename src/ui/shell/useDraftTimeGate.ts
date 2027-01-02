// 未確定の下書きを持ったまま年を動かそうとしたら、動かす前に止める。追加・輪郭・穴あけ・分割が
// 使う。
//
// - 動いてから戻す形にはしない。年が動いた時点で、その年に存在しない地物の選択や印が外れ、
//   分断線も消えて、戻しても元に戻らない。
// - 年を動かした後の続き（行の地物を選ぶなど）は `setCurrentTime` の第 3 引数で受け取り、
//   ［破棄する］のときだけ年と一緒に実行する。
// - 表示する年の範囲が狭まって年が補正されるとき（`TIME_CHANGE_SOURCE.RangeClamp`）は、
//   止められないので聞かずに捨てて知らせる。設定の［保存］は、その前にダイアログの中で聞く
//   （`settings/SettingsDialog.tsx` の `drawingLostBySaving`）。

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { timePointKey } from '../../domain/anchor-id';
import type { TimePoint } from '../../domain/time/time-point';
import { TIME_CHANGE_SOURCE, type SessionStore, type TimeChangeSource, type TimeMoveOptions } from '../state/store';

/** 下書きを確認せずに破棄した理由、または［破棄する］のあとの年の移動（状態行の文言が変わる）。 */
export const DRAFT_LOSS_CAUSE = {
  /** 年を動かした（移動の知らせの後ろへ続ける）。 */
  TimeMoved: 'time-moved',
  /** 設定で表示年の範囲が変わり、年が補正された。 */
  RangeClamped: 'range-clamped',
  /** ファイルを開いた・新規にした。 */
  ProjectSwitched: 'project-switched',
  /** 一覧で別の地物を選んだ（素性を入力している段階の形を破棄した。頂点数では表せない）。 */
  SelectionMoved: 'selection-moved',
  /** ツールの切り替えやロックで、聞かずに捨てた。 */
  ToolSwitched: 'tool-switched',
} as const;

export type DraftLossCause = (typeof DRAFT_LOSS_CAUSE)[keyof typeof DRAFT_LOSS_CAUSE];

/** 捨てたものを知らせる口。`what` は「○○を捨てました」の文、`time` は動いた先。 */
export type DraftLostHandler = (what: string, cause: DraftLossCause, time: TimePoint) => void;

export interface DraftTimeGateOptions<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /**
   * 確認が出ているか。答えるまで年は動かさない。描画のたびにも参照し、右サイドバーの確認を待たせる
   * （`draftConfirmOpen`）。
   */
  readonly isBoardOpen: () => boolean;
  /** 打った年に結びついている下書きがあるか。無ければ確認処理は何もしない。 */
  readonly hasDraft: boolean;
  /** 聞く価値のある下書きか（確定できる点数まで来ている）。 */
  readonly asks: boolean;
  /** 確認を出す。「捨てる」なら `moveTime` を呼び、年を動かす。［続ける］なら何も呼ばない。 */
  readonly onAsk: (moveTime: () => void) => void;
  /**
   * 確認せずに破棄してよい下書きを破棄する。この後で年を変更し、{@link onMovedAfterDiscard} を
   * 呼ぶ。戻り値は破棄したものの文（無ければ空文字）。
   */
  readonly onDiscardSilently: () => string;
  /**
   * 下書きを破棄して年が移動したあとに呼ぶコールバック（破棄したものを状態行に表示し、移動の通知の
   * 後ろに続ける）。
   */
  readonly onMovedAfterDiscard: (what: string, asked: boolean) => void;
  /** 設定の補正で年が動くときの処理。確認せずに下書きを破棄し（ダイアログが開いていれば閉じ）、その旨を通知する。 */
  readonly onRangeClamped: (time: TimePoint) => void;
}

export function useDraftTimeGate<S>(options: DraftTimeGateOptions<S>): void {
  const { store } = options;
  // 確認処理はマウントのあいだ 1 回だけ登録する。参照する値はレンダーごとに ref で最新に更新する。
  const latest = useRef(options);
  latest.current = options;
  const boardOpen = options.isBoardOpen();
  useLayoutEffect(() => {
    if (!boardOpen) return undefined;
    store.getState().setDraftConfirmOpen(true);
    return () => store.getState().setDraftConfirmOpen(false);
  }, [boardOpen, store]);
  // 「捨てる」が選ばれたあとの移動を、自身の確認処理で止めないためのフラグ。
  const passingRef = useRef(false);
  // 保留している移動の移動先と後続処理。確認ダイアログが出ている間に次の移動が来たら差し替える。
  const heldRef = useRef<{
    readonly time: TimePoint;
    readonly source: TimeChangeSource;
    readonly andThen: (() => void) | undefined;
    readonly moveOptions: TimeMoveOptions | undefined;
  } | null>(null);

  useEffect(
    () =>
      store.getState().addTimeChangeGate((time, source, andThen, moveOptions) => {
        const now = latest.current;
        if (source === TIME_CHANGE_SOURCE.RangeClamp) {
          if (now.hasDraft || now.isBoardOpen()) now.onRangeClamped(time);
          return false;
        }
        if (passingRef.current) return false;
        if (now.isBoardOpen()) {
          heldRef.current = { time, source, andThen, moveOptions };
          return true;
        }
        // 同じ年への書き込みは動きではない。板が無ければ聞かない。
        if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
        if (!now.hasDraft) return false;
        heldRef.current = { time, source, andThen, moveOptions };
        const moveTime = (): void => {
          const held = heldRef.current;
          heldRef.current = null;
          if (held === null) return;
          passingRef.current = true;
          try {
            let what = '';
            store.getState().setCurrentTime(held.time, held.source, held.andThen, {
              ...held.moveOptions,
              beforeMove: () => {
                held.moveOptions?.beforeMove?.();
                what = now.onDiscardSilently();
              },
              afterMove: () => {
                held.moveOptions?.afterMove?.();
                now.onMovedAfterDiscard(what, now.asks);
              },
            });
          } finally {
            passingRef.current = false;
          }
        };
        if (now.asks) {
          now.onAsk(moveTime);
          return true;
        }
        moveTime();
        return true;
      }),
    [store],
  );
}
