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
 * プロセスが生きているかを判定する。`signal` の 0 は存在確認のみを行う。`EPERM` は存在するが
 * アクセスできないことを意味するため、存在しないと判定するのは `ESRCH` のみとする。
 */
export function isProcessAlive(pid: number, probe: (pid: number, signal: 0) => unknown): boolean {
  try {
    probe(pid, 0);
    return true;
  } catch (error) {
    return (error as { readonly code?: unknown }).code !== 'ESRCH';
  }
}
