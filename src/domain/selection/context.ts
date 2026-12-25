// U22 選択処理。頂点選択コンテキストを分析する（FR-81、教訓 5.10）。
//
// 元の頂点選択セットからコンテキストを導く。各頂点 ID から所有する地物を逆引きし、
// 所有者の集合を排他的な 4 状態に分類する（受け入れ基準 4、5）。
//
// - `Empty`: 頂点集合が空である。
// - `Single`: すべての頂点が 1 つの地物に属する。その地物が頂点選択コンテキストとなる（FR-81。
//   1 つの地物が全頂点を所有する場合に限る）。
// - `Multi`: 頂点が複数の地物にまたがる。
// - `Unknown`: 少なくとも 1 つの頂点の所有者を解決できない（参照先が存在しない ID）。
//
// 重要（教訓 5.10）: 分類では、あらかじめ導かれた補助値に頼らず、すべての頂点について元の所有者を
// 評価する。所有者が不明な頂点を黙って除外しない。除外すると、参照先のない頂点があっても `Single`
// と誤認するおそれがあるため、必ず `Unknown` に分類する。
// 各分岐は、下流の利用規則（プロパティパネルの `ui/property/selection-display.decideDisplay` と視覚
// 的フィードバックの分類）に 1 対 1 で対応する。

import type { FeatureId, VertexId } from '../ids';

import type { VertexOwnerLookup } from './contracts';

export const CONTEXT_KIND = {
  /** 頂点が選択されていない状態。 */
  Empty: 'empty',
  /** 選択された全頂点を 1 つの地物が所有している状態。その地物が頂点選択コンテキストとなる。 */
  Single: 'single',
  /** 選択された頂点が複数の地物にまたがる状態。 */
  Multi: 'multi',
  /** 選択された頂点のうち、少なくとも 1 つの所有者を解決できない状態。 */
  Unknown: 'unknown',
} as const;

/**
 * 分類済みの頂点選択コンテキスト（FR-81）。判別可能な共用体として定義し、単一の所有地物には
 * `Single` の分岐だけでアクセスできる。これにより、`Multi`・`Unknown`・`Empty` の状態から誤って所有
 * 地物を読むことを防ぐ（受け入れ基準 5: 各分類が区別されること）。
 */
export type VertexContext =
  | { readonly kind: typeof CONTEXT_KIND.Empty }
  | {
      readonly kind: typeof CONTEXT_KIND.Single;
      readonly ownerFeatureId: FeatureId;
      /** 所有している頂点の集合。パネル表示用に選択セット全体を保持する。 */
      readonly vertexIds: ReadonlySet<VertexId>;
    }
  | {
      readonly kind: typeof CONTEXT_KIND.Multi;
      /** 重複を除いた所有地物の集合（2 件以上）。 */
      readonly ownerFeatureIds: ReadonlySet<FeatureId>;
    }
  | { readonly kind: typeof CONTEXT_KIND.Unknown };

export const EMPTY_CONTEXT: VertexContext = { kind: CONTEXT_KIND.Empty };

/**
 * 頂点選択セットを頂点選択コンテキストに分類する（FR-81、教訓 5.10）。
 *
 * 元の集合をそのまま評価し、`lookup` を通してすべての頂点の所有者を解決する。
 * 所有者を解決できない頂点が 1 つでもあれば `Unknown` にする。
 * そうでなければ、重複を除いた所有者の数で `Single` と `Multi` を決める。
 * 空集合は、所有者が 0 件だからではなく空であること自体が有効な状態であるため、
 * 検索を行う前に `Empty` を返す（教訓 5.18）。
 */
export function analyzeVertexContext(
  vertexIds: ReadonlySet<VertexId>,
  lookup: VertexOwnerLookup,
): VertexContext {
  // 教訓 5.18: 空かどうかの判定は下流の件数ではなく集合そのもので行う。
  if (vertexIds.size === 0) {
    return EMPTY_CONTEXT;
  }

  const owners = new Set<FeatureId>();
  for (const vid of vertexIds) {
    const owner = lookup.ownerOf(vid);
    // 教訓 5.10: 所有者を解決できない頂点は除外せず、専用の分岐に分ける。
    // 参照先のない頂点が混じっているときに、残りの頂点だけで単一の所有者があるように
    // 見えてはならない。
    if (owner === null) {
      return { kind: CONTEXT_KIND.Unknown };
    }
    owners.add(owner);
  }

  // この時点では集合が空ではなく全所有者が解決済みであるため、`owners` は空ではない。
  if (owners.size === 1) {
    // 所有者が 1 件だけなので、単一の値を安全に取り出せる。
    const [only] = owners;
    // `size === 1` のため `only` は定義済みである。
    return {
      kind: CONTEXT_KIND.Single,
      ownerFeatureId: only as FeatureId,
      vertexIds: new Set(vertexIds),
    };
  }

  return { kind: CONTEXT_KIND.Multi, ownerFeatureIds: owners };
}
