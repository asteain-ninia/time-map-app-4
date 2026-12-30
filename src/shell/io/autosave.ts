// 自動保存のタイマー。決まった間隔で保存の関数を呼ぶだけで、保存そのものは手動の保存と同じ道を
// 通る。タイマーは外から渡せるので、単体テストで時刻を進められる。

/** 自動保存の既定間隔（5 分）。 */
export const DEFAULT_AUTO_SAVE_INTERVAL_MS = 5 * 60 * 1000;

/** テスト時に偽のクロックで制御するためのインターバルタイマー用ポート。 */
export interface TimerPort {
  /** 繰り返しタイマーを開始し、内部構造を隠したハンドルを返す。 */
  setInterval: (callback: () => void, ms: number) => unknown;
  /** {@link setInterval} で始めたタイマーを止める。 */
  clearInterval: (handle: unknown) => void;
}

/** 本番のタイマー。 */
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
 * `intervalMs` ごとに `onTick` を呼ぶタイマーを作る。正の有限の数でなければ止める。
 * 間隔を変えると、前のタイマーと差し替える。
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
