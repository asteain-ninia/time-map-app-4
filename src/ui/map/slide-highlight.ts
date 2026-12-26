// UI 層（地図）: 頂点をドラッグしている間、動きを止めている境界の辺を強調表示する（FR-28）。
//
// 他の面情報の内部へは頂点を動かせず、頂点は境界の辺に沿って動く。どの辺に止められているかを
// 地図の上で示す。強調する辺は、ドラッグ中の頂点が今いる位置で触れている辺だけにする
// （途中で触れて離れた辺は残さない）。

import type { WorldCoordinate } from '../../domain/coordinate';
import type { DragSession, SlideBoundary } from '../../domain/editing';
import type { Camera, DrawPrimitive, Viewport } from '../../render';

/** 強調する線の見た目。太さは画面上で一定にする（FR-17）。 */
export const SLIDE_HIGHLIGHT_STYLE = { stroke: '#d32f2f', widthPx: 4 } as const;

/**
 * 頂点が辺に触れていると見なす距離（度）。止まる位置は座標の目盛り（1e-7 度）へ丸められ、
 * 斜めの辺では内部へ入らないように数目盛り戻るため、目盛りより広く取る。
 */
const TOUCH_TOLERANCE_DEG = 1e-5;

/** 点から辺までの距離（度）。経度の周は点に近いほうへ合わせる。 */
function distanceToEdge(point: WorldCoordinate, edge: SlideBoundary): number {
  const turns = Math.round((point.lon - (edge.a.lon + edge.b.lon) / 2) / 360) * 360;
  const px = point.lon - turns - edge.a.lon;
  const py = point.lat - edge.a.lat;
  const dx = edge.b.lon - edge.a.lon;
  const dy = edge.b.lat - edge.a.lat;
  const squared = dx * dx + dy * dy;
  const t = squared === 0 ? 0 : Math.min(1, Math.max(0, (px * dx + py * dy) / squared));
  return Math.hypot(px - t * dx, py - t * dy);
}

/** 動いている頂点のどれかが触れている境界の辺だけを、重複を除いて返す。 */
export function touchedBoundaries(
  boundaries: readonly SlideBoundary[],
  moving: readonly WorldCoordinate[],
): readonly SlideBoundary[] {
  const seen = new Set<string>();
  return boundaries.filter((edge) => {
    const key = `${edge.featureId}\n${edge.edgeKey}`;
    if (seen.has(key) || !moving.some((point) => distanceToEdge(point, edge) <= TOUCH_TOLERANCE_DEG)) return false;
    seen.add(key);
    return true;
  });
}

type HandleLayer = (view: { readonly camera: Camera; readonly viewport: Viewport }) => readonly DrawPrimitive[];

/** 編集ハンドルの層に、触れている境界の辺の線を追加する。 */
export function withSlideHighlightLayer(
  session: () => DragSession | null | undefined,
  inner: HandleLayer,
): HandleLayer {
  return (view) => {
    const base = inner(view);
    const edges = session()?.slide.boundaries ?? [];
    if (edges.length === 0) return base;
    return [
      ...edges.map((edge): DrawPrimitive => ({
        kind: 'line',
        points: [edge.a, edge.b],
        widthPx: SLIDE_HIGHLIGHT_STYLE.widthPx,
        stroke: SLIDE_HIGHLIGHT_STYLE.stroke,
      })),
      ...base,
    ];
  };
}
