// 重なりの小さい地図に描く内容を作る純粋関数。本体の地図と同じ `buildFeaturePrimitives` を
// 使うので、穴と飛び地も同じように描かれる。描画命令とカメラを返し、描画するのは `MinimapPreview`。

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

import {
  type ThinOverlapOptions,
  type ThinOverlapView,
  type ThinPiece,
  type ThinSide,
  thinOverlapPieces,
  thinOverlapView,
} from './thin-overlap';

/** 重なりの 2 件の形。呼び出し側が、重なりの年の状態から引いて渡す。 */
export interface ConflictShapes {
  readonly aFeatureId: FeatureId;
  readonly aShape: GeoMultiPolygon;
  /**
   * 世界を一周する輪がある面なら、その土地。描画と計算はこちらを使う。`aShape` には、
   * 1 周分に開いた範囲が入る。
   */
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

/** 小さい地図の色。 */
export const PREVIEW_COLORS = {
  /** 残す側。 */
  priority: '#2e7d32',
  /** 削られる側の、残る所。 */
  remaining: '#1565c0',
  /** 削られる所。 */
  overlap: '#c62828',
  /** 輪郭線。 */
  outline: '#333333',
  /** 残す側を選ぶ前の面。 */
  neutral: '#9e9e9e',
} as const;

function styleOf(fill: string): FeatureStyle {
  return { fill, stroke: PREVIEW_COLORS.outline, selectedColor: fill };
}

/** まわりに付ける余白の割合。 */
export const PREVIEW_PADDING_FRACTION = 0.15;

/** 範囲が収まるカメラを作る。大きさの無い範囲は、1° の幅とみなす。 */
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

const continuousFace = (shape: GeoMultiPolygon, world: WorldArea | undefined): PreviewFace =>
  world === undefined ? { shape: continuousPreviewShape(shape) } : { shape, world };

/**
 * 修復のときは、記録された経度のまま渡ってくるので、片ごとにつながった経度に直す。
 * 見つけた重なりは、もうつながった経度なので直さない。
 */
function continuousPreviewShape(shape: GeoMultiPolygon): GeoMultiPolygon {
  return shape.map((piece) => alignMultiPolygon([piece])[0]!);
}

/** 2 件の形と重なりが全部入る範囲。どれも空なら、(0,0) のまわりの 1°。 */
function facesBounds(faces: readonly PreviewFace[]): WorldRect {
  return coverWorldBounds(faces.flatMap(({ shape, world }) => (world === undefined ? boundsOfAreaParts(shape) : boundsOfWorldParts(world))))
    ?? { minLon: -0.5, minLat: -0.5, maxLon: 0.5, maxLat: 0.5 };
}

/**
 * 削られる面の残り。確定時と同じ差分計算を使う。ただし、共有頂点の接続や、より新しい年への
 * 反映までは再現しない。何も残らなければ空、計算できなければ元の面を返す。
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

/** `adjust` の残り。一周の輪がある組は、確定と同じ `world-ring/world-land.ts` で引く。 */
function remainingFace(adjust: PreviewFace, priority: PreviewFace): PreviewFace {
  if (adjust.world === undefined && priority.world === undefined) {
    return { shape: remainingArea(adjust.shape, priority.shape) };
  }
  const cut = subtractWorldLand(worldOf(adjust), worldOf(priority));
  if (cut.kind === 'empty') return { shape: [] };
  return cut.kind === 'ok' ? worldFace(cut.area) : adjust;
}

/** 重なりの土地。一周の輪がある組は、周の境目で切れない輪に直す。直せなければ、見つけた形のまま。 */
function overlapFace(conflict: Conflict, a: PreviewFace, b: PreviewFace): PreviewFace {
  if (a.world === undefined && b.world === undefined) return { shape: conflict.overlap };
  const common = combineWorldAreas(BOOLEAN_OP.Intersection, worldOf(a), worldOf(b));
  return common.ok ? worldFace(common.area) : { shape: conflict.overlap };
}

/** 描画の命令とカメラ。 */
export interface ConflictPreview {
  readonly camera: Camera;
  readonly primitives: readonly DrawPrimitive[];
}

/** 大きさなど。省けば本体の地図と同じ。 */
export interface PreviewOptions {
  readonly viewport: Viewport;
  /** 残す側。まだなら undefined。 */
  readonly priorityFeatureId: FeatureId | undefined;
  readonly sizes?: ScreenSizes;
  readonly colors?: typeof PREVIEW_COLORS;
  /** 2 件に付ける番号札。重なっていない所の中ほどに描く。 */
  readonly tags?: { readonly a: string; readonly b: string };
}

/** 番号札の字の大きさ（CSS px）と色。どの塗りの上でも読めるよう、縁を付ける。 */
export const PREVIEW_TAG_STYLE = { fontPx: 16, fill: '#000000', halo: '#ffffff' } as const;

// 小さいので、名前は描かない。
const PREVIEW_THRESHOLDS: LabelThresholds = {
  pointMinZoom: Number.POSITIVE_INFINITY,
  lineMinVisibleLengthPx: Number.POSITIVE_INFINITY,
  areaMinOccupancy: Number.POSITIVE_INFINITY,
};

/**
 * 小さい地図に描く中身を作る。本体の地図と同じ描き方で、色だけを変える。小さいので、
 * 画面の外の省略と間引きはしない。
 *
 * 残す側を選ぶ前は、両方の面を灰色で描く。選んだ後は、残す面の全体と、削られる面の残りを描く。
 * 重なりは、いつもいちばん上。
 */
export function buildConflictPreview(
  conflict: Conflict,
  shapes: ConflictShapes,
  options: PreviewOptions,
): ConflictPreview {
  const colors = options.colors ?? PREVIEW_COLORS;
  const sizes = options.sizes ?? DEFAULT_SCREEN_SIZES;
  const { a, b, aFace, bFace, overlap, camera } = previewFrame(conflict, shapes, options.viewport);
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
    areas.push(area('a', aFace, colors.neutral));
    areas.push(area('b', bFace, colors.neutral));
    areas.push(area('overlap', overlap, colors.overlap));
  } else {
    const keepA = priorityFeatureId === shapes.aFeatureId;
    const priority = keepA ? aFace : bFace;
    const remaining = keepA ? remainingFace(b, a) : remainingFace(a, b);
    if (keepA) remainingB = remaining;
    else remainingA = remaining;
    areas.push(area('priority', priority, colors.priority));
    areas.push(area('remaining', remaining, colors.remaining));
    areas.push(area('overlap', overlap, colors.overlap));
  }

  const faces = buildFeaturePrimitives(areas, buildOpts);
  const thin = thinPiecesOf(conflict, shapes, camera);
  const primitives = thin === null ? faces : [...faces, ...thinMarks(thin, camera, colors.overlap)];
  if (options.tags === undefined) return { camera, primitives };
  const tagLabels: DrawPrimitive[] = [
    tagLabel(options.tags.a, remainingA ?? remainingFace(a, b), aFace),
    tagLabel(options.tags.b, remainingB ?? remainingFace(b, a), bFace),
  ].filter((p): p is DrawPrimitive => p !== undefined);
  return { camera, primitives: [...primitives, ...tagLabels] };
}

/** 小さい地図に描く 2 件の形と重なり、それが全部入るカメラ。 */
interface PreviewFrame {
  readonly a: PreviewFace;
  readonly b: PreviewFace;
  readonly aFace: PreviewFace;
  readonly bFace: PreviewFace;
  readonly overlap: PreviewFace;
  readonly camera: Camera;
}

/**
 * 直前に作った枠。小さい地図と細い重なりの説明が同じ形から続けて作成するため、形ごとに 1 つ
 * 保持しておく。経度をそろえて範囲を測る処理は、頂点数に比例する時間がかかる。
 */
const lastFrames = new WeakMap<ConflictShapes, {
  readonly conflict: Conflict;
  readonly widthCss: number;
  readonly heightCss: number;
  readonly frame: PreviewFrame;
}>();

function previewFrame(conflict: Conflict, shapes: ConflictShapes, viewport: Viewport): PreviewFrame {
  const last = lastFrames.get(shapes);
  if (
    last !== undefined && last.conflict === conflict &&
    last.widthCss === viewport.widthCss && last.heightCss === viewport.heightCss
  ) {
    return last.frame;
  }
  const a: PreviewFace = { shape: shapes.aShape, world: shapes.aWorld };
  const b: PreviewFace = { shape: shapes.bShape, world: shapes.bWorld };
  const aFace = continuousFace(shapes.aShape, shapes.aWorld);
  const bFace = continuousFace(shapes.bShape, shapes.bWorld);
  const overlap = overlapFace(conflict, a, b);
  const camera = fitCameraToRect(facesBounds([aFace, bFace, overlap]), viewport);
  const frame: PreviewFrame = { a, b, aFace, bFace, overlap, camera };
  lastFrames.set(shapes, { conflict, widthCss: viewport.widthCss, heightCss: viewport.heightCss, frame });
  return frame;
}

/**
 * 小さい地図で見えない細さの重なりなら、その部分。世界を一周する輪がある組は、輪の種類ごとに測り
 * 方が違うので扱わない。
 */
function thinPiecesOf(conflict: Conflict, shapes: ConflictShapes, camera: Camera): readonly ThinPiece[] | null {
  if (shapes.aWorld !== undefined || shapes.bWorld !== undefined) return null;
  return thinOverlapPieces(conflict.overlap, camera.zoom);
}

/** 細い重なりの印の大きさ（CSS px）。線は重なりの輪郭に沿わせ、短い重なりは輪でも囲む。 */
export const THIN_MARK = {
  lineWidthPx: 3,
  haloWidthPx: 6,
  halo: '#ffffff',
  /** 重なりの長さがこれより短ければ、輪で囲む。 */
  circleBelowPx: 28,
  circleRadiusPx: 12,
  circleWidthPx: 2,
  circleHaloWidthPx: 4.5,
  circleSegments: 32,
} as const;

/** 細い重なりの位置を示す印。白い縁の上に、重なりの色で描く。 */
function thinMarks(pieces: readonly ThinPiece[], camera: Camera, stroke: string): DrawPrimitive[] {
  const halos: DrawPrimitive[] = [];
  const lines: DrawPrimitive[] = [];
  for (const piece of pieces) {
    const outline = [...piece.ring, piece.ring[0]!].map((p) => ({ lon: p.lon, lat: p.lat }));
    halos.push({ kind: 'line', points: outline, widthPx: THIN_MARK.haloWidthPx, stroke: THIN_MARK.halo });
    lines.push({ kind: 'line', points: outline, widthPx: THIN_MARK.lineWidthPx, stroke });
    if (piece.lengthDeg * camera.zoom >= THIN_MARK.circleBelowPx) continue;
    const radius = THIN_MARK.circleRadiusPx / camera.zoom;
    const circle = Array.from({ length: THIN_MARK.circleSegments + 1 }, (_, i) => {
      const angle = (2 * Math.PI * i) / THIN_MARK.circleSegments;
      return { lon: piece.center.x + radius * Math.cos(angle), lat: piece.center.y + radius * Math.sin(angle) };
    });
    halos.push({ kind: 'line', points: circle, widthPx: THIN_MARK.circleHaloWidthPx, stroke: THIN_MARK.halo });
    lines.push({ kind: 'line', points: circle, widthPx: THIN_MARK.circleWidthPx, stroke });
  }
  return [...halos, ...lines];
}

/** {@link buildThinOverlapView} に渡す値。 */
export interface ThinViewOptions extends Omit<ThinOverlapOptions, 'zoom' | 'drawn'> {
  /** 小さい地図の大きさ。印を付けるかどうかを、同じ倍率で決める。 */
  readonly viewport: Viewport;
  /** 追加ツールで描いている面。 */
  readonly drawnFeatureId?: FeatureId | undefined;
}

/**
 * 重なりが小さい地図で見えない細さなら、その説明に要る値（幅・拡大図・飛ばした頂点）を返す。
 * 普通の太さなら null。{@link buildConflictPreview} が印を付ける条件と同じ。
 */
export function buildThinOverlapView(
  conflict: Conflict,
  shapes: ConflictShapes,
  options: ThinViewOptions,
): ThinOverlapView | null {
  if (shapes.aWorld !== undefined || shapes.bWorld !== undefined) return null;
  const { aFace, bFace, camera } = previewFrame(conflict, shapes, options.viewport);
  const { drawnFeatureId } = options;
  const drawn: ThinSide | undefined =
    drawnFeatureId === undefined
      ? undefined
      : drawnFeatureId === shapes.aFeatureId ? 'a' : drawnFeatureId === shapes.bFeatureId ? 'b' : undefined;
  return thinOverlapView(conflict.overlap, aFace.shape, bFace.shape, {
    zoom: camera.zoom,
    figureWidthPx: options.figureWidthPx,
    geoParams: options.geoParams,
    mapMaxZoom: options.mapMaxZoom,
    drawn,
    withTags: options.withTags,
  });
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
 * 番号札。重なっていない部分のうち、いちばん大きい片の中央に置く。相手の面に完全に含まれている
 * 場合は、その面の中央に置く。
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

/** 面 1 つ分の描く中身。 */
function area(id: string, { shape, world }: PreviewFace, fill: string): EvaluatedArea {
  return { kind: 'area', id, shape, ...(world === undefined ? {} : { world }), style: styleOf(fill), label: '', selected: false };
}
