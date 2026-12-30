// 親のプロセスが終わったら、自分も終わる。E2E だけで使う。テストの実行を強制終了すると、
// 見えないウィンドウのプロセスが残るため。

export const PARENT_WATCH_INTERVAL_MS = 2000;

export interface ParentWatchOptions {
  readonly isParentAlive: () => boolean;
  readonly onParentGone: () => void;
  readonly setInterval: (run: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: never) => void;
}

/** 監視を開始する。親プロセスの終了を検出したら 1 回だけ通知して停止する。 */
export function startParentWatch(options: ParentWatchOptions): void {
  const handle = options.setInterval(() => {
    if (options.isParentAlive()) return;
    options.clearInterval(handle as never);
    options.onParentGone();
  }, PARENT_WATCH_INTERVAL_MS);
}

/**
 * プロセスが生きているか。`signal` の 0 は、いるかを調べるだけ。`EPERM` は、いるが触れないという
 * 意味なので、いないと決めるのは `ESRCH` だけ。
 */
export function isProcessAlive(pid: number, probe: (pid: number, signal: 0) => unknown): boolean {
  try {
    probe(pid, 0);
    return true;
  } catch (error) {
    return (error as { readonly code?: unknown }).code !== 'ESRCH';
  }
}
