// U25 のリング編集（穴・飛び地の追加）用描画バッチ生成処理である。
// FR-22 仮表示、クロージング線半透明、FR-17 一定サイズ、教訓 5.18 / 5.25 / 5.29 に対応する。
//
// 描画層の処理として、純粋なリング追加の作成中の形（domain の {@link RingAddDraft}）を、
// MapRenderer（U17）向けの宣言的な `DrawPrimitive` の一覧に変換する。
// Canvas API や ±360° の周回処理、世界座標と画面座標の変換計算は持たない。
// 世界座標での描画内容と画面座標で固定するサイズ（FR-17）だけを記述する。
// 座標変換、日付変更線をまたぐ複製（FR-07）、マーカーや線のサイズ固定は U17 が行う。
//
// 構成は {@link buildAddPrimitives}（add-batch.ts）とまったく同じで、配置済みの辺、
// 半透明のクロージング線（{@link canConfirm} で頂点が 3 点以上のときだけ描画）、
// カーソル追従のプレビュー用の辺とマーカー、配置済み頂点のマーカーの順に重ねる。
// ただし、AddSession ではなく {@link RingAddDraft} を入力に取る。
// 自動分類された {@link RingAddMode}（穴と飛び地）に応じて強調色を切り替え、
// 対概念となる 2 つのモードを地図上で区別できるようにする（教訓 2.10）。
// 作成中の形が `null` のときは有効な空のフレームとして `[]` を返す（教訓 5.18）。
// これにより、消去処理を書かなくてもリセット経路すべてでオーバーレイが自動的に消える。

import type { WorldCoordinate } from '../domain/coordinate';
import { samePointAcrossSeam } from '../domain/geo/seam';
import {
  RING_ADD_MODE,
  canConfirm,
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
  draftCursor,
  snapRingPrimitive,
  type SnapRingStyle,
} from './add-batch';
import { draftOutline, type DraftOutline } from './draft-outline';
import type { DrawPrimitive } from './map-renderer';
import type { WorldPoint } from './vtransform';

// --- 仮表示の見た目（リング編集の色とサイズはここだけで定義する） ---
//
// FR-17 により、マーカーの半径と線の太さは画面座標で固定の px 値としてここで 1 度だけ宣言する。
// 拡大縮小時に一定サイズを保つのは U17 の役割である。仮表示の見た目は確定済みの地物と意図的に区
// 別してある（FR-78 仮スタイル）。また、穴と飛び地の作成中の形を見分けられるよう、
// モードごとに強調色を変える。クロージング線は半透明にする（仕様 §クロージング線半透明）。

export interface RingEditStyle extends SnapRingStyle {
  /** 穴モードの強調色。辺と配置済みマーカーに使う。 */
  readonly holeStroke: string;
  /** 飛び地モードの強調色。辺と配置済みマーカーに使う。 */
  readonly enclaveStroke: string;
  /** カーソルに追従するプレビュー用マーカーの塗り色。現在のホバー位置を示す。 */
  readonly previewMarkerFill: string;
  readonly edgeWidthPx: number;
  readonly previewWidthPx: number;
  readonly closingWidthPx: number;
  readonly markerRadiusPx: number;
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

function toWorldPoint(c: WorldCoordinate): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/**
 * 作成中の形のモードに応じた強調色を返す。最初のクリック前はモードが null で未確定のため、
 * 代わりの値として飛び地モードの強調色を使い、最初の頂点も描画されるようにする。
 * 最初のクリックでモードが確定する。未確定状態を明示的に扱う点は教訓 5.18 に従う。
 */
function accentStroke(mode: RingAddMode | null, style: RingEditStyle): string {
  return mode === RING_ADD_MODE.Hole ? style.holeStroke : style.enclaveStroke;
}

/**
 * クロージング線に使う半透明の強調色を作る（仕様 §クロージング線半透明）。
 * 穴と飛び地のどちらでもクロージング線が辺の色とそろうよう、導出処理をここにまとめている。
 */
function translucent(stroke: string): string {
  return `${stroke}66`; // 8 ビット 16 進の不透明度で約 0.4 にし、半開きのリングを区別する。
}

// --- 部品ごとの描画要素生成（add-batch.ts と同じ構成） ----------------------

/** 配置済みの全頂点のマーカーを生成する。仮表示スタイルとモードごとの強調色を使う。 */
function markerPrimitives(draft: RingAddDraft, { corners }: DraftOutline, style: RingEditStyle): DrawPrimitive[] {
  const fill = accentStroke(draft.mode, style);
  return corners.map((c) => ({
    kind: 'point',
    at: toWorldPoint(c),
    radiusPx: style.markerRadiusPx,
    fill,
  }));
}

/** 配置済みの頂点を順に結ぶ折れ線を生成する。頂点が 2 点以上のときに描画する。 */
function placedEdgePrimitives(draft: RingAddDraft, { placed }: DraftOutline, style: RingEditStyle): DrawPrimitive[] {
  if (placed.length < 2) return [];
  return [
    {
      kind: 'line',
      points: placed.map(toWorldPoint),
      widthPx: style.edgeWidthPx,
      stroke: accentStroke(draft.mode, style),
    },
  ];
}

/**
 * 最後に配置した頂点から現在のプレビュー点への追従辺と、プレビュー用マーカーを生成する。
 * 辺は配置済み頂点が 1 点以上あり、かつプレビュー点があるときだけ描画する（教訓 5.18: 配置済みだが
 * ホバー前の状態では辺を描画しない）。
 */
function previewPrimitives(draft: RingAddDraft, { cursor }: DraftOutline, style: RingEditStyle): DrawPrimitive[] {
  const at = cursor.at(-1);
  if (at === undefined) return [];
  const out: DrawPrimitive[] = [];
  if (cursor.length > 1) {
    out.push({
      kind: 'line',
      points: cursor.map(toWorldPoint),
      widthPx: style.previewWidthPx,
      stroke: accentStroke(draft.mode, style),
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

/**
 * 最後に配置した頂点から最初の頂点へ戻る半透明のクロージング線を生成する（仕様 §クロージング線
 * 半透明）。{@link canConfirm} により頂点が 3 点以上でリングを閉じられるときだけ描画し、
 * 1〜2 点でつぶれたループを描画しないようにする（教訓 5.18）。
 */
function closingPrimitives(draft: RingAddDraft, { closing }: DraftOutline, style: RingEditStyle): DrawPrimitive[] {
  if (!canConfirm(draft) || closing.length < 2) return [];
  return [
    {
      kind: 'line',
      points: closing.map(toWorldPoint),
      widthPx: style.closingWidthPx,
      stroke: translucent(accentStroke(draft.mode, style)),
    },
  ];
}

/** 穴・飛び地の制約（FR-25）に反している線。面の追加の、保存できない長い線と同じ赤で描く。 */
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
 * 世界を一周する輪郭の、1 周の破線。飛び地では、土地になる側も薄く塗る。穴の側は、穴を入れる輪と同じに決まるので
 * 塗らない。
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

// --- 作成中の形全体の描画バッチ ---------------------------------------------

/**
 * 作成中の形から仮表示の描画要素一覧を奥から手前の順で生成する。
 * 順序は配置済みの辺、半透明のクロージング線、カーソル追従のプレビュー用の辺とマーカー、
 * 配置済み頂点のマーカー、吸着の予告（琥珀の輪。吸着先の既存の頂点があるときだけ）である。作成中の形が `null`（リング追加が進行中でない状態）のときは、
 * falsy な値で処理を飛ばさず、有効な空のフレームとして `[]` を返す（教訓 5.18）。
 * `broken` は穴・飛び地の制約に反している線（`ringDraftBreak`）で、辺の上に赤で重ねる。
 * 世界を一周する輪郭（FR-07）では、置いた辺とクロージング線の代わりに 1 周の破線を描く。
 * サイズはすべて画面座標で固定する（FR-17）。座標変換と日付変更線をまたぐ複製は U17 が行う
 * （FR-07）。
 */
export function buildRingEditPrimitives(
  drawn: RingAddDraft | null,
  style: RingEditStyle = DEFAULT_RING_EDIT_STYLE,
  broken: readonly DraftEdge[] = [],
): DrawPrimitive[] {
  if (drawn === null) return [];
  // カーソルの点を置くと、その前に足される角（B665）も、置いた点と同じに描く。
  const draft = drawn.previewCorner === null
    ? drawn
    : { ...drawn, vertices: [...drawn.vertices, drawn.previewCorner], shares: [...drawn.shares, null], returnedToFirst: false, previewCorner: null };
  const circling = drawableCircling(draft);
  const outline = draftOutline(draft.vertices, draftCursor(draft.preview, draft.previewSnap?.coordinate));
  return [
    ...(circling === null
      ? [...placedEdgePrimitives(draft, outline, style), ...closingPrimitives(draft, outline, style)]
      : circlingPrimitives(circling, draft, style)),
    ...breakPrimitives(broken),
    ...previewPrimitives(draft, outline, style),
    ...markerPrimitives(draft, outline, style),
    // 吸着の予告は最前面に描き、配置される場所を隠さないようにする（地物の追加と同じ）。
    ...snapRingPrimitives(draft, circling !== null, style),
  ];
}
