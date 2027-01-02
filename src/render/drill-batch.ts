// 穴あけの範囲を描いている途中の、仮の線と印を描画要素の一覧にする。作りは `ring-edit-batch.ts` の
// `buildRingEditPrimitives` と同じ。

import type { WorldCoordinate } from '../domain/coordinate';

import { DEFAULT_ADD_STYLE, snapRingPrimitive, type SnapRingStyle } from './add-batch';
import { draftOutline } from './draft-outline';
import {
  closingPrimitives,
  markerPrimitives,
  placedEdgePrimitives,
  previewPrimitives,
  type DraftShapeStyle,
} from './draft-primitives';
import type { DrawPrimitive } from './map-renderer';

// 仮の線と印の見た目。確定した地物と見分けがつく色にする。大きさは画面上の px。

export interface DrillStyle extends SnapRingStyle, DraftShapeStyle {
  /** 領域の強調色（辺と配置済みマーカー）。 */
  readonly regionStroke: string;
}

/** 穴あけの仮表示の既定スタイル。プロジェクトテーマなどで上書きできる。 */
export const DEFAULT_DRILL_STYLE: DrillStyle = {
  regionStroke: '#c62828',
  previewMarkerFill: '#ffb300',
  edgeWidthPx: 2,
  previewWidthPx: 1.5,
  closingWidthPx: 1.5,
  markerRadiusPx: 5,
  // 吸着の予告（琥珀の輪）は、地物の追加と同じ見た目にする。
  snapRingStroke: DEFAULT_ADD_STYLE.snapRingStroke,
  snapRingRadiusPx: DEFAULT_ADD_STYLE.snapRingRadiusPx,
  snapRingWidthPx: DEFAULT_ADD_STYLE.snapRingWidthPx,
};

/** 描画対象となる作成中の穴あけ領域（領域の頂点配列とホバー時のプレビュー点）。 */
export interface DrillDraft {
  readonly region: readonly WorldCoordinate[];
  readonly preview: WorldCoordinate | null;
  /** クリックすると吸着する既存の頂点の位置。無ければプレビューを描かない。 */
  readonly previewSnap?: WorldCoordinate | null;
}

/** 描画要素を、奥から手前の順に作る。範囲が空なら、吸着のプレビューだけを描く（プレビューも無ければ空）。 */
export function buildDrillPrimitives(
  draft: DrillDraft,
  style: DrillStyle = DEFAULT_DRILL_STYLE,
): DrawPrimitive[] {
  const snapped = draft.previewSnap ?? null;
  const snapRing = snapped === null ? [] : [snapRingPrimitive(snapped, style)];
  if (draft.region.length === 0) return snapRing;
  const outline = draftOutline(draft.region, draft.preview);
  return [
    ...placedEdgePrimitives(outline, style, style.regionStroke),
    ...closingPrimitives(outline, draft.region.length >= 3, style, style.regionStroke),
    ...previewPrimitives(outline, style, style.regionStroke),
    ...markerPrimitives(outline, style, style.regionStroke),
    ...snapRing,
  ];
}
