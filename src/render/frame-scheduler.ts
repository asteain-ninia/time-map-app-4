// 地図の描き直しを、1 フレームに 1 回へまとめる。`request()` を何度呼んでも、次のフレームで
// 1 回だけ描く。
//
// 設定の上限（1〜60fps）より早いフレームは見送り、間隔を満たした次のフレームで必ず描く。
// `requestAnimationFrame` は外から渡せるので、単体テストで時刻を進められる。

/** 次のアニメーションフレームで実行するコールバックを予約し、ハンドルを返す。 */
export type ScheduleFrame = (cb: (timeMs: number) => void) => number;
/** ハンドルを指定して、予約済みのフレームを取り消す。 */
export type CancelFrame = (handle: number) => void;

export interface FrameSchedulerOptions {
  /** 再描画が必要なとき、1 フレームにつき最大 1 回呼ばれる描画コールバック。 */
  readonly draw: () => void;
  /** 次のフレームを予約する関数。既定は `requestAnimationFrame`。 */
  readonly schedule?: ScheduleFrame;
  /** 予約を取り消す関数。既定は `cancelAnimationFrame`。 */
  readonly cancel?: CancelFrame;
  /** 目標フレームレート（範囲 [1, 60] に制限）。既定値は 60 である。 */
  readonly fps?: number;
  /**
   * 前に描いた時刻の初期値。既定は -∞ で、最初のフレームをすぐ描く。上限の設定を変えて
   * 作り直すときは、前の値を引き継ぎ、切り替えた直後に上限を超えて描かないようにする。
   */
  readonly initialLastDrawMs?: number;
}

/**
 * 間隔に少し足りなくても、足りたとみなす幅（ms）。
 *
 * 画面の更新の時刻は揺れる。60Hz の画面の 16.6ms を、16.667ms に足りないと見送ると、描くのが次の
 * 33ms 後になる。揺れより広く、上限 60 で 75Hz の画面の毎回（13.3ms）は通さない値にする。
 */
export const FRAME_JITTER_MS = 2;

/** 上限の fps を [1, 60] に収める。正しくない値なら 60。 */
export function clampFps(fps: number | undefined): number {
  if (fps === undefined || !Number.isFinite(fps)) return 60;
  if (fps < 1) return 1;
  if (fps > 60) return 60;
  return fps;
}

/** 描き直しをまとめる本体。 */
export class FrameScheduler {
  private readonly draw: () => void;
  private readonly schedule: ScheduleFrame;
  private readonly cancel: CancelFrame;
  private readonly minFrameMs: number;

  private dirty = false;
  private handle: number | null = null;
  private lastDrawMs: number;
  /** 実際に実行された描画回数。テストおよび計測用。 */
  private drawCount = 0;

  constructor(options: FrameSchedulerOptions) {
    this.draw = options.draw;
    this.schedule =
      options.schedule ??
      ((cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : 0));
    this.cancel =
      options.cancel ??
      ((h) => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(h);
      });
    this.minFrameMs = 1000 / clampFps(options.fps);
    this.lastDrawMs = options.initialLastDrawMs ?? Number.NEGATIVE_INFINITY;
  }

  /** 前に描いた時刻（ms）。まだ描いていなければ -∞。 */
  get lastDraw(): number {
    return this.lastDrawMs;
  }

  /** 描き直しを頼む。予約が無ければ、1 フレームだけ予約する。 */
  request(): void {
    this.dirty = true;
    if (this.handle !== null) return; // 予約済みのフレームがあるためまとめる。
    this.handle = this.schedule((t) => this.onFrame(t));
  }

  /** これまでに実行された実際の描画回数（1 フレーム 1 描画 の検証用）。 */
  get drawsPerformed(): number {
    return this.drawCount;
  }

  /** 再描画が現在待機中かどうか。 */
  get isDirty(): boolean {
    return this.dirty;
  }

  /**
   * 待っている描き直しがあれば、上限を待たずに今描く。予約は取り消す。無ければ何もしない。
   *
   * 地図を押したときの判定は今の状態で行うが、画面は前のフレームのままのことがある。
   * 見えている物と押した物が食い違わないよう、押した処理の前に呼ぶ。
   *
   * `nowMs` には、`requestAnimationFrame` と同じ基準の時刻（`performance.now()`）だけを渡す。
   * `Date.now()` を渡すと、次からの差が大きな負の値になり、二度と描かれなくなる。
   * 同じ基準の時刻が無ければ省く。
   */
  flush(nowMs?: number): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    // 省かれたときは、時刻を進めない。
    if (nowMs !== undefined) this.lastDrawMs = nowMs;
    this.drawCount += 1;
    this.draw();
  }

  /** 破棄処理として、予約済みのフレームを取り消し、dirty フラグを消す。 */
  dispose(): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
    this.dirty = false;
  }

  private onFrame(timeMs: number): void {
    this.handle = null;
    if (!this.dirty) return;
    // 間隔に足りなければ、描かずに予約し直す。
    const lateMs = timeMs - this.lastDrawMs - this.minFrameMs;
    if (lateMs < -FRAME_JITTER_MS) {
      this.handle = this.schedule((t) => this.onFrame(t));
      return;
    }
    this.dirty = false;
    // 遅れた分は、次の間隔から引く。144Hz で上限 60 のように割り切れない画面でも、上限の回数に
    // 届く。1 フレームより多く遅れたら、引かない。
    this.lastDrawMs =
      lateMs > FRAME_JITTER_MS && lateMs < this.minFrameMs
        ? this.lastDrawMs + this.minFrameMs
        : timeMs;
    this.drawCount += 1;
    this.draw();
  }
}
