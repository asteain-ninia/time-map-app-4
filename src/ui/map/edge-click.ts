// 辺の中点の印を、動かさずに押して離したときに頂点を足す。
//
// 足す位置は、押した位置でなく辺の正確な中点（印と同じ `computeHandles` の `midpoint`）。
// 押した位置に足すと、掴める範囲のずれの分だけ辺が折れる。確定はドラッグで足すときと同じ経路を
// 通る。

import { computeHandles } from '../../domain/editing/handles';
import { EDIT_TOOL, type DragSession } from '../../domain/editing/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { shortestLonDeltaDeg } from '../../domain/geo/longitude';

import type { DisplayResolution } from './display-resolution-cache';

/** 頂点を足す操作（EdgeAdd）の辺の中点。それ以外の操作か、辺がもう無ければ undefined。 */
export function edgeAddMidpoint(
  resolution: DisplayResolution,
  session: DragSession,
): WorldCoordinate | undefined {
  const target = session.target;
  if (target.tool !== EDIT_TOOL.EdgeAdd) return undefined;
  const feature =
    resolution.areaFeaturesById.get(target.featureId) ??
    resolution.features.find((f) => f.id === target.featureId);
  if (feature === undefined) return undefined;
  const edge = computeHandles(feature, resolution.vertices).edges.find(
    (e) =>
      e.startVertexId === target.startVertexId &&
      e.endVertexId === target.endVertexId &&
      (target.ringId === undefined || e.ringId === target.ringId),
  );
  if (edge === undefined) return undefined;
  // 押した位置と同じ周回の経度で返す。中点は [-180, 180) の値なので、そのままだと、日付変更線の
  // 近くや ±360° の複製の上で押したときに半周以上の移動と見なされ、確定が拒否される。
  const mid = edge.midpoint;
  return { lon: session.start.lon + shortestLonDeltaDeg(session.start.lon, mid.lon), lat: mid.lat };
}
