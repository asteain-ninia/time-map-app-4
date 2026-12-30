// 選んだ地物の、頂点と辺の中点のハンドルを描画要素にする。位置は `domain/editing/handles` が決め、
// 描くのは `canvas2d-renderer.ts` の `drawHandle`。

import type { PointIcon } from '../domain/point-appearance';
import type { EditHandles } from '../domain/editing/handles';
import type { VertexId } from '../domain/ids';

import type { DrawPrimitive, HandlePrimitive, HandleRing } from './map-renderer';

/** ハンドルの大きさと色。大きさは CSS px で、拡大しても変わらない。 */
export interface EditHandleStyle {
  /** 頂点ハンドル（塗りつぶし円）の半径。単位は CSS ピクセルである。 */
  readonly vertexRadiusPx: number;
  /** 辺ハンドル（白抜き四角形）の半分の幅。単位は CSS ピクセルである。 */
  readonly edgeRadiusPx: number;
  /** 輪郭線の幅。単位は CSS ピクセルで、画面固定とする。 */
  readonly strokeWidthPx: number;
  /** 頂点ハンドルの塗り色である。 */
  readonly vertexFill: string;
  /** 共有頂点の塗り。動かすとほかの地物も動く頂点を、見分けられるようにする。 */
  readonly sharedVertexFill: string;
  /** 辺の中点（頂点の追加）の塗り。頂点と違う色にする。 */
  readonly edgeFill: string;
  /** ハンドルの輪郭線の色である。どのベースマップや地物の色の上でも判別できる色にする。 */
  readonly stroke: string;
  /** 選んだ頂点の周りの輪。 */
  readonly selectedRing: VertexRingStyle;
  /** ドラッグしている頂点の周りの輪。 */
  readonly draggingRing: VertexRingStyle;
}

/**
 * ハンドルの周りの輪の見た目。半径でなく、ハンドルの縁からの間隔で決める。輪が内側に入って、
 * 共有頂点の塗りを隠すことが無い。
 */
export interface VertexRingStyle {
  /** ハンドルの縁から輪までの間隔（CSS px）。0 より大きくする。 */
  readonly gapPx: number;
  /** リングの線幅。単位は CSS ピクセルで、画面固定とする。 */
  readonly widthPx: number;
  /** リングの線の色である。種類ごとの色相を表す。 */
  readonly stroke: string;
}

/** 選んだ頂点と、ドラッグしている頂点。両方に入っていれば、ドラッグしているほうの輪を描く。 */
export interface HandleHighlightInput {
  /** 選択集合に含まれる頂点である。 */
  readonly selectedVertexIds?: ReadonlySet<VertexId>;
  /** 現在ドラッグによって移動中の頂点である。 */
  readonly draggingVertexIds?: ReadonlySet<VertexId>;
}

const NO_HIGHLIGHT: HandleHighlightInput = {};

/** ハンドルの既定の見た目。頂点は明るい円、辺の中点は淡い四角。点の印より少し大きくする。 */
export const DEFAULT_EDIT_HANDLE_STYLE: EditHandleStyle = {
  vertexRadiusPx: 5,
  edgeRadiusPx: 3.5,
  strokeWidthPx: 1.5,
  vertexFill: '#ffffff',
  // 琥珀色。頂点の白・辺の淡い青・輪の色のどれとも見分けがつく。
  sharedVertexFill: '#ffd54a',
  edgeFill: '#bde3ff',
  stroke: '#0a66c2',
  // 選んだ頂点は、選んだ地物の輪郭と同じ系統の明るい水色。
  selectedRing: { gapPx: 3, widthPx: 2, stroke: '#00e5ff' },
  // ドラッグしている頂点は、移動途中の輪郭（`DEFAULT_EDIT_PREVIEW_STYLE.stroke`）と同じ橙色にする。
  // 選択中の頂点の輪とは大きさも変え、色を見分けにくくても区別できるようにする。
  draggingRing: { gapPx: 5.5, widthPx: 2.5, stroke: '#ff8a00' },
};

/**
 * ハンドルの描画要素を作る。頂点は辺の中点より後に入れ、重なったときに手前へ出す。
 *
 * - `sharedVertexIds` にある頂点は、共有頂点の色で塗る。省略すると、全部を普通の色で塗る。
 * - `highlight` にある頂点には、塗りを変えずに輪を付ける。塗りで示すと、共有頂点の色が
 *   見えなくなる。
 */
export function buildEditHandlePrimitives(
  handles: EditHandles,
  style: EditHandleStyle = DEFAULT_EDIT_HANDLE_STYLE,
  sharedVertexIds?: ReadonlySet<VertexId>,
  highlight: HandleHighlightInput = NO_HIGHLIGHT,
  pointIcon?: PointIcon,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  // 辺（頂点追加用）のハンドルを先に並べ、頂点ハンドルをその上に描く。
  for (const edge of handles.edges) {
    out.push({
      kind: 'handle',
      at: { lon: edge.midpoint.lon, lat: edge.midpoint.lat },
      radiusPx: style.edgeRadiusPx,
      fill: style.edgeFill,
      stroke: style.stroke,
      strokeWidthPx: style.strokeWidthPx,
      handleKind: 'edge',
    } satisfies HandlePrimitive);
  }
  for (const vertex of handles.vertices) {
    const shared = sharedVertexIds !== undefined && sharedVertexIds.has(vertex.vertexId);
    const ring = ringFor(vertex.vertexId, style, highlight);
    out.push({
      kind: 'handle',
      at: { lon: vertex.position.lon, lat: vertex.position.lat },
      ...(pointIcon === undefined ? {} : { pointIcon }),
      radiusPx: style.vertexRadiusPx,
      fill: shared ? style.sharedVertexFill : style.vertexFill,
      stroke: style.stroke,
      strokeWidthPx: style.strokeWidthPx,
      handleKind: 'vertex',
      ...(ring === undefined ? {} : { ring }),
    } satisfies HandlePrimitive);
  }
  return out;
}

/**
 * 頂点に輪が付くか（選んでいるか、ドラッグしている）。ハンドルの数の上限を超えても残す頂点を
 * 決めるときにも使う（`ui/map/active-feature-handles`）。
 */
export function isRingedVertex(
  vertexId: VertexId,
  highlight: HandleHighlightInput,
): boolean {
  return (
    highlight.draggingVertexIds?.has(vertexId) === true ||
    highlight.selectedVertexIds?.has(vertexId) === true
  );
}

/** 頂点の輪。ドラッグしているほうを優先する。どちらでもなければ `undefined`。 */
function ringFor(
  vertexId: VertexId,
  style: EditHandleStyle,
  highlight: HandleHighlightInput,
): HandleRing | undefined {
  if (highlight.draggingVertexIds?.has(vertexId) === true) {
    return toRing(style.vertexRadiusPx, style.draggingRing);
  }
  if (highlight.selectedVertexIds?.has(vertexId) === true) {
    return toRing(style.vertexRadiusPx, style.selectedRing);
  }
  return undefined;
}

function toRing(vertexRadiusPx: number, ring: VertexRingStyle): HandleRing {
  return {
    radiusPx: vertexRadiusPx + ring.gapPx,
    stroke: ring.stroke,
    widthPx: ring.widthPx,
  };
}
