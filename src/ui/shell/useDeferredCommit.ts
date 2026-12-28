// UI layer (U20 / shell): **時間のかかる確定に進行表示を出し、二重に適用させない**
// （増分 7 の中身 9 / 設計書 §C.2 の 25「進行中の表示」）。
//
// **これが直すもの**: 所属変更の確定は実測 2.8 秒、分割は 2.5〜3.1 秒かかるのに、押した
// あと画面が 3 秒間まったく動かなかった（C6）。利用者からは「効かなかった」に見えるので
// もう一度押す ―― そして 2 回目が本当に走る（確定は同期なので、1 回目の最中は押せて
// しまう）。**押せない時間を作るのではなく、押せていることを画面に出す。**
//
// **なぜ 1 コマ遅らせるのか**: 確定そのものは同期の重い計算で、その間ブラウザは 1 度も
// 描かない。だから「busy を立てる → 確定を走らせる」を同じ実行の中で書くと、**busy の
// 表示は 1 度も画面に出ない**（描く暇なく false へ戻る）。`requestAnimationFrame` で
// 1 枚描かせてから `setTimeout` で仕事を始めると、進行表示が確実に出る。
//
// **二重適用の関門はここ 1 か所**（教訓 5.24 / 5.29）。呼び出し側はボタンを `disabled` に
// するだけでよく、`disabled` を外せる経路（打鍵・右クリック・別の入口）があっても
// 走るのは 1 回である ―― `FileOpsController` の `runExclusive` と同じ考え方だが、
// あちらは UI に何も出さない（押せるが no-op）ので、こちらは **出す**ほうに倒す。

import { useCallback, useEffect, useRef, useState } from 'react';

/** 実行を遅らせる口（検査では同期の実装を差し込む）。 */
export type CommitScheduler = (run: () => void) => void;

/**
 * 既定の遅らせ方: 1 枚描かせてから始める。`requestAnimationFrame` が無い環境
 * （古い jsdom・Node）では `setTimeout` だけに落ちる。
 *
 * 窓が隠れている（最小化した）間は、描くものが無く、`setTimeout` は約 1 秒に 1 回まで絞られる。区切って進む計算は
 * 区切りごとにここを通るので、数秒の計算が何分にもなる。そのあいだは絞られない `MessageChannel` で続ける（B535）。
 */
export const defaultCommitScheduler: CommitScheduler = (run) => {
  if (typeof document !== 'undefined' && document.hidden) {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      run();
    };
    channel.port2.postMessage(null);
    return;
  }
  let started = false;
  const start = (): void => {
    if (started) return;
    started = true;
    setTimeout(run, 0);
  };
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(start);
    // 待っている間にウィンドウが隠れると requestAnimationFrame が呼ばれない。そのままでは保存・
    // 確定が永久に終わらないので、タイムアウトで処理を進める。
    setTimeout(start, 100);
    return;
  }
  start();
};

export interface DeferredCommit {
  /** 確定が走っている（進行表示を出し、確定ボタンを止める）。 */
  readonly busy: boolean;
  /**
   * 確定を 1 フレーム遅らせて実行する。**実行中に呼んでも 2 回目は実行されない**（二重クリック
   * 防止）。
   */
  readonly run: (task: () => void) => void;
}

export function useDeferredCommit(options?: {
  readonly schedule?: CommitScheduler;
}): DeferredCommit {
  const schedule = options?.schedule ?? defaultCommitScheduler;
  const [busy, setBusy] = useState(false);
  // **旗は ref でも持つ**。`busy` の state は次のコミットまで真にならないので、同じ
  // ティックの中で 2 回押されたら state だけでは止められない（実測: マウスの
  // ダブルクリックは 1 コミットの中に 2 発入る）。
  const runningRef = useRef(false);
  // **StrictMode で 2 度マウントされても真に戻す**（GPT の指摘）。React 18 の
  // StrictMode は開発時に「マウント → 後片付け → もう 1 度マウント」を走らせるので、
  // 初期値 `true` ＋ 後片付けで `false` だけだと **2 度目のマウントで false のまま**に
  // なり、確定が終わっても進行表示が消えない（ボタンが永久に押せなくなる）。
  // マウントのたびに真へ戻す。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const run = useCallback(
    (task: () => void): void => {
      if (runningRef.current) return;
      runningRef.current = true;
      setBusy(true);
      // **`schedule()` 自身が投げても旗を戻す**（GPT の指摘）。差し込まれた口が
      // 例外を投げると `task` は 1 度も走らないのに `runningRef` が真のまま残り、
      // **以後どの確定も走らなくなる**（押しても無反応の道具ができあがる）。
      try {
        schedule(() => {
          try {
            task();
          } finally {
            runningRef.current = false;
            // 実行終了時点でコンポーネントがアンマウントされていることがある（板が閉じた場合）。
            // アンマウント後に状態を更新しない（教訓 5.2 全経路で捨てる）。
            if (mountedRef.current) setBusy(false);
          }
        });
      } catch (e) {
        runningRef.current = false;
        if (mountedRef.current) setBusy(false);
        throw e;
      }
    },
    [schedule],
  );

  return { busy, run };
}
