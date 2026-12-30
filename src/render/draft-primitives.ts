// 作図中の輪を描画する部品。面・穴・飛び地の追加と、穴あけの範囲の作図で使う。線を描く位置は
// `draft-outline.ts` が決める。大きさは画面上の px。

import type { DraftOutline } from './draft-outline';
import type { DrawPrimitive } from './map-renderer';
import { toWorldPoint } from './vtransform';

/** 作図中の輪の、色を除く見た目。色は道具ごとに違うので、部品の引数で渡す。 */
export interface DraftShapeStyle {
  /** カーソルに追従するプレビューマーカーの塗り色（現在のホバー位置）。 */
  readonly previewMarkerFill: string;
  readonly edgeWidthPx: number;
  readonly previewWidthPx: number;
  readonly closingWidthPx: number;
  readonly markerRadiusPx: number;
}

/** 配置済みの全頂点のマーカー。 */
export function markerPrimitives({ corners }: Pick<DraftOutline, 'corners'>, style: DraftShapeStyle, fill: string): DrawPrimitive[] {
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
 * 最後に置いた頂点からカーソルへの辺と、カーソルの位置の印。どちらかの点が無ければ、
 * 辺は描かない。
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
 * 最後に置いた頂点から最初の頂点へ戻る辺。輪を閉じられるとき（`closable`）だけ描く。色は、
 * 辺の色（16 進 6 桁）に透明度 66（約 0.4）を付けて、まだ閉じていないことを示す。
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
