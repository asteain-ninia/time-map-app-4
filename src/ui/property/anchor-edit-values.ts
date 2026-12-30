// 「ほかの錨から項目を写す」の表に出す、項目の値の短い言葉と、形の小さな図の材料。純粋。

import { usesAreaStyle } from '../../domain/coloring';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { ANCHOR_EDIT_ITEM, type AnchorEditItem, type AnchorEditRecord } from '../../domain/editing/anchor-edit';
import { FEATURE_KIND, referencedVertexIds } from '../../domain/feature';
import { pointIconOf, pointSizeOf } from '../../domain/point-appearance';
import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';
import type { GeoParams } from '../../domain/geo/geo-params';
import { lineLengthKm, multiPolygonAreaKm2 } from '../../domain/geo/geodesy';
import { alignMultiPolygon } from '../../domain/geo/seam';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { RING_KIND, shapeCirclesWorld, type Shape } from '../../domain/ring';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { shapeAreaKm2 } from '../../domain/world-ring/recorded-shape';
import { boundsOfAreaParts } from '../map/circular-bounds';

import { ANCHOR_EDIT_STRINGS as S } from './anchor-edit-strings';
import { PROPERTY_STRINGS, formatAreaKm2, formatLengthKm } from './messages';

/** 作業メモを表に出す長さ（文字）。 */
const NOTE_EXCERPT_LENGTH = 60;

export interface AnchorEditValueContext {
  readonly histories: readonly FeatureHistory[];
  readonly calendar: Calendar;
  readonly geoParams: GeoParams;
}

function textOr(value: string | undefined): string {
  return value === undefined || value.trim() === '' ? S.none : value;
}

/** 面情報の形の面積（km²）。右サイドバーと同じく、世界を一周する輪は記録された輪の種類ごとに測る（技術方針 §6.27）。 */
function leafAreaKm2(shape: Shape, store: VertexStore, geoParams: GeoParams): number | undefined {
  if (shapeCirclesWorld(shape)) {
    const area = shapeAreaKm2(shape, (id) => getVertex(store, id)?.coordinate, geoParams);
    return area > 0 ? area : undefined;
  }
  const resolved = resolveLeafShape(shape, store);
  return resolved === undefined ? undefined : multiPolygonAreaKm2(resolved, geoParams);
}

function shapeText({ entry, feature }: AnchorEditRecord, geoParams: GeoParams): string {
  const store = entry.anchor.snapshot.vertices;
  const points = referencedVertexIds(feature).flatMap((id) => getVertex(store, id)?.coordinate ?? []);
  const vertexCount = S.vertexCount(points.length);
  if (feature.kind === FEATURE_KIND.Point) {
    const at = points[0];
    return at === undefined ? S.none : S.coordinate(at.lon.toLocaleString('ja-JP'), at.lat.toLocaleString('ja-JP'));
  }
  if (feature.kind === FEATURE_KIND.Line) {
    return [formatLengthKm(lineLengthKm(points, geoParams)), vertexCount].join(S.valueSeparator);
  }
  if (feature.kind !== FEATURE_KIND.Leaf) return S.none;
  const area = leafAreaKm2(feature.shape, store, geoParams);
  const outer = feature.shape.rings.filter((r) => r.kind === RING_KIND.Territory).length;
  const holes = feature.shape.rings.length - outer;
  return [
    ...(area === undefined ? [] : [formatAreaKm2(area)]),
    vertexCount,
    ...(outer > 1 ? [S.enclaveCount(outer - 1)] : []),
    ...(holes > 0 ? [S.holeCount(holes)] : []),
  ].join(S.valueSeparator);
}

/** 項目 `item` の値の短い言葉。上位領域の名前は、その錨の年の名前で言う。 */
export function anchorEditValueText(record: AnchorEditRecord, item: AnchorEditItem, context: AnchorEditValueContext): string {
  const { feature, entry } = record;
  switch (item) {
    case ANCHOR_EDIT_ITEM.Name:
      return textOr(feature.attributes.name);
    case ANCHOR_EDIT_ITEM.KindLabel:
      return textOr(feature.kindLabel);
    case ANCHOR_EDIT_ITEM.ReferenceName:
      return textOr(feature.referenceName);
    case ANCHOR_EDIT_ITEM.DetailDocument: {
      const text = textOr(feature.detailDocument);
      const letters = [...text];
      return letters.length > NOTE_EXCERPT_LENGTH ? letters.slice(0, NOTE_EXCERPT_LENGTH).join('') + S.ellipsis : text;
    }
    case ANCHOR_EDIT_ITEM.Color:
      return [
        ...(usesAreaStyle(feature.kind) ? [feature.color.autoColorEnabled ? S.autoColor : S.manualColor] : []),
        S.opacity(feature.color.fillOpacity.toLocaleString('ja-JP')),
      ].join(S.valueSeparator);
    case ANCHOR_EDIT_ITEM.PointIcon:
      return feature.kind === FEATURE_KIND.Point ? POINT_APPEARANCE_STRINGS.pointIcons[pointIconOf(feature)] : S.none;
    case ANCHOR_EDIT_ITEM.PointSize:
      return feature.kind === FEATURE_KIND.Point ? POINT_APPEARANCE_STRINGS.pointSizes[pointSizeOf(feature)] : S.none;
    case ANCHOR_EDIT_ITEM.Parent:
      return feature.parentId === undefined
        ? S.topLevel
        : (featureDisplayNameIn(context.histories, feature.parentId, entry.start, context.calendar)
          ?? PROPERTY_STRINGS.unknownParentName);
    case ANCHOR_EDIT_ITEM.Shape:
      return shapeText(record, context.geoParams);
  }
}

/** 面情報の形の小さな図。どの錨の図も同じ範囲で描くので、位置と大きさの違いが見える。 */
export interface AnchorShapeFigures {
  readonly viewBox: string;
  /** 渡した並びのままの、SVG の道筋。面の形が無い錨は undefined。 */
  readonly paths: readonly (string | undefined)[];
}

export function anchorShapeFigures(records: readonly (AnchorEditRecord | undefined)[]): AnchorShapeFigures | null {
  let ref: number | undefined;
  const shapes = records.map((record) => {
    if (record?.feature.kind !== FEATURE_KIND.Leaf) return undefined;
    const resolved = resolveLeafShape(record.feature.shape, record.entry.anchor.snapshot.vertices);
    if (resolved === undefined) return undefined;
    // 日付変更線をまたぐ形も切れずに並ぶよう、どの錨も同じ経度を基準に寄せる。
    ref ??= resolved[0]?.[0]?.[0]?.lon;
    return ref === undefined ? undefined : alignMultiPolygon(resolved, ref);
  });
  const boxes = shapes.flatMap((shape) => (shape === undefined ? [] : boundsOfAreaParts(shape)));
  if (boxes.length === 0) return null;
  const minLon = Math.min(...boxes.map((b) => b.minLon));
  const maxLon = Math.max(...boxes.map((b) => b.maxLon));
  const minLat = Math.min(...boxes.map((b) => b.minLat));
  const maxLat = Math.max(...boxes.map((b) => b.maxLat));
  const margin = Math.max(maxLon - minLon, maxLat - minLat, 1e-6) * 0.06;
  return {
    viewBox: [minLon - margin, -maxLat - margin, maxLon - minLon + 2 * margin, maxLat - minLat + 2 * margin].join(' '),
    paths: shapes.map((shape) =>
      shape?.flat().map((ring) => `M${ring.map((c) => `${String(c.lon)},${String(-c.lat)}`).join('L')}Z`).join('')),
  };
}
