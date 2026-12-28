// U19 の再描画スケジューラー。単一の rAF による間引きを行う（FR-71、FR-110、NFR 5.1、
// 受け入れ基準 5、技術方針 2.3 / R5）。
//
// パン・ズーム・ドラッグ中の mousemove や時間スライダーのドラッグなど、高頻度のイベントごとに即座に
// 再描画してはいけない。設定されたフレームレートを超え、処理負荷が大きくなるためである。
// 代わりに各発生源が `request()` を呼び、1 つの dirty フラグを立てて、注入されたスケジューラーで 1
// フレームだけ予約する。次のフレームで 1 回描画し、フラグを消す。
// 1 フレーム内の N 回の要求は 1 回の描画にまとまる（受け入れ基準 5: 1 フレーム 1 描画）。
// 間引きの処理はこの 1 か所にだけ置き、ほかの場所で二重に適用しない（教訓 5.16）。
//
// スケジューラー（ブラウザーでは requestAnimationFrame）は外部から注入する。
// これにより、Node 上で偽のスケジューラーを使ってロジックをテストできる（NFR 5.8）。
// フレームレート上限（FR-110、1〜60、既定値 60）は、前回描画からの経過時間が 1 フレームあたりの
// 予算に満たないフレームを見送ることで守る。作中時間の変更も通常の `request()` と同じ扱いであり、
// フレームレート上限も同じく効く。見送ったフレームでも dirty フラグは残り、再予約した後の
// 間隔を満たしたフレームで必ず描画するため、変更は失われない（FR-71 即時更新）。

/** 次のアニメーションフレームで実行するコールバックを予約し、ハンドルを返す。 */
export type ScheduleFrame = (cb: (timeMs: number) => void) => number;
/** ハンドルを指定して、予約済みのフレームを取り消す。 */
export type CancelFrame = (handle: number) => void;

export interface FrameSchedulerOptions {
  /** 再描画が必要なとき、1 フレームにつき最大 1 回呼ばれる描画コールバック。 */
  readonly draw: () => void;
  /** 外部から注入する rAF 相当のスケジューラー。既定値は requestAnimationFrame である。 */
  readonly schedule?: ScheduleFrame;
  /** 外部から注入する取り消し関数。既定値は cancelAnimationFrame である。 */
  readonly cancel?: CancelFrame;
  /** 目標フレームレート（FR-110、範囲 [1, 60] に制限）。既定値は 60 である。 */
  readonly fps?: number;
  /**
   * 1 フレームあたりの予算計算に使う `lastDrawMs` の初期値。既定値は `Number.NEGATIVE_INFINITY`
   * であり、新しく作ったスケジューラーは必ず最初のフレームをすぐ描画する。renderFps の変更で
   * 再構築するとき、再描画の接続処理（redraw-scheduler.setFps）は旧スケジューラーの
   * 最終描画時刻をこの引数に渡す。これにより、変更直後の最初のフレームにも新しい上限（より
   * 低くなった可能性がある予算）が適用され、切り替えの境界で上限が適用されない描画が 1
   * 回発生するのを防ぐ（bughunt round-2）。
   */
  readonly initialLastDrawMs?: number;
}

/**
 * 1 フレームの間隔（FR-110）に満たなくても、間隔どおりに到達したとみなす許容幅（ms）。
 *
 * 画面の更新時刻には揺れがある。60Hz の画面における 16.6ms の回を、上限 60 の間隔 16.667ms に
 * 届かないとして見送ると、実際の描画は次の回（33ms 後）まで遅れる。
 * 揺れよりは広く、かつ上限 60 で 75Hz の画面の 1 回分（13.3ms）までは通過させない値にする。
 */
export const FRAME_JITTER_MS = 2;

/** 設定された fps を FR-110 の範囲 [1, 60] に制限する。値が不正な場合は 60 を返す。 */
export function clampFps(fps: number | undefined): number {
  if (fps === undefined || !Number.isFinite(fps)) return 60;
  if (fps < 1) return 1;
  if (fps > 60) return 60;
  return fps;
}

/**
 * 複数回の `request()` 呼び出しを 1 フレーム 1 描画にまとめ、FR-110 のフレームレート上限を守る
 * 再描画スケジューラー。dirty フラグと最終描画時刻を保持するため純粋関数ではないが、すべての
 * 副作用は注入されたスケジューラーを通るため、テストでフレームを決定論的に制御できる。
 */
export class FrameScheduler {
  private readonly draw: () => void;
  private readonly schedule: ScheduleFrame;
  private readonly cancel: CancelFrame;
  private readonly minFrameMs: number;

  private dirty = false;
  private handle: number | null = null;
  private lastDrawMs: number;
  /** 実際に実行された描画回数。テストおよび計測用（受け入れ基準 5）。 */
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

  /**
   * 直近の描画時刻（ms）。まだ 1 回も描画していない場合は `Number.NEGATIVE_INFINITY` を返す。
   * renderFps の変更に伴う再構築では、新しい予算を最初のフレームから適用するため、
   * 再描画の接続処理がこの値を引き継ぐ（bughunt round-2）。
   */
  get lastDraw(): number {
    return this.lastDrawMs;
  }

  /**
   * 再描画を要求する。dirty フラグを立て、予約済みのフレームが無ければ 1 フレームだけ予約する。次の
   * フレームまでに N 回呼んでも、予約されるフレームは 1 回だけである（受け入れ基準 5）。作中時間の
   * 変更も他の契機と同じくこのメソッドを呼ぶため、FR-71 の即時更新は、フレームレート上限を満たす
   * 最初のフレームで反映される。
   */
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
   * 待機中のフレームがあれば、FR-110 のフレームレート上限を迂回して今すぐ描画する。
   * 同時に予約済みのフレームを取り消し、二重描画を防ぐ。実行時期が早まるだけで待機中の描画は 1
   * 回だけ行われるため、受け入れ基準 5 の「1 フレーム 1 描画」は保たれる。
   * 待機中のフレームが無ければ何もしない。
   *
   * 理由（bughunt round-2、古いフレームに対する当たり判定の発生）: 地図の当たり判定は現在のストア
   * 状態と現在のカメラを読むが、再描画は間引かれる。そのため上限でフレームが保留されている間は、
   * ストアが進んでいるのに画面には古いフレームが表示される。
   * この隙間に pointerdown が起きると、利用者は古い描画を狙っているのに新しい集合に対して判定される
   * （「見える ≠ 掴める」）。合成ルートは pointerdown を処理する前にスケジューラーを同期的に
   * 消化し、当たり判定の時点で描画内容と状態を一致させる。
   * これにより当たり判定の前提である `clip ⊇ draw ⊇ hit (= current state)` の不変条件を保つ。
   * 実行するのは通常のフレームと同じ単一の描画クロージャーであり、別の描画規則は持たない
   * （教訓 5.16）。変わるのは実行のタイミングだけである。
   *
   * 上限の計算も正しく維持する。呼び出し側から `performance.now()` 形式の `nowMs` を受け取り、
   * `lastDrawMs` をその値へ進める。これにより flush 直後に予約されたフレームも今回の描画を
   * 起点とした予算で制限され、1 予算期間内に二重描画しない。
   *
   * 根本修正（bughunt round-2、flush 時刻が rAF タイムスタンプと別基準だと描画が停止する問題）:
   * 上限の判定は `timeMs - lastDrawMs` で行うため、`nowMs` は `onFrame` が比較対象にする rAF の時刻
   * 基準と同じ `performance.now()` 形式の値でなければならない。
   * `performance.now` が使えない環境で呼び出し側がエポック基準の `Date.now()` を渡すと、
   * `lastDrawMs` が約 1.7e12 になる。一方、次の rAF の `timeMs` は起動起点からの小さな
   * 値であるため、差が極端に大きな負の値となり、以降のすべての `onFrame` が判定に通らず再予約を
   * 続け、地図が二度と再描画されなくなる。この誤用を境界で防ぐため、`nowMs` は省略可能にした。
   * 呼び出し側に rAF と互換の時計が無い場合は `nowMs` を省略する。
   * その場合は `lastDrawMs` を更新せずに描画し、既存の rAF 基準の値または -Infinity を保つことで
   * `onFrame` の比較を有効に保つ。最大 1 回の制限外描画を許容する代わりに、描画の停止を防ぐ。
   */
  flush(nowMs?: number): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
    if (!this.dirty) return;
    this.dirty = false;
    // 呼び出し側が rAF 基準の時刻を渡したときだけ、予算計算用の時刻を進める。
    // 省略時は `lastDrawMs` が `onFrame` と同じ時刻基準のまま残るため、エポック基準の値が混入して
    // 描画が停止することを防げる。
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
    // FR-110 の上限判定。1 フレームあたりの予算より早い場合は描画せず、再予約する。
    // dirty フラグは立てたままにする。
    const lateMs = timeMs - this.lastDrawMs - this.minFrameMs;
    if (lateMs < -FRAME_JITTER_MS) {
      this.handle = this.schedule((t) => this.onFrame(t));
      return;
    }
    this.dirty = false;
    // 許容幅を超えて遅れた分は、次の間隔から差し引く。画面の更新間隔が上限の間隔で割り切れない場合
    // （144Hz で上限 60 など）でも、描画回数が上限に届くようになる。1 フレーム以上遅れた場合は
    // 基準時刻をリセットする。
    this.lastDrawMs =
      lateMs > FRAME_JITTER_MS && lateMs < this.minFrameMs
        ? this.lastDrawMs + this.minFrameMs
        : timeMs;
    this.drawCount += 1;
    this.draw();
  }
}
