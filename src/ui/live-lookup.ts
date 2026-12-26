// UI layer — live domain-lookup helpers over the committed DomainProject root.
//
// WHY THIS FILE EXISTS (single truth source, 教訓 5.29):
// Several composition-root seams need "the features / vertices effective at the
// current time" and "which leaf is under this world point" computed against the
// LIVE domain root: the U13 consistency binding (spatial detection /
// resolution write-back) and the U26 knife domain-lookup ports
// (resolveFeature / resolveStore / featureAtPoint). Computing those in two
// places would create a二重真実源 that could drift (e.g. the binding resolves a
// feature the hit-test cannot find). This module owns the rule ONCE; both seams
// import it. It is pure (no React, no store) — callers pass the root + time.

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
import { alignMultiPolygon, LONGITUDE_PERIOD } from '../domain/geo/seam';
import { pointInPolygon, POINT_LOCATION } from '../domain/geometry/predicates';
import type { WorldCoordinate } from '../domain/coordinate';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import { multiPolygonBBox, type BBox } from '../domain/spatial/bbox';
import { SpatialIndex, type IndexEntry } from '../domain/spatial/rtree';
import { shapeCirclesWorld } from '../domain/ring';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { isReadableRing, locateInWorldArea, oneTurnRings, type WorldArea } from '../domain/world-ring/world-ring';
import type { TargetShape } from '../render/reaffiliation-batch';

/** The active calendar (gregorian — matches the rest of the composite). */
const calendar: Calendar = getCalendar('gregorian');

// --- (root, time) resolution memo (第13波 Fix A — HIGH perf) -----------------
//
// WHY (教訓 5.29 单一真实源 = 单一 COMPUTATION): this module IS the single
// resolution source for「その時刻に効いている地物 / 頂点」— the renderer, the
// hit-test, the U13 binding, the knife/merge/reparent ports, AND (through the
// injected existence port) the U22 time-change re-validation all funnel here.
//
// A single time-change tick (`setCurrentTime`) re-validates the selection by
// calling the existence port ONCE per selected vertex plus once per selected
// feature — K calls — and every one funnels through `featuresAt` / `verticesAt`.
// Un-memoized, each of those K calls re-`resolveAt`-ed EVERY history and rebuilt
// an O(V_total) `VertexStore` Map only to answer a single `.has()`, then threw it
// away: `setCurrentTime` cost O(K·V_total) per tick and froze scrub / playback at
// the NFR-5.2 scale (≈5000 features → V_total≈6500; K=300 measured ≈272ms/tick,
// past the 100ms playback budget).
//
// The fix keys the resolution by (root IDENTITY, time VALUE) — the SAME keying
// `slide-snap-neighbours`'s per-drag memo already uses. The K repeat calls of one
// tick collapse into ONE build (O(K + V_total)), and every consumer at that
// (root, time) generation shares the SAME `Feature[]` / `VertexStore` instance.
//
// CORRECTNESS — never stale:
//   • `root` is the committed `DomainProject` reference. U16 swaps a NEW root
//     object on ANY edit (immutable value objects + structural sharing), so a
//     reference change invalidates the memo and the next call rebuilds against
//     the edited domain.
//   • `time` is compared by VALUE (`complete` + `completeEquals`): the same
//     resolved year/month/day resolves the same snapshot via `resolveAt`, and a
//     fresh-but-value-equal `TimePoint` (setCurrentTime allocates one each tick)
//     still HITS. A granularity/date change is a value change and rebuilds.
// So a HIT is only ever served when `resolveAt` would have produced the identical
// result — a pure-function memo, not a second truth source.
//
// READ-ONLY SHARING: the shared results are treated as read-only by every caller
// (verified by grep — all iterate / `.some` / `.find` / `.filter` / `.map` / build
// a NEW Map / call the pure `getVertex`/`hasVertex` lookups; none mutate). The
// `VertexStore` is itself immutable (every write helper returns a new store), and
// `Feature`s are immutable value objects. Sharing one instance is therefore safe.
//
// A tiny bounded LRU (capacity 2, mirroring `display-resolution-cache`): the live
// store holds ONE current (root, time) generation queried by every consumer, with
// at most an occasional interleave (a test / a transient second time). Stale
// generations are never re-queried (the store swaps forward), so a larger cache
// would only retain memory.
const LOOKUP_CACHE_CAPACITY = 2;

interface LookupEntry<T> {
  readonly root: DomainProject;
  readonly time: CompleteTimePoint;
  readonly value: T;
}

/**
 * A bounded (root-identity, time-value) LRU over a pure resolver. On a HIT the
 * SAME instance is returned (so a tick's K repeat calls share one build); on a
 * MISS the resolver runs and the result is memoized. Not stale: a root reference
 * swap or a time value change misses and rebuilds (see the module note above).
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

// その年の断面は、存在する地物の断面（`hierarchy/existence.ts`。問 2: 下位領域が 1 つも存在しない集約地物と、
// 上位領域の記録がその年に集約地物として無い直轄領は、記録があっても出さない。頂点も、存在する地物の歴史の錨の
// 分だけ）。地物と頂点は同じ 1 回の組み立てから引き、頂点の表は `verticesAt` が呼ばれたときに初めて組む。
// 記録の断面（その年に効いている歴史の錨に載っている地物の全部）は、存在する地物の断面の元。所属変更と合体の行き先の
// 候補は、ここから「存在しない集約地物」も拾う（`recordedFeaturesAt`）。
const recordedMemo = createLookupMemo((root, time) => recordedSliceAt(firstOwnerHistories(root.histories), time, calendar));
const sliceMemo = createLookupMemo((root, time) => existingSlice(recordedMemo.lookup(root, time)));
const verticesMemo = createLookupMemo((root, time) => sliceVertexStore(sliceMemo.lookup(root, time)));
const vertexReader = createSliceVertexReader();

// 存在する区間の索引（`hierarchy/existence.ts` の `existenceIndexOf`）は、記録 1 式（`root.histories` の配列）ごとに
// 1 回だけ作る。地物ごとの区間の覚えは索引の物に付くので、右の欄・時間軸・押す前の確認が同じ記録で何度引いても、
// 区間を解くのは地物ごとに 1 回になる。確定は新しい配列を作るので、古い索引を引くことはない。
const existenceIndexMemo = new WeakMap<DomainProject['histories'], ExistenceIndex>();

/**
 * 記録 `root` の、存在する区間の索引。画面が「その地物がどの年に存在するか」を引く口はここ 1 本で、区間は
 * `existenceIntervals(liveExistenceIndex(root), featureId)` で引く（歴史の錨をじかに歩いて区間を数えない。問 2 の
 * 段 Q2-2。教訓 §5.114）。
 */
export function liveExistenceIndex(root: DomainProject, forCalendar: Calendar = calendar): ExistenceIndex {
  const known = existenceIndexMemo.get(root.histories);
  if (known !== undefined && known.calendar === forCalendar) return known;
  const made = existenceIndexOf(root.histories, forCalendar);
  existenceIndexMemo.set(root.histories, made);
  return made;
}

// ===========================================================================
// BROAD-PHASE SPATIAL INDEX for `leafAtPoint` (S3d — 個別 leaf 照会の高速化)
// ===========================================================================
//
// WHY (実測: 実データ full で leafAtPoint ≈21ms/呼び出し、99,314 頂点): the knife /
// drill / ring-edit `featureAtPoint` ports all call `leafAtPoint`
// on every target-selection click AND (tool hover追従) on pointer-move. Un-indexed it
// is O(全頂点) per call: it `resolveLeafShape`s EVERY leaf (allocating all 99,314 ring
// coordinates) and ray-casts point-in-polygon over EVERY resolved ring, three times
// (the canonical click plus its ±360° replicas). A single click is within budget; a
// hover stream at 60fps is not.
//
// The fix mirrors the pointer hit-test's broad phase (S3c, live-hit-test.ts): an RBush
// (U10 `SpatialIndex`) over each leaf's WORLD-space bbox lets a query test only the
// handful of leaves whose bbox is near the click, then run the EXACT same
// `pointInPolygon` test on the SAME pre-resolved shape — so the returned FeatureId is
// byte-identical to the full scan (the index only skips leaves the exact test would
// have rejected anyway).
//
// LIFECYCLE (task: live-lookup 既存の (root,time) メモ化と同じ世代キーに相乗り): the
// index is a pure function of `(root identity, time value)` — the SAME key the
// `featuresAt` / `verticesAt` memos already use — so it rides on the identical
// `createLookupMemo` (a root-swap = any committed edit, or a time change, misses and
// rebuilds; a repeat call at the same generation HITS). It is built LAZILY on the first
// `leafAtPoint` of a generation and each build reuses the memoized `featuresAt` /
// `verticesAt` results, so `resolveLeafShape` is run ONCE per generation (not once per
// leaf per pointer event). This is a DIFFERENT set from the S3c `HitIndex`, which
// indexes the DISPLAY-resolved (集約/実形状/省略) draw set keyed by `DisplayResolution`;
// `leafAtPoint` scans the RAW leaf bodies regardless of display-control (HB3-16), so it
// needs its own leaf-body index. The shared PARTS — the bbox computation
// (`multiPolygonBBox`) and the RBush wrapper (`SpatialIndex`) — are the SAME domain-layer
// single source both indexes use (no HitIndex 二重実装), so the only leaf-specific piece
// is the fixed ±360° probe enumeration below (which the raw scan already fixed at three
// turns — `leafAtPoint` has no camera, unlike the S3c wrap enumeration).
//
// WRAP 単一真実源: candidate enumeration probes the index at the SAME three ±360° replica
// longitudes the exact test does (canonical + one turn each side). A probe that lands
// inside a leaf polygon is within that polygon's bbox ⊆ the leaf's bbox, so no reachable
// leaf is ever dropped (描画 ⊇ ヒット); the exact test then decides.

/**
 * 当たり判定に掛ける末端 1 つ: id と形。形は {@link resolveAlignedLeafShape} で解いたもので、世界を一周する輪郭を持つ面
 * （平らな多角形で書けない。技術方針 §6.27）だけは `world` に輪の種類つきで持つ。
 */
type LeafBody = { readonly featureId: FeatureId } & (
  | { readonly shape: GeoMultiPolygon }
  | { readonly world: WorldArea }
);

/**
 * One indexed leaf body: its id, PRE-RESOLVED shape (the `resolveLeafShape` output the
 * exact test runs `pointInPolygon` on — computed ONCE at build, not per query), and its
 * position in the filtered-leaf scan order. Candidates are iterated in `order` so a
 * containment TIE resolves to the SAME leaf the full scan's later-wins keeps (最前面
 * タイブレーク — a later leaf drawn on top wins).
 */
type IndexedLeaf = LeafBody & { readonly order: number };

/** The per-(root, time) broad-phase index over the raw leaf bodies. */
interface LeafHitIndex {
  readonly index: SpatialIndex<IndexedLeaf>;
}

/**
 * Tiny relative/absolute widening of the leaf broad-phase query box so a probe that the
 * EXACT `pointInPolygon` accepts is never pruned by float rounding in the bbox↔predicate
 * round-trip. It only over-includes; the exact test still decides the hit.
 */
const LEAF_BROAD_PHASE_EPS = 1e-9;

/**
 * 生の頂点から解いた末端の形を、**リングごとに連続経度へ戻した**もの（増分 3 の手直し A2）。
 *
 * `resolveLeafShape` は保存されている代表値をそのまま返すので、日付変更線をまたぐ地物は
 * 経度が折り返された姿（例 `[179.6, 180.2, -179.9]`）で出てくる。この列をそのまま
 * `pointInPolygon` に掛けると、**リングの中に 360 度の飛びがある別の多角形**を判定して
 * しまい、画面に見えている形と当たり判定が食い違う（バグ狩り #1: 継ぎ目で吸着して作った面が
 * ナイフ・FR-29・所属変更で「別の場所にある」ことになる）。
 *
 * 描画側（`resolve-display-shapes` の `unwrapShape`）は既に `alignMultiPolygon` で連続へ
 * 戻している。**当たり判定と、道具の対象の強調（`leafShapeAt`）もこの 1 本を通す**ことで、
 * 描く・掴む・断るの 3 つが 1 つの形について同じ答えを出す（教訓 5.29 / 5.30）。
 * 継ぎ目をまたがない地物では閉じた展開も寄せも恒等なので、従来と 1 ビットも変わらない。
 */
function resolveAlignedLeafShape(
  shape: LeafFeature['shape'],
  vertices: VertexStore,
): GeoMultiPolygon | undefined {
  const resolved = resolveLeafShape(shape, vertices);
  if (resolved === undefined) return undefined;
  // 破片ごとに、その破片自身の外周を基準に寄せる（飛び地は自分の周回を保つ＝片落とししない）。
  return resolved.map((polygon) => alignMultiPolygon([polygon])[0]!);
}

/** 面を当たり判定に掛ける形へ解く。頂点が欠けた面と、輪郭を読めない面は undefined。 */
function leafBodyOf({ id, shape }: LeafFeature, vertices: VertexStore): LeafBody | undefined {
  if (shapeCirclesWorld(shape)) {
    const world = readableWorldArea(shape, vertices);
    return world && { featureId: id, world };
  }
  const aligned = resolveAlignedLeafShape(shape, vertices);
  return aligned && { featureId: id, shape: aligned };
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

/**
 * TEST-ONLY toggle: force `leafAtPoint` to bypass the broad-phase index and run the full
 * linear scan, so a property test can assert the indexed and un-indexed paths return
 * byte-identical results for the SAME inputs (索引ありなしで返り値一致). Never toggled in
 * production. Reset via `setLeafIndexEnabledForTest(true)`.
 */
let leafIndexEnabled = true;
export function setLeafIndexEnabledForTest(enabled: boolean): void {
  leafIndexEnabled = enabled;
}

/**
 * 末端の形の **どこに** 押した点があるか。索引の道と全走査の道、{@link leafAtPoint} と
 * {@link leavesAtPointIncludingBoundary} が掛ける判定はこの 1 本である（教訓 5.30 単一判定）。
 *
 * ±360 度の `probes` のどれかが、どれかの破片の真に内側にあれば `'inside'`（穴の中や穴の縁は
 * 内側でない。`pointInPolygon` が穴を見る）。内側が無く、境界の上（リングの頂点や辺にちょうど
 * 乗っている）があれば `'boundary'`。どちらも無ければ null。
 *
 * **境界を分けて返す理由**（増分 3 の手直し B1）: FR-29 の入れ子の見分けは「打った頂点が全部、
 * 同じ末端の内側**または境界の上**なら入れ子」である（所有者裁定待ちの規則。設計 S3-2 の穴を
 * 塞いだ形）。親の角へ吸着した頂点は必ず境界の上に載るので、境界を「内側でない」とだけ扱うと
 * **吸着した瞬間に入れ子と認めてもらえなくなる**（打つ順で結果が変わる欠陥）。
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
 * The leaf candidates whose bbox contains one of the ±360° `probes` — a
 * conservative SUPERSET of the leaves the full scan would test-and-hit, returned in
 * scan (`order`) order so the later-wins tie-break is byte-identical. A probe with a
 * non-finite longitude/latitude contributes no box (its `pointInPolygon` is never
 * Inside either, so the full scan finds nothing there — consistent).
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
 * 索引の道（本番）は、`probes` のどれかが外接矩形に入る末端だけを返す（当たりうる末端の上位集合を、
 * 全走査と同じ順で）。索引を切った道（{@link setLeafIndexEnabledForTest} のテストだけ）は、その年の末端の
 * 全部を同じ規則で解いて返す。外した末端はどれも外接矩形に探る点が無く、判定が当たらないものなので、
 * 2 つの道の答えは 1 ビットも違わない（索引ありなしで返り値一致。性質テストが見る）。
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
 * Memoized by (root identity, time value): a repeated call at the same generation
 * returns the SAME array instance (see the module note — collapses a tick's K
 * existence-port calls into one build; never stale). The result is READ-ONLY.
 */
export function featuresAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return sliceAt(root, time).features;
}

/** その年に存在する地物の断面（{@link featuresAt} と {@link verticesAt} の元）。同じ覚えに乗る。 */
export function sliceAt(root: DomainProject, time: TimePoint): Slice {
  return sliceMemo.lookup(root, time);
}

/**
 * その年の頂点の表（存在する地物の歴史の錨の頂点を、系列の順に重ねて後勝ち）。
 *
 * Memoized by (root identity, time value): a repeated call at the same generation
 * returns the SAME `VertexStore` instance (see the module note). The store is
 * immutable, so sharing it is safe; the result is READ-ONLY.
 */
export function verticesAt(root: DomainProject, time: TimePoint): VertexStore {
  return verticesMemo.lookup(root, time);
}

/**
 * {@link verticesAt} の表のうち、頂点 `ids` だけ（体は同じ）。確定の途中で書くたびに替わる根から、面の数枚だけを読むときに
 * 使う（全部の頂点の表を組み直さない）。
 */
export function vertexBodiesAt(root: DomainProject, time: TimePoint, ids: Iterable<VertexId>): VertexStore {
  return vertexReader.read(sliceMemo.lookup(root, time), ids);
}

/** {@link vertexBodiesAt} で、地物 `features` が引く頂点だけを読む。 */
export function verticesOfAt(root: DomainProject, time: TimePoint, features: readonly Feature[]): VertexStore {
  return vertexBodiesAt(root, time, features.flatMap((feature) => referencedVertexIds(feature)));
}

/**
 * その年の記録の断面の地物（その年に効いている歴史の錨に載っている地物の全部。系列の順）。`featuresAt` に出ない
 * 「その年に存在しない集約地物」（記録はあるが下位領域が居ない）を含む。所属変更と合体の行き先の候補と、その確定が
 * 読む地物を作るのにだけ使う（`hierarchy/existence.ts` の `absentAggregates`、`affiliation/candidates.ts` の
 * `featuresWithDestination`）。画面に出す断面は `featuresAt`。`featuresAt` と同じ覚えに乗る。
 */
export function recordedFeaturesAt(root: DomainProject, time: TimePoint): readonly Feature[] {
  return recordedMemo.lookup(root, time).features;
}

/**
 * Drop the (root, time) resolution memos. The memo keys on input IDENTITY / VALUE,
 * so a stale entry can never be served while the live store holds a new root — this
 * exists ONLY for test isolation (a test that asserts build-vs-hit reference
 * behaviour must start from a clean slate).
 */
export function clearLiveLookupCache(): void {
  recordedMemo.clear();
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
 * その年にその地物が存在するか（{@link featureByIdAt} で引けるか）。選択の時刻の確かめ・右クリックの
 * 項目を押したときの確かめ・確定の前の時刻の確かめが、この 1 本で答える。
 */
export function featureExistsAt(root: DomainProject, time: TimePoint, featureId: FeatureId): boolean {
  return featureByIdAt(root, time, featureId) !== undefined;
}

/**
 * Hit-test a world point against the LEAF features effective at `time`, returning
 * the id of the topmost leaf whose resolved shape contains the point, else null
 * (the knife `featureAtPoint` port). Only leaf features are split targets
 * (FR-44 / 教訓 5.25), so aggregates / points / lines are skipped here — the
 * geometry path never sees a non-leaf. The domain `pointInPolygon` predicate is
 * the single containment rule (穴透過 honoured); a point on a hole edge or inside
 * a hole is NOT a hit. 世界を一周する輪郭を持つ面（FR-07）も同じように当たる。
 *
 * Iteration order: later histories win on overlap (drawn-on-top wins), matching
 * the paint order; a tie is rare because terminal overlaps are conflicts.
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
 * 押した点から、当たり判定で探る 3 点（正準の周回へ折り返した点と、その ±360 度）を作る。
 *
 * The renderer draws each polygon at its canonical longitude AND at ±360°
 * replicas (a polygon spanning the antimeridian, e.g. 179..181, is shown wrapped
 * as a −179.5 replica). The hit-test must agree with what the user sees, so we
 * probe the click point in each ±360° longitude frame as well as the canonical
 * one. Testing the POINT at ±360 (rather than re-wrapping every polygon) covers
 * every replica with the same containment rule (穴透過 honoured). 単一真実源.
 *
 * **押した点を正準の周回へ折り返してから探る**（増分 3 の手直し A4。反証 #3）。
 * 地図を東西へ 2 周以上パンすると `screenToWorld` が返す経度は 540 や −900 になる。
 * 探るのは ±1 周ぶんだけなので、そのままでは **2 周目から先で照会が黙って外れる**
 * （画面には地物が見えているのに FR-29 が断らなくなり、ナイフも対象を見つけられない）。
 * 折り返しは丸ごとの回転数を引くだけなので、1 周以内では 1 ビットも変わらない。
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
 * 押した点を **正準の周回**（[-180, 180) を中心とする 1 周ぶん）へ折り返す（A4）。
 * 丸ごとの回転数だけを引くので、緯度は触らず、経度も 1 周以内なら値が変わらない。
 * 有限でない値はそのまま返す（下流の `pointInPolygon` はどのみち当たらない）。
 */
export function foldToCanonicalTurn(point: WorldCoordinate): WorldCoordinate {
  if (!Number.isFinite(point.lon)) return point;
  const turns = Math.round(point.lon / LONGITUDE_PERIOD);
  if (turns === 0) return point;
  return { lon: point.lon - turns * LONGITUDE_PERIOD, lat: point.lat };
}

/**
 * The resolved multipolygon shape of the leaf `featureId` at `time`, for the tools'
 * target emphasis (through {@link leafTargetShapeAt}), or undefined when it is absent / not a leaf.
 *
 * SEAM CONTINUITY (bughunt #12 Fix B — 単一真実源, 技術方針 R3): `resolveLeafShape`
 * returns RAW stored representatives, so a leaf straddling the antimeridian comes back
 * with FOLDED longitudes (e.g. a ring [170, -170, -170, 170]). The renderer's
 * `primitiveLonSpan` then measures a naive ~340° span for that emphasis `shape`
 * primitive and tiles it as a near-full-width (~358°) band across the whole map — a
 * drift from the CONFIRMED area, whose display path (resolve-display-shapes'
 * `unwrapShape`) already funnels each polygon piece through `alignMultiPolygon` to make
 * every ring a CONTINUOUS run. We pass the resolved shape through the SAME per-piece
 * alignment here so all three tools' target emphasis is a continuous short-way run that
 * matches the committed geometry exactly (same align source) — the per-piece rule is
 * {@link resolveAlignedLeafShape}, the SAME function the hit-test resolves with. A non-seam
 * (single-branch) leaf is unchanged: the closed unwrap is the identity and the anchor
 * adds 0 turns, so the common case is byte-for-byte as before.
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
 * 印を付けた地物と、結合・所属変更・分割で選んだ地物を強調するための、末端地物の形。平らな多角形で書けない、世界を一周する
 * 輪郭を持つ面も返す（{@link leafShapeAt} は返さない）。輪郭が読めなければ undefined。
 */
export function leafTargetShapeAt(root: DomainProject, time: TimePoint, featureId: FeatureId): TargetShape | undefined {
  const feature = featureByIdAt(root, time, featureId);
  if (feature === undefined || feature.kind !== FEATURE_KIND.Leaf) return undefined;
  if (!shapeCirclesWorld(feature.shape)) return leafShapeAt(root, time, featureId);
  const world = readableWorldArea(feature.shape, verticesAt(root, time));
  return world && { world, range: oneTurnRings(world) };
}
