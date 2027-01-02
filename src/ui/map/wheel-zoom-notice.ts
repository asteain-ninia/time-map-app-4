// ホイールで拡大・縮小の上下限を超えようとしたときに、理由を知らせる。判定と文はボタンと同じ
// `zoomLimitRefusal`。
//
// - ズームボタンの脇の文は、拒否するたびに出す。同じ文と倍率は `ZoomLimitNoteStore.show` が間引く。
// - 状態行には、連続したホイール操作につき 1 回だけ出す。前のノッチから
//   {@link WHEEL_GESTURE_GAP_MS} ミリ秒以内なら同じ操作の続きとみなし、実際にズームしたノッチも
//   続きに数える。

import type { ZoomDirection } from './keyboard-zoom';
import {
  zoomLimitRefusal,
  type ZoomLimitNoteStore,
  type ZoomLimitRange,
  type ZoomLimitSettings,
} from './zoom-limit-notice';

/** これより間隔が空いたら、次のノッチは新しい回転とみなす。 */
export const WHEEL_GESTURE_GAP_MS = 400;

/** 連続したホイール操作につき 1 回だけ通知を許す。単体テストのために時計を差し替えられる。 */
export class WheelGestureGate {
  private lastAt = Number.NEGATIVE_INFINITY;
  private announced = false;

  constructor(private readonly now: () => number) {}

  /**
   * ノッチ 1 回分を記録する。`refused` は上下限で拒否したかどうか。状態行に表示してよければ true を
   * 返す。
   */
  notch(refused: boolean): boolean {
    const t = this.now();
    if (t - this.lastAt > WHEEL_GESTURE_GAP_MS) this.announced = false;
    this.lastAt = t;
    if (!refused || this.announced) return false;
    this.announced = true;
    return true;
  }
}

export interface WheelZoomNoticeDeps {
  /** 文言に表示する、利用者が設定した倍率（その時点の値を取得する）。 */
  readonly settings: () => ZoomLimitSettings;
  /** ズームボタンの脇に表示する文言のストア（ボタンと同じもの）。 */
  readonly noteStore: ZoomLimitNoteStore;
  /** 状態行へ「できなかった」ことを知らせるコールバック。 */
  readonly announce: (status: string) => void;
  /** 既定は `performance.now`。 */
  readonly now?: () => number;
}

/** ホイールの 1 ノッチごとに呼ぶコールバックを作る。 */
export function createWheelZoomNotice(
  deps: WheelZoomNoticeDeps,
): (direction: ZoomDirection, zoomBefore: number, range: ZoomLimitRange) => void {
  const gate = new WheelGestureGate(deps.now ?? (() => performance.now()));
  return (direction, zoomBefore, range) => {
    const refusal = zoomLimitRefusal(direction, zoomBefore, range, deps.settings());
    const say = gate.notch(refusal !== null);
    if (refusal === null) return;
    deps.noteStore.show(refusal.side, zoomBefore);
    if (say) deps.announce(refusal.status);
  };
}
