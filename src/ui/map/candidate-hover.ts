// 頂点の候補一覧で、行に乗せている間、その頂点を地図の上で囲む。
//
// - 囲みは画面で一定の大きさにする（FR-17）。正距円筒図法なので、経緯度の円は画面でも円になる。
// - 頂点ハンドルでなく線で描く。ハンドルにすると、頂点の印を数える検査で 1 つ多くなる。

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
