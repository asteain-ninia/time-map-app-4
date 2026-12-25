// UI 層（地図の入力）: 頂点や面情報をドラッグしている最中の表示年の扱いを、
// 地図入力層から呼び出し側へ通知するためのインターフェース。
//
// ドラッグによる変更は、押下を開始した表示年に記録する。
// 押下状態は地図入力層（`PointerDispatcher`）が持ち、再生制御とステータス表示は `App` が持つため、
// このインターフェースで接続する。表示年の変更を止める処理の本体は `mount/input.ts` の検査
// （`store.setCurrentTime` の入口。描画用の 4 ツールと同じ場所）にある。

import type { TimePoint } from '../../domain/time/time-point';
import type { TimeChangeSource } from '../state/store';

/**
 * ドラッグ中の操作を記録せずに取り消した理由。年変更の抑止ができず、表示年やプロジェクトが変わった
 * 場合に使う。
 */
export const DRAG_CANCEL_CAUSE = {
  /** 設定で表示年の範囲が変わり、年が補正された。 */
  Time: 'time',
  /** ファイルを開いた、または新規作成した。 */
  Project: 'project',
  /**
   * ファイルの読み込みを開始した。反映を待たずに取り消す。
   * そのまま離すと、反映で消えるはずの変更を古いプロジェクトへ書き込んでしまうためである。
   */
  LoadStarted: 'load-started',
  /** 元に戻す操作などでプロジェクトの内容が変わった。 */
  Document: 'document',
  /** 確認ダイアログ、作業パネル、メニューが開いた。それらの裏側でボタンを離されても記録しない。 */
  Board: 'board',
  /**
   * ウィンドウからフォーカスが外れた、またはウィンドウが隠れた。
   * 別のウィンドウでボタンを離されると、離したイベントが届かない。
   */
  WindowLeft: 'window-left',
  /** ボタンを離したイベントが届かないまま、ボタン解放後のポインター移動または次の押下が届いた。 */
  LostRelease: 'lost-release',
} as const;

export type DragCancelCause = (typeof DRAG_CANCEL_CAUSE)[keyof typeof DRAG_CANCEL_CAUSE];

export interface DragYearHost {
  /** 頂点・辺・面情報を掴んだ。再生中なら再生を停止する。 */
  pressBegan(): void;
  /** ドラッグ中に表示年を動かす操作が来たため、変更を停止した。 */
  timeMoveRefused(source: TimeChangeSource): void;
  /** ドラッグ中の操作を記録せずに取り消した。`time` は現在の表示年。 */
  cancelled(cause: DragCancelCause, time: TimePoint): void;
}
