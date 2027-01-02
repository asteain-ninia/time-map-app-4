// 時間のかかる確定の間、処理中の表示を出し、二重に実行させない。
//
// 確定は同期の計算なので、同じ実行の中で始めると、処理中の表示が描かれないまま終わる。1
// フレーム描かせてから始める。

import { useCallback, useEffect, useRef, useState } from 'react';

/** 実行を遅らせる口（検査では同期の実装を差し込む）。 */
export type CommitScheduler = (run: () => void) => void;

/**
 * 既定の遅らせ方。
 *
 * ウィンドウが隠れている間は `setTimeout` が約 1 秒に 1 回まで絞られ、区切って進む計算が
 * 何分もかかる。その間は絞られない `MessageChannel` を使う。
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
    // 待機中にウィンドウが非表示になると requestAnimationFrame が呼ばれず、確定が終わらない。
    // タイムアウトで処理を開始する。
    setTimeout(start, 100);
    return;
  }
  start();
};

export interface DeferredCommit {
  /** 確定が走っている（進行表示を出し、確定ボタンを止める）。 */
  readonly busy: boolean;
  /** 確定を 1 フレーム遅らせて実行する。実行中に呼んでも 2 回目は走らない。 */
  readonly run: (task: () => void) => void;
}

export function useDeferredCommit(options?: {
  readonly schedule?: CommitScheduler;
}): DeferredCommit {
  const schedule = options?.schedule ?? defaultCommitScheduler;
  const [busy, setBusy] = useState(false);
  // state だけでは、同じ描画の中の 2 回目の押下を止められないので、ref でも持つ。
  const runningRef = useRef(false);
  // StrictMode は 2 度マウントするので、毎回真に戻す。戻さないと、処理中の表示が消えない。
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
      // `schedule()` が例外を投げても戻す。戻さないと、以後の確定が 1 つも走らない。
      try {
        schedule(() => {
          try {
            task();
          } finally {
            runningRef.current = false;
            // 終わったときに部品が消えていることがある。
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
