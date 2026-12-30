// 記録から計算して求める地物の値（面積・長さ・輪郭の種類・上位領域の名前）。右サイドバーと詳細パネルが同じ関数を使う
// （FR-20・FR-19・FR-07・FR-99）。純粋関数。計算できない値は `undefined` を返し、画面ではその行ごと表示しない。

import { resolveAt } from '../../domain/anchor-series';
import type { WorldCoordinate } from '../../domain/coordinate';
import { FEATURE_KIND, isAreaFeature, isDrawableLineVertexCount, visibleFeatureName, type Feature } from '../../domain/feature';
import { originEventsOf } from '../../domain/feature-origin';
import { createGeoParams, type GeoParams } from '../../domain/geo/geo-params';
import { lineLengthKm, multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { isMultiPolygonEmpty } from '../../domain/geometry/types';
import { buildForest, directChildIds } from '../../domain/hierarchy/forest';
import { shapeOwnerAt } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import { shapeCirclesWorld } from '../../domain/ring';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import { outlineStateOf, type OutlineState } from '../../domain/world-ring/circling-shape';
import { resolveMeasuredArea } from '../../domain/world-ring/feature-world-area';
import { shapeAreaKm2 } from '../../domain/world-ring/recorded-shape';
import { worldAreaKm2 } from '../../domain/world-ring/world-ring';

import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';

import { detailLifetimeLabel } from './detail-lifetime';
import { PROPERTY_STRINGS } from './messages';
import { originText } from './origin-text';

/** 画面に出す名前。名前の無い地物を内部 ID で呼ばず、「名前のない地物」と呼ぶ（U-1）。 */
export function shownFeatureName(feature: Feature): string {
  return visibleFeatureName(feature) ?? PROPERTY_STRINGS.unnamedFeature;
}

/** 上位領域の名前。最上位の地物と、上位領域を引けないときは `null`。上位領域を持たない点情報・線情報は `undefined`。 */
export function parentNameOf(
  feature: Feature,
  featureAt: (id: FeatureId) => Feature | null,
): string | null | undefined {
  if (!isAreaFeature(feature)) return undefined;
  const parent = feature.parentId === undefined ? null : featureAt(feature.parentId);
  return parent === null ? null : shownFeatureName(parent);
}

/** 面情報の面積（km²）。下位領域を持つ面は、地図に描く形（下位領域の和）を測る。 */
export function featureAreaKm2At(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
  geoParams: GeoParams,
): number | undefined {
  // ONE featuresAt scan per resolve (bughunt #6): the effective feature set is read
  // once and reused both to identify the target's kind and to build the AREA forest —
  // the previous two calls doubled the O(histories × anchors) scan every frame.
  const effective = featuresAt(root, time);
  const feature = effective.find((f) => f.id === featureId);
  if (
    feature === undefined ||
    (feature.kind !== FEATURE_KIND.Leaf && feature.kind !== FEATURE_KIND.Aggregate)
  ) {
    // Point / line (no area) or an id not effective now → no row.
    return undefined;
  }
  // Build the forest over the AREA features so an aggregate's child union resolves
  // through the SAME U08 path as the renderer, without its display-only seam join.
  const areaFeatures = effective.filter(
    (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
  );
  const forest = buildForest(areaFeatures);
  const store = verticesAt(root, time);
  // 世界を一周する輪を持つ面は平らな多角形に直せないので、記録された輪の種類ごとに測る（技術方針 §6.27）。
  if (feature.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape) && directChildIds(forest, featureId).length === 0) {
    const area = shapeAreaKm2(feature.shape, (id) => getVertex(store, id)?.coordinate, geoParams);
    return area > 0 ? area : undefined;
  }
  const drawn = resolveMeasuredArea(forest, store, featureId);
  if (drawn.kind === 'world') return drawn.area.length === 0 ? undefined : worldAreaKm2(drawn.area, geoParams);
  if (drawn.kind === 'failed' || isMultiPolygonEmpty(drawn.area)) {
    // No area to show: either unresolvable (missing vertex / child / rejected union)
    // OR resolved to an EMPTY multipolygon — a CHILDLESS aggregate (or one whose only
    // children are point / line, filtered out above) resolves to status 'ok' + empty
    // (resolveMeasuredArea → planar EMPTY_MULTI_POLYGON). Both must yield `undefined` so the
    // panel shows NO 面積 row rather than a fabricated '0.00 km²' — restoring parity with
    // the map (which draws nothing for such a feature) and honouring the honest-stub
    // contract (bughunt review 集約穴 / 教訓 5.7 / 5.26: no fabricated value).
    return undefined;
  }
  return multiPolygonAreaKm2(drawn.area, geoParams);
}

/** 線情報の長さ（km）。 */
export function featureLengthKmAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
  geoParams: GeoParams,
): number | undefined {
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Line) return undefined;
  const store = verticesAt(root, time);
  const points: WorldCoordinate[] = [];
  for (const id of feature.vertexIds) {
    const v = getVertex(store, id);
    if (v === undefined) return undefined;
    points.push(v.coordinate);
  }
  if (!isDrawableLineVertexCount(points.length)) return undefined;
  return lineLengthKm(points, geoParams);
}

/** 面の輪郭の種類（FR-07）。下位領域を持つ面は、地図に出るのが下位領域の形なので出さない。 */
export function featureOutlineAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
  calendar: Calendar,
): OutlineState | undefined {
  // 自分の歴史の錨だけを引く。ほとんどの面はここで終わるので、その年の全部の地物は集めない。
  const series = root.histories.find((h) => h.featureId === featureId)?.series;
  const governing = series && resolveAt(series, time, calendar);
  if (governing?.kind !== 'present') return undefined;
  const { features, vertices } = governing.entry.anchor.snapshot;
  const feature = features.find((f) => f.id === featureId);
  if (feature?.kind === FEATURE_KIND.Aggregate) {
    // 直轄領だけの国の輪郭は、直轄領の記録にある。
    const owner = shapeOwnerAt(root.histories, featureId, time, calendar);
    return owner === featureId ? undefined : featureOutlineAt(root, time, owner, calendar);
  }
  if (feature?.kind !== FEATURE_KIND.Leaf) return undefined;
  const outline = outlineStateOf(feature.shape, (id) => getVertex(vertices, id)?.coordinate);
  if (outline === null || directChildIds(buildForest(featuresAt(root, time)), featureId).length > 0) return undefined;
  return outline;
}

/** 詳細パネルに出す、記録から計算した値（FR-99）。 */
export interface DetailValues {
  readonly lifetimeLabel: string | undefined;
  readonly parentName: string | null | undefined;
  readonly areaKm2: number | undefined;
  readonly lengthKm: number | undefined;
  readonly outline: OutlineState | undefined;
  readonly originLines: readonly string[];
}

/** {@link createDetailValuesReader} が読む、いまの記録・年・地球の大きさの設定。 */
export interface DetailValuesSource {
  readonly domain: DomainProject;
  readonly currentTime: TimePoint;
  readonly projectSettings: { readonly equatorLengthKm: number; readonly flattening: number };
}

/**
 * 詳細パネルの値を、いまの記録と年から引く関数を作る。パネルは描くたびに引くので、記録・年・設定が
 * 同じ間は前の答えを返す（下位領域の多い面の面積は、毎回計算すると重い）。
 */
export function createDetailValuesReader(
  read: () => DetailValuesSource,
  calendar: Calendar,
): (featureId: FeatureId) => DetailValues {
  let from: DetailValuesSource | null = null;
  const answers = new Map<FeatureId, DetailValues>();
  return (featureId) => {
    const { domain: root, currentTime: time, projectSettings } = read();
    if (from?.domain !== root || from.currentTime !== time || from.projectSettings !== projectSettings) {
      from = { domain: root, currentTime: time, projectSettings };
      answers.clear();
    }
    const known = answers.get(featureId);
    if (known !== undefined) return known;
    const geoParams = createGeoParams(projectSettings.equatorLengthKm, projectSettings.flattening);
    const feature = featureByIdAt(root, time, featureId);
    const values: DetailValues = {
      lifetimeLabel: detailLifetimeLabel(root, featureId, calendar),
      parentName: feature && parentNameOf(feature, (id) => featureByIdAt(root, time, id) ?? null),
      areaKm2: featureAreaKm2At(root, time, featureId, geoParams),
      lengthKm: featureLengthKmAt(root, time, featureId, geoParams),
      outline: featureOutlineAt(root, time, featureId, calendar),
      originLines: originEventsOf(root, featureId, calendar).map(originText),
    };
    answers.set(featureId, values);
    return values;
  };
}
