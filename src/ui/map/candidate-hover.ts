// UI 層（地図）: 頂点の候補一覧の行と地図上の頂点を結びつける処理である（増分 8A の手直し・設計適合
// 2-3）。
//
// 一覧の行には「頂点 #31797（61.49°S 3.64°W）」と距離しか表示されないため、
// 頂点が密集している場所では地図上のどの点が該当する行なのか分からない。
// 距離の近い順の先頭を選ぶと、ドラッグで最寄りの頂点をつかむのと同じ結果になる。
// そのため、行にカーソルが乗っている間またはフォーカスがある間、その頂点を地図上でリングによって
// 囲む。
//
// - リングは画面上で一定の大きさにする（FR-17）。正距円筒図法では、経緯度の円は画面上でも円になる。
// - 描画には線の描画要素（`line`）だけを使う。頂点ハンドル（`handle` の `vertex`）にすると、
//   頂点ハンドルの数を数える観測（`getVertexHandlePositions`）で 1 つ多く数えられてしまう。
// - canvas に描画するため DOM 要素ではなく、K-2 の台帳の対象外である。
//   矩形選択の枠と同じ扱いになる。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { Camera, DrawPrimitive, Viewport } from '../../render';

/** リングの描画スタイル。 */
export const CANDIDATE_HOVER_STYLE = {
  stroke: '#e65100',
  widthPx: 2,
  radiusPx: 11,
  segments: 24,
} as const;

/** リングの描画要素を返す。行にカーソルが乗っていない場合は空配列を返す。 */
export function candidateHoverPrimitives(
  hover: WorldCoordinate | null | undefined,
  view: { readonly camera: Camera; readonly viewport: Viewport },
): DrawPrimitive[] {
  if (hover === null || hover === undefined) return [];
  const zoom = view.camera.zoom;
  if (!Number.isFinite(zoom) || zoom <= 0) return [];
  const r = CANDIDATE_HOVER_STYLE.radiusPx / zoom; // 度
  const n = CANDIDATE_HOVER_STYLE.segments;
  const points: { lon: number; lat: number }[] = [];
  for (let i = 0; i <= n; i += 1) {
    const t = (2 * Math.PI * i) / n;
    points.push({ lon: hover.lon + r * Math.cos(t), lat: hover.lat + r * Math.sin(t) });
  }
  return [
    {
      kind: 'line',
      points,
      widthPx: CANDIDATE_HOVER_STYLE.widthPx,
      stroke: CANDIDATE_HOVER_STYLE.stroke,
    },
  ];
}

/** 編集ハンドル層の getter をラップし、最前面にリングを追加する。 */
export function withCandidateHoverLayer(
  hover: () => WorldCoordinate | null | undefined,
  inner: (view: {
    readonly camera: Camera;
    readonly viewport: Viewport;
  }) => readonly DrawPrimitive[],
): (view: { readonly camera: Camera; readonly viewport: Viewport }) => readonly DrawPrimitive[] {
  return (view) => {
    const base = inner(view);
    const extra = candidateHoverPrimitives(hover(), view);
    return extra.length === 0 ? base : [...base, ...extra];
  };
}
