// 共有頂点を求める（FR-30・FR-33）。印の色と、右クリックの「共有解除」が同じ結果を使う。
//
// 2 つ以上の形から使われている頂点が共有頂点。1 つの末端地物の 2 つのリングから使われる場合も入る。
// 保存はせず、いつも求める。
//
// 深さで畳まれた地物も数える（`resolution.features`）。`grabbable` に絞ると、見えていない隣との
// 共有を見落とす。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import type { VertexId } from '../../domain/ids';
import { RING_KIND } from '../../domain/ring';
import {
  buildReverseIndex,
  createSharedVertexState,
  type ContainerEntry,
} from '../../domain/shared-vertex';
import type { VertexStore } from '../../domain/vertex';

import type { DisplayResolution } from './display-resolution-cache';

/**
 * リングと線を集める。点と集約地物は入れない。点の頂点が共有になるのは、リングか線からも
 * 使われているときだけ。
 */
export function containersOf(features: readonly Feature[]): ContainerEntry[] {
  const entries: ContainerEntry[] = [];
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Line) {
      entries.push({ container: { kind: 'line', featureId: f.id }, vertexIds: f.vertexIds });
    } else if (f.kind === FEATURE_KIND.Leaf) {
      for (const ring of f.shape.rings) {
        if (ring.kind !== RING_KIND.Territory && ring.kind !== RING_KIND.Hole) continue;
        entries.push({
          container: { kind: 'ring', featureId: f.id, ringId: ring.id },
          vertexIds: ring.vertexIds,
        });
      }
    }
  }
  return entries;
}

// 解決結果ごとのキャッシュ。ドラッグの間は使い回す。
const sharedIdCache = new WeakMap<DisplayResolution, ReadonlySet<VertexId>>();

/** 共有頂点の ID。 */
export function sharedVertexIdsFor(resolution: DisplayResolution): ReadonlySet<VertexId> {
  const cached = sharedIdCache.get(resolution);
  if (cached !== undefined) return cached;
  const shared = sharedVertexIdsOf(resolution.vertices, resolution.features);
  sharedIdCache.set(resolution, shared);
  return shared;
}

/** 地物と頂点の表を直接渡す形（キャッシュ無し）。 */
export function sharedVertexIdsOf(
  vertices: VertexStore,
  features: readonly Feature[],
): ReadonlySet<VertexId> {
  const state = createSharedVertexState(vertices, containersOf(features));
  const index = buildReverseIndex(state);
  const shared = new Set<VertexId>();
  for (const [vid, refs] of index) {
    if (refs.length >= 2) shared.add(vid);
  }
  return shared;
}
