// UI 層: 確定済みの DomainProject から、その年の地物・頂点と、押した点の下の末端地物を引く。
//
// 整合の検査（U13）、ナイフ（U26）、当たり判定などが、ここを使う。別々に計算すると、片方で見つかる地物がもう片方で
// 見つからなくなる（教訓 5.29）。React とストアには依存しない。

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
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { WorldCoordinate } from '../domain/coordinate';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { multiPolygonBBox, type BBox } from '../domain/spatial/bbox';
import { SpatialIndex, type IndexEntry } from '../domain/spatial/rtree';
import { shapeCirclesWorld } from '../domain/ring';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { drawnPlanarWithSeams } from '../domain/world-ring/feature-world-area';
import { joinWorldDisplaySeams } from '../domain/world-ring/join-display-seams';
import { isReadableRing, locateInWorldArea, oneTurnRings, type WorldArea } from '../domain/world-ring/world-ring';
import type { TargetShape } from '../render/reaffiliation-batch';

/** The active calendar (gregorian — matches the rest of the composite). */
const calendar: Calendar = getCalendar('gregorian');

// --- (root, time) ごとの覚え ---
//
// 年を 1 回動かすと、選択の確かめが、選んだ頂点と地物の数だけ `featuresAt`・`verticesAt` を呼ぶ。毎回組み立てると、5,000 件の
// 規模で 1 回 270ms ほどかかり、再生の 100ms に収まらない。(root, time) で覚え、組み立てを 1 回にする。
//
//   - `root` は参照で比べる。編集のたびに新しい root になるので、古い結果は返らない。
//   - `time` は値で比べる（`completeEquals`）。同じ年月日なら、別の `TimePoint` でも同じ結果になる。
//
// 返した結果は呼び出し側で共有するので、書き換えない。覚えるのは 2 件まで。ふつうは現在の 1 件しか引かれず、増やしても
// メモリを使うだけである。
const LOOKUP_CACHE_CAPACITY = 2;

interface LookupEntry<T> {
  readonly root: DomainProject;
  readonly time: CompleteTimePoint;
  readonly value: T;
}

/** 参照で比べる root と、値で比べる time ごとに、`resolve` の結果を覚える。使われていないものから捨てる。 */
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
          // Promote to most-recently-used so the live generation is last evicted.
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

// その年の状態は、存在する地物の一覧とする（`hierarchy/existence.ts`。問 2: 下位領域が 1 つも存在しない集約地物と、
// 上位領域の記録がその年に集約地物として無い直轄領は、記録があっても出さない。頂点も、存在する地物の歴史の錨の
// 分だけにする）。地物と頂点は同じ 1 回の組み立てから取得し、頂点の表は `verticesAt` が呼ばれたときに初めて
// 作成する。記録上の全地物（その年に有効な歴史の錨に含まれる地物のすべて）は、存在する地物の一覧の元になる。
// 所属変更と合体の行き先の候補は、ここから「存在しない集約地物」も拾う（`recordedFeaturesAt`）。
const recordedMemo = createLookupMemo((root, time) => recordedSliceAt(firstOwnerHistories(root.histories), time, calendar));
const existingMemo = createLookupMemo((root, time) => existingSlice(recordedMemo.lookup(root, time)));
const sliceMemo = createLookupMemo((root, time) => asSingleAreas(existingMemo.lookup(root, time)));

/**
 * その年に存在する地物を、直轄領だけになった国も集約地物と直轄領に分けたまま返す。国と直轄領の記録を別々に書き換える
 * 合体・所属変更と、形の記録を持つ地物の番号で通す重なりの検出・解決・修復・形の検査に使う。
 */
export function existingFeaturesAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return existingRootSliceAt(root, time).features;
}

/** {@link existingFeaturesAt} の元の断面。 */
export function existingRootSliceAt(root: DomainProject, time: TimePoint): Slice {
  return existingMemo.lookup(root, time);
}

/** {@link existingFeaturesAt} から番号で引く。重なりの検出・解決と形の検査は、どの年も形の記録を持つ地物の番号で通す。 */
export function existingFeatureByIdAt(root: DomainProject, time: TimePoint, featureId: FeatureId): Feature | undefined {
  return existingFeaturesAt(root, time).find((f) => f.id === featureId);
}

/** {@link existingFeatureByIdAt} の地物の、地図での姿（名前・色を画面に出すとき）。 */
export function displayedFeatureAt(root: DomainProject, time: TimePoint, featureId: FeatureId): Feature | undefined {
  const feature = existingFeatureByIdAt(root, time, featureId);
  return feature && displayedAs(existingFeaturesAt(root, time), feature);
}
const verticesMemo = createLookupMemo((root, time) => sliceVertexStore(sliceMemo.lookup(root, time)));
const vertexReader = createSliceVertexReader();

// 存在する区間の索引（`hierarchy/existence.ts` の `existenceIndexOf`）は、`root.histories` の配列ごとに 1 回だけ
// 作成する。地物ごとの区間のキャッシュは索引オブジェクトに紐づくため、右の欄・時間軸・押す前の確認が同じ配列を
// 何度参照しても、区間の算出は地物ごとに 1 回で済む。確定時には新しい配列を作るため、古い索引を参照することはない。
const existenceIndexMemo = new WeakMap<DomainProject['histories'], ExistenceIndex>();

/**
 * 記録 `root` の、存在する区間の索引。画面が「その地物がどの年に存在するか」を参照する関数はここに一本化し、
 * 区間は `existenceIntervals(liveExistenceIndex(root), featureId)` で取得する（歴史の錨を直接走査して区間を
 * 数えない。問 2 の段 Q2-2。教訓 §5.114）。
 */
export function liveExistenceIndex(root: DomainProject, forCalendar: Calendar = calendar): ExistenceIndex {
  const known = existenceIndexMemo.get(root.histories);
  if (known !== undefined && known.calendar === forCalendar) return known;
  const made = existenceIndexOf(root.histories, forCalendar);
  existenceIndexMemo.set(root.histories, made);
  return made;
}

// --- `leafAtPoint` の索引 ---
//
// 分割・穴あけ・リング編集の道具は、押したときとカーソルを動かすたびに `leafAtPoint` を呼ぶ。索引が無いと、実データ
// （99,314 頂点）で 1 回 21ms ほどかかり、カーソルに追いつかない。末端地物の外接矩形を RBush（U10 `SpatialIndex`）に入れ、
// 近くのものだけを `pointInPolygon` で調べる。外すのは、調べても当たらないものだけなので、結果は全部を調べたときと同じ。
//
// 索引は `featuresAt`・`verticesAt` と同じ (root, time) で覚え、最初に使うときに作る。当たり判定の `HitIndex` は、集約や
// 省略をした後の描く形を入れたもので、これとは別に要る。こちらは表示の設定によらず、末端地物そのものを探す（HB3-16）。
//
// 探す点は、判定と同じ 3 つの周回（元の経度と ±360°）にする。

/**
 * 当たり判定に掛ける末端 1 つ: id と形。形は {@link leafBodyOf} で解いたもので、世界を一周する輪郭を持つ面
 * （平らな多角形で書けない。技術方針 §6.27）だけは `world` に輪の種類つきで持つ。
 */
type LeafBody = { readonly featureId: FeatureId } & (
  | { readonly shape: GeoMultiPolygon }
  | { readonly world: WorldArea }
);

/**
 * 索引に入れる末端地物 1 件。形は作るときに 1 回だけ解決する。`order` は走査の順で、重なる所では後のもの（上に描いた
 * もの）を選ぶために使う。
 */
type IndexedLeaf = LeafBody & { readonly order: number };

/** The per-(root, time) broad-phase index over the raw leaf bodies. */
interface LeafHitIndex {
  readonly index: SpatialIndex<IndexedLeaf>;
}

/** 索引を探す矩形を広げる幅。`pointInPolygon` が当たりとする点を、丸めの誤差で漏らさないようにする。 */
const LEAF_BROAD_PHASE_EPS = 1e-9;

/**
 * 末端の形を解決し、リングごとに連続した経度に直す。
 *
 * `resolveLeafShape` は保存された経度をそのまま返すので、日付変更線をまたぐ地物は `[179.6, 180.2, -179.9]` のように飛ぶ。
 * そのまま `pointInPolygon` に渡すと、見えている形と違う多角形を調べてしまう。描画（`resolve-display-shapes` の
 * `unwrapShape`）と同じ `alignMultiPolygon` で直し、当たり判定と、道具の対象の強調（`leafShapeAt`）の両方で使う
 * （教訓 5.29 / 5.30）。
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
  if (shapeCirclesWorld(shape)) {
    const world = readableWorldArea(shape, vertices);
    return world && { featureId: id, world: joinWorldDisplaySeams(world) ?? world };
  }
  const resolved = resolveLeafShape(shape, vertices);
  if (resolved === undefined) return undefined;
  const drawn = drawnPlanarWithSeams(resolved);
  return drawn.kind === 'world' ? { featureId: id, world: drawn.area } : { featureId: id, shape: alignPieces(drawn.area) };
}

/** 世界を一周する輪郭を持つ面の土地。読めない輪があれば undefined。 */
function readableWorldArea(shape: LeafFeature['shape'], vertices: VertexStore): WorldArea | undefined {
  const world = resolveWorldArea(shape, vertices);
  return world?.every(({ outer, holes }) => [outer, ...holes].every(isReadableRing)) === true ? world : undefined;
}

/** 索引に入れる外接矩形。一周する面は、どの経度でも候補にする。 */
const WHOLE_MAP: BBox = { minX: -180, maxX: 180, minY: -90, maxY: 90 };

/** Build the leaf-body index for `(root, time)` — one `resolveLeafShape` sweep + bboxes. */
function buildLeafHitIndex(root: DomainProject, time: TimePoint): LeafHitIndex {
  const vertices = verticesAt(root, time);
  const entries: IndexEntry<IndexedLeaf>[] = [];
  // `order` mirrors `leafAtPoint`'s iteration index over the FILTERED leaves: it advances
  // for every leaf (even one whose shape is unresolvable / empty and thus not inserted, so
  // both are skipped exactly as the scan skips them) so the relative order of the INDEXED
  // leaves matches the scan's later-wins order.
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

/** テスト用: 索引を使わず全部を調べる。索引の有無で結果が同じことを確かめる。本番では切り替えない。 */
let leafIndexEnabled = true;
export function setLeafIndexEnabledForTest(enabled: boolean): void {
  leafIndexEnabled = enabled;
}

/**
 * 押した点が、末端の形のどこにあるか。索引を使うときも使わないときも、{@link leafAtPoint} と
 * {@link leavesAtPointIncludingBoundary} がこれで決める（教訓 5.30）。
 *
 * `probes` のどれかが内側にあれば `'inside'`（穴の中と穴の縁は内側でない）。内側に無く、リングの頂点か辺の上にあれば
 * `'boundary'`。どちらでもなければ null。
 *
 * 境界を分けるのは、入れ子（FR-29）を「打った頂点が全部、同じ末端の内側か境界の上」で見分けるためである。親の角へ
 * 吸着した頂点は境界の上にあるので、内側でないとだけ答えると、吸着したときに入れ子と認められない。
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
  for (const polygon of body.shape) {
    for (const p of probes) {
      const at = pointInPolygon(p, polygon);
      if (at === POINT_LOCATION.Inside) return 'inside'; // 内側が最優先。
      if (at === POINT_LOCATION.Boundary) boundary = true;
    }
  }
  return boundary ? 'boundary' : null;
}

/**
 * 外接矩形に `probes` のどれかが入る末端地物を、走査の順（`order`）で返す。有限でない点は飛ばす。
 */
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
 * 押した点の近くの末端を、描く順（後のものほど上）に並べる。{@link leafAtPoint} と
 * {@link leavesAtPointIncludingBoundary} はこの並びに {@link leafBodyLocation} を掛ける。
 *
 * 本番は索引を使い、`probes` のどれかが外接矩形に入る末端だけを返す。索引を切ると（{@link setLeafIndexEnabledForTest} の
 * テストだけ）、その年の末端を全部返す。どちらでも結果が同じことを、性質テストが見る。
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

/**
 * その年に存在する地物（`hierarchy/existence.ts` の `existingSliceAt`。効いている歴史の錨に載っている地物のうち、
 * その年に存在するものを系列の順に並べる。同じ id の重複は除かない）。
 *
 * 同じ (root, time) には同じ配列を返す。書き換えない。
 */
export function featuresAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return sliceAt(root, time).features;
}

/** その年に存在する地物の断面（{@link featuresAt} と {@link verticesAt} の元）。同じ覚えに乗る。 */
export function sliceAt(root: DomainProject, time: TimePoint): Slice {
  return sliceMemo.lookup(root, time);
}

/**
 * その年の頂点の表（存在する地物の歴史の錨の頂点を、系列の順に重ねて後勝ち）。同じ (root, time) には同じ表を返す。
 */
export function verticesAt(root: DomainProject, time: TimePoint): VertexStore {
  return verticesMemo.lookup(root, time);
}

/**
 * {@link verticesAt} の表のうち、頂点 `ids` の分だけを返す（実体は同じ）。確定処理の途中で書き込むたびに差し替わる
 * ルートから、一部の面情報だけを読むときに使う（全頂点の表を作り直さない）。
 */
export function vertexBodiesAt(root: DomainProject, time: TimePoint, ids: Iterable<VertexId>): VertexStore {
  return vertexReader.read(sliceMemo.lookup(root, time), ids);
}

/** {@link vertexBodiesAt} で、地物 `features` が引く頂点だけを読む。 */
export function verticesOfAt(root: DomainProject, time: TimePoint, features: readonly Feature[]): VertexStore {
  return vertexBodiesAt(root, time, features.flatMap((feature) => referencedVertexIds(feature)));
}

/**
 * その年の記録上の地物一覧（その年に有効な歴史の錨に含まれる地物のすべて。系列の順）。`featuresAt` に出ない「その
 * 年に存在しない集約地物」（記録はあるが下位領域が無い）を含む。所属変更と合体の行き先の候補と、その確定時に
 * 参照する地物を作るのにだけ使う（`hierarchy/existence.ts` の `absentAggregates`、`affiliation/candidates.ts` の
 * `featuresWithDestination`）。画面に表示する一覧は `featuresAt`。`featuresAt` と同じキャッシュに乗る。
 */
export function recordedFeaturesAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return recordedMemo.lookup(root, time).features;
}

/** テスト用: (root, time) の覚えを捨てる。 */
export function clearLiveLookupCache(): void {
  recordedMemo.clear();
  existingMemo.clear();
  sliceMemo.clear();
  verticesMemo.clear();
  vertexReader.clear();
  leafIndexMemo.clear();
}

/**
 * Resolve a single feature by id at `time` (the knife `resolveFeature` port).
 * Returns `undefined` when no feature with that id is effective at the time.
 */
export function featureByIdAt(
  root: DomainProject,
  time: TimePoint,
  featureId: FeatureId,
): Feature | undefined {
  return featuresAt(root, time).find((f) => f.id === featureId);
}

/**
 * その年にその地物が存在するか（{@link featureByIdAt} で取得できるか）。選択時の時刻確認・右
 * クリックメニュー項目の実行時確認・確定前の時刻確認は、すべてこの関数で判定する。
 */
export function featureExistsAt(root: DomainProject, time: TimePoint, featureId: FeatureId): boolean {
  return featureByIdAt(root, time, featureId) !== undefined;
}

/**
 * `time` に効いている末端地物のうち、点を含む一番上のものの ID を返す。無ければ null。
 *
 * 分割できるのは末端地物だけなので（FR-44 / 教訓 5.25）、集約地物・点情報・線情報は飛ばす。穴の中と穴の縁は当たらない。
 * 世界を一周する輪郭を持つ面（FR-07）も同じように当たる。重なる所では、後の歴史（上に描いたもの）を選ぶ。
 */
export function leafAtPoint(
  root: DomainProject,
  time: TimePoint,
  point: WorldCoordinate,
): FeatureId | null {
  const probes = probesAround(point);
  let hit: FeatureId | null = null;
  for (const leaf of leavesNear(root, time, probes)) {
    if (leafBodyLocation(leaf, probes) === 'inside') hit = leaf.featureId; // later leaf on top wins
  }
  return hit;
}

/** {@link leavesAtPointIncludingBoundary} の 1 件。`onBoundary` が真なら「線の上」である。 */
export interface LeafPointHit {
  readonly featureId: FeatureId;
  readonly onBoundary: boolean;
}

/**
 * 点が内側か境界の上にある末端の全部。{@link leafAtPoint} と同じ探し方（索引・±360 度の複製・押した点の折り返し）を通る。
 *
 * 内側のものを先に、境界の上のものを後に並べ、それぞれ後に描かれるものを先にする。隣り合う国の境の上の点は、両方の国の
 * 境界の上にある（B725）。どれにも触れていなければ空。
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
 * 押した点から、当たり判定で調べる 3 点（正準の周回へ折り返した点と、その ±360 度）を作る。
 *
 * 地物は元の経度と ±360° の複製に描かれるので（179..181 の面は −179.5 にも見える）、点のほうをずらして調べる。
 *
 * 先に正準の周回へ折り返す。地図を東西へ 2 周以上動かすと、経度は 540 や −900 になり、±1 周だけでは、見えている地物に
 * 当たらない。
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
 * 押した点を正準の周回（[-180, 180) を中心とする 1 周ぶん）へ折り返す。回転数だけを引くので、1 周以内なら値は変わらない。
 * 有限でない値はそのまま返す。
 */
export function foldToCanonicalTurn(point: WorldCoordinate): WorldCoordinate {
  if (!Number.isFinite(point.lon)) return point;
  const turns = Math.round(point.lon / LONGITUDE_PERIOD);
  if (turns === 0) return point;
  return { lon: point.lon - turns * LONGITUDE_PERIOD, lat: point.lat };
}

/**
 * `time` の末端地物 `featureId` の形を、道具の対象の強調のために返す（{@link leafTargetShapeAt} から使う）。居ないか、末端で
 * なければ undefined。
 *
 * 記録の輪の図形を {@link resolveAlignedLeafShape} で連続した経度に直す（技術方針 R3）。直さないと、日付変更線をまたぐ
 * 地図のほぼ全幅に広がると誤って読む。範囲の測定用の記録の輪であり、対象の強調には {@link leafTargetShapeAt} の
 * 表示の形を使う。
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
 * 印を付けた地物と、結合・所属変更・分割で選んだ地物を強調するための、末端地物の形状。平らな多角形で表現できない、
 * 世界を一周する輪郭を持つ面も返す（{@link leafShapeAt} は返さない）。輪郭が読めなければ undefined。
 */
export function leafTargetShapeAt(root: DomainProject, time: TimePoint, featureId: FeatureId): TargetShape | undefined {
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  const body = leafBodyOf(feature, verticesAt(root, time));
  if (body === undefined) return undefined;
  return 'world' in body ? { world: body.world, range: oneTurnRings(body.world) } : body.shape;
}
