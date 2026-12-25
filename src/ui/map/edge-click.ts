// UI 層（地図）: 辺の中点をクリックした場合にも頂点を追加する（増分 8A の項目 4 / 現状分析 N-06）。
//
// 従来の動作では、辺の中点の印（FR-87）はドラッグしないと頂点が増えなかった。
// 押してそのまま離すと、編集ドラッグの受け口がクリックを編集対象外として破棄していた
// （`edit-session-adapter` の `release(…, wasDrag=false)`）。
// 中点の印は小さく、利用者は押すだけで頂点が増えると期待するのが自然であるため、
// 押して何も起きない状態は改善が必要である。
//
// 変更後の仕様では、中点の印を押して動かさずに離すと、その辺の正確な中点に頂点を 1 つ追加する。
// 直線の真ん中に点が増えるだけなので、形状は変わらない。
// 確定処理はドラッグで追加するときと同じ経路（`confirmRelease` → 元に戻す操作の 1 単位）を
// 通るため、Ctrl+Z を 1 回押すだけで戻る。
//
// 中点の座標は、描画している印と同じ `computeHandles` の `midpoint` から取得する。
// `handles.ts` の日付変更線を考慮した中点を使うため、経度 ±180° をまたぐ辺でも描画位置と追加位置が
// 一致する。押した位置の座標は使わない。掴める距離の範囲内でずれた位置に追加すると、
// 辺が折れて形状が変わってしまう。

import { computeHandles } from '../../domain/editing/handles';
import { EDIT_TOOL, type DragSession } from '../../domain/editing/index';
import type { WorldCoordinate } from '../../domain/coordinate';
import { shortestLonDeltaDeg } from '../../domain/geo/longitude';

import type { DisplayResolution } from './display-resolution-cache';

/**
 * 辺に頂点を追加する操作（EdgeAdd）の対象辺の中点を返す。
 * 対象が EdgeAdd でない場合や、地物・辺がすでに存在しない場合は、何も追加せず undefined を返す（片
 * 落とし禁止、教訓 5.18）。
 */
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
  // 押した位置と同じ周回（±360°）の経度で返す（増分 8A の修正）。
  // 中点は範囲 [-180, 180) に収めた値であるため、経度 180° の付近や ±360° の複製の上で押すと、
  // 押した位置（連続した経度）との差が 360° 近くになる。その結果、確定時の検査が半周以上の移動
  // （long-drag）と判定して拒否していた。押した位置から最短の向きで中点へ寄せれば、
  // ドラッグで同じ位置まで運んだ場合と同じ値になる。
  const mid = edge.midpoint;
  return { lon: session.start.lon + shortestLonDeltaDeg(session.start.lon, mid.lon), lat: mid.lat };
}
