// 穴・飛び地を追加している途中の描画要素を作る。作りは {@link buildAddPrimitives} と同じで、入力が
// {@link RingAddDraft} になる。穴と飛び地で、線の色を変える。

import { samePointAcrossSeam } from '../domain/geo/seam';
import {
  RING_ADD_MODE,
  canConfirm,
  drawnToward,
  readRingCircling,
  type DraftEdge,
  type RingAddDraft,
  type RingAddMode,
} from '../domain/ring-edit/index';
import { isReadableRing, type CirclingRing } from '../domain/world-ring/world-ring';

import {
  circlingCoastPrimitive,
  circlingFillPrimitive,
  DEFAULT_ADD_STYLE,
  snapRingPrimitive,
  type SnapRingStyle,
} from './add-batch';
import { draftOutline } from './draft-outline';
import {
  closingPrimitives,
  markerPrimitives,
  placedEdgePrimitives,
  previewPrimitives,
  type DraftShapeStyle,
} from './draft-primitives';
import { toWorldPoint } from './vtransform';
import type { DrawPrimitive } from './map-renderer';

// 穴・飛び地を追加している途中の色と大きさ。確定した地物と見分けがつく色にする。大きさは画面上の
// px。

export interface RingEditStyle extends SnapRingStyle, DraftShapeStyle {
  /** 穴モードの強調色。辺と配置済みマーカーに使う。 */
  readonly holeStroke: string;
  /** 飛び地モードの強調色。辺と配置済みマーカーに使う。 */
  readonly enclaveStroke: string;
}

/** リング編集の仮表示に使う既定のスタイル。プロジェクトのテーマなどで上書きできる。 */
export const DEFAULT_RING_EDIT_STYLE: RingEditStyle = {
  holeStroke: '#6a1b9a',
  enclaveStroke: '#00838f',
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

/** 線の色。穴か飛び地かは最初のクリックで決まるので、その前は飛び地の色にする。 */
function accentStroke(mode: RingAddMode | null, style: RingEditStyle): string {
  return mode === RING_ADD_MODE.Hole ? style.holeStroke : style.enclaveStroke;
}

/** 穴・飛び地の制約に反している線。面の追加の、確定できない長い線と同じ赤で描く。 */
function breakPrimitives(edges: readonly DraftEdge[]): DrawPrimitive[] {
  return edges.map((edge) => ({
    kind: 'line',
    points: edge.map(toWorldPoint),
    widthPx: DEFAULT_ADD_STYLE.longEdgeWidthPx,
    stroke: DEFAULT_ADD_STYLE.longEdgeStroke,
  }));
}

/** 作成中の輪が世界を一周する輪郭なら、その輪。一周しないか、まだ描けない並びなら null。 */
function drawableCircling(draft: RingAddDraft): CirclingRing | null {
  const ring = readRingCircling(draft)?.ring;
  return ring !== undefined && isReadableRing(ring) ? ring : null;
}

/**
 * 世界を一周する輪郭の、1 周の破線。飛び地では、土地になる側も薄く塗る。穴の側は、穴を入れる輪と
 * 同じに決まるので塗らない。
 */
function circlingPrimitives(ring: CirclingRing, draft: RingAddDraft, style: RingEditStyle): DrawPrimitive[] {
  const edgeStroke = accentStroke(draft.mode, style);
  return [
    ...(draft.mode === RING_ADD_MODE.Enclave ? [circlingFillPrimitive(ring, `${edgeStroke}29`)] : []),
    circlingCoastPrimitive(ring, {
      edgeStroke,
      edgeWidthPx: style.edgeWidthPx,
      closingDashPx: DEFAULT_ADD_STYLE.closingDashPx,
    }),
  ];
}

/** 吸着の予告。世界を一周した輪の最初の点へ戻ったときも、そこを押すと輪が閉じることを同じ輪で示す。 */
function snapRingPrimitives(draft: RingAddDraft, circled: boolean, style: RingEditStyle): DrawPrimitive[] {
  if (draft.previewSnap !== null) return [snapRingPrimitive(draft.previewSnap.coordinate, style)];
  const [first] = draft.vertices;
  return circled && draft.preview !== null && first !== undefined && samePointAcrossSeam(draft.preview, first)
    ? [snapRingPrimitive(draft.preview, style)]
    : [];
}

/**
 * 追加の途中の描画要素を、奥から手前の順に作る。追加していなければ空。
 *
 * `broken` は、穴・飛び地の制約に反している線（`ringDraftBreak`）で、辺の上に赤で重ねる。
 * 世界を一周する輪郭では、置いた辺と閉じる辺の代わりに 1 周の破線を描く。
 */
export function buildRingEditPrimitives(
  drawn: RingAddDraft | null,
  style: RingEditStyle = DEFAULT_RING_EDIT_STYLE,
  broken: readonly DraftEdge[] = [],
): DrawPrimitive[] {
  if (drawn === null) return [];
  // 最初の点を押した所の角は、カーソルの点を置いた後の形で決める。
  const draft = drawnToward(drawn, drawn.preview);
  const accent = accentStroke(draft.mode, style);
  const circling = drawableCircling(draft);
  const outline = draftOutline(draft.vertices, draft.preview);
  return [
    ...(circling === null
      ? [
          ...placedEdgePrimitives(outline, style, accent),
          ...closingPrimitives(outline, canConfirm(draft), style, accent),
        ]
      : circlingPrimitives(circling, draft, style)),
    ...breakPrimitives(broken),
    ...previewPrimitives(outline, style, accent),
    ...markerPrimitives(outline, style, accent),
    // 吸着の予告は最前面に描き、配置される場所を隠さないようにする（地物の追加と同じ）。
    ...snapRingPrimitives(draft, circling !== null, style),
  ];
}
