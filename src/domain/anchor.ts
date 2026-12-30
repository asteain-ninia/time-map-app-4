// 歴史の錨の型。時間の並びと操作は `anchor-series.ts` にある。

import type { AnchorId } from './ids';
import type { Feature } from './feature';
import type { VertexStore } from './vertex';

/**
 * 歴史の錨が持つ、すべての地物と、それが使う頂点。集約地物の形や階層の深さのような、計算で決まる
 * 値は持たない。
 */
export interface AnchorSnapshot {
  readonly features: readonly Feature[];
  readonly vertices: VertexStore;
}

export interface Anchor {
  readonly id: AnchorId;
  readonly snapshot: AnchorSnapshot;
}

export function createAnchorSnapshot(
  features: readonly Feature[],
  vertices: VertexStore,
): AnchorSnapshot {
  return { features, vertices };
}

export function createAnchor(id: AnchorId, snapshot: AnchorSnapshot): Anchor {
  return { id, snapshot };
}
