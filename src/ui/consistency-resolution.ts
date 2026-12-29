// 重なりの解決の書き戻し（U06）: 優先した面の形を削る面から引き、溶接・角の共有・錨の割り方を
// 揃えて、削る面の自身の歴史の錨へ書き込む。確定のバインディング（`consistency-binding.ts`）が
// 提案ごとに結び付ける。

import { effectiveEnd, resolveAt, withEntrySnapshot } from '../domain/anchor-series';
import { finishProcessSteps, type Conflict, type Resolution, type ResolutionRow } from '../domain/consistency/index';
import { asRingId, asVertexId, stringTupleKey, type FeatureId, type RingId, type VertexId } from '../domain/ids';
import { keepsLongitudeFrame, type VertexRun } from '../domain/geo/long-edge';
import type { FeatureHistory } from '../domain/persistence/index';
import { reshapeInOwnHistory } from '../domain/editing/anchor-write';
import { featureRecordAtIn, findHistoryIn } from '../domain/editing/containing-history';
import { soleDirectDomainAt } from '../domain/hierarchy/sole-direct-domain';
import { LaterBodies } from '../domain/editing/later-bodies';
import { followCitedVerticesAt, pairsPartingLater } from '../domain/editing/vertex-track-follow';
import { applyWeldSnap } from '../domain/editing/vertex-remap-snap';
import { wayOfShortRingEdge, type EdgeWay } from '../domain/editing/edge-way';
import { liesMidWay } from '../domain/editing/shape-neutral-vertex';
import { insertVertexIntoAreaEdge, tryInsertAreaVerticesTogether } from '../domain/editing/shared-edge-insert';
import { breaksRingHierarchy, vertexMovesFrom } from '../domain/editing/edge-insert-guards';
import { cutSeries, splitSeriesAt, type TimeInterval } from '../domain/affiliation/series-intervals';
import { planIntervalEmptiedParents } from '../domain/affiliation/emptied-parents';
import { keepReleasedDirectDomains } from '../domain/affiliation/vacated-aggregates';
import { cutEmptiedParents } from '../domain/editing/parent-settle';
import { withoutOwnerlessHistory } from '../domain/editing/ownerless-history';
import { scrubReferencesToVanished } from '../domain/affiliation/vanished-references';
import { sameRecordedShape } from '../domain/shape-record';
import { featureByIdAt, featuresAt, existingFeaturesAt, vertexBodiesAt, verticesAt, verticesOfAt } from './live-lookup';
import { detectTerminalOverlaps, worldTerminal, type TerminalShape } from '../domain/spatial/index';
import {
  alignMultiPolygon, anchorLonToRef, referenceLonForMultiPolygon, ringLonExtentCenter, samePointAcrossSeam,
  unwrapRingAnchored, unwrapRingClosed,
} from '../domain/geo/seam';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { gridInteriorParameter } from '../domain/geo/grid-edge';
import { openDisc } from '../domain/geometry/open-disc';
import { QUANTIZE_SCALE, toCell } from '../domain/geometry/quantize';
import { locatePointInMultiPolygon, POINT_LOCATION, quantizeCoordinate } from '../domain/geometry/index';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { enclosingDirectDomains, nestRingsByContainment, nestWorldRings, type RawRing } from '../domain/promotion/direct-domain';
import { keepRingIds, priorRingsOf, type PriorRing } from '../domain/promotion/ring-identity';
import { directDomainParentsIn } from '../domain/promotion/direct-domain-follow';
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
import { withoutPassingPoints, worldAreaOfPlanar } from '../domain/world-ring/world-land';
import { normalizedWorldAreaSteps } from '../domain/world-ring/world-area-ops';
import { prepareGroupedLandCuts, type GroupedLandCuts } from '../domain/world-ring/grouped-subtraction';
import { locateInWorldArea, WORLD_RING_KIND } from '../domain/world-ring/world-ring';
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
import { buildWeldIndex, ringRevisitsCoordinate, vertexCoordKey, weldRingVertices } from '../domain/vertex-weld';
import { liesMidEdge } from '../domain/knife/split-geometry';
import { compare as compareTime, normalize as normalizeTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { FollowedRingChecks } from './followed-ring-checks';
import { ringShapeViolationsIntroduced, type JoinedRingAt } from './ring-hierarchy-gate';
import { vertexNamesOver } from '../domain/snap-mark';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';

// --- U06 difference write-back (applyResolution) ----------------------------

function conflictFeatureAt(root: DomainRoot, time: TimePoint, id: FeatureId) {
  // 先の行で最後の州を切っても、残る行は検出時の直轄領の番号を指す。
  return featureByIdAt(root, time, id) ?? existingFeaturesAt(root, time).find(f => f.id === id);
}

/** 競合の相手は画面の国のまま、削る形の読み書きと期間の区切りは直轄領の系列で行う。 */
function shapeOwnerAt({ histories }: DomainRoot, id: FeatureId, time: TimePoint): FeatureId {
  if (featureRecordAtIn(histories, id, time, calendar)?.kind !== 'aggregate') return id;
  return soleDirectDomainAt(histories, id, time, calendar)?.domain.id ?? id;
}

interface OriginalRing {
  readonly center: number;
  /** 保存上の同じ位置にある頂点を、輪に沿った経度の目盛りで区別する。 */
  readonly byPoint: ReadonlyMap<string, ReadonlyMap<number, Vertex>>;
}

/** 両端とも -180 度で記録されることがある。両端の頂点からだけ、元の輪を引けるようにする。 */
function endsOf(adjust: LeafFeature, store: VertexStore, prior: readonly PriorRing[]): ReadonlyMap<VertexId, OriginalRing> {
  const ends = new Map<VertexId, OriginalRing>();
  adjust.shape.rings.forEach((ring, i) => {
    if (ring.circlingSide !== undefined || prior[i]!.keys.size === ring.vertexIds.length) return;
    const vertices = ring.vertexIds.map((id) => getVertex(store, id)!);
    const points = unwrapRingClosed(vertices.map((v) => v.coordinate));
    const byPoint = new Map<string, Map<number, Vertex>>();
    points.forEach((point, j) => {
      const key = vertexCoordKey(point);
      const group = byPoint.get(key) ?? new Map<number, Vertex>();
      group.set(toCell(point.lon), vertices[j]!);
      byPoint.set(key, group);
    });
    const original = { center: ringLonExtentCenter(points), byPoint };
    for (const byLon of byPoint.values()) {
      if (byLon.size > 1) for (const v of byLon.values()) ends.set(v.id, original);
    }
  });
  return ends;
}

/** 削って土地を検算した輪の並びと、その年。 */
interface JoinedRing {
  readonly at: TimePoint;
  readonly run: VertexRun<VertexId>;
}

/** 元の輪と同じ周で削った輪の経度を読む。途中の頂点が残ればそこで合わせ、無ければ輪の中央で合わせる。 */
function longitudesInOriginal(coords: readonly WorldCoordinate[], original: OriginalRing): number[] {
  const points = unwrapRingAnchored(coords, original.center);
  const cells = points.map((point) => toCell(point.lon));
  for (const [i, point] of points.entries()) {
    const group = original.byPoint.get(vertexCoordKey(point));
    if (group?.size !== 1) continue;
    const shift = group.keys().next().value! - cells[i]!;
    return cells.map((cell) => cell + shift);
  }
  return cells;
}

/** 削った土地を記録の形に組む。頂点は候補の先の組を優先し、輪の id は削る前の輪から引き継ぐ（B682）。 */
function shapeFromLand(
  land: Land,
  nextVertexId: () => VertexId,
  nextRingId: () => RingId,
  candidates: readonly (readonly Vertex[])[],
  prior: readonly PriorRing[],
  ends: ReadonlyMap<VertexId, OriginalRing> = new Map(),
): { readonly shape: ReturnType<typeof createShape>; readonly vertices: readonly Vertex[] } | undefined {
  if (land.kind === 'world' && ends.size === 0) {
    return buildLandShape(land, { nextVertexId, nextRingId }, candidates.flat(), prior);
  }
  const vertices: Vertex[] = [];
  const raws: RawRing[] = [];
  // 細い面で分かれた 2 つの片の切り口は、同じ目盛りに丸められることがある。先の輪で採番した頂点を後の輪も
  // 参照しないと、同じ座標に別の頂点が並び、残した面はその片方しか共有しない（分割・穴あけの片と同じ決まり。
  // `piece-vertices.ts`）。
  const table = new Map(buildWeldIndex(candidates).byKey);

  const buildRing = (coords: GeoMultiPolygon[number][number]): VertexId[] => {
    const vertexIds: VertexId[] = [];
    const aligned = new Map<OriginalRing, number[]>();
    const select = (candidate: Vertex, position: number): Vertex => {
      const original = ends.get(candidate.id);
      if (original === undefined) return candidate;
      const cells = aligned.get(original) ?? longitudesInOriginal(coords, original);
      aligned.set(original, cells);
      return original.byPoint.get(vertexCoordKey(candidate.coordinate))?.get(cells[position]!) ?? candidate;
    };
    // 既存の頂点データも、新しい頂点と一緒に入れる。`reshapeInOwnHistory` は、その写しの地物が参照する頂点だけを
    // 残すため、データのない id はエラーを出さずに欠落し、削る面の形を解決できなくなる（教訓 5.31 / FR-106(a)）。
    for (const v of weldRingVertices(coords, { byKey: table }, nextVertexId, ends.size === 0 ? undefined : select)) {
      vertices.push(v);
      vertexIds.push(v.id);
      const key = vertexCoordKey(v.coordinate);
      if (!table.has(key)) table.set(key, v);
    }
    return vertexIds;
  };

  if (land.kind === 'world') {
    const rings = nestWorldRings(land.shape, nextRingId, buildRing, prior);
    return rings === undefined || rings.length === 0 ? undefined : { shape: createShape(rings), vertices };
  }
  for (const poly of land.shape) {
    // poly[0] が外周、poly[1..] が穴。削った結果に穴ができることがあり、穴を落とすと、除いたはずの重なりが戻って解決が
    // 終わらない（FR-26 / 教訓 5.20）。
    const outer = poly[0];
    if (outer === undefined) continue;
    const outerIds = buildRing(outer);
    if (outerIds.length < 3) continue;
    raws.push({ id: nextRingId(), vertexIds: outerIds, coords: outer, isOuter: true });
    for (let h = 1; h < poly.length; h += 1) {
      const holeCoords = poly[h];
      if (holeCoords === undefined) continue;
      const holeIds = buildRing(holeCoords);
      if (holeIds.length < 3) continue;
      raws.push({ id: nextRingId(), vertexIds: holeIds, coords: holeCoords, isOuter: false });
    }
  }
  if (raws.length === 0) return undefined;
  // 輪の親は包含関係で決める。穴の中の飛び地は差分計算では独立した片になるため、片の順のまま組み
  // 立てると、最上位の領土が穴の中に重なる形で確定する（分け残しと同じ組み立て）。
  return { shape: createShape(nestRingsByContainment(keepRingIds(raws, prior))), vertices };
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
  const adjust = conflictFeatureAt(work, time, adjustFeatureId);
  const priority = conflictFeatureAt(work, time, priorityFeatureId);
  const raw = conflictFeatureAt(original, time, adjustFeatureId);
  if (adjust?.kind !== 'leaf' || priority?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  const priorityIds = new Set(referencedVertexIds(priority));
  const rawSeries = findHistoryIn(original.histories, shapeOwnerAt(original, adjustFeatureId, time))?.history.series;
  if (rawSeries === undefined) return undefined;
  const sourceAt = resolveAt(rawSeries, time, calendar);
  if (sourceAt.kind !== 'present') return undefined;
  const liveVertices = verticesAt(work, time);
  const adjustIds = new Set(referencedVertexIds(adjust));
  // 角も辺の途中の頂点も、後の年で新しい番号へ付け替わっていることがある（頂点を動かした
  // 確定処理）。番号そのもので参照すると、付け替えに追従した面同士でも「共有を失った」と
  // 判定できず、隙間が残る。同じ角の、その年の呼び名の組（書き置き）で照合する。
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
 * 削る面 `adjust` の `time` の形を、この解決に入る前の形 `raw` へ戻したルート（その年を削り直す材料）。同じ
 * 頂点が `work` のその年に別の座標であるなら、戻すと同じ年に座標が 2 つになるため `undefined` を返す。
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
    work.histories, shapeOwnerAt(work, adjust.id, time), time, withShapeOf(raw), bodies, calendar,
  );
  return histories === undefined ? undefined : { ...work, histories };
}

/**
 * B482: 前の年に削ってできた穴や切り口の頂点が、優先した面と一緒にこの年に動いた結果、削る面の領土リングの関係が
 * 新しく壊れている（穴が外周の外へ出るなど）ときだけ、削り直す入力として、この解決に入る前の形へ戻したルートを返す。
 * 優先した面は「もう重なっていない」と判定されるため、そのまま続けると壊れた形が記録に入る。壊れていない年は、
 * 追随して動いた形のままにする（所有者の裁定）。
 */
function sourceForBrokenRings(
  original: DomainRoot,
  work: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const adjust = conflictFeatureAt(work, time, adjustId);
  if (adjust?.kind !== 'leaf' || adjust.shape.rings.length < 2) return undefined;
  const raw = conflictFeatureAt(original, time, adjustId);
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
  const adjust = conflictFeatureAt(work, time, adjustId);
  const raw = conflictFeatureAt(original, time, adjustId);
  if (adjust?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  return withShapeBeforeTrim(work, adjust, raw, verticesAt(original, time), time);
}

/** 残す面どうしの共有辺があり得る面。引き算の途中でその境に入る角を保つために使う。 */
function sharedWithLaterFaces(priorities: readonly LeafFeature[]): ReadonlySet<FeatureId> {
  const shared = new Set<FeatureId>();
  if (priorities.length < 2) return shared;
  const seen = new Set<VertexId>();
  for (let i = priorities.length - 1; i >= 0; i -= 1) {
    const face = priorities[i]!;
    const ids = referencedVertexIds(face);
    if (ids.filter((id) => seen.has(id)).length >= 2) shared.add(face.id);
    for (const id of ids) seen.add(id);
  }
  return shared;
}

interface TrimYear {
  readonly time: TimePoint;
  /** 検出がこの年を切れ目に挙げた行。それ以外は、相手が存在して重なりが続くときだけ引く。 */
  readonly slices: Set<Resolution>;
  nextSlice: TimePoint | null;
  followed: boolean;
}

/** 同じ面を削る行を年ごとに束ねる。追従で初めて錨ができた年も、その年の順番で検査する。 */
function trimSchedule(
  state: DomainRoot,
  adjustId: FeatureId,
  plans: readonly { row: ResolutionRow; times: readonly TimePoint[]; stopAt: StopOf }[],
) {
  const byKey = new Map<number, TrimYear>();
  for (const { row, times, stopAt } of plans) {
    for (const { time, inside } of withAnchorsInside(state, adjustId, times, stopAt)) {
      const key = timeKeyOf(time);
      let year = byKey.get(key);
      if (!year) {
        year = { time, slices: new Set(), nextSlice: null, followed: false };
        byKey.set(key, year);
      }
      if (!inside) year.slices.add(row.resolution);
    }
  }
  const years = [...byKey.values()].sort((a, b) => compareTime(a.time, b.time, calendar));
  let upcoming: TimePoint | null = null;
  for (let i = years.length - 1; i >= 0; i -= 1) {
    const year = years[i]!;
    year.nextSlice = upcoming;
    if (year.slices.size > 0) upcoming = year.time;
  }
  const onFollow = (time: TimePoint): void => {
    const key = timeKeyOf(time);
    const known = byKey.get(key);
    if (known) {
      known.followed = true;
      return;
    }
    // 他の面に由来する頂点の移動は、検出の切れ目に無いことがある。今の年より新しい年だけが入る。
    let i = years.length;
    while (i > 0 && timeKeyOf(years[i - 1]!.time) > key) i -= 1;
    const year: TrimYear = { time, slices: new Set(), nextSlice: years[i - 1]?.nextSlice ?? null, followed: true };
    byKey.set(key, year);
    years.splice(i, 0, year);
  };
  return { years, onFollow };
}

/** 削る年ごとに区切る削り（{@link applyResolutionAt}）。削れなければ undefined を返す。 */
type TrimSteps = Generator<void, DomainRoot | undefined, void>;

/** 削りで戻さない頂点が無いこと（{@link applyResolutionAt} の B310）。 */
const NOTHING_WITHHELD: ReadonlySet<VertexId> = new Set();

/**
 * U06: 解決を 1 つ当てる。優先した面との重なりを削る面から引き、削った形をその年の歴史の錨に書いた状態を返す。集合演算が
 * できないか、削る面が末端地物として解決できなければ `undefined` を返し、呼び出し側が断る（教訓 5.22）。
 *
 * `steps` は同じ削りを、削る年ごとに区切る口。後の年に歴史の錨が多い面を削ると年の数だけ掛かるので、
 * 確定の手続きはこれで進め、途中で画面へ譲る。
 *
 * `rows` は同じ回に当てる全部の行（当てる順）。同じ地物を削る行が 2 つ以上あれば、残す側の地物を合わせて見て、
 * 年ごとに全部引いてから角の動きを反映する。全部覆われる年は存在を切る（B668）。渡さなければ 1 行ずつ見る。
 *
 * `followedRings` は、削った面の追従で壊れた輪の覚え（B626・B991）。呼び手が、確定する形の違反を読む。
 */
export function applyResolutionAt(
  access: DomainRootAccess,
  anchorTime: TimePoint,
  stopOf?: StopOf,
  followedRings: FollowedRingChecks = new FollowedRingChecks(calendar),
): ((state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => DomainRoot | undefined) & {
  readonly steps: (state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => TrimSteps;
  readonly joinedRingAt: JoinedRingAt;
} {
  // 別の年の切り口を辺へ入れると頂点列は作り直される。検算した輪は、地物と輪の番号で引き、年ごとに覚える。
  const joinedRings = new Map<string, Map<number, JoinedRing>>();
  const joinedOf = (id: FeatureId, ring: string) => joinedRings.get(stringTupleKey([id, ring]));
  const nextVertexId = access.nextVertexId;
  const nextRingId = access.nextRingId;
  const later = new LaterBodies(calendar);
  // 優先した面ごとの、この解決で採番した切り口の角（座標のキー → 頂点）。優先した面の輪は 1 つの点に 1 つの
  // 頂点しか参照できないため、別の地物や別の年を同じ点で削ったときも、同じ頂点を使う（B514）。
  const cutsOn = new Map<FeatureId, Map<string, Vertex>>();
  // まとめた行の計算は最初の行で済む。確定をやり直す回は別の配列になる。
  const handled = new WeakMap<readonly ResolutionRow[], Set<FeatureId>>();
  const trimAt = function* (
    state: DomainRoot,
    time: TimePoint,
    adjustId: FeatureId,
    priorities: readonly LeafFeature[],
    onFollow: ((at: TimePoint) => void) | undefined,
    /** 戻さない優先した面の頂点（下の B310 の注記）。 */
    withheld: ReadonlySet<VertexId> = NOTHING_WITHHELD,
    /** 戻して辺の途中に入り、後の年に別の座標を持つ頂点を、ここへ集める（下の B310 の注記）。 */
    sliding?: Set<VertexId>,
    /** 削りを止める年（重なりの期間の終わりと存続期間の編集の区間の終わりの早いほう）。無ければ null。 */
    stop: TimePoint | null = null,
    /** 重なりの検出が挙げた次の切れ目（どちらかの面の形が次に変わる年）。無ければ null。 */
    nextSlice: TimePoint | null = null,
  ): TrimSteps {
    if (nextVertexId === undefined || nextRingId === undefined) return undefined;
    const original = conflictFeatureAt(state, time, adjustId);
    const byId = new Map(existingFeaturesAt(state, time).map(f => [f.id, f]));
    if (original?.kind !== 'leaf' || priorities.length === 0) return state;
    const owner = shapeOwnerAt(state, adjustId, time);
    const directDomains = enclosingDirectDomains(byId, adjustId);
    const store = verticesOfAt(state, time, [original, ...priorities, ...directDomains]);
    let adjust: LeafFeature = original;
    let vertices = store;
    const restored: Vertex[] = [];
    let bordered = state;
    const sharedBorders = sharedWithLaterFaces(priorities);
    const pairs: { dragged: VertexId; target: VertexId }[] = [];
    const grouped = priorities.length < 8 ? undefined : yield* prepareGroupedLandCuts(
      landOfShape(original.shape, store), priorities.map((priority) => landOfShape(priority.shape, store)),
    );
    // 途中の輪には最後には残らない辺や角がある。同じ年の引き算が全部済んでから、まとめて追従させる。
    for (const priority of priorities) {
      yield;
      const adjustArea = landOfShape(adjust.shape, vertices);
      const priorityArea = landOfShape(priority.shape, store);
      if (adjustArea === undefined || priorityArea === undefined) return undefined;
      if (!landsMeet(adjustId, adjustArea, priority.id, priorityArea)) continue;
      // 面の全部の周で引き、引けたことを確かめ、集合演算が消した点を打ち直す（B108・B105。分け残しと同じ 1 本。§5.44）。
      // 引いた結果は 1 つの連続の枠にあるので、整列し直さない。全部覆われた年は、削る面がその年に居なくなる（所有者の裁定
      // B77）。
      //
      // 打ち直す点には、優先した面の頂点のうち、削る前の削る面の輪の上に無いものも足す（B282）。集合演算は一直線上の点を
      // 消すので、足さないと、優先した面の辺の途中の頂点が共有にならない。戻した点は下の溶接の (A) で共有頂点になる。輪の
      // 上にあるものは、外から触れているだけの点なので戻さない（頼まれていない共有ができる）。
      //
      // 戻した頂点が後の年に動くと、付いて行った削る面の輪が壊れることがある（B310: 一直線上の頂点が、後の年に同じ辺の上を
      // 角の外まで滑ると、辺が折り返す）。そのときは、戻して辺の途中に入った頂点のうち、後の年に別の座標を持つものを全部、
      // 戻さずに削り直す（その頂点は共有しない）。判定は、全部の年を削り終えてから、下の `resolveWith` の呼び手が行う。後の
      // 年でも重なっていれば、同じ解決がその年を削り直すので、途中の折り返しは残らない。溶接で置き換わった角の付け替え
      // （`snapWeldedCorners`）と、削った面の角を優先した面に入れる処理（`shareTrimmedCorners`）も、同じときに共有をやめる
      // （技術方針 §6.13）。存続期間の編集の確定は輪の検査を通らないので、ここで見る。
      yield;
      const { restorable, subtracted } = yield* subtractKept(adjust, adjustArea, vertices, priority, priorityArea, store, withheld, grouped);
      if (subtracted.kind === 'empty') {
        // 全域を失う年だけを切り落とす。止める年、次の錨の始まり、その錨の効く終わり、次の切れ目（優先した面の形が
        // 次に変わる年）のうち、最も早い年まで存在を消し、それより新しい記録は残す。次の切れ目で、面は切る前の形で
        // 戻り、同じ解決処理がその年の優先した面で削り直す。次の切れ目を入れないと、優先した面がより新しい年に
        // 縮んでも、削る面が戻らない（B661）。どの年にも存在しなくなれば、歴史ごと削除する。空になった上位領域は、
        // 存続期間の編集・削除と同じ後始末で扱う（下）。
        if (stop !== null && compareTime(time, stop, calendar) >= 0) return state;
        const run = ownRunAt(state, adjustId, time, stop);
        if (run === undefined) return undefined;
        const until = nextSlice !== null && compareTime(time, nextSlice, calendar) < 0 ? earlierStop(run.until, nextSlice) : run.until;
        return cutAdjustExistence(state, run.index, run.owner, [{ start: time, end: until }]);
      }
      if (subtracted.kind !== 'ok') return undefined;
      // HB3-10: 削った境界を、既にある頂点へ溶接する。候補は次の順に優先する。
      //   (A) 優先した面。削った境界の上の点は、優先した面の頂点そのものなので、同じ id を引いて共有頂点にする（FR-30 /
      //       FR-31）。別の id にすると、後でドラッグしたときに離れ、重なりが戻る。
      //   (B) 削る面自身。触っていない角の id を保つ。同じ面を何回も削るので、無いと、次の回が前の回の溶接と、前からの共有を
      //       消してしまう（FR-95）。
      //   (C) 削る面の上位領域の直轄領（近い順）。直轄領は下位領域の境界の頂点を id で引いているので（B192）、切り口の角が
      //       既に直轄領の頂点にあることがある。無いと、同じ座標に 2 つ目の id ができ、直轄領が付いて来なくなる（B198）。
      // 候補はこの 3 つだけにする。触れているだけの隣へ溶接すると、頼まれていない共有を作る。ただし、削る面が引いていた角 d が
      // (A) で相手の角 e に置き換わったら、d を引いていたほかの面情報も e へ付け替える（下の `snapWeldedCorners`）。
      //
      // 相手の頂点が後の年に動くか、別の頂点へ付け替えられるなら、削った面もその年から一緒に動く（所有者の裁定。吸着と同じ
      // `followCitedVerticesAt`）。溶接せずに別の id で同じ場所に置く形は採らない。後の年に隙間か重なりができる。一緒に動いた
      // 結果の重なりと自己交差は、ダイアログのやり直しと形の検査が見る（面積 0 になったリングだけは、下で落とす。B322）。
      //
      // ただし、削る面が同じ点に元から自分の角 d を引いていて、相手の角 e が後の年に d を残して動くなら、e に替えず d の
      // ままにする（{@link cornersPartingLater}）。
      const parting = cornersPartingLater(state, adjust, vertices, priority, store, time, later);
      const cuts = cutsOn.get(priority.id) ?? new Map<string, Vertex>();
      cutsOn.set(priority.id, cuts);
      const minted = new Set<VertexId>();
      const candidates = [
        referencedVertexBodies(priority, store).filter((v) => !parting.has(v.id)),
        referencedVertexBodies(adjust, vertices),
        ...directDomains.map((dd) => referencedVertexBodies(dd, store)),
        [...cuts.values()],
      ];
      const prior = priorRingsOf(adjust.shape, vertices.byId);
      yield;
      const mintCorner = () => {
        const id = nextVertexId();
        minted.add(id);
        return id;
      };
      const built = shapeFromLand(subtracted.land, mintCorner, nextRingId, candidates, prior, endsOf(adjust, vertices, prior));
      if (built === undefined) return undefined;
      // 保存して読み直した形の面積を確かめる。崩れた形を書くと偽の重なりが出て、やめるしかなくなる。
      if (!(yield* shapeKeepsLandSteps(built, subtracted.land))) return undefined;
      for (const v of built.vertices) if (minted.has(v.id)) cuts.set(vertexCoordKey(v.coordinate), v);
      yield;

      const result = withLeafShape(adjust, built.shape);
      // ここで相手から入った角が、次の引き算で別の角に揃うことがある。
      pairs.push(...weldedCorners(adjust, vertices, result, built.vertices, priority));
      adjust = result;
      vertices = createVertexStore(built.vertices);
      restored.push(...restorable);
      // 残す面どうしの共有辺にできた切り口は、次の引き算で削る面の輪から消えても両側で共有する。
      // 途中の形は辺を探すためだけに使い、追従させない。
      if (sharedBorders.has(priority.id)) {
        const interim = reshapeInOwnHistory(bordered.histories, owner, time, withShapeOf(adjust), built.vertices, calendar);
        if (interim === undefined) return undefined;
        bordered = yield* shareTrimmedCorners(bordered, { ...bordered, histories: interim }, adjustId, priority.id, time);
      }
    }
    if (adjust === original) return state;
    const trimmed = adjust;
    const bodies = referencedVertexBodies(trimmed, vertices);
    // 削る面自身の歴史の、その年の錨だけを書き換える（無ければ挿入する。より古い年の形は変えない。FR-55）。その年に
    // 面が存在しなければ断る。
    const histories = reshapeInOwnHistory(bordered.histories, owner, time, withShapeOf(trimmed), bodies, calendar);
    if (histories === undefined) return undefined;
    // 東西の端をつないだ片は、元の輪の切れ目を通らない。全部引いて土地を検算した並びを、追従による移動の比較元にする。
    const originals = new Map(original.shape.rings.map((ring) => [ring.id, ring]));
    for (const ring of trimmed.shape.rings) {
      if (ring.circlingSide !== undefined) continue;
      const joined = joinedOf(adjustId, ring.id) ?? new Map<number, JoinedRing>();
      const ids = ring.vertexIds;
      const run = { ids, coordinates: ids.map((id) => getVertex(vertices, id)!.coordinate) };
      if (!joined.has(timeKeyOf(time))) {
        const old = originals.get(ring.id);
        if (old === undefined || old.circlingSide !== undefined) continue;
        const before = { ids: old.vertexIds, coordinates: old.vertexIds.map((id) => getVertex(store, id)!.coordinate) };
        if (keepsLongitudeFrame(before, run)) continue;
      }
      joinedRings.set(stringTupleKey([adjustId, ring.id]), joined.set(timeKeyOf(time), { at: time, run }));
    }
    // 根の全部の欄を広げて残す（`uiSettings` を落とすと、読み込んだ配色が消える。FR-109/110）。
    const written: DomainRoot = { ...state, histories };
    const followed = followCitedVerticesAt(state, written, owner, time, calendar, later);
    followedRings.record(written, followed, trimmed, time);
    if (followed !== written) {
      if (sliding !== undefined) {
        for (const id of restoredMidEdgeMovingLater(state, time, trimmed, bodies, restored)) sliding.add(id);
      }
      if (onFollow) {
        const prior = new Set(findHistoryIn(written.histories, owner)?.history.series.entries);
        for (const entry of findHistoryIn(followed.histories, owner)?.history.series.entries ?? []) {
          if (!prior.has(entry) && compareTime(entry.start, time, calendar) > 0) onFollow(entry.start);
        }
      }
    }
    const snapped = snapWeldedCorners(state, followed, pairs, time, store, later);
    // 後追いと付け替えまで終わったら、この削りで新しく面積 0 になったリングを削除する（B322）。溶接した角が、より
    // 新しい年に同じリングの別の頂点の座標へ動くと、面積の無いリングになる。リングが無くなれば、上の「全域を失う年」
    // と同じに扱う（B77）。後追いで何も書き換えておらず、削った形にも面積 0 のリングが無ければ、調べるものは無い
    // （付け替えは `breaksTrimmedRings` が守る）。
    const builtBodies = new Map(bodies.map((v) => [v.id, v.coordinate]));
    if (followed === written && zeroAreaRingKeys(trimmed, (id) => builtBodies.get(id)).size === 0) return snapped;
    return dropNewlyZeroAreaRings(state, snapped, owner, time);
  };
  // 重なりが見つかった年に掛ける。後の年にだけ重なる相手は、押した年には居ない。削りは次の錨まで効くので、先に、削る面の
  // 系列を重なりの終わる年で割る（B153）。割らないと、もう重ならない年まで削れたままになる。終わる年は確定の検査が見つけた
  // 期間（`ConflictSpan.until`）で、`stopOf`（存続期間の編集の、新しく効くようになった区間の終わり）のほうが早ければ、
  // そちらで割る。
  //
  // 期間の途中に始まる削る面の錨も、まだ重なっていれば、同じ解決で全部削る。別の相手で先に削った解決が、戻しの錨を期間の
  // 途中に挿していることがある。切れ目の年だけを削ると、検出のやり直しのたびに 1 つずつしか進まず、相手が多いと、やり直しの
  // 上限を超えて編集ごと断る。
  const resolveWith = function* (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    withheld: ReadonlySet<VertexId>,
    sliding: Set<VertexId> | undefined,
    together: TrimmedTogether | undefined,
  ): TrimSteps {
    const adjustId = resolution.adjustFeatureId;
    const rows = together?.rows ?? [{ conflict, resolution }];
    const plans = rows.map((row) => {
      const stopAt: StopOf = (id, time) =>
        earlierStop(spanUntil(row.conflict.time, time), stopOf?.(id, time) ?? null);
      return { row, stopAt, times: row.conflict.slices ?? [anchorTime], corners: new Map<VertexId, MidEdgeCutCorner>() };
    });
    // 相手ごとに重なりが終わる年を先に区切る。戻りの錨も、まだ重なるほかの相手の削りに含める。
    let work = state;
    for (const { times, stopAt } of plans) work = splitAtStops(work, adjustId, times, stopAt);
    const { years, onFollow } = trimSchedule(work, adjustId, plans);
    const track = together ? onFollow : undefined;
    for (const { time, slices, nextSlice, followed } of years) {
      yield;
      const adjust = conflictFeatureAt(work, time, adjustId);
      if (adjust === undefined) continue;
      const partners = [];
      let stop: TimePoint | null = null;
      for (const { row, stopAt, corners } of plans) {
        const { resolution: choice, conflict: pair } = row;
        const slice = slices.has(choice);
        // ほかの相手の切れ目でも、この年まで重なりが続く相手は削り直しに含める。
        if (!slice && !holdsAt(pair.time, time)) continue;
        const end = stopAt(adjustId, time);
        if (!slice && end !== null && compareTime(time, end, calendar) >= 0) continue;
        const kept = conflictFeatureAt(work, time, choice.priorityFeatureId);
        if (kept?.kind !== 'leaf' || adjust.kind !== 'leaf') {
          if (slice) return undefined;
          continue;
        }
        stop = earlierStop(stop, end);
        partners.push({ kept, choice, corners, slice });
      }
      if (partners.length === 0 || adjust.kind !== 'leaf') continue;
      const priorities = partners.map(({ kept }) => kept);
      const unbroken = years.length > 1 ? sourceForBrokenRings(state, work, adjustId, time) : undefined;
      let source = unbroken ?? work;
      if (followed && source === work) {
        // 追従で相手の中へ入った年は、動いた角を残したまま重なりだけを切り取らない。
        const store = verticesOfAt(work, time, [adjust, ...priorities]);
        const area = landOfShape(adjust.shape, store);
        if (area && priorities.some((kept) => {
          const land = landOfShape(kept.shape, store);
          return land && landsMeet(adjustId, area, kept.id, land);
        })) source = sourceBeforeTrim(state, work, adjustId, time) ?? work;
      }
      const beforeGap = source;
      for (const { choice, corners, slice } of partners) {
        if (source !== work) break;
        if (slice) source = sourceForGapRetrim(state, work, choice, time, corners) ?? work;
      }
      if (together !== undefined) {
        const covered = yield* coveredThroughRun(source, together, adjustId, time, stop, withheld);
        // 全部覆われた後の戻り方は、組ごとの削りに従う（B666）。
        if (covered === 'temporary') return undefined;
        if (covered) {
          const cut = cutAdjustExistence(source, covered.index, covered.owner, [{ start: time, end: covered.until }]);
          if (cut !== undefined) {
            work = yield* settleCoveredBorders(source, cut, together, adjustId, covered.years);
            continue;
          }
        }
      }
      let next = yield* trimAt(source, time, adjustId, priorities, track, withheld, sliding, stop, nextSlice);
      if (source !== beforeGap && (next === undefined || next === source)) {
        source = work;
        next = yield* trimAt(work, time, adjustId, priorities, track, withheld, sliding, stop, nextSlice);
      }
      if (next === undefined) return undefined;
      // この削りに追従した、より新しい年の輪が壊れたら、すぐにその年をこの解決に入る前の形へ戻す（B626・B991）。長い
      // 辺は反対回りに読まれるので、残したまま進むと、その年の削りも、合わせて全部覆われるかの判定（B668）も、違う
      // 土地を読むことになる。戻した年は、残した面と重なるなら、この後の年として削る。戻せない年は、確定時の
      // チェックで断る。
      const restoredYears: TimePoint[] = [];
      for (const at of followedRings.yearsOf(adjustId)) {
        const restored = sourceBeforeTrim(state, next, adjustId, at);
        if (restored === undefined) continue;
        followedRings.forget(adjustId, at);
        restoredYears.push(at);
        next = restored;
      }
      // 削った面の角が優先した面の辺の途中に乗ったら、優先した面にも同じ頂点を入れて共有頂点にする（B198）。
      // 年ごとに入れるので、同じ解決で後の錨を削るときは、優先した面に入った頂点へ溶接する。
      if (next === work) continue;
      yield;
      // 削りの切り口が、削る前に隣と共有していた辺の途中にできたら、その隣にも同じ頂点を入れる（B448・B440）。
      const keptIds = new Set(priorities.map((f) => f.id));
      const newCorners = newCornersOf(source, next, adjustId, time);
      let bordered = yield* shareCutBorderCorners(
        source, next, adjustId, keptIds, time, newCorners,
      );
      // 隣には、戻した年の境にも切り口の頂点が入る。戻した形にも同じ頂点を入れて、境の共有を保つ。
      for (const at of restoredYears) {
        const heldByNeighbours = new Set(featuresAt(bordered, at).flatMap((f) =>
          f.kind === 'leaf' && f.id !== adjustId && !keptIds.has(f.id) ? referencedVertexIds(f) : []));
        const shared = new Set(newCorners.map((v) => v.id).filter((id) => heldByNeighbours.has(id)));
        if (shared.size > 0) bordered = yield* insertCornersIntoEdgesOf(bordered, adjustId, shared, at);
      }
      yield;
      for (const { kept, corners: cutCorners } of partners) {
        const shared = yield* shareTrimmedCorners(source, bordered, adjustId, kept.id, time);
        if (shared !== bordered) {
          const beforePriority = conflictFeatureAt(bordered, time, kept.id);
          const afterPriority = conflictFeatureAt(shared, time, kept.id);
          const beforeAdjust = conflictFeatureAt(source, time, adjustId);
          const afterAdjust = conflictFeatureAt(shared, time, adjustId);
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
        // 削った面が参照しなくなった頂点が、直轄領だけに一直線上の頂点として残るなら、直轄領からも削除する（B324 の
        // C-2）。
        bordered = dropReleasedDirectDomainVertices(work, shared, adjustId, kept.id, time, calendar);
      }
      work = bordered;
    }
    return work;
  };
  // B310 の判定（`trimAt` の注記）。輪が壊れていて、より新しい年に滑る戻した頂点があれば、それを戻さずに削り直した
  // 結果を返す（その頂点は、どの年でも共有しない）。削り直しても別の理由で輪が壊れるときも、削り直したほうを返す。
  // 戻すと、その壊れに折り返しが重なって記録に入る（存続期間の編集の確定は輪の形を検査しない。B322）。削り
  // 直せないときだけ、元の結果を返す。
  const steps = function* (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    rows?: readonly ResolutionRow[],
  ): TrimSteps {
    const id = resolution.adjustFeatureId;
    if (rows && handled.get(rows)?.has(id)) return state;
    const group = rows && trimmedTogether(rows, id, anchorTime);
    const apply = function* (together?: TrimmedTogether): TrimSteps {
      const sliding = new Set<VertexId>();
      const work = yield* resolveWith(state, conflict, resolution, NOTHING_WITHHELD, sliding, together);
      if (work === undefined || sliding.size === 0 || !breaksTrimmedRings(state, work)) return work;
      return (yield* resolveWith(state, conflict, resolution, sliding, undefined, together)) ?? work;
    };
    if (rows && group && group.rows[0]!.resolution === resolution) {
      const result = yield* apply(group);
      if (result !== undefined) {
        handled.set(rows, (handled.get(rows) ?? new Set()).add(id));
        return result;
      }
    }
    return yield* apply();
  };
  const joinedRingAt: JoinedRingAt = (id, at, ring) => {
    let latest: JoinedRing | undefined;
    for (const joined of joinedOf(id, ring)?.values() ?? []) {
      if (compareTime(joined.at, at, calendar) > 0) continue;
      if (latest === undefined || compareTime(joined.at, latest.at, calendar) > 0) latest = joined;
    }
    return latest === undefined ? undefined : { run: latest.run, carried: compareTime(latest.at, at, calendar) !== 0 };
  };
  return Object.assign(
    (state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) =>
      finishProcessSteps(steps(state, conflict, resolution, rows)),
    { steps, joinedRingAt },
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
): { readonly index: number; readonly owner: FeatureId; readonly until: TimePoint | null } | undefined {
  const owner = shapeOwnerAt(state, adjustId, time);
  const found = findHistoryIn(state.histories, owner);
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
  return { index: found.index, owner, until: bounds[0] ?? null };
}

/**
 * 同じ回に、同じ地物を削る側に選んだ行のまとまり（B668）。残す側の地物を合わせると削る地物が全部覆われる年を、
 * 一部ずつ削らずに見分けるのに使う。
 */
interface TrimmedTogether {
  /** その地物を削る行。 */
  readonly rows: readonly ResolutionRow[];
  /** どれかの行の重なりが変わる年（検出の切れ目と、重なりの期間の始まり・終わり）。古い順。 */
  readonly changes: readonly TimePoint[];
}

/**
 * 回の行 `rows` のうち、地物 `adjustId` を削る行のまとまり。次のときは合わせて見ない（undefined。1 行ずつ削る）。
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
    rows: own,
    changes: sorted.map(([, time]) => time),
  };
}

/**
 * 削る面 `adjust` から残す面 `kept` を引く。確定の削り（{@link applyResolutionAt}）と、合わせて全部覆われるかの判定
 * （{@link coveredTogetherAt}）で共通して使う処理（開発ガイド §5.44）。打ち直す点の決め方は確定の削りの注記（B282・
 * B310）。`restorable` は、打ち直す候補にした残す面の頂点。
 */
function* subtractKept(
  adjust: LeafFeature,
  adjustArea: Land,
  adjustStore: VertexStore,
  kept: LeafFeature,
  keptArea: Land,
  keptStore: VertexStore,
  withheld: ReadonlySet<VertexId>,
  grouped?: GroupedLandCuts,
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
    if (cut.kind !== 'ok') return { restorable, subtracted: cut };
    const land: Land = { kind: 'planar', shape: cut.shape, area: cut.area };
    // 普通の輪の東西の端が重なる記録だけ、差を球の上でつなぐ。切り口が消えて一周の輪ができたら、
    // 平面で引いた土地と一致することを確かめてその輪を使う。一周しない片は元の輪の東西を保つ。
    if (ringRevisitsCoordinate(adjustArea.shape)) {
      const joined = yield* normalizedWorldAreaSteps(worldAreaOfPlanar(cut.shape));
      if (joined.ok && joined.area.some(({ outer }) => outer.kind === WORLD_RING_KIND.Circling)) {
        const world: Land = { kind: 'world', shape: joined.area };
        if (sameLand(land, world)) return { restorable, subtracted: { kind: 'ok', land: world } };
      }
    }
    return { restorable, subtracted: { kind: 'ok', land } };
  }
  // 一周の輪が関わる計算は、両方の面の一直線上の頂点を全部戻す。戻さないと決めた点と、外から触れているだけの点を除く。
  const cut = grouped?.next(adjustArea, keptArea) ?? (yield* subtractLandSteps(adjustArea, keptArea, []));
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

/**
 * 年 `time` に、削る面が、同じ回にその面を削る行（`together`）の残す側の面を合わせると全部覆われるか（B668）。
 *
 * 判定は、確定の削りと同じ引き算（{@link subtractKept}）を、始める面を替えて記録へ書かずに続けて行う。
 * 古い年の削りで座標を丸めた角が残す側の境に入っていると、
 * 引く順番によって、目盛りの幅ほどの細い残りが出ることがある。どれか 1 つの始め方で全部覆われれば、覆われると答える。判定だけが「全部覆われる」と言って土地が消えないよう、
 * 確定の削りが断る・後始末が要る形（引き算が計算できない、読み直すと面積が変わる、面積 0 の輪ができる、相手がその年に
 * 1 枚の面でない）は、覆われないと答えて通常の削りへ任せる。その年に重なりが続いていない行（{@link holdsAt}）と、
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
): Generator<void, boolean, void> {
  const adjust = conflictFeatureAt(state, time, adjustId);
  if (adjust?.kind !== 'leaf') return false;
  const vertices = verticesOfAt(state, time, [
    adjust, ...together.rows.flatMap(({ resolution }) => conflictFeatureAt(state, time, resolution.priorityFeatureId) ?? []),
  ]);
  const area = landOfShape(adjust.shape, vertices);
  if (area === undefined) return false;
  const meets = (rest: Land, id: FeatureId, kept: Land): boolean => landsMeet(adjustId, rest, id, kept);
  const present: { readonly feature: LeafFeature; readonly area: Land }[] = [];
  for (const { conflict, resolution } of together.rows) {
    if (!holdsAt(conflict.time, time)) continue;
    const kept = conflictFeatureAt(state, time, resolution.priorityFeatureId);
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
    const grouped = start === 0 ? yield* prepareGroupedLandCuts(area, others.map((kept) => kept.area)) : undefined;
    let remaining = total(others.map((kept) => kept.deg2));
    for (let i = 0; i < others.length; i += 1) {
      if (proof?.surelyLeft(rest.area, remaining) === true) return 'left';
      yield;
      const kept = others[(start + i) % others.length]!;
      remaining -= kept.deg2;
      if (!meets(rest.area, kept.feature.id, kept.area)) continue;
      const { subtracted } = yield* subtractKept(rest.feature, rest.area, rest.store, kept.feature, kept.area, vertices, withheld, grouped);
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
  readonly owner: FeatureId;
  /** 削る面の歴史の番号。 */
  readonly index: number;
  /** 区間の終わり。無ければ null。 */
  readonly until: TimePoint | null;
  /** 判定した年（区間の最初の年と、途中で残す側の面が変わる年）。古い順。 */
  readonly years: readonly TimePoint[];
}

/**
 * 年 `time` から、削る面のその年の歴史の錨の区間（{@link ownRunAt}）の終わりまで、削る面が、残す側の面を合わせると
 * 全部覆われ続けるか（B668）。覆われ続けるなら、存在を切る区間を返す。途中で覆われなくなるなら temporary。
 *
 * 区間の途中で、残す側の面が変わる年にも、その年の形で判定する。その年は、どれかの行の重なりが変わる年
 * （{@link TrimmedTogether.changes}）と、残す側の面の今の記録で形が変わる年（{@link shapeChangesOf}）。検出は削る前の
 * 記録で切れ目を決めるので、先に当てた行の削りで、残す側の面がより新しい年に頂点の動きに付いて行くようになった年は
 * 前者に入らない（B679）。**途中で覆われなくなる区間は、最初の年も合わせて見ない**: 1 行ずつ削ると、削る面は先に
 * 削られた形でその年に戻り、行の並ぶ順番によっては戻らない（`docs/現状.md` の B666）。合わせて存在を切ると、切る前の
 * 形で戻ることになり、土地の結果が今と変わる。区間の終わりまで覆われ続けるなら、1 行ずつ削っても、どの順番でも
 * 区間の全部で存在しなくなるので、土地の結果は同じになる。
 *
 */
function* coveredThroughRun(
  state: DomainRoot,
  together: TrimmedTogether,
  adjustId: FeatureId,
  time: TimePoint,
  stop: TimePoint | null,
  withheld: ReadonlySet<VertexId>,
): Generator<void, CoveredRun | false | 'temporary', void> {
  if (stop !== null && compareTime(time, stop, calendar) >= 0) return false;
  const run = ownRunAt(state, adjustId, time, stop);
  if (run === undefined) return false;
  const from = timeKeyOf(time);
  const until = run.until === null ? Infinity : timeKeyOf(run.until);
  const first = yield* coveredTogetherAt(state, together, adjustId, time, withheld);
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
  for (const [, at] of later) {
    yield;
    if ((yield* coveredTogetherAt(state, together, adjustId, at, withheld)) !== true) {
      return 'temporary';
    }
  }
  return { ...run, years: [time, ...later.map(([, at]) => at)] };
}

/** {@link shapeChangesOf} の覚え。歴史は書き換えるたびに別の物になる。 */
const shapeChangesCache = new WeakMap<FeatureHistory, readonly TimePoint[]>();

/** 歴史の持ち主について、記録の形が変わる年（現れる年・存在しなくなる年も入る。名前だけが変わる年は入らない）。 */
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
 * 残す側の面を合わせて全部覆う面の存在を切った後の、境の後始末（B681）。`before` は切る前、`cut` は切った後のルート。
 * 1 行ずつの削りで行ごとに相手の辺に対して行う 2 つの後始末を、合わせて覆った全部の面と判定した年 `years` の全部に
 * 対して行う。具体的には、切った面と境を共有していた隣へ残す側の面の頂点を入れる処理（{@link shareCutBorderCorners}）
 * と、切った面が参照しなくなった頂点が直轄領だけに残る場合に直轄領からも削除する処理
 * （{@link dropReleasedDirectDomainVertices}）。今の行の相手だけで行うと、ほかの面の辺の途中に頂点が残り、残る辺が
 * 行の並ぶ順番で変わってしまう。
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
      const kept = conflictFeatureAt(work, time, id);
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
 * `candidates` のうち、`feature` の輪の頂点とも、辺の途中とも重ならないもの（B282。削りで戻す点を絞る）。同じ点かは、溶接と
 * 同じ量子化の鍵で見る。2 目盛り以内の点を候補に足すのは、U06 の丸める前の交点で優先した面の境と確かめられるときだけ。
 * 丸めた輪から拾う幅は広げない（B311）。頂点の多い面でも遅くならないよう、辺を緯度 1 度ごとの帯に分けて見る。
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
 * 触っていない後の年の形が変わる（所有者の裁定「触っていない錨に影響を与えては行けません」）。溶接の候補から e を外すと、
 * 全部が d のままで、互いの共有も切れない。付け替えだけを止めると、削る面は e、隣は d を引き、後の年に離れるか重なる。
 *
 * `time` から動く年の手前までだけ e にして、動く年から d に戻す形は採らない: d を使う面情報ごとに動く年の歴史の錨が増え、
 * 前の年に e へ吸着した地物が d と e のどちらに付いて行くのかを、書き置きから読めなくなる。
 */
function cornersPartingLater(
  state: DomainRoot,
  adjust: LeafFeature,
  adjustStore: VertexStore,
  priority: LeafFeature,
  store: VertexStore,
  time: TimePoint,
  later: LaterBodies,
): ReadonlySet<VertexId> {
  const own = new Map(referencedVertexBodies(adjust, adjustStore).map((v) => [vertexCoordKey(v.coordinate), v.id]));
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
 * 削りの溶接で、削る面が引いていた角 d が、同じ座標にある優先した面の頂点 e に置き換わった組（d → e）を返す。
 *
 * 組にするのは、e の角が d の角の続きであるものだけ: 輪の隣の頂点の少なくとも 1 つが、削る前の d の辺の上にある。同じ点かは、
 * `vertexCoordKey` と同じく日付変更線をまたいで読む（`samePointAcrossSeam`。削る面が経度 180、相手が -180 の形がある。開発
 * ガイド §5.107）。d の輪が削りで丸ごと消え、e の角が別の輪の続きなら組にしない（2 つの輪が 1 点で接し、その点を別々の id で
 * 持つ形）。当てはまる d が 2 つ以上あるときも組にしない。
 *
 * 削る前から e だった角の続きも組にしない。これは角の両側の辺ごとに見る。面情報全体で「前から e を引いていたか」を見ると、点で
 * 接する飛び地の輪が e を引いているだけで、d を使うほかの面情報が付け替わらない。d が、同じダイアログで前の相手を削ったときに入った
 * 頂点でも、同じに扱う。
 *
 * 置き換わる先は、削る面が別の番号で同じ点に持っていた頂点のこともある。日付変更線の両側に 1 つずつ頂点を持つ帯は、
 * 削った後に両側の片がつながると、片方の頂点だけが残る。残らなかったほうを共有していた面も付け替える（B665）。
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
  const own = new Set(referencedVertexIds(adjust));
  // 削る前の角を座標の鍵で引けるようにする。削った形から消えた角は d の候補で、残った角は、e が前から e だったかを見る。
  const cornersByKey = new Map<string, CornerBefore[]>();
  for (const ring of adjust.shape.rings) {
    const ids = ring.vertexIds;
    ids.forEach((id, j) => {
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
      if (!partner.has(target) && !own.has(target)) return;
      const body = bodyOf.get(target);
      if (body === undefined) return;
      const corners = cornersByKey.get(vertexCoordKey(body.coordinate));
      if (corners === undefined) return;
      const neighbours = [ids[(i - 1 + ids.length) % ids.length]!, ids[(i + 1) % ids.length]!]
        .map((n) => bodyOf.get(n))
        .filter((n): n is Vertex => n !== undefined);
      // 前から e だった角の続きの辺は除き、残った辺が続いている d を探す。
      const before = corners.filter((c) => c.id === target);
      const joined = neighbours.filter((n) => !before.some((c) => continues(c, n)));
      const matched = new Set(corners.filter((c) => !now.has(c.id) && joined.some((n) => continues(c, n))).map((c) => c.id));
      if (matched.size === 1) out.set([...matched][0]!, target);
    });
  }
  return [...out].map(([dragged, target]) => ({ dragged, target }));
}

/**
 * 削る面が、区間 `lost` の間、全域を失って存在しなくなる形にする（B77）。その区間の存在を切り、どの年にも
 * 存在しなくなれば歴史ごと削除し、空になった上位領域の後始末まで行う。引いた結果が空の年（`trimAt`）と、面積 0 の
 * リングを削除してリングが無くなった年（{@link dropNewlyZeroAreaRings}）で使う。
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
  // 空になった上位領域の後始末も行う。唯一の下位領域が全域を失うと、下位領域の無い錨が残り、どの年にも存在しない
  // 国になる。計画は、存続期間の編集と同様に、切る前の記録に当てる。
  const plans = planIntervalEmptiedParents(state.histories, adjustId, lost, calendar);
  let histories: readonly FeatureHistory[] = state.histories.map((h, i) =>
    i === index ? { featureId: adjustId, series } : h);
  histories = withoutOwnerlessHistory(histories, adjustId);
  histories = cutEmptiedParents(histories, plans, calendar);
  // 上位領域の記録がここで切れると、上位領域が終わったより新しい年に最上位の地物として存在していた直轄領が、
  // 存在しないと読まれる。確定の後始末（`settleVacatedAggregates`）はそれを通常の面として書くので、ここで先に書く。
  // 後にすると、この後にその直轄領を削る行が何も削らず、書き戻された面が、残すと選んだ面と重なったまま確定する
  // （B1041）。
  const cutIds = new Set([adjustId, ...plans.map((plan) => plan.featureId)]);
  if (histories.some((h) => directDomainParentsIn(h.series, h.featureId).some((id) => cutIds.has(id)))) {
    histories = keepReleasedDirectDomains(state.histories, histories, calendar);
  }
  // 上位領域がどの年からも消えたら、それを指すより古い年の記録の所属を外す。外さないと、壊れた参照（dangling-parent）
  // が残り、保存できない（B191）。
  histories = scrubReferencesToVanished(state.histories, histories, calendar);
  return { ...state, histories };
}

/**
 * 面積 0 のリング（符号付き面積がちょうど 0 で、同じ座標を繰り返す）の、リング id → 座標の並びのキー。キーは、削る
 * 前のリングと比べるため、開始点と向きに依存しない形に揃える。面積は量子化の格子の整数で計算し、細い三角形を 0 と
 * 誤判定しないようにする。同じ座標を繰り返さないリングは含めない（8 の字型は符号付き面積が打ち消し合っても両側に
 * 土地がある）。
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
    // 経度の継ぎ目をまたぐリングでも面積を計算できるよう、前の頂点からの差を 1 周の範囲に収めて
    // 加算する。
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
 * 後追いと付け替えの後で、この削りによって新しく面積 0 になったリングだけを削除する（B322）。対象は、削る面の `time`
 * から先に始まる歴史の錨だけ。削る前からあった面積 0 のリングは削除しない（B323）。削除するリングの配下にある穴・飛び
 * 地も削除する。リングが残ればその歴史の錨の形だけを書き換え、無くなれば、その歴史の錨の区間を
 * {@link cutAdjustExistence} で切る。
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
    const beforeFeature = conflictFeatureAt(before, entry.start, adjustId);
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
 * 削りの溶接で置き換わった角の組（{@link weldedCorners}）ごとに、d を e へ吸着したのと同じに、d を使う全部の面情報を e に
 * 付け替える（所有者の答え）。「頂点」の道具と同じ `applyWeldSnap` を使う（開発ガイド §5.44）。後ろの錨へ持ち込み、e の後の
 * 年の動きに追わせ、吸着の記録を残す。`before` は削る前の根（e の後の年の動きを取る）。
 *
 * 付け替えた結果、どこかの錨で領土リングが新しく壊れるなら、その組は付け替えず d のまま残す。存続期間の編集の確定は輪の
 * 検査を通らないので、ここで見る。e が後の年に d を残して動く組も付け替えない（B642）。ふつうは溶接の前に外れるが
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
 * 面の土地の形・外接矩形と、仮の差し引き結果のキャッシュ（B454）。重なりが多いと、`shareTrimmedCorners` が
 * 解決ごとにすべての面を計算し直す。地物の記録と頂点データが前と同じ参照なら、キャッシュした形を
 * 使う。頂点データの参照が 1 つでも変われば計算し直すため、結果は変わらない。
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
 * `after` が、`before` の緯線か経線に沿う辺の途中に、その線上にちょうど位置する頂点を入れただけの形なら、追加した
 * 頂点を返す。斜めの辺に入れた頂点は目盛りへ丸めた分だけ辺を曲げるので、1 つでもあれば undefined。180 度以上の辺と
 * 経度 180 度をまたぐ辺も、連続した経度への変換が変わりうるため undefined。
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
 * 削りでできた共通の境の途中の角を、優先した面と共有する（B198 のウ・エ）。候補は 2 通りある。
 * - 削る前からあった角: 隣の頂点まで優先した面の辺に沿い、その区間が削る前の面の内側だったもの。前から触れていただけの角や
 *   境は入れない。
 * - この削りで新しくできた角: 優先した面の辺の途中に乗り、隣の頂点が同じ辺の上にあるもの。後の年の錨は、前の年の削りを引き
 *   継いだ形から削るので、区間の中点が元の輪の上に乗り、1 つ目の見方では外れる。
 *
 * 同じ辺に揃う角は、まとめて試してから領土リングを検査し、だめなら 1 つずつ試す（1 つずつでは両方落ちる形がある）。
 *
 * 歴史の錨は増やさず、その辺を引き、頂点が辺の途中に乗る全部の年の錨に入れる。頂点がほかの年に別の座標を持つなら、その年と
 * 重なる錨には入れない（B198 のイ）。入れると領土リングどうしが重なる・穴が外へはみ出す・輪が自分と交わる・長さ 0 の辺が
 * できる形は、T 字のまま残す（切り口は目盛りへ丸めるので、優先した面の辺からわずかに外へ出ることがある。検査は
 * `breaksTrimmedRings`）。
 */
function* shareTrimmedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
): Generator<void, DomainRoot, void> {
  const old = conflictFeatureAt(before, time, adjustId);
  const initial = conflictFeatureAt(trimmed, time, adjustId);
  const other = conflictFeatureAt(trimmed, time, priorityId);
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
  // 先に元の輪（変更の無い辺）の上の中点を帯の索引で除外する。優先した面の輪を全ての元の角で
  // 走査しない。丸めで元の輪からわずかに外れた点も新しい境界の根拠にしない。穴も飛び地も含む元の面の
  // 内側だけを見る。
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
  // 試すのは、平面の多角形で表せる面どうしだけ。一周の輪を持つ面が含まれる組は、試さずに角を共有する。角を入れると、
  // 別の面から優先した面を引く計算ができなくなる形では、その角の共有を見送る。輪に異常は無いため`breaksTrimmedRings`
  // では検出できないが、続く別の面の削りが拒否されて、確定全体が失敗する。相手は、その年に優先した面と実際に
  // 重なっている面だけに絞る（B454）。外接矩形が重なるだけの面まで試すと、実データでは処理時間の大半を使う。
  // 触れているだけの面や、後のやり直しで重なる面では共有の結果が変わりうるが、処理速度を優先した。角を入れても土地は
  // 変わらないので、重なっているかどうかと、入れる前の試行結果は、候補の間で使い回す。
  let others: {id:FeatureId;shape:GeoMultiPolygon;box:ShapeBox}[]|undefined;
  // 優先した面と重なっているかは、最初の形で調べて面ごとに記録する（B454）。調べるのは、角を入れる辺の近くにある
  // 面だけにする。形が変わるのは、その辺の近くだけである。
  let firstPriorityShape: GeoMultiPolygon|undefined;
  const overlapsPriority=new Map<FeatureId,boolean>();
  const breaksDifference=(before:DomainRoot,after:DomainRoot,edge:{startVertexId:VertexId;endVertexId:VertexId}):boolean=>{
    const shapeOf=(root:DomainRoot,id:FeatureId)=>{
      const feature=conflictFeatureAt(root,time,id);
      return feature?.kind==='leaf'?shapeAndBoxOf(feature,verticesOfAt(root,time,[feature])):undefined;
    };
    const priorityBeforeEntry=shapeOf(before,priorityId);
    const priorityAfterEntry=shapeOf(after,priorityId);
    const priorityBefore=priorityBeforeEntry?.shape;
    const priorityAfter=priorityAfterEntry?.shape;
    // 重なりは、角を入れる前の優先した面で調べる。入れた後の面では、共通部分を計算できない組が「重なり無し」になり、守る
    // べき面が試行から外れる。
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
    // 削る面自身は試さない。角を入れる前の優先した面で調べるので、削った後の面も「重なっている」に含まれうる。その
    // 試行が失敗すると、角の共有を見送って重なりが残り、確定全体が失敗する。
    const near=others.filter(other=>other.id!==adjustId&&boxesMeet(other.box,box));
    const overlaps=(other:{id:FeatureId;shape:GeoMultiPolygon}):boolean=>{
      let known=overlapsPriority.get(other.id);
      if(known===undefined){
        known=detectTerminalOverlaps([{id:priorityId,shape:firstPriorityShape!},{id:other.id,shape:other.shape}]).length>0;
        overlapsPriority.set(other.id,known);
      }
      return known;
    };
    // 緯線か経線に沿う辺の途中に、相手の範囲の外で頂点を入れても、相手との引き算の結果は変わらない。辺に沿う線と
    // 相手の辺の交点は、線をどこで分割したかによらない。そのような面は試さない（B454）。
    const inserts=axisInserts(priorityBefore,priorityAfter);
    for(const other of near){
      if(inserts!==undefined&&insertsOutside(inserts,other.box))continue;
      // 前に試した相手は、前の削りで重なっていた面なので、今回も試すことになる見込みが高い。重なりを調べる前に
      // 試し、引ければ終える。見送るのは「引けなくなり、かつ重なっている」ときだけなので、調べる順序は結果を
      // 変えない。
      if(subtractTrialCache.has(other.shape)&&subtractTrialOk(other.shape,priorityAfter))continue;
      // 優先した面と実際に重なっていない面は試さない（B454）。重なっている第三の面との
      // 試行（材料Fの保護）は残る。
      if(!overlaps(other))continue;
      // 試すのは「ほかの面から優先した面を引く」向きだけにする。逆向きは、この解決では使わない。逆向きが
      // 計算できないだけで共有を見送ると、辺を共有する 2 面と新しい三角形の間で、重なりの解決が繰り返し発生して
      // 確定しない。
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
      const now = work === trimmed ? other : conflictFeatureAt(work, time, priorityId);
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
  // 最後の州を切ると直轄領が国の形になる。辺を持つ記録の番号で挿入前後を比べる。
  const owner = shapeOwnerAt(root, targetId, time);
  const targetAt = (state: DomainRoot) => existingFeaturesAt(state, time).find(f => f.id === owner);
  for (;;) {
    const target = targetAt(work);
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
        const inserted = targetAt(proposed);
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
  const old = conflictFeatureAt(before, time, adjustId);
  const now = conflictFeatureAt(trimmed, time, adjustId);
  if (old?.kind !== 'leaf' || now?.kind !== 'leaf') return [];
  const oldIds = new Set(referencedVertexIds(old));
  return referencedVertexBodies(now, verticesOfAt(trimmed, time, [now])).filter((v) => !oldIds.has(v.id));
}

/**
 * 切り口が、削る前の削る面の辺 a–b の途中にできたとき、同じ辺を引くほかの面情報（境を共有していた隣）にも、同じ頂点を入れて
 * 共有頂点にする（B448・B440。分割の FR-95 と同じ決まり）。入れないと、削った面の新しい角が隣の辺の途中に乗ったまま残る。
 * 同じ解決で隣も同じ相手に削ると、目盛り 1 つ違う頂点が別に求まり、動かしていない面どうしの細い重なりを聞き直す（開発
 * ガイド §5.94）。
 *
 * 対象は `corners` のうち、削る前の辺 a–b の途中に乗るもの。1 行ずつの削りは、新しくできた頂点（{@link newCornersOf}）を、
 * 合わせて全部覆う面の存在を切ったときは、残した面の頂点を渡す（{@link settleCoveredBorders}）。`keptIds` は優先した面。隣が
 * 辺 a–b を引いていないか、優先した面だけが引くときは、何もしない（優先した面へ入れるのは {@link shareTrimmedCorners}）。
 *
 * {@link shareTrimmedCorners} より先に呼ぶ。あちらは、優先した面と重なるほかの面の削りが計算できなくなる形を見送る（B198 の
 * エ）。隣が先に同じ頂点を持っていれば、見送りに当たらない。後に呼ぶと、見送られた角が隣にも入らず、隣を削るときに交点が
 * 目盛り 1 つ違う所へ求まる。
 *
 * 入れ方は {@link insertCornersIntoEdgesOf}。歴史の錨は増やさず、その辺を引き、頂点が辺の途中に乗る全部の年の錨に入れる。
 * ほかの年に別の座標を持つ頂点は、その年と重なる錨には入らず、T 字のまま残る（B198 のイ）。その年に居る隣が無ければ何も
 * しないので、削った形が続く年の途中から現れる隣との境にも、T 字が残る。
 */
function* shareCutBorderCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  keptIds: ReadonlySet<FeatureId>,
  time: TimePoint,
  corners: readonly Vertex[],
): Generator<void, DomainRoot, void> {
  const old = conflictFeatureAt(before, time, adjustId);
  if (old?.kind !== 'leaf' || corners.length === 0) return trimmed;
  // 削る前の辺ごとに、その途中に乗る切り口を集める。頂点の多い面で遅くならないよう、切り口の緯度の範囲と重ならない
  // 辺は先に除外する（緯度は周をまたがない）。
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
 * 削った形 `trimmed`（頂点の本体は `bodies`）の辺の途中に、戻す点 `restore` から入った頂点（B282）のうち、`time` より
 * 新しい年に別の座標を持つもの（B310）。角に入った頂点は、溶接で共有するものなので数えない。輪の検査は重いので、
 * これが空でないときだけ行う。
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
 * 削りの書き込み（`before` から `after`）で、どこかの歴史の錨の面情報の領土リングが、新しく自己交差する・長さ 0 の
 * 辺を持つ・領土リングの検査に違反するようになったかを判定する（B310）。{@link snapWeldedCorners} もこれを使う。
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
 * までの間に始まる、削る面の系列の歴史の錨の年（`inside`）。同じ年は 1 度だけ含める。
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
  // 切れ目も歴史の錨も年の数だけある（より新しい年に歴史の錨が多い面）ので、歴史の錨の年は歴史ごとに
  // 1 度だけ数値に変換する。
  const startKeys = new Map<FeatureHistory, readonly number[]>();
  for (const time of times) {
    const found = findHistoryIn(state.histories, shapeOwnerAt(state, adjustId, time));
    if (found === undefined) continue;
    const stop = stopAt(adjustId, time);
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

/**
 * `time` を含む重なりの期間の終わり（その年からは重ならない）。終わらない検出や、期間が指定されていない
 * 検出なら null。
 */
function spanUntil(conflictTime: Conflict['time'], time: TimePoint): TimePoint | null {
  return spanAt(conflictTime, time)?.until ?? null;
}

/**
 * 重なりが `time` に続いているか。その年だけを調べた検出は終わりが指定されていないため、その年から先もすべて
 * 続いているとみなす。
 */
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
 * `adjustId` を `times` の年に削る前に、削りを止める年（`stopOf`）で、削る面の系列の歴史の錨を分ける
 * （{@link splitSeriesAt}。開発ガイド §5.89）。削りは次の歴史の錨まで効くので、分ければ、止める年から先は削る前の
 * 形のまま残る。挿入するのは作業中の状態の歴史の錨のコピーなので、同じ面を別の組で先に削っていれば、その削りは残る。
 * 止める年が無い・既にその年に歴史の錨がある・その年に存在しないなら分けない。
 */
function splitAtStops(state: DomainRoot, adjustId: FeatureId, times: readonly TimePoint[], stopOf: StopOf): DomainRoot {
  let work = state;
  for (const time of times) {
    const found = findHistoryIn(work.histories, shapeOwnerAt(work, adjustId, time));
    if (found === undefined) continue;
    const end = stopOf(adjustId, time);
    if (end === null) continue;
    const split = splitSeriesAt(found.history.series, found.history.featureId, end, calendar);
    if (split === found.history.series) continue;
    const history: FeatureHistory = { featureId: found.history.featureId, series: split };
    work = { ...work, histories: work.histories.map((h, i) => (i === found.index ? history : h)) };
  }
  return work;
}
