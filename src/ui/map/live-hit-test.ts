// 画面の 1 点を、当たった地物や頂点（{@link HitResult}）に直す。
//
// 描かれているものだけに当たる。地物は `resolveDisplayFor` の結果から取り、深さと表示条件を描画と
// 同じに適用する。集約して描かれている所を押すと、見えない下位領域でなく集約地物が選ばれる（教訓
// 5.29）。
//
// 調べる順（描画の逆の順）:
//
// - 1. `radiusPx` 以内で最も近い頂点。選択中の地物の頂点は、畳まれていてもハンドルが描かれるので
//   入れる。
// - 1.5. 選択中の地物の、辺の中点（FR-87）。
// - 2. 点と線。
// - 3. カーソルを含む、いちばん上の面（穴は通り抜ける）。
// - 4. 無ければ {@link EMPTY_HIT}。

import {
  FEATURE_KIND,
  referencedVertexIds,
  type FeatureKind,
  type PointFeature,
} from '../../domain/feature';
import { pointIconOf, pointSizeOf, DEFAULT_POINT_ICON, DEFAULT_POINT_SIZE } from '../../domain/point-appearance';
import { maxPointGrabReachPx, pointMarkerContains, pointMarkerRadiusPx } from '../../render/point-marker';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import {
  EMPTY_HIT,
  featureBodyHit,
  vertexHit,
  edgeHit,
  type HitResult,
  type RectangleHit,
} from '../../domain/selection';
import {
  computeHandles,
  EMPTY_HANDLES,
  type EdgeHandle,
  type EditHandles,
} from '../../domain/editing/handles';
import type { ScreenPoint } from '../../render';
import type { WorldCoordinate } from '../../domain/coordinate';
import type { ResolvedDisplayShape } from '../../domain/display';
import { POINT_LOCATION } from '../../domain/geometry/predicates';
import { locateInPlanarDisplay } from '../planar-display-location';
import type { DisplayControlInput } from '../../render/display-pipeline';
import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';
import {
  resolveDisplayFor,
  lineFullyResolved,
  vertexOwners,
  type DisplayResolution,
} from './display-resolution-cache';
import { selectionPathFor } from './always-drawn';
import {
  isFeatureVisibleUnderFilter,
  resolveFilteredDisplay,
  vertexOwnersUnderFilter,
  vertexOwnersWithOmitted,
} from './filtered-display';
import { wrapTurnsForLonSpan, type Camera, type Viewport } from '../../render';
import { LONGITUDE_PERIOD } from '../../domain/geo/seam';
import { SpatialIndex, type IndexEntry } from '../../domain/spatial/rtree';
import { multiPolygonBBox, type BBox } from '../../domain/spatial/bbox';
import { locateInWorldArea } from '../../domain/world-ring/world-ring';

/** 世界の座標を、地図の中の画面座標（px）に直す関数。 */
export type ProjectToScreen = (world: WorldCoordinate) => ScreenPoint;

/** 当たり判定の入力。 */
export interface LiveHitTestInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /** 描画に使った深さの指定。省略時は深さ 0（描画の既定と同じ）。 */
  readonly displayControl?: DisplayControlInput;
  /** 描画に使った表示条件。隠れた地物には当たらず、下の地物に当たる。省略時は全部が対象。 */
  readonly filter?: FilterState;
  /** 描画に使ったものと同じ、座標の変換。 */
  readonly toScreen: ProjectToScreen;
  /**
   * 描画に使ったカメラと表示領域。元の位置が画面の外でも、±360° ずらした複製が見えていれば
   * 当たるように、描いた周回を数える（`wrapTurnsForLonSpan`）。省略時は、元の位置と ±1
   * 周を調べる。
   */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport };
  /** クリックした位置（地図の中の px）。 */
  readonly point: ScreenPoint;
  /** 頂点・点情報・線情報の当たり判定に使う半径（画面座標 px）である。既定値は 8 である。 */
  readonly radiusPx?: number;
  /** 選択中の地物。辺の中点のハンドルは、この地物にしかない。 */
  readonly activeFeature?: FeatureId | null;
  /**
   * 頂点と辺の中点のハンドルが描かれているか。既定は `true`。`false` なら地物の本体だけを返す。
   * 見えていないハンドルが選ばれないようにする。
   */
  readonly handlesDrawn?: boolean;
  /**
   * 候補にする頂点の、持ち主の種類。省略時は全種類。追加ツールの吸着が使う（共有できるのは、
   * 面どうしと線どうしだけ）。最も近いものを選んだ後でなく、選ぶ前に絞るので、後ろにある同じ
   * 種類の頂点を拾える。
   */
  readonly vertexOwnerKind?: FeatureKind;
  /**
   * 候補から外す頂点。穴・飛び地ツールの 1 点目を指定するときに、対象の面自身の頂点を外すために
   * 使う。{@link vertexOwnerKind} と同じく、選ぶ前に外す。
   */
  readonly excludeVertexIds?: ReadonlySet<VertexId>;
  /**
   * 上位領域が 1 つの面として描かれているために見えていない、末端地物の頂点も候補にする。既定は
   * `false`。追加ツールと穴・飛び地ツールの吸着だけが使う。選択に使うと、見えない地物が
   * 選ばれる。
   */
  readonly includeOmittedVertices?: boolean;
}

/** 頂点・点情報・線情報の当たり判定に使う既定の半径（画面座標 px）である。 */
export const DEFAULT_HIT_RADIUS_PX = 8;

/** 深さの指定が無いときの値（描画の既定と同じ）。 */
const DEFAULT_DISPLAY_CONTROL: DisplayControlInput = {
  globalDepth: 0,
  focus: { originId: null, depth: 0, emphasize: false },
};

export { lineFullyResolved, vertexOwners };

/** 描かれた複製の全部のうち、`point` に最も近いものまでの距離（画面 px）の 2 乗。 */
function nearestDrawnDistSq(
  coord: WorldCoordinate,
  point: ScreenPoint,
  toScreen: ProjectToScreen,
  wrap: WrapFrame,
): number {
  // 画面端に印が届く複製も候補に残し、実際の採否を呼び出し側の距離判定に委ねる。
  const margin = wrap?.marginDeg ?? 0;
  const offsets = drawnLonOffsets(coord.lon - margin, coord.lon + margin, wrap);
  let best = Infinity;
  for (const off of offsets) {
    const d = distSq(toScreen({ lon: coord.lon + off, lat: coord.lat }), point);
    if (d < best) best = d;
  }
  return best;
}

const pointOwnersCache = new WeakMap<DisplayResolution, {
  readonly byId: ReadonlyMap<FeatureId, PointFeature>;
  readonly custom: boolean;
}>();
function pointOwnersFor(resolution: DisplayResolution) {
  const known = pointOwnersCache.get(resolution);
  if (known !== undefined) return known;
  const byId = new Map<FeatureId, PointFeature>();
  let custom = false;
  for (const f of resolution.features) if (f.kind === FEATURE_KIND.Point) {
    byId.set(f.id,f);
    custom ||= pointIconOf(f)!==DEFAULT_POINT_ICON || pointSizeOf(f)!==DEFAULT_POINT_SIZE;
  }
  const result={byId,custom};
  pointOwnersCache.set(resolution,result);
  return result;
}

function markerDistSq(
  feature: PointFeature, coord: WorldCoordinate, point: ScreenPoint, toScreen: ProjectToScreen,
  wrap: WrapFrame, grabRadius: number,
): number {
  const icon=pointIconOf(feature), size=pointSizeOf(feature);
  if(icon===DEFAULT_POINT_ICON&&size===DEFAULT_POINT_SIZE){
    const d=nearestDrawnDistSq(coord,point,toScreen,wrap);
    return d<=grabRadius*grabRadius?d:Infinity;
  }
  const r=pointMarkerRadiusPx(size);
  // 掴める範囲が画面の端に掛かる周回を残す。どれに当たるかは、下の距離で決める。
  const delta = wrap?.marginDeg ?? 0;
  let best=Infinity;
  for(const off of drawnLonOffsets(coord.lon-delta,coord.lon+delta,wrap)){
    const centre=toScreen({lon:coord.lon+off,lat:coord.lat}),dx=point.x-centre.x,dy=point.y-centre.y;
    if(pointMarkerContains(icon,r,grabRadius,dx,dy))best=Math.min(best,dx*dx+dy*dy);
  }
  return best;
}

function ownerDistSq(
  owner: FeatureId, coord:WorldCoordinate, point:ScreenPoint, toScreen:ProjectToScreen, wrap:WrapFrame,
  grabRadius:number, pointOwners:ReadonlyMap<FeatureId,PointFeature>
):number{
  const feature=pointOwners.get(owner);
  if(feature!==undefined)return markerDistSq(feature,coord,point,toScreen,wrap,grabRadius);
  const d=nearestDrawnDistSq(coord,point,toScreen,wrap);
  return d<=grabRadius*grabRadius?d:Infinity;
}



/** 2 点の距離の 2 乗。 */
function distSq(a: ScreenPoint, b: ScreenPoint): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

/** 点 `p` から線分 `a`→`b` までの距離の 2 乗。 */
function distToSegmentSq(p: ScreenPoint, a: ScreenPoint, b: ScreenPoint): number {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  if (len2 === 0) return distSq(p, a); // つぶれた線分（a === b）。
  let t = ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const foot: ScreenPoint = { x: a.x + t * vx, y: a.y + t * vy };
  return distSq(p, foot);
}

/**
 * 周回を数えるための情報。カーソルの経度と、掴める範囲（度）を足してある。
 * {@link drawnLonOffsets} が、カーソルに届く複製だけに絞るのに使う。
 */
type WrapFrame =
  | {
      readonly camera: Camera;
      readonly viewport: Viewport;
      /** カーソル位置の連続した経度（度）である。クリック位置の世界座標の経度を表す。 */
      readonly cursorLon: number;
      /** カーソル位置を中心として、複製が当たり判定の対象になりうる範囲の片側の幅（度）である。 */
      readonly marginDeg: number;
      /**
       * ズームが測れていないか。このときは全部の点が画面の中央に集まり、世界の座標では近さが
       * 分からないので、候補を絞らず全部を調べる。
       */
      readonly degenerateZoom: boolean;
    }
  | undefined;

/** 呼び出し側が渡す、2 項目（カメラと表示領域）の公開用周回設定である。 */
type WrapInput = { readonly camera: Camera; readonly viewport: Viewport } | undefined;

/**
 * 入力の `wrap` から {@link WrapFrame} を作る。`marginDeg` は `radiusPx` を度に直した値。
 * ズームが測れていなければ 0 にし、{@link WrapFrame.degenerateZoom} を立てる。
 */
function buildWrapFrame(wrap: WrapInput, cursorLon: number, radiusPx: number): WrapFrame {
  if (wrap === undefined) return undefined;
  const zoom = wrap.camera.zoom;
  const measured = Number.isFinite(zoom) && zoom > 0;
  const marginDeg = measured ? radiusPx / zoom : 0;
  return {
    camera: wrap.camera,
    viewport: wrap.viewport,
    cursorLon,
    marginDeg,
    degenerateZoom: !measured,
  };
}

/**
 * `[lonMin, lonMax]` の形を描いた周回のうち、カーソルに届きうるもの（度）を返す。
 * 描いた周回だけを返す（`wrapTurnsForLonSpan`）。`wrap` が無ければ、元の位置と ±1 周。
 *
 * 大きく縮小すると周回が数万になりうるので、カーソルの前後の狭い範囲に絞る。
 */
function drawnLonOffsets(lonMin: number, lonMax: number, wrap: WrapFrame): number[] {
  if (wrap === undefined) {
    return [0, LONGITUDE_PERIOD, -LONGITUDE_PERIOD];
  }
  const turns = wrapTurnsForLonSpan(lonMin, lonMax, wrap.camera, wrap.viewport);
  if (turns.length <= 1) return turns.map((t) => t * LONGITUDE_PERIOD);

  // 描いた周回とカーソルの範囲の重なりを、計算で求める（一覧を走査しない）。有限でない値なら
  // 絞らない。
  if (
    !Number.isFinite(lonMin) ||
    !Number.isFinite(lonMax) ||
    !Number.isFinite(wrap.cursorLon) ||
    !Number.isFinite(wrap.marginDeg)
  ) {
    return turns.map((t) => t * LONGITUDE_PERIOD);
  }
  const drawnMin = turns[0]!;
  const drawnMax = turns[turns.length - 1]!;
  // 範囲は両側に 1 周ずつ広げる。丸め誤差で、掴める範囲のちょうど端にある複製を
  // 落とさないようにするため。描いた周回との重なりを取り、最後は正確な距離で決めるので、広げても
  // 誤って当たることはない。
  const windowLo =
    Math.ceil((wrap.cursorLon - lonMax - wrap.marginDeg) / LONGITUDE_PERIOD) - 1;
  const windowHi =
    Math.floor((wrap.cursorLon - lonMin + wrap.marginDeg) / LONGITUDE_PERIOD) + 1;
  // 描画済み範囲 `[drawnMin, drawnMax]` とカーソル区間の共通部分。
  const lo = windowLo > drawnMin ? windowLo : drawnMin;
  const hi = windowHi < drawnMax ? windowHi : drawnMax;
  // カーソルの近くに複製が無ければ空を返す。
  const result: number[] = [];
  for (let t = lo; t <= hi; t += 1) result.push(t * LONGITUDE_PERIOD);
  return result;
}

/** `worldPoint` を含む、いちばん上の面。無ければ null。後に描くものが上になる。 */
function drawnAreaAtPoint(
  areas: readonly ResolvedDisplayShape[],
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
  visibleIds: ReadonlySet<FeatureId> | null,
): FeatureId | null {
  let hit: FeatureId | null = null;
  for (const area of areas) {
    // 隠れた面は通り抜けて、下の面に当たる。隠れていても描く選択中の地物は、{@link topDrawnArea} が
    // 先に見る。
    if (visibleIds !== null && !visibleIds.has(area.featureId)) continue;
    if (areaContainsPoint(area, worldPoint, wrap)) hit = area.featureId; // 後続の（上にある）面情報を優先する。
  }
  return hit;
}

/** 面が `worldPoint` を含むか（描いた複製も調べる）。穴の中は含まない。 */
function areaContainsPoint(
  area: ResolvedDisplayShape,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): boolean {
  // 世界を一周する輪を持つ面。経度の周は判定が自分で畳む。
  if (area.world !== undefined) return locateInWorldArea(worldPoint, area.world) === POINT_LOCATION.Inside;
  const span = multiPolygonLonSpan(area.shape);
  const offsets = span === undefined ? [0] : drawnLonOffsets(span.min, span.max, wrap);
  return offsets.some((off) => {
    const probe: WorldCoordinate = { lon: worldPoint.lon - off, lat: worldPoint.lat };
    return locateInPlanarDisplay(probe, area.shape, wrap?.camera.zoom) === POINT_LOCATION.Inside;
  });
}

// 面の経度の範囲のキャッシュ。キーは `shape` の配列の参照。ポインターが動くたびに全部の頂点を
// 走査しないため。`undefined`（空の形）も有効な値なので、`.has` で見分ける。
const lonSpanCache = new WeakMap<
  ResolvedDisplayShape['shape'],
  { min: number; max: number } | undefined
>();

/** 面の経度の範囲。空なら undefined。`lonSpanCache` に入れる。テストのために公開している。 */
export function multiPolygonLonSpan(
  shape: ResolvedDisplayShape['shape'],
): { min: number; max: number } | undefined {
  if (lonSpanCache.has(shape)) return lonSpanCache.get(shape);
  const span = computeMultiPolygonLonSpan(shape);
  lonSpanCache.set(shape, span);
  return span;
}

function computeMultiPolygonLonSpan(
  shape: ResolvedDisplayShape['shape'],
): { min: number; max: number } | undefined {
  let min = Infinity;
  let max = -Infinity;
  for (const polygon of shape) {
    for (const ring of polygon) {
      for (const c of ring) {
        if (c.lon < min) min = c.lon;
        if (c.lon > max) max = c.lon;
      }
    }
  }
  return min === Infinity ? undefined : { min, max };
}

// 候補を絞る空間索引。
//
// 全部の頂点と面を調べると、実データでは 1 回に約 35 ms かかり、ポインターの移動に間に合わない。
// そこで RBush でカーソルの近くの候補だけを取り出し、同じ正確な判定にかける。候補は多めに取り、
// 順も同じにするので、結果は索引なしと一致する。
//
// 索引は `DisplayResolution` ごとに、最初の当たり判定で作る（描くだけのときは作らない）。

/** 索引に入れた頂点。 */
interface VertexRef {
  readonly vertexId: VertexId;
  readonly featureId: FeatureId;
  /** `owners` の中の順番。距離が同じときに、索引なしと同じ頂点を選ぶために使う。 */
  readonly order: number;
}

/** 頂点の持ち主の表 1 つに対する広域探索索引。 */
interface VertexIndex {
  readonly vertexIndex: SpatialIndex<VertexRef>;
  readonly vertexLon: { readonly min: number; readonly max: number } | undefined;
}

/**
 * 1 つの解決結果の索引。掴める頂点と、描いた面の外接矩形（ref は `resolved.shapes` の添字）を
 * 持つ。
 */
interface HitIndex extends VertexIndex {
  readonly areaIndex: SpatialIndex<number>;
  readonly areaLon: { readonly min: number; readonly max: number } | undefined;
}

/** 検索の矩形を広げる幅。丸め誤差で、掴める範囲のちょうど端の頂点を落とさないようにする。 */
const BROAD_PHASE_EPS_REL = 1e-9;
const BROAD_PHASE_EPS_ABS = 1e-9;

/** 候補を探す周回の上限。ふつうは 3 周ほど。超えるほど縮小したときは、全部を調べる。 */
const MAX_BROAD_PHASE_TURNS = 1024;

/** 索引のキャッシュ。 */
const hitIndexCache = new WeakMap<DisplayResolution, HitIndex>();

/** 索引を使わない経路に切り替える、テスト用の指定。索引の有無で結果が同じことを確かめるのに使う。 */
let hitIndexEnabled = true;
export function setHitIndexEnabledForTest(enabled: boolean): void {
  hitIndexEnabled = enabled;
}

/** 種類ごとの地物の ID（{@link LiveHitTestInput.vertexOwnerKind}）。 */
const featureIdsByKindCache = new WeakMap<DisplayResolution, Map<FeatureKind, ReadonlySet<FeatureId>>>();

/** その種類の地物の ID。ポインターが動くたびに使うので、解決結果ごとに 1 度だけ作る。 */
function featureIdsOfKind(resolution: DisplayResolution, kind: FeatureKind): ReadonlySet<FeatureId> {
  let byKind = featureIdsByKindCache.get(resolution);
  if (byKind === undefined) {
    byKind = new Map();
    featureIdsByKindCache.set(resolution, byKind);
  }
  const cached = byKind.get(kind);
  if (cached !== undefined) return cached;
  const ids = new Set<FeatureId>();
  for (const f of resolution.features) if (f.kind === kind) ids.add(f.id);
  byKind.set(kind, ids);
  return ids;
}

/** 索引を返す（無ければ作る）。 */
function getHitIndex(resolution: DisplayResolution): HitIndex {
  const cached = hitIndexCache.get(resolution);
  if (cached !== undefined) return cached;
  const built = buildHitIndex(resolution);
  hitIndexCache.set(resolution, built);
  return built;
}

const omittedVertexIndexCache = new WeakMap<ReadonlyMap<VertexId, FeatureId>, VertexIndex>();

/** 見えていない末端地物の頂点も入れた表の索引。表ごとに 1 度だけ作る。 */
function getOmittedVertexIndex(owners: ReadonlyMap<VertexId, FeatureId>, vertices: VertexStore): VertexIndex {
  const cached = omittedVertexIndexCache.get(owners);
  if (cached !== undefined) return cached;
  const built = buildVertexIndex(owners, vertices);
  omittedVertexIndexCache.set(owners, built);
  return built;
}

function buildVertexIndex(owners: ReadonlyMap<VertexId, FeatureId>, vertices: VertexStore): VertexIndex {
  // 頂点の索引。解決できない頂点は入れないが、順番は索引なしと合わせるため数える。
  const vertexEntries: IndexEntry<VertexRef>[] = [];
  let vLonMin = Infinity;
  let vLonMax = -Infinity;
  let order = 0;
  for (const [vertexId, featureId] of owners) {
    const v = getVertex(vertices, vertexId);
    if (v !== undefined) {
      const { lon, lat } = v.coordinate;
      vertexEntries.push({ ref: { vertexId, featureId, order }, minX: lon, minY: lat, maxX: lon, maxY: lat });
      if (lon < vLonMin) vLonMin = lon;
      if (lon > vLonMax) vLonMax = lon;
    }
    order += 1;
  }
  return {
    vertexIndex: new SpatialIndex<VertexRef>().bulkLoad(vertexEntries),
    vertexLon: vLonMin === Infinity ? undefined : { min: vLonMin, max: vLonMax },
  };
}

function buildHitIndex(resolution: DisplayResolution): HitIndex {
  const { owners, vertices, resolved } = resolution;

  // 面の索引。ref の順に並べ直すと、描いた順（後が上）になる。空の面は入れない。
  const areaEntries: IndexEntry<number>[] = [];
  let aLonMin = Infinity;
  let aLonMax = -Infinity;
  resolved.shapes.forEach((area, i) => {
    const box = multiPolygonBBox(area.shape);
    if (box === undefined) return;
    areaEntries.push({ ref: i, minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY });
    if (box.minX < aLonMin) aLonMin = box.minX;
    if (box.maxX > aLonMax) aLonMax = box.maxX;
  });
  const areaIndex = new SpatialIndex<number>().bulkLoad(areaEntries);

  return {
    ...buildVertexIndex(owners, vertices),
    areaIndex,
    areaLon: aLonMin === Infinity ? undefined : { min: aLonMin, max: aLonMax },
  };
}

/**
 * 掴める範囲に入りうる頂点を、`owners` の順で返す。索引を使えないとき（無効・`wrap` が
 * 無い・ズームが測れていない・周回が多すぎる）は `null` で、全部を調べる。
 */
function vertexCandidates(
  hitIndex: VertexIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): VertexRef[] | null {
  // ズームが測れていないときは、近さが分からないので使わない（{@link WrapFrame.degenerateZoom}）。
  if (!hitIndexEnabled || wrap === undefined || wrap.degenerateZoom) return null;
  const lonExtent = hitIndex.vertexLon;
  if (lonExtent === undefined) return []; // つかめる頂点がないため候補なし。
  const worldLon = worldPoint.lon;
  const worldLat = worldPoint.lat;
  const marginDeg = wrap.marginDeg; // `radiusPx / zoom` に相当する、画面座標のつかみ半径の世界座標での半径。
  if (
    !Number.isFinite(worldLon) ||
    !Number.isFinite(worldLat) ||
    !Number.isFinite(marginDeg) ||
    marginDeg < 0
  ) {
    return null;
  }
  // 丸め誤差の分だけ広げる。
  const m = marginDeg * (1 + BROAD_PHASE_EPS_REL) + BROAD_PHASE_EPS_ABS;
  const refs = collectCandidateRefs(hitIndex.vertexIndex, worldLon, worldLat, m, lonExtent);
  if (refs === null) return null;
  refs.sort((a, b) => a.order - b.order);
  return refs;
}

/** カーソルを含みうる面（`resolved.shapes` の添字）を、昇順で返す。索引を使えないときは `null`。 */
function areaCandidates(
  hitIndex: HitIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): number[] | null {
  // ズームが測れていないときは、`vertexCandidates` と同じく使わない。
  if (!hitIndexEnabled || wrap === undefined || wrap.degenerateZoom) return null;
  const lonExtent = hitIndex.areaLon;
  if (lonExtent === undefined) return []; // 描画対象の面情報が無い。
  const worldLon = worldPoint.lon;
  const worldLat = worldPoint.lat;
  if (!Number.isFinite(worldLon) || !Number.isFinite(worldLat)) return null;
  const refs = collectCandidateRefs(
    hitIndex.areaIndex,
    worldLon,
    worldLat,
    BROAD_PHASE_EPS_ABS,
    lonExtent,
  );
  if (refs === null) return null;
  refs.sort((a, b) => a - b);
  return refs;
}

/**
 * 外接矩形を `m` だけ広げたときにカーソルと重なる項目を集める。±360° の周回ごとに 1 回ずつ
 * 検索し、重複を除く。周回が多すぎるときは `null`。
 */
function collectCandidateRefs<Ref>(
  index: SpatialIndex<Ref>,
  worldLon: number,
  worldLat: number,
  m: number,
  lonExtent: { readonly min: number; readonly max: number },
): Ref[] | null {
  // 丸め誤差で端の複製を落とさないよう、±1 周広げる（{@link drawnLonOffsets} と同じ）。
  const turnLo = Math.ceil((worldLon - lonExtent.max - m) / LONGITUDE_PERIOD) - 1;
  const turnHi = Math.floor((worldLon - lonExtent.min + m) / LONGITUDE_PERIOD) + 1;
  if (!Number.isSafeInteger(turnLo) || !Number.isSafeInteger(turnHi)) return null;
  if (turnHi < turnLo) return []; // カーソル付近に複製が無い。
  // 周回が多すぎるときは、索引の利点が無い。
  if (turnHi - turnLo + 1 > MAX_BROAD_PHASE_TURNS) return null;
  const seen = new Set<Ref>();
  const out: Ref[] = [];
  const minY = worldLat - m;
  const maxY = worldLat + m;
  for (let k = turnLo; k <= turnHi; k += 1) {
    const shift = k * LONGITUDE_PERIOD;
    const box: BBox = { minX: worldLon - shift - m, maxX: worldLon - shift + m, minY, maxY };
    for (const entry of index.search(box)) {
      if (!seen.has(entry.ref)) {
        seen.add(entry.ref);
        out.push(entry.ref);
      }
    }
  }
  return out;
}

/** 索引を使う {@link drawnAreaAtPoint}。結果は同じ。使えなければ全部を調べる。 */
function drawnAreaAtPointIndexed(
  areas: readonly ResolvedDisplayShape[],
  hitIndex: HitIndex,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
  visibleIds: ReadonlySet<FeatureId> | null,
): FeatureId | null {
  const candidates = areaCandidates(hitIndex, worldPoint, wrap);
  if (candidates === null) return drawnAreaAtPoint(areas, worldPoint, wrap, visibleIds);
  let hit: FeatureId | null = null;
  for (const i of candidates) {
    const area = areas[i]!;
    if (visibleIds !== null && !visibleIds.has(area.featureId)) continue;
    if (areaContainsPoint(area, worldPoint, wrap)) hit = area.featureId; // 後にある（最前面の）面情報を優先する。
  }
  return hit;
}

/**
 * `worldPoint` にある、いちばん上の面。無ければ `null`。{@link liveHitTestAt} と
 * {@link drawnAreaAt} が使う。
 */
function topDrawnArea(
  resolution: DisplayResolution,
  visibleIds: ReadonlySet<FeatureId> | null,
  activeFeature: FeatureId | null,
  worldPoint: WorldCoordinate,
  wrap: WrapFrame,
): FeatureId | null {
  // 選択中の地物は、隠れていても畳まれていても、いちばん上に塗って描かれるので、
  // 先に調べる（{@link selectionPathFor}）。元の位置に描かれている上位領域は、その位置で調べる。
  // 枠線だけで描く地物には当たらない。
  const path = selectionPathFor(resolution, activeFeature, visibleIds);
  const raisedShapes = path.hitOnTop;
  // 描画列の末尾（最前面）から走査する。
  for (let i = raisedShapes.length - 1; i >= 0; i -= 1) {
    const shape = raisedShapes[i]!;
    if (areaContainsPoint(shape, worldPoint, wrap)) return shape.featureId;
  }
  return drawnAreaAtPointIndexed(
    resolution.resolved.shapes,
    getHitIndex(resolution),
    worldPoint,
    wrap,
    visibleIds,
  );
}

/** 表示制御を考慮した面情報検索に必要な入力（現在のルート、歴上点、表示制御）。 */
export interface DrawnAreaAtPointInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /** 描画に使った深さの指定。省略時は深さ 0。 */
  readonly displayControl?: DisplayControlInput | undefined;
  /** 描画に使った表示条件。省略時は全部が対象。 */
  readonly filter?: FilterState | undefined;
  /** 描画に使ったカメラと表示領域。省略時は ±1 周を調べる。 */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport } | undefined;
  /** 選択中の地物。畳まれていても隠れていても描かれるので、渡すと描画どおりに判定する。 */
  readonly activeFeature?: FeatureId | null | undefined;
}

/**
 * `worldPoint` に見えている、いちばん上の面。無ければ `null`。点と線は見ない。
 *
 * 結合ツールの対象と、所属変更ツールの対象・移動先に使う（集約地物も選べる）。穴・飛び地、
 * 穴あけ、分割のツールには使わない。末端地物への操作なので、集約して描かれていても選べるように
 * `leafAtPoint` を使う。
 */
export function drawnAreaAt(
  input: DrawnAreaAtPointInput,
  worldPoint: WorldCoordinate,
): FeatureId | null {
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const resolution = resolveDisplayFor(input.root, input.time, control);
  // 面には掴める範囲が無いので、既定の半径を使う（余分に調べても、結果は変わらない）。
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, DEFAULT_HIT_RADIUS_PX);
  const filtered = resolveFilteredDisplay(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const visibleIds = filtered === null ? null : filtered.visibleIds;
  return topDrawnArea(resolution, visibleIds, input.activeFeature ?? null, worldPoint, wrap);
}

/** 矩形範囲選択の頂点検索に必要な入力（現在のルート、歴上点、表示制御）。 */
export interface VerticesInRectangleInput {
  readonly root: DomainProject;
  readonly time: TimePoint;
  /** 描画に使った深さの指定。省略時は深さ 0。 */
  readonly displayControl?: DisplayControlInput | undefined;
  /** 描画に使った表示条件。隠れた地物の頂点は選ばない。 */
  readonly filter?: FilterState | undefined;
  /**
   * 描画に使ったカメラと表示領域。±360° の複製として見えている頂点も選べるようにする。省略時は
   * ±1 周を調べる。
   */
  readonly wrap?: { readonly camera: Camera; readonly viewport: Viewport } | undefined;
  /** 選択中の地物。矩形内に頂点があれば、この地物の頂点を選ぶ。 */
  readonly activeFeature?: FeatureId | null | undefined;
  /** 頂点選択の持ち主。アクティブ地物の次に優先する。 */
  readonly vertexOwner?: FeatureId | null | undefined;
}

/**
 * `a` と `b` を対角とする矩形の中の頂点（FR-80 の範囲選択）。無ければ `null`。境界の上も含む。
 *
 * 持ち主は 1 つだけ返す（FR-81）。選択中の地物、いまの頂点の選択の持ち主、矩形に頂点を持つ最初の
 * 地物の順に調べる。返すのは、その地物が使う矩形の中の頂点の全部。`owners` の持ち主で絞ると、
 * 境を共有する隣に取られた頂点が抜ける。
 *
 * 矩形の経度は連続した値なので、頂点は描いた複製の経度で比べる（{@link drawnLonOffsets}）。
 * 保存された経度と比べると、見えている複製を取りこぼす。
 */
export function verticesInRectangle(
  input: VerticesInRectangleInput,
  a: WorldCoordinate,
  b: WorldCoordinate,
): RectangleHit | null {
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const resolution = resolveDisplayFor(input.root, input.time, control);
  const { vertices } = resolution;
  // 隠れた地物の頂点は選ばない。見えている別の地物も使っていれば、その地物の頂点として扱う。
  const owners = vertexOwnersUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const lonMin = a.lon < b.lon ? a.lon : b.lon;
  const lonMax = a.lon < b.lon ? b.lon : a.lon;
  const latMin = a.lat < b.lat ? a.lat : b.lat;
  const latMax = a.lat < b.lat ? b.lat : a.lat;

  // 矩形にはカーソルが無いので、矩形の中央をカーソルに、半幅を範囲に見立てて周回を数える。
  // 半幅は度なので、px に直してから渡す（そのまま渡すと、画面の外まで引いた矩形で複製を落とす）。
  const boxCenterLon = (lonMin + lonMax) / 2;
  const boxHalfWidthDeg = (lonMax - lonMin) / 2;
  const zoom = input.wrap?.camera.zoom;
  const boxHalfWidthPx =
    zoom !== undefined && Number.isFinite(zoom) && zoom > 0
      ? boxHalfWidthDeg * zoom
      : 0;
  const wrap = buildWrapFrame(input.wrap, boxCenterLon, boxHalfWidthPx + DEFAULT_HIT_RADIUS_PX);

  // 緯度が中にあり、どれかの複製の経度が中にあれば、矩形の中とする。
  const isInside = (vertexId: VertexId): boolean => {
    const v = getVertex(vertices, vertexId);
    if (v === undefined) return false;
    const c = v.coordinate;
    if (c.lat < latMin || c.lat > latMax) return false;
    return drawnLonOffsets(c.lon, c.lon, wrap).some((off) => {
      const lon = c.lon + off;
      return lon >= lonMin && lon <= lonMax;
    });
  };
  const hitOf = (featureId: FeatureId): RectangleHit | null => {
    const feature =
      resolution.areaFeaturesById.get(featureId) ??
      resolution.features.find((f) => f.id === featureId);
    if (feature === undefined) return null;
    const inside = new Set(referencedVertexIds(feature).filter(isInside));
    return inside.size === 0 ? null : { ownerFeatureId: featureId, vertexIds: inside };
  };

  // 選択中の地物のハンドルは、畳まれていても描かれる。頂点の選択の持ち主は、
  // 自分の形で描かれているときだけ優先する。
  const { activeFeature, vertexOwner } = input;
  const preferred = [
    activeFeature,
    vertexOwner != null && resolution.grabbable.has(vertexOwner) ? vertexOwner : null,
  ];
  for (const featureId of preferred) {
    if (featureId == null) continue;
    if (!isFeatureVisibleUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE, featureId)) {
      continue;
    }
    const hit = hitOf(featureId);
    if (hit !== null) return hit;
  }
  for (const [vertexId, featureId] of owners) {
    if (isInside(vertexId)) return hitOf(featureId);
  }
  return null;
}

/**
 * 選択中の地物のハンドル。無いか、集約地物なら `EMPTY_HANDLES`。畳まれていてもハンドルは
 * 描かれるので、`owners` とは別に、描画と同じ `computeHandles` で求める。
 */
function resolveActiveHandles(input: LiveHitTestInput, resolution: DisplayResolution): EditHandles {
  const {activeFeature} = input;
  if (input.handlesDrawn === false || activeFeature == null ||
      !isFeatureVisibleUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE, activeFeature)) return EMPTY_HANDLES;
  const feature =
    resolution.areaFeaturesById.get(activeFeature) ?? resolution.features.find((f) => f.id === activeFeature);
  if (feature === undefined) return EMPTY_HANDLES;
  return computeHandles(feature, resolution.vertices);
}

/**
 * 画面の 1 点の当たり判定。調べる順は、このファイルの先頭にある。何も無ければ
 * {@link EMPTY_HIT}。
 */
export function liveHitTestAt(
  input: LiveHitTestInput,
  worldPoint: WorldCoordinate,
): HitResult {
  const { root, time, toScreen, point, activeFeature } = input;
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const radius = input.radiusPx ?? DEFAULT_HIT_RADIUS_PX;
  const radiusSq = radius * radius;

  // 描画と同じ結果を使う（ポインターが動くたびに計算し直さない）。
  const resolution = resolveDisplayFor(root, time, control);
  const pointOwners = pointOwnersFor(resolution);
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, pointOwners.custom ? maxPointGrabReachPx(radius) : radius);
  const { features, vertices } = resolution;
  // 表示条件の判定。条件が無ければ `null`。
  const filtered = resolveFilteredDisplay(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const visibleIds = filtered === null ? null : filtered.visibleIds;
  // 頂点の持ち主。隠れている地物しか使っていない頂点は `undefined`。
  const includeOmitted = input.includeOmittedVertices === true;
  const drawnOwners = (includeOmitted ? vertexOwnersWithOmitted : vertexOwnersUnderFilter)(
    resolution,
    input.filter ?? DEFAULT_FILTER_STATE,
  );
  const drawnOwnerOf = (vertexId: VertexId): FeatureId | undefined => drawnOwners.get(vertexId);
  const hitIndex = getHitIndex(resolution);

  // 選択中の地物のハンドル。畳まれていても描かれるので入れる。表示条件で隠れている地物の分は
  // 描かれないので入れない。ハンドルが描かれていない場面では、どれも入れない。
  const probeHandles = input.handlesDrawn ?? true;
  const activeHandles = resolveActiveHandles(input, resolution);

  // 1. 最も近い頂点。選択中の地物のハンドルも調べる。
  let bestVertex: { featureId: FeatureId; vertexId: VertexId } | null = null;
  let bestDistSq = Infinity;
  // 索引で候補を絞る。`null` は「索引が使えないので全部を調べる」の意味なので、`probeHandles` が
  // 偽のときは空の配列にする。足す頂点も絞り込みも無ければ、`owners` の索引をそのまま使う。
  const vertexIndex =
    includeOmitted && drawnOwners !== resolution.owners ? getOmittedVertexIndex(drawnOwners, vertices) : hitIndex;
  const vertexCands = probeHandles ? vertexCandidates(vertexIndex, worldPoint, wrap) : [];
  // 持ち主の種類の条件。指定されたときだけ、索引ありの走査と全走査の両方に同じ条件を適用する。
  const ownerKindIds =
    input.vertexOwnerKind === undefined ? null : featureIdsOfKind(resolution, input.vertexOwnerKind);
  const excluded = input.excludeVertexIds;
  if (vertexCands === null) {
    for (const [vertexId, featureId] of drawnOwners) {
      if (ownerKindIds !== null && !ownerKindIds.has(featureId)) continue;
      if (excluded?.has(vertexId) === true) continue;
      const v = getVertex(vertices, vertexId);
      if (v === undefined) continue;
      const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestVertex = { featureId, vertexId };
      }
    }
  } else {
    for (const ref of vertexCands) {
      const featureId = drawnOwnerOf(ref.vertexId);
      if (featureId === undefined) continue;
      if (ownerKindIds !== null && !ownerKindIds.has(featureId)) continue;
      if (excluded?.has(ref.vertexId) === true) continue;
      const v = getVertex(vertices, ref.vertexId);
      if (v === undefined) continue;
      const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestVertex = { featureId, vertexId: ref.vertexId };
      }
    }
  }
  for (const vh of activeHandles.vertices) {
    if (ownerKindIds !== null && !ownerKindIds.has(vh.featureId)) continue;
    if (excluded?.has(vh.vertexId) === true) continue;
    const d = ownerDistSq(vh.featureId, vh.position, point, toScreen, wrap, radius, pointOwners.byId);
    if (Number.isFinite(d) && d <= bestDistSq) {
      bestDistSq = d;
      bestVertex = { featureId: vh.featureId, vertexId: vh.vertexId };
    }
  }
  if (bestVertex !== null) {
    return vertexHit(bestVertex.featureId, bestVertex.vertexId);
  }

  // 1.5. 選択中の地物の、辺の中点。頂点と重なれば頂点が勝ち、点・線・面よりは先に当たる。
  {
    let bestEdge: EdgeHandle | null = null;
    let bestEdgeDistSq = radiusSq;
    for (const edge of activeHandles.edges) {
      const d = nearestDrawnDistSq(edge.midpoint, point, toScreen, wrap);
      if (d <= bestEdgeDistSq) {
        bestEdgeDistSq = d;
        bestEdge = edge;
      }
    }
    if (bestEdge !== null) {
      return edgeHit(
        bestEdge.featureId,
        bestEdge.startVertexId,
        bestEdge.endVertexId,
        bestEdge.ringId,
      );
    }
  }

  // 2. 点と線。面より上に描かれるので先に調べる。
  let bestBody: FeatureId | null = null;
  // 点は線より後に描くので、同じ距離なら点が手前になる。
  let bestBodyIsPoint = false;
  bestDistSq = Infinity;
  for (const f of features) {
    if (visibleIds !== null && !visibleIds.has(f.id)) continue;
    if (f.kind === FEATURE_KIND.Point) {
      const v = getVertex(vertices, f.vertexId);
      if (v === undefined) continue;
      const d = markerDistSq(f, v.coordinate, point, toScreen, wrap, radius);
      if (Number.isFinite(d) && d <= bestDistSq) {
        bestDistSq = d;
        bestBody = f.id;
        bestBodyIsPoint = true;
      }
    } else if (f.kind === FEATURE_KIND.Line) {
      // 線は、端だけでなく線分の途中でも当たる。描かれない線（{@link lineFullyResolved}）には
      // 当たらない。
      if (!lineFullyResolved(f.vertexIds, vertices)) continue;
      // 経度は、描画と同じ連続した値に直す。直さないと、日付変更線をまたぐ線が画面の中央で誤って
      // 当たる。解決できない頂点があれば、そこで区切る。
      const resolved = f.vertexIds.map((vid) => getVertex(vertices, vid));
      // 経度を連続した値に直した各区間の `{lon, lat}` 配列。
      const runs: { lon: number; lat: number }[][] = [];
      let runStart = 0;
      while (runStart < resolved.length) {
        if (resolved[runStart] === undefined) {
          runStart += 1;
          continue;
        }
        let runEnd = runStart;
        while (runEnd < resolved.length && resolved[runEnd] !== undefined) {
          runEnd += 1;
        }
        const run = resolved.slice(runStart, runEnd).map((v) => v!.coordinate);
        const unwrappedLons = unwrapLonSequence(run.map((c) => c.lon));
        runs.push(run.map((c, i) => ({ lon: unwrappedLons[i]!, lat: c.lat })));
        runStart = runEnd;
      }
      // 線も、描かれた複製の全部を調べる。線の太さだけが画面の端に届く周回も入れる。
      let lonMin = Infinity;
      let lonMax = -Infinity;
      for (const run of runs) {
        for (const c of run) {
          if (c.lon < lonMin) lonMin = c.lon;
          if (c.lon > lonMax) lonMax = c.lon;
        }
      }
      const margin = wrap?.marginDeg ?? 0;
      const offsets =
        lonMin === Infinity ? [0] : drawnLonOffsets(lonMin - margin, lonMax + margin, wrap);
      for (const off of offsets) {
        for (const run of runs) {
          let prev: ScreenPoint | null = null;
          for (const c of run) {
            const cur = toScreen({ lon: c.lon + off, lat: c.lat });
            const d = prev === null ? distSq(cur, point) : distToSegmentSq(point, prev, cur);
            if (d <= radiusSq && (d < bestDistSq || (d === bestDistSq && !bestBodyIsPoint))) {
              bestDistSq = d;
              bestBody = f.id;
              bestBodyIsPoint = false;
            }
            prev = cur;
          }
        }
      }
    }
  }
  if (bestBody !== null) return featureBodyHit(bestBody);

  // 3. いちばん上の面。
  const area = topDrawnArea(resolution, visibleIds, activeFeature ?? null, worldPoint, wrap);
  if (area !== null) return featureBodyHit(area);

  return EMPTY_HIT;
}

// --- 頂点の候補一覧 ---

/** 掴める距離にある頂点 1 つ（画面上の距離付き）。 */
export interface NearVertexCandidate {
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
  /** クリック位置からの画面上の距離（px）。 */
  readonly distancePx: number;
}

/**
 * 掴める範囲の頂点を、近い順に全部返す。頂点が密な所で、どれを掴むのかを選べるようにするため。
 * 対象は {@link liveHitTestAt} の頂点と同じ。
 */
export function verticesNearPoint(
  input: LiveHitTestInput,
  worldPoint: WorldCoordinate,
): readonly NearVertexCandidate[] {
  const { root, time, toScreen, point } = input;
  const control = input.displayControl ?? DEFAULT_DISPLAY_CONTROL;
  const radius = input.radiusPx ?? DEFAULT_HIT_RADIUS_PX;
  if (input.handlesDrawn === false) return [];
  const resolution = resolveDisplayFor(root, time, control);
  const pointOwners = pointOwnersFor(resolution);
  const wrap = buildWrapFrame(input.wrap, worldPoint.lon, pointOwners.custom ? maxPointGrabReachPx(radius) : radius);
  const { vertices } = resolution;
  const drawnOwners = vertexOwnersUnderFilter(resolution, input.filter ?? DEFAULT_FILTER_STATE);
  const hitIndex = getHitIndex(resolution);
  const cands = vertexCandidates(hitIndex, worldPoint, wrap);
  // 頂点の番号ごとに 1 件だけ入れる。共有する角でも、当たり判定で後から調べる選択中の地物を持ち
  // 主にする。
  const out = new Map<VertexId, NearVertexCandidate>();
  const ownerKindIds = input.vertexOwnerKind === undefined ? null : featureIdsOfKind(resolution, input.vertexOwnerKind);
  const push = (vertexId: VertexId, featureId = drawnOwners.get(vertexId)): void => {
    if (featureId === undefined || (ownerKindIds !== null && !ownerKindIds.has(featureId)) ||
        input.excludeVertexIds?.has(vertexId) === true) return;
    const v = getVertex(vertices, vertexId);
    if (v === undefined) return;
    const d = ownerDistSq(featureId, v.coordinate, point, toScreen, wrap, radius, pointOwners.byId);
    if (!Number.isFinite(d)) return;
    out.set(vertexId, { featureId, vertexId, distancePx: Math.sqrt(d) });
  };
  if (cands === null) {
    for (const vertexId of drawnOwners.keys()) push(vertexId);
  } else {
    for (const ref of cands) push(ref.vertexId);
  }
  for (const handle of resolveActiveHandles(input, resolution).vertices) {
    push(handle.vertexId, handle.featureId);
  }
  return [...out.values()].sort((a, b) => a.distancePx - b.distancePx);
}
