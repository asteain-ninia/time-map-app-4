// 地物を追加している途中の仮の線と印を、描画要素の一覧にする。座標の変換・周回の写し・画面上の
// 大きさの固定は、描画器（`canvas2d-renderer.ts`）が行う。

import {
  ADD_TOOL_KIND,
  canCircleWorld,
  canConfirm,
  isClosedTool,
  placedVertex,
  placeVertex,
  readCircling,
  drawnToward,
  writtenVertices,
  type AddSession,
} from '../domain/add/index';
import { longEdgeStartIndexes } from '../domain/geo/long-edge';
import type { WorldCoordinate } from '../domain/coordinate';
import { samePointAcrossSeam } from '../domain/geo/seam';
import { circlingCoast, isReadableRing, oneTurnRings, pointsOf, type CirclingRing, type WorldArea } from '../domain/world-ring/world-ring';

import { draftOutline, type DraftOutline } from './draft-outline';
import { worldShapeOutline } from './feature-layer';
import { markerPrimitives, placedEdgePrimitives, type DraftShapeStyle } from './draft-primitives';
import { toWorldPoint } from './vtransform';
import type { DrawPrimitive } from './map-renderer';

// 仮の線と印の見た目。確定した地物と見分けがつく色にする。大きさは全部、画面上の px。

export interface AddStyle extends DraftShapeStyle {
  /** 仮の辺の線の色。 */
  readonly edgeStroke: string;
  /** 仮表示の頂点マーカーの塗りつぶし色。 */
  readonly markerFill: string;
  /** 閉じる辺（最後の頂点から最初の頂点へ戻る辺）の線の色。 */
  readonly closingStroke: string;
  /** 作図中の面の塗り。線だけでは、閉じたときの形が読み取りにくい。 */
  readonly draftFill: string;
  /** クロージング線の破線パターン（CSS px）。実線で描かれる配置済みの辺と区別するために使う。 */
  readonly closingDashPx: readonly number[];
  /** 吸着の予告の輪の色。押した所ではなく、実際に置かれる所に描く。 */
  readonly snapRingStroke: string;
  readonly snapRingRadiusPx: number;
  readonly snapRingWidthPx: number;
  /** 1 辺で経度 180 度以上を渡る辺の色。確定できない理由が、拒否される前に見えるようにする。 */
  readonly longEdgeStroke: string;
  readonly longEdgeWidthPx: number;
}

/** 仮表示の既定スタイル。プロジェクトのテーマなどで上書きできる。 */
export const DEFAULT_ADD_STYLE: AddStyle = {
  edgeStroke: '#e65100',
  markerFill: '#e65100',
  previewMarkerFill: '#ff9800',
  closingStroke: 'rgba(230, 81, 0, 0.55)',
  edgeWidthPx: 2,
  previewWidthPx: 1.5,
  closingWidthPx: 1.5,
  markerRadiusPx: 5,
  // 確定前の面を薄く塗る。確定後の地物より薄くして、仮表示であることを示す。
  draftFill: 'rgba(230, 81, 0, 0.16)',
  closingDashPx: [6, 4],
  snapRingStroke: '#ffb300',
  snapRingRadiusPx: 9,
  snapRingWidthPx: 2,
  longEdgeStroke: '#d32f2f',
  longEdgeWidthPx: 3,
};

/** 作図中の形が世界を一周する輪郭なら、その輪。一周しないか、まだ描けない並びなら null。 */
function drawableCircling(session: AddSession): CirclingRing | null {
  const ring = readCircling(session)?.ring;
  return ring !== undefined && isReadableRing(ring) ? ring : null;
}

/**
 * 世界を一周する輪郭の海岸線。閉じる辺を含めた 1 周を破線で描く。両端は 360 度離れているので、
 * 周回の複製と続いて見える。
 */
export function circlingCoastPrimitive(
  ring: CirclingRing,
  style: Pick<AddStyle, 'edgeWidthPx' | 'edgeStroke' | 'closingDashPx'>,
): DrawPrimitive {
  return {
    kind: 'line',
    points: circlingCoast(ring, { first: 0, last: 0 }).map(toWorldPoint),
    widthPx: style.edgeWidthPx,
    stroke: style.edgeStroke,
    dashPx: style.closingDashPx,
  };
}

/** 世界を一周する輪郭の、内側になる極の側の塗り。 */
export function circlingFillPrimitive(ring: CirclingRing, fill: string): DrawPrimitive {
  const area = [{ outer: ring, holes: [] }];
  return { kind: 'shape', pieces: oneTurnRings(area), world: worldShapeOutline(area), fill };
}

/** 最後に置いた頂点からカーソルへの辺と、カーソルの位置の印。点には辺が無いので描かない。 */
function previewPrimitives(session: AddSession, { cursor }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool === ADD_TOOL_KIND.Point) return [];
  const at = cursor.at(-1);
  if (at === undefined) return [];
  const out: DrawPrimitive[] = [];
  if (cursor.length > 1) {
    // 頂点を置く前から赤くする。置いてから赤くすると、戻る手間がかかる。判定は、確定のときの検査と
    // 同じもの。
    const tooLong = longEdgeStartIndexes(cursor, false).length > 0;
    out.push({
      kind: 'line',
      points: cursor.map(toWorldPoint),
      widthPx: tooLong ? style.longEdgeWidthPx : style.previewWidthPx,
      stroke: tooLong ? style.longEdgeStroke : style.edgeStroke,
    });
  }
  out.push({
    kind: 'point',
    at: toWorldPoint(at),
    radiusPx: style.markerRadiusPx,
    fill: style.previewMarkerFill,
  });
  return out;
}

/** 閉じる辺（面だけ）。{@link canConfirm} が真になる、3 点以上のときだけ描く。 */
function closingPrimitives(session: AddSession, { closing }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool !== ADD_TOOL_KIND.Face) return [];
  if (!canConfirm(session) || closing.length < 2) return [];
  return [
    {
      kind: 'line',
      points: closing.map(toWorldPoint),
      widthPx: style.closingWidthPx,
      stroke: style.closingStroke,
      dashPx: style.closingDashPx,
    },
  ];
}

/**
 * 作図中の面の塗り。
 *
 * カーソルの点も入れて 3 点あれば塗る。置いた頂点だけを数える `canConfirm` とは違うので、
 * 塗りが出ていても、確定できないことがある。
 *
 * 世界を一周する輪郭は、土地になる極の側を塗る。利用者が一周と決めた 1〜2 点の輪は、
 * 次の点を置くまで置いた点だけで決まっているので、カーソルの点を含めない。
 */
function draftFillPrimitives(session: AddSession, { withCursor }: DraftOutline, style: AddStyle): DrawPrimitive[] {
  if (session.tool !== ADD_TOOL_KIND.Face) return [];
  const settled = session.preview === null || (session.circledByUser && canCircleWorld(session));
  const circling = drawableCircling(settled ? session : placeVertex(session, session.preview!));
  if (circling !== null) return [circlingFillPrimitive(circling, style.draftFill)];
  if (withCursor.length < 3) return [];
  return [{ kind: 'polygon', ring: withCursor.map(toWorldPoint), fill: style.draftFill }];
}

/**
 * 経度 180 度以上をまたぐ辺を赤く描き直す（技術方針 §6.8）。判定には確定時と同じ
 * {@link longEdgeStartIndexes} を使う。対象は置いた頂点と、面の場合は閉じる辺。カーソルへの辺は
 * {@link previewPrimitives} が判定する。
 */
function longEdgePrimitives(
  session: AddSession,
  { corners: coords }: DraftOutline,
  style: AddStyle,
): DrawPrimitive[] {
  const closed = isClosedTool(session.tool);
  const indexes = longEdgeStartIndexes(coords, closed);
  const n = coords.length;
  return indexes.map((i) => ({
    kind: 'line',
    points: [toWorldPoint(coords[i]!), toWorldPoint(coords[(i + 1) % n]!)],
    widthPx: style.longEdgeWidthPx,
    stroke: style.longEdgeStroke,
  }));
}

/**
 * 吸着の予告の輪。既存の頂点と共有になるときだけ、実際に置かれる所に描く。グリッドへの吸着では
 * 出さない。塗りが透明な頂点ハンドルとして描く。
 *
 * 世界を一周した輪の最初の点へ戻ったときも、そこを押すと輪が閉じることを、同じ輪で示す。
 */
function snapRingPrimitives(session: AddSession, circled: boolean, style: AddStyle): DrawPrimitive[] {
  const first = session.vertices[0]?.coordinate;
  if (circled && session.preview !== null && first !== undefined && samePointAcrossSeam(session.preview, first)) {
    return [snapRingPrimitive(session.preview, style)];
  }
  const snap = session.previewSnap;
  if (snap === null) return [];
  if (snap.sharedCandidateId === null) return [];
  return [snapRingPrimitive(snap.coordinate, style)];
}

/** 琥珀の輪の見た目（色・半径・線幅。画面固定 px）。 */
export type SnapRingStyle = Pick<AddStyle, 'snapRingStroke' | 'snapRingRadiusPx' | 'snapRingWidthPx'>;

/**
 * 吸着先の座標 `at` に描く予告の輪 1 つ。地物の追加と、穴・飛び地の
 * 追加（`ring-edit-batch.ts`）が使う。
 */
export function snapRingPrimitive(at: WorldCoordinate, style: SnapRingStyle): DrawPrimitive {
  return {
    kind: 'handle',
    at: toWorldPoint(at),
    radiusPx: style.snapRingRadiusPx,
    fill: 'rgba(0, 0, 0, 0)',
    stroke: style.snapRingStroke,
    strokeWidthPx: style.snapRingWidthPx,
    handleKind: 'vertex',
  };
}

/** 追加の途中の描画要素を、奥から手前の順に作る。追加していなければ空。 */
export function buildAddPrimitives(
  drawn: AddSession | null,
  style: AddStyle = DEFAULT_ADD_STYLE,
  cropped?: WorldArea,
): DrawPrimitive[] {
  if (drawn === null) return [];
  if (cropped !== undefined) {
    if (cropped.length === 0) return [];
    return [
      {
        kind: 'shape', pieces: oneTurnRings(cropped), world: worldShapeOutline(cropped),
        fill: style.draftFill, stroke: style.edgeStroke, strokeWidthPx: style.edgeWidthPx,
      },
      ...markerPrimitives({ corners: pointsOf(cropped) }, style, style.markerFill),
    ];
  }
  // 最初の点を押した所の角は、カーソルの点を置いた後の形で決める。
  const session = drawnToward(drawn, drawn.preview);
  const circling = drawableCircling(session);
  const outline = draftOutline(
    session.vertices.map((v) => v.coordinate),
    drawn.preview,
    isClosedTool(session.tool),
    (points) => writtenVertices({ ...session, vertices: points.map((p) => placedVertex(p)) }).map((v) => v.coordinate),
  );
  return [
    // いちばん下に、いま確定した場合の形の塗りを描く。線だけでは形が読み取りにくいためである。
    ...draftFillPrimitives(session, outline, style),
    ...(circling === null
      ? [...placedEdgePrimitives(outline, style, style.edgeStroke), ...closingPrimitives(session, outline, style)]
      : [circlingCoastPrimitive(circling, style)]),
    ...previewPrimitives(session, outline, style),
    // 半周以上をまたぐ辺は、上から赤で描き直す。一周する輪郭の半周以上の辺は、確定時に点を足して
    // 分割するため描かない。
    ...(circling === null ? longEdgePrimitives(session, outline, style) : []),
    ...markerPrimitives(outline, style, style.markerFill),
    // 吸着の予告は最前面に描き、置かれる場所を隠さないようにする。
    ...snapRingPrimitives(session, circling !== null, style),
  ];
}
