// U27: 穴あけによる新地物生成（drill）の領域用描画バッチを生成するモジュールである（FR-45 仮表示、
// クロージング線半透明、FR-17 一定サイズ、教訓 5.18 / 5.25 / 5.29）。
//
// 描画層の処理として、仮の穴あけ領域（順序付きの頂点配列と省略可能なカーソル追従プレビュー点）を、
// MapRenderer（U17）向けの宣言的な `DrawPrimitive` の配列へ変換する。
// Canvas API や ±360° の周回処理、世界座標と画面座標の変換は持たない。
// ここでは世界座標での描画内容と画面座標で固定のサイズ（FR-17）だけを指定する。
// 座標変換、日付変更線をまたぐ複製（FR-07）、マーカーや線のサイズ維持は U17 が行う。
//
// 構成は `ring-edit-batch.ts` の {@link buildRingEditPrimitives} と同じである。
// 配置済みの辺、半透明のクロージング線（頂点が 3 点以上になったときのみ描画）、
// カーソル追従のプレビュー辺とマーカー、そして最前面の配置済み頂点マーカーの順に並べる。
// ただし、扱うのは単純な領域の頂点配列である。穴あけには穴や飛び地を自動分類するモードはなく、
// 切り抜く領域は常に単一の領土片になる。領域が空のときは `[]` を返す。
// これは有効な空の描画フレームとして扱うため（教訓 5.18）、どのリセット経路でも専用の消去コードを
// 書かずにオーバーレイが消える。

import type { WorldCoordinate } from '../domain/coordinate';

import { DEFAULT_ADD_STYLE, draftCursor, snapRingPrimitive, type SnapRingStyle } from './add-batch';
import { draftOutline, type DraftOutline } from './draft-outline';
import type { DrawPrimitive } from './map-renderer';
import type { WorldPoint } from './vtransform';

// --- 仮表示のスタイル（穴あけの色とサイズを定義する唯一の場所） ---
//
// FR-17: マーカーの半径と線幅は画面座標で固定の px 値としてここだけで定義し、
// U17 が拡大縮小にかかわらず一定に保つ。確定済みの地物と見分けがつくよう、仮スタイルは意図的に別
// デザインにしている（FR-78 仮スタイル）。クロージング線は半透明の線で描く（仕様 §クロージング線
// 半透明）。

export interface DrillStyle extends SnapRingStyle {
  /** 領域の強調色（辺と配置済みマーカー）。 */
  readonly regionStroke: string;
  /** カーソルに追従するプレビューマーカーの塗り色（現在のホバー位置）。 */
  readonly previewMarkerFill: string;
  readonly edgeWidthPx: number;
  readonly previewWidthPx: number;
  readonly closingWidthPx: number;
  readonly markerRadiusPx: number;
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
  /** クリックすると吸着する既存の頂点の位置。無ければ予告を描かない。 */
  readonly previewSnap?: WorldCoordinate | null;
}

function toWorldPoint(c: WorldCoordinate): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/** クロージング線用に、強調色を半透明にした色文字列を返す（仕様 §クロージング線半透明）。 */
function translucent(stroke: string): string {
  return `${stroke}66`; // 8 ビットの 16 進アルファ値（約 0.4）を付け、未完成のリングだと一目で分かるようにする。
}

/** 配置済みのすべての領域頂点のマーカー（仮スタイル）。 */
function markerPrimitives({ corners }: DraftOutline, style: DrillStyle): DrawPrimitive[] {
  return corners.map((c) => ({
    kind: 'point',
    at: toWorldPoint(c),
    radiusPx: style.markerRadiusPx,
    fill: style.regionStroke,
  }));
}

/** 配置済みの領域頂点を順に結ぶ折れ線（頂点が 2 点以上のとき）。 */
function placedEdgePrimitives({ placed }: DraftOutline, style: DrillStyle): DrawPrimitive[] {
  if (placed.length < 2) return [];
  return [
    {
      kind: 'line',
      points: placed.map(toWorldPoint),
      widthPx: style.edgeWidthPx,
      stroke: style.regionStroke,
    },
  ];
}

/**
 * 最後に配置した頂点から現在のプレビュー点までを結ぶカーソル追従のプレビュー辺と、
 * プレビューマーカーを返す。プレビュー辺は、配置済みの頂点が 1 点以上あり、
 * かつプレビュー点があるときだけ描く（教訓 5.18: 配置済みだが未ホバーのときは辺を描かない）。
 */
function previewPrimitives({ cursor }: DraftOutline, style: DrillStyle): DrawPrimitive[] {
  const at = cursor.at(-1);
  if (at === undefined) return [];
  const out: DrawPrimitive[] = [];
  if (cursor.length > 1) {
    out.push({
      kind: 'line',
      points: cursor.map(toWorldPoint),
      widthPx: style.previewWidthPx,
      stroke: style.regionStroke,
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
 * 最後に配置した頂点から最初の頂点へ戻る半透明のクロージング線を返す（仕様 §クロージング線
 * 半透明）。1〜2 点でつぶれたループを作らないよう、閉じられる状態（頂点が 3 点
 * 以上）になったときだけ描く（教訓 5.18）。
 */
function closingPrimitives(draft: DrillDraft, { closing }: DraftOutline, style: DrillStyle): DrawPrimitive[] {
  if (draft.region.length < 3 || closing.length < 2) return [];
  return [
    {
      kind: 'line',
      points: closing.map(toWorldPoint),
      widthPx: style.closingWidthPx,
      stroke: translucent(style.regionStroke),
    },
  ];
}

/**
 * 穴あけの仮表示に使う描画要素の一覧を、奥から手前の順で構築する。
 * 順序は、配置済みの辺、半透明のクロージング線、カーソル追従のプレビュー辺とマーカー、
 * 配置済みマーカー、最前面の吸着の予告である。領域が空のときは、吸着の予告だけを描く（予告も無ければ `[]`）。
 * これは有効な空の描画フレームであり（教訓 5.18）、falsy な短絡評価で飛ばさない。
 * サイズはすべて画面座標で固定（FR-17）であり、座標変換と日付変更線をまたぐ複製は U17 が行う
 * （FR-07）。
 */
export function buildDrillPrimitives(
  draft: DrillDraft,
  style: DrillStyle = DEFAULT_DRILL_STYLE,
): DrawPrimitive[] {
  const snapped = draft.previewSnap ?? undefined;
  const snapRing = snapped === undefined ? [] : [snapRingPrimitive(snapped, style)];
  if (draft.region.length === 0) return snapRing;
  const outline = draftOutline(draft.region, draftCursor(draft.preview, snapped));
  return [
    ...placedEdgePrimitives(outline, style),
    ...closingPrimitives(draft, outline, style),
    ...previewPrimitives(outline, style),
    ...markerPrimitives(outline, style),
    ...snapRing,
  ];
}
