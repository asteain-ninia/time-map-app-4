// U15: 自動保存のスケジューラー（FR-108 / 受け入れ基準 3）。
//
// 設定値に基づく一定間隔で保存コールバックを呼び出すタイマーである。
// 間隔は常に呼び出し側が設定値から渡す。このモジュールに定数として置くのは既定値の 5 分だけである
// （注意点: 設定値のハードコード禁止）。自動保存のコールバックは手動保存と同じ原子的な保存経路を
// 通る前提とする（受け入れ基準 3）。その接続は IPC ハンドラーが担い、このモジュールは実行
// タイミングだけを管理する。
//
// 実際の `setInterval` や Electron に依存せず偽のクロックで単体テストできるよう、
// タイマーポートを注入する（受け入れ基準 7）。本番環境では `realTimerPort` がホストのタイマーを
// 使う。

/** 自動保存の既定間隔（FR-108: デフォルト 5 分）。ハードコードする唯一の値である。 */
export const DEFAULT_AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000;

/** テスト時に偽のクロックで制御するためのインターバルタイマー用ポート。 */
export interface TimerPort {
  /** 繰り返しタイマーを開始し、内部構造を隠したハンドルを返す。 */
  setInterval: (callback: () => void, ms: number) => unknown;
  /** {@link setInterval} で開始したタイマーを停止する。 */
  clearInterval: (handle: unknown) => void;
}

/** ホスト環境の `setInterval` と `clearInterval` を使う本番環境用のタイマーポート。 */
export const realTimerPort: TimerPort = {
  setInterval: (callback, ms) => setInterval(callback, ms),
  clearInterval: (handle) => {
    clearInterval(handle as ReturnType<typeof setInterval>);
  },
};

/** 自動保存スケジューラーの操作インターフェース。 */
export interface AutoSaveScheduler {
  /** 設定値で間隔を設定または再設定し、タイマーを開始または再開始する。 */
  reconfigure: (intervalMs: number) => void;
  /** 自動保存を停止する。再設定されるまでコールバックは呼ばれない。 */
  stop: () => void;
  /** タイマーが現在動作しているかどうかを返す。 */
  isRunning: () => boolean;
}

/**
 * `intervalMs` ごとに `onTick` を呼び出す自動保存スケジューラーを作成する。
 * 間隔は正の有限数値であることを検証し、0 以下の値が渡された場合は高頻度で回り続けないよう
 * タイマーを停止する。再設定時は以前のタイマーを置き換え、常に最新の設定値が間隔に
 * 反映されるようにする（FR-108 即時反映）。
 */
export function createAutoSaveScheduler(
  onTick: () => void,
  timer: TimerPort = realTimerPort,
): AutoSaveScheduler {
  let handle: unknown = undefined;

  function stop(): void {
    if (handle !== undefined) {
      timer.clearInterval(handle);
      handle = undefined;
    }
  }

  function reconfigure(intervalMs: number): void {
    stop();
    if (!Number.isFinite(intervalMs) || intervalMs <= 0) return;
    handle = timer.setInterval(onTick, intervalMs);
  }

  return {
    reconfigure,
    stop,
    isRunning: () => handle !== undefined,
  };
}
