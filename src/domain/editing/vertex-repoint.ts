// 地物の頂点の参照を、対応表（旧番号→新番号）を通して付け替える。
//
// 置き場の理由（頂点不変化の後半、2026-12-23）: もとは `shape-neutral-vertex.ts`
// （辺への一直線の頂点の出入り）にあったが、参照の付け替えは吸着
// （`vertex-remap-snap.ts`）・後追い（`vertex-track-follow.ts`）・引き継ぎ
// （`vertex-carry-forward.ts`）が共通で使う編集側の仕事であり、分割の幾何まで
// 依存に入れないよう独立させた。挙動は移設前と同一。
//
// 純粋。入力を書き換えず、変化が無ければ同じ値を返す。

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
 * Repoint every vertex citation in a feature through `remap` (old -> new). Pure.
 *
 * A5 perf: map each of the feature's OWN vertex ids through the remap in ONE pass
 * (`remap.get(id) ?? id`), rebuilding the feature once, instead of iterating ALL remap
 * entries and re-scanning the feature per entry (the prior form was O(remap × V) per
 * feature — at the derle scale remap≈10k re-minted union vertices made each repointed
 * neighbour cost ~10k×V). Behaviour-identical: merge / split remaps map old ids to
 * FRESHLY minted new ids (values are disjoint from keys — no chained A→B→C), so a
 * single lookup yields exactly what the sequential per-entry rewrite produced, and an
 * untouched feature keeps its object identity (unchanged ⇒ same object).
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
      return feature; // aggregates cite no vertices (FR-35).
    default:
      return feature;
  }
}
