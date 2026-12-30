// 地図の描画・当たり判定・入力・観測が共有する型。

import type { StoreApi } from 'zustand/vanilla';

import type { DragSession } from '../../../domain/editing/index';
import type { DomainProject } from '../../../domain/persistence/index';
import type { SessionStore } from '../../state/store';
import type { RubberBand } from '../rubber-band';
import type { WorldCoordinate } from '../../../domain/coordinate';

/** データの根の型。App.tsx の `DomainRoot` と同じもの。 */
export type MountDomainRoot = DomainProject;

export type MountStore = StoreApi<SessionStore<MountDomainRoot>>;

/**
 * 部品どうしで共有する、後から中身を差し替える参照の集まり。設定する側と使う側が別の
 * ファイルなので、値でなくこのオブジェクトごと渡す。
 */
export interface MountTransients {
  /** 編集のドラッグの途中の状態。当たり判定の `onPreview` が書き、描画が読む。 */
  liveEditSession: DragSession | null;
  /** 上記のプレビューを 1 フレームにまとめて再描画する関数である。描画側が実体を設定する。 */
  scheduleEditPreviewRedraw: () => void;
  /**
   * 待っている描画を実行する関数（描画の側が設定する）。当たり判定の前に呼び、見えているものに
   * 当てる。
   */
  flushRedraw: () => void;
  /** 矩形選択の枠。`withRubberBand` が書き、描画が読む。無ければ描かない。 */
  rubberBand?: RubberBand | null;
  /** 候補一覧で行に乗せた頂点の座標。`mount/input.ts` が書き、描画が読む。 */
  candidateHover?: WorldCoordinate | null;
}
