// 頂点や面をドラッグしている間の年の扱いを、地図の入力から App へ知らせる型。
//
// ドラッグは押したときの年に記録する。年が変わるのを止める処理は `mount/input.ts` にある。

import type { TimePoint } from '../../domain/time/time-point';
import type { TimeChangeSource } from '../state/store';

/** ドラッグを記録せずに取り消した理由。 */
export const DRAG_CANCEL_CAUSE = {
  /** 設定で表示年の範囲が変わり、年が補正された。 */
  Time: 'time',
  /** ファイルを開いた、または新規作成した。 */
  Project: 'project',
  /** ファイルの読み込みが始まった。離すと、これから切り替わるプロジェクトに書き込んでしまう。 */
  LoadStarted: 'load-started',
  /** 元に戻す操作などでプロジェクトの内容が変わった。 */
  Document: 'document',
  /** 確認ダイアログ、作業パネル、メニューが開いた。それらの裏側でボタンを離されても記録しない。 */
  Board: 'board',
  /**
   * ウィンドウからフォーカスが外れたか、ウィンドウが隠れた。別のウィンドウでボタンを離すと、離した
   * イベントが届かない。
   */
  WindowLeft: 'window-left',
  /** ボタンを離したイベントが届かないまま、ボタン解放後のポインター移動または次の押下が届いた。 */
  LostRelease: 'lost-release',
} as const;

export type DragCancelCause = (typeof DRAG_CANCEL_CAUSE)[keyof typeof DRAG_CANCEL_CAUSE];

export interface DragYearHost {
  /** 頂点・辺・面情報を掴んだ。再生中なら再生を停止する。 */
  pressBegan(): void;
  /**
   * いま頂点や面を引いているかを調べる関数を登録する（地図の入力が登録し、後始末で外す）。
   * 引いている間に再生を始めようとしたら、始めずに知らせるために使う。
   */
  registerEditPressProbe(probe: (() => boolean) | null): void;
  /** ドラッグ中に表示年を動かす操作が来たため、変更を停止した。 */
  timeMoveRefused(source: TimeChangeSource): void;
  /** ドラッグ中の操作を記録せずに取り消した。`time` は現在の表示年。 */
  cancelled(cause: DragCancelCause, time: TimePoint): void;
}
