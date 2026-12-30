// 外接矩形の索引。`rbush` を読み込むのはこのファイルだけにする。中身は `bulkLoad` で丸ごと置き
// 換え、差分の更新は持たない。

import RBush from 'rbush';

import type { BBox } from './bbox';

/** 索引の 1 件。外接矩形と、呼び出し側が使う値 `ref`。 */
export interface IndexEntry<Ref> extends BBox {
  readonly ref: Ref;
}

export class SpatialIndex<Ref> {
  private readonly tree = new RBush<IndexEntry<Ref>>();

  /** 中身を `entries` に置き換える。 */
  bulkLoad(entries: readonly IndexEntry<Ref>[]): this {
    this.tree.clear();
    this.tree.load(entries);
    return this;
  }

  /** 外接矩形が `box` と交わるか接するものを、すべて返す。 */
  search(box: BBox): IndexEntry<Ref>[] {
    return this.tree.search(box);
  }
}
