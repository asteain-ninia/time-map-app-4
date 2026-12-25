// UI 層（構成ルートとの境界）における描画 FPS 制御の配線（FR-110 / 受け入れ基準 5）。
//
// 根本修正（不具合調査: アプリ設定の `renderFps` が描画処理やスケジューラで一切
// 消費されていなかった）。U19 の `FrameScheduler`（`render/frame-scheduler.ts`）は、
// 複数の要求を 1 フレームあたり 1 回の描画にまとめ、上限を `1000/clampFps(fps)` に抑える
// 仕組みとして完成していた。しかし構成ルートがこれを生成しておらず、`App.tsx` がストア変更のたびに
// `ports.redraw()` を同期的に呼んでいた。そのため設定された描画 FPS は検証・制限・永続化されても
// 実行時には全く効いていなかった（教訓 5.7「ロジックがあっても UI から呼ばれず機能しない」）。
//
// このモジュールはスケジューラの生成と破棄を一か所で管理し、単体テストを可能にする。
// `App.tsx` のマウント時の処理を簡潔に保ち、モックのスケジューラを注入して Node 単体でテストできる
// （NFR 5.8）。このモジュールが保つ規則は次のとおりである。
//
// - すべての再描画は、現在の `renderFps` を上限とする `FrameScheduler` を通す。
// - 上限は生成時に固定されるため、`renderFps` が変わったら古いスケジューラを破棄して作り直す。
//   これにより間引きロジックを二重に持たずに、設定確定時の即時反映（FR-110 即時反映）を実現する。

import { FrameScheduler } from '../../render/frame-scheduler';
import type {
  CancelFrame,
  FrameSchedulerOptions,
  ScheduleFrame,
} from '../../render/frame-scheduler';

/** {@link createRedrawScheduler} のオプション。 */
export interface RedrawSchedulerOptions {
  /** 実際の再合成処理。変更があるとき、1 フレームにつき最大 1 回だけ呼ばれる。 */
  readonly draw: () => void;
  /** 初期の描画 FPS（FR-110。スケジューラが `[1, 60]` の範囲に制限する）。 */
  readonly initialFps: number;
  /** 注入する rAF 相当のスケジューラ。省略時は U19 内の `requestAnimationFrame` を使う。 */
  readonly schedule?: ScheduleFrame;
  /** 注入するキャンセル関数。省略時は U19 内の `cancelAnimationFrame` を使う。 */
  readonly cancel?: CancelFrame;
  /**
   * {@link RedrawScheduler.flush} が保留中のフレームを同期的に描画したとき、
   * `FrameScheduler` のフレーム間隔計算を進めるために使う単調増加時計（ms）。
   * スケジューラの上限判定は rAF のタイムスタンプと比較するため、`performance.now()` と同じ時間
   * 基準でなければならない。テストでは決定的な時計を注入する（NFR 5.8）。
   * 省略時は `performance.now()` が使える場合はそれを使い、使えない場合は `undefined` になる。
   * {@link RedrawScheduler.flush} を参照。
   */
  readonly now?: () => number;
}

/**
 * フレームレート上限が現在の `renderFps` 設定に追従する再描画要求オブジェクト。
 * `request()` は間引きされた再描画を 1 回予約する。`setFps(fps)` は上限を再設定し、
 * 値が変わっていなければ何もしない。`dispose()` は保留中のフレームを取り消して破棄処理を行う。
 */
export interface RedrawScheduler {
  /** 間引きされた再描画を要求する（FR-71 / 受け入れ基準 5）。 */
  request(): void;
  /**
   * 保留中の間引き再描画を即座に実行する（FR-110 の上限を回避する）。
   * 当たり判定の前に描画済みの画素を最新のストア状態に合わせるための処理である（不具合調査第 2 回:
   * 古いフレームで当たり判定を行う隙間の問題）。保留中のフレームが無ければ何もしない。
   * 予約済みのフレームを取り消して保留中の描画をちょうど 1 回だけ実行するため、
   * 1 フレーム 1 描画が保たれる。
   */
  flush(): void;
  /** 新しい描画 FPS を適用する。上限を再構築し、値が変わっていなければ何もしない。 */
  setFps(fps: number): void;
  /** 保留中のフレームを取り消し、スケジューラを解放する（破棄処理）。 */
  dispose(): void;
}

/**
 * {@link RedrawScheduler} を生成する。FPS 上限は `FrameScheduler` の生成時に固定されるため、
 * `setFps` に異なる値が渡されたら現在のスケジューラを破棄し、新しい間隔で作り直す。
 * 同じ値が渡されたときは無視し、不要なストア通知でスケジューラが頻繁に作り直されないようにする。
 * `schedule` と `cancel` を注入すれば、テストでフレームの進行を決定的に制御できる。
 */
export function createRedrawScheduler(options: RedrawSchedulerOptions): RedrawScheduler {
  const { draw, schedule, cancel } = options;
  // `flush()` のフレーム間隔計算に使う単調増加時計。`FrameScheduler` の上限判定は rAF のタイム
  // スタンプと比較するため、同じ時間基準でなければならない。
  // そのため rAF と時間基準が一致する `performance.now()` だけを使う。
  //
  // 根本修正（不具合調査第 2 回: `flush` の時刻が rAF の基準とずれると描画が停止する）。
  // 以前のコードは `performance.now` が無いときに `Date.now()`（エポック時刻で約 1.7e12）を代わりの
  // 値として使っていた。すると `flush()` が `lastDrawMs` にエポック時刻を記録し、
  // `onFrame` がそれを小さな相対値である rAF タイムスタンプと比較することになる。
  // その結果、差分が極めて大きな負の値になり、すべてのフレームが上限判定に失敗して再予約を
  // 繰り返し、地図が二度と再描画されなかった。ヘッドレス環境や特殊環境で発生する描画停止であり、
  // Electron のレンダラーには常に `performance.now` があるため本番環境には影響しなかった。
  // 現在は `Date.now()` の代わりの処理を完全に廃止している。
  // rAF と互換性のある時計が無いときは `now` が `undefined` を返し、`flush` は時刻記録を更新せずに
  // 描画する。これにより `lastDrawMs` を `onFrame` が比較可能な基準に保つ。
  // 上限を 1 フレーム超過する可能性があっても、描画停止を防ぐことを優先している。
  const now: () => number | undefined =
    options.now ??
    (() =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : undefined);
  let fps = options.initialFps;
  // 省略可能な `schedule` と `cancel` に `undefined` を代入せずに `FrameScheduler` のオプションを
  // 組み立てる（`exactOptionalPropertyTypes` への対応。プロパティを省略すれば U19 の rAF の既定値が
  // 使われる）。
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
      // `now()` は `performance.now()` 基準の ms（rAF 互換）、または該当する時計が無いときに
      // `undefined` を返す。`flush()` は時刻が返ったときだけ間隔計算を進めるため、
      // 異なる時間基準で上限判定が壊れることはない（不具合調査第 2 回: 描画停止の修正）。
      scheduler.flush(now());
    },
    setFps(nextFps: number): void {
      if (nextFps === fps) return;
      fps = nextFps;
      // 根本修正（不具合調査第 2 回: `renderFps` だけの設定変更で保留中の再描画が黙って
      // 破棄される）。上限は生成時に固定されるため、FPS が変わったら `FrameScheduler` を作り直す
      // 必要がある。`dispose()` は旧スケジューラの保留中の rAF を取り消し、dirty フラグも消す。
      // そのため既に要求されていたフレーム（時間スライダーのドラッグ、再生、パン操作に伴う進行中の
      // 再描画）が失われていた。`App.tsx` のストア購読処理は内容変更の確認より先に `setFps` を
      // 呼んでおり、`renderFps` だけの変更では再要求せずに早期リターンするからである。
      // そのため旧スケジューラの保留状態を新スケジューラへ引き継ぐ。
      // 描画待ちだった場合は再構築後のスケジューラに再要求し、進行中のフレームが破棄されずに新しい
      // 上限の下で実行されるようにする。
      //
      // 根本修正（不具合調査第 2 回: 再構築時に `lastDrawMs` が `NEGATIVE_INFINITY` に
      // リセットされ、変更直後の最初のフレームが新しい上限を無視する）。
      // 新規の `FrameScheduler` は `lastDrawMs` を `-Infinity` で初期化するため、
      // 最初の `onFrame` が常に上限判定を通過して即時描画される。
      // これにより `renderFps` 変更のたびに上限を無視した 1 フレームが発生していた（例えば 1 FPS に
      // 下げても、最初のフレームが新しい 1000ms の間隔を待たなかった）。
      // 旧スケジューラの直近描画時刻を新スケジューラに引き継ぎ、最初のフレームから新しい上限が
      // 効くようにする。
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
