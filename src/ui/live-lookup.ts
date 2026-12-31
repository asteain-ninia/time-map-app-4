// いまの記録から、その年の地物・頂点と、押した点の下の末端地物を調べる。確定の検査・分割・当たり
// 判定などが使う。別々に計算すると、片方だけで見つかる地物ができる。React とストアには依存しない。

import type { Feature, LeafFeature } from '../domain/feature';
import { FEATURE_KIND, referencedVertexIds } from '../domain/feature';
import type { FeatureId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { getCalendar, type Calendar } from '../domain/time/calendar';
import {
  complete,
  completeEquals,
  type CompleteTimePoint,
  type TimePoint,
} from '../domain/time/time-point';
import type { VertexStore } from '../domain/vertex';
import {
  createSliceVertexReader,
  existenceIndexOf,
  existingSlice,
  firstOwnerHistories,
  recordedSliceAt,
  sliceVertexStore,
  type ExistenceIndex,
  type Slice,
} from '../domain/hierarchy/existence';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asSingleAreas, displayedAs } from '../domain/hierarchy/sole-direct-domain';
import { alignMultiPolygon, LONGITUDE_PERIOD } from '../domain/geo/seam';
import { POINT_LOCATION } from '../domain/geometry/predicates';
import { locateInPlanarDisplay } from './planar-display-location';
import type { WorldCoordinate } from '../domain/coordinate';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { multiPolygonBBox, type BBox } from '../domain/spatial/bbox';
import { SpatialIndex, type IndexEntry } from '../domain/spatial/rtree';
import { resolveDrawnLeafArea } from '../domain/world-ring/feature-world-area';
import { locateInWorldArea, oneTurnRings, type WorldArea } from '../domain/world-ring/world-ring';
import type { TargetShape } from '../render/reaffiliation-batch';

const calendar: Calendar = getCalendar('gregorian');

// (root, time) ごとの覚え。
//
// 年を動かすと、選んでいる頂点と地物の数だけ `featuresAt`・`verticesAt` が呼ばれる。
// 毎回組み立てると、5,000 件で 1 回 270ms ほどかかり、再生に間に合わない。
//
// - `root` は参照で比べる。編集のたびに新しくなるので、古い結果は返らない。
// - `time` は値で比べる（`completeEquals`）。
//
// 返した結果は共有するので、書き換えないこと。ふつうは現在の 1 件しか使わないので、覚えるのは
// 2 件まで。
const LOOKUP_CACHE_CAPACITY = 2;

interface LookupEntry<T> {
  readonly root: DomainProject;
  readonly time: CompleteTimePoint;
  readonly value: T;
}

/**
 * 参照で比べる root と、値で比べる time ごとに、`resolve` の結果を覚える。使われていないものから
 * 捨てる。
 */
function createLookupMemo<T>(
  resolve: (root: DomainProject, time: TimePoint) => T,
): {
  lookup: (root: DomainProject, time: TimePoint) => T;
  clear: () => void;
} {
  const cache: LookupEntry<T>[] = [];
  return {
    lookup(root, time) {
      const completed = complete(time);
      for (let i = 0; i < cache.length; i += 1) {
        const entry = cache[i]!;
        if (entry.root === root && completeEquals(entry.time, completed)) {
          if (i !== cache.length - 1) {
            cache.splice(i, 1);
            cache.push(entry);
          }
          return entry.value;
        }
      }
      const value = resolve(root, time);
      cache.push({ root, time: completed, value });
      if (cache.length > LOOKUP_CACHE_CAPACITY) cache.shift();
      return value;
    },
    clear() {
      cache.length = 0;
    },
  };
}

// その年の記録にあるすべての地物。存在する地物の一覧の元になる。所属変更と結合の移動先に出す「その
// 年に存在しない集約地物」も、ここから拾う（`recordedFeaturesAt`）。
//
// 存在する地物は `hierarchy/existence.ts` で決める。頂点の表は、`verticesAt` が呼ばれたときに初めて
// 作る。
const recordedMemo = createLookupMemo((root, time) => recordedSliceAt(firstOwnerHistories(root.histories), time, calendar));
const standingRecordsMemo = createLookupMemo((root, time): readonly Feature[] => {
  const { features, isEndedWithParent } = recordedMemo.lookup(root, time);
  return isEndedWithParent === null ? features : features.filter((f) => !isEndedWithParent(f.id));
});
const existingMemo = createLookupMemo((root, time) => existingSlice(recordedMemo.lookup(root, time)));
const sliceMemo = createLookupMemo((root, time) => asSingleAreas(existingMemo.lookup(root, time)));

/**
 * その年に存在する地物。直轄領だけになった国も、集約地物と直轄領に分けたまま返す。
 * 結合・所属変更と、形を持つ地物の id で扱う重なりの検出・解決・検査に使う。
 */
export function existingFeaturesAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return existingRootSliceAt(root, time).features;
}

/** {@link existingFeaturesAt} の元になる、地物と頂点。 */
export function existingRootSliceAt(root: DomainProject, time: TimePoint): Slice {
  return existingMemo.lookup(root, time);
}

/** {@link existingFeaturesAt} から id で探す。 */
export function existingFeatureByIdAt(root: DomainProject, time: TimePoint, featureId: FeatureId): Feature | undefined {
  return existingFeaturesAt(root, time).find((f) => f.id === featureId);
}

/** {@link existingFeatureByIdAt} の地物の、地図での姿。名前と色を画面に出すときに使う。 */
export function displayedFeatureAt(root: DomainProject, time: TimePoint, featureId: FeatureId): Feature | undefined {
  const feature = existingFeatureByIdAt(root, time, featureId);
  return feature && displayedAs(existingFeaturesAt(root, time), feature);
}
const verticesMemo = createLookupMemo((root, time) => sliceVertexStore(sliceMemo.lookup(root, time)));
const vertexReader = createSliceVertexReader();

// 存在する期間の索引。`root.histories` の配列ごとに 1 つ作る。確定すると新しい配列になるので、
// 古い索引は使われない。
const existenceIndexMemo = new WeakMap<DomainProject['histories'], ExistenceIndex>();

/**
 * 記録 `root` の、存在する期間の索引。地物がどの年に存在するかは、
 * `existenceIntervals(liveExistenceIndex(root), featureId)` で調べる。歴史の錨の期間を
 * 直接読まないこと。
 */
export function liveExistenceIndex(root: DomainProject, forCalendar: Calendar = calendar): ExistenceIndex {
  const known = existenceIndexMemo.get(root.histories);
  if (known !== undefined && known.calendar === forCalendar) return known;
  const made = existenceIndexOf(root.histories, forCalendar);
  existenceIndexMemo.set(root.histories, made);
  return made;
}

// `leafAtPoint` の索引。
//
// 分割・穴あけ・輪郭のツールは、カーソルを動かすたびに `leafAtPoint` を呼ぶ。全部を調べると、
// 10 万頂点の地図で 1 回 21ms ほどかかり、カーソルに追いつかない。末端地物を囲む矩形を索引に入れ、
// 近くのものだけを調べる。結果は、全部を調べたときと同じ。
//
// 当たり判定の `HitIndex` は、表示の設定で変わる描画の形を入れたもの。こちらは表示の設定によらず、
// 末端地物そのものを探す。

/**
 * 当たり判定に使う末端地物の id と形。世界を一周する輪郭を持つ面は、ふつうの多角形で
 * 書けないので、`world` に輪の種類を付けて持つ。
 */
type LeafBody = { readonly featureId: FeatureId } & (
  | { readonly shape: GeoMultiPolygon }
  | { readonly world: WorldArea }
);

/** 索引に入れる末端地物。`order` は並びの順で、重なる所では後のもの（上に描いたもの）を選ぶ。 */
type IndexedLeaf = LeafBody & { readonly order: number };

/** (root, time) ごとの、末端地物の索引。 */
interface LeafHitIndex {
  readonly index: SpatialIndex<IndexedLeaf>;
}

/** 索引を探す矩形を広げる幅。丸めの誤差で、当たるものを漏らさないようにする。 */
const LEAF_BROAD_PHASE_EPS = 1e-9;

/**
 * 末端地物の形を、輪ごとに連続した経度に直す。記録の経度は、日付変更線をまたぐと
 * `[179.6, 180.2, -179.9]` のように飛ぶ。そのままでは、見えている形と違う多角形を調べてしまう。
 */
function resolveAlignedLeafShape(
  shape: LeafFeature['shape'],
  vertices: VertexStore,
): GeoMultiPolygon | undefined {
  const resolved = resolveLeafShape(shape, vertices);
  if (resolved === undefined) return undefined;
  // 各多角形について、その外周を基準に寄せる（飛び地は自分の周回を保つ＝片落とししない）。
  return alignPieces(resolved);
}

const alignPieces = (resolved: GeoMultiPolygon): GeoMultiPolygon =>
  resolved.map((polygon) => alignMultiPolygon([polygon])[0]!);

/** 面を当たり判定に掛ける形へ解く。頂点が欠けた面と、輪郭を読めない面は undefined。 */
function leafBodyOf({ id, shape }: LeafFeature, vertices: VertexStore): LeafBody | undefined {
  const drawn = resolveDrawnLeafArea(shape, vertices);
  if (drawn === undefined) return undefined;
  return drawn.kind === 'world' ? { featureId: id, world: drawn.area } : { featureId: id, shape: alignedDisplay(drawn.area) };
}

// 同じ表示用の面を指す当たり判定と強調表示では、経度の位置合わせも繰り返さない。
const alignedDisplays = new WeakMap<GeoMultiPolygon, GeoMultiPolygon>();
function alignedDisplay(area: GeoMultiPolygon): GeoMultiPolygon {
  const known = alignedDisplays.get(area);
  if (known !== undefined) return known;
  const aligned = alignPieces(area);
  alignedDisplays.set(area, aligned);
  return aligned;
}

/** 索引に入れる外接矩形。一周する面は、どの経度でも候補にする。 */
const WHOLE_MAP: BBox = { minX: -180, maxX: 180, minY: -90, maxY: 90 };

/** (root, time) の末端地物の索引を作る。 */
function buildLeafHitIndex(root: DomainProject, time: TimePoint): LeafHitIndex {
  const vertices = verticesAt(root, time);
  const entries: IndexEntry<IndexedLeaf>[] = [];
  // 形を求められない末端地物でも、番号は進める。全部を調べるときと同じ順にするため。
  let order = 0;
  for (const f of featuresAt(root, time)) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const body = leafBodyOf(f, vertices);
    if (body !== undefined) {
      const box = 'world' in body ? WHOLE_MAP : multiPolygonBBox(body.shape);
      if (box !== undefined) {
        entries.push({
          ref: { ...body, order },
          minX: box.minX,
          minY: box.minY,
          maxX: box.maxX,
          maxY: box.maxY,
        });
      }
    }
    order += 1;
  }
  return { index: new SpatialIndex<IndexedLeaf>().bulkLoad(entries) };
}

const leafIndexMemo = createLookupMemo(buildLeafHitIndex);

/** テスト用。索引を使わずに全部を調べ、結果が同じことを確かめる。 */
let leafIndexEnabled = true;
export function setLeafIndexEnabledForTest(enabled: boolean): void {
  leafIndexEnabled = enabled;
}

/**
 * 押した点が、末端地物のどこにあるか。`probes` のどれかが内側にあれば `'inside'`（穴の中と穴の
 * 縁は含まない）、頂点か辺の上にあれば `'boundary'`、どちらでもなければ null。
 *
 * 境界を分けるのは、面の中に下位領域を描いているかを、打った頂点がすべて同じ末端地物の内側か
 * 境界の上にあるかで見分けるため。
 */
function leafBodyLocation(
  body: LeafBody,
  probes: readonly WorldCoordinate[],
): 'inside' | 'boundary' | null {
  if ('world' in body) {
    // 一周する輪はどの周の経度でも同じ答えなので、1 点だけを見る。
    const at = locateInWorldArea(probes[0]!, body.world);
    return at === POINT_LOCATION.Inside ? 'inside' : at === POINT_LOCATION.Boundary ? 'boundary' : null;
  }
  let boundary = false;
  for (const p of probes) {
    const at = locateInPlanarDisplay(p, body.shape);
    if (at === POINT_LOCATION.Inside) return 'inside'; // 内側が最優先。
    if (at === POINT_LOCATION.Boundary) boundary = true;
  }
  return boundary ? 'boundary' : null;
}

/** 囲む矩形に `probes` のどれかが入る末端地物を、並びの順で返す。有限でない点は飛ばす。 */
function leafCandidates(hitIndex: LeafHitIndex, probes: readonly WorldCoordinate[]): IndexedLeaf[] {
  const eps = LEAF_BROAD_PHASE_EPS;
  const seen = new Set<number>();
  const out: IndexedLeaf[] = [];
  // 判定に掛けるのと同じ ±360 度の 3 点で索引を引く。
  for (const { lon, lat } of probes) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    const box: BBox = { minX: lon - eps, maxX: lon + eps, minY: lat - eps, maxY: lat + eps };
    for (const entry of hitIndex.index.search(box)) {
      const ref = entry.ref;
      if (!seen.has(ref.order)) {
        seen.add(ref.order);
        out.push(ref);
      }
    }
  }
  out.sort((a, b) => a.order - b.order);
  return out;
}

/**
 * 押した点の近くの末端地物を、描く順（後のものほど上）に返す。索引を使わないとき
 * （{@link setLeafIndexEnabledForTest}）は、その年の全部を返す。
 */
function leavesNear(
  root: DomainProject,
  time: TimePoint,
  probes: readonly WorldCoordinate[],
): readonly LeafBody[] {
  if (leafIndexEnabled) return leafCandidates(leafIndexMemo.lookup(root, time), probes);
  const vertices = verticesAt(root, time);
  const out: LeafBody[] = [];
  for (const f of featuresAt(root, time)) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    const body = leafBodyOf(f, vertices);
    if (body !== undefined) out.push(body);
  }
  return out;
}

/** その年に存在する地物（系列の順）。同じ (root, time) には同じ配列を返す。書き換えないこと。 */
export function featuresAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return sliceAt(root, time).features;
}

/** その年に存在する地物と頂点。{@link featuresAt} と {@link verticesAt} の元。 */
export function sliceAt(root: DomainProject, time: TimePoint): Slice {
  return sliceMemo.lookup(root, time);
}

/** その年の頂点の表。同じ id は、後の系列のものを使う。同じ (root, time) には同じ表を返す。 */
export function verticesAt(root: DomainProject, time: TimePoint): VertexStore {
  return verticesMemo.lookup(root, time);
}

/**
 * {@link verticesAt} のうち、頂点 `ids` の分だけを返す。確定の途中で変わる記録から、
 * 一部の面情報だけを読むときに使う。
 */
export function vertexBodiesAt(root: DomainProject, time: TimePoint, ids: Iterable<VertexId>): VertexStore {
  return vertexReader.read(sliceMemo.lookup(root, time), ids);
}

/** {@link vertexBodiesAt} で、地物 `features` が引く頂点だけを読む。 */
export function verticesOfAt(root: DomainProject, time: TimePoint, features: readonly Feature[]): VertexStore {
  return vertexBodiesAt(root, time, features.flatMap((feature) => referencedVertexIds(feature)));
}

/**
 * その年の記録にあるすべての地物（系列の順）。下位領域が無いので存在しない集約地物も入る。
 * 上位領域と一緒に終わった地物は入らない。
 *
 * 所属変更と結合の、移動先の候補と確定にだけ使う。画面の一覧には `featuresAt` を使う。
 */
export function recordedFeaturesAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return standingRecordsMemo.lookup(root, time);
}

/** テスト用: (root, time) の覚えを捨てる。 */
export function clearLiveLookupCache(): void {
  recordedMemo.clear();
  existingMemo.clear();
  standingRecordsMemo.clear();
  sliceMemo.clear();
  verticesMemo.clear();
  vertexReader.clear();
  leafIndexMemo.clear();
}

/** その年の地物を id で探す。存在しなければ `undefined`。 */
export function featureByIdAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
): Feature | undefined {
  return featuresAt(root, time).find((f) => f.id === featureId);
}

/**
 * その年に、その地物が存在するか。選択・右クリックのメニュー・確定の前の検査は、どれもこれで
 * 調べる。
 */
export function featureExistsAt(root: DomainProject, time: TimePoint, featureId: FeatureId): boolean {
  return featureByIdAt(root, time, featureId) !== undefined;
}

/**
 * `time` の末端地物のうち、点を含むいちばん上のものの id。無ければ null。分割できるのは
 * 末端地物だけなので、集約地物・点情報・線情報は飛ばす。穴の中と穴の縁は当たらない。
 */
export function leafAtPoint(
  root: DomainProject,
  time: TimePoint,
  point: WorldCoordinate,
): FeatureId | null {
  const probes = probesAround(point);
  let hit: FeatureId | null = null;
  for (const leaf of leavesNear(root, time, probes)) {
    if (leafBodyLocation(leaf, probes) === 'inside') hit = leaf.featureId; // 重なる所では、後の（上に描いた）ものを選ぶ
  }
  return hit;
}

/** {@link leavesAtPointIncludingBoundary} の 1 件。`onBoundary` が真なら、境界の上。 */
export interface LeafPointHit {
  readonly featureId: FeatureId;
  readonly onBoundary: boolean;
}

/**
 * 点が内側か境界の上にある末端地物のすべて。内側のものが先で、それぞれ後に描かれるものが先。
 * 隣り合う国の境の上の点では、両方が入る。無ければ空。
 */
export function leavesAtPointIncludingBoundary(
  root: DomainProject,
  time: TimePoint,
  point: WorldCoordinate,
): readonly LeafPointHit[] {
  const probes = probesAround(point);
  const inside: LeafPointHit[] = [];
  const boundary: LeafPointHit[] = [];
  for (const leaf of leavesNear(root, time, probes)) {
    const { featureId } = leaf;
    const at = leafBodyLocation(leaf, probes);
    if (at === 'inside') inside.unshift({ featureId, onBoundary: false });
    else if (at === 'boundary') boundary.unshift({ featureId, onBoundary: true });
  }
  return [...inside, ...boundary];
}

/**
 * 押した点から、調べる 3 点（通常の範囲に折り返した点と、その ±360 度）を作る。地物は元の経度と ±
 * 360 度のコピーに描かれるので、点のほうをずらす。先に折り返すのは、地図を 2 周以上動かすと ±1
 * 周では届かないため。
 */
function probesAround(point: WorldCoordinate): WorldCoordinate[] {
  const folded = foldToCanonicalTurn(point);
  return [
    folded,
    { lon: folded.lon + LONGITUDE_PERIOD, lat: folded.lat },
    { lon: folded.lon - LONGITUDE_PERIOD, lat: folded.lat },
  ];
}

/**
 * 押した点の経度を、[-180, 180) に近い 1 周へ折り返す。1 周以内なら、値は変わらない。
 * 有限でない値はそのまま返す。
 */
export function foldToCanonicalTurn(point: WorldCoordinate): WorldCoordinate {
  if (!Number.isFinite(point.lon)) return point;
  const turns = Math.round(point.lon / LONGITUDE_PERIOD);
  if (turns === 0) return point;
  return { lon: point.lon - turns * LONGITUDE_PERIOD, lat: point.lat };
}

/**
 * `time` の末端地物 `featureId` の、記録の形。経度は連続した値に直す
 * （{@link resolveAlignedLeafShape}）。無いか、末端地物でなければ undefined。
 *
 * 範囲を測るときに使う。強調して見せる形は {@link leafTargetShapeAt} で求める。
 */
export function leafShapeAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
): GeoMultiPolygon | undefined {
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  return resolveAlignedLeafShape(feature.shape, verticesAt(root, time));
}

/**
 * チェックした地物や、結合・所属変更・分割で選んだ地物を強調するための形。世界を一周する輪郭を
 * 持つ面も返す。輪郭が読めなければ undefined。
 */
export function leafTargetShapeAt(root: DomainProject, time: TimePoint, featureId: FeatureId): TargetShape | undefined {
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const body = leafBodyOf(feature, verticesAt(root, time));
  if (body === undefined) return undefined;
  return 'world' in body ? { world: body.world, range: oneTurnRings(body.world) } : body.shape;
}
