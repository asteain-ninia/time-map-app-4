// UI 層（地図）: ホイール操作でもズームの上下限を超えたときに理由を添えて拒否する（増分 8E の修正 /
// G-21、設計適合 S2-5・GPT 重 2）。
//
// 最初の版ではボタン・キーボード・メニュー（`zoomMapRef` を通る操作）だけに理由を表示し、
// ホイールは対象外としていた。1 回の回転で何ノッチも発生するため、状態行が頻繁に書き換わり続けると
// 考えたためである。しかし、地図の拡大縮小で最も多く使われる手段はホイールであり、
// 上限で反応が無くなるのはホイール利用者が最も多い。そこで次の仕様にした。
//
// - ズームボタンの脇の文言は、ボタンと同じく拒否するたびに表示する。
//   ストア（`ZoomLimitNoteStore.show`）が同じ文言・同じ倍率を間引くため、何ノッチ発生しても 1
//   回しか変化しない。
// - 状態行には 1 回の回転（連続したホイール操作のまとまり）につき 1 回だけ表示する。
//   前のノッチから {@link WHEEL_GESTURE_GAP_MS} ミリ秒以内に次のノッチが来た場合は、
//   同じ回転が続いているとみなす。拒否されたノッチだけでなく、実際にズームしたノッチも回転を
//   継続させる。
//
// 判定と文言はボタンと同じ `zoomLimitRefusal` に集約している（教訓 5.29）。
// ズーム処理本体（`PointerDispatcher.wheel` のステップ計算とクランプ）は変更せず、
// ノッチごとに呼ばれるコールバック（`onWheelZoom`）を 1 つ追加しただけである（依頼書の制約 3。
// 8A もホイール処理を変更しているため）。

import type { ZoomDirection } from './keyboard-zoom';
import {
  zoomLimitRefusal,
  type ZoomLimitNoteStore,
  type ZoomLimitRange,
  type ZoomLimitSettings,
} from './zoom-limit-notice';

/** これより間隔が空いたら、次のノッチは新しい回転とみなす。 */
export const WHEEL_GESTURE_GAP_MS = 400;

/**
 * 1 回の回転につき 1 回だけ通知を許可する小さなカウンタ。
 * 単体テストで回転の区切りを再現できるよう、時計関数を差し替えられる。
 */
export class WheelGestureGate {
  private lastAt = Number.NEGATIVE_INFINITY;
  private announced = false;

  constructor(private readonly now: () => number) {}

  /**
   * ノッチ 1 回分を計測する。`refused` はこのノッチを上下限で拒否したかどうかを表す。
   * この回転でまだ通知していない拒否であり、状態行に出してよい場合は true を返す。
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

/** {@link createWheelZoomNotice} の入力。 */
export interface WheelZoomNoticeDeps {
  /** 文言に表示する、利用者が設定した倍率（その時点の値を取得する）。 */
  readonly settings: () => ZoomLimitSettings;
  /** ズームボタンの脇に表示する文言のストア（ボタンと同じもの）。 */
  readonly noteStore: ZoomLimitNoteStore;
  /** 状態行へ「できなかった」ことを知らせるコールバック。 */
  readonly announce: (status: string) => void;
  /** 時計関数（既定は `performance.now`）。 */
  readonly now?: () => number;
}

/**
 * ホイールの 1 ノッチごとに呼ぶコールバックを生成する。上下限に達した状態でさらに回した
 * ノッチであれば、ボタン脇の文言を表示し、その回転でまだ通知していなければ状態行にも表示する。
 */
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
