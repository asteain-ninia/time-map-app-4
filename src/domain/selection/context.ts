// 選択中の頂点の持ち主を調べ、無し・1 つ・複数・不明の 4 つに分ける。持ち主を引けない頂点が 1
// つでもあれば「不明」にする。除外すると、参照先の無い頂点が混じっていても 1 つと誤判定する。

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

/** 頂点の選択の分類。持ち主の地物は `Single` だけが持つ。 */
export type VertexContext =
  | { readonly kind: typeof CONTEXT_KIND.Empty }
  | {
      readonly kind: typeof CONTEXT_KIND.Single;
      readonly ownerFeatureId: FeatureId;
    }
  | { readonly kind: typeof CONTEXT_KIND.Multi }
  | { readonly kind: typeof CONTEXT_KIND.Unknown };

export const EMPTY_CONTEXT: VertexContext = { kind: CONTEXT_KIND.Empty };

/** 選択中の頂点を分類する。 */
export function analyzeVertexContext(
  vertexIds: ReadonlySet<VertexId>,
  lookup: VertexOwnerLookup,
): VertexContext {
  // 空かどうかの判定は下流の件数ではなく集合そのもので行う。
  if (vertexIds.size === 0) {
    return EMPTY_CONTEXT;
  }

  const owners = new Set<FeatureId>();
  for (const vid of vertexIds) {
    const owner = lookup.ownerOf(vid);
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
    };
  }

  // 表の最初の持ち主が異なっても、共有境界を含む全頂点を1件の地物が持つことがある。
  // 全部を持つ地物が複数のときと、従来どおり全頂点が同じ持ち主に引けるときは変えない。
  const commonOwner = lookup.uniqueCommonOwnerOf?.(vertexIds) ?? null;
  return commonOwner === null
    ? { kind: CONTEXT_KIND.Multi }
    : { kind: CONTEXT_KIND.Single, ownerFeatureId: commonOwner };
}
