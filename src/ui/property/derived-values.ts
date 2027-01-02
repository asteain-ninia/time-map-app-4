// 記録から計算する値（面積・長さ・輪郭の種類・上位領域の名前）。右サイドバーと詳細パネルが使う。
// 求められなければ `undefined` を返し、画面では行を出さない。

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

/** 画面に表示する名前。名前がない場合は、内部の id ではなく「名前のない地物」とする。 */
export function shownFeatureName(feature: Feature): string {
  return visibleFeatureName(feature) ?? PROPERTY_STRINGS.unnamedFeature;
}

/**
 * 上位領域の名前。最上位の地物や上位領域を取得できないときは `null`。点情報と線情報は `undefined`。
 */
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
  // その時点の地物の一覧は 1 度だけ求め、種類の判定と面積の計算の両方に使う。
  const effective = featuresAt(root, time);
  const feature = effective.find((f) => f.id === featureId);
  if (
    feature === undefined ||
    (feature.kind !== FEATURE_KIND.Leaf && feature.kind !== FEATURE_KIND.Aggregate)
  ) {
    return undefined;
  }
  // 面だけで階層を作る。集約地物の形は、地図と同じ処理で下位領域から求める。表示のためだけに
  // 継ぎ目をつなぐ処理は通さない。
  const areaFeatures = effective.filter(
    (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
  );
  const forest = buildForest(areaFeatures);
  const store = verticesAt(root, time);
  // 世界を一周する輪を持つ面は平らな多角形にできないので、記録された輪の種類ごとに測る。
  if (feature.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape) && directChildIds(forest, featureId).length === 0) {
    const area = shapeAreaKm2(feature.shape, (id) => getVertex(store, id)?.coordinate, geoParams);
    return area > 0 ? area : undefined;
  }
  const drawn = resolveMeasuredArea(forest, store, featureId);
  if (drawn.kind === 'world') return drawn.area.length === 0 ? undefined : worldAreaKm2(drawn.area, geoParams);
  if (drawn.kind === 'failed' || isMultiPolygonEmpty(drawn.area)) {
    // 形を求められないか、面の下位領域が無い集約地物。「0.00 km²」と出さず、行を出さない。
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

/** 輪郭の種類。下位領域を持つ面では、地図に出るのが下位領域の形なので、返さない。 */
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

/** 詳細パネルに出す、記録から計算した値。 */
export interface DetailValues {
  readonly lifetimeLabel: string | undefined;
  readonly parentName: string | null | undefined;
  readonly areaKm2: number | undefined;
  readonly lengthKm: number | undefined;
  readonly outline: OutlineState | undefined;
  readonly originLines: readonly string[];
}

/** {@link createDetailValuesReader} が読む、いまの記録・年・地球の大きさ。 */
export interface DetailValuesSource {
  readonly domain: DomainProject;
  readonly currentTime: TimePoint;
  readonly projectSettings: { readonly equatorLengthKm: number; readonly flattening: number };
}

/**
 * 詳細パネルの値を引く関数を作る。記録・年・設定が同じ間は、前回の結果を返す。下位領域の多い面の
 * 面積は、描画するたびに計算すると重い。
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
