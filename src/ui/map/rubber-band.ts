// 矩形選択の枠（FR-80）。`SelectionPort` を包み、何も無い所から始めたドラッグの間だけ、
// 始点と今の点を覚える。
//
// - 枠は経緯度の矩形。正距円筒図法なので画面でも矩形になり、選ぶ範囲（`verticesInRectangle`）と
//   一致する。
// - 出すのは、ドラッグのしきい値を超えてから。
// - 解放・取り消し・ツールの切り替えのどれでも消す。

import { HIT_KIND, type HitResult } from '../../domain/selection';
import {
  screenToWorld,
  type Camera,
  type DrawPrimitive,
  type ScreenPoint,
  type Viewport,
} from '../../render';

import { exceedsDragThreshold } from './dispatch';
import type { PointerModifiers, SelectionPort } from './ports';

/** ドラッグ中の矩形（地図の入力層の左上からの画面座標）。 */
export interface RubberBand {
  readonly from: ScreenPoint;
  readonly to: ScreenPoint;
}

/** 枠の見た目。線は画面上で一定の太さ（FR-17）。 */
export const RUBBER_BAND_STYLE = {
  stroke: '#1565c0',
  widthPx: 1.5,
  dashPx: [5, 3] as readonly number[],
  fill: 'rgba(21, 101, 192, 0.08)',
} as const;

/** `SelectionPort` を包む。`onChange(null)` は枠を消すこと。元の動きは変えない。 */
export function withRubberBand(
  port: SelectionPort,
  onChange: (band: RubberBand | null) => void,
): SelectionPort {
  let origin: ScreenPoint | null = null;
  let shown = false;
  const clear = (): void => {
    origin = null;
    if (!shown) return;
    shown = false;
    onChange(null);
  };
  return {
    start(hit: HitResult, point: ScreenPoint, modifiers: PointerModifiers): void {
      clear();
      // 頂点・地物・辺から始めたドラッグは編集の操作なので、枠を出さない。
      if (hit.kind === HIT_KIND.Empty) origin = point;
      port.start(hit, point, modifiers);
    },
    move(point: ScreenPoint): void {
      port.move(point);
      if (origin === null) return;
      if (!shown && !exceedsDragThreshold(origin.x, origin.y, point.x, point.y)) return;
      shown = true;
      onChange({ from: origin, to: point });
    },
    end(point: ScreenPoint, wasDrag: boolean): void {
      clear();
      port.end(point, wasDrag);
    },
    cancel(): void {
      clear();
      port.cancel();
    },
  };
}

/** 編集ハンドルの層のいちばん上に枠を足す。 */
export function withRubberBandLayer(
  band: () => RubberBand | null | undefined,
  inner: (view: {
    readonly camera: Camera;
    readonly viewport: Viewport;
  }) => readonly DrawPrimitive[],
): (view: { readonly camera: Camera; readonly viewport: Viewport }) => readonly DrawPrimitive[] {
  return (view) => {
    const base = inner(view);
    const extra = rubberBandPrimitives(band(), view);
    return extra.length === 0 ? base : [...base, ...extra];
  };
}

/** 枠の描画要素（薄い塗りと破線）。`band` が無ければ空。 */
export function rubberBandPrimitives(
  band: RubberBand | null | undefined,
  view: { readonly camera: Camera; readonly viewport: Viewport },
): DrawPrimitive[] {
  if (band === null || band === undefined) return [];
  const a = screenToWorld(band.from, view.camera, view.viewport);
  const b = screenToWorld(band.to, view.camera, view.viewport);
  const ring = [
    { lon: a.lon, lat: a.lat },
    { lon: b.lon, lat: a.lat },
    { lon: b.lon, lat: b.lat },
    { lon: a.lon, lat: b.lat },
  ];
  return [
    { kind: 'polygon', ring, fill: RUBBER_BAND_STYLE.fill },
    {
      kind: 'line',
      points: [...ring, ring[0]!],
      widthPx: RUBBER_BAND_STYLE.widthPx,
      stroke: RUBBER_BAND_STYLE.stroke,
      dashPx: RUBBER_BAND_STYLE.dashPx,
    },
  ];
}
