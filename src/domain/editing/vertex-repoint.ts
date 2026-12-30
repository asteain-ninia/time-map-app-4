// 地物の頂点の参照を、表（元の番号 → 新しい番号）で付け替える。

import {
  FEATURE_KIND,
  withLeafShape,
  withLineVertexIds,
  withPointVertexId,
  type Feature,
  type LeafFeature,
  type LineFeature,
  type PointFeature,
} from '../feature';
import type { VertexId } from '../ids';
import { createShape, withRingVertexIds, type Ring } from '../ring';
import type { VertexRemap } from '../shared-vertex';

/**
 * 地物の全部の頂点の参照を、`remap` で付け替える。頂点を 1 度だけたどり、表を引く。表の行ごとに
 * 頂点を走査すると、大きな結合で遅くなる。
 *
 * A→B→C のような連なりは、たどらない（A は B になる）。変わらなければ同じ地物を返す。
 */
export function repointThroughRemap(feature: Feature, remap: VertexRemap): Feature {
  const mapId = (id: VertexId): VertexId => {
    const to = remap.get(id);
    return to !== undefined && to !== id ? to : id;
  };
  switch (feature.kind) {
    case FEATURE_KIND.Point: {
      const to = mapId(feature.vertexId);
      return to === feature.vertexId
        ? feature
        : (withPointVertexId(feature as PointFeature, to) as Feature);
    }
    case FEATURE_KIND.Line: {
      let changed = false;
      const ids = feature.vertexIds.map((id) => {
        const to = mapId(id);
        if (to !== id) changed = true;
        return to;
      });
      return changed ? (withLineVertexIds(feature as LineFeature, ids) as Feature) : feature;
    }
    case FEATURE_KIND.Leaf: {
      const rings = (feature as LeafFeature).shape.rings;
      let changed = false;
      const nextRings: Ring[] = rings.map((ring) => {
        let ringChanged = false;
        const ids = ring.vertexIds.map((id) => {
          const to = mapId(id);
          if (to !== id) ringChanged = true;
          return to;
        });
        if (!ringChanged) return ring;
        changed = true;
        return withRingVertexIds(ring, ids);
      });
      return changed
        ? (withLeafShape(feature as LeafFeature, createShape(nextRings)) as Feature)
        : feature;
    }
    case FEATURE_KIND.Aggregate:
      return feature; // 集約地物は頂点を引かない。
    default:
      return feature;
  }
}
