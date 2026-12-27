// UI layer (U35 / conflict): the PURE minimap-preview build (FR-62 / FR-63).
//
// Turns ONE conflict (the two terminal shapes at the conflict time + the U13
// overlap geometry + the chosen priority) into a render-layer `DrawPrimitive[]`
// for a small preview canvas, reusing U19's feature-drawing rules verbatim
// (穴透過・飛び地独立・サイズ固定 — 教訓 5.29 / 5.30). NO ミニマップ-only fill rule
// is invented here: every area goes through `buildFeaturePrimitives`, so a hole
// stays透過 and a飛び地 stays本土同様 exactly as on the main map (受け入れ基準 3).
//
// This module is PURE (no Canvas, no React): it returns the primitive列 + the
// fitted camera, so the build is Vitest-checkable as a draw-command list
// (教訓 5.41). The actual Canvas paint is a thin委譲 in the React component.
//
// Import direction is ui → domain, ui → render (both inward, lint-enforced).

import type { FeatureId } from '../../domain/ids';
import type { GeoMultiPolygon } from '../../domain/geometry/types';
import { alignMultiPolygon } from '../../domain/geo/seam';
import { BOOLEAN_OP } from '../../domain/geometry/boolean-ops';
import { subtractAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import { combineWorldAreas } from '../../domain/world-ring/world-area-ops';
import { subtractWorldLand, worldAreaOfPlanar } from '../../domain/world-ring/world-land';
import {
  circlingLabelPoint,
  oneTurnRings,
  worldAreaDeg2,
  WORLD_RING_KIND,
  type WorldArea,
} from '../../domain/world-ring/world-ring';
import { boundsOfAreaParts, boundsOfWorldParts, coverWorldBounds } from '../map/circular-bounds';
import type { Conflict } from '../../domain/consistency/index';
import type { Camera, Viewport } from '../../render/camera';
import type { DrawPrimitive } from '../../render/map-renderer';
import {
  type BuildOptions,
  type EvaluatedArea,
  type FeatureStyle,
  type ScreenSizes,
  type LabelThresholds,
  DEFAULT_SCREEN_SIZES,
  buildFeaturePrimitives,
  ringCentroid,
  shapeRect,
} from '../../render/feature-layer';
import type { WorldRect } from '../../render/visible-extent';

// --- shapes input (the U13/host adapter, 教訓 5.33) -------------------------
//
// A `Conflict` carries the overlap geometry + participant ids/names. The two
// participants' FULL shapes at the conflict time are looked up by the HOST (from
// domain state via the same evaluation U19 uses) and handed to this module as a
// typed value. Keeping this an explicit adapter input (not a re-derivation here)
// honours 教訓 5.3 (操作対象は供給データに限定) and decouples U35 from how the host
// evaluates feature shapes — the contract is the shared type below.

/** The two terminal shapes that overlap, keyed by participant feature id. */
export interface ConflictShapes {
  readonly aFeatureId: FeatureId;
  readonly aShape: GeoMultiPolygon;
  /** 世界を一周する輪を持つ面なら、その土地。描くのも引くのもこちらを使い、`aShape` は輪を 1 周分だけ開いた範囲。 */
  readonly aWorld?: WorldArea;
  readonly bFeatureId: FeatureId;
  readonly bShape: GeoMultiPolygon;
  readonly bWorld?: WorldArea;
}

/** 下見に描く土地 1 つ。 */
interface PreviewFace {
  readonly shape: GeoMultiPolygon;
  readonly world?: WorldArea | undefined;
}
const worldFace = (world: WorldArea): PreviewFace => ({ shape: oneTurnRings(world), world });
const worldOf = ({ shape, world }: PreviewFace): WorldArea => world ?? worldAreaOfPlanar(shape);

// --- preview colour roles (描き分け, FR-63 / 教訓 5.30 過剰共有の戒め) --------
//
// The priority / remaining / overlap colouring is a conflict-resolution-SPECIFIC
// concern (not a general feature style), so it lives HERE rather than being
// folded into U19's general style — but it is expressed through U19's
// `FeatureStyle` so the SAME draw path renders it (過少共有も避ける).

/** Default preview colours. Distinct hues for the three roles. */
export const PREVIEW_COLORS = {
  /** The priority (kept-whole) feature. */
  priority: '#2e7d32',
  /** The adjusted feature's remaining area (after the overlap is removed). */
  remaining: '#1565c0',
  /** The overlap area that will be trimmed away. */
  overlap: '#c62828',
  /** Outline colour shared by every preview area. */
  outline: '#333333',
  /** Neutral fill for a feature before a priority is chosen. */
  neutral: '#9e9e9e',
} as const;

function styleOf(fill: string): FeatureStyle {
  return { fill, stroke: PREVIEW_COLORS.outline, selectedColor: fill };
}

// --- camera fit (局所カメラ変換: 競合周辺へフィット) -------------------------

/** Inclusive padding fraction added around the fitted rect so shapes are not flush to the edge. */
export const PREVIEW_PADDING_FRACTION = 0.15;

/**
 * Compute the camera that fits a world rectangle into a viewport with padding.
 * Pure (no renderer state). Whichever axis is the tighter constraint sets the
 * zoom so the rect never overflows (mirrors `fitWorldZoom`'s logic for an
 * arbitrary rect). A degenerate rect (zero span) falls back to a 1° window so a
 * point-like overlap still gets a sensible zoom rather than Infinity.
 */
export function fitCameraToRect(rect: WorldRect, viewport: Viewport): Camera {
  const rawLonSpan = rect.maxLon - rect.minLon;
  const rawLatSpan = rect.maxLat - rect.minLat;
  const lonSpan = rawLonSpan > 0 ? rawLonSpan : 1;
  const latSpan = rawLatSpan > 0 ? rawLatSpan : 1;
  const pad = 1 + 2 * PREVIEW_PADDING_FRACTION;
  const centerLon = (rect.minLon + rect.maxLon) / 2;
  const centerLat = (rect.minLat + rect.maxLat) / 2;

  if (
    !Number.isFinite(viewport.widthCss) ||
    !Number.isFinite(viewport.heightCss) ||
    viewport.widthCss <= 0 ||
    viewport.heightCss <= 0
  ) {
    return { centerLon, centerLat, zoom: 0 };
  }
  const zoomForLon = viewport.widthCss / (lonSpan * pad);
  const zoomForLat = viewport.heightCss / (latSpan * pad);
  return { centerLon, centerLat, zoom: Math.min(zoomForLon, zoomForLat) };
}

/**
 * The union bbox of the two shapes + the overlap, so the fit shows the whole
 * conflict neighbourhood. Returns a 1°-window fallback centred at (0,0) when
 * every input is empty (病的入力の安全性 — never NaN/Infinity downstream).
 */
export function conflictBounds(
  shapes: ConflictShapes,
  overlap: GeoMultiPolygon,
): WorldRect {
  return facesBounds([continuousFace(shapes.aShape, shapes.aWorld), continuousFace(shapes.bShape, shapes.bWorld), { shape: overlap }]);
}

const continuousFace = (shape: GeoMultiPolygon, world: WorldArea | undefined): PreviewFace =>
  world === undefined ? { shape: continuousPreviewShape(shape) } : { shape, world };

/**
 * 通常の解決は連続した末端形状を渡すが、読み込みの修復は記録の経度をそのまま渡す。
 * 描画側の片別の整列と同じ規則で片ごとに連続化する。検出済みの共通部分は集合演算の連続座標なので
 * 再展開しない（長い辺から途中の一直線の点が落ちている場合でも幅を変えない）。
 */
function continuousPreviewShape(shape: GeoMultiPolygon): GeoMultiPolygon {
  return shape.map((piece) => alignMultiPolygon([piece])[0]!);
}

function facesBounds(faces: readonly PreviewFace[]): WorldRect {
  return coverWorldBounds(faces.flatMap(({ shape, world }) => (world === undefined ? boundsOfAreaParts(shape) : boundsOfWorldParts(world))))
    ?? { minLon: -0.5, minLat: -0.5, maxLon: 0.5, maxLat: 0.5 };
}

// --- remaining-area computation (差分の見える化, 教訓 5.1 全片を描く) ----------

/**
 * 削る面から優先面を引いた残り。確定と同じ経度の周を扱う差分・面積検算・細片の救済を通す（B522）。
 * 予告は地物の形しか受け取らないため、確定で使う共有頂点の来歴や後の年の溶接までは再現しない。
 * 全域を失うときは空、差分が断られたときは従来どおり元の面を参考表示する。
 */
export function remainingArea(
  adjustShape: GeoMultiPolygon,
  priorityShape: GeoMultiPolygon,
): GeoMultiPolygon {
  const result = subtractAcrossSeam(adjustShape, priorityShape, adjustShape.flat(2), undefined, {
    allowCollapsedTrimTriangle: true,
  });
  if (result.kind === 'ok') return result.shape;
  if (result.kind === 'empty') return [];
  return continuousPreviewShape(adjustShape);
}

/** 削る面 `adjust` の残り。一周の輪を持つ面が入る組は、確定と同じ計算（`world-ring/world-land.ts`）で引く。 */
function remainingFace(adjust: PreviewFace, priority: PreviewFace): PreviewFace {
  if (adjust.world === undefined && priority.world === undefined) {
    return { shape: remainingArea(adjust.shape, priority.shape) };
  }
  const cut = subtractWorldLand(worldOf(adjust), worldOf(priority));
  if (cut.kind === 'empty') return { shape: [] };
  return cut.kind === 'ok' ? worldFace(cut.area) : adjust;
}

/** 重なりの土地。一周の輪を持つ面が入る組は、周の境目で切れない輪に直す（直せなければ検出した形のまま）。 */
function overlapFace(conflict: Conflict, a: PreviewFace, b: PreviewFace): PreviewFace {
  if (a.world === undefined && b.world === undefined) return { shape: conflict.overlap };
  const common = combineWorldAreas(BOOLEAN_OP.Intersection, worldOf(a), worldOf(b));
  return common.ok ? worldFace(common.area) : { shape: conflict.overlap };
}

// --- the preview build (the single entry point) -----------------------------

/** A built preview: the fitted camera + the draw-command列 for the canvas. */
export interface ConflictPreview {
  readonly camera: Camera;
  readonly primitives: readonly DrawPrimitive[];
}

/** Per-preview options (sizes/thresholds default to U19's恒常表示 values). */
export interface PreviewOptions {
  readonly viewport: Viewport;
  /** The chosen priority feature id, or undefined when none chosen yet. */
  readonly priorityFeatureId: FeatureId | undefined;
  readonly sizes?: ScreenSizes;
  readonly colors?: typeof PREVIEW_COLORS;
  /**
   * 2 件に添える番号札（増分 8E の手直し。設計適合 S2-4）。渡されたときだけ、a・b それぞれの
   * **重なっていない部分** の中ほどに札を描く（行・ラジオの札と突き合わせるため）。
   */
  readonly tags?: { readonly a: string; readonly b: string };
}

/** 番号札の字の大きさ（CSS px）と色。下見の小ささでも読め、どの塗りの上でも見える縁取り。 */
export const PREVIEW_TAG_STYLE = { fontPx: 16, fill: '#000000', halo: '#ffffff' } as const;

// Preview labels are off (a tiny minimap should not crowd with text); the build
// still goes through U19 so the area FILL rules (穴透過・飛び地) are identical.
const PREVIEW_THRESHOLDS: LabelThresholds = {
  pointMinZoom: Number.POSITIVE_INFINITY,
  lineMinVisibleLengthPx: Number.POSITIVE_INFINITY,
  areaMinOccupancy: Number.POSITIVE_INFINITY,
};

/**
 * Build the minimap preview for ONE conflict (受け入れ基準 3). Reuses U19's
 * `buildFeaturePrimitives` for EVERY area so穴透過・飛び地独立 hold with the恒常
 * rule (no minimap-only fill). The描き分け is achieved purely by COLOUR role
 * (priority / remaining / overlap), never by changing ring structure (教訓 5.25 /
 * 5.29). Clipping/LOD are OFF so the tiny fitted view always shows the whole
 * neighbourhood. Pure: same inputs ⇒ same primitive列 + camera (教訓 5.41).
 *
 * Layering of the three roles (back→front):
 *   - before a priority is chosen: both features in neutral, then the overlap on
 *     top so the user sees where they collide;
 *   - after a priority is chosen: the priority feature WHOLE, the adjusted
 *     feature's REMAINING area, then the overlap (削られる領域) on top.
 */
export function buildConflictPreview(
  conflict: Conflict,
  shapes: ConflictShapes,
  options: PreviewOptions,
): ConflictPreview {
  const colors = options.colors ?? PREVIEW_COLORS;
  const sizes = options.sizes ?? DEFAULT_SCREEN_SIZES;
  const a: PreviewFace = { shape: shapes.aShape, world: shapes.aWorld };
  const b: PreviewFace = { shape: shapes.bShape, world: shapes.bWorld };
  const aFace = continuousFace(shapes.aShape, shapes.aWorld);
  const bFace = continuousFace(shapes.bShape, shapes.bWorld);
  const overlap = overlapFace(conflict, a, b);
  const bounds = facesBounds([aFace, bFace, overlap]);
  const camera = fitCameraToRect(bounds, options.viewport);
  const buildOpts: BuildOptions = {
    camera,
    viewport: options.viewport,
    sizes,
    thresholds: PREVIEW_THRESHOLDS,
    clip: false,
    lod: false,
  };

  const areas: EvaluatedArea[] = [];
  const { priorityFeatureId } = options;
  let remainingA: PreviewFace | undefined;
  let remainingB: PreviewFace | undefined;

  if (priorityFeatureId === undefined) {
    // No choice yet: show both features neutral + the overlap highlighted.
    areas.push(area('a', aFace, colors.neutral));
    areas.push(area('b', bFace, colors.neutral));
    areas.push(area('overlap', overlap, colors.overlap));
  } else {
    const keepA = priorityFeatureId === shapes.aFeatureId;
    const priority = keepA ? aFace : bFace;
    const remaining = keepA ? remainingFace(b, a) : remainingFace(a, b);
    if (keepA) remainingB = remaining;
    else remainingA = remaining;
    // Priority drawn first (kept whole), then the adjusted-remaining, then the
    // overlap (the削られる領域) on top so it reads as "this part is removed".
    areas.push(area('priority', priority, colors.priority));
    areas.push(area('remaining', remaining, colors.remaining));
    areas.push(area('overlap', overlap, colors.overlap));
  }

  const primitives = buildFeaturePrimitives(areas, buildOpts);
  if (options.tags === undefined) return { camera, primitives };
  const tagLabels: DrawPrimitive[] = [
    tagLabel(options.tags.a, remainingA ?? remainingFace(a, b), aFace),
    tagLabel(options.tags.b, remainingB ?? remainingFace(b, a), bFace),
  ].filter((p): p is DrawPrimitive => p !== undefined);
  return { camera, primitives: [...primitives, ...tagLabels] };
}

/** いちばん大きい（外接矩形の広い）片の外周。片が無ければ undefined。 */
function largestOuterRing(shape: GeoMultiPolygon): GeoMultiPolygon[number][number] | undefined {
  let best: GeoMultiPolygon[number][number] | undefined;
  let bestArea = -1;
  for (const polygon of shape) {
    const outer = polygon[0];
    if (outer === undefined || outer.length === 0) continue;
    const r = shapeRect([polygon]);
    const area = r === undefined ? 0 : (r.maxLon - r.minLon) * (r.maxLat - r.minLat);
    if (area > bestArea) {
      bestArea = area;
      best = outer;
    }
  }
  return best;
}

/** 札を置く点: いちばん大きい片の中ほど。片が無ければ undefined。 */
function tagPoint({ shape, world }: PreviewFace): { readonly lon: number; readonly lat: number } | undefined {
  if (world === undefined) {
    const ring = largestOuterRing(shape);
    return ring === undefined ? undefined : ringCentroid(ring);
  }
  if (world.length === 0) return undefined;
  const largest = world.reduce((best, piece) => (worldAreaDeg2([piece]) > worldAreaDeg2([best]) ? piece : best));
  return largest.outer.kind === WORLD_RING_KIND.Circling
    ? circlingLabelPoint(largest)
    : ringCentroid(oneTurnRings([largest])[0]![0]!);
}

/**
 * 番号札 1 枚。置き場所は、その面の **重なっていない部分** のいちばん大きい片の中ほど
 * （頂点の平均）。重なっていない部分が無ければ（相手にすっぽり入っている）面そのものの中ほど。
 */
function tagLabel(
  text: string,
  ownPart: PreviewFace,
  whole: PreviewFace,
): DrawPrimitive | undefined {
  const at = tagPoint(ownPart) ?? tagPoint(whole);
  if (at === undefined) return undefined;
  return {
    kind: 'label',
    at,
    text,
    fontPx: PREVIEW_TAG_STYLE.fontPx,
    fill: PREVIEW_TAG_STYLE.fill,
    halo: PREVIEW_TAG_STYLE.halo,
  };
}

/** Build one evaluated area draw-item (label off; selected styling unused). */
function area(id: string, { shape, world }: PreviewFace, fill: string): EvaluatedArea {
  return { kind: 'area', id, shape, ...(world === undefined ? {} : { world }), style: styleOf(fill), label: '', selected: false };
}
