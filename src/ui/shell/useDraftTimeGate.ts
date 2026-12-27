// UI layer (U20 / shell): **打ちかけの下書きを持ったまま年を動かそうとしたら、動かす前に止める**
// 関門（設計書 §D.2 の☆☆ / §D.4.1 の 3。B112）。追加の道具・輪郭・穴あけ・分ける の 4 つが
// この 1 本を通る。
//
// --- なぜ「動いてから戻す」をやめたか ------------------------------------------
//
// 追加の道具は、年が動いたあとで見張りが気づき、元の年へ書き戻してから板を出していた。
// 同じ形を残り 3 道具へ配ると、書き戻しでは取り返せないものが 3 つある:
//
//   ・年を動かした瞬間にストアが選択を洗い直す。掴んでいる面がその年に居ないと選択が外れ、
//     年を戻しても選択は戻らない（教訓 5.71 の「前倒しした状態が未変更」が破れる）。
//   ・一覧の印も、居なくなったぶんが外れて戻らない。
//   ・分けるの「対象が居なくなったら手放す」が同じコミットで先に走り、分断線ごと消える。
//
// 時刻の変更はすべて `store.setCurrentTime` の 1 本を通るので、その入口で止める（教訓 5.75）。
// 再生・レールのクリック・鍵盤の送り・直接ジャンプ・錨の行のどれから来ても同じに扱える。
//
// --- 「年を動かして、続きをする」は 1 つの遷移 -----------------------------------
//
// 一覧の行は「年を動かして選ぶ」、錨の行は「年を動かして印を動かす」。続きを呼ぶ側に残すと、
// 年だけ止まって続きが走る（選択だけ動く）。続きは `setCurrentTime` の第 3 引数で渡し、止めた
// 移動と一緒にここが預かる。［破棄する］で年と一緒に走り、［続ける］では走らない。
//
// --- 聞かない 1 つの例外 ---------------------------------------------------------
//
// 表示年の範囲が狭まると、いまの年が範囲の外へ出て補正される。範囲は確定済みなので止め
// られず、聞いても答えが 1 つしかない。下書きをその年へ持ち越すと別の年の記録になるので、聞かずに
// 捨てて言う（`TIME_CHANGE_SOURCE.RangeClamp`。呼ぶのはストアの書き込みの出口）。
//
// 設定のダイアログの［保存］は、確定する前なら 2 択になるので、聞く価値のある下書きがあれば
// ダイアログの中で先に聞く（B492。`settings/SettingsDialog.tsx` の `drawingLostBySaving`）。ここへ
// 聞かずに届くのは、聞くまでもない下書きと、設定の変更を元に戻す・やり直すで範囲が狭まる道である。

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { StoreApi } from 'zustand/vanilla';

import { timePointKey } from '../../domain/anchor-id';
import type { TimePoint } from '../../domain/time/time-point';
import { TIME_CHANGE_SOURCE, type SessionStore, type TimeChangeSource } from '../state/store';

/** 下書きを聞かずに捨てた理由、または［破棄する］のあとの年の移動（状態行の言い方が変わる）。 */
export const DRAFT_LOSS_CAUSE = {
  /** 年を動かした（移動の知らせの後ろへ続ける）。 */
  TimeMoved: 'time-moved',
  /** 設定で表示年の範囲が変わり、年が補正された。 */
  RangeClamped: 'range-clamped',
  /** ファイルを開いた・新規にした。 */
  ProjectSwitched: 'project-switched',
  /** 一覧で別の地物を選んだ（素性を入れている局面の形を捨てた。頂点の数では言えない）。 */
  SelectionMoved: 'selection-moved',
  /** 道具の持ち替え・鍵で、聞かずに捨てた（素性を入れている局面の形と打った内容。B406）。 */
  ToolSwitched: 'tool-switched',
} as const;

export type DraftLossCause = (typeof DRAFT_LOSS_CAUSE)[keyof typeof DRAFT_LOSS_CAUSE];

/** 捨てたものを状態行へ言う口。`what` は文言の表から作った「○○を捨てました」、`time` は動いた先。 */
export type DraftLostHandler = (what: string, cause: DraftLossCause, time: TimePoint) => void;

export interface DraftTimeGateOptions<S> {
  readonly store: StoreApi<SessionStore<S>>;
  /**
   * 「捨てますか」の板が開いている。答えるまで年は動かさない（どの理由の板でも）。描画のたびにも読み、
   * 開いている間は右サイドバーの確認を待たせる（ストアの `draftConfirmOpen`）。
   */
  readonly isBoardOpen: () => boolean;
  /** 打った年に結びついている下書きがあるか。無ければ関門は何もしない。 */
  readonly hasDraft: boolean;
  /** 聞く価値のある下書きか（確定できる点数まで来ている）。 */
  readonly asks: boolean;
  /**
   * 板を出す。**渡された `moveTime` を呼ぶと、要求された年へ実際に移動する**（「捨てる」が
   * 選ばれたときに呼ぶ）。［続ける］は何も呼ばない。年はその時点でまだ動いていない。
   */
  readonly onAsk: (moveTime: () => void) => void;
  /**
   * 確認が不要な下書きを破棄する（§D.4.1 の基準）。このあと年を動かし、{@link onMovedAfterDiscard}
   * を呼ぶ。戻り値は破棄した内容の文言（無ければ空文字）。
   */
  readonly onDiscardSilently: () => string;
  /** 下書きを捨てて年が動いたあとに呼ぶ（捨てたものを状態行へ。移動の知らせの後ろに続く）。 */
  readonly onMovedAfterDiscard: (what: string) => void;
  /** 設定の補正で年が動く。聞かずに下書きを捨て（板が開いていれば閉じ）、そう言う。 */
  readonly onRangeClamped: (time: TimePoint) => void;
}

export function useDraftTimeGate<S>(options: DraftTimeGateOptions<S>): void {
  const { store } = options;
  // 関門はマウントのあいだ 1 回だけ張る。読む値はレンダーごとに ref で最新へ。
  const latest = useRef(options);
  latest.current = options;
  const boardOpen = options.isBoardOpen();
  useLayoutEffect(() => {
    if (!boardOpen) return undefined;
    store.getState().setDraftConfirmOpen(true);
    return () => store.getState().setDraftConfirmOpen(false);
  }, [boardOpen, store]);
  // 「捨てる」と答えられたあとの移動を、自分の関門で止めないための印。
  const passingRef = useRef(false);
  // 保留中の移動（移動先と後続処理）。板が開いているあいだに次の移動を要求されたら差し替える。
  // レールを引いている途中で板が開いても、行き先は離した位置になる（元の年へ引き戻して離したなら
  // 動かない）。年の板でなければ読まれない。
  const heldRef = useRef<{
    readonly time: TimePoint;
    readonly source: TimeChangeSource;
    readonly andThen: (() => void) | undefined;
  } | null>(null);

  useEffect(
    () =>
      store.getState().addTimeChangeGate((time, source, andThen) => {
        const now = latest.current;
        if (source === TIME_CHANGE_SOURCE.RangeClamp) {
          if (now.hasDraft || now.isBoardOpen()) now.onRangeClamped(time);
          return false;
        }
        if (passingRef.current) return false;
        if (now.isBoardOpen()) {
          heldRef.current = { time, source, andThen };
          return true;
        }
        // 同じ年への書き込みは動きではない。板が無ければ聞かない。
        if (timePointKey(time) === timePointKey(store.getState().currentTime)) return false;
        if (!now.hasDraft) return false;
        heldRef.current = { time, source, andThen };
        const moveTime = (): void => {
          const held = heldRef.current;
          heldRef.current = null;
          if (held === null) return;
          passingRef.current = true;
          try {
            store.getState().setCurrentTime(held.time, held.source, held.andThen);
          } finally {
            passingRef.current = false;
          }
        };
        if (now.asks) {
          now.onAsk(moveTime);
          return true;
        }
        const what = now.onDiscardSilently();
        moveTime();
        now.onMovedAfterDiscard(what);
        return true;
      }),
    [store],
  );
}
