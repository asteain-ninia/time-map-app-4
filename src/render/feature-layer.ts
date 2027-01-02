// 今の年の地物の状態から、点・線・面とラベルの描画要素を作る。実際に描くのは
// `canvas2d-renderer.ts`。
//
// - 大きさ（点の半径・線の幅・ラベルの字）は画面上の px で、`ScreenSizes` にまとめる。
//   土地の形に合わせた面の名前だけは、地図と一緒に大きくなる。
// - 面は、領土・穴・飛び地の輪を全部まとめて 1 つの描画要素にする。even-odd で塗るので、穴は透け、
//   飛び地はつなぎの線なしに塗られる。
// - 塗り・輪郭は渡された形を表示倍率に応じて間引く。名前の位置・表示条件は間引く前の形で決める。
// - 渡された値は書き換えない。名前の移動の履歴だけは、渡されたときに書き込む。

import { pointIconOf, pointSizeOf, DEFAULT_POINT_ICON, DEFAULT_POINT_SIZE, type PointAppearance } from '../domain/point-appearance';
import { LONGITUDE_PERIOD } from '../domain/geo/seam';
import { isDrawableLineVertexCount } from '../domain/feature';
import type { GeoMultiPolygon, GeoRing } from '../domain/geometry/types';
import {
  circlingLabelPoint,
  developedRing,
  WORLD_RING_KIND,
  worldPieceOutline,
  type WorldArea,
  type WorldPiece,
} from '../domain/world-ring/world-ring';

import type { Camera, Viewport } from './camera';
import {
  centeredLabelsOverlap,
  labelHaloPx,
  labelWidthBoundPx,
  measureFixedLabel,
  wrappedHeightBoundPx,
  type MeasureLabel,
  type MeasuredLabel,
} from './label-extent';
import type {
  DrawPrimitive,
  LabelPrimitive,
  LinePrimitive,
  PlacedNamePrimitive,
  PointPrimitive,
  PolygonShapePrimitive,
  StrokeHalo,
  WorldShapeOutline,
} from './map-renderer';
import { DEFAULT_POINT_RADIUS_PX, pointMarkerRadiusPx } from './point-marker';
import { nameColors } from './name-color';
import { drawnName, namePlacementBounds, PLACED_NAME_MAX_FONT_PX, PLACED_NAME_MIN_FONT_PX, placedNamesOverlap, type PlacedName } from './name-placement';
import type { ShownName } from './name-reselect';
import { glyphSeatFitsAt, nameFitsView, visibleNameSeat, type NameBox } from './visible-area-name';
import { fixedNameHalfVisible } from './name-visibility';
import { lineNameSeatFitsAt, visibleLineNameSeat } from './visible-line-name';
import type { NameRelocationSession } from './name-pan-seat';
import { visibleLengthPx, visibleRingAreaPx, type WorldRect } from './visible-extent';
import type { WorldPoint } from './vtransform';
import { MAX_WRAP_REPLICAS, screenToWorld, toWorldPoint } from './vtransform';

/** 画面上の大きさ（CSS px）。拡大しても変わらない。 */
export interface ScreenSizes {
  /** 点マーカーの半径（CSS px）。 */
  readonly pointRadiusPx: number;
  /** 折れ線および面情報の外周線の幅（CSS px）。 */
  readonly strokeWidthPx: number;
  /** ラベルのフォントサイズ（CSS px）。 */
  readonly labelFontPx: number;
}

export const DEFAULT_SCREEN_SIZES: ScreenSizes = {
  pointRadiusPx: DEFAULT_POINT_RADIUS_PX,
  strokeWidthPx: 1.5,
  labelFontPx: 12,
};

// ラベルを表示する条件は、点（倍率）・線（見えている長さ）・面（画面を占める割合）で異なるため、
// 判定も 3 つに分ける。

/** ラベルを出す条件の値。設定から来る。この値以上で出す。 */
export interface LabelThresholds {
  /** 点のラベルを出す、最小の倍率。 */
  readonly pointMinZoom: number;
  /** 線のラベルを出す、画面に入っている長さ（px）。 */
  readonly lineMinVisibleLengthPx: number;
  /** 面のラベルを表示するための、画面を占める面積の割合（見えている輪の面積 ÷ 画面の面積）。 */
  readonly areaMinOccupancy: number;
}

export const DEFAULT_LABEL_THRESHOLDS: LabelThresholds = {
  pointMinZoom: 2,
  lineMinVisibleLengthPx: 40,
  areaMinOccupancy: 0.01,
};

// 描く地物の入力。今の年に無い地物は入っていない。集約地物の形も、もう計算してある。

/** 点情報と線情報の、解決済みの色。 */
export interface PointLineStyle {
  /** 選択していないときの色（面情報では塗りの色）。 */
  readonly fill: string;
  /** 選択時に代わりに使用する色。構造は変更しない。 */
  readonly selectedColor: string;
}

/** 面情報の、解決済みの色。 */
export interface FeatureStyle extends PointLineStyle {
  /** 面情報の外周線（境界）の色。 */
  readonly stroke: string;
}

/** 選択した時間における評価済みの点情報。 */
export interface EvaluatedPoint extends PointAppearance {
  readonly kind: 'point';
  readonly id: string;
  readonly at: WorldPoint;
  readonly style: PointLineStyle;
  /** ラベル文字列。空文字列のときは、しきい値を満たしてもラベルを描画しない。 */
  readonly label: string;
  readonly selected: boolean;
}

/** 選択した時間における評価済みの線情報。 */
export interface EvaluatedLine {
  readonly kind: 'line';
  readonly id: string;
  /** 連続する経度の頂点。 */
  readonly points: readonly WorldPoint[];
  readonly style: PointLineStyle;
  readonly label: string;
  readonly selected: boolean;
}

/** 地物の名前。 */
type NamePrimitive = LabelPrimitive | PlacedNamePrimitive;

/**
 * 選んだ地物から見た役割。選んだ面の輪郭に白い線を敷くときと、重なる名前のどれを残すかを
 * 決めるときに使う。
 */
export const SELECTION_ROLE = {
  Selected: 'selected',
  Ancestor: 'ancestor',
  Descendant: 'descendant',
} as const;

export type SelectionRole = (typeof SELECTION_ROLE)[keyof typeof SELECTION_ROLE];

/**
 * 面（末端地物か集約地物）。`shape` の要素は `[領土の輪, ...穴の輪]` で、飛び地は別の
 * 要素になる。
 */
export interface EvaluatedArea {
  readonly kind: 'area';
  readonly id: string;
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面だけにある、本当の土地。塗り・輪郭線・名前の位置はこちらで決め、
   * `shape`（1 周分だけ展開した輪。片の並びは同じ）は、範囲と画面を占める割合に使う。
   */
  readonly world?: WorldArea;
  readonly style: FeatureStyle;
  readonly label: string;
  /**
   * 選択の色で描くか。強調された地物でも真になるので、選んだ地物かどうかは
   * {@link selectionRole} で見る。
   */
  readonly selected: boolean;
  /** 選んだ地物と、その上位領域・下位領域にだけある。 */
  readonly selectionRole?: SelectionRole;
  /** 選んだ地物までの所属の段数。選んだ地物の上位領域だけに持たせる。 */
  readonly ancestorDistance?: number;
}

export type EvaluatedFeature = EvaluatedPoint | EvaluatedLine | EvaluatedArea;

/**
 * 画面に入っている世界座標の範囲。表示領域やカメラが正しくなければ（まだ測れていないとき）、
 * 世界全体を返す。
 *
 * 連続する経度のまま返す。±360° の写しは、{@link worldRectIntersectsViewWrapped} と描画器が
 * 扱う。
 */
export function viewportWorldRect(camera: Camera, viewport: Viewport): WorldRect {
  if (
    !Number.isFinite(viewport.widthCss) ||
    !Number.isFinite(viewport.heightCss) ||
    viewport.widthCss <= 0 ||
    viewport.heightCss <= 0 ||
    !Number.isFinite(camera.zoom) ||
    camera.zoom <= 0
  ) {
    return { minLon: -180, minLat: -90, maxLon: 180, maxLat: 90 };
  }
  const tl = screenToWorld({ x: 0, y: 0 }, camera, viewport);
  const br = screenToWorld({ x: viewport.widthCss, y: viewport.heightCss }, camera, viewport);
  return {
    minLon: Math.min(tl.lon, br.lon),
    maxLon: Math.max(tl.lon, br.lon),
    minLat: Math.min(tl.lat, br.lat),
    maxLat: Math.max(tl.lat, br.lat),
  };
}

/** `a` と `b` が重なるか境界で接するとき（境界を含む）に true を返す。 */
export function worldRectsIntersect(a: WorldRect, b: WorldRect): boolean {
  return a.minLon <= b.maxLon && a.maxLon >= b.minLon && a.minLat <= b.maxLat && a.maxLat >= b.minLat;
}

/**
 * 範囲 `a` のどれかの ±360° の写しが、`view` に掛かるか。世界を 1 周より多く移動した画面でも、
 * 写しの見えている地物を残すために使う。
 *
 * 写しを順に試さず、`view` の左端に届く最初の写しだけを調べる。
 *
 * 画面が広すぎるときは、描画器（`wrapTurnsForLonSpan`）が写しを描かず、元の位置だけを描く。
 * ここも同じ条件で元の位置だけを調べ、「残したのに描かれない」を防ぐ。
 */
export function worldRectIntersectsViewWrapped(a: WorldRect, view: WorldRect): boolean {
  // 緯度は周回させないため、最初に範囲外を除外してよくあるケースを高速に処理する。
  if (a.minLat > view.maxLat || a.maxLat < view.minLat) return false;
  // 描画器が描く複製の範囲（`wrapTurnsForLonSpan` と同じ式）。複製を描かなくなる条件を
  // 確認するためだけに使う。
  const minTurn = Math.ceil((view.minLon - a.maxLon) / LONGITUDE_PERIOD);
  const maxTurn = Math.floor((view.maxLon - a.minLon) / LONGITUDE_PERIOD);
  if (
    !Number.isSafeInteger(minTurn) ||
    !Number.isSafeInteger(maxTurn) ||
    maxTurn - minTurn >= MAX_WRAP_REPLICAS
  ) {
    // 描画が周回 `[0]` に縮退するため、元の位置の複製が見えている場合だけ残す。
    return worldRectsIntersect(a, view);
  }
  // 右端が `view` の左端に届く、最初の写し。
  const k = Math.ceil((view.minLon - a.maxLon) / LONGITUDE_PERIOD);
  const shiftedMinLon = a.minLon + k * LONGITUDE_PERIOD;
  // その複製の左端が表示領域の右端を超えていなければ重なっている。
  return shiftedMinLon <= view.maxLon;
}

/** 点の外接矩形。幅と高さは 0 だが、共通のクリッピング処理に通すために使う。 */
export function pointRect(at: WorldPoint): WorldRect {
  return { minLon: at.lon, maxLon: at.lon, minLat: at.lat, maxLat: at.lat };
}

// 形ごとの範囲のキャッシュ。全部の地物で毎フレーム必要だが、形は編集するまで変わらない。空の形の
// `undefined` も保存するので、`.has` で確認する。
const shapeRectCache = new WeakMap<GeoMultiPolygon, WorldRect | undefined>();
const pointsRectCache = new WeakMap<readonly WorldPoint[], WorldRect | undefined>();

/** 頂点列の外接矩形。空のときは `undefined` を返す。 */
export function pointsRect(points: readonly WorldPoint[]): WorldRect | undefined {
  if (pointsRectCache.has(points)) return pointsRectCache.get(points);
  const r = computePointsRect(points);
  pointsRectCache.set(points, r);
  return r;
}

function computePointsRect(points: readonly WorldPoint[]): WorldRect | undefined {
  let r: WorldRect | undefined;
  for (const p of points) {
    r =
      r === undefined
        ? { minLon: p.lon, maxLon: p.lon, minLat: p.lat, maxLat: p.lat }
        : {
            minLon: Math.min(r.minLon, p.lon),
            maxLon: Math.max(r.maxLon, p.lon),
            minLat: Math.min(r.minLat, p.lat),
            maxLat: Math.max(r.maxLat, p.lat),
          };
  }
  return r;
}

/** マルチポリゴン（すべてのリング）の外接矩形。空のときは `undefined` を返す。 */
export function shapeRect(shape: GeoMultiPolygon): WorldRect | undefined {
  if (shapeRectCache.has(shape)) return shapeRectCache.get(shape);
  const r = computeShapeRect(shape);
  shapeRectCache.set(shape, r);
  return r;
}

function computeShapeRect(shape: GeoMultiPolygon): WorldRect | undefined {
  let r: WorldRect | undefined;
  for (const piece of shape) {
    for (const ring of piece) {
      for (const c of ring) {
        r =
          r === undefined
            ? { minLon: c.lon, maxLon: c.lon, minLat: c.lat, maxLat: c.lat }
            : {
                minLon: Math.min(r.minLon, c.lon),
                maxLon: Math.max(r.maxLon, c.lon),
                minLat: Math.min(r.minLat, c.lat),
                maxLat: Math.max(r.maxLat, c.lat),
              };
      }
    }
  }
  return r;
}

/** 地物の形が画面に掛かるか。形が空なら偽。 */
export function featureIntersectsViewport(feature: EvaluatedFeature, view: WorldRect): boolean {
  switch (feature.kind) {
    case 'point':
      return worldRectIntersectsViewWrapped(pointRect(feature.at), view);
    case 'line': {
      const r = pointsRect(feature.points);
      return r !== undefined && worldRectIntersectsViewWrapped(r, view);
    }
    case 'area': {
      const r = shapeRect(feature.shape);
      return r !== undefined && worldRectIntersectsViewWrapped(r, view);
    }
    default:
      return assertNeverFeature(feature);
  }
}

/**
 * 画面の範囲を、点の半径・線の幅の半分・ラベルの余裕の分だけ広げる。端で一部だけ見えている
 * 地物が、急に消えないようにするため。
 */
export function inflateViewRect(
  view: WorldRect,
  sizes: ScreenSizes,
  zoom: number,
): WorldRect {
  if (!Number.isFinite(zoom) || zoom <= 0) return view;
  // 画面のすぐ外に基準点があるラベルを除外しないための、大まかな余白（px）。
  const LABEL_BOUND_PX = 64;
  const marginPx = Math.max(
    sizes.pointRadiusPx,
    sizes.strokeWidthPx / 2,
    LABEL_BOUND_PX,
  );
  const marginDeg = marginPx / zoom;
  return {
    minLon: view.minLon - marginDeg,
    maxLon: view.maxLon + marginDeg,
    minLat: view.minLat - marginDeg,
    maxLat: view.maxLat + marginDeg,
  };
}

/**
 * 倍率（1 度あたりの CSS px）から間引く距離（度）を決める。
 * 各段の上限倍率でも 0.5 CSS px 以下に抑える。段を固定することで、同じ倍率の範囲内では
 * 描画用の輪を使い回せる。16 より大きい倍率では間引かない。
 */
export function lodToleranceForZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0 || zoom > 16) return 0;
  if (zoom <= 1) return 0.5;
  if (zoom <= 2) return 0.25;
  if (zoom <= 4) return 0.125;
  if (zoom <= 8) return 0.0625;
  return 0.03125;
}

/**
 * 元の輪と間引いた線分の距離が `toleranceDeg` 以下の区間をまとめる。先頭と末尾は残し、3 点より少なくはしない。
 *
 * 外周と穴を別々に、距離だけで間引くので、共有境界の残る頂点が同じになるとは限らず、
 * 自己交差しないとも限らない。間引く距離を画面上で 0.5 CSS px 以下に抑える。
 *
 * 0 なら、渡された輪をそのまま返す。
 */
export function simplifyRing(ring: GeoRing, toleranceDeg: number): GeoRing {
  if (!Number.isFinite(toleranceDeg) || toleranceDeg <= 0 || ring.length <= 3) return ring;
  if (ring.some(({ lon, lat }) => !Number.isFinite(lon) || !Number.isFinite(lat))) return ring;
  const tol2 = toleranceDeg * toleranceDeg;
  const last = ring.length - 1;
  // 通常の輪は終点を重ねて持たない。同じ座標で閉じた輪は、3 点にして面を失うことを避ける。
  if (ring[0]!.lon === ring[last]!.lon && ring[0]!.lat === ring[last]!.lat) return ring;
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[last] = 1;
  const stack: [number, number][] = [[0, last]];
  let budget = 16 * ring.length;
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end <= start + 1) continue;
    if (budget < end - start - 1) {
      // 未検査の区間は、距離の判定だけで 1 回走査して間引く。省いた点は直前の残した点から tol
      // 以内に収まる。次の残した点までの最後の元の辺と、間引いた後の辺を同じ割合でたどれば、
      // 逆向きの距離も tol 以内に収まる。
      let anchor = ring[start]!;
      for (let i = start + 1; i < end; i += 1) {
        const p = ring[i]!;
        const dx = p.lon - anchor.lon;
        const dy = p.lat - anchor.lat;
        if (dx * dx + dy * dy >= tol2) {
          keep[i] = 1;
          anchor = p;
        }
      }
      continue;
    }
    budget -= end - start - 1;
    const a = ring[start]!;
    const b = ring[end]!;
    const dx = b.lon - a.lon;
    const dy = b.lat - a.lat;
    const norm = dx * dx + dy * dy;
    const whole = start === 0 && end === last;
    let max = -1;
    let split = -1;
    let offLineMax = -1;
    let offLine = -1;
    for (let i = start + 1; i < end; i += 1) {
      const p = ring[i]!;
      const x = p.lon - a.lon;
      const y = p.lat - a.lat;
      const t = norm === 0 ? 0 : Math.max(0, Math.min(1, (x * dx + y * dy) / norm));
      const ex = x - t * dx;
      const ey = y - t * dy;
      const d2 = ex * ex + ey * ey;
      if (d2 > max) {
        max = d2;
        split = i;
      }
      if (whole && x * dy !== y * dx && d2 > offLineMax) {
        offLineMax = d2;
        offLine = i;
      }
    }
    if (split >= 0 && (max > tol2 || whole)) {
      // 全体が 1 本に収まっても、一番遠い元の点を残す。端の延長線上の点が一番遠い場合、
      // 元の輪が一直線でなければ、面積を失わないよう線の外の点を選ぶ。
      if (whole && offLine >= 0) {
        const p = ring[split]!;
        if ((p.lon - a.lon) * dy === (p.lat - a.lat) * dx) split = offLine;
      }
      // 始点・終点がほぼ同じ場所にあり、全体が tol 内の細かな輪では、3 点にしても
      // ほとんど面積が無いことがある。端の距離が輪の大きさの 1/4 以下、3 点の面積が元の
      // 面積の 1/8 未満なら、同じ向きで面積が最も大きくなる元の点をもう 1 点残す。
      // 一度の走査だけで選び、普通の輪と、まっすぐな海岸線には行わない。
      let fourth = -1;
      if (whole && max <= tol2 && norm <= max / 16 && offLine >= 0) {
        const p = ring[split]!;
        const px = p.lon - a.lon;
        const py = p.lat - a.lat;
        const triangle = px * dy - py * dx;
        let area = 0;
        let previousX = 0;
        let previousY = 0;
        let minArea = triangle;
        let maxArea = triangle;
        let minAt = -1;
        let maxAt = -1;
        for (let i = start + 1; i < end; i += 1) {
          const q = ring[i]!;
          const x = q.lon - a.lon;
          const y = q.lat - a.lat;
          area += previousX * y - previousY * x;
          previousX = x;
          previousY = y;
          if (i === split) continue;
          const four = i < split
            ? x * py - y * px + triangle
            : px * y - py * x + x * dy - y * dx;
          if (four > maxArea) { maxArea = four; maxAt = i; }
          if (four < minArea) { minArea = four; minAt = i; }
        }
        area += previousX * dy - previousY * dx;
        if (Math.abs(triangle) * 8 < Math.abs(area)) {
          if (area > 0 && maxArea > Math.abs(triangle)) fourth = maxAt;
          if (area < 0 && -minArea > Math.abs(triangle)) fourth = minAt;
        }
      }
      keep[split] = 1;
      // 3 点または 4 点にするために選んだ点でも、各区間は通常の区間として検査する。
      // 追加した辺に対して反対側の点が tol より遠くなることがあるので、点を足しただけで済ませない。
      if (fourth < 0) stack.push([start, split], [split, end]);
      else {
        keep[fourth] = 1;
        const first = Math.min(split, fourth);
        const second = Math.max(split, fourth);
        stack.push([start, first], [first, second], [second, end]);
      }
    }
  }
  const kept = ring.filter((_, i) => keep[i] !== 0);
  return kept.length < 3 ? ring : kept;
}

// 固定文字名の元の位置。塗りの間引きの段を変えても、輪の頂点の平均は変えない。
const fixedNameCentroidCache = new WeakMap<GeoRing, WorldPoint>();
function fixedNameCentroid(ring: GeoRing): WorldPoint {
  let centroid = fixedNameCentroidCache.get(ring);
  if (centroid === undefined) {
    centroid = ringCentroid(ring);
    fixedNameCentroidCache.set(ring, centroid);
  }
  return centroid;
}

// 一周する片の名前は、元の土地の幅を測る。間引きの段とは別に、同じ片なら位置を使い回す。
const worldNameAtCache = new WeakMap<WorldPiece, WorldPoint>();
function fixedWorldNameAt(piece: WorldPiece): WorldPoint {
  let at = worldNameAtCache.get(piece);
  if (at === undefined) {
    at = piece.outer.kind === WORLD_RING_KIND.Circling
      ? circlingLabelPoint(piece)
      : fixedNameCentroid(developedRing(piece.outer));
    worldNameAtCache.set(piece, at);
  }
  return at;
}

/** 点のラベルを出すか。 */
export function pointLabelVisible(zoom: number, thresholds: LabelThresholds): boolean {
  return zoom >= thresholds.pointMinZoom;
}

/** 線のラベルを出すか。 */
export function lineLabelVisible(
  points: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
  thresholds: LabelThresholds,
): boolean {
  const bounds = pointsRect(points);
  return bounds !== undefined && visibleLengthPx(points, bounds, camera, viewport) >= thresholds.lineMinVisibleLengthPx;
}

// 固定名の表示判定は元の輪で測る。同じ画面で再描画する間は、輪の面積を計算し直さない。
const ringOccupancyCache = new WeakMap<readonly WorldPoint[], {
  readonly centerLon: number | undefined;
  readonly centerLat: number;
  readonly zoom: number;
  readonly width: number;
  readonly height: number;
  readonly value: number;
}>();

/** 輪が画面を占める割合。見えている面積 ÷ 画面の面積。画面の面積が 0 以下なら 0。 */
export function ringOccupancy(
  ring: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
): number {
  const vpArea = viewport.widthCss * viewport.heightCss;
  const bounds = pointsRect(ring);
  if (!Number.isFinite(vpArea) || vpArea <= 0 || bounds === undefined) return 0;
  // 一周以上見える画面では visibleRingAreaPx が経度を切らずに測るので、水平方向の移動では同じ値になる。
  const half = viewport.widthCss / 2 / camera.zoom;
  const wholeLongitude = Number.isFinite(camera.zoom) && camera.zoom > 0 &&
    (camera.centerLon + half) - (camera.centerLon - half) >= LONGITUDE_PERIOD;
  const centerLon = wholeLongitude ? undefined : camera.centerLon;
  const cached = ringOccupancyCache.get(ring);
  if (cached !== undefined && cached.centerLon === centerLon && cached.centerLat === camera.centerLat &&
    cached.zoom === camera.zoom && cached.width === viewport.widthCss && cached.height === viewport.heightCss) {
    return cached.value;
  }
  const value = visibleRingAreaPx(ring, bounds, camera, viewport) / vpArea;
  ringOccupancyCache.set(ring, {
    centerLon, centerLat: camera.centerLat, zoom: camera.zoom,
    width: viewport.widthCss, height: viewport.heightCss, value,
  });
  return value;
}

/** 面の輪のラベルを出すか。 */
export function areaRingLabelVisible(
  ring: readonly WorldPoint[],
  camera: Camera,
  viewport: Viewport,
  thresholds: LabelThresholds,
): boolean {
  // 占有率は 0 以上。しきい値が 0 なら面積を測らなくても判定できる。
  if (thresholds.areaMinOccupancy <= 0 && Number.isFinite(camera.zoom)) return true;
  // 縮小した地図では、名前を出さない小さな輪がほとんど。範囲の全体でも足りなければ、
  // 頂点を調べない。
  const bounds = pointsRect(ring);
  if (bounds === undefined) return thresholds.areaMinOccupancy <= 0;
  const boundsPx = (bounds.maxLon - bounds.minLon) * (bounds.maxLat - bounds.minLat) * camera.zoom ** 2;
  if (boundsPx < thresholds.areaMinOccupancy * viewport.widthCss * viewport.heightCss) return false;
  return ringOccupancy(ring, camera, viewport) >= thresholds.areaMinOccupancy;
}

/** 輪の頂点の平均。ラベルを置く所に使う。空の輪でも有限の値を返す。 */
export function ringCentroid(ring: GeoRing): WorldPoint {
  if (ring.length === 0) return { lon: 0, lat: 0 };
  let lon = 0;
  let lat = 0;
  for (const c of ring) {
    lon += c.lon;
    lat += c.lat;
  }
  return { lon: lon / ring.length, lat: lat / ring.length };
}

/** 1 フレームの描画に要る入力。 */
export interface BuildOptions {
  /** 一定の大きさで描くラベルを、描画時と同じフォントで計測する。省略すると文字幅から見積もる。 */
  readonly measureLabel?: MeasureLabel | undefined;
  readonly camera: Camera;
  readonly viewport: Viewport;
  readonly sizes: ScreenSizes;
  readonly thresholds: LabelThresholds;
  /** 画面の外の地物を省くか。既定は省く。省かないのは、時間を比べるときだけ。 */
  readonly clip?: boolean;
  /** 塗り・輪郭の頂点を倍率に合わせて間引くか。名前には使わない。既定は間引く。 */
  readonly lod?: boolean;
  /**
   * 面の名前を土地の形に合わせて大きく描くときの配置。無ければ、領土の輪の中央に同じ大きさで描く。
   * 字が `minFontDeg`（度）に届かないときと、まだ決まっていないときは null。
   */
  readonly placeAreaName?: (area: EvaluatedArea, minFontDeg: number) => PlacedName | null;
  /**
   * `placeAreaName` の代わりに描く名前。見えている土地に合わせて選び直した配置と、切り替え途中の
   * 状態を返す。無ければ `placeAreaName` のまま。
   */
  readonly shownAreaNames?: (area: EvaluatedArea, whole: PlacedName) => readonly ShownName[];
  /** 地図ホストごとの、面と線の固定サイズの名前の直前の移動履歴。省略すると各画面を独立に組み立てる。 */
  readonly nameRelocations?: NameRelocationSession;
}

/**
 * 地物を塗っている色。選択中なら `selectedColor`、そうでなければ `fill`。E2E テストが確認する色も、
 * ここから取得する。
 */
export function activeColor(style: PointLineStyle, selected: boolean): string {
  return selected ? style.selectedColor : style.fill;
}

/**
 * 選んだ面の輪郭。塗りだけでは、下の絵や隣の面と近い色のときに見分けにくいので、線を太くし、
 * 下に白い線を敷く。幅は CSS px。
 */
const SELECTED_STROKE_EXTRA_PX = 1;
const SELECTED_STROKE_HALO: StrokeHalo = { color: 'rgba(255, 255, 255, 0.9)', widthPx: 5.5 };

/**
 * 名前の文字と縁取りの色。地物の色にすると、その面の上で読めないので、どの地物でも濃い文字に
 * 明るい縁取りにする。
 */
const LABEL_FILL = '#1a1a1a';
const LABEL_HALO = 'rgba(255, 255, 255, 0.9)';

/**
 * 点の印の縁から名前までの間隔（CSS px）。選んだ頂点の輪（`edit-handles-layer.ts`）の外側に
 * 置く。
 */
const POINT_LABEL_GAP_PX = 6;

/** 点の位置から名前の左端までの距離（CSS px）。 */
function pointLabelOffsetPx(sizes: ScreenSizes, point?: PointAppearance): number {
  return pointMarkerRadiusPx(point?.pointSize, sizes.pointRadiusPx) + POINT_LABEL_GAP_PX;
}

function fixedName(
  text: string,
  opts: BuildOptions,
  measured: MeasuredLabel = (opts.measureLabel ?? measureFixedLabel)(text, opts.sizes.labelFontPx),
): Omit<LabelPrimitive, 'kind' | 'at'> {
  const fontPx = opts.sizes.labelFontPx;
  const { wrapped } = measured;
  return { text, fontPx, fill: LABEL_FILL, halo: LABEL_HALO, ...(wrapped && { wrapped }) };
}

/** 点 1 つの描画要素。印の後にラベルを入れる。 */
function buildPointPrimitives(
  f: EvaluatedPoint,
  opts: BuildOptions,
): DrawPrimitive[] {
  const fill = activeColor(f.style, f.selected);
  const icon = pointIconOf(f);
  const marker: PointPrimitive = {
    kind: 'point',
    at: f.at,
    radiusPx: pointMarkerRadiusPx(f.pointSize, opts.sizes.pointRadiusPx),
    ...(icon === DEFAULT_POINT_ICON && pointSizeOf(f) === DEFAULT_POINT_SIZE ? {} : { icon }),
    fill,
  };
  const out: DrawPrimitive[] = [marker];
  if (f.label !== '' && pointLabelVisible(opts.camera.zoom, opts.thresholds)) {
    out.push({
      kind: 'label',
      at: f.at,
      ...fixedName(f.label, opts),
      offsetPx: { x: pointLabelOffsetPx(opts.sizes, f), y: 0 },
      baseline: 'middle',
    } satisfies LabelPrimitive);
  }
  return out;
}

/** 1 つの線情報の描画要素（折れ線と条件付きのラベル）を作成する。 */
function buildLinePrimitives(f: EvaluatedLine, opts: BuildOptions): DrawPrimitive[] {
  // 2 点に満たない線は描かない。当たり判定と同じ述語を使う。
  if (!isDrawableLineVertexCount(f.points.length)) return [];
  const stroke = activeColor(f.style, f.selected);
  const line: LinePrimitive = {
    kind: 'line',
    points: f.points,
    widthPx: opts.sizes.strokeWidthPx,
    stroke,
  };
  const out: DrawPrimitive[] = [line];
  if (
    f.label !== '' &&
    lineLabelVisible(f.points, opts.camera, opts.viewport, opts.thresholds)
  ) {
    const measured = (opts.measureLabel ?? measureFixedLabel)(f.label, opts.sizes.labelFontPx);
    const name = fixedName(f.label, opts, measured);
    out.push({
      kind: 'label',
      at: lineNameAt(f, name, measured.widthPx, opts),
      ...name,
    } satisfies LabelPrimitive);
  }
  return out;
}

/** 文字の基準線から下に出る部分（g や y の尾）の高さ。文字サイズに対する割合。 */
const DESCENT = 0.25;

/**
 * 線の名前を置く位置。中央の頂点に配置し、そこで名前の全体が画面に収まらなければ、表示されている
 * 線のそばへ移動する。
 */
function lineNameAt(f: EvaluatedLine, name: ReturnType<typeof fixedName>, widthPx: number, opts: BuildOptions): WorldPoint {
  const preferred = f.points[Math.floor(f.points.length / 2)]!;
  const { zoom } = opts.camera;
  const view = viewportWorldRect(opts.camera, opts.viewport);
  const halo = labelHaloPx(name.fontPx);
  // 線の名前は、配置位置から右と上へ伸びる。2 行の場合は、配置位置の上下へ半行ずつずれる。
  const half = (name.wrapped?.pitchPx ?? 0) / 2;
  const box: NameBox = {
    left: -halo, right: widthPx + halo, top: -half - name.fontPx - halo, bottom: half + name.fontPx * DESCENT + halo,
  };
  const bounds = pointsRect(f.points);
  if (bounds === undefined || nameFitsView(preferred, box, view, zoom)) return preferred;
  const key = `line:${f.id}`;
  const previous = opts.nameRelocations?.last(key, f.label, f.points);
  const chosen = previous !== undefined && lineNameSeatFitsAt(previous.at, box, view, zoom, f.points, bounds)
    ? previous.at : visibleLineNameSeat(preferred, box, view, zoom, f.points, bounds);
  if (chosen === undefined) return preferred;
  opts.nameRelocations?.keep(key, { at: chosen, name: f.label, shape: f.points });
  return chosen;
}

/** 輪の頂点を、描画器の型に写す。 */
function ringToWorldPoints(ring: GeoRing): WorldPoint[] {
  return ring.map(toWorldPoint);
}

// 間引いた後の頂点のキャッシュ。元の輪と間引く距離の組で参照する。編集されない限り、輪は同じ参照で
// 渡される。間引く距離は数通りしか無いため、増え続けない。
const ringWorldPointsCache = new WeakMap<GeoRing, Map<number, WorldPoint[]>>();

/** 輪を間引いて、描画器の型に写す。同じ輪と距離なら、同じ配列を返す。 */
function simplifiedRingWorldPoints(ring: GeoRing, toleranceDeg: number): WorldPoint[] {
  let byTol = ringWorldPointsCache.get(ring);
  if (byTol === undefined) {
    byTol = new Map();
    ringWorldPointsCache.set(ring, byTol);
  }
  const cached = byTol.get(toleranceDeg);
  if (cached !== undefined) return cached;
  const points = ringToWorldPoints(simplifyRing(ring, toleranceDeg));
  byTol.set(toleranceDeg, points);
  return points;
}

/** {@link drawablePieces} の控え。 */
const drawablePiecesCache = new WeakMap<GeoMultiPolygon, Map<number, WorldPoint[][][]>>();

/**
 * 間引いた輪を、片ごとにまとめる。描ける輪が 1 つも無い片は除く。
 *
 * 形が変わらなければ同じ配列を返す。`shape-layer.ts` は、参照が同じなら前のフレームの絵を使い
 * 回す。
 */
function drawablePieces(shape: GeoMultiPolygon, toleranceDeg: number): WorldPoint[][][] {
  let byTol = drawablePiecesCache.get(shape);
  if (byTol === undefined) {
    byTol = new Map();
    drawablePiecesCache.set(shape, byTol);
  }
  let pieces = byTol.get(toleranceDeg);
  if (pieces === undefined) {
    pieces = shape
      .map((piece) => piece.map((ring) => simplifiedRingWorldPoints(ring, toleranceDeg)))
      .filter((piece) => piece.some((ring) => ring.length >= 3));
    byTol.set(toleranceDeg, pieces);
  }
  return pieces;
}

/** 世界を一周する輪を持つ面の描く形。 */
interface WorldParts {
  readonly outline: WorldShapeOutline;
}

/** {@link worldParts} の控え。変わらない面には、同じ参照を返す。 */
const worldPartsCache = new WeakMap<WorldArea, Map<number, WorldParts>>();

/**
 * 世界を一周する輪を持つ面を、間引いて描画用の形にする。塗りと枠線は同じ点を使う。海岸線は両端を
 * 残すので、周の境目は途切れない。極の線で切れた枠線は、間引かない。
 */
function worldParts(area: WorldArea, toleranceDeg: number): WorldParts {
  let byTol = worldPartsCache.get(area);
  if (byTol === undefined) {
    byTol = new Map();
    worldPartsCache.set(area, byTol);
  }
  const cached = byTol.get(toleranceDeg);
  if (cached !== undefined) return cached;
  const simple = (ring: GeoRing): WorldPoint[] => simplifiedRingWorldPoints(ring, toleranceDeg);
  const outlines = area.map(worldPieceOutline);
  const rings = outlines.flatMap((piece) =>
    piece.rings.map(({ points, lines }) => {
      const closed = lines.length === 1 && lines[0]!.closed;
      const drawn = closed ? simple(points) : ringToWorldPoints(points);
      return { drawn, lines: closed ? [{ points: drawn, closed }] : lines };
    }),
  );
  const parts: WorldParts = {
    outline: {
      bands: outlines.flatMap(({ bands }) =>
        bands.map((band) => ({ ...band, coast: simple(band.coast), to: typeof band.to === 'number' ? band.to : simple(band.to) })),
      ),
      rings: rings.map(({ drawn }) => drawn),
      lines: rings.flatMap(({ lines }) => lines),
    },
  };
  byTol.set(toleranceDeg, parts);
  return parts;
}

/** 世界を一周する輪を持つ面を、間引かずに描画用の形にする。ツールの対象を強調するときに使う。 */
export function worldShapeOutline(area: WorldArea): WorldShapeOutline {
  return worldParts(area, 0).outline;
}

/**
 * 面 1 つの描画要素。輪を全部まとめて 1 つにし、選んでいるときは色と輪郭の太さだけを変える。
 *
 * ラベルは、領土の輪ごと（飛び地も）に、画面を占める割合が足りるときだけ付ける。穴には付けない。
 * 土地の形に合わせて描くときは、地物ごとに 1 つの名前にし、字の大きさだけで出すかを決める。
 */
function buildAreaPrimitives(f: EvaluatedArea, opts: BuildOptions): DrawPrimitive[] {
  const useLod = opts.lod ?? true;
  const tol = useLod ? lodToleranceForZoom(opts.camera.zoom) : 0;
  // 一周する輪を持つ面の `pieces` は、範囲だけに使う。間引いて縮むと、画面の端の周を描き落とす。
  const pieces = drawablePieces(f.shape, f.world === undefined ? tol : 0);
  if (pieces.length === 0) return [];
  const world = f.world === undefined ? undefined : worldParts(f.world, tol);

  const color = activeColor(f.style, f.selected);
  // 強調された面にも付けると、どれを選んでいるのかが見分けられない。
  const picked = f.selectionRole === SELECTION_ROLE.Selected;
  const shapePrim: PolygonShapePrimitive = {
    kind: 'shape',
    pieces,
    ...(world === undefined ? {} : { world: world.outline }),
    fill: color,
    stroke: f.style.stroke,
    strokeWidthPx: opts.sizes.strokeWidthPx + (picked ? SELECTED_STROKE_EXTRA_PX : 0),
    ...(picked ? { strokeHalo: SELECTED_STROKE_HALO } : {}),
  };
  const out: DrawPrimitive[] = [shapePrim];

  if (f.label !== '' && opts.placeAreaName !== undefined) {
    const { zoom } = opts.camera;
    const name = opts.placeAreaName(f, PLACED_NAME_MIN_FONT_PX / zoom);
    const shown = name === null ? [] : opts.shownAreaNames?.(f, name) ?? [{ name, opacity: 1, leaving: false }];
    for (const { name: uncapped, opacity, leaving } of shown) {
      if (uncapped.fontDeg * zoom < PLACED_NAME_MIN_FONT_PX) continue;
      out.push({
        kind: 'placedName',
        ...drawnName(uncapped, zoom),
        uncapped,
        ...nameColors(color, f.style.stroke),
        ...(opacity < 1 ? { opacity } : {}),
        ...(leaving ? { leaving } : {}),
      } satisfies PlacedNamePrimitive);
    }
  } else if (f.label !== '') {
    // 各片の先頭の輪が領土。飛び地も別の片なので、それぞれにラベルが付く。
    // 表示するか・どこに置くかは、塗りに使う輪ではなく元の片から決める。
    for (const [i, piece] of f.shape.entries()) {
      const territory = piece[0];
      if (territory === undefined || territory.length < 3) continue;
      if (areaRingLabelVisible(territory, opts.camera, opts.viewport, opts.thresholds)) {
        const worldPiece = f.world?.[i];
        const preferred = worldPiece === undefined ? fixedNameCentroid(territory) : fixedWorldNameAt(worldPiece);
        const measured = (opts.measureLabel ?? measureFixedLabel)(f.label, opts.sizes.labelFontPx);
        const name = fixedName(f.label, opts, measured);
        const { zoom } = opts.camera;
        const view = viewportWorldRect(opts.camera, opts.viewport);
        const width = measured.widthPx / 2;
        const height = (name.wrapped?.heightPx ?? name.fontPx) / 2;
        const halo = labelHaloPx(name.fontPx);
        const box: NameBox = { left: -width - halo, right: width + halo, top: -height - halo, bottom: height + halo };
        const key = `fixed:${f.id}:${i}`;
        const previous = opts.nameRelocations?.last(key, f.label, f.shape, f.world);
        // 名前を移す先は描画用の間引いた輪ではなく、元の土地の上で探す。
        const land = [piece];
        const landWorld = worldPiece === undefined ? undefined : [worldPiece];
        let at = preferred;
        if (!nameFitsView(preferred, box, view, zoom) && !fixedNameHalfVisible(preferred, measured, name.fontPx, view, zoom, previous === undefined ? 0.5 : 0.6)) {
          const prior = previous !== undefined && glyphSeatFitsAt(previous.at, box, [{ x:0,y:0,box }], view, zoom, land, landWorld)
            ? previous.at : undefined;
          // 縮小で文字が土地からはみ出したら、直前の位置の近くへ寄せる。元の位置から探し直すと、調べる緯線が画面と
          // 一緒に動くため、見つかる位置がフレームごとに変わって往復する。画面から出たときは、元の位置に近い側へ置き
          // 直す。
          const near = prior === undefined && previous !== undefined && nameFitsView(previous.at, box, view, zoom)
            ? visibleNameSeat(previous.at, box, view, zoom, land, landWorld) : undefined;
          const chosen = prior ?? near ?? visibleNameSeat(preferred, box, view, zoom, land, landWorld);
          at = chosen ?? preferred;
          if (chosen !== undefined) opts.nameRelocations?.keep(key, { at:chosen, name:f.label, shape:f.shape,
            ...(f.world === undefined ? {} : { world:f.world }) });
        }
        out.push({
          kind: 'label',
          at,
          ...name,
          align: 'center',
          baseline: 'middle',
        } satisfies LabelPrimitive);
      }
    }
  }
  return out;
}

/** 地物を残すかを決める範囲。画面の範囲を、はみ出して描く分だけ広げたもの。 */
export function clipViewRect(camera: Camera, viewport: Viewport, sizes: ScreenSizes): WorldRect {
  return inflateViewRect(viewportWorldRect(camera, viewport), sizes, camera.zoom);
}

/**
 * 画面に掛かる地物だけを残す。{@link buildFeaturePrimitives} も、E2E で確認する地物の数も、これを
 * 使う。画面のすぐ外の地物が残るのはよいが、写しの見えている地物を落としてはならない。
 */
export function selectVisibleFeatures(
  features: readonly EvaluatedFeature[],
  camera: Camera,
  viewport: Viewport,
  sizes: ScreenSizes,
  clip = true,
  fitNames = false,
): readonly EvaluatedFeature[] {
  if (!clip) return features;
  const view = clipViewRect(camera, viewport, sizes);
  return features.filter(
    (f) => featureIntersectsViewport(f, view) || nameReachesViewport(f, view, sizes, camera.zoom, fitNames),
  );
}

/**
 * 地物が画面の外でも、名前が画面に届くか。点の名前は右へ、面の名前は輪の中心から左右へ伸びる。
 * 線の名前は、線が画面に入っていなければ出さない（{@link lineLabelVisible}）。
 */
function nameReachesViewport(
  f: EvaluatedFeature,
  view: WorldRect,
  sizes: ScreenSizes,
  zoom: number,
  fitNames: boolean,
): boolean {
  if (f.kind === 'line' || f.label === '' || !Number.isFinite(zoom) || zoom <= 0) return false;
  const body = f.kind === 'point' ? pointRect(f.at) : shapeRect(f.shape);
  if (body === undefined) return false;
  // 画面の外の名前は数が多いので測らず、上限の寸法で比べる。
  const width = labelWidthBoundPx(f.label, sizes.labelFontPx);
  const halfHeight = wrappedHeightBoundPx(f.label, sizes.labelFontPx) / (2 * zoom);
  const left = f.kind === 'area' ? width / 2 : 0;
  const right = f.kind === 'area' ? width / 2 : width + pointLabelOffsetPx(sizes, f);
  if (worldRectIntersectsViewWrapped(
    {
      minLon: body.minLon - left / zoom,
      maxLon: body.maxLon + right / zoom,
      minLat: body.minLat - halfHeight,
      maxLat: body.maxLat + halfHeight,
    },
    view,
  )) return true;
  // 土地に合わせた名前は、日付変更線をまたぐ島を同じ周に寄せて置く。範囲の判定では落ちる島の間も、
  // 名前を置く候補として残す。
  if (!fitNames || f.kind !== 'area' || f.shape.length < 2) return false;
  const bounds = namePlacementBounds(f.shape);
  if (bounds === undefined) return false;
  const margin = 2 * PLACED_NAME_MAX_FONT_PX / zoom;
  return worldRectIntersectsViewWrapped({
    minLon: bounds.minX - margin, maxLon: bounds.maxX + margin,
    minLat: -bounds.maxY - margin, maxLat: -bounds.minY + margin,
  }, view);
}

/**
 * 描画要素を、面・線・点・ラベルの順に並べて作る。ラベルを最後にして、塗りに隠れないようにする。
 * 地物の数も要るなら {@link buildFeaturePrimitivesWithVisible}。
 */
export function buildFeaturePrimitives(
  features: readonly EvaluatedFeature[],
  opts: BuildOptions,
): DrawPrimitive[] {
  return buildFeaturePrimitivesWithVisible(features, opts).primitives;
}

/** {@link buildFeaturePrimitivesWithVisible} の返り値。 */
export interface FeaturePrimitivesResult {
  /** 描画要素（{@link buildFeaturePrimitives} と同じ）。 */
  readonly primitives: DrawPrimitive[];
  /** 画面に掛かって残った地物の数。 */
  readonly visibleCount: number;
}

/**
 * {@link buildFeaturePrimitives} の結果と、残った地物の数を返す。数えるために 2 回選び直さずに
 * 済む。
 */
export function buildFeaturePrimitivesWithVisible(
  features: readonly EvaluatedFeature[],
  opts: BuildOptions,
): FeaturePrimitivesResult {
  const clip = opts.clip ?? true;
  const visible = selectVisibleFeatures(
    features,
    opts.camera,
    opts.viewport,
    opts.sizes,
    clip,
    opts.placeAreaName !== undefined,
  );

  // 面・線・点の順に、同じ配列へ足す。ラベルは別に溜めて、最後に足す。
  const primitives: DrawPrimitive[] = [];
  const labels: NamePrimitive[] = [];
  const rolesOfNames = new Map<NamePrimitive, SelectionRole>();
  const ancestorDistances = new Map<NamePrimitive, number>();

  // 地物を配列へ足し、ラベルは `labels` に溜める。
  const emit = (prims: readonly DrawPrimitive[], role?: SelectionRole, ancestorDistance?: number): void => {
    for (const p of prims) {
      if (p.kind !== 'label' && p.kind !== 'placedName') {
        primitives.push(p);
        continue;
      }
      labels.push(p);
      if (role !== undefined) rolesOfNames.set(p, role);
      if (role === SELECTION_ROLE.Ancestor && ancestorDistance !== undefined) ancestorDistances.set(p, ancestorDistance);
    }
  };

  for (const f of visible) {
    if (f.kind === 'area') emit(buildAreaPrimitives(f, opts), f.selectionRole, f.ancestorDistance);
  }
  for (const f of visible) {
    if (f.kind === 'line') emit(buildLinePrimitives(f, opts));
  }
  for (const f of visible) {
    switch (f.kind) {
      case 'point':
        emit(buildPointPrimitives(f, opts));
        break;
      case 'area':
      case 'line':
        break; // 上の該当帯の走査で出力済み。
      default:
        // 種類が増えると、ここで型検査が止まる。
        assertNeverFeature(f);
    }
  }
  for (const p of withoutCoveredNames(labels, rolesOfNames, ancestorDistances, opts.camera.zoom, opts.measureLabel ?? measureFixedLabel)) primitives.push(p);

  return {
    primitives,
    visibleCount: visible.length,
  };
}

/**
 * 重なる名前を取り除く。領土の輪ごとに見るので、重ならない飛び地の名前は残る。
 *
 * 下位領域の名前は、選んだ地物の名前と重なるときに取り除く。上位領域の名前は、ほかの面の名前と
 * 重なるときに取り除く。上位領域どうしでは選んだ地物に近い方を残す。
 * 取り除いた名前や、消えていく途中の名前との重なりは数えない。
 * 点と線の名前とは比べない。
 */
function withoutCoveredNames(
  labels: readonly NamePrimitive[],
  roles: ReadonlyMap<NamePrimitive, SelectionRole>,
  ancestorDistances: ReadonlyMap<NamePrimitive, number>,
  zoom: number,
  measure: MeasureLabel,
): readonly NamePrimitive[] {
  const leaving = (l: NamePrimitive): boolean => l.kind === 'placedName' && l.leaving === true;
  const selected = labels.filter((l) => roles.get(l) === SELECTION_ROLE.Selected && !leaving(l));
  const overlaps = (a: NamePrimitive, b: NamePrimitive): boolean =>
    a.kind === 'placedName'
      ? b.kind === 'placedName' && placedNamesOverlap(a, b, zoom)
      : b.kind === 'label' && a.align === 'center' && b.align === 'center' && centeredLabelsOverlap(a, b, zoom, measure);
  const kept = labels.filter(
    (l) => roles.get(l) !== SELECTION_ROLE.Descendant || !selected.some((s) => overlaps(s, l)),
  );
  const others = kept.filter((l) => roles.get(l) !== SELECTION_ROLE.Ancestor && !leaving(l));
  const uncovered = kept.filter(
    (l) => roles.get(l) !== SELECTION_ROLE.Ancestor || !others.some((o) => overlaps(o, l)),
  );
  if (ancestorDistances.size < 2) return uncovered;
  // 残った上位領域の名前を近い順に照合する。同じ地物の複数の飛び地や、既に消えた名前で
  // 遠い上位領域を隠さない。実際の描画順は変えず、隠す名前だけを決める。
  const ordered = uncovered.filter((l) => ancestorDistances.has(l))
    .sort((a, b) => ancestorDistances.get(a)! - ancestorDistances.get(b)!);
  const shown: NamePrimitive[] = [];
  const hidden = new Set<NamePrimitive>();
  let nearerCount = 0;
  let distance: number | undefined;
  for (const l of ordered) {
    const nextDistance = ancestorDistances.get(l)!;
    if (distance !== nextDistance) {
      distance = nextDistance;
      nearerCount = shown.length;
    }
    let covered = false;
    for (let i = 0; i < nearerCount; i += 1) {
      if (overlaps(shown[i]!, l)) { covered = true; break; }
    }
    if (covered) hidden.add(l);
    else if (!leaving(l)) shown.push(l);
  }
  return uncovered.filter((l) => !hidden.has(l));
}

function assertNeverFeature(value: never): never {
  throw new Error(`feature-layer: unhandled feature ${JSON.stringify(value)}`);
}
