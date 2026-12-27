// 作図中の輪を描く部品。面・穴・飛び地の追加と、穴あけの範囲が使う。線の場所は `draft-outline.ts` が決める。
//
// サイズは画面座標で固定の px 値で受け取り（FR-17）、座標変換と日付変更線をまたぐ複製（FR-07）は U17 が行う。

import type { WorldCoordinate } from '../domain/coordinate';

import type { DraftOutline } from './draft-outline';
import type { DrawPrimitive } from './map-renderer';
import type { WorldPoint } from './vtransform';

/** 作図中の輪の、色を除く見た目。色は道具ごとに違うので、部品の引数で渡す。 */
export interface DraftShapeStyle {
  /** カーソルに追従するプレビューマーカーの塗り色（現在のホバー位置）。 */
  readonly previewMarkerFill: string;
  readonly edgeWidthPx: number;
  readonly previewWidthPx: number;
  readonly closingWidthPx: number;
  readonly markerRadiusPx: number;
}

export function toWorldPoint(c: WorldCoordinate): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/** 配置済みの全頂点のマーカー。 */
export function markerPrimitives({ corners }: DraftOutline, style: DraftShapeStyle, fill: string): DrawPrimitive[] {
  return corners.map((c) => ({
    kind: 'point',
    at: toWorldPoint(c),
    radiusPx: style.markerRadiusPx,
    fill,
  }));
}

/** 配置済みの頂点を順に結ぶ折れ線（頂点が 2 点以上のとき）。 */
export function placedEdgePrimitives({ placed }: DraftOutline, style: DraftShapeStyle, stroke: string): DrawPrimitive[] {
  if (placed.length < 2) return [];
  return [{ kind: 'line', points: placed.map(toWorldPoint), widthPx: style.edgeWidthPx, stroke }];
}

/**
 * 最後に配置した頂点から現在のプレビュー点までを結ぶカーソル追従のプレビュー辺と、
 * プレビューマーカー。プレビュー辺は、配置済みの頂点が 1 点以上あり、
 * かつプレビュー点があるときだけ描く（教訓 5.18: 配置済みだが未ホバーのときは辺を描かない）。
 */
export function previewPrimitives({ cursor }: DraftOutline, style: DraftShapeStyle, stroke: string): DrawPrimitive[] {
  const at = cursor.at(-1);
  if (at === undefined) return [];
  const out: DrawPrimitive[] = [];
  if (cursor.length > 1) {
    out.push({ kind: 'line', points: cursor.map(toWorldPoint), widthPx: style.previewWidthPx, stroke });
  }
  out.push({
    kind: 'point',
    at: toWorldPoint(at),
    radiusPx: style.markerRadiusPx,
    fill: style.previewMarkerFill,
  });
  return out;
}

/**
 * 最後に配置した頂点から最初の頂点へ戻る半透明のクロージング線（仕様 §クロージング線半透明）。
 * 1〜2 点でつぶれたループを作らないよう、輪を閉じられるとき（`closable`）だけ描く（教訓 5.18）。
 * 色は辺の色（16 進 6 桁）にアルファ値 66（約 0.4）を付け、未完成の輪だと一目で分かるようにする。
 */
export function closingPrimitives(
  { closing }: DraftOutline,
  closable: boolean,
  style: DraftShapeStyle,
  stroke: string,
): DrawPrimitive[] {
  if (!closable || closing.length < 2) return [];
  return [{ kind: 'line', points: closing.map(toWorldPoint), widthPx: style.closingWidthPx, stroke: `${stroke}66` }];
}
