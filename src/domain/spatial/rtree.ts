// U10 の空間インデックス。技術方針 2.7 で 1 つの部品にまとめられた 3 つの候補絞り込み処理（表示
// 範囲での切り抜き、近傍への吸着、末端地物の組の排他判定）で使う唯一の RBush（R 木）
// ラッパーである。上位層は `SpatialIndex<Ref>` を保持し、指定した矩形と外接矩形が交差する参照を
// 問い合わせる。この 1 つの汎用クエリで 3 つの用途すべてを支える（仕様 §実装方針「汎用 API に
// 統一」）。
//
// コードベース内で `rbush` をインポートするモジュールはこれだけである。
// U06 が `polygon-clipping` を扱うのと同じく、このラッパーが依存の境界になる。
// 上位層から `rbush` を直接インポートしてはならない。依存方向の lint とこの注釈により、
// 依存箇所を 1 か所で監査できるようにしている（教訓 5.30）。
//
// 中身は `bulkLoad` で丸ごと置き換える。差分の更新は持たない。
//
// 問い合わせに副作用はない。`search` は木を変更せず、呼び出しごとに新しい配列を返す。

import RBush from 'rbush';

import type { BBox } from './bbox';

/**
 * インデックスに格納する 1 件の要素。外接矩形と、呼び出し側が扱う参照（地物 ID、または日付変更線の
 * 処理に使う `{ref, turns}` の複製タグ。インデックス側では中身を解釈しない）を持つ。RBush が
 * 要求する `{minX,minY,maxX,maxY}` の形式に `ref` を加えたものである。
 */
export interface IndexEntry<Ref> extends BBox {
  readonly ref: Ref;
}

/**
 * RBush の薄い型付きラッパー。要素型を {@link IndexEntry} に固定し、`toBBox` を上書きしなくても
 * RBush 既定の `{minX,minY,maxX,maxY}` アクセサが動くようにしている。`Ref` の中身はインデックス
 * 側では解釈しない。
 */
export class SpatialIndex<Ref> {
  private readonly tree = new RBush<IndexEntry<Ref>>();

  /**
   * 内容全体を一度の一括読み込み（全件再構築）で `entries` に置き換える。
   * 追加ではなく完全な置き換えにするため、最初にクリアする。
   */
  bulkLoad(entries: readonly IndexEntry<Ref>[]): this {
    this.tree.clear();
    this.tree.load(entries);
    return this;
  }

  /**
   * 汎用クエリ。外接矩形が `box` と交差または境界で接触する要素をすべて返す。
   * 表示範囲での切り抜き、近傍への吸着、排他判定の候補絞り込みをこの 1 つの呼び出しで担う
   * （技術方針 2.7）。木は変更せず、新しい配列を返す。
   */
  search(box: BBox): IndexEntry<Ref>[] {
    return this.tree.search(box);
  }
}
