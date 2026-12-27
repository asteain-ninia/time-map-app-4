// 重なりの解決の書き戻し（U06）: 優先した面の形を削る面から引き、溶接・角の共有・錨の割り方を揃えて
// 削る面の自分の歴史の錨へ書く。確定の束ね（`consistency-binding.ts`）が提案ごとに結び付ける。

import { effectiveEnd, resolveAt, withEntrySnapshot } from '../domain/anchor-series';
import { finishProcessSteps, type Conflict, type Resolution, type ResolutionRow } from '../domain/consistency/index';
import { asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { reshapeInOwnHistory } from '../domain/editing/anchor-write';
import { findHistoryIn } from '../domain/editing/containing-history';
import { LaterBodies } from '../domain/editing/later-bodies';
import { followCitedVerticesAt, pairsPartingLater } from '../domain/editing/vertex-track-follow';
import { applyWeldSnap } from '../domain/editing/vertex-remap-snap';
import { wayOfShortRingEdge, type EdgeWay } from '../domain/editing/edge-way';
import { liesMidWay } from '../domain/editing/shape-neutral-vertex';
import { insertVertexIntoAreaEdge, tryInsertAreaVerticesTogether } from '../domain/editing/shared-edge-insert';
import { breaksRingHierarchy, vertexMovesFrom } from '../domain/editing/edge-insert-guards';
import { cutSeries, splitSeriesAt, type TimeInterval } from '../domain/affiliation/series-intervals';
import { planIntervalEmptiedParents } from '../domain/affiliation/emptied-parents';
import { cutEmptiedParents } from '../domain/editing/parent-settle';
import { withoutOwnerlessHistory } from '../domain/editing/ownerless-history';
import { scrubReferencesToVanished } from '../domain/affiliation/vanished-references';
import { sameRecordedShape } from '../domain/shape-record';
import { featureByIdAt, featuresAt, vertexBodiesAt, verticesAt, verticesOfAt } from './live-lookup';
import { detectTerminalOverlaps, worldTerminal, type TerminalShape } from '../domain/spatial/index';
import { alignMultiPolygon, anchorLonToRef, referenceLonForMultiPolygon, samePointAcrossSeam } from '../domain/geo/seam';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { gridInteriorParameter } from '../domain/geo/grid-edge';
import { openDisc } from '../domain/geometry/open-disc';
import { QUANTIZE_SCALE, toCell } from '../domain/geometry/quantize';
import { locatePointInMultiPolygon, POINT_LOCATION, quantizeCoordinate } from '../domain/geometry/index';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { enclosingDirectDomains, nestRingsByContainment, type RawRing } from '../domain/promotion/direct-domain';
import { keepRingIds, priorRingsOf, type PriorRing } from '../domain/promotion/ring-identity';
import { dropReleasedDirectDomainVertices } from '../domain/promotion/direct-domain-released';
import { lazyMint } from '../domain/promotion/materialize-over-time';
import { midEdgeIndexOnRing } from '../domain/promotion/mid-edge-contact';
import {
  buildLandShape,
  landOfShape,
  measureLand,
  sameLand,
  shapeKeepsLandSteps,
  subtractLand,
  subtractLandSteps,
  type Land,
  type LandResult,
} from '../domain/promotion/land';
import { subtractAcrossSeam } from '../domain/promotion/subtract-across-seam';
import { withoutPassingPoints } from '../domain/world-ring/world-land';
import { locateInWorldArea } from '../domain/world-ring/world-ring';
import type { GeoMultiPolygon } from '../domain/geometry/types';
import {
  pruneVertexStore,
  referencedVertexBodies,
  referencedVertexIds,
  withLeafShape,
  type Feature,
  type LeafFeature,
} from '../domain/feature';
import { createShape } from '../domain/ring';
import { validateRingHierarchy } from '../domain/ring-hierarchy';
import { createVertexStore, getVertex, type Vertex, type VertexStore } from '../domain/vertex';
import { buildWeldIndex, vertexCoordKey, weldRingVertices, type WeldIndex } from '../domain/vertex-weld';
import { liesMidEdge } from '../domain/knife/split-geometry';
import { compare as compareTime, normalize as normalizeTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { FollowedLongEdges } from './followed-long-edges';
import { ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { vertexNamesOver } from '../domain/snap-mark';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';

// --- U06 difference write-back (applyResolution) ----------------------------

/**
 * Rebuild a leaf shape from a GeoMultiPolygon, minting ids via the access ports —
 * EXCEPT where a boundary coordinate WELDS onto an existing vertex of `weld`, in
 * which case that vertex's id is cited and its body carried along (HB3-10).
 *
 * The weld decision (coordinate-identity key, the same-ring participation guard,
 * body carry-forward) lives entirely in the pure domain module `vertex-weld.ts`;
 * this adapter only supplies the candidates and stores the result, so the rule
 * cannot drift from the knife / merge / drill id-reuse convention (単一真実源).
 *
 * `prior` は削る前の輪。輪の id を残す（{@link keepRingIds}。B682）。
 */
function shapeFromMultiPolygon(
  mp: GeoMultiPolygon,
  nextVertexId: () => VertexId,
  nextRingId: () => RingId,
  weld: WeldIndex,
  prior: readonly PriorRing[],
): { shape: ReturnType<typeof createShape>; vertices: Vertex[] } | undefined {
  const vertices: Vertex[] = [];
  const raws: RawRing[] = [];
  // 細い面で分かれた 2 つの片の切り口は、同じ目盛りに丸まることがある。先の輪で採番した頂点を後の輪も引かないと、
  // 同じ座標に別の頂点が並び、残した面はその片方しか共有しない（分割・穴あけの片と同じ決まり。`piece-vertices.ts`）。
  const table = new Map(weld.byKey);

  // Materialise ONE GeoJSON ring into its vertex run + ids: each coordinate is
  // either welded onto an existing vertex or minted fresh. Returns undefined for a
  // degenerate ring (<3 vertices) so the caller can skip it.
  const buildRing = (coords: GeoMultiPolygon[number][number]): VertexId[] | undefined => {
    const vertexIds: VertexId[] = [];
    // The welded bodies MUST be pushed alongside the minted ones: reshapeInOwnHistory
    // prunes the written-back snapshot store to what its features cite, and an id with
    // no body in THAT snapshot is silently dropped (feature.ts pruneVertexStore) —
    // which would make the whole adjust feature unresolvable (教訓 5.31 / FR-106(a),
    // whose missing-vertex check is per-SNAPSHOT, not over the cross-history concat).
    for (const v of weldRingVertices(coords, { byKey: table }, nextVertexId)) {
      vertices.push(v);
      vertexIds.push(v.id);
      const key = vertexCoordKey(v.coordinate);
      if (!table.has(key)) table.set(key, v);
    }
    return vertexIds.length >= 3 ? vertexIds : undefined;
  };

  for (const poly of mp) {
    // poly[0] is the outer ring; poly[1..] are HOLES (a difference can carve a
    // priority feature out of the interior of the adjust feature, yielding an
    // outer ring + hole). Dropping the holes would re-create the very overlap the
    // resolution removed, so U13 would re-detect it and never converge — carry
    // every hole (FR-26 / 教訓 5.20).
    const outer = poly[0];
    if (outer === undefined) continue;
    const outerIds = buildRing(outer);
    if (outerIds === undefined) continue;
    raws.push({ id: nextRingId(), vertexIds: outerIds, coords: outer, isOuter: true });
    for (let h = 1; h < poly.length; h += 1) {
      const holeCoords = poly[h];
      if (holeCoords === undefined) continue;
      const holeIds = buildRing(holeCoords);
      if (holeIds === undefined) continue;
      raws.push({ id: nextRingId(), vertexIds: holeIds, coords: holeCoords, isOuter: false });
    }
  }
  if (raws.length === 0) return undefined;
  // 輪の親は包含で決める。穴の中の飛び地は差分では独立の片になるので、片の順のまま組むと最上位の
  // 領土が穴の中に重なる形で確定する（分け残しと同じ組み立て）。
  return { shape: createShape(nestRingsByContainment(keepRingIds(raws, prior))), vertices };
}

/**
 * 引いた結果 `land` を、溶接の候補 `candidates`（先の組ほど優先）へ当てて記録の形に組む。平らな多角形は
 * {@link shapeFromMultiPolygon}、一周の輪が関わる計算の結果は直轄領と同じ組み立てを通す。
 */
function shapeFromLand(
  land: Land,
  nextVertexId: () => VertexId,
  nextRingId: () => RingId,
  candidates: readonly (readonly Vertex[])[],
  prior: readonly PriorRing[],
): { readonly shape: ReturnType<typeof createShape>; readonly vertices: readonly Vertex[] } | undefined {
  return land.kind === 'planar'
    ? shapeFromMultiPolygon(land.shape, nextVertexId, nextRingId, buildWeldIndex(candidates), prior)
    : buildLandShape(land, { nextVertexId, nextRingId }, candidates.flat(), prior);
}

/** 土地 `land` を持つ面 `id` の、重なりの検出へ渡す形。 */
function terminalOf(id: FeatureId, land: Land): TerminalShape[] {
  const geometry = land.kind === 'planar' ? { shape: land.shape } : worldTerminal(land.shape);
  return geometry === undefined ? [] : [{ id, ...geometry }];
}

/** 2 つの面の土地が重なるか（検出と同じ 1 本で見る）。 */
const landsMeet = (a: FeatureId, landA: Land, b: FeatureId, landB: Land): boolean =>
  detectTerminalOverlaps([...terminalOf(a, landA), ...terminalOf(b, landB)]).length > 0;

interface MidEdgeCutCorner {
  readonly time: TimePoint;
  readonly middle: VertexId;
}

/**
 * B198 (ア): 前の切り口に共有した新しい角が、後の優先面の辺の変形で共有できなくなったとき。
 * その年に優先面と重ならないというだけで止めると、同じ削りで空けた隙間が残る。
 * この解決に入る前の同じ錨の面から引き直した形が、今の形を完全に含むときだけ、その年の削り直しを用意する。
 * 優先面を曲げたり、別の錨の記録や元の土地の外を足したりしない。
 */
function sourceForGapRetrim(
  original: DomainRoot,
  work: DomainRoot,
  resolution: Resolution,
  time: TimePoint,
  cutCorners: ReadonlyMap<VertexId, MidEdgeCutCorner>,
): DomainRoot | undefined {
  if (cutCorners.size === 0) return undefined;
  const { adjustFeatureId, priorityFeatureId } = resolution;
  const adjust = featureByIdAt(work, time, adjustFeatureId);
  const priority = featureByIdAt(work, time, priorityFeatureId);
  const raw = featureByIdAt(original, time, adjustFeatureId);
  if (adjust?.kind !== 'leaf' || priority?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  const priorityIds = new Set(referencedVertexIds(priority));
  const rawSeries = findHistoryIn(original.histories, adjustFeatureId)?.history.series;
  if (rawSeries === undefined) return undefined;
  const sourceAt = resolveAt(rawSeries, time, calendar);
  if (sourceAt.kind !== 'present') return undefined;
  const liveVertices = verticesAt(work, time);
  const adjustIds = new Set(referencedVertexIds(adjust));
  // 角も辺の途中の頂点も、後の年で新しい番号へ付け替わっていることがある（頂点を動かした確定）。
  // 番号そのもので引くと、付け替えに付いて行った面同士でも「共有を失った」と読めず、隙間が残る。
  // 同じ角の、その年の呼び名の組（書き置き）で引く。
  const lostCorner = [...cutCorners].some(([corner, track]) => {
    const namesNow = (id: VertexId) => vertexNamesOver(original.snapMarks, new Set([id]), track.time, calendar)(time);
    const cornerNames = namesNow(corner);
    if ([...cornerNames].some((id) => priorityIds.has(id))) return false;
    if (![...cornerNames].some((id) => adjustIds.has(id))) return false;
    if (compareTime(track.time, time, calendar) >= 0) return false;
    const middleNames = namesNow(track.middle);
    if (![...middleNames].some((id) => priorityIds.has(id))) return false;
    if (![...middleNames].some((id) => adjustIds.has(id))) return false;
    const beforeMiddle = getVertex(verticesAt(original, track.time), track.middle);
    const nowMiddle = [...middleNames]
      .map((id) => getVertex(liveVertices, id))
      .find((v) => v !== undefined);
    if (beforeMiddle === undefined || nowMiddle === undefined || samePointAcrossSeam(beforeMiddle.coordinate, nowMiddle.coordinate)) return false;
    const originAt = resolveAt(rawSeries, track.time, calendar);
    return originAt.kind === 'present' && originAt.entry.anchor.id === sourceAt.entry.anchor.id;
  });
  if (!lostCorner) return undefined;

  const rawVertices = verticesAt(original, time);
  const adjustArea = landOfShape(adjust.shape, liveVertices);
  const priorityArea = landOfShape(priority.shape, liveVertices);
  const rawArea = landOfShape(raw.shape, rawVertices);
  if (adjustArea === undefined || priorityArea === undefined || rawArea === undefined) return undefined;
  const overlaps = (land: Land) => landsMeet(adjustFeatureId, land, priorityFeatureId, priorityArea);
  // 続いて重なる例は今までどおり、付いて動いた形を削り直す。
  if (overlaps(adjustArea) || !overlaps(rawArea)) return undefined;
  const reclip = subtractLand(rawArea, priorityArea, []);
  if (reclip.kind !== 'ok' || sameLand(adjustArea, reclip.land)) return undefined;
  if (subtractLand(adjustArea, reclip.land, []).kind !== 'empty') return undefined;
  return withShapeBeforeTrim(work, adjust, raw, rawVertices, time);
}

/**
 * 記録の形だけを `from` の形に替える。読んだ地物でなく記録に当てるので、解散の年の直轄領（印と所属を外して読む）を
 * 削っても、記録は直轄領のまま残り、上位領域が戻れば直轄領に戻る。
 */
function withShapeOf(from: LeafFeature): (own: Feature) => Feature {
  return (own) => (own.kind === 'leaf' ? withLeafShape(own, from.shape) : own);
}

/**
 * 削る面 `adjust` の `time` の形を、この解決に入る前の形 `raw` へ戻した根（その年を削り直す材料）。同じ頂点が
 * `work` のその年に別の座標で居るなら、戻すと同じ年に座標が 2 つになるので undefined。
 */
function withShapeBeforeTrim(
  work: DomainRoot,
  adjust: LeafFeature,
  raw: LeafFeature,
  rawVertices: VertexStore,
  time: TimePoint,
): DomainRoot | undefined {
  const liveVertices = verticesAt(work, time);
  const bodies = referencedVertexBodies(raw, rawVertices);
  if (bodies.some((v) => {
    const live = getVertex(liveVertices, v.id);
    return live !== undefined && !samePointAcrossSeam(live.coordinate, v.coordinate);
  })) return undefined;
  const histories = reshapeInOwnHistory(
    work.histories, adjust.id, time, withShapeOf(raw), bodies, calendar,
  );
  return histories === undefined ? undefined : { ...work, histories };
}

/**
 * B482: 前の年に削ってできた穴・切り口の頂点が、優先した面と一緒にこの年に動いた結果、削る面の領土リングの関係が
 * 新しく壊れている（穴が外周の外へ出るなど）ときだけ、その年を削り直す材料として、この解決に入る前の形へ戻した
 * 根を返す。優先した面は自分の土地の外へ出ただけなので「もう重なっていない」と読め、そのまま続けると壊れた形が
 * 記録に入る。壊れていない年は、付いて動いた形のままにする（所有者の裁定 2026-11-08）。
 */
function sourceForBrokenRings(
  original: DomainRoot,
  work: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const adjust = featureByIdAt(work, time, adjustId);
  if (adjust?.kind !== 'leaf' || adjust.shape.rings.length < 2) return undefined;
  const raw = featureByIdAt(original, time, adjustId);
  if (raw?.kind !== 'leaf' || raw === adjust) return undefined;
  const rawVertices = verticesAt(original, time);
  if (validateRingHierarchy(adjust.shape, verticesAt(work, time)).valid) return undefined;
  if (!validateRingHierarchy(raw.shape, rawVertices).valid) return undefined;
  return withShapeBeforeTrim(work, adjust, raw, rawVertices, time);
}

/** `time` の年の削る面を、この解決に入る前の形へ戻した根。その年に居ないか、戻せなければ undefined。 */
function sourceBeforeTrim(
  original: DomainRoot,
  work: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const adjust = featureByIdAt(work, time, adjustId);
  const raw = featureByIdAt(original, time, adjustId);
  if (adjust?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  return withShapeBeforeTrim(work, adjust, raw, verticesAt(original, time), time);
}

/** 削る年ごとに区切る削り（{@link applyResolutionAt}）。削れなければ undefined を返す。 */
type TrimSteps = Generator<void, DomainRoot | undefined, void>;

/** 削りで戻さない頂点が無いこと（{@link applyResolutionAt} の B310）。 */
const NOTHING_WITHHELD: ReadonlySet<VertexId> = new Set();

/**
 * U06 — apply one resolution: subtract the priority feature's overlap from the
 * adjust feature, writing the trimmed shape back into the trial state. Returns
 * the new state, or `undefined` when the boolean op was rejected / the adjust
 * feature is not a resolvable leaf (so the orchestrator refuses rather than
 * commit a broken shape, 教訓 5.22 + R2). The adjust feature's history anchor at
 * the anchor time is rebuilt with the trimmed shape.
 *
 * `steps` は同じ削りを、削る年ごとに区切る口。後の年に歴史の錨が多い面を削ると年の数だけ掛かるので、
 * 確定の手続きはこれで進め、途中で画面へ譲る。
 *
 * `rows` は同じ回に当てる全部の行（当てる順）。同じ地物を削る行が 2 つ以上あれば、残す側の地物を合わせて見て、
 * 合わせて全部覆われる年は一部ずつ削らずに存在を切る（B668。下の `resolveWith` の注記）。渡さなければ 1 行ずつ見る。
 *
 * `longEdges` は、削った面の追従で長い辺ができた輪の覚え（B626）。呼び手が、確定する形の違反を読む。
 */
export function applyResolutionAt(
  access: DomainRootAccess,
  anchorTime: TimePoint,
  stopOf?: StopOf,
  longEdges: FollowedLongEdges = new FollowedLongEdges(calendar),
): ((state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => DomainRoot | undefined) & {
  readonly steps: (state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => TrimSteps;
} {
  const nextVertexId = access.nextVertexId;
  const nextRingId = access.nextRingId;
  const later = new LaterBodies(calendar);
  // 優先した面ごとの、この解決で採番した切り口の角（座標の鍵 → 頂点）。優先した面の輪は 1 つの点に 1 つの頂点しか
  // 引けないので、別の地物や別の年を同じ点で削ったときも、同じ頂点を使う（B514）。
  const cutsOn = new Map<FeatureId, Map<string, Vertex>>();
  // 回（`rows`）ごと・削る地物ごとの、合わせて見る行のまとまり。合わせて見ない地物は null を覚える。
  const togetherByRows = new WeakMap<readonly ResolutionRow[], Map<FeatureId, TrimmedTogether | null>>();
  const togetherFor = (rows: readonly ResolutionRow[] | undefined, adjustId: FeatureId): TrimmedTogether | undefined => {
    if (rows === undefined) return undefined;
    let byAdjust = togetherByRows.get(rows);
    if (byAdjust === undefined) togetherByRows.set(rows, (byAdjust = new Map()));
    let together = byAdjust.get(adjustId);
    if (together === undefined) byAdjust.set(adjustId, (together = trimmedTogether(rows, adjustId, anchorTime) ?? null));
    return together ?? undefined;
  };
  const trimAt = function* (
    state: DomainRoot,
    time: TimePoint,
    resolution: Resolution,
    /** 期間の途中の錨を削るとき（下の注記）。どちらかがその年に面として居なければ、何もしない。 */
    optional = false,
    /** 戻さない優先した面の頂点（下の B310 の注記）。 */
    withheld: ReadonlySet<VertexId> = NOTHING_WITHHELD,
    /** 戻して辺の途中に入り、後の年に別の座標を持つ頂点を、ここへ集める（下の B310 の注記）。 */
    sliding?: Set<VertexId>,
    /** 削りを止める年（重なりの期間の終わりと存続期間の編集の区間の終わりの早いほう）。無ければ null。 */
    stop: TimePoint | null = null,
    /** 重なりの検出が挙げた次の切れ目（どちらかの面の形が次に変わる年）。無ければ null。 */
    nextSlice: TimePoint | null = null,
    /** 追従で長い辺ができた輪を、ここへ覚える（B626）。 */
    followedLong: FollowedLongEdges = longEdges,
  ): TrimSteps {
    if (nextVertexId === undefined || nextRingId === undefined) return undefined;
    const adjustId = resolution.adjustFeatureId;
    const features = featuresAt(state, time);
    // Index the effective-feature list ONCE into a Map for O(1) lookups: this
    // closure is invoked up to maxRounds × #conflicts times in the convergence
    // loop (orchestrator U06), and the previous two Array.find scans were each
    // O(n) over the full (5,000-scale) feature list — O(rounds × conflicts × n)
    // redundant work. Mirrors the displayNamesAt byId pattern (bughunt-t2).
    const byId = new Map<FeatureId, Feature>();
    for (const f of features) byId.set(f.id, f);
    const adjust = byId.get(adjustId);
    const priority = byId.get(resolution.priorityFeatureId);
    // 削る側がその年に居なければ削るものが無い（切れ目の年に削る面の記録が無い形。
    // 先読み審査の範囲3・軽い指摘1）。優先した側が居ない形は検出と食い違うので従来どおり断る。
    if (adjust === undefined) return state;
    if (priority === undefined) return optional ? state : undefined;
    if (adjust.kind !== 'leaf' || priority.kind !== 'leaf') return optional ? state : undefined;
    const directDomains = enclosingDirectDomains(byId, adjustId);
    const vertices = verticesOfAt(state, time, [adjust, priority, ...directDomains]);

    const adjustArea = landOfShape(adjust.shape, vertices);
    const priorityArea = landOfShape(priority.shape, vertices);
    if (adjustArea === undefined || priorityArea === undefined) return undefined;
    // 前の年の解決で削った形がこの年まで続いている、または板の別の行で優先した面が先に削られた（B481）なら、
    // もう重なっていない（錨を増やさない）。
    if (!landsMeet(adjustId, adjustArea, priority.id, priorityArea)) return state;

    // 面の全部の周で引き、引けたことを確かめ、集合演算が消した点を打ち直す（B108・B105）。処理は
    // 分け残しと同じ 1 本（開発ガイド §5.44）。引いた結果を整列し直さない（1 つの連続の枠にある）。
    // 全部覆われた年は、優先されなかった側がその年で削られて居なくなる（所有者の裁定 2026-12-22 B77。
    // 分割・穴あけ以外でも同じ。部分的に残る年は下の削り、変動の無い年は重なり自体が検出されない）。
    // 打ち直す点には、優先した面の頂点のうち削る前の削る面の輪の上に無いものも足す（B282）。削った面の新しい辺は
    // 優先した面の辺そのものなので、その上の一直線上の頂点（辺に足しただけで曲げていない頂点）も削った面の頂点に
    // なるはずだが、集合演算は一直線上の点を消す。戻した点は下の溶接の (A) で優先した面の id に当たり、共有頂点に
    // なる（後の年にその頂点を動かすと削った面も付いて来る）。削る前の削る面の輪の上にある優先した面の頂点は、
    // 削りと関係なく外から触れているだけの点なので戻さない（入れると、利用者が頼んでいない共有ができる。
    // 逆向きの `shareTrimmedCorners` と同じ線）。
    //
    // 戻した頂点が後の年に動き、削った面がそれに付いて行くと、その年の削った面の領土リングが自分と交わる・長さ 0 の
    // 辺ができる・領土リングの検査に新しく違反することがある（B310: 一直線上の頂点が後の年に同じ辺の上を削った面の
    // 角の外まで滑ると、削った面の辺が折り返す）。そのときは、戻して辺の途中に入った頂点のうち後の年に別の座標を
    // 持つものを全部、戻さずに削り直す（それらの頂点は共有しない。B282 の前と同じ形）。判定は解決の全部の年を削り
    // 終えてから（下の `resolveWith` の呼び手）。後の年でも削る面と優先した面が重なるなら、同じ解決がその年を削り直し、
    // 途中の折り返しは残らない。溶接で置き換わった角の付け替え（`snapWeldedCorners`）と、削った面の角を優先した面に
    // 入れる処理（`shareTrimmedCorners`）が、同じときに共有をやめるのと同じ線（技術方針 §6.13）。存続期間の編集の
    // 確定は確定する形の輪の検査を通らないので、ここで見る。
    yield;
    const { restorable, subtracted } = yield* subtractKept(adjust, adjustArea, vertices, priority, priorityArea, vertices, withheld);
    if (subtracted.kind === 'empty') {
      // 全域を失う年だけを切る。止める年（重なりの期間の終わり等）か、次の錨の始まりか、その錨の
      // 効く終わりか、次の切れ目（優先した面の形が次に変わる年）のうち最も早い年まで居なくし、
      // それより新しい記録はそのまま残す（戻る形も保つ）。次の切れ目で切り終えた面は、切る前の形で
      // その年に戻り、同じ解決がその年の優先した面で削り直す（まだ全部覆われていれば、また次まで切る）。
      // 次の切れ目を入れないと、優先した面が後の年に縮んでも、削る面は記録の終わりまで戻らない（B661）。
      // 切った結果どの年にも居なくなれば、持ち主の居ない歴史を残さない形で歴史ごと落とす。
      // 上位領域の記録は書き換えない。空になった上位領域は、存続期間の編集・削除と同じ後始末で扱う（下）。
      if (stop !== null && compareTime(time, stop, calendar) >= 0) return state;
      const run = ownRunAt(state, adjustId, time, stop);
      if (run === undefined) return undefined;
      const until = nextSlice !== null && compareTime(time, nextSlice, calendar) < 0 ? earlierStop(run.until, nextSlice) : run.until;
      return cutAdjustExistence(state, run.index, adjustId, [{ start: time, end: until }]);
    }
    if (subtracted.kind !== 'ok') return undefined;
    // HB3-10 — WELD the trimmed boundary onto the vertices that are already there,
    // instead of re-minting the whole ring. The candidate order IS the precedence:
    //   (A) the PRIORITY leaf — the requirement itself. Its boundary is what the
    //       adjust feature was cut back to, so every difference-output coordinate
    //       lying on it is literally the priority's own vertex; citing the SAME
    //       VertexId is what makes the new common edge a real 共有頂点 (FR-30 琥珀 /
    //       FR-31 連動移動) rather than two coincident-but-independent runs that a
    //       later drag would tear apart (and re-open the resolved overlap).
    //   (B) the ADJUST leaf ITSELF — its untouched corners must keep their identity.
    //       The convergence loop trims the SAME adjust against several priorities in
    //       one apply (orchestrator U13), so without (B) round 2 would re-mint the
    //       whole ring and DESTROY round 1's weld, along with any pre-existing share
    //       the adjust already had (the FR-95 継続規則, extended to resolution).
    //   (C) the 直轄領 of the adjust leaf's 上位領域 (nearest first). Not an unrelated
    //       neighbour: a 直轄領 cites its descendants' boundary vertices by id (B192), and
    //       the add settle carved it with the adjust's UNTRIMMED shape, so the corners
    //       where the trim now cuts (a 2 人目 crossing the 1 人目's edge off its
    //       vertices) already exist there as the 直轄領's own vertices. Without (C) the
    //       trim mints a second id at the same coordinate and the 直轄領 stops following
    //       the child (B198 — the B152/B194 hole/overlap again, through the board).
    // 溶接の候補はこの 3 つだけにする。結果にたまたま触れているだけの無関係の隣へ溶接すると、利用者が頼んで
    // いない共有を作る。ただし、削った面が前から引いていた角 d が (A) で相手の角 e に置き換わったなら、d を
    // 引いていたほかの面情報は、溶接の後で吸着と同じく e へ付け替える（下の `snapWeldedCorners`）。
    //
    // 相手の頂点が後の年に動く・別の頂点へ付け替えられるなら、削った面も **その年から一緒に動く**（所有者の
    // 裁定 2026-11-08 午後。利用者が自分で吸着したのと同じ扱い）。溶接は相手の id をそのまま共有し、書いた
    // あとで `followCitedVerticesAt` が後の年の錨を相手の動いた先の座標で挿す（吸着の後追いと同じ 1 本）。
    // 以前は、後の年に動く相手の頂点は溶接せず別の id で同じ場所に置いていたので、後の年に隙間か重なりが
    // できた。一緒に動いた結果、後の年で別の面と重なる・自分のリングが交わるなら、板のやり直しと形の関門が見る
    // （面積 0 になったリングだけは、下で落として空の道へ流す。B322 の残り）。
    //
    // ただし、削る面が同じ点に元から自分の角 d を引いていて、相手の角 e が後の年に d を残して動くなら、e に替えず d の
    // ままにする（{@link cornersPartingLater}）。
    const parting = cornersPartingLater(state, adjust, priority, vertices, time, later);
    const cuts = cutsOn.get(priority.id) ?? new Map<string, Vertex>();
    cutsOn.set(priority.id, cuts);
    const minted = new Set<VertexId>();
    const candidates = [
      referencedVertexBodies(priority, vertices).filter((v) => !parting.has(v.id)),
      referencedVertexBodies(adjust, vertices),
      ...directDomains.map((dd) => referencedVertexBodies(dd, vertices)),
      [...cuts.values()],
    ];
    const prior = priorRingsOf(adjust.shape, vertices.byId);
    yield;
    const mintCorner = () => {
      const id = nextVertexId();
      minted.add(id);
      return id;
    };
    const built = shapeFromLand(subtracted.land, mintCorner, nextRingId, candidates, prior);
    if (built === undefined) return undefined;
    // 保存して読み直した形の面積を確かめる。崩れた形を書くと偽の重なりが出て、やめるしかなくなる。
    if (!(yield* shapeKeepsLandSteps(built, subtracted.land))) return undefined;
    for (const v of built.vertices) if (minted.has(v.id)) cuts.set(vertexCoordKey(v.coordinate), v);
    yield;

    const trimmed: LeafFeature = withLeafShape(adjust, built.shape);
    // 削る面の自分の歴史の、その年の錨だけを書き換える（分割・穴あけの続く側と同じ 1 本。錨が既にその年に始まって
    // いればその錨を、無ければその年に錨を挿す。前の年の形は変えない。FR-55）。その年に面が居なければ、
    // 削らずに断る。
    const histories = reshapeInOwnHistory(state.histories, adjustId, time, withShapeOf(trimmed), built.vertices, calendar);
    if (histories === undefined) return undefined;
    // 根の全部の欄を広げて残す（`uiSettings` を落とすと、読み込んだ配色が消える。FR-109/110）。
    const written: DomainRoot = { ...state, histories };
    const followed = followCitedVerticesAt(state, written, adjustId, time, calendar, later);
    followedLong.record(written, followed, trimmed, time);
    const pairs = weldedCorners(adjust, vertices, trimmed, built.vertices, priority);
    // 後追いが後の年の錨を書いていなければ、戻した頂点は後の年に動かない（速さのため、まずこれだけを見る）。
    if (sliding !== undefined && followed !== written) {
      for (const id of restoredMidEdgeMovingLater(state, time, trimmed, built.vertices, restorable)) sliding.add(id);
    }
    const snapped = snapWeldedCorners(state, followed, pairs, time, vertices, later);
    // 後追い（と付け替え）まで終わった時点で、この削りで新しく面積 0 になったリングを落とす
    // （B322 の残り）。差分の時点では面積のある四角形でも、溶接した角が後の年に同じリングの
    // 別の頂点の座標へ動くと、行って戻る面積 0 のリングになる。面積の無いリングは土地では
    // ないので落とし、リングが無くなれば上の「全域を失う年」の空の道へ流す（B77）。
    // 後追いが何も書かず、削った形そのものにも面積 0 のリングが無ければ、見るものは無い
    // （付け替えは `breaksTrimmedRings` の守りで、壊れる組は付け替えない）。
    const builtBodies = new Map(built.vertices.map((v) => [v.id, v.coordinate]));
    if (followed === written && zeroAreaRingKeys(trimmed, (id) => builtBodies.get(id)).size === 0) return snapped;
    return dropNewlyZeroAreaRings(state, snapped, adjustId, time);
  };
  // 重なりが見つかった年に掛ける。後の年にだけ重なる相手は押した年に居ないので、押した年では削れない。
  // 削る前に、削る面の系列をその重なりの終わる年で割る（B153）。削りは次の錨まで効くので、割らなければ
  // もう重ならない後の年まで削れたままになる。終わる年は確定の検査が見つけた期間（`ConflictSpan.until`）で、
  // ここで計算し直さない。`stopOf` はその年より早く止める年（存続期間の編集の、新しく効くようになった区間の
  // 終わり）。早いほうで割る。
  //
  // 期間の途中に始まる削る面の錨も、同じ解決で全部削る（B153 の GPT の審査）。検出の切れ目に無い錨が期間の
  // 途中にあることがある: 同じ面を別の相手で先に削った解決が、その相手の重なりの終わりに挿した戻しの錨。
  // 切れ目の年だけを削ると、削りはその錨で途切れ、検出のやり直しのたびに 1 つずつしか進まない（終わる年の
  // 違う相手が 9 つあれば、やり直しの上限を超えて編集ごと断る）。期間の途中の錨は、まだ重なっているときだけ
  // 削る（重なっていなければ錨を書き換えない）。
  const resolveWith = function* (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    withheld: ReadonlySet<VertexId>,
    sliding: Set<VertexId> | undefined,
    together: TrimmedTogether | undefined,
    followedLong: FollowedLongEdges,
  ): TrimSteps {
    const adjustId = resolution.adjustFeatureId;
    const times = conflict.slices ?? [anchorTime];
    const stopAt: StopOf = (historyId, time) =>
      earlierStop(spanUntil(conflict.time, time), stopOf?.(historyId, time) ?? null);
    let work: DomainRoot = splitAtStops(state, adjustId, times, stopAt);
    const cutCorners = new Map<VertexId, MidEdgeCutCorner>();
    const trimTimes = withAnchorsInside(work, adjustId, times, stopAt);
    // 削る年ごとの、次の切れ目（期間の途中の錨の年は数えない）。年の数だけあるので、後ろから 1 度で数える。
    const nextSlices: (TimePoint | null)[] = [];
    for (let i = trimTimes.length - 1, upcoming: TimePoint | null = null; i >= 0; i -= 1) {
      nextSlices[i] = upcoming;
      if (!trimTimes[i]!.inside) upcoming = trimTimes[i]!.time;
    }
    for (const [i, { time, inside }] of trimTimes.entries()) {
      yield;
      const nextSlice = nextSlices[i] ?? null;
      // 重なりの検出が切れ目として挙げた後の年だけ、失った共通の角による隙間を調べる。
      const unbroken = times.length > 1 ? sourceForBrokenRings(state, work, adjustId, time) : undefined;
      let source = unbroken ?? (inside ? work : sourceForGapRetrim(state, work, resolution, time, cutCorners) ?? work);
      const stop = stopAt(adjustId, time);
      // 同じ回に、この面を削る行がほかにもあるとき: この行の相手だけでは一部が残っても、残すと選んだ相手を合わせると
      // 全部覆われる年は、一部ずつ削らずに存在を切る（B668）。一部ずつ削ると、途中の削りの角が残した面の辺に一直線上の
      // 頂点として入り、残した面の歴史の錨が増えることがある（所有者の原則「触っていない歴史の錨に影響を与えない」に
      // 反する）。判定は {@link coveredThroughRun}。存在を切らないと分かった年は、同じ回の後の行でも調べ直さず、1 行ずつ
      // 削る。この行にその年に削るものが無くて判定しなかった年は、後の行が判定する。
      if (together !== undefined && !together.partial.has(timeKeyOf(time))) {
        const covered = yield* coveredThroughRun(source, together, resolution, time, stop, withheld);
        if (covered !== NOT_JUDGED && covered !== false) {
          const cut = cutAdjustExistence(source, covered.index, adjustId, [{ start: time, end: covered.until }]);
          if (cut !== undefined) {
            work = yield* settleCoveredBorders(source, cut, together, adjustId, covered.years);
            continue;
          }
        }
        if (covered !== NOT_JUDGED) together.partial.add(timeKeyOf(time));
      }
      let next = yield* trimAt(source, time, resolution, inside, withheld, sliding, stop, nextSlice, followedLong);
      // 壊れた輪を戻した形は、もう優先した面と重ならなくても採る。削り直せなければ、壊れた形へは戻さずに断る。
      if (unbroken === undefined && source !== work && (next === undefined || next === source)) {
        source = work;
        next = yield* trimAt(work, time, resolution, inside, withheld, sliding, stop, nextSlice, followedLong);
      }
      // 前の年の削りに追従してこの年にできた長い辺が、この年を削っても残るなら、この解決に入る前の形へ戻して削り直す（B626）。
      // 長い辺は反対回りに読まれるので、追従した形からは正しく削れない。もう重ならない年は、戻した形のままにする。戻した形でも
      // 残るなら、削り直さない結果のまま進み、確定の関門が断る。
      if (followedLong.remainsAt(next ?? source, adjustId, time)) {
        const restored = sourceBeforeTrim(state, work, adjustId, time);
        const tried = followedLong.fork();
        const again = restored === undefined
          ? undefined
          : yield* trimAt(restored, time, resolution, inside, withheld, sliding, stop, nextSlice, tried);
        if (restored !== undefined && again !== undefined && !tried.remainsAt(again, adjustId, time)) {
          tried.forget(adjustId, time);
          followedLong.adopt(tried);
          source = restored;
          next = again;
        }
      }
      if (next === undefined) return undefined;
      // 削った面の角が優先した面の辺の途中に乗ったら、優先した面にも同じ頂点を入れて共有頂点にする（B198）。
      // 年ごとに入れるので、同じ解決で後の錨を削るときは、優先した面に入った頂点へ溶接する。
      if (next === work) continue;
      yield;
      // 削りの切り口が、削る前に隣と共有していた辺の途中にできたら、その隣にも同じ頂点を入れる（B448・B440）。
      const bordered = yield* shareCutBorderCorners(
        source, next, adjustId, new Set([resolution.priorityFeatureId]), time, newCornersOf(source, next, adjustId, time),
      );
      yield;
      const shared = yield* shareTrimmedCorners(source, bordered, adjustId, resolution.priorityFeatureId, time);
      if (shared !== bordered) {
        const beforePriority = featureByIdAt(bordered, time, resolution.priorityFeatureId);
        const afterPriority = featureByIdAt(shared, time, resolution.priorityFeatureId);
        const beforeAdjust = featureByIdAt(source, time, adjustId);
        const afterAdjust = featureByIdAt(shared, time, adjustId);
        if (beforePriority?.kind === 'leaf' && afterPriority?.kind === 'leaf' && beforeAdjust?.kind === 'leaf' && afterAdjust?.kind === 'leaf') {
          const beforePriorityIds = new Set(referencedVertexIds(beforePriority));
          const beforeAdjustIds = new Set(referencedVertexIds(beforeAdjust));
          const afterPriorityIds = new Set(referencedVertexIds(afterPriority));
          const store = verticesOfAt(shared, time, [afterAdjust]);
          // B282: 前から優先面にあった一直線の中点を削った面にも戻したときに限る。
          // 元から曲がった角の後追いは、所有者が選んだ従来の記録を維持する。
          for (const ring of afterAdjust.shape.rings) {
            const ids = ring.vertexIds;
            ids.forEach((middle, i) => {
              if (!beforePriorityIds.has(middle) || beforeAdjustIds.has(middle)) return;
              const a = ids[(i + ids.length - 1) % ids.length]!, b = ids[(i + 1) % ids.length]!;
              if (!afterPriorityIds.has(a) || !afterPriorityIds.has(b)) return;
              const v = getVertex(store, middle), p = getVertex(store, a), q = getVertex(store, b);
              if (v === undefined || p === undefined || q === undefined || !liesMidEdge(v.coordinate, p.coordinate, q.coordinate)) return;
              for (const id of [a, b]) {
                if (!beforePriorityIds.has(id) && !cutCorners.has(id)) cutCorners.set(id, { time, middle });
              }
            });
          }
        }
      }
      // 削った面が引かなくなった頂点が、直轄領だけに一直線上の頂点として残るなら、直轄領からも落とす（B324 の C-2）。
      work = dropReleasedDirectDomainVertices(work, shared, adjustId, resolution.priorityFeatureId, time, calendar);
    }
    return work;
  };
  // B310 の判定（`trimAt` の注記）。削った結果の輪が壊れていて、後の年に滑る戻した頂点があるなら、それを戻さずに
  // 削り直した結果を返す（仮決定 9: その頂点はどの年でも共有しない）。削り直しても別の理由で輪が壊れるときも同じ。
  // 戻すと、その別の壊れに折り返しが重なって記録に入る（存続期間の編集の確定には輪の形の関門が無い。B322）。
  // 面の追加では、どちらでも形の関門が断る。削り直しができない（面が崩れる）ときだけ、元の結果を返す。
  const steps = function* (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    rows?: readonly ResolutionRow[],
  ): TrimSteps {
    const together = togetherFor(rows, resolution.adjustFeatureId);
    const sliding = new Set<VertexId>();
    const first = longEdges.fork();
    const work = yield* resolveWith(state, conflict, resolution, NOTHING_WITHHELD, sliding, together, first);
    if (work !== undefined && sliding.size > 0 && breaksTrimmedRings(state, work)) {
      const second = longEdges.fork();
      const again = yield* resolveWith(state, conflict, resolution, sliding, undefined, together, second);
      if (again !== undefined) {
        longEdges.adopt(second);
        return again;
      }
    }
    longEdges.adopt(first);
    return work;
  };
  return Object.assign(
    (state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) =>
      finishProcessSteps(steps(state, conflict, resolution, rows)),
    { steps },
  );
}

/**
 * 削る面 `adjustId` の、`time` に効いている自分の歴史の錨の区間。`index` は歴史の番号、`until` は区間の終わり
 * （止める年 `stop`・次の歴史の錨の始まり・その錨の効く終わりの最も早い年。どれも無ければ null）。その年に自分の
 * 歴史の錨へ載っていなければ undefined。
 */
function ownRunAt(
  state: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
  stop: TimePoint | null,
): { readonly index: number; readonly until: TimePoint | null } | undefined {
  const found = findHistoryIn(state.histories, adjustId);
  if (found === undefined) return undefined;
  const entries = found.history.series.entries;
  const index = entries.findIndex((entry, i) => {
    const end = effectiveEnd(entries, i, calendar);
    return compareTime(entry.start, time, calendar) <= 0 && (end === null || compareTime(time, end, calendar) < 0);
  });
  if (index < 0) return undefined;
  const bounds = [stop, entries[index + 1]?.start ?? null, effectiveEnd(entries, index, calendar)]
    .filter((bound): bound is TimePoint => bound !== null && compareTime(time, bound, calendar) < 0)
    .sort((a, b) => compareTime(a, b, calendar));
  return { index: found.index, until: bounds[0] ?? null };
}

/**
 * 同じ回に、同じ地物を削る側に選んだ行のまとまり（B668）。残す側の地物を合わせると削る地物が全部覆われる年を、
 * 一部ずつ削らずに見分けるのに使う。
 */
interface TrimmedTogether {
  /** その地物を削る行（組の番号の順。判定と後始末が、行を当てる順番で変わらないようにする）。 */
  readonly rows: readonly ResolutionRow[];
  /** どれかの行の重なりが変わる年（検出の切れ目と、重なりの期間の始まり・終わり）。古い順。 */
  readonly changes: readonly TimePoint[];
  /** 合わせて見ても存在を切らないと分かった年（{@link timeKeyOf}）。その年は 1 行ずつ削る。 */
  readonly partial: Set<number>;
  /** 調べた途中の年のうち、合わせても全部は覆われないと分かった年（{@link timeKeyOf}）。その年をまたぐ区間は存在を切らない。 */
  readonly uncovered: Set<number>;
}

/**
 * 回の行 `rows` のうち、地物 `adjustId` を削る行のまとまり。次のときは合わせて見ない（undefined。1 行ずつ削る今までの道）。
 * - その地物を削る行が 1 つだけ。
 * - 残す側の地物のどれかが、同じ回に、その地物を削らない別の地物に削られる。残す側の地物を合わせた形が、行を当てる
 *   途中で縮むので、合わせた形で先に判定すると、1 行ずつ削った結果と土地が違うことがある（優先が輪になる形）。
 *   削る相手が、その地物を削る別の行の残す側なら、合わせた形は変わらないので合わせて見る。
 * - その地物を残す側に選んだ行が、その地物を削る行の間に並ぶ。その行の相手は、途中まで削られた形で削られる。
 */
function trimmedTogether(
  rows: readonly ResolutionRow[],
  adjustId: FeatureId,
  anchorTime: TimePoint,
): TrimmedTogether | undefined {
  const own = rows.filter((row) => row.resolution.adjustFeatureId === adjustId);
  if (own.length < 2) return undefined;
  const kept = new Set(own.map((row) => row.resolution.priorityFeatureId));
  if (rows.some(({ resolution }) => kept.has(resolution.adjustFeatureId) && !kept.has(resolution.priorityFeatureId))) return undefined;
  const between = rows.slice(rows.indexOf(own[0]!), rows.indexOf(own[own.length - 1]!));
  if (between.some(({ resolution }) => resolution.priorityFeatureId === adjustId)) return undefined;
  const changes = new Map<number, TimePoint>();
  for (const { conflict } of own) {
    for (const slice of conflict.slices ?? [anchorTime]) changes.set(timeKeyOf(slice), slice);
    if (conflict.time.kind !== 'range') continue;
    for (const span of conflict.time.spans) {
      changes.set(timeKeyOf(span.from), span.from);
      if (span.until !== null) changes.set(timeKeyOf(span.until), span.until);
    }
  }
  const sorted = [...changes].sort(([a], [b]) => a - b);
  return {
    rows: [...own].sort((a, b) => (a.conflict.id < b.conflict.id ? -1 : a.conflict.id > b.conflict.id ? 1 : 0)),
    changes: sorted.map(([, time]) => time),
    partial: new Set(),
    uncovered: new Set(),
  };
}

/**
 * 削る面 `adjust` から残す面 `kept` を引く。確定の削り（{@link applyResolutionAt}）と、合わせて全部覆われるかの判定
 * （{@link coveredTogetherAt}）が通る 1 本（開発ガイド §5.44）。打ち直す点の決め方は確定の削りの注記（B282・B310）。
 * `restorable` は、打ち直す候補にした残す面の頂点。
 */
function* subtractKept(
  adjust: LeafFeature,
  adjustArea: Land,
  adjustStore: VertexStore,
  kept: LeafFeature,
  keptArea: Land,
  keptStore: VertexStore,
  withheld: ReadonlySet<VertexId>,
): Generator<void, { readonly restorable: readonly Vertex[]; readonly subtracted: LandResult }, void> {
  const off = offRings(referencedVertexBodies(kept, keptStore), adjust, adjustStore);
  const restorable = off.provenance.filter((v) => !withheld.has(v.id));
  const adjustPoints = [
    ...referencedVertexBodies(adjust, adjustStore).map((v) => v.coordinate),
    ...off.exactRestore.filter((v) => !withheld.has(v.id)).map((v) => v.coordinate),
  ];
  if (adjustArea.kind === 'planar' && keptArea.kind === 'planar') {
    const cut = subtractAcrossSeam(
      adjustArea.shape, keptArea.shape, adjustPoints, restorable.map((v) => v.coordinate), { allowCollapsedTrimTriangle: true },
    );
    return {
      restorable,
      subtracted: cut.kind === 'ok' ? { kind: 'ok', land: { kind: 'planar', shape: cut.shape, area: cut.area } } : cut,
    };
  }
  // 一周の輪が関わる計算は、両方の面の一直線上の頂点を全部戻す。戻さないと決めた点と、外から触れているだけの点を除く。
  const cut = yield* subtractLandSteps(adjustArea, keptArea, []);
  if (cut.kind !== 'ok' || cut.land.kind === 'planar') return { restorable, subtracted: cut };
  const shape = withoutPassingPoints(cut.land.shape, [...adjustPoints, ...restorable.map((v) => v.coordinate)]);
  return { restorable, subtracted: { kind: 'ok', land: { kind: 'world', shape } } };
}

/** 記録へ書かずに試す、削る途中の面（{@link coveredTogetherAt}）。 */
interface TrialFace {
  readonly feature: LeafFeature;
  readonly store: VertexStore;
  readonly area: Land;
}

/**
 * 引いた結果 `land` を、記録へ書いて読み直したのと同じ形の面にする。番号は仮のもので、記録には入れない。
 * 確定の削りが断る形（読み直すと面積が変わる）と、書いた後の後始末が要る形（面積 0 の輪。
 * {@link dropNewlyZeroAreaRings}）は undefined。
 */
function* trialFace(
  adjust: LeafFeature,
  land: Land,
): Generator<void, TrialFace | undefined, void> {
  let n = 0;
  const built = shapeFromLand(
    land,
    () => asVertexId(`trial-v${String((n += 1))}`),
    () => asRingId(`trial-r${String((n += 1))}`),
    [],
    [],
  );
  if (built === undefined || !(yield* shapeKeepsLandSteps(built, land))) return undefined;
  const feature = withLeafShape(adjust, built.shape);
  const store = createVertexStore(built.vertices);
  if (zeroAreaRingKeys(feature, (id) => getVertex(store, id)?.coordinate).size > 0) return undefined;
  const area = landOfShape(feature.shape, store);
  return area === undefined ? undefined : { feature, store, area };
}

/**
 * 引き算 1 回と、その結果を読み直す確かめで、広さが動きうる量の上限（輪の長さの合計 × 目盛りの幅の倍数）。
 *
 * 1 回の間に広さを見比べる確かめは、引き算の検算（面 = 残り + 共通部分）と、記録の形に直した前後の見比べ（両方向）の
 * 3 つ。どれも、比べる 2 つの形の輪の長さの合計 × 1 目盛りまでの違いを通す。1 つの形の輪の長さは、削る面と残す側の面の
 * 全部の輪の長さの合計 P を超えないので、合わせて 2P × 3 = 6P。ほかに、共通部分の点の丸めと、ここで広さを測るときの丸めが
 * それぞれ 2P まである。合計の 10P より大きく取る。
 */
const GRID_SLACK_PER_CUT = 16;

/** 輪の長さの合計が `perimeter` の面どうしで、`cuts` 枚を全部引く間に広さが動きうる量の上限。 */
const slackOfCuts = (perimeter: number, cuts: number): number => (GRID_SLACK_PER_CUT * perimeter * (cuts + 1)) / QUANTIZE_SCALE;

/**
 * 残す側のどの面とも重ならない円が削る面の中にあり、その広さが丸めの上限の和より大きいか。大きければ、どの順番で引いても
 * その円の土地は無くならないので、全部は覆われない。残す側の面が削る面の外へ広がっていて広さの合計では決まらないときも、
 * 自分と交わる輪郭の面が混じって広さを測れないときも、ここで決まる。一周の輪を持つ面があれば調べない。
 */
function keepsOpenDisc(adjust: Land, kept: readonly Land[]): boolean {
  if (adjust.kind !== 'planar') return false;
  const planar = kept.flatMap((land) => (land.kind === 'planar' ? [land.shape] : []));
  if (planar.length < kept.length) return false;
  const { deg2, perimeter } = openDisc(adjust.shape, planar);
  return deg2 > slackOfCuts(perimeter, kept.length);
}

/**
 * 残す側の面を全部引いても、削る面が必ず残ると言えるか（{@link coveredTogetherAt} が計算を省くための証明）。
 *
 * 引き算 1 回で減る広さは、引く面の広さと、丸めの上限（{@link GRID_SLACK_PER_CUT}）の和を超えない。だから、今残っている
 * 広さが、まだ引いていない面の広さの合計と、全部の回の丸めの上限の和より大きければ、どの順番で引いても全部は無くならない。
 * 引き算が「残りは丸めの幅の細い片だけ」と読んで残りなしとする広さも、その 1 回分の丸めの上限に収まる。
 * 差がこの中に入るとき（ちょうど覆う・丸めの幅だけ足りない）は何も言えないので、引いて確かめる。
 */
interface LeftoverProof {
  /** 削る面を全部引いた後にも必ず残るか。`rest` は途中の残り、`remaining` はまだ引いていない面の広さの合計。 */
  readonly surelyLeft: (rest: Land, remaining: number) => boolean;
  /** 残す側の面ごとの広さ。 */
  readonly keptDeg2: readonly number[];
}

/** {@link LeftoverProof} を作る。広さを測れない面があれば undefined。残す側の面が多いと時間がかかるので、面ごとに区切る。 */
function* leftoverProof(adjust: Land, kept: readonly Land[]): Generator<void, LeftoverProof | undefined, void> {
  const own = measureLand(adjust);
  if (own === undefined) return undefined;
  let perimeter = own.perimeter;
  const keptDeg2: number[] = [];
  for (const land of kept) {
    yield;
    const measured = measureLand(land);
    if (measured === undefined) return undefined;
    perimeter += measured.perimeter;
    keptDeg2.push(measured.deg2);
  }
  const slack = slackOfCuts(perimeter, kept.length);
  return {
    keptDeg2,
    surelyLeft: (rest, remaining) => {
      const deg2 = rest === adjust ? own.deg2 : measureLand(rest)?.deg2;
      return deg2 !== undefined && deg2 > remaining + slack;
    },
  };
}

/** {@link coveredTogetherAt}・{@link coveredThroughRun} の「判定しない」（この行はその年に削るものが無い）。 */
const NOT_JUDGED = undefined;

/**
 * 年 `time` に、削る面が、同じ回にその面を削る行（`together`）の残す側の面を合わせると全部覆われるか（B668）。
 *
 * `current` は、存在を切り始める年に渡す今の行。その相手がその年に 1 枚の面として居て削る面と重なっていなければ、
 * 判定しない（{@link NOT_JUDGED}。1 行ずつの削りも、その年は何もしない）。区間の途中の年には渡さない: 今の行の相手が、
 * 先に当てた行でその年だけ削られて重ならなくなっていても、残りの相手だけで覆っていることがある（B680）。
 *
 * 判定は、確定の削りと同じ引き算（{@link subtractKept}。日付変更線・目盛りへの丸め・細い残りの扱いが同じ）を、行を
 * 当てる順番によらない決まった順に、記録へ書かずに続けて行う。古い年の削りで座標を丸めた角が残す側の境に入っていると、
 * 引く順番によって、目盛りの幅ほどの細い残りが出ることがある。どれか 1 つの始め方で全部覆われれば、覆われると答える。判定だけが「全部覆われる」と言って土地が消えないよう、
 * 確定の削りが断る・後始末が要る形（引き算が計算できない、読み直すと面積が変わる、面積 0 の輪ができる、相手がその年に
 * 1 枚の面でない）は、覆われないと答えて 1 行ずつの削りへ任せる。その年に重なりが続いていない行（{@link holdsAt}）と、
 * その年に居ない相手・重なっていない相手は飛ばす。
 *
 * 残す側の面が多いと引き算の回数が増える（始め方を替えるので、最大で面の数の 2 乗）。広さだけで必ず残ると言えたら
 * （{@link LeftoverProof}）、そこで覆われないと答える。区切りは面 1 枚ごと。
 */
function* coveredTogetherAt(
  state: DomainRoot,
  together: TrimmedTogether,
  adjustId: FeatureId,
  time: TimePoint,
  withheld: ReadonlySet<VertexId>,
  current?: Resolution,
): Generator<void, boolean | typeof NOT_JUDGED, void> {
  const adjust = featureByIdAt(state, time, adjustId);
  if (adjust?.kind !== 'leaf') return NOT_JUDGED;
  const vertices = verticesOfAt(state, time, [
    adjust, ...together.rows.flatMap(({ resolution }) => featureByIdAt(state, time, resolution.priorityFeatureId) ?? []),
  ]);
  const area = landOfShape(adjust.shape, vertices);
  if (area === undefined) return NOT_JUDGED;
  const meets = (rest: Land, id: FeatureId, kept: Land): boolean => landsMeet(adjustId, rest, id, kept);
  if (current !== undefined) {
    const kept = featureByIdAt(state, time, current.priorityFeatureId);
    const keptArea = kept?.kind === 'leaf' ? landOfShape(kept.shape, vertices) : undefined;
    if (kept === undefined || keptArea === undefined || !meets(area, kept.id, keptArea)) return NOT_JUDGED;
  }
  const present: { readonly feature: LeafFeature; readonly area: Land }[] = [];
  for (const { conflict, resolution } of together.rows) {
    if (resolution.conflictId !== current?.conflictId && !holdsAt(conflict.time, time)) continue;
    const kept = featureByIdAt(state, time, resolution.priorityFeatureId);
    if (kept === undefined) continue;
    const keptArea = kept.kind === 'leaf' ? landOfShape(kept.shape, vertices) : undefined;
    if (kept.kind !== 'leaf' || keptArea === undefined) return false;
    present.push({ feature: kept, area: keptArea });
  }
  yield;
  if (keepsOpenDisc(area, present.map((kept) => kept.area))) return false;
  const proof = yield* leftoverProof(area, present.map((kept) => kept.area));
  const total = (deg2: readonly number[]): number => deg2.reduce((sum, d) => sum + d, 0);
  if (proof?.surelyLeft(area, total(proof.keptDeg2)) === true) return false;
  const others: { readonly feature: LeafFeature; readonly area: Land; readonly deg2: number }[] = [];
  for (const [i, kept] of present.entries()) {
    yield;
    if (meets(area, kept.feature.id, kept.area)) others.push({ ...kept, deg2: proof?.keptDeg2[i] ?? 0 });
  }
  /** `start` 番目から順に引いて、全部覆われるか。どの始め方でも必ず残ると分かれば `'left'`。 */
  const coveredFrom = function* (start: number): Generator<void, boolean | 'left', void> {
    let rest: TrialFace = { feature: adjust, store: vertices, area };
    let remaining = total(others.map((kept) => kept.deg2));
    for (let i = 0; i < others.length; i += 1) {
      if (proof?.surelyLeft(rest.area, remaining) === true) return 'left';
      yield;
      const kept = others[(start + i) % others.length]!;
      remaining -= kept.deg2;
      if (!meets(rest.area, kept.feature.id, kept.area)) continue;
      const { subtracted } = yield* subtractKept(rest.feature, rest.area, rest.store, kept.feature, kept.area, vertices, withheld);
      if (subtracted.kind === 'empty') return true;
      const left = subtracted.kind === 'ok' ? yield* trialFace(adjust, subtracted.land) : undefined;
      if (left === undefined) return false;
      rest = left;
    }
    return proof?.surelyLeft(rest.area, 0) === true ? 'left' : false;
  };
  for (let start = 0; start < others.length; start += 1) {
    const covered = yield* coveredFrom(start);
    if (covered === 'left') return false;
    if (covered) return true;
  }
  return false;
}

/** 合わせて全部覆われ続ける区間（{@link coveredThroughRun}）。 */
interface CoveredRun {
  /** 削る面の歴史の番号。 */
  readonly index: number;
  /** 区間の終わり。無ければ null。 */
  readonly until: TimePoint | null;
  /** 判定した年（区間の最初の年と、途中で残す側の面が変わる年）。古い順。 */
  readonly years: readonly TimePoint[];
}

/**
 * 年 `time` から、削る面のその年の歴史の錨の区間（{@link ownRunAt}）の終わりまで、削る面が、残す側の面を合わせると
 * 全部覆われ続けるか（B668）。覆われ続けるなら、存在を切る区間を返す。途中で覆われなくなるなら false、判定しないなら
 * {@link NOT_JUDGED}。
 *
 * 区間の途中で、残す側の面が変わる年にも、その年の形で判定する。その年は、どれかの行の重なりが変わる年
 * （{@link TrimmedTogether.changes}）と、残す側の面の今の記録で形が変わる年（{@link shapeChangesOf}）。検出は削る前の
 * 記録で切れ目を決めるので、先に当てた行の削りで、残す側の面がより新しい年に頂点の動きに付いて行くようになった年は
 * 前者に入らない（B679）。**途中で覆われなくなる区間は、最初の年も合わせて見ない**: 1 行ずつ削ると、削る面は先に
 * 削られた形でその年に戻り、行の並ぶ順番によっては戻らない（`docs/現状.md` の B666）。合わせて存在を切ると、切る前の
 * 形で戻ることになり、土地の結果が今と変わる。区間の終わりまで覆われ続けるなら、1 行ずつ削っても、どの順番でも
 * 区間の全部で存在しなくなるので、土地の結果は同じになる。
 *
 * 年ごとに区切って判定する。覆われないと分かった年は覚え、その年をまたぐ区間は調べ直さずに false を返す（残した面の
 * 形が年ごとに変わる記録で、削る年ごとに同じ年まで調べ直すと、仕事が年の数の 2 乗になる）。
 */
function* coveredThroughRun(
  state: DomainRoot,
  together: TrimmedTogether,
  current: Resolution,
  time: TimePoint,
  stop: TimePoint | null,
  withheld: ReadonlySet<VertexId>,
): Generator<void, CoveredRun | false | typeof NOT_JUDGED, void> {
  if (stop !== null && compareTime(time, stop, calendar) >= 0) return NOT_JUDGED;
  const adjustId = current.adjustFeatureId;
  const run = ownRunAt(state, adjustId, time, stop);
  if (run === undefined) return NOT_JUDGED;
  const from = timeKeyOf(time);
  const until = run.until === null ? Infinity : timeKeyOf(run.until);
  for (const key of together.uncovered) if (key > from && key < until) return false;
  const first = yield* coveredTogetherAt(state, together, adjustId, time, withheld, current);
  if (first !== true) return first;
  const inside = new Map<number, TimePoint>();
  const add = (at: TimePoint): void => {
    const key = timeKeyOf(at);
    if (key > from && key < until) inside.set(key, at);
  };
  together.changes.forEach(add);
  const kept = new Set(together.rows.map((row) => row.resolution.priorityFeatureId));
  for (const history of state.histories) if (kept.has(history.featureId)) shapeChangesOf(history).forEach(add);
  const later = [...inside].sort(([a], [b]) => a - b);
  for (const [key, at] of later) {
    yield;
    if ((yield* coveredTogetherAt(state, together, adjustId, at, withheld)) !== true) {
      together.uncovered.add(key);
      return false;
    }
  }
  return { ...run, years: [time, ...later.map(([, at]) => at)] };
}

/** {@link shapeChangesOf} の覚え。歴史は書き換えるたびに別の物になる。 */
const shapeChangesCache = new WeakMap<FeatureHistory, readonly TimePoint[]>();

/** 歴史の持ち主の、記録の形が変わる年（現れる年・存在しなくなる年も入る。名前だけが変わる年は入らない）。 */
function shapeChangesOf(history: FeatureHistory): readonly TimePoint[] {
  const known = shapeChangesCache.get(history);
  if (known !== undefined) return known;
  const { entries } = history.series;
  const faceOf = (i: number) => {
    const snapshot = entries[i]?.anchor.snapshot;
    const feature = snapshot?.features.find((f) => f.id === history.featureId);
    return snapshot === undefined || feature?.kind !== 'leaf' ? undefined : { feature, store: snapshot.vertices };
  };
  const years: TimePoint[] = [];
  entries.forEach((entry, i) => {
    const end = i === 0 ? null : effectiveEnd(entries, i - 1, calendar);
    const goesOn = end !== null && compareTime(end, entry.start, calendar) === 0;
    if (end !== null && !goesOn) years.push(end);
    const [was, now] = [faceOf(i - 1), faceOf(i)];
    if (!goesOn || was === undefined || now === undefined || !sameRecordedShape(was.feature, was.store, now.feature, now.store)) {
      years.push(entry.start);
    }
  });
  const last = effectiveEnd(entries, entries.length - 1, calendar);
  if (last !== null) years.push(last);
  shapeChangesCache.set(history, years);
  return years;
}

/**
 * 残す側の面を合わせて全部覆う面の存在を切った後の、境の後始末（B681）。`before` は切る前、`cut` は切った後の根。
 * 1 行ずつの削りが行ごとに相手の辺で行う 2 つの後始末を、合わせて覆った全部の面と、判定した年 `years` の全部で行う:
 * 切った面と境を共有していた隣へ、残す側の面の頂点を入れる（{@link shareCutBorderCorners}）。切った面が引かなくなった
 * 頂点が直轄領だけに残るなら、直轄領からも落とす（{@link dropReleasedDirectDomainVertices}）。今の行の相手だけで行うと、
 * ほかの面の辺の途中に頂点が残り、残る辺が行の並ぶ順番で変わる。
 */
function* settleCoveredBorders(
  before: DomainRoot,
  cut: DomainRoot,
  together: TrimmedTogether,
  adjustId: FeatureId,
  years: readonly TimePoint[],
): Generator<void, DomainRoot, void> {
  const keptIds = new Set(together.rows.map((row) => row.resolution.priorityFeatureId));
  let work = cut;
  for (const time of years) {
    const corners = [...keptIds].flatMap((id) => {
      const kept = featureByIdAt(work, time, id);
      return kept?.kind === 'leaf' ? referencedVertexBodies(kept, verticesOfAt(work, time, [kept])) : [];
    });
    work = yield* shareCutBorderCorners(before, work, adjustId, keptIds, time, corners);
    for (const id of keptIds) work = dropReleasedDirectDomainVertices(before, work, adjustId, id, time, calendar);
  }
  return work;
}

/** {@link offRings} が辺を緯度の帯で先に落とすときの余白（度）。`liesMidEdge` の幅（目盛り 2 つ）より十分広い。 */
const OFF_RINGS_LAT_SLACK = 1e-4;

/**
 * `candidates` のうち、`feature` の輪の上（輪の頂点と同じ点、または辺の途中）に無いもの（B282。削りの戻す点の
 * 絞り込み）。同じ点かは溶接と同じ量子化の鍵で見る。2 目盛り以内の点を新たに候補とするのは、U06 の未丸め
 * の交点で優先面の境と証明できる経路だけ。丸めた輪から拾う従来の経路の候補幅は変えない（B311）。
 * 頂点の多い面どうしの削りを遅くしないよう、輪の座標は 1 度だけ引き、辺を緯度 1 度ごとの帯に分けて、点と同じ帯の
 * 辺だけを見る（緯度は周をまたがない）。
 */
function offRings(candidates: readonly Vertex[], feature: LeafFeature, store: VertexStore): {
  readonly provenance: readonly Vertex[];
  readonly exactRestore: readonly Vertex[];
} {
  const corners = new Set<string>();
  const bands = new Map<number, { a: Vertex['coordinate']; b: Vertex['coordinate'] }[]>();
  for (const ring of feature.shape.rings) {
    const coords = ring.vertexIds.map((id) => getVertex(store, id)?.coordinate);
    coords.forEach((a, i) => {
      if (a === undefined) return;
      corners.add(vertexCoordKey(a));
      const b = coords[(i + 1) % coords.length];
      if (b === undefined) return;
      const last = Math.floor(Math.max(a.lat, b.lat) + OFF_RINGS_LAT_SLACK);
      for (let band = Math.floor(Math.min(a.lat, b.lat) - OFF_RINGS_LAT_SLACK); band <= last; band += 1) {
        const list = bands.get(band);
        if (list === undefined) bands.set(band, [{ a, b }]);
        else list.push({ a, b });
      }
    });
  }
  const provenance: Vertex[] = [];
  const exactRestore: Vertex[] = [];
  const gridCell = (p: WorldCoordinate, lon = p.lon) => ({ lon: toCell(lon), lat: toCell(p.lat) });
  for (const v of candidates) {
    if (corners.has(vertexCoordKey(v.coordinate))) continue;
    const edges = bands.get(Math.floor(v.coordinate.lat)) ?? [];
    const near = edges.filter((e) => liesMidEdge(v.coordinate, e.a, e.b));
    // 分割などでは 2 目盛りの近さが必要だが、元の辺から 1 目盛り内側の頂点は
    // 前から触れていたとは限らない。近い辺について差分の計算と同じ格子で照合する。
    if (near.some((e) => {
      const a = anchorLonToRef(e.a.lon, v.coordinate.lon);
      const b = anchorLonToRef(e.b.lon, a);
      return gridInteriorParameter(gridCell(e.a, a), gridCell(e.b, b), gridCell(v.coordinate)) !== undefined;
    })) continue;
    provenance.push(v);
    if (near.length === 0) exactRestore.push(v);
  }
  return { provenance, exactRestore };
}

/**
 * 優先した面の頂点 e のうち、削る面が同じ点に別の頂点 d を引いていて、`time` より後の年に e だけが別の点へ動く記録が
 * あるもの（B642）。削る面の角を e に替えると、d を使うほかの面情報も e に付け替わり（{@link snapWeldedCorners}）、
 * 触っていない後の年に e に付いて形が変わる（所有者の裁定 2026-12-24「触っていない錨に影響を与えては行けません」）。
 * 溶接の候補から e を外すと、d を使う面情報は全部 d のままで、互いの共有も切れない。付け替えだけを止めると、削る面は e、
 * 隣は d を引くので、後の年に両者が離れるか重なる。
 *
 * `time` から動く年の手前までだけ e にして、動く年から d に戻す形は採らない: d を使う面情報ごとに動く年の歴史の錨が増え、
 * 前の年に e へ吸着した地物が d と e のどちらに付いて行くのかを、書き置きから読めなくなる。
 */
function cornersPartingLater(
  state: DomainRoot,
  adjust: LeafFeature,
  priority: LeafFeature,
  store: VertexStore,
  time: TimePoint,
  later: LaterBodies,
): ReadonlySet<VertexId> {
  const own = new Map(referencedVertexBodies(adjust, store).map((v) => [vertexCoordKey(v.coordinate), v.id]));
  const adjustIds = new Set(own.values());
  const pairs = referencedVertexBodies(priority, store).flatMap((to) => {
    const from = own.get(vertexCoordKey(to.coordinate));
    return from === undefined || adjustIds.has(to.id) ? [] : [{ from, to }];
  });
  if (pairs.length === 0) return NOTHING_WITHHELD;
  return new Set(pairsPartingLater(state.histories, state.snapMarks ?? [], pairs, time, calendar, later).map(({ to }) => to.id));
}

/** 削る前の削る面の角 1 つ（id・座標・輪の前後の頂点）。 */
interface CornerBefore {
  readonly id: VertexId;
  readonly coordinate: Vertex['coordinate'];
  readonly sides: readonly Vertex[];
}

/**
 * 削りの溶接で、削る面が削る前に引いていた角 d が、同じ座標にある優先した面の頂点 e に置き換わった組（d → e）。
 * 溶接は優先した面の頂点を先に当てる（{@link applyResolutionAt} の (A)）ので、削った形の角が d と同じ座標にあると
 * e を引く。
 *
 * 組にするのは、削った形の e の角が d の角の続きであるものだけ: その角の輪の隣の頂点の少なくとも 1 つが、削る前の
 * d の辺の上にある（d の前後の頂点そのもの、同じ点、またはその辺の途中）。同じ点かは、角を引く鍵（`vertexCoordKey`）と
 * 同じく継ぎ目をまたいで読む（`samePointAcrossSeam`。削る面の記録が経度 180 をそのまま持ち、相手の頂点が -180 に
 * 畳まれている形がある。開発ガイド §5.107）。同じ座標の d があっても、d の輪が削りで
 * 丸ごと消え、e の角が別の輪の続きなら組にしない（GPT の審査の指摘 5: 2 つの輪が 1 点で接し、その点を別々の id で
 * 持つ形）。1 つの角に当てはまる d が 2 つ以上あって決められないときも組にしない。
 *
 * 削った形の e の角が、削る前から e だった角の続き（削る前の e の角の隣の頂点の上に、今の角の隣の頂点がある）なら、
 * 置き換わったのではないので組にしない。これは角ごとに見る: 削る面の別の輪が前から e を引いていても、d を e に
 * 置き換えた輪の角は組にする（GPT の審査の指摘: 原点で点で接する飛び地の輪が e を引き、もう 1 つの輪の d が削りで e に
 * 置き換わる形。面情報全体で「前から e を引いていたか」を見ると、d を使うほかの面情報が付け替わらなかった）。
 * d が削る前の記録に居た頂点か、同じダイアログで前の相手を削ったときに入った頂点かは問わない（どちらも、その年に
 * d を使っている面情報がある）。
 */
function weldedCorners(
  adjust: LeafFeature,
  store: VertexStore,
  trimmed: LeafFeature,
  trimmedBodies: readonly Vertex[],
  priority: LeafFeature,
): readonly { readonly dragged: VertexId; readonly target: VertexId }[] {
  const bodyOf = new Map(trimmedBodies.map((v) => [v.id, v]));
  const now = new Set(referencedVertexIds(trimmed));
  const partner = new Set(referencedVertexIds(priority));
  // 削る前の角を座標の鍵で引けるようにする。削った形から消えた角（d の候補）と、相手の頂点で削る前から引いていた角
  // （e が前から e だったかを見る）の両方。
  const cornersByKey = new Map<string, CornerBefore[]>();
  for (const ring of adjust.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((id, j) => {
      if (now.has(id) && !partner.has(id)) return;
      const body = getVertex(store, id);
      if (body === undefined) return;
      const sides = [ids[(j - 1 + ids.length) % ids.length]!, ids[(j + 1) % ids.length]!]
        .map((s) => getVertex(store, s))
        .filter((s): s is Vertex => s !== undefined);
      const key = vertexCoordKey(body.coordinate);
      cornersByKey.set(key, [...(cornersByKey.get(key) ?? []), { id, coordinate: body.coordinate, sides }]);
    });
  }
  const continues = (corner: CornerBefore, next: Vertex): boolean =>
    corner.sides.some(
      (s) =>
        s.id === next.id ||
        samePointAcrossSeam(s.coordinate, next.coordinate) ||
        liesMidEdge(next.coordinate, corner.coordinate, s.coordinate),
    );
  const out = new Map<VertexId, VertexId>();
  for (const ring of trimmed.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((target, i) => {
      if (!partner.has(target)) return;
      const body = bodyOf.get(target);
      if (body === undefined) return;
      const corners = cornersByKey.get(vertexCoordKey(body.coordinate));
      if (corners === undefined) return;
      const neighbours = [ids[(i - 1 + ids.length) % ids.length]!, ids[(i + 1) % ids.length]!]
        .map((n) => bodyOf.get(n))
        .filter((n): n is Vertex => n !== undefined);
      const continuing = corners.filter((c) => neighbours.some((n) => continues(c, n)));
      if (continuing.some((c) => c.id === target)) return;
      const matched = new Set(continuing.filter((c) => !now.has(c.id)).map((c) => c.id));
      if (matched.size === 1) out.set([...matched][0]!, target);
    });
  }
  return [...out].map(([dragged, target]) => ({ dragged, target }));
}

/**
 * 削る面が区間 `lost` の間、全域を失って居なくなる形にする（B77 の空の道）。その区間だけ存在を
 * 切り、どの年にも居なくなれば持ち主の居ない歴史ごと落とし、空になった上位領域の後始末まで
 * 行う。差分が空の年（`trimAt`）と、後追いで面積 0 になった
 * リングを落としてリングが無くなった年（{@link dropNewlyZeroAreaRings}）の両方が通る 1 本。
 */
function cutAdjustExistence(
  state: DomainRoot,
  index: number,
  adjustId: FeatureId,
  lost: readonly TimeInterval[],
): DomainRoot | undefined {
  const found = state.histories[index];
  if (found === undefined || found.featureId !== adjustId) return undefined;
  const series = cutSeries(found.series, adjustId, lost, calendar);
  // 空になった上位領域の後始末も通す（先読み審査の範囲3・止める指摘1）。唯一の下位領域が
  // 全域を失うと、下位領域の無い錨が残ってどの年にも存在しない国になる。計画は切る前の
  // 記録に当て、居なくなる区間は `lost` の範囲で数える（存続期間の編集と同じ計画）。
  const plans = planIntervalEmptiedParents(state.histories, adjustId, lost, calendar);
  let histories: readonly FeatureHistory[] = state.histories.map((h, i) =>
    i === index ? { featureId: adjustId, series } : h);
  histories = withoutOwnerlessHistory(histories, adjustId);
  histories = cutEmptiedParents(histories, plans, calendar);
  // 空になった上位領域がどの年からも消えたら、それを指す前の年の記録の所属を外す。
  // 外さないと壊れた参照（dangling-parent）が残り、保存が止まる（B191）。
  // 差分が空の年と、面積 0 のリングを落として無くなった年の両方がここを通る。
  histories = scrubReferencesToVanished(state.histories, histories, calendar);
  return { ...state, histories };
}

/**
 * 面積 0 の行って戻るリング（符号付き面積がちょうど 0 で、同じ座標を繰り返す）の、リング id →
 * 座標の並びの鍵。鍵は開始点と向きによらない形に揃える（削る前からあった同じリングと比べるため）。
 * 面積は量子化の格子の整数で数える（浮動小数点の丸めで、ちょうど 0 と格子 1 目盛り幅の細い
 * 三角形を取り違えない）。同じ座標を繰り返さないリングは数えない（蝶ネクタイのように符号付き
 * 面積が打ち消し合っても、両翼に土地のある形を落とさない）。
 */
function zeroAreaRingKeys(
  feature: LeafFeature,
  coordOf: (id: VertexId) => Vertex['coordinate'] | undefined,
): ReadonlyMap<RingId, string> {
  const out = new Map<RingId, string>();
  const periodCells = 360 * 10_000_000;
  for (const ring of feature.shape.rings) {
    // 世界を一周する輪は、点の並びだけでは閉じない。
    if (ring.circlingSide !== undefined) continue;
    const coords = ring.vertexIds.map(coordOf);
    if (coords.some((c) => c === undefined)) continue;
    const keys = coords.map((c) => vertexCoordKey(c!));
    if (new Set(keys).size === keys.length) continue;
    // 経度の継ぎ目をまたぐリングでも面積が読めるよう、前の頂点からの差を 1 周の内側へ畳んで積む。
    const points: { readonly x: number; readonly y: number }[] = [];
    let x = 0;
    let prevLonCell: number | undefined;
    for (const c of coords) {
      const lonCell = toCell(c!.lon);
      if (prevLonCell !== undefined) {
        let delta = lonCell - prevLonCell;
        delta -= periodCells * Math.round(delta / periodCells);
        x += delta;
      }
      prevLonCell = lonCell;
      points.push({ x, y: toCell(c!.lat) });
    }
    let areaX2 = 0n;
    points.forEach((point, i) => {
      const next = points[(i + 1) % points.length]!;
      areaX2 += BigInt(point.x) * BigInt(next.y) - BigInt(next.x) * BigInt(point.y);
    });
    if (areaX2 !== 0n) continue;
    const rotations = (list: readonly string[]): string[] =>
      list.map((_, i) => [...list.slice(i), ...list.slice(0, i)].join('|'));
    out.set(ring.id, [...rotations(keys), ...rotations([...keys].reverse())].sort()[0]!);
  }
  return out;
}

/**
 * 削りの書き込みの後（後追い・付け替えまで終わった時点）で、この削りで新しく面積 0 になった
 * リングだけを落とす（B322 の残り）。見るのは削る面の、`time` から先に始まる錨だけ（後追いが
 * 書くのはその範囲）。削る前からその年にあった同じ面積 0 のリングは落とさない（既に記録に
 * 入った壊れた形は B323 の側）。落とすリングの下にある穴・飛び地も一緒に落とす。リングが
 * 残ればその錨の形だけを書き換え、無くなればその錨の区間を {@link cutAdjustExistence} の
 * 空の道へ流す。
 */
function dropNewlyZeroAreaRings(
  before: DomainRoot,
  after: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const index = after.histories.findIndex((h) => h.featureId === adjustId);
  const history = after.histories[index];
  if (history === undefined) return after;
  const entries = history.series.entries;
  const lost: TimeInterval[] = [];
  const rewritten = [...entries];
  let changed = false;
  entries.forEach((entry, i) => {
    if (compareTime(entry.start, time, calendar) < 0) return;
    const self = entry.anchor.snapshot.features.find((f) => f.id === adjustId);
    if (self?.kind !== 'leaf') return;
    const store = entry.anchor.snapshot.vertices;
    const zero = zeroAreaRingKeys(self, (id) => getVertex(store, id)?.coordinate);
    if (zero.size === 0) return;
    const beforeFeature = featureByIdAt(before, entry.start, adjustId);
    const beforeKeys = new Set(
      beforeFeature?.kind === 'leaf'
        ? zeroAreaRingKeys(beforeFeature, (id) => getVertex(verticesAt(before, entry.start), id)?.coordinate).values()
        : [],
    );
    const removed = new Set<RingId>(
      [...zero].filter(([, key]) => !beforeKeys.has(key)).map(([ringId]) => ringId),
    );
    if (removed.size === 0) return;
    // 落とすリングの下の穴・飛び地も一緒に落とす（親の無い穴を残さない）。
    for (let grew = true; grew;) {
      grew = false;
      for (const ring of self.shape.rings) {
        if (!removed.has(ring.id) && ring.parentRingId !== undefined && removed.has(ring.parentRingId)) {
          removed.add(ring.id);
          grew = true;
        }
      }
    }
    const remaining = self.shape.rings.filter((ring) => !removed.has(ring.id));
    if (remaining.length === 0) {
      lost.push({ start: entry.start, end: effectiveEnd(entries, i, calendar) });
      return;
    }
    const features = entry.anchor.snapshot.features.map((f) =>
      f.id === adjustId ? withLeafShape(self, createShape(remaining)) : f);
    changed = true;
    rewritten[i] = withEntrySnapshot(entry, {
      features,
      vertices: pruneVertexStore(store, features),
    });
  });
  if (!changed && lost.length === 0) return after;
  const state: DomainRoot = !changed
    ? after
    : {
        ...after,
        histories: after.histories.map((h, i) =>
          i === index ? { featureId: adjustId, series: { entries: rewritten } } : h),
      };
  return lost.length === 0 ? state : cutAdjustExistence(state, index, adjustId, lost);
}

/**
 * 削りの溶接で置き換わった角の組（{@link weldedCorners}）ごとに、利用者が d を e へ吸着したのと同じ確定にする
 * （所有者の答え 2026-12-10: 吸着と同じく、d を使っている全部の面情報を e に付け替える）。中身は「頂点」の道具の
 * 吸着の確定と同じ 1 本（`applyWeldSnap`。開発ガイド §5.44）で、その年に d を引く面情報を e へ付け替え、後ろの錨へ
 * 持ち込み、e の後の年の動きに追わせ、吸着したことの記録を残す。`before` は削る前の根（e の後の年の動きを採る）。
 *
 * 付け替えた面情報が e と一緒に後の年に動いた結果、どこかの錨の面情報の領土リングが新しく領土リングの検査に
 * 違反する、または輪が自分と交わる・長さ 0 の辺ができるなら、その組は付け替えない（d のまま残す。上の B198 の
 * 角の共有と同じ扱い）。存続期間の編集の確定は、確定する形の輪の検査を通らないので、ここで見る（GPT の審査の
 * 指摘 6）。e が後の年に d を残して動く組も付け替えない（B642）。ふつうは溶接の前に外れるが
 * （{@link cornersPartingLater}）、削る面が別の輪で e を引いていれば、e は溶接の候補に残ってここへ来る。
 */
function snapWeldedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  pairs: readonly { readonly dragged: VertexId; readonly target: VertexId }[],
  time: TimePoint,
  store: VertexStore,
  later: LaterBodies,
): DomainRoot {
  if (pairs.length === 0) return trimmed;
  const bodies = pairs.flatMap(({ dragged, target }) => {
    const to = getVertex(store, target);
    return to === undefined ? [] : [{ from: dragged, to }];
  });
  const parting = new Set(
    pairsPartingLater(before.histories, before.snapMarks ?? [], bodies, time, calendar, later).map(({ to }) => to.id),
  );
  let work = trimmed;
  for (const pair of pairs) {
    if (parting.has(pair.target)) continue;
    const next = applyWeldSnap(before, work, pair, time, calendar);
    if (next === work) continue;
    if (breaksTrimmedRings(work, next)) continue;
    work = next;
  }
  return work;
}


/**
 * 面の土地の形と外接矩形の覚え（B454）。競合が多いと `shareTrimmedCorners` が解決ごとに
 * 全面の形を引き直し、試し引き算も同じ組で繰り返す。地物の記録と、引く頂点の体が
 * 同じ物（同一性）なら形は同じなので、地物を鍵に覚える。体が1つでも替われば引き直す。
 * 試し引き算の結果も、引く形と引かれる形の組（同一性）で覚える。どちらも純粋な
 * 計算の覚えで、答えは変わらない。
 */
interface ShapeBox { readonly minLon:number; readonly maxLon:number; readonly minLat:number; readonly maxLat:number }
const shapeBoxCache=new WeakMap<LeafFeature,{bodies:readonly (Vertex|undefined)[];shape:GeoMultiPolygon|undefined;box:ShapeBox|undefined}>();
function shapeAndBoxOf(feature:LeafFeature,store:VertexStore):{shape:GeoMultiPolygon|undefined;box:ShapeBox|undefined}{
  const bodies=referencedVertexIds(feature).map(id=>getVertex(store,id));
  const hit=shapeBoxCache.get(feature);
  if(hit!==undefined&&hit.bodies.length===bodies.length&&hit.bodies.every((b,i)=>b===bodies[i])){
    return hit;
  }
  const shape=resolveLeafShape(feature.shape,store);
  let box:ShapeBox|undefined;
  if(shape!==undefined){
    // 経度の継ぎ目をまたぐ面で外接矩形が地球規模にならないよう、連続の枠へ揃えて測る。
    const aligned=alignMultiPolygon(shape,referenceLonForMultiPolygon(shape));
    let minLon=Infinity,maxLon=-Infinity,minLat=Infinity,maxLat=-Infinity;
    for(const poly of aligned)for(const ring of poly)for(const point of ring){
      minLon=Math.min(minLon,point.lon);maxLon=Math.max(maxLon,point.lon);
      minLat=Math.min(minLat,point.lat);maxLat=Math.max(maxLat,point.lat);
    }
    box={minLon,maxLon,minLat,maxLat};
  }
  const entry={bodies,shape,box};
  shapeBoxCache.set(feature,entry);
  return entry;
}
function edgeBoxOf(start:WorldCoordinate,end:WorldCoordinate):ShapeBox{
  const endLon=anchorLonToRef(end.lon,start.lon);
  return {
    minLon:Math.min(start.lon,endLon)-OFF_RINGS_LAT_SLACK,maxLon:Math.max(start.lon,endLon)+OFF_RINGS_LAT_SLACK,
    minLat:Math.min(start.lat,end.lat)-OFF_RINGS_LAT_SLACK,maxLat:Math.max(start.lat,end.lat)+OFF_RINGS_LAT_SLACK,
  };
}
function boxesMeet(a:ShapeBox,b:ShapeBox):boolean{
  return a.minLat<=b.maxLat&&b.minLat<=a.maxLat&&[-720,-360,0,360,720].some(turn=>
    a.minLon+turn<=b.maxLon&&b.minLon<=a.maxLon+turn);
}
const subtractTrialCache=new WeakMap<GeoMultiPolygon,WeakMap<GeoMultiPolygon,boolean>>();
function subtractTrialOk(subject:GeoMultiPolygon,clip:GeoMultiPolygon):boolean{
  let byClip=subtractTrialCache.get(subject);
  if(byClip===undefined){byClip=new WeakMap();subtractTrialCache.set(subject,byClip);}
  let ok=byClip.get(clip);
  if(ok===undefined){
    ok=subtractAcrossSeam(subject,clip,[]).kind!=='rejected';
    byClip.set(clip,ok);
  }
  return ok;
}

/** 辺の途中へ入れた頂点。`along` は、辺が沿う軸。 */
interface AxisInsert { readonly along:'lon'|'lat'; readonly at:number }
/**
 * `after` が、`before` の緯線か経線に沿う辺の途中へ、その線にちょうど乗る頂点を入れただけの形なら、入れた頂点を返す。
 * 斜めの辺へ入れた頂点は目盛りへ丸めた分だけ辺を曲げるので、1 つでもあれば undefined。180 度以上の辺と経度 180 度を
 * またぐ辺も、連続の経度への直し方が変わりうるので undefined。
 */
function axisInserts(before:GeoMultiPolygon,after:GeoMultiPolygon):AxisInsert[]|undefined{
  const inserts:AxisInsert[]=[];
  const same=(a:WorldCoordinate,b:WorldCoordinate)=>a.lon===b.lon&&a.lat===b.lat;
  const between=(v:number,a:number,b:number)=>(a<v&&v<b)||(b<v&&v<a);
  if(before.length!==after.length)return undefined;
  for(const [p,poly] of before.entries()){
    if(poly.length!==after[p]!.length)return undefined;
    for(const [r,ring] of poly.entries()){
      const next=after[p]![r]!;
      let i=0;
      for(const point of next){
        if(i<ring.length&&same(point,ring[i]!)){i++;continue;}
        if(i===0)return undefined;
        const a=ring[i-1]!,b=ring[i%ring.length]!;
        if(a.lat===b.lat&&point.lat===a.lat&&between(point.lon,a.lon,b.lon)&&Math.abs(a.lon-b.lon)<180)inserts.push({along:'lon',at:point.lon});
        else if(a.lon===b.lon&&point.lon===a.lon&&between(point.lat,a.lat,b.lat))inserts.push({along:'lat',at:point.lat});
        else return undefined;
      }
      if(i<ring.length)return undefined;
    }
  }
  return inserts;
}
/** 入れた頂点が、どれも `box` の範囲の外にあるか。 */
const insertsOutside=(inserts:readonly AxisInsert[],box:ShapeBox):boolean=>inserts.every(({along,at})=>along==='lat'
  ?at<box.minLat-OFF_RINGS_LAT_SLACK||at>box.maxLat+OFF_RINGS_LAT_SLACK
  :[-720,-360,0,360,720].every(turn=>at+turn<box.minLon-OFF_RINGS_LAT_SLACK||at+turn>box.maxLon+OFF_RINGS_LAT_SLACK));

/**
 * 削りで生まれた共通の境の途中の角を共有する（B198 のウ・エ）。候補は2経路ある。
 * 削る前からあった角は、削った面の隣の頂点まで優先した面の辺に沿い、その区間が削る前の
 * 面の内側だったかを見る。前から触れていただけの角や境は対象外。その削りで新しくできた
 * 角は、優先した面の辺の途中に乗り、隣の頂点が同じ辺の上にある（共通の境の区間がある）
 * なら候補にする。後の年の錨を削ると削る前の形が前の年の削りを引き継いでいるため、
 * 新しい共通の境が前の境の延長になると区間の中点が元の輪の上に乗って前者の経路では
 * 外れてしまう（先読み審査の範囲3・止める指摘3）。同じ辺に揃う角は全て試し当て、その形で領土リングを
 * 検査する（1 つずつでは両方落ちる形があるため）。まとめて入れられなければ従来通り一つずつ試す。
 *
 * 歴史の錨の扱いは辺に入れる部品に任せる: 優先した面の歴史の錨を増やさず、その辺を引き頂点が
 * その年の辺の途中に乗る歴史の錨の全部（前の年の歴史の錨も）に入れる。ほかの年の歴史の錨で
 * 別の座標を持つ頂点は、その座標と年の重なる歴史の錨には入れない（入れると、その年に同じ
 * 頂点が 2 つの座標を持つ。B198 のイ）。入れると領土リングどうしが重なる・穴が外へはみ出す・
 * 輪が自分と交わる・長さ 0 の辺ができる形は入れず、T 字のまま残す（削りの切り口は目盛りへ
 * 丸めるので、優先した面の辺からわずかに外へ出ることがある。検査は溶接の付け替えと同じ
 * `breaksTrimmedRings` で、領土リングの検査だけでなく輪そのものの傷も見る）。
 */
function* shareTrimmedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
): Generator<void, DomainRoot, void> {
  const old = featureByIdAt(before, time, adjustId);
  const initial = featureByIdAt(trimmed, time, adjustId);
  const other = featureByIdAt(trimmed, time, priorityId);
  if (old?.kind !== 'leaf' || initial?.kind !== 'leaf' || other?.kind !== 'leaf') return trimmed;
  const oldStore = verticesOfAt(before, time, [old]), initialStore = verticesOfAt(trimmed, time, [initial, other]);
  const oldLand = landOfShape(old.shape, oldStore);
  if (oldLand === undefined) return trimmed;
  const ref = oldLand.kind === 'planar' ? referenceLonForMultiPolygon(oldLand.shape) : 0;
  const alignedOld = oldLand.kind === 'planar' ? alignMultiPolygon(oldLand.shape, ref) : undefined;
  const wasInside = (point: WorldCoordinate): boolean =>
    alignedOld === undefined
      ? oldLand.kind === 'world' && locateInWorldArea(point, oldLand.shape) === POINT_LOCATION.Inside
      : [-360, 0, 360].some((turn) =>
          locatePointInMultiPolygon(createCoordinate(point.lon + turn, point.lat), alignedOld) === POINT_LOCATION.Inside);
  const probes: { midpoint: Vertex; ends: readonly [Vertex,Vertex] }[] = [];
  const contains = (p: Vertex['coordinate'], a: Vertex['coordinate'], b: Vertex['coordinate'], way: EdgeWay | undefined) =>
    samePointAcrossSeam(p,a) || samePointAcrossSeam(p,b) || liesMidWay(p,a,b,way);
  const priorityCited = new Set(referencedVertexIds(other));
  const edgeKey = (a: VertexId,b: VertexId) => JSON.stringify(a < b ? [a,b] : [b,a]);
  const oldEdges = new Set(old.shape.rings.flatMap(ring=>ring.vertexIds.map((id,i)=>edgeKey(id,ring.vertexIds[(i+1)%ring.vertexIds.length]!))));
  // 面の大部分は削りで変わらない。前と同じ頂点・座標の辺は中点の検査そのものを省く。
  for (const ring of initial.shape.rings) {
    const ids=ring.vertexIds;
    for(let i=0;i<ids.length;i++){
      const a=getVertex(initialStore,ids[i]!), b=getVertex(initialStore,ids[(i+1)%ids.length]!);
      if(a===undefined||b===undefined||samePointAcrossSeam(a.coordinate,b.coordinate))continue;
      if(priorityCited.has(a.id)&&priorityCited.has(b.id))continue;
      if(oldEdges.has(edgeKey(a.id,b.id))){
        const oldA=getVertex(oldStore,a.id),oldB=getVertex(oldStore,b.id);
        if(oldA!==undefined&&oldB!==undefined&&samePointAcrossSeam(a.coordinate,oldA.coordinate)&&samePointAcrossSeam(b.coordinate,oldB.coordinate))continue;
      }
      const centerLon=(a.coordinate.lon+anchorLonToRef(b.coordinate.lon,a.coordinate.lon))/2;
      const midpoint=quantizeCoordinate(createCoordinate(anchorLonToRef(centerLon,ref),(a.coordinate.lat+b.coordinate.lat)/2));
      probes.push({midpoint:{...a,coordinate:midpoint},ends:[a,b]});
    }
  }
  // 先に元の輪（変更の無い辺）の上の中点を帯の索引で落とす。優先した面の輪を全ての元の角で走査しない。
  // 丸めで元の輪からわずかに外れた点も新しい境の根拠にしない。穴も飛び地も含む元の面の内側だけを見る。
  const off = new Set(offRings(probes.map(p=>p.midpoint),old,oldStore).exactRestore);
  // 角を入れる辺は、切り口のもう一端も乗る辺にする。優先した面の細い先の近くでは、1 つの角が左右どちらの辺にも乗るので、
  // 位置だけでは決まらない。左右の交点が同じ目盛りに丸まった角や、先から数目盛りの所の角は、当てはまる辺を全部持つ。
  const destinations = new Map<VertexId, Destination[]>();
  const assign = (vertex: Vertex, neighbors: readonly Vertex[]) => {
    const found = destinations.get(vertex.id) ?? [];
    for (const ring of other.shape.rings) {
      const ids = ring.vertexIds;
      // 最初の 1 本で止めずに輪の全部の辺を見るので、いつも偽を返す。
      midEdgeIndexOnRing(vertex.coordinate, ring, initialStore, j => {
        const start = ids[j]!, end = ids[(j + 1) % ids.length]!;
        const a = getVertex(initialStore, start), b = getVertex(initialStore, end);
        const way = wayOfShortRingEdge(ring, j, initialStore);
        if (a !== undefined && b !== undefined && !found.some(e => e.start === start && e.end === end) &&
            neighbors.some(n => contains(n.coordinate, a.coordinate, b.coordinate, way))) found.push({ start, end, way });
        return false;
      });
    }
    if (found.length > 0) destinations.set(vertex.id, found);
  };
  for(const {midpoint,ends} of probes){
    if(!off.has(midpoint)||!wasInside(midpoint.coordinate))continue;
    for(const [vertex,neighbor] of [ends,[ends[1],ends[0]]] as const){
      if(priorityCited.has(vertex.id))continue;
      assign(vertex, [neighbor]);
    }
  }
  // その削りで新しくできた角の経路（上の注記）。削る前からある角は区間中点の経路だけに任せる。
  const oldIds=new Set(referencedVertexIds(old));
  for(const ring of initial.shape.rings){
    const ids=ring.vertexIds;
    ids.forEach((id,i)=>{
      if(oldIds.has(id)||priorityCited.has(id))return;
      const vertex=getVertex(initialStore,id);
      if(vertex===undefined)return;
      const neighbors=[ids[(i-1+ids.length)%ids.length]!,ids[(i+1)%ids.length]!]
        .map(n=>getVertex(initialStore,n))
        .filter((n):n is Vertex=>n!==undefined);
      assign(vertex, neighbors);
    });
  }
  // 試すのは平らな多角形で書ける面どうしだけ（一周の輪を持つ面が入る組は、試さずに角を共有する）。
  // 角を入れた後の優先した面を引く差分が、入れる前は計算できたのに計算できなくなる形では
  // その角の共有を見送る（先読み審査の範囲4・止める指摘3）。輪そのものに傷は無く
  // `breaksTrimmedRings` では拾えないが、続く別の面の削りが断られて確定全体が落ちる。
  // 相手はその年に優先した面と実際に重なっている面だけに絞る（B454。外接矩形が重なるだけの
  // 面まで試すと、競合の多い実データで試し引き算が支配的になる。触れているだけの面や、
  // 収束のやり直しで後から競合する面では共有の結果が変わりうるが、厳密な挙動一致より
  // 速さを採る判断）。相手の形と優先した面の土地は共有の間変わらない（入れるのは辺の途中の
  // 角だけ）ので、重なっているかどうかと入れる前の試行は候補の間で使い回す。受け入れた
  // 候補の「入れた後」の試行結果が、次の候補の「入れる前」になる。
  let others: {id:FeatureId;shape:GeoMultiPolygon;box:ShapeBox}[]|undefined;
  // 優先した面と実際に重なっているかどうかは面ごとに覚える（B454）。角を入れる前後で
  // 優先した面の土地は変わらない（辺の途中の角が増えるだけ）ので、最初の形で調べた
  // 結果を使い回す。調べるのは、角を入れる辺の近くにある面だけにする: 形が替わるのは
  // その辺の近くだけなので、辺に掛からない面の試し引き算は省ける。
  let firstPriorityShape: GeoMultiPolygon|undefined;
  const overlapsPriority=new Map<FeatureId,boolean>();
  const breaksDifference=(before:DomainRoot,after:DomainRoot,edge:{startVertexId:VertexId;endVertexId:VertexId}):boolean=>{
    const shapeOf=(root:DomainRoot,id:FeatureId)=>{
      const feature=featureByIdAt(root,time,id);
      return feature?.kind==='leaf'?shapeAndBoxOf(feature,verticesOfAt(root,time,[feature])):undefined;
    };
    const priorityBeforeEntry=shapeOf(before,priorityId);
    const priorityAfterEntry=shapeOf(after,priorityId);
    const priorityBefore=priorityBeforeEntry?.shape;
    const priorityAfter=priorityAfterEntry?.shape;
    // 重なっている面の判定は角を入れる前の優先面で行う（先読み審査・止める指摘3）。
    // 入れた後の面で調べると、共通部分を計算できない組が「重なり無し」になり、
    // 守るべき面が試行から外れて、続く削りが断られる形が残る。
    const beforeStore=vertexBodiesAt(before,time,[edge.startVertexId,edge.endVertexId]);
    const start=getVertex(beforeStore,edge.startVertexId),end=getVertex(beforeStore,edge.endVertexId);
    if(priorityBefore===undefined||priorityAfter===undefined||start===undefined||end===undefined)return false;
    firstPriorityShape??=priorityBefore;
    if(others===undefined){
      const store=verticesAt(after,time);
      others=[];
      for(const other of featuresAt(after,time)){
        if(other.kind!=='leaf'||other.id===priorityId)continue;
        const {shape,box:otherBox}=shapeAndBoxOf(other,store);
        if(shape!==undefined&&otherBox!==undefined)others.push({id:other.id,shape,box:otherBox});
      }
    }
    const box=edgeBoxOf(start.coordinate,end.coordinate);
    // 削る面自身は試さない。角を入れる前の優先面で重なりを調べる形では、
    // 削った後の面も「重なっている」側に入ることがあり、その試行が断るからと
    // 角の共有を見送ると重なりが残って確定全体が落ちる（材料Eの3枚目だけ
    // 先にある方を優先する形）。守るのは重なっている第三の面だけである。
    const near=others.filter(other=>other.id!==adjustId&&boxesMeet(other.box,box));
    const overlaps=(other:{id:FeatureId;shape:GeoMultiPolygon}):boolean=>{
      let known=overlapsPriority.get(other.id);
      if(known===undefined){
        known=detectTerminalOverlaps([{id:priorityId,shape:firstPriorityShape!},{id:other.id,shape:other.shape}]).length>0;
        overlapsPriority.set(other.id,known);
      }
      return known;
    };
    // 緯線か経線に沿う辺の途中へ、相手の範囲の外で頂点を入れても、相手との引き算は変わらない: 沿う線と相手の辺の
    // 交点は、相手の辺と線の位置だけで決まり、線をどこで分けたかによらない。入れる前と後の答えが同じなので、
    // その相手は試さない（B454。同じ辺に並ぶ隣の数の 2 乗で増えていた計算の大半）。
    const inserts=axisInserts(priorityBefore,priorityAfter);
    for(const other of near){
      if(inserts!==undefined&&insertsOutside(inserts,other.box))continue;
      // 前に試した相手は、前の削りで重なっていた面なので、今回も試すことになる見込みが
      // 高い。重なりを調べる前に試し、引ければ終える。見送るのは「引けなくなり、かつ重なっている」ときだけなので、
      // 調べる順は答えを変えない。
      if(subtractTrialCache.has(other.shape)&&subtractTrialOk(other.shape,priorityAfter))continue;
      // 優先した面と実際に重なっていない面は試さない（B454）。重なっている第三の面との
      // 試行（材料Fの保護）は残る。
      if(!overlaps(other))continue;
      // 試すのは「ほかの面から優先した面を引く」向きだけにする（先読み審査の
      // 範囲8c・止める指摘1）。逆向き（優先した面からほかの面を引く）は、この
      // 解決では使わない引き算なのに、それが計算できないだけで角の共有を
      // 見送ると、辺を共有する2面と新しい三角の間で競合解決が繰り返し出て
      // 確定しなくなる。第三の面との試行（材料Fの保護）はこの向きで保たれる。
      // 入れる前の試行は形の組で覚えるので、受け入れた候補の「入れた後」が
      // 次の候補の「入れる前」としてそのまま当たる。
      if(!subtractTrialOk(other.shape,priorityAfter)&&subtractTrialOk(other.shape,priorityBefore))return true;
    }
    return false;
  };
  // ある辺に入れると優先した面の輪が壊れる角は、次の辺に入れる。先に入れた頂点は、その辺の新しい端になる。
  // 1〜2 点で世界を一周する輪では、角と一緒に、半周以上の辺を割る点も入る。その点も辺の新しい端なので、位置で見分ける。
  const chosen = new Map<VertexId, Destination>();
  const edgeOf = (a: Vertex, b: Vertex, id: VertexId) => {
    const edge = chosen.get(id)!;
    const start = getVertex(initialStore, edge.start)!.coordinate, last = getVertex(initialStore, edge.end)!.coordinate;
    return [a, b].every(end => {
      if (end.id === edge.start || end.id === edge.end) return true;
      const cut = chosen.get(end.id);
      if (cut !== undefined) return cut.start === edge.start && cut.end === edge.end;
      return edge.way !== undefined && liesMidWay(end.coordinate, start, last, edge.way);
    });
  };
  const anchorsOf = (root: DomainRoot) => root.histories.find((h) => h.featureId === priorityId)?.series.entries.length;
  let work = trimmed;
  for (;;) {
    const anchors = anchorsOf(work);
    for (let turn = 0; ; turn += 1) {
      const now = work === trimmed ? other : featureByIdAt(work, time, priorityId);
      if (now === undefined) return work;
      const cited = new Set(referencedVertexIds(now));
      const corners = new Set<VertexId>();
      for (const [id, edges] of destinations) {
        const edge = edges[turn];
        if (edge === undefined || cited.has(id)) continue;
        chosen.set(id, edge);
        corners.add(id);
      }
      if (corners.size === 0) break;
      work = yield* insertCornersIntoEdgesOf(work, priorityId, corners, time, { edgeOf, breaks: breaksDifference, togetherAtTime: true });
    }
    // 角を入れるうちに、優先した面のより新しい年に歴史の錨ができることがある。年によって座標の違う角は、その錨にだけ
    // 入るので、できる前に試した角をもう一度試す。
    if (anchorsOf(work) === anchors) return work;
  }
}

/** 削りの角を入れる、優先した面の辺（{@link shareTrimmedCorners} が入れ始める前の両端）。 */
interface Destination {
  readonly start: VertexId;
  readonly end: VertexId;
  /** 1〜2 点で世界を一周する輪の辺の進み方。ほかの輪では無い。 */
  readonly way: EdgeWay | undefined;
}

/**
 * 面 `targetId` の輪の辺のうち、頂点 `corners` が途中に乗る辺へ、その頂点を入れて共有頂点にする。削りの角を優先した
 * 面へ入れる所（{@link shareTrimmedCorners}）と、切り口を隣へ入れる所（{@link shareCutBorderCorners}）が通る 1 本。
 *
 * 辺は入れるたびに面のいまの輪から探す（先に入れた頂点が次の辺の端になる）。1 つの角が 2 つの辺に乗るときは、
 * `edgeOf` が真を返す辺を選ぶ。`edgeTakes` が偽を返す辺には入れない。
 * 同じ辺に揃う頂点は全てまとめて試し当て、その形で領土リングを検査する（1 つずつでは両方落ちる形があるため）。
 * まとめて入れられなければ 1 つずつ試す。入れると領土リングどうしが重なる・穴が外へはみ出す・輪が自分と交わる・
 * 長さ 0 の辺ができる形（`breaksTrimmedRings`）と、`breaks` が真を返す形は入れず、T 字のまま残す。
 * 歴史の錨の扱いは辺に入れる部品（`insertVertexIntoAreaEdge`）に任せる。
 * 頂点の多い面や歴史の錨の多い面では 1 回入れるだけで時間が掛かるので、入れるたびに区切る。
 *
 * `togetherAtTime` が真なら、まとめて入れた頂点のどれかがその年の面の輪に入らなかったとき、まとめた結果を採らずに
 * 1 つずつ試す（優先した面へ入れる所の決まり）。偽なら採る: ほかの年に別の座標を持つ頂点（動かしてきた面の元の角）は、
 * その年を覆う歴史の錨には入らず、後の年の錨にだけ入る。1 つずつ入れ直すと、先に入れた頂点が後の年の錨の辺を切り、
 * 残りの頂点がその錨に入らなくなる。
 */
function* insertCornersIntoEdgesOf(
  root: DomainRoot,
  targetId: FeatureId,
  corners: ReadonlySet<VertexId>,
  time: TimePoint,
  { edgeOf, edgeTakes, breaks, togetherAtTime = false }: {
    readonly edgeOf?: (start: Vertex, end: Vertex, id: VertexId) => boolean;
    readonly edgeTakes?: (start: Vertex, end: Vertex) => boolean;
    readonly breaks?: (before: DomainRoot, after: DomainRoot, edge: { startVertexId: VertexId; endVertexId: VertexId }) => boolean;
    readonly togetherAtTime?: boolean;
  } = {},
): Generator<void, DomainRoot, void> {
  let work = root;
  const mint = lazyMint(root);
  const tried = new Set<VertexId>();
  for (;;) {
    const target = featureByIdAt(work, time, targetId);
    if (target?.kind !== 'leaf') return work;
    const cited = new Set(referencedVertexIds(target));
    const store = vertexBodiesAt(work, time, [...cited, ...corners]);
    let found: { start: VertexId; end: VertexId; way: EdgeWay | undefined; vertices: Vertex[] } | undefined;
    search: for (const id of corners) {
      if (cited.has(id) || tried.has(id)) continue;
      const vertex = getVertex(store, id);
      if (vertex === undefined) continue;
      for (const ring of target.shape.rings) {
        const i = midEdgeIndexOnRing(vertex.coordinate, ring, store, j => {
          const a = getVertex(store, ring.vertexIds[j]!);
          const b = getVertex(store, ring.vertexIds[(j + 1) % ring.vertexIds.length]!);
          return a !== undefined && b !== undefined && edgeOf?.(a, b, id) !== false;
        });
        if (i < 0) continue;
        const start = ring.vertexIds[i]!, end = ring.vertexIds[(i + 1) % ring.vertexIds.length]!;
        const a = getVertex(store, start), b = getVertex(store, end);
        if (a === undefined || b === undefined) continue;
        if (edgeTakes !== undefined && !edgeTakes(a, b)) continue;
        const together = [vertex];
        // 1〜2 点で世界を一周する輪は、1 つ入れるたびに半周以上の辺を割るので、まとめて入れない。
        const way = wayOfShortRingEdge(ring, i, store);
        for (const candidate of way === undefined ? corners : []) {
          if (candidate === id || cited.has(candidate) || tried.has(candidate)) continue;
          const body = getVertex(store, candidate);
          if (body !== undefined && edgeOf?.(a, b, candidate) !== false &&
              liesMidEdge(body.coordinate, a.coordinate, b.coordinate)) together.push(body);
        }
        found = { start, end, way, vertices: together };
        break search;
      }
      tried.add(id);
    }
    if (found === undefined) return work;
    yield;
    const edge = { startVertexId: found.start, endVertexId: found.end, way: found.way };
    if (found.vertices.length > 1) {
      const together = tryInsertAreaVerticesTogether(work.histories, edge, found.vertices, time, calendar, work.snapMarks);
      if (together !== undefined) {
        const proposed = { ...work, histories: together };
        const inserted = featureByIdAt(proposed, time, targetId);
        const ids = new Set(inserted === undefined ? [] : referencedVertexIds(inserted));
        const reached = !togetherAtTime || found.vertices.every((vertex) => ids.has(vertex.id));
        if (reached && !breaksTrimmedRings(work, proposed) && breaks?.(work, proposed, edge) !== true) {
          work = proposed;
          for (const v of found.vertices) tried.add(v.id);
          continue;
        }
      }
    }
    const vertex = found.vertices[0]!;
    tried.add(vertex.id);
    const histories = insertVertexIntoAreaEdge(work.histories, edge, vertex, time, calendar, work.snapMarks, () => asVertexId(mint('v')));
    const proposed = { ...work, histories };
    if (breaksTrimmedRings(work, proposed) || breaks?.(work, proposed, edge) === true) continue;
    work = proposed;
  }
}

/** 削った面の、削る前の面が引いていなかった頂点（切り口の交点と、溶接で当たった優先した面の頂点）。 */
function newCornersOf(before: DomainRoot, trimmed: DomainRoot, adjustId: FeatureId, time: TimePoint): readonly Vertex[] {
  const old = featureByIdAt(before, time, adjustId);
  const now = featureByIdAt(trimmed, time, adjustId);
  if (old?.kind !== 'leaf' || now?.kind !== 'leaf') return [];
  const oldIds = new Set(referencedVertexIds(old));
  return referencedVertexBodies(now, verticesOfAt(trimmed, time, [now])).filter((v) => !oldIds.has(v.id));
}

/**
 * 削りの切り口が、削る前の削る面の辺 a–b の途中にできたとき、同じ辺 a–b を引くほかの面情報（削る前に境を共有頂点で
 * つないでいた隣）にも、同じ頂点を入れて共有頂点にする（B448・B440）。分割の「共有辺の途中を切る」（FR-95）と
 * 同じ決まりで、編集が隣へ及ぶのは共有していた辺を通るときだけ。入れないと、削った面の新しい角が隣の辺の途中に
 * 乗ったまま残る（T 字）。同じ解決で隣も同じ相手に削るときは、隣の側の切り口が同じ交点から別に求まり、目盛り 1 つ
 * 違う頂点が並んで、動かしていない面どうしの細い重なりを板が聞き直す（開発ガイド §5.94: 2 つの地物が共有する点は
 * 1 つの出どころから作る）。
 *
 * 対象は `corners` のうち、削る前の辺 a–b の途中に乗るもの。1 行ずつの削りは、削った形に新しくできた頂点
 * （{@link newCornersOf}）を渡す。合わせて全部覆う面の存在を切ったときは、残した面の頂点を渡す
 * （{@link settleCoveredBorders}）。`keptIds` は優先した面。隣が辺 a–b を引いていなければ何もしない（削る面のほかの年の歴史の錨に
 * だけ入れても意味が無い）。優先した面の辺へ入れるのは {@link shareTrimmedCorners} の仕事なので、優先した面だけが
 * その辺を引くときも何もしない。
 *
 * **{@link shareTrimmedCorners} より先に呼ぶ。** あちらは角を優先した面へ入れる前に、優先した面と重なるほかの面の
 * 削りが計算できなくなる形を見送る（B198 のエ）。隣が先に同じ頂点を持っていれば、隣と優先した面は切り口で頂点を
 * 共有するので、その見送りに当たらない。後に呼ぶと、優先した面に見送られた角が隣にも入らず、隣を削るときに
 * 交点が目盛り 1 つ違う所へ求まる。
 *
 * 入れ方は {@link shareTrimmedCorners} と同じ 1 本（{@link insertCornersIntoEdgesOf}）。歴史の錨は増やさず、その辺を
 * 引き頂点がその年の辺の途中に乗る歴史の錨の全部（前の年の歴史の錨も）に入れる。ほかの年に別の座標を持つ頂点
 * （動かしてきた面の元の角が境に乗った形）は、その座標と年の重なる歴史の錨には入らず、T 字のまま残る（B198 のイと
 * 同じ決まり）。その年に居る隣が無ければ何もしないので、削った形が続く年の途中から現れる隣との境にも T 字が残る。
 */
function* shareCutBorderCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  keptIds: ReadonlySet<FeatureId>,
  time: TimePoint,
  corners: readonly Vertex[],
): Generator<void, DomainRoot, void> {
  const old = featureByIdAt(before, time, adjustId);
  if (old?.kind !== 'leaf' || corners.length === 0) return trimmed;
  // 削る前の辺ごとに、その途中に乗る切り口を集める。頂点の多い面を遅くしないよう、切り口の緯度の幅に掛からない辺は
  // 先に落とす（緯度は周をまたがない）。
  const oldStore = verticesOfAt(before, time, [old]);
  const south = Math.min(...corners.map((c) => c.coordinate.lat)) - OFF_RINGS_LAT_SLACK;
  const north = Math.max(...corners.map((c) => c.coordinate.lat)) + OFF_RINGS_LAT_SLACK;
  const cuts: { a: Vertex; b: Vertex; way: EdgeWay | undefined; corners: Vertex[] }[] = [];
  for (const ring of old.shape.rings) {
    const bodies = ring.vertexIds.map((id) => getVertex(oldStore, id));
    bodies.forEach((a, i) => {
      const b = bodies[(i + 1) % bodies.length];
      const way = wayOfShortRingEdge(ring, i, oldStore);
      if (a === undefined || b === undefined || (a.id === b.id && way === undefined)) return;
      if (Math.max(a.coordinate.lat, b.coordinate.lat) < south || Math.min(a.coordinate.lat, b.coordinate.lat) > north) return;
      const on = corners.filter((c) => liesMidWay(c.coordinate, a.coordinate, b.coordinate, way));
      if (on.length > 0) cuts.push({ a, b, way, corners: on });
    });
  }
  if (cuts.length === 0) return trimmed;
  // 辺 a–b を続けて引いていた隣（向きは問わない）。削る前の記録で見る: 削りの溶接は、削る面の角を優先した面の
  // 頂点へ付け替えるとき、その角を引く隣の輪の id も付け替える（`snapWeldedCorners`）。削る面と優先した面は数えない。
  const cutsByEnd = new Map<VertexId, number[]>();
  cuts.forEach(({ a, b }, k) => {
    for (const id of [a.id, b.id]) cutsByEnd.set(id, [...(cutsByEnd.get(id) ?? []), k]);
  });
  const neighbours = new Map<FeatureId, Set<number>>();
  for (const feature of featuresAt(before, time)) {
    if (feature.kind !== 'leaf' || feature.id === adjustId || keptIds.has(feature.id)) continue;
    for (const ring of feature.shape.rings) {
      const ids = ring.vertexIds;
      ids.forEach((id, i) => {
        const next = ids[(i + 1) % ids.length]!;
        for (const k of cutsByEnd.get(id) ?? []) {
          const { a, b } = cuts[k]!;
          if ((a.id === id && b.id === next) || (b.id === id && a.id === next)) {
            neighbours.set(feature.id, (neighbours.get(feature.id) ?? new Set<number>()).add(k));
          }
        }
      });
    }
  }
  if (neighbours.size === 0) return trimmed;
  let work = trimmed;
  for (const [neighbourId, held] of neighbours) {
    for (const k of held) {
      const cut = cuts[k]!;
      // 入れる先は、隣のいまの輪の、両端が元の辺 a–b の上にある辺（端は a・b そのものか、先に入れた切り口）。
      const onCut = (p: Vertex): boolean =>
        samePointAcrossSeam(p.coordinate, cut.a.coordinate) ||
        samePointAcrossSeam(p.coordinate, cut.b.coordinate) ||
        liesMidWay(p.coordinate, cut.a.coordinate, cut.b.coordinate, cut.way);
      work = yield* insertCornersIntoEdgesOf(work, neighbourId, new Set(cut.corners.map((c) => c.id)), time, {
        edgeTakes: (start, end) => onCut(start) && onCut(end),
      });
    }
  }
  return work;
}

/**
 * 削った形 `trimmed`（頂点の体は `bodies`）に、戻す点 `restore` から一直線上の途中に入った頂点（輪の前後の頂点を
 * 結ぶ辺の上にある。集合演算が消していた点で、B282 で入るようになったもの）のうち、`time` より後の年に別の座標を
 * 持つもの（B310）。角に入った頂点は B282 の前から溶接で共有していたので数えない。輪の検査は頂点の多い面で重いので、
 * これが空でないときだけ回す。
 */
function restoredMidEdgeMovingLater(
  state: DomainRoot,
  time: TimePoint,
  trimmed: LeafFeature,
  bodies: readonly Vertex[],
  restore: readonly Vertex[],
): ReadonlySet<VertexId> {
  const restored = new Map(restore.map((v) => [v.id, v]));
  const bodyOf = new Map(bodies.map((v) => [v.id, v.coordinate]));
  const out = new Set<VertexId>();
  for (const ring of trimmed.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((id, i) => {
      const vertex = restored.get(id);
      const at = bodyOf.get(id);
      const prev = bodyOf.get(ids[(i - 1 + ids.length) % ids.length]!);
      const next = bodyOf.get(ids[(i + 1) % ids.length]!);
      if (vertex === undefined || at === undefined || prev === undefined || next === undefined) return;
      if (liesMidEdge(at, prev, next) && vertexMovesFrom(state.histories, vertex, time, calendar)) out.add(id);
    });
  }
  return out;
}

/**
 * 削りの書き込み（`before` から `after`）で、どこかの錨の面情報の領土リングが、新しく自分と交わる・長さ 0 の辺を
 * 持つ・領土リングの検査に違反するようになったか（B310）。削りの溶接の付け替え（{@link snapWeldedCorners}）も
 * これで見る。
 */
function breaksTrimmedRings(before: DomainRoot, after: DomainRoot): boolean {
  return (
    ringShapeViolationsIntroduced(before, after).length > 0 ||
    breaksRingHierarchy(before.histories, after.histories, calendar)
  );
}

/** 削りを止める年を、削る面の系列（持ち主の id）と削る年から決める口。止めないなら null。 */
export type StopOf = (historyId: FeatureId, time: TimePoint) => TimePoint | null;

/**
 * 削る年の並び（古い順）。切れ目の年 `times` と、それぞれの切れ目から止める年（`stopAt`。無ければ記録の終わり）
 * までの間に始まる、削る面の系列の錨の年（`inside`）。同じ年は 1 度だけ。
 */
function withAnchorsInside(
  state: DomainRoot,
  adjustId: FeatureId,
  times: readonly TimePoint[],
  stopAt: StopOf,
): readonly { readonly time: TimePoint; readonly inside: boolean }[] {
  const byKey = new Map<number, { time: TimePoint; inside: boolean }>();
  const keyOf = timeKeyOf;
  for (const time of times) byKey.set(keyOf(time), { time, inside: false });
  // 切れ目も錨も年の数だけある（後の年に歴史の錨が多い面）ので、錨の年は歴史ごとに 1 度だけ数へ直す。
  const startKeys = new Map<FeatureHistory, readonly number[]>();
  for (const time of times) {
    const found = findHistoryIn(state.histories, adjustId);
    if (found === undefined) continue;
    const stop = stopAt(found.history.featureId, time);
    const from = keyOf(time);
    const until = stop === null ? Infinity : keyOf(stop);
    const { entries } = found.history.series;
    let starts = startKeys.get(found.history);
    if (starts === undefined) startKeys.set(found.history, (starts = entries.map((entry) => keyOf(entry.start))));
    starts.forEach((key, i) => {
      if (key > from && key < until && !byKey.has(key)) byKey.set(key, { time: entries[i]!.start, inside: true });
    });
  }
  return [...byKey.values()].sort((a, b) => compareTime(a.time, b.time, calendar));
}

/** 年を、同じ年なら同じ数になる鍵にする。 */
function timeKeyOf(time: TimePoint): number {
  return normalizeTime(time, calendar) as unknown as number;
}

/** `time` を含む重なりの期間。期間を言わない検出・どの期間にも入らない年なら undefined。 */
function spanAt(conflictTime: Conflict['time'], time: TimePoint): { readonly until: TimePoint | null } | undefined {
  if (conflictTime.kind !== 'range') return undefined;
  return conflictTime.spans.find(
    (sp) => compareTime(sp.from, time, calendar) <= 0 && (sp.until === null || compareTime(time, sp.until, calendar) < 0),
  );
}

/** `time` を含む重なりの期間の終わり（その年からは重ならない）。終わらない・期間を言わない検出なら null。 */
function spanUntil(conflictTime: Conflict['time'], time: TimePoint): TimePoint | null {
  return spanAt(conflictTime, time)?.until ?? null;
}

/** 重なりが `time` に続いているか。その年だけを調べた検出は終わりを言わないので、その年から先を全部続いているとする。 */
function holdsAt(conflictTime: Conflict['time'], time: TimePoint): boolean {
  if (conflictTime.kind !== 'range') return compareTime(conflictTime.at, time, calendar) <= 0;
  return spanAt(conflictTime, time) !== undefined;
}

function earlierStop(a: TimePoint | null, b: TimePoint | null): TimePoint | null {
  if (a === null) return b;
  if (b === null) return a;
  return compareTime(a, b, calendar) <= 0 ? a : b;
}

/**
 * 解決で `adjustId` を `times` の年に削る前に、削りを止める年（`stopOf`）で、削る面の系列の錨を割る（その年に
 * 効いている錨と同じ中身の錨を挿す。{@link splitSeriesAt}。開発ガイド §5.89: 区間の境目で割り、意図した区間の外を
 * 触らない）。
 * 削りは「その年にちょうど始まる錨があればその錨を書き換え、無ければ錨を挿す」ので、どちらでも次の錨まで
 * 効く。割れば、止める年から先は削る前の形のまま残る。挿す中身は **いまの作業中の状態** の錨なので、同じ面を
 * 別の組で先に削っていれば、その削りは残る。止める年が無い・既にその年に錨がある・その年に存在しないなら
 * 割らない。
 */
function splitAtStops(state: DomainRoot, adjustId: FeatureId, times: readonly TimePoint[], stopOf: StopOf): DomainRoot {
  let work = state;
  for (const time of times) {
    const found = findHistoryIn(work.histories, adjustId);
    if (found === undefined) continue;
    const end = stopOf(found.history.featureId, time);
    if (end === null) continue;
    const split = splitSeriesAt(found.history.series, found.history.featureId, end, calendar);
    if (split === found.history.series) continue;
    const history: FeatureHistory = { featureId: found.history.featureId, series: split };
    work = { ...work, histories: work.histories.map((h, i) => (i === found.index ? history : h)) };
  }
  return work;
}
