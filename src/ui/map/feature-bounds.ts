// UI layer (map): resolve a feature's world bounding box at a time (HB5-3).
//
// The camera-fit導線 (App: an「錨一覧」/ timeline-origin selection) needs the
// selected feature's world extent so it can frame the view onto it. This module
// owns that resolution ONCE (教訓 5.29 単一真実源): it resolves the feature's
// geometry against the SAME live domain root the renderer / hit-test draw from
// (featuresAt / verticesAt / leafShapeAt), and reduces it to a continuous-longitude
// {@link WorldBounds}. Pure (no React, no store) — callers pass the root + time.
//
// 日付変更線をまたぐ片は連続経度で読む。B521: 複数の片が独立した周に載っていても、カメラだけは
// 円周上の空白を使って最小の窓へ収める。描画・当たり判定の座標を変えない。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { alignMultiPolygon, LONGITUDE_PERIOD, unwrapRing } from '../../domain/geo/seam';
import { isMultiPolygonEmpty } from '../../domain/geometry/types';
import { buildForest, type Forest } from '../../domain/hierarchy/forest';
import { resolveFeatureArea, SHAPE_RESOLUTION_FAILURE } from '../../domain/hierarchy/resolve-shape';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { shapeCirclesWorld } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import { resolveFeatureWorldArea } from '../../domain/world-ring/feature-world-area';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { WorldBounds } from '../../render';

import { featuresAt, verticesAt, leafShapeAt } from '../live-lookup';

import { boundsOfAreaParts, boundsOfCoords, boundsOfWorldParts, coverWorldBounds } from './circular-bounds';

/**
 * The world bounding box of the feature `featureId` at `time`, in continuous
 * (lon, lat) coordinates — or `null` when the feature is not effective at the time
 * or its geometry is unresolvable / empty (an absent id, a missing vertex, a
 * childless aggregate). Point → its vertex; line → its resolved vertices joined the short way; leaf →
 * its aligned resolved shape; aggregate → the U08 child-union area (aligned). 世界を一周する輪を持つ面は、地図に描くのと
 * 同じ `resolveFeatureWorldArea` の土地の範囲（経度は 1 周、緯度は塗りの端まで）。
 */
export function featureBoundsAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
): WorldBounds | null {
  const features = featuresAt(root, time);
  const feature = features.find((f) => f.id === featureId);
  if (feature === undefined) return null;
  const parts = boundsPartsOfFeature(root, time, feature, features);
  // 1本の連続形は従来の周を保つ（逆向きの線の始点を含む）。一周以上は全世界に収める。
  if (parts.length === 1 && parts[0]!.maxLon - parts[0]!.minLon < LONGITUDE_PERIOD) return parts[0]!;
  return coverWorldBounds(parts);
}

/**
 * {@link featureBoundsAt} for a feature ALREADY resolved out of `features` (the
 * `featuresAt(root, time)` list it belongs to). Split out so a batch caller
 * ({@link allFeaturesBoundsAt}) can iterate the list ONCE instead of re-scanning it
 * per feature — the public entry point stays the id-keyed one, and both share this
 * single extent derivation (単一真実源).
 */
function boundsPartsOfFeature(
  root: DomainProject,
  time: TimePoint,
  feature: Feature,
  features: readonly Feature[],
): WorldBounds[] {
  const featureId = feature.id;
  const worldParts = (forest: Forest): WorldBounds[] =>
    boundsOfWorldParts(resolveFeatureWorldArea(forest, verticesAt(root, time), featureId) ?? []);
  switch (feature.kind) {
    case FEATURE_KIND.Point: {
      const vertex = verticesAt(root, time).byId.get(feature.vertexId);
      return vertex === undefined ? [] : [boundsOfCoords([vertex.coordinate])!];
    }
    case FEATURE_KIND.Line: {
      const store = verticesAt(root, time);
      const coords: WorldCoordinate[] = [];
      for (const id of feature.vertexIds) {
        const v = store.byId.get(id);
        if (v !== undefined) coords.push(v.coordinate);
      }
      // 隣の頂点どうしを短いほうでつないだ経度に直す（日付変更線をまたぐ線。B653）。
      const box = boundsOfCoords(unwrapRing(coords));
      return box === null ? [] : [box];
    }
    case FEATURE_KIND.Leaf: {
      // leafShapeAt aligns each piece to a continuous run (反子午線を短い方で).
      const shape = leafShapeAt(root, time, featureId);
      if (shape !== undefined) return boundsOfAreaParts(shape);
      return shapeCirclesWorld(feature.shape) ? worldParts(buildForest([feature])) : [];
    }
    case FEATURE_KIND.Aggregate: {
      // The derived area = U08 union of children (the SAME source the map draws).
      const areaFeatures = features.filter(
        (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
      );
      const forest = buildForest(areaFeatures);
      const resolution = resolveFeatureArea(forest, verticesAt(root, time), featureId);
      if (resolution.status === 'failed' && resolution.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling) {
        return worldParts(forest);
      }
      if (resolution.status === 'failed' || isMultiPolygonEmpty(resolution.area)) {
        return [];
      }
      // Per-piece align to a continuous run (parity with leafShapeAt / the display path).
      const aligned = resolution.area.map((polygon) => alignMultiPolygon([polygon])[0]!);
      return boundsOfAreaParts(aligned);
    }
    default:
      return [];
  }
}

/** Options for {@link allFeaturesBoundsAt}. */
export interface AllFeaturesBoundsOptions {
  /**
   * The FR-113 母集合 gate: return false for a feature that is NOT drawn (filtered out,
   * 個別非表示, 種別オフ, 深度フィルタ). 全体表示 must frame what the user can SEE — including
   * a hidden feature's extent would zoom out onto empty space. Omitted ⇒ every effective
   * feature counts (the inert-filter fast path; the caller pays nothing).
   */
  readonly isVisible?: (featureId: FeatureId) => boolean;
}

/**
 * The world bounding box covering EVERY feature effective at `time` (optionally
 * restricted to the FR-113 visible母集合, see {@link AllFeaturesBoundsOptions}) — the
 * extent the 表示 →「全体表示」command frames (現在の視点から全地物が収まる視点へ一発で戻る)
 * — or `null` when nothing is effective / visible / resolvable at that time (the caller
 * then falls back to the FR-11 既定視点).
 *
 * B521: 個別の地物の窓を先に閉じると、飛び地の間にある本来の空白を消してしまう。全地物の片の範囲を
 * 一度に集め、個別地物と同じ最小窓を求める。点・線にも同じ規則を使う。
 * 集約地物は子の和集合なので、既に訪れる末端の範囲と重複する（これまでどおり省く）。
 */
export function allFeaturesBoundsAt(
  root: DomainProject,
  time: TimePoint,
  options: AllFeaturesBoundsOptions = {},
): WorldBounds | null {
  const { isVisible } = options;
  const features = featuresAt(root, time);
  const parts: WorldBounds[] = [];
  for (const feature of features) {
    if (feature.kind === FEATURE_KIND.Aggregate) continue;
    if (isVisible !== undefined && !isVisible(feature.id)) continue;
    for (const part of boundsPartsOfFeature(root, time, feature, features)) parts.push(part);
  }
  return coverWorldBounds(parts);
}
