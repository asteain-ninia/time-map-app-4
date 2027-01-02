// 再描画の間引き（FR-110）。`FrameScheduler` を作り、設定の `renderFps` が変わったら作り直す。
// 使うのは `mount/render.ts`。

import { FrameScheduler } from '../../render/frame-scheduler';
import type {
  CancelFrame,
  FrameSchedulerOptions,
  ScheduleFrame,
} from '../../render/frame-scheduler';

export interface RedrawSchedulerOptions {
  /** 実際の再合成処理。変更があるとき、1 フレームにつき最大 1 回だけ呼ばれる。 */
  readonly draw: () => void;
  /** 初期の描画 FPS（FR-110。スケジューラが `[1, 60]` の範囲に制限する）。 */
  readonly initialFps: number;
  /** フレームを予約する関数。省略時は `requestAnimationFrame`。 */
  readonly schedule?: ScheduleFrame;
  /** 予約を取り消す関数。省略時は `cancelAnimationFrame`。 */
  readonly cancel?: CancelFrame;
  /**
   * {@link RedrawScheduler.flush} で描いた時刻を記録する時計（ms）。rAF の時刻と比べるので、
   * `performance.now()` と同じ基準でなければならない。省略時は `performance.now()`（無ければ
   * 使わない）。
   */
  readonly now?: () => number;
}

/**
 * 再描画を間引く。`request()` は 1 回予約し、`setFps(fps)` は上限を変え、`dispose()` は予約を
 * 取り消す。
 */
export interface RedrawScheduler {
  /** 間引きされた再描画を要求する（FR-71 / 受け入れ基準 5）。 */
  request(): void;
  /**
   * 待っている描画をすぐに実行する。当たり判定の前に、見えているものを最新の状態に合わせる。
   * 待っていなければ何もしない。
   */
  flush(): void;
  /** 新しい描画 FPS を適用する。値が変わっていなければ何もしない。変わった場合は上限を再構築する。 */
  setFps(fps: number): void;
  /** 保留中のフレームを取り消し、スケジューラを解放する（破棄処理）。 */
  dispose(): void;
}

/**
 * {@link RedrawScheduler} を作る。上限は `FrameScheduler` を作るときに決まるので、
 * FPS が変わったら作り直す。同じ値なら何もしない。
 */
export function createRedrawScheduler(options: RedrawSchedulerOptions): RedrawScheduler {
  const { draw, schedule, cancel } = options;
  // `Date.now()` は使わない。基準が rAF と違うので、記録すると次の描画がいつまでも実行されず、
  // 地図が止まる。時計が無ければ、時刻を記録せずに描く。
  const now: () => number | undefined =
    options.now ??
    (() =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : undefined);
  let fps = options.initialFps;
  // 省略された関数は、`undefined` を入れずにプロパティごと省く（`exactOptionalPropertyTypes`）。
  const build = (initialLastDrawMs?: number): FrameScheduler => {
    const opts: FrameSchedulerOptions = {
      draw,
      fps,
      ...(schedule !== undefined ? { schedule } : {}),
      ...(cancel !== undefined ? { cancel } : {}),
      ...(initialLastDrawMs !== undefined ? { initialLastDrawMs } : {}),
    };
    return new FrameScheduler(opts);
  };
  let scheduler = build();

  return {
    request(): void {
      scheduler.request();
    },
    flush(): void {
      scheduler.flush(now());
    },
    setFps(nextFps: number): void {
      if (nextFps === fps) return;
      fps = nextFps;
      // 待っていた描画と、最後に描いた時刻を、新しいスケジューラへ引き継ぐ。引き継がないと、
      // 予約した描画が消えたり、替えた直後の 1 回だけ上限を超えたりする。
      const wasPending = scheduler.isDirty;
      const carriedLastDraw = scheduler.lastDraw;
      scheduler.dispose();
      scheduler = build(carriedLastDraw);
      if (wasPending) scheduler.request();
    },
    dispose(): void {
      scheduler.dispose();
    },
  };
}
