// HB3-15(c) の合体（結合）および所属変更の対象強調用描画バッチ生成モジュール（FR-46〜FR-52、FR-21、
// 教訓 5.2、5.18、5.29）。
//
// 描画層に属する。選択中の地物の形の集合を、MapRenderer（U17）向けの宣言的な `DrawPrimitive` の一覧に
// 変換する。分割ツールの対象強調（knife-batch.ts）と同様の仕組みだが、合体（結合）や所属変更ツールで
// どの地物を選択中かを利用者が識別できるよう、ツール固有の色を使う。
//
// 形は、ホストが選択した地物の id から解決する（`featureShapesAt`。集約地物なら、その下の末端地物それぞれの形）。
// 選択した後に深さや表示条件が変わって描かれなくなった地物でも、何を選択しているかが地図で分かる。
// 形は、強調の塗りと、画面座標で幅を固定した太い外周線で描く。
// 穴は透過、飛び地は独立という性質は even-odd の `shape` 描画要素によって実現される（FR-21）。
//
// 所属変更では、移動する対象と選択された新しい上位領域を別の色で描き分け、地図上で 2 つの役割を
// 見分けられるようにする（FR-46〜FR-49）。合体（結合）では、トグル選択されたすべての対象を同じ色で
// 強調する（FR-50〜FR-52）。
//
// 教訓 5.18: 空の選択状態は偽値による短絡でスキップせず、正しい空フレーム（`[]`）として返す。
// 教訓 5.2: セッションがリセットされると次の構築で自然に `[]` が返るため、特別な消去
// 処理なしであらゆる終了経路から強調表示が消える。このモジュールは Canvas API も ±360° の周回処理や
// 世界座標と画面座標の変換計算も持たない。座標変換と日付変更線をまたぐ複製描画は U17 が担当する
// （FR-07）。

import type { GeoMultiPolygon } from '../domain/geometry/types';

import type { WorldArea } from '../domain/world-ring/world-ring';

import { worldShapeOutline } from './feature-layer';
import type { DrawPrimitive, PolygonShapePrimitive } from './map-renderer';
import type { WorldPoint } from './vtransform';

// --- Style（強調色とサイズを 1 か所で定義する。FR-17 画面座標で固定） ---

export interface TargetHighlightStyle {
  /** 選択対象の強調塗り。下地の地図が透けて見えるよう半透明にする。 */
  readonly fill: string;
  /** 選択対象の強調外周線。画面座標で幅を固定する。 */
  readonly stroke: string;
  readonly strokeWidthPx: number;
}

/**
 * 既定の合体（結合）用強調スタイル。分割ツールの琥珀色（#ffc107）や選択色の青とは異なる青緑色にし、
 * 合体（結合）ツール固有の色として識別できるようにする。
 */
export const DEFAULT_MERGE_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(38, 166, 154, 0.32)',
  stroke: '#26a69a',
  strokeWidthPx: 2.5,
};

/**
 * 所属変更の対象（移動する地物）を強調表示する既定のスタイル。合体（結合）の青緑色や、下記の新しい
 * 上位領域の色とは異なる紫色にする。
 */
export const DEFAULT_REPARENT_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(171, 71, 188, 0.32)',
  stroke: '#ab47bc',
  strokeWidthPx: 2.5,
};

/**
 * 既定の所属変更用新しい上位領域（移動先領域）強調スタイル。
 * 移動する対象と区別できるようオレンジ色にする。
 */
export const DEFAULT_REPARENT_PARENT_STYLE: TargetHighlightStyle = {
  fill: 'rgba(255, 112, 67, 0.28)',
  stroke: '#ff7043',
  strokeWidthPx: 2.5,
};

/**
 * 対象色（`markedFeatures` の複数対象。増分 7、設計書 §D.5 および §O の GPT）。
 *
 * 選択色とは別の色である。選択（`activeFeature`）は 0 件または 1 件であり（FR-79）、
 * 地物の塗りを `selectedColor` に差し替えて表す。印は 2 件以上になりうる集合で、
 * 「まとめて直す相手」を意味する。そのため外周を太く描く 1 種類の描画命令で重ねて表示する。
 * 現在の選択描画は 0〜1 件しか表せないため、これがなければ V8 の「3 件が同時に対象色」が成立しない
 * （結合点 #4）。
 *
 * 色は合体（結合）の青緑、所属変更の紫、新しい上位領域のオレンジ、分割ツールの琥珀のいずれとも
 * 重ならない、琥珀より緑寄りの黄色にする。これによりツールが保持する対象とツールに依存しない印を
 * 同じ画面で見分けられる。
 */
export const DEFAULT_MARKED_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(255, 214, 0, 0.22)',
  stroke: '#ffd600',
  strokeWidthPx: 3,
};

/** 世界を一周する輪郭を持つ面（技術方針 §6.27）。平らな多角形では書けないので、面の計算の形で渡す。 */
export interface CirclingTargetShape {
  readonly world: WorldArea;
  /** 範囲を測るための、1 周分の輪。 */
  readonly range: GeoMultiPolygon;
}

/** 強調する面 1 つの形。 */
export type TargetShape = GeoMultiPolygon | CirclingTargetShape;

function toWorldPoint(c: { readonly lon: number; readonly lat: number }): WorldPoint {
  return { lon: c.lon, lat: c.lat };
}

/**
 * 1 件分の強調用描画要素を作成する（分割の対象の強調と、片の下見も使う）。解決済みのマルチポリゴン形状を指定スタイルの塗りと太い外周線で
 * 描く（FR-21 の even-odd 塗り）。`undefined` または空の形状の場合は描画要素を作らない。
 * 教訓 5.18 のとおり、形状の欠落は現在の歴上点で対象 ID の末端地物が存在しない場合などにおける
 * 「強調すべきものがない」という正当な状態である。世界を一周する輪郭を持つ面は、面の塗りと同じ描き方を使うので、
 * 外周線は海岸線にだけ引かれる。
 */
export function targetShapePrimitive(
  shape: TargetShape | undefined,
  style: TargetHighlightStyle,
): DrawPrimitive | undefined {
  if (shape === undefined) return undefined;
  const circling = 'world' in shape;
  const flat = circling ? shape.range : shape;
  if (flat.length === 0) return undefined;
  const pieces: PolygonShapePrimitive['pieces'] = flat.map((poly) =>
    poly.map((ring) => ring.map(toWorldPoint)),
  );
  return {
    kind: 'shape',
    pieces,
    ...(circling ? { world: worldShapeOutline(shape.world) } : {}),
    fill: style.fill,
    stroke: style.stroke,
    strokeWidthPx: style.strokeWidthPx,
  };
}

// --- 合体（結合）の描画バッチ -----------------------------------------------

/**
 * 合体（結合）の強調表示用描画バッチの生成に必要な入力。ホストが解決した形状を受け取る（render から
 * domain への方向）。
 */
export interface MergeHighlightInput {
  /** 結合の対象すべての形（選択した順。集約地物なら、その下の末端地物それぞれの形）。 */
  readonly targetShapes: readonly TargetShape[];
}

/**
 * 合体（結合）の対象を強調表示する描画バッチを作成する。対象の形 1 つにつき 1 つの描画要素を、選択順に
 * 出力する。選択が空の場合は `[]` を返す。教訓 5.18 により空フレームを正当な状態として扱うため、教訓 5.2
 * のとおりあらゆるリセット経路で強調表示が消える。
 */
export function buildMergeHighlight(
  input: MergeHighlightInput,
  style: TargetHighlightStyle = DEFAULT_MERGE_TARGET_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const shape of input.targetShapes) {
    const prim = targetShapePrimitive(shape, style);
    if (prim !== undefined) out.push(prim);
  }
  return out;
}

// --- 所属変更の描画バッチ ---------------------------------------------------

/**
 * 所属変更の強調描画バッチ生成に必要な入力。ホストが解決した形状を受け取る（render から domain への
 * 方向）。
 */
export interface ReparentHighlightInput {
  /** 移動する地物すべての形状。集約地物の場合は、配下の末端地物それぞれの形状。 */
  readonly targetShapes: readonly TargetShape[];
  /** 移動先（新しい上位領域）すべての形状。集約地物の場合は、配下の末端地物それぞれの形状。 */
  readonly newParentShapes: readonly TargetShape[];
}

/**
 * 所属変更の対象強調用描画バッチを作成する。対象（紫）を描いた後に新しい上位領域（オレンジ）を
 * 描画し、FR-46〜FR-49 のとおり役割ごとに色で見分けられるようにする。
 * 新しい上位領域を後から上に重ねることで、同じ地物が両方に選ばれた場合でも移動先の色が見える。
 * 選択が空の場合は `[]` を返す（教訓 5.18、5.2）。
 */
// --- MARKED batch（対象色。増分 7、設計書 §D.5） ----------------------------

/** 印を付けた地物の形状。ホストが現在の状態を直接参照して解決した値を渡す。 */
export interface MarkedHighlightInput {
  /**
   * 面情報の形状。集約地物もここに入る。集約地物は独自の形状を持たないため、
   * ホストは下位領域の和集合（`resolveFeatureArea`）を解決して渡す（反証 1-2: 集約地物に印を
   * 付けても地図に何も出なかった）。
   */
  readonly markedShapes: readonly (TargetShape | undefined)[];
  /** 点情報の位置。点情報と線情報は専用の描画要素で出力する（反証 1-2）。 */
  readonly markedPoints?: readonly (WorldPoint | undefined)[];
  /** 線情報の折れ線（2 点以上）。 */
  readonly markedLines?: readonly (readonly WorldPoint[] | undefined)[];
}

/**
 * 印を付けた地物の強調を組み立てる（**1 種類の描画命令だけ**。設計書 §D.5 / §J.4 の #4）。
 *
 * 全部を同じ「対象色」で描く ―― 印は役割の区別を持たない集合なので、色を分ける理由が
 * 無い（所属変更の「移す側」と「行き先」のような役割の別は道具の側が持つ）。
 * 空集合は `[]` を返し、印を全部外した瞬間に消える（教訓 5.18 / 5.2）。
 */
export function buildMarkedHighlight(
  input: MarkedHighlightInput,
  style: TargetHighlightStyle = DEFAULT_MARKED_TARGET_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const shape of input.markedShapes) {
    const prim = targetShapePrimitive(shape, style);
    if (prim !== undefined) out.push(prim);
  }
  // 点情報と線情報は面情報と同じ塗りでは描けないため、それぞれの描画要素で出力する（反証 1-2）。
  // 役割の区別を持たない集合なので、色は同じ対象色 1 種類のまま分けない。
  for (const at of input.markedPoints ?? []) {
    if (at === undefined) continue;
    out.push({ kind: 'point', at, radiusPx: MARKED_POINT_RADIUS_PX, fill: style.stroke });
  }
  for (const points of input.markedLines ?? []) {
    if (points === undefined || points.length < 2) continue;
    out.push({ kind: 'line', points, widthPx: style.strokeWidthPx, stroke: style.stroke });
  }
  return out;
}

/** 印を付けた点情報の円の半径（画素）。歴史の錨の印より大きく、ハンドルより小さい。 */
const MARKED_POINT_RADIUS_PX = 7;

export function buildReparentHighlight(
  input: ReparentHighlightInput,
  targetStyle: TargetHighlightStyle = DEFAULT_REPARENT_TARGET_STYLE,
  parentStyle: TargetHighlightStyle = DEFAULT_REPARENT_PARENT_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const shape of input.targetShapes) {
    const target = targetShapePrimitive(shape, targetStyle);
    if (target !== undefined) out.push(target);
  }
  for (const shape of input.newParentShapes) {
    const parent = targetShapePrimitive(shape, parentStyle);
    if (parent !== undefined) out.push(parent);
  }
  return out;
}
