// 親プロセスが終了したら本体も終了させる監視処理（`docs/実装済み.md` の B122。E2E のときだけ有効）。
//
// テスト実行を強制終了すると、非表示ウィンドウの Electron プロセスが閉じられずに残る。
// そのため `E2E_TEST=1` のときだけ起動する。本番では動作しない。
// 判定は `./headless-window` の `shouldWatchParentProcess` で行う。
// Electron を import しない（開発ガイド §5.41）。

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
 * プロセスが生存しているかを判定する。`signal` の 0 は存在確認だけであり、シグナルは送信しない。
 * 権限不足による拒否（`EPERM`）はプロセスが存在することを示す。
 * 存在しないと確定できるのは `ESRCH` だけである。
 */
export function isProcessAlive(pid: number, probe: (pid: number, signal: 0) => unknown): boolean {
  try {
    probe(pid, 0);
    return true;
  } catch (error) {
    return (error as { readonly code?: unknown }).code !== 'ESRCH';
  }
}
