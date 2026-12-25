// UI 層（地図）: 矩形選択の枠（増分 8A の項目 4 / 現状分析 N-07 / FR-80）。
//
// このモジュールが解消する問題: 何もない所から左ドラッグすると頂点を矩形で選択できる（FR-80。
// `live-selection-port` がドラッグ終了時に U22 のリデューサーへ渡す）が、ドラッグ中の枠が一切
// 描画されていなかった（描画層自体が存在しなかった）。そのため、どこまで囲んでいるか分からないまま
// 離す必要があった。
//
// 構成: `SelectionPort` をラップし、何もない所の押下から始まったドラッグの間だけ、
// 開始点と現在の点を一時状態に保持する。描画側はそれを読み取り、編集ハンドルの層に枠を追加する。
//
// - 枠は世界座標の矩形として描く。正距円筒図法では経緯度の矩形が画面上の矩形と同じ形になり、
//   U22 の矩形選択（`verticesInRectangle`）が判定に使うのもこの経緯度の矩形である。
//   そのため表示される枠と選択される範囲が一致する（教訓 5.29）。
// - 枠を表示するのは、クリックとドラッグを区別するしきい値を越えてからである（ディスパッチャと同じ
//   1 つの定義。教訓 5.30）。しきい値内の小さな揺れでは、離してもクリック扱いになるため枠を
//   描かない。
// - 解放・取り消し・ツールの切り替え（ディスパッチャが `cancel` を呼ぶ）のいずれでも必ず枠を消す
//   （教訓 5.2）。
// - Canvas 上に描画するため DOM 部品ではなく、K-2 の台帳の対象外である（設計書 §B.5 の注記）。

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

/**
 * `SelectionPort` をラップし、何もない所からのドラッグの間だけ矩形を `onChange` に渡す。
 * `onChange(null)` は枠の消去を表す。元のポートの振る舞いや呼び出し順序は変更しない。
 */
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
      // 矩形になるのは何もない所を押下した場合だけである。頂点・本体・辺の押下からのドラッグは編集
      // ドラッグの担当であり、選択ポートは何も選択しない（`live-selection-port` の規則）。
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

/**
 * 編集ハンドル層のゲッターをラップし、枠を最前面に追加する。
 * 囲んでいる範囲がハンドルに隠れないよう、ハンドルより上に描く。
 * 枠はツールの状態に依存せず、ドラッグ中だけ描画される。
 */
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

/**
 * 世界座標における枠の描画要素（薄い塗りと破線の縁の 2 つ）を返す。`band` が無ければ空配列を返す。
 * 座標変換にはレンダラの逆変換をそのまま使う（当たり判定・矩形選択と同じ 1 つの定義。教訓 5.29）。
 */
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
