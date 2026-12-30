// 合体（結合）と所属変更の対象、印を付けた地物を、地図の上で強調する描画要素を作る。ツールごとに
// 色を変える。選んでいなければ空。
//
// 形は、呼び出し側が地物の id から求めて渡す。選んだ後に、深さや表示の条件が変わって
// 描かれなくなった地物も強調できる。

import type { GeoMultiPolygon } from '../domain/geometry/types';

import type { WorldArea } from '../domain/world-ring/world-ring';

import { worldShapeOutline } from './feature-layer';
import type { DrawPrimitive, PolygonShapePrimitive } from './map-renderer';
import { toWorldPoint, type WorldPoint } from './vtransform';

// 強調の色と線の幅。幅は画面上の px。

export interface TargetHighlightStyle {
  /** 選択対象の強調塗り。下地の地図が透けて見えるよう半透明にする。 */
  readonly fill: string;
  /** 選択対象の強調外周線。画面座標で幅を固定する。 */
  readonly stroke: string;
  readonly strokeWidthPx: number;
}

/** 合体（結合）の対象の色。青緑。 */
export const DEFAULT_MERGE_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(38, 166, 154, 0.32)',
  stroke: '#26a69a',
  strokeWidthPx: 2.5,
};

/** 所属変更で移す地物の色。紫。 */
export const DEFAULT_REPARENT_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(171, 71, 188, 0.32)',
  stroke: '#ab47bc',
  strokeWidthPx: 2.5,
};

/** 所属変更の新しい上位領域の色。橙。 */
export const DEFAULT_REPARENT_PARENT_STYLE: TargetHighlightStyle = {
  fill: 'rgba(255, 112, 67, 0.28)',
  stroke: '#ff7043',
  strokeWidthPx: 2.5,
};

/**
 * 印を付けた地物の色。選んだ地物（0〜1 件）と違い、何件にも付くので、塗りを変えずに太い外周を
 * 重ねる。ツールの色のどれとも違う黄色にする。
 */
export const DEFAULT_MARKED_TARGET_STYLE: TargetHighlightStyle = {
  fill: 'rgba(255, 214, 0, 0.22)',
  stroke: '#ffd600',
  strokeWidthPx: 3,
};

/**
 * 世界を一周する輪郭を持つ面（技術方針 §6.27）。平面の多角形では表せないので、面の計算用の形で
 * 渡す。
 */
export interface CirclingTargetShape {
  readonly world: WorldArea;
  /** 範囲を測るための、1 周分の輪。 */
  readonly range: GeoMultiPolygon;
}

/** 強調する面 1 つの形。 */
export type TargetShape = GeoMultiPolygon | CirclingTargetShape;

/**
 * 強調の描画要素 1 件。分割の対象の強調と、片の下見も使う。形が無いか空なら作らない。
 *
 * 世界を一周する輪郭を持つ面は、面の塗りと同じ描き方をするので、外周の線は海岸線にだけ引かれる。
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

/** 合体（結合）の強調に要る入力。 */
export interface MergeHighlightInput {
  /** 結合の対象すべての形（選択した順。集約地物なら、その下の末端地物それぞれの形）。 */
  readonly targetShapes: readonly TargetShape[];
}

/** 合体（結合）の対象を、選んだ順に強調する。 */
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

/** 所属変更の強調に要る入力。 */
export interface ReparentHighlightInput {
  /** 移動する地物すべての形状。集約地物の場合は、配下の末端地物それぞれの形状。 */
  readonly targetShapes: readonly TargetShape[];
  /** 移動先（新しい上位領域）すべての形状。集約地物の場合は、配下の末端地物それぞれの形状。 */
  readonly newParentShapes: readonly TargetShape[];
}

/** 印を付けた地物の形状。ホストが現在の状態を直接参照して解決した値を渡す。 */
export interface MarkedHighlightInput {
  /** 面の形。集約地物は、下位領域を合わせた形（`resolveFeatureArea`）を渡す。 */
  readonly markedShapes: readonly (TargetShape | undefined)[];
  /** 点情報の位置。点情報と線情報は専用の描画要素で出力する（反証 1-2）。 */
  readonly markedPoints?: readonly (WorldPoint | undefined)[];
  /** 線情報の折れ線（2 点以上）。 */
  readonly markedLines?: readonly (readonly WorldPoint[] | undefined)[];
}

/** 印を付けた地物を、全部同じ色で強調する。 */
export function buildMarkedHighlight(
  input: MarkedHighlightInput,
  style: TargetHighlightStyle = DEFAULT_MARKED_TARGET_STYLE,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  for (const shape of input.markedShapes) {
    const prim = targetShapePrimitive(shape, style);
    if (prim !== undefined) out.push(prim);
  }
  // 点と線は塗れないので、それぞれの描画要素で描く。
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
