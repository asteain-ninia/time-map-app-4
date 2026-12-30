// 地物の範囲（経度は連続した値）を求める。カメラを地物に合わせるのに使う。
//
// 形は、描画や当たり判定と同じ関数で解決する（教訓 5.29）。片がいくつかの周に分かれていても、
// 経度の空白を使っていちばん狭い範囲に収める。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { alignMultiPolygon, LONGITUDE_PERIOD, unwrapRing } from '../../domain/geo/seam';
import { isMultiPolygonEmpty } from '../../domain/geometry/types';
import { buildForest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { shapeCirclesWorld } from '../../domain/ring';
import type { TimePoint } from '../../domain/time/time-point';
import { resolveDrawnArea, resolveFeatureWorldArea } from '../../domain/world-ring/feature-world-area';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { WorldBounds } from '../../render';

import { featuresAt, verticesAt, leafShapeAt } from '../live-lookup';

import { boundsOfAreaParts, boundsOfCoords, boundsOfWorldParts, coverWorldBounds } from './circular-bounds';

/**
 * `time` での地物の範囲。地物が存在しないか、形を解決できなければ `null`。世界を一周する輪を持つ
 * 面は、地図に描く土地の範囲（経度は 1 周、緯度は塗りの端まで）。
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
  // 1 つながりの形は元の周のまま返す。一周以上なら全世界に収める。
  if (parts.length === 1 && parts[0]!.maxLon - parts[0]!.minLon < LONGITUDE_PERIOD) return parts[0]!;
  return coverWorldBounds(parts);
}

/**
 * 解決済みの地物の片ごとの範囲。{@link allFeaturesBoundsAt} が一覧を 1 回だけ走査するために
 * 分けてある。
 */
function boundsPartsOfFeature(
  root: DomainProject,
  time: TimePoint,
  feature: Feature,
  features: readonly Feature[],
): WorldBounds[] {
  const featureId = feature.id;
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
      // 隣の頂点どうしを短いほうでつないだ経度に直す（日付変更線をまたぐ線）。
      const box = boundsOfCoords(unwrapRing(coords));
      return box === null ? [] : [box];
    }
    case FEATURE_KIND.Leaf: {
      const shape = leafShapeAt(root, time, featureId);
      if (shape !== undefined) return boundsOfAreaParts(shape);
      return shapeCirclesWorld(feature.shape)
        ? boundsOfWorldParts(resolveFeatureWorldArea(buildForest([feature]), verticesAt(root, time), featureId) ?? [])
        : [];
    }
    case FEATURE_KIND.Aggregate: {
      const areaFeatures = features.filter(
        (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
      );
      const forest = buildForest(areaFeatures);
      const drawn = resolveDrawnArea(forest, verticesAt(root, time), featureId);
      if (drawn.kind === 'world') return boundsOfWorldParts(drawn.area);
      if (drawn.kind === 'failed' || isMultiPolygonEmpty(drawn.area)) return [];
      const aligned = drawn.area.map((polygon) => alignMultiPolygon([polygon])[0]!);
      return boundsOfAreaParts(aligned);
    }
    default:
      return [];
  }
}

export interface AllFeaturesBoundsOptions {
  /**
   * 描かれている地物か。全体表示は見えているものに合わせるので、隠れた地物は数えない。
   * 省略すると全部を数える。
   */
  readonly isVisible?: (featureId: FeatureId) => boolean;
}

/**
 * `time` の全部の地物を収める範囲（「全体表示」）。地物が無ければ `null`。
 *
 * 全部の片を集めてから求める。地物ごとの範囲を先に作ると、離れた片の間の空白が埋まってしまう。
 * 集約地物は末端地物と重なるので省く。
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
