// UI 層（地図マウントの接続）において、描画、当たり判定、入力、観測の 4 つが共有する型だけを
// 定義する。実行時のコードは含まない。
//
// このモジュールを挟む理由は、4 つすべてが同じ U16 のセッションストアを参照し、
// そのうち 3 つが同じ可変オブジェクトを共有するためである。
// 型の所有元を特定の部品に決めると、上流の観測が下流の描画から型をインポートすることになり依存の
// 向きが逆転する。そのため型だけの小さなモジュールを共有先とする。

import type { StoreApi } from 'zustand/vanilla';

import type { DragSession } from '../../../domain/editing/index';
import type { DomainProject } from '../../../domain/persistence/index';
import type { SessionStore } from '../../state/store';
import type { RubberBand } from '../rubber-band';
import type { WorldCoordinate } from '../../../domain/coordinate';

/**
 * データのルートとなる型は U14 の永続型 {@link DomainProject} である。
 * App.tsx の `DomainRoot` と同じものを指す。
 */
export type MountDomainRoot = DomainProject;

/** マウント配下の 4 つの部品が参照する唯一の U16 セッションストアである。 */
export type MountStore = StoreApi<SessionStore<MountDomainRoot>>;

/**
 * 部品どうしで共有する、先に宣言して後から実体を差し替える参照をまとめた可変オブジェクトである。
 * 分割前は `onMapMount` 内の `let` 変数 3 本だった。設定する側と利用する側が別ファイルに分かれても
 * 差し替えが反映されるよう、値そのものではなくこのオブジェクトごと各ファクトリへ渡す。
 * 分割前と同じ遅延代入の構造を維持しており、規則は変更していない。
 */
export interface MountTransients {
  /**
   * HB3-4: 進行中の編集ドラッグにおける U24 のドラッグセッションである。
   * 当たり判定側の `onPreview` が書き込み、描画側の `editHandles` と `editPreviewActive` が読む。
   * これは一時的な状態であり、確定は onReleased から recordCommit を通して行う。
   */
  liveEditSession: DragSession | null;
  /**
   * HB3-4: 上記のプレビューを 1 フレームにまとめて再描画する関数である。描画側が実体を設定する。
   */
  scheduleEditPreviewRedraw: () => void;
  /**
   * 押下時に保留中の再描画を実行し、表示されているものと掴める対象の一致を保つ関数である。
   * 描画側が実体を設定する。
   */
  flushRedraw: () => void;
  /**
   * 増分 8A（N-07）: ドラッグ中の矩形選択の枠である。当たり判定側で選択処理を包む `withRubberBand`
   * が書き込み、描画側の `editHandles` が読む。これは一時的な状態である。
   * 任意プロパティにしているのは、このオブジェクトを組み立てる App.tsx の既存コードを変更せずに
   * 追加するためであり、未指定は枠を描画していない状態と同じ意味になる。
   */
  rubberBand?: RubberBand | null;
  /**
   * 増分 8A の修正: 候補一覧の行にポインターが重なっている頂点の座標であり、
   * 地図上で円で囲んで表示する。入力側の `mount/input.ts` が候補一覧の状態を購読して書き込み、
   * 描画側の `editHandles` が読む。これは一時的な状態である。
   * 任意プロパティにしている理由は `rubberBand` と同じである。
   */
  candidateHover?: WorldCoordinate | null;
}
