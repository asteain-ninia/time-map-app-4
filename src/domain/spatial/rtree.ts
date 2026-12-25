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
// 教訓 5.5（依存する状態は変化時に再検証する）に基づき、インデックスは可変状態として構築・更新・
// 問い合わせの境界を明示する。更新方法は呼び出し側が選ぶ。
// 多くの要素が変わった場合（読み込み、再編、編集確定）は `bulkLoad`、局所的なドラッグ（差分
// 更新）には `insert`/`remove` を使う。仕様上、この 2 つの方法の結果は一致する必要があり
// （受け入れ基準 6）、テストでそれを固定している。
//
// 問い合わせに副作用はない。`search` は木を変更せず、呼び出しごとに新しい配列を返す。

import RBush from 'rbush';

import type { BBox } from './bbox';
import { multiPolygonBBox } from './bbox';
import type { GeoMultiPolygon } from '../geometry/types';

/**
 * インデックスに格納する 1 件の要素。外接矩形と、呼び出し側が扱う不透明な参照（地物 ID、
 * または日付変更線の処理に使う `{ref, turns}` の複製タグ）を持つ。
 * RBush が要求する `{minX,minY,maxX,maxY}` の形式に `ref` を加えたものである。
 */
export interface IndexEntry<Ref> extends BBox {
  readonly ref: Ref;
}

/**
 * マルチポリゴン形状からインデックス要素を作成する。形状に広がりがない場合は `undefined` を返す。
 * 空の形状はどの検索矩形とも交差しないため、インデックスに挿入せず省いても候補集合は変わらない
 * （教訓 5.18）。
 */
export function entryFromShape<Ref>(ref: Ref, shape: GeoMultiPolygon): IndexEntry<Ref> | undefined {
  const box = multiPolygonBBox(shape);
  if (box === undefined) return undefined;
  return { ref, minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
}

/**
 * RBush の薄い型付きラッパー。要素型を {@link IndexEntry} に固定し、`toBBox` を上書きしなくても
 * RBush 既定の `{minX,minY,maxX,maxY}` アクセサが動くようにしている。
 * `Ref` はインデックスから見て不透明である。
 */
export class SpatialIndex<Ref> {
  private readonly tree: RBush<IndexEntry<Ref>>;

  /**
   * 補助の `ref → entries` インデックス。すべての変更操作（`bulkLoad` / `insert` / `remove` /
   * `clear`）で木と常に同期させる。目的は {@link removeRef} と {@link boundsOf} の計算量を、
   * `tree.all()` の全件走査 O(n) から、同じ参照を共有する要素数 k に対する O(k) に
   * 抑えることだけである。これにより、仕様が対象とする 5000 件規模でも差分更新経路（技術方針 2.7:
   * ドラッグ時の `insert`/`removeRef`）が O(n·k) に悪化しない。
   * 教訓 5.5 に従い、これは重複した状態なので、変更を行う各メソッドは両方の構造をともに更新するか、
   * どちらも更新しないかとし、片方だけを更新しない。
   *
   * キーの一致判定は木側の `e.ref === ref` と同じである。
   * JavaScript の `Map` は SameValueZero を使うため、プリミティブな参照では値の一致、
   * 日付変更線の複製タグのようなオブジェクトの参照では同一性で比較され、従来の `===` による
   * 絞り込みと一致する。
   */
  private readonly byRef: Map<Ref, IndexEntry<Ref>[]>;

  /**
   * 現在木に入っている要素の件数。すべての変更操作（`track` / `removeRef` / `bulkLoad` /
   * `clear`）で木と常に同期させる。{@link size} を O(1) にするための値である。
   * 以前の `tree.all().length` は長さを読むためだけに木全体の n 件のコピーを毎回確保しており、
   * ベンチマークなどの高頻度な経路での件数取得を O(n) の不要なメモリ確保にしていた（教訓 5.5: 派生
   * 状態は明示的に保持し、各変更時に更新し、全件走査で再計算しない）。
   *
   * 数える対象はユニークな参照の数ではなく要素数である。そのため、1 つの参照を複数の外接矩形で
   * 共有する日付変更線の複製を過少に数える `byRef.size` とは異なる。
   */
  private count: number;

  constructor(maxEntries?: number) {
    this.tree = maxEntries === undefined ? new RBush<IndexEntry<Ref>>() : new RBush<IndexEntry<Ref>>(maxEntries);
    this.byRef = new Map<Ref, IndexEntry<Ref>[]>();
    this.count = 0;
  }

  /**
   * 内容全体を一度の一括読み込み（全件再構築）で `entries` に置き換える。
   * 読み込み、再編、編集確定など多くの要素が変わった後に使う（仕様 §更新方針「一括再構築 (bulk
   * load)」）。追加ではなく完全な置き換えにするため、最初にクリアする。
   */
  bulkLoad(entries: readonly IndexEntry<Ref>[]): this {
    this.tree.clear();
    this.byRef.clear();
    this.count = 0;
    if (entries.length > 0) {
      this.tree.load(entries);
      for (const entry of entries) this.track(entry);
    }
    return this;
  }

  /** 要素を 1 件追加する（差分更新のうち、局所的な変更の追加側）。 */
  insert(entry: IndexEntry<Ref>): this {
    this.tree.insert(entry);
    this.track(entry);
    return this;
  }

  /**
   * `ref` が一致する要素をすべて削除する（差分更新のうち、削除側）。
   * 比較は要素オブジェクトの同一性ではなく `ref` の値で行う。
   * そのため、外接矩形が変わったドラッグ時のように元の要素オブジェクトを持たず `ref` だけを持つ
   * 呼び出し側でも削除できる（教訓 5.5）。一致する要素がなくても `this` を返す。
   * 存在しない `ref` の削除は何もしない正常動作とする。
   */
  removeRef(ref: Ref): this {
    // この `ref` を共有する要素はすべて `byRef` に記録済みなので、検索・`boundsOf`・全件走査を
    // 行わず、RBush 既定の同一性比較で木から各要素を削除する。
    // 元の参照を共有する日付変更線の複製など、複数回挿入された `ref` も取りこぼしなくすべて削除する
    // （片落とし禁止、教訓 5.1）。存在しない `ref` の削除は何もしない。
    const victims = this.byRef.get(ref);
    if (victims === undefined) return this;
    for (const victim of victims) this.tree.remove(victim);
    this.count -= victims.length;
    this.byRef.delete(ref);
    return this;
  }

  clear(): this {
    this.tree.clear();
    this.byRef.clear();
    this.count = 0;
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

  /** 現在インデックスにあるすべての要素を新しい配列で返す。順序は規定しない。 */
  all(): IndexEntry<Ref>[] {
    return this.tree.all();
  }

  /**
   * 現在インデックスにある要素の件数を O(1) で返す。`tree.all()` の長さを取る方法では呼び出しごとに
   * 全 n 件がコピーされ、ベンチマークなどの高頻度な経路で件数を取得する際の負荷が大きいため、
   * 各変更時に更新される {@link count} をそのまま読む。
   */
  size(): number {
    return this.count;
  }

  /**
   * `entry` をその `ref` の下で補助インデックス {@link byRef} に記録する。
   * 木へ追加するすべてのメソッド（`bulkLoad` / `insert`）から呼び出し、両方の構造を一致させる。
   * {@link removeRef} はこれを読んで削除対象を O(k) で見つける。
   */
  private track(entry: IndexEntry<Ref>): void {
    const existing = this.byRef.get(entry.ref);
    if (existing === undefined) this.byRef.set(entry.ref, [entry]);
    else existing.push(entry);
    this.count += 1;
  }
}
