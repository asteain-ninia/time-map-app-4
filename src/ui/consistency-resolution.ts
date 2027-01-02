// 重なりの解決の書き戻し。優先した面の形を削る面から引き、頂点の共有をそろえて、削る面の歴史の錨に
// 書く。`consistency-binding.ts` が提案ごとに結び付ける。

import { effectiveEnd, resolveAt, withEntrySnapshot } from '../domain/anchor-series';
import { finishProcessSteps, type Conflict, type Resolution, type ResolutionRow } from '../domain/consistency/index';
import { asRingId, asVertexId, stringTupleKey, type FeatureId, type RingId, type VertexId } from '../domain/ids';
import { keepsLongitudeFrame, type VertexRun } from '../domain/geo/long-edge';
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
import { keepReleasedDirectDomains } from '../domain/affiliation/vacated-aggregates';
import { removeFullyEmptiedParents } from '../domain/editing/parent-settle';
import { splitTimeOf } from '../domain/hierarchy/existence';
import { withoutOwnerlessHistory } from '../domain/editing/ownerless-history';
import { scrubReferencesToVanished } from '../domain/affiliation/vanished-references';
import { sameRecordedShape } from '../domain/shape-record';
import { existingFeatureByIdAt, existingFeaturesAt, vertexBodiesAt, verticesAt, verticesOfAt } from './live-lookup';
import { detectTerminalOverlaps, worldTerminal, type TerminalShape } from '../domain/spatial/index';
import {
  alignMultiPolygon, anchorLonToRef, LONGITUDE_PERIOD, referenceLonForMultiPolygon, samePointAcrossSeam,
} from '../domain/geo/seam';
import { createCoordinate, type WorldCoordinate } from '../domain/coordinate';
import { gridInteriorParameter } from '../domain/geo/grid-edge';
import { openDisc } from '../domain/geometry/open-disc';
import { QUANTIZE_SCALE, toCell } from '../domain/geometry/quantize';
import {
  locatePointInMultiPolygon, POINT_LOCATION, quantizeCoordinate, SEGMENT_RELATION, segmentsIntersect,
} from '../domain/geometry/index';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { buildLandShape, enclosingDirectDomains } from '../domain/promotion/direct-domain';
import { priorRingsOf } from '../domain/promotion/ring-identity';
import { directDomainParentsIn } from '../domain/promotion/direct-domain-follow';
import { dropReleasedDirectDomainVertices } from '../domain/promotion/direct-domain-released';
import { lazyMint } from '../domain/project-ids';
import { midEdgeIndexOnRing } from '../domain/promotion/mid-edge-contact';
import {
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
import { withoutPassingPoints, joinedWorldAreaSteps } from '../domain/world-ring/world-land';
import { prepareGroupedLandCuts, type GroupedLandCuts } from '../domain/world-ring/grouped-subtraction';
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
import { endsOf, vertexCoordKey } from '../domain/vertex-weld';
import { liesMidEdge } from '../domain/knife/split-geometry';
import { compare as compareTime, normalize as normalizeTime } from '../domain/time/normalized';
import type { TimePoint } from '../domain/time/time-point';
import { FollowedRingChecks } from './followed-ring-checks';
import { ringShapeViolationsIntroduced, type JoinedRingAt } from './ring-hierarchy-gate';
import { vertexNamesOver } from '../domain/snap-mark';
import { type DomainRoot, type DomainRootAccess, calendar } from './consistency-context';

/** 削って土地を検算した輪の並びと、その年。 */
interface JoinedRing {
  readonly at: TimePoint;
  readonly run: VertexRun<VertexId>;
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
 * 前の切り口と共有した角が、後の優先した面の変形で共有できなくなったときに、削り直しに使う元
 * データ。その年に重ならないという理由で止めると、同じ削りで空いた隙間が残る。この解決の前の形から
 * 引き直した形が、いまの形を完全に含むときだけ返す。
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
  const adjust = existingFeatureByIdAt(work, time, adjustFeatureId);
  const priority = existingFeatureByIdAt(work, time, priorityFeatureId);
  const raw = existingFeatureByIdAt(original, time, adjustFeatureId);
  if (adjust?.kind !== 'leaf' || priority?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  const priorityIds = new Set(referencedVertexIds(priority));
  const rawSeries = findHistoryIn(original.histories, adjustFeatureId)?.history.series;
  if (rawSeries === undefined) return undefined;
  const sourceAt = resolveAt(rawSeries, time, calendar);
  if (sourceAt.kind !== 'present') return undefined;
  const liveVertices = verticesAt(work, time);
  const adjustIds = new Set(referencedVertexIds(adjust));
  // 角も辺の途中の頂点も、より新しい年では新しい番号に付け替わっていることがある。番号で比べると
  // 「共有を失った」と見分けられず隙間が残るので、同じ角の、その年の番号で照らし合わせる。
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
 * 記録の形だけを `from` の形に替える。読み取った地物ではなく記録に適用するので、解散の年の直轄領を
 * 削っても記録は直轄領のまま残る。
 */
function withShapeOf(from: LeafFeature): (own: Feature) => Feature {
  return (own) => (own.kind === 'leaf' ? withLeafShape(own, from.shape) : own);
}

/**
 * 削る面 `adjust` の `time` の形を、この解決の前の形 `raw` へ戻したルート（その年を削り直す元
 * データ）。同じ頂点がその年に別の座標にあるなら、座標が 2 つになるため `undefined` を返す。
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
    work.histories, adjust.id, time, withShapeOf(raw), bodies, calendar, 'overlapTrimmed',
  );
  return histories === undefined ? undefined : { ...work, histories };
}

/**
 * より古い年の削りでできた頂点が、優先した面と一緒にこの年に動いて、削る面の輪の関係を新しく壊した
 * （穴が外周の外へ出るなど）ときだけ、解決の前の形へ戻したルートを返す。優先した面とは「もう
 * 重なっていない」と判定されるので、そのまま続けると壊れた形が記録に入る。
 */
function sourceForBrokenRings(
  original: DomainRoot,
  work: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const adjust = existingFeatureByIdAt(work, time, adjustId);
  if (adjust?.kind !== 'leaf' || adjust.shape.rings.length < 2) return undefined;
  const raw = existingFeatureByIdAt(original, time, adjustId);
  if (raw?.kind !== 'leaf' || raw === adjust) return undefined;
  const rawVertices = verticesAt(original, time);
  if (validateRingHierarchy(adjust.shape, verticesAt(work, time)).valid) return undefined;
  if (!validateRingHierarchy(raw.shape, rawVertices).valid) return undefined;
  return withShapeBeforeTrim(work, adjust, raw, rawVertices, time);
}

/**
 * 削る面を、`time` の年だけ競合解決前の形へ戻したルート。その年に存在しないか、戻せなければ
 * undefined。
 */
function sourceBeforeTrim(
  original: DomainRoot,
  work: DomainRoot,
  adjustId: FeatureId,
  time: TimePoint,
): DomainRoot | undefined {
  const adjust = existingFeatureByIdAt(work, time, adjustId);
  const raw = existingFeatureByIdAt(original, time, adjustId);
  if (adjust?.kind !== 'leaf' || raw?.kind !== 'leaf') return undefined;
  return withShapeBeforeTrim(work, adjust, raw, verticesAt(original, time), time);
}

/** 残す面どうしの共有辺があり得る面。面の差し引きの途中で、その境界に入る角を保つために使う。 */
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
  /** 重なりの検出がこの年を区切りに挙げた行。それ以外は、相手が存在して重なりが続くときだけ引く。 */
  readonly slices: Set<Resolution>;
  nextSlice: TimePoint | null;
  followed: boolean;
}

/** 同じ面を削る行を年ごとにまとめる。追従で初めて歴史の錨ができた年も、その年の順番で検査する。 */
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

/** 年ごとに区切る削り（{@link applyResolutionAt}）。削れなければ undefined を返す。 */
type TrimSteps = Generator<void, DomainRoot | undefined, void>;

/** 戻さない頂点が無いこと。 */
const NOTHING_WITHHELD: ReadonlySet<VertexId> = new Set();

/**
 * 解決を 1 つ当てる。削る面から優先した面を引き、その年の歴史の錨に書いた根を返す。
 * 集合演算ができないか、削る面が末端地物でなければ `undefined`。
 *
 * - `steps`: 同じ削りを年ごとに区切って進め、途中で画面へ処理を譲る。
 * - `rows`: 同じ回に当てる全部の行（当てる順）。同じ地物を削る行が 2 つ以上あれば、
 *   残す側を合わせて見て、全部覆われる年は存在を切る。渡さなければ 1 行ずつ見る。
 * - `followedRings`: 削った面の追従で壊れた輪の記録。呼び出し側が、確定する形の違反を調べるのに
 *   使う。
 */
export function applyResolutionAt(
  access: DomainRootAccess,
  anchorTime: TimePoint,
  stopOf?: StopOf,
  followedRings: FollowedRingChecks = new FollowedRingChecks(calendar),
  withheldByFace?: Map<FeatureId, Set<VertexId>>,
): ((state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => DomainRoot | undefined) & {
  readonly steps: (state: DomainRoot, conflict: Conflict, resolution: Resolution, rows?: readonly ResolutionRow[]) => TrimSteps;
  readonly joinedRingAt: JoinedRingAt;
} {
  // ほかの年の切り口を辺へ入れると頂点の並びが変わるので、確認済みの輪を、地物と輪の番号ごとに
  // 年単位で保持する。
  const joinedRings = new Map<string, Map<number, JoinedRing>>();
  const joinedOf = (id: FeatureId, ring: string) => joinedRings.get(stringTupleKey([id, ring]));
  /** 重なりを 1 つも削っていない根。 */
  let untrimmed: DomainRoot | undefined;
  const nextVertexId = access.nextVertexId;
  const nextRingId = access.nextRingId;
  const later = new LaterBodies(calendar);
  // 優先した面ごとの、この解決で作った切り口の角（座標のキー → 頂点）。優先した面の輪は 1 つの点で
  // 1 つの頂点しか参照できないので、別の地物や年を同じ点で削るときも同じ頂点を使う。
  const cutsOn = new Map<FeatureId, Map<string, Vertex>>();
  // まとめた行の計算は最初の行で済む。確定をやり直す回は別の配列になる。
  const handled = new WeakMap<readonly ResolutionRow[], Set<FeatureId>>();
  const trimAt = function* (
    state: DomainRoot,
    time: TimePoint,
    adjustId: FeatureId,
    priorities: readonly LeafFeature[],
    onFollow: ((at: TimePoint) => void) | undefined,
    /** 戻さない頂点（下の {@link applyResolutionAt} の打ち直しの説明）。 */
    withheld: ReadonlySet<VertexId> = NOTHING_WITHHELD,
    /** 戻して辺の途中に入り、より新しい年に別の座標を持つ頂点を、ここへ集める。 */
    sliding?: Set<VertexId>,
    /**
     * 削りを止める年（重なりの期間の終わりと、存続期間の編集の区間の終わりの早いほう）。無ければ
     * null。
     */
    stop: TimePoint | null = null,
    /** 重なりの検出が挙げた次の区切り（どちらかの面の形が次に変わる年）。無ければ null。 */
    nextSlice: TimePoint | null = null,
  ): Generator<void, DomainRoot | { readonly interior: DomainRoot } | undefined, void> {
    if (nextVertexId === undefined || nextRingId === undefined) return undefined;
    const byId = new Map(existingFeaturesAt(state, time).map((f) => [f.id, f]));
    const original = byId.get(adjustId);
    if (original?.kind !== 'leaf' || priorities.length === 0) return state;
    const directDomains = enclosingDirectDomains(byId, adjustId);
    const store = verticesOfAt(state, time, [original, ...priorities, ...directDomains]);
    let adjust: LeafFeature = original;
    let vertices = store;
    const restored: Vertex[] = [];
    let bordered = state;
    const sharedBorders = sharedWithLaterFaces(priorities);
    const pairs: { dragged: VertexId; target: VertexId }[] = [];
    const subject = priorities.length < 8 ? undefined : landOfShape(original.shape, store);
    const clips = subject?.kind === 'world' ? priorities.map((priority) => landOfShape(priority.shape, store)) : [];
    const grouped = clips.length ? yield* prepareGroupedLandCuts(subject, clips) : undefined;
    const batch = grouped && subject && withheld.size === 0
      ? yield* buildInteriorHoles(grouped, subject, clips, original, priorities, store, { nextRingId, nextVertexId })
      : undefined;
    if (batch) {
      adjust = withLeafShape(original, batch.shape);
      vertices = createVertexStore(batch.vertices);
      for (const priority of priorities) restored.push(...referencedVertexBodies(priority, store));
    }
    // 途中の輪には最後に残らない辺や角があるので、同じ年の引き算が全部済んでからまとめて
    // 追従させる。
    for (const priority of batch ? [] : priorities) {
      yield;
      const adjustArea = landOfShape(adjust.shape, vertices);
      const priorityArea = landOfShape(priority.shape, store);
      if (adjustArea === undefined || priorityArea === undefined) return undefined;
      if (!landsMeet(adjustId, adjustArea, priority.id, priorityArea)) continue;
      // 面を引き、引けたことを確かめ、集合演算が消した一直線上の頂点を打ち直す。全部覆われた年は、
      // 削る面がその年に存在しなくなる。
      //
      // 打ち直す点には、優先した面の頂点のうち、削る前の輪の上に無いものも足す。足さないと、
      // 優先した面の辺の途中の頂点が共有にならない。輪の上にあるものは外から触れているだけなので、
      // 足さない（頼まれていない共有ができる）。
      //
      // 打ち直した頂点がより新しい年に動くと、付いて行った輪が壊れることがある（一直線上の頂点が
      // 角の外まで滑ると、辺が折り返す）。そのときは、より新しい年に別の座標を持つ頂点を全部、
      // 戻さずに削り直す。判定は全部の年を削り終えてから、下の `resolveWith` の呼び出し側が行う。
      // 存続期間の編集の確定は輪の検査を通らないので、ここで見る。
      yield;
      const { restorable, subtracted } = yield* subtractKept(adjust, adjustArea, vertices, priority, priorityArea, store, withheld, grouped);
      if (subtracted.kind === 'empty') {
        // 全部覆われる年だけ、存在しない期間にする。削りを止める年・次の錨の始まり・その錨の
        // 終わり・優先した面の形が次に変わる年のうち、最も早い年まで切る。形が変わる年を
        // 含めないと、優先した面がより新しい年に縮んでも削る面が戻らない。どの年にも
        // 存在しなくなれば、歴史ごと削除する。
        if (stop !== null && compareTime(time, stop, calendar) >= 0) return state;
        const run = ownRunAt(state, adjustId, time, stop);
        if (run === undefined) return undefined;
        const until = nextSlice !== null && compareTime(time, nextSlice, calendar) < 0 ? earlierStop(run.until, nextSlice) : run.until;
        return cutAdjustExistence(untrimmed ?? state, state, run.index, adjustId, [{ start: time, end: until }]);
      }
      if (subtracted.kind !== 'ok') return undefined;
      // 削った境界を、既にある頂点へ溶接する。候補は次の順に優先する。
      //   (A) 優先した面。同じ ID を引いて共有頂点にする。別の ID にすると、後でドラッグしたときに
      // 離れて重なりが戻る。
      //   (B) 削る面自身。触っていない角の ID を保つ。無いと、次の回の削りが前の回の共有を消す。
      //   (C) 削る面の上位領域の直轄領（近い順）。無いと、同じ座標に 2 つ目の ID ができ、
      // 直轄領が付いて来なくなる。これ以外の、触れているだけの隣へは溶接しない（頼まれていない
      // 共有ができる）。ただし、(A) で角 d が相手の角 e に置き換わったら、d を引いていたほかの面も
      // e へ付け替える（`snapWeldedCorners`）。
      //
      // 相手の頂点がより新しい年に動けば、削った面も一緒に動く。溶接せず別の ID で同じ場所に
      // 置くと、より新しい年に隙間か重なりができる。ただし、e だけがより新しい年に
      // d を残して動くなら、d のままにする（{@link cornersPartingLater}）。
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
      const ends = endsOf(adjust.shape, vertices.byId);
      const built = buildLandShape(subtracted.land, { nextVertexId: mintCorner, nextRingId }, candidates.flat(), prior, ends);
      if (built === undefined) return undefined;
      // 保存して読み直した形の面積を確かめる。崩れた形を書くと、偽の重なりが出て確定できなくなる。
      if (!(yield* shapeKeepsLandSteps(built, subtracted.land))) return undefined;
      for (const v of built.vertices) if (minted.has(v.id)) cuts.set(vertexCoordKey(v.coordinate), v);
      yield;

      const result = withLeafShape(adjust, built.shape);
      // ここで相手から入った角が、次の引き算で別の角に揃うことがある。
      pairs.push(...weldedCorners(adjust, vertices, result, built.vertices, priority));
      adjust = result;
      vertices = createVertexStore(built.vertices);
      restored.push(...restorable);
      // 残す面どうしの共有辺にできた切り口は、次の引き算で削る面の輪から消えても、両側で共有する。
      // 途中の形は辺を探すためだけに使い、追従させない。
      if (sharedBorders.has(priority.id)) {
        const interim = reshapeInOwnHistory(bordered.histories, adjustId, time, withShapeOf(adjust), built.vertices, calendar, 'overlapTrimmed');
        if (interim === undefined) return undefined;
        bordered = yield* shareTrimmedCorners(bordered, { ...bordered, histories: interim }, adjustId, priority.id, time);
      }
    }
    if (adjust === original) return state;
    const trimmed = adjust;
    const bodies = referencedVertexBodies(trimmed, vertices);
    // 削る面自身の歴史の、その年の錨だけを書き換える（無ければ挿入する）。より古い年の形は
    // 変えない。その年に面が存在しなければ却下する。
    const histories = reshapeInOwnHistory(bordered.histories, adjustId, time, withShapeOf(trimmed), bodies, calendar, 'overlapTrimmed');
    if (histories === undefined) return undefined;
    // 東西の端をつないだ断片は、元の輪の切れ目を通らない。全部差し引いて確かめた並びを、追従による
    // 移動の比較元にする。途中で一周の輪や 2 つの輪になってからつながることもあるので、直前の
    // 形ではなく、どの重なりも削っていない形と比べる。
    const start = untrimmed ?? state;
    const raw = existingFeatureByIdAt(start, time, adjustId);
    const originals = new Map(raw?.kind === 'leaf' ? raw.shape.rings.map((ring) => [ring.id, ring]) : []);
    const rawStore = verticesOfAt(start, time, raw === undefined ? [] : [raw]);
    for (const ring of trimmed.shape.rings) {
      if (ring.circlingSide !== undefined) continue;
      const joined = joinedOf(adjustId, ring.id) ?? new Map<number, JoinedRing>();
      const ids = ring.vertexIds;
      const run = { ids, coordinates: ids.map((id) => getVertex(vertices, id)!.coordinate) };
      if (!joined.has(timeKeyOf(time))) {
        const old = originals.get(ring.id);
        if (old === undefined || old.circlingSide !== undefined) continue;
        const before = { ids: old.vertexIds, coordinates: old.vertexIds.map((id) => getVertex(rawStore, id)!.coordinate) };
        if (keepsLongitudeFrame(before, run)) continue;
      }
      joinedRings.set(stringTupleKey([adjustId, ring.id]), joined.set(timeKeyOf(time), { at: time, run }));
    }
    // 根の全部の欄を残す。`uiSettings` を落とすと、読み込んだ配色が消える。
    const written: DomainRoot = { ...state, histories };
    const followed = followCitedVerticesAt(state, written, adjustId, time, calendar, later);
    followedRings.record(written, followed, trimmed, time);
    if (followed !== written) {
      if (sliding !== undefined) {
        for (const id of restoredMidEdgeMovingLater(state, time, trimmed, bodies, restored)) sliding.add(id);
      }
      if (onFollow) {
        const prior = new Set(findHistoryIn(written.histories, adjustId)?.history.series.entries);
        for (const entry of findHistoryIn(followed.histories, adjustId)?.history.series.entries ?? []) {
          if (!prior.has(entry) && compareTime(entry.start, time, calendar) > 0) onFollow(entry.start);
        }
      }
    }
    const snapped = snapWeldedCorners(state, followed, pairs, time, store, later);
    // 追従と付け替えの後で、この削りで新しく面積 0 になった輪を消す。溶接した角が、より新しい年に
    // 同じ輪の別の頂点の座標へ動くとできる。追従で何も書き換えておらず、削った形にも面積 0 の輪が
    // 無ければ、調べなくてよい（付け替えについては `breaksTrimmedRings` が防ぐ）。
    const builtBodies = new Map(bodies.map((v) => [v.id, v.coordinate]));
    if (followed === written && zeroAreaRingKeys(trimmed, (id) => builtBodies.get(id)).size === 0) {
      return batch && snapped === written ? { interior: written } : snapped;
    }
    return dropNewlyZeroAreaRings(untrimmed ?? state, state, snapped, adjustId, time);
  };
  // 重なりが見つかった年ごとに削る。削りは次の錨まで効くので、先に、重なりの終わる
  // 年（`stopOf` のほうが早ければそちら）で削る面の系列を分ける。分けないと、もう重ならない年まで
  // 削れる。
  //
  // 期間の途中に始まる削る面の錨も、まだ重なっていれば全部削る。切れ目の年だけを削ると、
  // 重なりの調べ直しのたびに 1 つずつしか進まず、相手が多いとやり直しの上限を超えて編集ごと
  // 断られる。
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
      const stopAt: StopOf = (id, time) => {
        const stop = earlierStop(spanUntil(row.conflict.time, time), stopOf?.(id, time) ?? null);
        return stop === null ? null : splitTimeOf(state.histories, adjustId, stop, calendar);
      };
      return { row, stopAt, times: row.conflict.slices ?? [anchorTime], corners: new Map<VertexId, MidEdgeCutCorner>() };
    });
    // 相手ごとに重なりが終わる年を先に区切る。戻りの錨も、まだ重なるほかの相手の削りに含める。
    let work = state;
    for (const { times, stopAt } of plans) work = splitAtStops(work, adjustId, times, stopAt);
    const { years, onFollow } = trimSchedule(work, adjustId, plans);
    const track = together ? onFollow : undefined;
    for (const { time, slices, nextSlice, followed } of years) {
      yield;
      const adjust = existingFeatureByIdAt(work, time, adjustId);
      if (adjust === undefined) continue;
      const partners = [];
      let stop: TimePoint | null = null;
      for (const { row, stopAt, corners } of plans) {
        const { resolution: choice, conflict: pair } = row;
        const slice = slices.has(choice);
        // ほかの相手の区切りでも、この年まで重なりが続く相手は削り直しに含める。
        if (!slice && !holdsAt(pair.time, time)) continue;
        const end = stopAt(adjustId, time);
        if (!slice && end !== null && compareTime(time, end, calendar) >= 0) continue;
        const kept = existingFeatureByIdAt(work, time, choice.priorityFeatureId);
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
        // 全部覆われた後の戻り方は、組ごとの削りに従う。
        if (covered === 'temporary') return undefined;
        if (covered) {
          const cut = cutAdjustExistence(untrimmed ?? source, source, covered.index, adjustId, [{ start: time, end: covered.until }]);
          if (cut !== undefined) {
            work = yield* settleCoveredBorders(source, cut, together, adjustId, covered.years);
            continue;
          }
        }
      }
      let result = yield* trimAt(source, time, adjustId, priorities, track, withheld, sliding, stop, nextSlice);
      if (source !== beforeGap && (result === undefined || result === source)) {
        source = work;
        result = yield* trimAt(work, time, adjustId, priorities, track, withheld, sliding, stop, nextSlice);
      }
      if (result === undefined) return undefined;
      let next = 'interior' in result ? result.interior : result;
      // この削りに追従した、より新しい年の輪が壊れたら、すぐにその年を解決前の形へ戻す。長い辺は
      // 反対回りに読まれるため、残したまま進むと、その年の削りも覆われるかの判定も別の土地を読み
      // 取ることになる。戻した年は、残した面と重なるならこの後で削る。戻せない年は、確定の検査で
      // 却下する。
      const restoredYears: TimePoint[] = [];
      for (const at of followedRings.yearsOf(adjustId)) {
        const restored = sourceBeforeTrim(state, next, adjustId, at);
        if (restored === undefined) continue;
        followedRings.forget(adjustId, at);
        restoredYears.push(at);
        next = restored;
      }
      // 削った面の角が優先した面の辺の途中に乗ったら、優先した面にも同じ頂点を入れて共有する。
      // 年ごとに入れるので、より新しい錨を削るときは、その頂点へ溶接する。
      if (next === work) continue;
      // 離れた穴だけが増えたので、隣の辺の切り口も直轄領だけに残る頂点もない。
      if ('interior' in result && source === work && restoredYears.length === 0) {
        work = next;
        continue;
      }
      yield;
      // 削りの切り口が、削る前に隣と共有していた辺の途中にできたら、その隣にも同じ頂点を入れる。
      const keptIds = new Set(priorities.map((f) => f.id));
      const newCorners = newCornersOf(source, next, adjustId, time);
      let bordered = yield* shareCutBorderCorners(
        source, next, adjustId, keptIds, time, newCorners,
      );
      // 隣には、戻した年の境にも切り口の頂点が入る。戻した形にも同じ頂点を入れて、境の共有を保つ。
      for (const at of restoredYears) {
        const heldByNeighbours = new Set(existingFeaturesAt(bordered, at).flatMap((f) =>
          f.kind === 'leaf' && f.id !== adjustId && !keptIds.has(f.id) ? referencedVertexIds(f) : []));
        const shared = new Set(newCorners.map((v) => v.id).filter((id) => heldByNeighbours.has(id)));
        if (shared.size > 0) bordered = yield* insertCornersIntoEdgesOf(bordered, adjustId, shared, at);
      }
      yield;
      for (const { kept, corners: cutCorners } of partners) {
        yield;
        const shared = yield* shareTrimmedCorners(source, bordered, adjustId, kept.id, time);
        if (shared !== bordered) {
          const beforePriority = existingFeatureByIdAt(bordered, time, kept.id);
          const afterPriority = existingFeatureByIdAt(shared, time, kept.id);
          const beforeAdjust = existingFeatureByIdAt(source, time, adjustId);
          const afterAdjust = existingFeatureByIdAt(shared, time, adjustId);
          if (beforePriority?.kind === 'leaf' && afterPriority?.kind === 'leaf' && beforeAdjust?.kind === 'leaf' && afterAdjust?.kind === 'leaf') {
            const beforePriorityIds = new Set(referencedVertexIds(beforePriority));
            const beforeAdjustIds = new Set(referencedVertexIds(beforeAdjust));
            const afterPriorityIds = new Set(referencedVertexIds(afterPriority));
            const store = verticesOfAt(shared, time, [afterAdjust]);
            // 前から優先した面にあった一直線上の点を、削った面にも戻したときに限る。元から曲がった
            // 角の追従では、所有者が選んだ記録を保つ。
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
        // 削った面が参照しなくなった頂点が、直轄領だけに一直線上の頂点として残るなら、直轄領からも
        // 消す。
        bordered = dropReleasedDirectDomainVertices(work, shared, adjustId, kept.id, time, calendar);
      }
      work = bordered;
    }
    return work;
  };
  // 輪が壊れていて、より新しい年に滑る打ち直した頂点があれば、それを戻さずに削り直した結果を返す。
  // 削り直しても別の理由で壊れるときも、削り直したほうを返す（戻すと、折り返しも重なって記録に
  // 入る）。削り直せないときだけ、元の結果を返す。
  const steps = function* (
    state: DomainRoot,
    conflict: Conflict,
    resolution: Resolution,
    rows?: readonly ResolutionRow[],
  ): TrimSteps {
    const id = resolution.adjustFeatureId;
    if (rows && handled.get(rows)?.has(id)) return state;
    untrimmed ??= state;
    const group = rows && trimmedTogether(rows, id, anchorTime);
    const apply = function* (together?: TrimmedTogether): TrimSteps {
      const sliding = new Set<VertexId>();
      const work = yield* resolveWith(state, conflict, resolution, NOTHING_WITHHELD, sliding, together);
      if (work === undefined || sliding.size === 0 || !breaksTrimmedRings(state, work)) return work;
      const retried = yield* resolveWith(state, conflict, resolution, sliding, undefined, together);
      // 削り直しで外した頂点は、確定の直前に境をつなぐときにも戻さない。
      if (retried !== undefined && withheldByFace !== undefined) {
        const skipped = withheldByFace.get(id) ?? new Set<VertexId>();
        for (const vertex of sliding) skipped.add(vertex);
        withheldByFace.set(id, skipped);
      }
      return retried ?? work;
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
 * `time` の時点で有効な、削る面自身の歴史の錨の区間。`until` は区間の終わり（`stop`・次の錨の
 * 始まり・その錨の終わりのうち最も早い年。無ければ null）。その年に自身の錨が無ければ undefined。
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

/** 同じ回に、同じ地物を削る行のまとまり。残す側を合わせると全部覆われる年を見分けるのに使う。 */
interface TrimmedTogether {
  /** その地物を削る行。 */
  readonly rows: readonly ResolutionRow[];
  /** どれかの行の重なりが変わる年（検出の切れ目と、重なりの期間の始まり・終わり）。古い順。 */
  readonly changes: readonly TimePoint[];
}

/**
 * `rows` のうち、地物 `adjustId` を削る行のまとまり。次のときは undefined（1 行ずつ削る）。
 *
 * - その地物を削る行が 1 つだけ。
 * - 残す側のどれかが、同じ回に、その地物を削らない別の地物に削られる。途中で残す側が縮むので、
 *   1 行ずつ削った結果と違う土地になることがある。
 * - その地物を残す側に選んだ行が、その地物を削る行の間にある。その行の相手は、途中まで削られた
 *   形で削られる。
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

/** 外周と穴が互いに離れ、元の頂点を全部使うときは、途中で付け替える角も切り口もない。 */
function* buildInteriorHoles(
  grouped: GroupedLandCuts, subject: Land, clips: readonly (Land | undefined)[],
  original: LeafFeature, priorities: readonly LeafFeature[], store: VertexStore, ids: Parameters<typeof buildLandShape>[1],
): Generator<void, ReturnType<typeof buildLandShape>, void> {
  let land = subject;
  for (const clip of clips) {
    yield;
    const cut = clip && grouped.next(land, clip);
    if (!cut) return undefined;
    land = cut.land;
  }
  const candidates = [original, ...priorities].flatMap((f) => referencedVertexBodies(f, store));
  const keys = new Set(candidates.map((v) => vertexCoordKey(v.coordinate)));
  if (keys.size !== candidates.length) return undefined;
  yield;
  const built = buildLandShape(land, ids, candidates, priorRingsOf(original.shape, store.byId), endsOf(original.shape, store.byId));
  if (!built || built.vertices.length !== keys.size ||
      !built.vertices.every((v) => store.byId.get(v.id) === v)) return undefined;
  yield;
  return (yield* shapeKeepsLandSteps(built, land)) ? built : undefined;
}

/**
 * 削る面 `adjust` から残す面 `kept` を引く。確定の削り（{@link applyResolutionAt}）と、
 * 全部覆われるかの判定（{@link coveredTogetherAt}）が使う。`restorable` は、打ち直す候補にした
 * 残す面の頂点。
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
    const joined = yield* joinedWorldAreaSteps(cut.shape);
    const land: Land = joined === undefined
      ? { kind: 'planar', shape: cut.shape, area: cut.area }
      : { kind: 'world', shape: joined };
    return { restorable, subtracted: { kind: 'ok', land } };
  }
  // 一周の輪が関わる計算では、両方の面の一直線上の頂点を全部戻す。戻さないと決めた点と、
  // 外から触れているだけの点は除く。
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
 * 引き算の結果 `land` を、記録に書き出して読み直したのと同じ形の面にする。番号は仮のもの。読み
 * 直すと面積が変わる形と、面積 0 の輪がある形は undefined。
 */
function* trialFace(
  adjust: LeafFeature,
  land: Land,
): Generator<void, TrialFace | undefined, void> {
  let n = 0;
  const built = buildLandShape(land, {
    nextVertexId: () => asVertexId(`trial-v${String((n += 1))}`),
    nextRingId: () => asRingId(`trial-r${String((n += 1))}`),
  }, []);
  if (built === undefined || !(yield* shapeKeepsLandSteps(built, land))) return undefined;
  const feature = withLeafShape(adjust, built.shape);
  const store = createVertexStore(built.vertices);
  if (zeroAreaRingKeys(feature, (id) => getVertex(store, id)?.coordinate).size > 0) return undefined;
  const area = landOfShape(feature.shape, store);
  return area === undefined ? undefined : { feature, store, area };
}

/**
 * 引き算 1 回で広さが動きうる量の上限（輪の長さの合計 × 目盛りの幅の倍数）。
 *
 * 広さを見比べる確かめは 3 つあり、どれも、比べる 2 つの形の輪の長さの合計 × 1 目盛りまでの
 * 違いを通す。1 つの形の輪の長さは、両方の面の合計 P を超えないので、合わせて 2P × 3 = 6P。
 * 共通部分の点の丸めと、ここで測るときの丸めが 2P ずつ。合計の 10P より大きく取る。
 */
const GRID_SLACK_PER_CUT = 16;

/** 輪の長さの合計が `perimeter` のとき、`cuts` 枚を引く間に広さが動きうる量の上限。 */
const slackOfCuts = (perimeter: number, cuts: number): number => (GRID_SLACK_PER_CUT * perimeter * (cuts + 1)) / QUANTIZE_SCALE;

/**
 * 残す側のどの面とも重ならない円が削る面の中にあり、その面積が丸めの上限の和より大きいかを調べる。
 * 大きければ、どの順番で引いても全部は覆われない。残す側が削る面の外へ広がっているときや、輪郭が
 * 自己交差して面積を測れないときも、これで判定できる。一周の輪を持つ面があれば調べない。
 */
function keepsOpenDisc(adjust: Land, kept: readonly Land[]): boolean {
  if (adjust.kind !== 'planar') return false;
  const planar = kept.flatMap((land) => (land.kind === 'planar' ? [land.shape] : []));
  if (planar.length < kept.length) return false;
  const { deg2, perimeter } = openDisc(adjust.shape, planar);
  return deg2 > slackOfCuts(perimeter, kept.length);
}

/**
 * 残す側を全部引いても、削る面が必ず残ると言えるか（{@link coveredTogetherAt} の計算を
 * 省くため）。
 *
 * 1 回で減る広さは、引く面の広さと丸めの上限（{@link GRID_SLACK_PER_CUT}）の和を超えない。
 * だから、いまの残りが、まだ引いていない面の広さと残りの回の丸めの上限の和より大きければ、
 * 必ず残る。差がこの中なら何も言えないので、引いて確かめる。
 */
interface LeftoverProof {
  /** 必ず残るか。`rest` は途中の残り、`remaining` はまだ引いていない面の広さの合計。 */
  readonly surelyLeft: (rest: Land, remaining: number) => boolean;
  /** 残す側の面ごとの広さ。 */
  readonly keptDeg2: readonly number[];
}

/**
 * {@link LeftoverProof} を作る。広さを測れない面があれば undefined。残す側が多いと
 * 時間がかかるので、面ごとに区切る。
 */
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
 * 面 `adjustId` が、`conflicts` のどの選び方でも、年 `time` に土地を残すと言えるか。言えなければ偽。
 *
 * 相手の形が途中の年で変わるときも偽にする。より古い年に削られた形が、相手の頂点に付いて動くか、
 * そのまま残るので、この年の形どうしの引き算とは違う土地になるためである。
 */
export function surelyKeepsLand(
  state: DomainRoot,
  adjustId: FeatureId,
  conflicts: readonly Conflict[],
  time: TimePoint,
): boolean {
  const faceAt = (id: FeatureId, at: TimePoint): { readonly face: LeafFeature; readonly store: VertexStore } | undefined => {
    const face = existingFeatureByIdAt(state, at, id);
    return face?.kind === 'leaf' ? { face, store: verticesOfAt(state, at, [face]) } : undefined;
  };
  const kept: Land[] = [];
  for (const { a, b, time: period, slices } of conflicts) {
    if ((a.featureId !== adjustId && b.featureId !== adjustId) || !holdsAt(period, time)) continue;
    const partner = a.featureId === adjustId ? b.featureId : a.featureId;
    const now = faceAt(partner, time);
    const land = now && landOfShape(now.face.shape, now.store);
    if (now === undefined || land === undefined) return false;
    for (const slice of slices ?? []) {
      if (compareTime(slice, time, calendar) >= 0) continue;
      const older = faceAt(partner, slice);
      if (older === undefined || !sameRecordedShape(older.face, older.store, now.face, now.store)) return false;
    }
    kept.push(land);
  }
  if (kept.length === 0) return true;
  const own = faceAt(adjustId, time);
  const area = own && landOfShape(own.face.shape, own.store);
  if (area === undefined) return false;
  if (keepsOpenDisc(area, kept)) return true;
  const proof = finishProcessSteps(leftoverProof(area, kept));
  return proof?.surelyLeft(area, proof.keptDeg2.reduce((sum, deg2) => sum + deg2, 0)) === true;
}

/**
 * 年 `time` に、同じ回の行（`together`）の残す側を合わせると、削る面が全部覆われるか。
 *
 * 確定の削りと同じ引き算（{@link subtractKept}）を、始める面を替えて、記録へ書かずに続ける。
 * 丸めた角が残す側の境に入っていると、引く順番によって目盛りの幅ほどの細い残りが
 * 出ることがあるので、どれか 1 つの始め方で全部覆われれば、覆われるとする。
 *
 * 判定だけが「覆われる」と言って土地が消えないよう、確定の削りが断る形や後始末が要る
 * 形になったら、覆われないと答えて通常の削りに任せる。その年に重なりが続いていない
 * 行（{@link holdsAt}）と、存在しない相手・重なっていない相手は飛ばす。
 *
 * 引き算は最大で面の数の 2 乗回になるので、必ず残ると言えたら（{@link LeftoverProof}）そこで
 * 終える。
 */
function* coveredTogetherAt(
  state: DomainRoot,
  together: TrimmedTogether,
  adjustId: FeatureId,
  time: TimePoint,
  withheld: ReadonlySet<VertexId>,
): Generator<void, boolean, void> {
  const adjust = existingFeatureByIdAt(state, time, adjustId);
  if (adjust?.kind !== 'leaf') return false;
  const vertices = verticesOfAt(state, time, [
    adjust, ...together.rows.flatMap(({ resolution }) => existingFeatureByIdAt(state, time, resolution.priorityFeatureId) ?? []),
  ]);
  const area = landOfShape(adjust.shape, vertices);
  if (area === undefined) return false;
  const meets = (rest: Land, id: FeatureId, kept: Land): boolean => landsMeet(adjustId, rest, id, kept);
  const present: { readonly feature: LeafFeature; readonly area: Land }[] = [];
  for (const { conflict, resolution } of together.rows) {
    if (!holdsAt(conflict.time, time)) continue;
    const kept = existingFeatureByIdAt(state, time, resolution.priorityFeatureId);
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
  /** `start` 番目から順に差し引いて、全部覆われるかを確認する。どの始め方でも必ず残ると分かれば `'left'` を返す。 */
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
  /** 削る面の歴史の番号。 */
  readonly index: number;
  /** 区間の終わり。無ければ null。 */
  readonly until: TimePoint | null;
  /** 判定した年（区間の最初の年と、途中で残す側の面が変わる年）。古い順。 */
  readonly years: readonly TimePoint[];
}

/**
 * 年 `time` から、削る面のその年の錨の区間（{@link ownRunAt}）の終わりまで、全部覆われ続けるか。
 * 覆われ続けるなら、存在を切る区間を返す。途中で覆われなくなるなら temporary。
 *
 * 区間の途中で、行の重なりが変わる年（{@link TrimmedTogether.changes}）と、残す側のいまの記録で
 * 形が変わる年（{@link shapeChangesOf}）にも判定する。重なりは削る前の記録で調べているので、
 * 先に当てた行の削りで残す側が動くようになった年は、前者に入らない。
 *
 * 途中で覆われなくなる区間は、最初の年も合わせて見ない。1 行ずつ削ると、削る面は削られた形でその
 * 年に戻るが、合わせて存在を切ると、切る前の形で戻り、土地の結果が変わる。終わりまで覆われ
 * 続けるなら、どちらでも結果は同じになる。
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
    // 区間の途中で存在しない年は、上位領域と一緒に終わったままの年だけなので、覆われるかを見ない。
    if (key > from && key < until && existingFeatureByIdAt(state, at, adjustId) !== undefined) inside.set(key, at);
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

/** {@link shapeChangesOf} のキャッシュ。歴史は書き換えるたびに別のオブジェクトになる。 */
const shapeChangesCache = new WeakMap<FeatureHistory, readonly TimePoint[]>();

/** 記録の形が変わる年。現れる年と存在しなくなる年を含み、名前だけが変わる年は含まない。 */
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
 * 残す側を合わせて全部覆った面の存在を切った後の、境界の後始末。`before` は切る前、`cut` は切った
 * 後のルート。隣へ残す側の頂点を入れる処理（{@link shareCutBorderCorners}）と、参照されなくなった
 * 頂点を直轄領から消す処理（{@link dropReleasedDirectDomainVertices}）を、合わせた全部の面と
 * 判定した全部の年 `years` に対して行う。いまの行の相手だけに行うと、残る頂点が行の順番で変わる。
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
      const kept = existingFeatureByIdAt(work, time, id);
      return kept?.kind === 'leaf' ? referencedVertexBodies(kept, verticesOfAt(work, time, [kept])) : [];
    });
    work = yield* shareCutBorderCorners(before, work, adjustId, keptIds, time, corners);
    for (const id of keptIds) work = dropReleasedDirectDomainVertices(before, work, adjustId, id, time, calendar);
  }
  return work;
}

/**
 * {@link offRings} が辺を緯度で先に除くときの余白（度）。`liesMidEdge` の幅（目盛り
 * 2 つ）より十分広い。
 */
const OFF_RINGS_LAT_SLACK = 1e-4;

/**
 * `candidates` のうち、`feature` の輪の頂点とも辺の途中とも重ならないもの（打ち直す点を絞る）。同じ
 * 点かどうかは、溶接と同じ量子化のキーで判定する。2 目盛り以内の点を足すのは、丸める前の交点で
 * 優先した面の境と確かめられるときだけ。頂点の多い面でも遅くならないよう、辺を緯度 1 度ごとの帯に
 * 分けて処理する。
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
    // 分割などでは 2 目盛りの近さが要るが、元の辺から 1 目盛り内側の頂点は、前から触れていたとは
    // 限らない。近い辺は、差の計算と同じ格子で照らし合わせる。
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
 * 優先した面の頂点 e のうち、削る面が同じ点に別の頂点 d を引いていて、`time` より新しい年に
 * e だけが動くもの。e に替えると、d を使うほかの面も e に付け替わり
 * （{@link snapWeldedCorners}）、触っていない、より新しい年の形が変わる。溶接の候補から
 * e を外すと、全部が d のままで、互いの共有も切れない。
 *
 * 付け替えだけを止める案は採らない。削る面は e、隣は d を引き、より新しい年に離れるか重なる。
 * 動く年の手前までだけ e にする案も採らない。d を使う面ごとに歴史の錨が増え、e へ吸着した地物が
 * d と e のどちらに付いて行くのかを記録から読めなくなる。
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
 * 溶接で、削る面の角 d が、同じ座標の優先した面の頂点 e に置き換わった組（d → e）を返す。
 *
 * e の角が d の角の続きであるものだけを組にする。つまり、輪の隣の頂点の少なくとも 1 つが、
 * 削る前の d の辺の上にある。同じ点かは、日付変更線をまたいで見る（`samePointAcrossSeam`）。
 * 次は組にしない。
 *
 * - d の輪が削りで消え、e の角が別の輪の続きであるもの（2 つの輪が 1 点で接していた形）。
 * - 当てはまる d が 2 つ以上あるもの。
 * - 削る前から e だった角の続き。これは角の両側の辺ごとに見る。面全体で見ると、
 *   点で接する飛び地の輪が e を引いているだけで、d を使うほかの面が付け替わらない。
 *
 * 置き換わる先は、削る面が同じ点に別の番号で持っていた頂点のこともある。日付変更線の両側に頂点を
 * 持つ帯は、削った後に両側がつながると、片方だけが残る。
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
  // 削る前の角を座標のキーで引けるようにする。消えた角は d の候補、残った角は e が前から e
  // だったかを確認するのに使う。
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
 * 削る面を、区間 `lost` の間、存在しない形にする。どの年にも存在しなくなれば歴史ごと消し、
 * 空になった上位領域の後始末まで行う。
 */
function cutAdjustExistence(
  untrimmed: DomainRoot,
  state: DomainRoot,
  index: number,
  adjustId: FeatureId,
  lost: readonly TimeInterval[],
): DomainRoot | undefined {
  const found = state.histories[index];
  if (found === undefined || found.featureId !== adjustId) return undefined;
  const series = cutSeries(found.series, adjustId, lost, calendar);
  // 削った州の所属は、記録を切ると分からなくなる。
  const plans = planIntervalEmptiedParents(state.histories, adjustId, lost, calendar);
  let histories: readonly FeatureHistory[] = state.histories.map((h, i) =>
    i === index ? { featureId: adjustId, series } : h);
  histories = withoutOwnerlessHistory(histories, adjustId);
  histories = removeFullyEmptiedParents(untrimmed.histories, histories, plans, calendar);
  // 上位領域がここで終わると、より新しい年に最上位の地物として存在していた直轄領が、存在しないと
  // 扱われる。確定の後始末（`settleVacatedAggregates`）がそれを通常の面として書き出すが、それでは
  // 遅い。この後に直轄領を削る行が何も削らず、残すと選んだ面と重なったまま確定するので、ここで先に
  // 書き出す。
  const cutIds = new Set([adjustId, ...plans.map((plan) => plan.featureId)]);
  if (histories.some((h) => directDomainParentsIn(h.series, h.featureId).some((id) => cutIds.has(id)))) {
    histories = keepReleasedDirectDomains(state.histories, histories, calendar);
  }
  // 上位領域がどの年からも消えたら、それを指す記録の所属を外す。外さないと、壊れた参照が残って
  // 保存できない。
  histories = scrubReferencesToVanished(state.histories, histories, calendar);
  return { ...state, histories };
}

/**
 * 面積 0 の輪（符号付き面積がちょうど 0 で、同じ座標を繰り返す）の、輪の ID → 座標の並びのキー。
 * キーは始点と向きによらない。面積は量子化した整数で計算し、細い三角形を 0 と誤判定しない。同じ
 * 座標を繰り返さない輪は含めない（8 の字の輪は、面積が打ち消し合っても土地がある）。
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
    // 日付変更線をまたぐ輪でも計算できるよう、前の頂点からの差を 1 周の範囲に収めて足す。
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
 * 追従と付け替えの後で、この削りで新しく面積 0 になった輪と、その中の穴・飛び地を消す。対象は、
 * 削る面の `time` 以降の歴史の錨だけ。削る前からあった面積 0 の輪は消さない。輪が
 * 1 つも残らなければ、その錨の区間を {@link cutAdjustExistence} で切る。
 */
function dropNewlyZeroAreaRings(
  untrimmed: DomainRoot,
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
    const beforeFeature = existingFeatureByIdAt(before, entry.start, adjustId);
    const beforeKeys = new Set(
      beforeFeature?.kind === 'leaf'
        ? zeroAreaRingKeys(beforeFeature, (id) => getVertex(verticesAt(before, entry.start), id)?.coordinate).values()
        : [],
    );
    const removed = new Set<RingId>(
      [...zero].filter(([, key]) => !beforeKeys.has(key)).map(([ringId]) => ringId),
    );
    if (removed.size === 0) return;
    // 取り除くリングの下の穴・飛び地も一緒に取り除く（親の無い穴を残さない）。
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
  return lost.length === 0 ? state : cutAdjustExistence(untrimmed, state, index, adjustId, lost);
}

/**
 * 溶接で置き換わった角の組（{@link weldedCorners}）ごとに、d を使う全部の面を e に付け替える。
 * 「頂点」ツールの吸着と同じ `applyWeldSnap` を使う。`before` は削る前の根（e のより新しい年の
 * 動きを読む）。
 *
 * 付け替えるとどこかの錨で輪が新しく壊れる組と、e がより新しい年に d を残して動く組は、
 * d のまま残す。後者はふつう溶接の前に外れるが（{@link cornersPartingLater}）、削る面が別の輪で
 * e を引いていると、ここへ来る。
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
 * 面の形・外接矩形と、試した引き算の結果のキャッシュ。重なりが多いと `shareTrimmedCorners` が
 * 解決ごとに全部の面を計算し直すため。地物の記録と頂点のデータが前と同じ参照のときだけ使う。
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
    // 経度の継ぎ目をまたぐ面で外接矩形が地球規模にならないよう、連続した座標範囲へ揃えて測る。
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
/** 試し引き専用の簡約で使う、単一リングの `clip` の展開済み情報。 */
interface TrialClipInfo {
  readonly center0: number;
  readonly ring: readonly WorldCoordinate[];
  readonly minLon: number;
  readonly maxLon: number;
}
const trialClipInfoCache = new WeakMap<GeoMultiPolygon, TrialClipInfo | null>();

function trialClipInfoOf(clip: GeoMultiPolygon): TrialClipInfo | null {
  const cached = trialClipInfoCache.get(clip);
  if (cached !== undefined) return cached;
  if (clip.length !== 1 || clip[0]!.length !== 1 || clip[0]![0]!.length < 8) {
    trialClipInfoCache.set(clip, null);
    return null;
  }
  const center0 = referenceLonForMultiPolygon(clip);
  const ring = alignMultiPolygon(clip, center0)[0]?.[0];
  if (ring === undefined || ring.length < 8) {
    trialClipInfoCache.set(clip, null);
    return null;
  }
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const c of ring) {
    if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) {
      trialClipInfoCache.set(clip, null);
      return null;
    }
    if (c.lon < minLon) minLon = c.lon;
    if (c.lon > maxLon) maxLon = c.lon;
  }
  const info: TrialClipInfo = { center0, ring, minLon, maxLon };
  trialClipInfoCache.set(clip, info);
  return info;
}

/**
 * 試し引き専用: `subject` の外接矩形より西か東にまとまって離れている `clip` の頂点の続きを、
 * 両端を結ぶ 1 本の辺に置き換える。置き換えた辺がほかの辺と交わるときは簡約しない。
 */
function simplifyClipForTrial(subject: GeoMultiPolygon, clip: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const cInfo = trialClipInfoOf(clip);
  if (cInfo === null) return undefined;
  const sRef = referenceLonForMultiPolygon(subject);
  // 基準経度の差で周回がずれるときは簡約しない。
  if (Math.round((anchorLonToRef(cInfo.center0, sRef) - cInfo.center0) / LONGITUDE_PERIOD) !== 0) {
    return undefined;
  }
  const alignedSubject = alignMultiPolygon(subject, sRef);
  let sMinLon = Infinity;
  let sMaxLon = -Infinity;
  for (const poly of alignedSubject) {
    for (const ring of poly) {
      for (const c of ring) {
        if (!Number.isFinite(c.lon) || !Number.isFinite(c.lat)) return undefined;
        if (c.lon < sMinLon) sMinLon = c.lon;
        if (c.lon > sMaxLon) sMaxLon = c.lon;
      }
    }
  }
  if (!Number.isFinite(sMinLon)) return undefined;
  if (cInfo.maxLon - LONGITUDE_PERIOD >= sMinLon - OFF_RINGS_LAT_SLACK) return undefined;
  if (cInfo.minLon + LONGITUDE_PERIOD <= sMaxLon + OFF_RINGS_LAT_SLACK) return undefined;

  const westLimit = sMinLon - OFF_RINGS_LAT_SLACK;
  const eastLimit = sMaxLon + OFF_RINGS_LAT_SLACK;
  const { ring } = cInfo;
  const n = ring.length;
  const sides = new Int8Array(n);
  let firstDiff = -1;
  for (let i = 0; i < n; i += 1) {
    const lon = ring[i]!.lon;
    const s = lon < westLimit ? -1 : lon > eastLimit ? 1 : 0;
    sides[i] = s;
    if (firstDiff === -1 && i > 0 && s !== sides[0]) firstDiff = i;
  }
  if (firstDiff === -1) return undefined;

  const kept: WorldCoordinate[] = [];
  const chordIndices: number[] = [];
  let i = 0;
  while (i < n) {
    const idx = (firstDiff + i) % n;
    const s = sides[idx]!;
    if (s === 0) {
      kept.push(ring[idx]!);
      i += 1;
      continue;
    }
    let len = 1;
    while (i + len < n && sides[(firstDiff + i + len) % n] === s) len += 1;
    if (len >= 3) {
      chordIndices.push(kept.length);
      kept.push(ring[idx]!, ring[(firstDiff + i + len - 1) % n]!);
    } else {
      for (let k = 0; k < len; k += 1) kept.push(ring[(firstDiff + i + k) % n]!);
    }
    i += len;
  }
  if (chordIndices.length === 0 || kept.length < 3) return undefined;

  const m = kept.length;
  for (const ci of chordIndices) {
    const a = kept[ci]!;
    const b = kept[(ci + 1) % m]!;
    const cMinX = Math.min(a.lon, b.lon);
    const cMaxX = Math.max(a.lon, b.lon);
    const cMinY = Math.min(a.lat, b.lat);
    const cMaxY = Math.max(a.lat, b.lat);
    for (let e = 0; e < m; e += 1) {
      if (e === ci) continue;
      const u = kept[e]!;
      const v = kept[(e + 1) % m]!;
      if (Math.max(u.lon, v.lon) < cMinX || Math.min(u.lon, v.lon) > cMaxX) continue;
      if (Math.max(u.lat, v.lat) < cMinY || Math.min(u.lat, v.lat) > cMaxY) continue;
      const rel = segmentsIntersect(a, b, u, v).relation;
      const adjacent = (e + 1) % m === ci || (ci + 1) % m === e;
      if (adjacent ? rel !== SEGMENT_RELATION.Endpoint : rel !== SEGMENT_RELATION.Disjoint) {
        return undefined;
      }
    }
  }
  return [[kept]];
}

const subtractTrialCache=new WeakMap<GeoMultiPolygon,WeakMap<GeoMultiPolygon,boolean>>();
function subtractTrialOk(subject:GeoMultiPolygon,clip:GeoMultiPolygon):boolean{
  let byClip=subtractTrialCache.get(subject);
  if(byClip===undefined){byClip=new WeakMap();subtractTrialCache.set(subject,byClip);}
  let ok=byClip.get(clip);
  if(ok===undefined){
    const simplified=simplifyClipForTrial(subject,clip);
    // 簡約で周長が短くなり検算が厳しくなることがあるため、断られたときだけ元の形で確かめる。
    ok=(simplified!==undefined&&subtractAcrossSeam(subject,simplified,[]).kind!=='rejected')
      ||subtractAcrossSeam(subject,clip,[]).kind!=='rejected';
    byClip.set(clip,ok);
  }
  return ok;
}

/** 辺の途中へ入れた頂点。`along` は、辺が沿う軸。 */
interface AxisInsert { readonly along:'lon'|'lat'; readonly at:number }
/**
 * `after` が、`before` の緯線か経線に沿う辺の途中に、ちょうどその線上の頂点を入れただけの形なら、
 * 追加した頂点を返す。それ以外は undefined。斜めの辺に頂点を入れると丸めで辺が曲がり、180 度以上の
 * 辺と経度 180 度をまたぐ辺は連続した経度への変換が変わりうるため除く。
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
 * 削りでできた境の途中の角を、優先した面と共有する。候補は 2 通り。
 *
 * - 削る前からあった角: 隣の頂点まで優先した面の辺に沿い、その区間が削る前の面の内側だったもの。
 *   前から触れていただけの角や境は入れない。
 * - この削りでできた角: 優先した面の辺の途中に乗り、隣の頂点が同じ辺の上にあるもの。
 *   より新しい錨は、前の年の削りを引き継いだ形から削るので、1 つ目の見方では外れる。
 *
 * 同じ辺の角は、まとめて試してから 1 つずつ試す（1 つずつでは両方落ちる形がある）。
 *
 * 歴史の錨は増やさず、その辺を引く全部の年の錨に入れる。頂点がほかの年に別の座標を持つなら、
 * その年と重なる錨には入れない。入れると輪が壊れる形（`breaksTrimmedRings`）は、
 * 辺の途中に乗ったままにする。
 */
function* shareTrimmedCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  priorityId: FeatureId,
  time: TimePoint,
): Generator<void, DomainRoot, void> {
  const old = existingFeatureByIdAt(before, time, adjustId);
  const initial = existingFeatureByIdAt(trimmed, time, adjustId);
  const other = existingFeatureByIdAt(trimmed, time, priorityId);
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
  // 相手の外接矩形から離れた頂点は、相手の辺に乗らないので先に除く。幅が半周以上の面と一周する
  // 面は、矩形で除かない。
  const otherBox = shapeAndBoxOf(other, initialStore).box;
  const reachesOther = ({ coordinate }: Vertex): boolean =>
    otherBox === undefined || otherBox.maxLon - otherBox.minLon >= 180 || boxesMeet(edgeBoxOf(coordinate, coordinate), otherBox);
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
      if(!reachesOther(a)&&!reachesOther(b))continue;
      if(oldEdges.has(edgeKey(a.id,b.id))){
        const oldA=getVertex(oldStore,a.id),oldB=getVertex(oldStore,b.id);
        if(oldA!==undefined&&oldB!==undefined&&samePointAcrossSeam(a.coordinate,oldA.coordinate)&&samePointAcrossSeam(b.coordinate,oldB.coordinate))continue;
      }
      const centerLon=(a.coordinate.lon+anchorLonToRef(b.coordinate.lon,a.coordinate.lon))/2;
      const midpoint=quantizeCoordinate(createCoordinate(anchorLonToRef(centerLon,ref),(a.coordinate.lat+b.coordinate.lat)/2));
      probes.push({midpoint:{...a,coordinate:midpoint},ends:[a,b]});
    }
  }
  // 変わっていない辺の上の中点を先に除く。丸めで元の輪からわずかに外れた点も、
  // 新しい境とはみなさない。
  const off = new Set(offRings(probes.map(p=>p.midpoint),old,oldStore).exactRestore);
  // 角を入れる辺は、切り口のもう一端も乗る辺にする。優先した面の細い先の近くでは、
  // 1 つの角が左右どちらの辺にも乗るので、位置だけでは決まらない。当てはまる辺を全部持つ。
  const destinations = new Map<VertexId, Destination[]>();
  const assign = (vertex: Vertex, neighbors: readonly Vertex[]) => {
    if (!reachesOther(vertex)) return;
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
  // 角を入れると、別の面から優先した面を引く計算ができなくなることがある。輪は壊れないので
  // `breaksTrimmedRings` では見つからないが、続く別の面の削りが断られ、確定全体が失敗する。
  // だから試し、できなくなる角は共有しない。
  //
  // 試すのは平面の多角形で表せる面どうしで、その年に優先した面と実際に重なっている相手だけ。
  // 外接矩形が重なるだけの面まで試すと、実データでは時間の大半を使う。
  let others: {id:FeatureId;shape:GeoMultiPolygon;box:ShapeBox}[]|undefined;
  // 優先した面と重なっているかは、最初の形で調べて覚える。形が変わるのは角を入れる辺の
  // 近くだけなので、その近くの面だけを調べる。
  let firstPriorityShape: GeoMultiPolygon|undefined;
  const overlapsPriority=new Map<FeatureId,boolean>();
  const breaksDifference=(before:DomainRoot,after:DomainRoot,edge:{startVertexId:VertexId;endVertexId:VertexId}):boolean=>{
    const shapeOf=(root:DomainRoot,id:FeatureId)=>{
      const feature=existingFeatureByIdAt(root,time,id);
      return feature?.kind==='leaf'?shapeAndBoxOf(feature,verticesOfAt(root,time,[feature])):undefined;
    };
    const priorityBeforeEntry=shapeOf(before,priorityId);
    const priorityAfterEntry=shapeOf(after,priorityId);
    const priorityBefore=priorityBeforeEntry?.shape;
    const priorityAfter=priorityAfterEntry?.shape;
    // 重なりは、角を入れる前の形で調べる。入れた後の形では、計算できない組が「重なり無し」になり、
    // 試すべき面が外れる。
    const beforeStore=vertexBodiesAt(before,time,[edge.startVertexId,edge.endVertexId]);
    const start=getVertex(beforeStore,edge.startVertexId),end=getVertex(beforeStore,edge.endVertexId);
    if(priorityBefore===undefined||priorityAfter===undefined||start===undefined||end===undefined)return false;
    firstPriorityShape??=priorityBefore;
    if(others===undefined){
      const store=verticesAt(after,time);
      others=[];
      for(const other of existingFeaturesAt(after,time)){
        if(other.kind!=='leaf'||other.id===priorityId)continue;
        const {shape,box:otherBox}=shapeAndBoxOf(other,store);
        if(shape!==undefined&&otherBox!==undefined)others.push({id:other.id,shape,box:otherBox});
      }
    }
    const box=edgeBoxOf(start.coordinate,end.coordinate);
    // 削る面自身は試さない。角を入れる前の形で見ると「重なっている」に含まれうるが、
    // その失敗で共有を見送ると、重なりが残って確定全体が失敗する。
    const near=others.filter(other=>other.id!==adjustId&&boxesMeet(other.box,box));
    const overlaps=(other:{id:FeatureId;shape:GeoMultiPolygon}):boolean=>{
      let known=overlapsPriority.get(other.id);
      if(known===undefined){
        known=detectTerminalOverlaps([{id:priorityId,shape:firstPriorityShape!},{id:other.id,shape:other.shape}]).length>0;
        overlapsPriority.set(other.id,known);
      }
      return known;
    };
    // 緯線か経線に沿う辺の途中に、相手の範囲の外で頂点を入れても、相手との引き算の結果は
    // 変わらないので、試さない。
    const inserts=axisInserts(priorityBefore,priorityAfter);
    for(const other of near){
      if(inserts!==undefined&&insertsOutside(inserts,other.box))continue;
      // 前に試した相手は、重なりを調べる前に引き算を試し、引ければ終える。見送るのは
      // 「引けなくなり、かつ重なっている」ときだけなので、順序は結果を変えない。
      if(subtractTrialCache.has(other.shape)&&subtractTrialOk(other.shape,priorityAfter))continue;
      // 優先した面と実際に重なっていない面は試さない。
      if(!overlaps(other))continue;
      // 「ほかの面から優先した面を引く」向きだけを試す。逆向きは、この解決では使わない。
      // 逆向きの失敗で見送ると、重なりの解決が繰り返し起きて確定しない。
      if(!subtractTrialOk(other.shape,priorityAfter)&&subtractTrialOk(other.shape,priorityBefore))return true;
    }
    return false;
  };
  // ある辺に入れると優先した面の輪が壊れる角は、次の辺に入れる。先に入れた頂点は、その辺の新しい
  // 端点になる。1〜2 点で世界を一周する輪では、半周以上の辺を割る点も入り、それも端点になるため
  // 位置で見分ける。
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
      const now = work === trimmed ? other : existingFeatureByIdAt(work, time, priorityId);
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
    // 角を入れるうちに、優先した面のより新しい年に歴史の錨ができることがある。年によって座標の違う
    // 角はその錨にだけ入るので、先に試した角ももう一度試す。
    if (anchorsOf(work) === anchors) return work;
  }
}

/** 角を入れる、優先した面の辺（{@link shareTrimmedCorners} が入れ始める前の両端）。 */
interface Destination {
  readonly start: VertexId;
  readonly end: VertexId;
  /** 1〜2 点で世界を一周する輪の辺の進み方。ほかの輪では無い。 */
  readonly way: EdgeWay | undefined;
}

/**
 * 面 `targetId` の輪の辺のうち、頂点 `corners` が途中に乗る辺へ、その頂点を入れて
 * 共有頂点にする。
 *
 * - 辺は、入れるたびにいまの輪から探す。1 つの角が 2 つの辺に乗るときは、`edgeOf` が真を返す辺を
 *   選ぶ。`edgeTakes` が偽を返す辺には入れない。
 * - 同じ辺の頂点は、まとめて試してから 1 つずつ試す。輪が壊れる形（`breaksTrimmedRings`）と、
 *   `breaks` が真を返す形は入れない。
 * - `togetherAtTime` が真なら、まとめて入れた頂点のどれかがその年の輪に入らなかったとき、
 *   1 つずつ試す。偽なら、まとめた結果を採る。ほかの年に別の座標を持つ頂点は、より新しい年の
 *   錨にだけ入るが、1 つずつ入れ直すと、先に入れた頂点が辺を切り、残りが入らなくなる。
 * - 1 回入れるだけで時間がかかる面があるので、入れるたびに区切る。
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
    const target = existingFeatureByIdAt(work, time, targetId);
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
        const inserted = existingFeatureByIdAt(proposed, time, targetId);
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

/** 削った面の、削る前には参照していなかった頂点（切り口の交点と、溶接で当たった優先した面の頂点）。 */
function newCornersOf(before: DomainRoot, trimmed: DomainRoot, adjustId: FeatureId, time: TimePoint): readonly Vertex[] {
  const old = existingFeatureByIdAt(before, time, adjustId);
  const now = existingFeatureByIdAt(trimmed, time, adjustId);
  if (old?.kind !== 'leaf' || now?.kind !== 'leaf') return [];
  const oldIds = new Set(referencedVertexIds(old));
  return referencedVertexBodies(now, verticesOfAt(trimmed, time, [now])).filter((v) => !oldIds.has(v.id));
}

/**
 * 切り口が、削る前の辺 a–b の途中にできたとき、同じ辺を引く隣の面にも同じ頂点を入れて共有する。
 * 入れないと、同じ解決で隣も削ったとき、目盛り 1 つ違う頂点が別に求まり、動かしていない
 * 面どうしの細い重なりができる。
 *
 * `corners` は、1 行ずつの削りでは新しくできた頂点（{@link newCornersOf}）、
 * 面の存在を切ったときは残した面の頂点（{@link settleCoveredBorders}）。`keptIds` は優先した面。
 *
 * {@link shareTrimmedCorners} より先に呼ぶ。あちらは、ほかの面の削りが計算できなくなる角を
 * 見送る。後に呼ぶと、見送られた角が隣にも入らない。
 *
 * 歴史の錨は増やさず、その辺を引く全部の年の錨に入れる。ほかの年に別の座標を持つ頂点は、
 * その年と重なる錨には入らない。その年に隣が存在しなければ何もしないので、より新しい年に現れる
 * 隣との境では、頂点が辺の途中に乗ったままになる。
 */
function* shareCutBorderCorners(
  before: DomainRoot,
  trimmed: DomainRoot,
  adjustId: FeatureId,
  keptIds: ReadonlySet<FeatureId>,
  time: TimePoint,
  corners: readonly Vertex[],
): Generator<void, DomainRoot, void> {
  const old = existingFeatureByIdAt(before, time, adjustId);
  if (old?.kind !== 'leaf' || corners.length === 0) return trimmed;
  // 削る前の辺ごとに、途中に乗る切り口を集める。切り口の緯度の範囲と重ならない辺は先に除く。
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
  // 辺 a–b を引いていた隣（向きは問わない）。隣の輪の ID も溶接で付け替わるため
  // （`snapWeldedCorners`）、削る前の記録で確認する。削る面と優先した面は数えない。
  const cutsByEnd = new Map<VertexId, number[]>();
  cuts.forEach(({ a, b }, k) => {
    for (const id of [a.id, b.id]) cutsByEnd.set(id, [...(cutsByEnd.get(id) ?? []), k]);
  });
  const neighbours = new Map<FeatureId, Set<number>>();
  for (const feature of existingFeaturesAt(before, time)) {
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
      // 入れる先は、隣のいまの輪の、両端が元の辺 a–b の上にある辺。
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
 * 打ち直す点 `restore` のうち、削った形 `trimmed` の辺の途中に入り、`time` より新しい年に別の
 * 座標を持つもの。角に入ったものは溶接で共有するので数えない。輪の検査は重いので、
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
 * 削りの書き込みで、どこかの歴史の錨の輪が、新しく自己交差する・長さ 0 の辺を持つ・輪の検査に
 * 違反するようになったか。
 */
function breaksTrimmedRings(before: DomainRoot, after: DomainRoot): boolean {
  return (
    ringShapeViolationsIntroduced(before, after).length > 0 ||
    breaksRingHierarchy(before.histories, after.histories, calendar)
  );
}

/** 削りを止める年を、削る面の系列（持ち主の ID）と削る年から決める関数。止めないなら null。 */
export type StopOf = (historyId: FeatureId, time: TimePoint) => TimePoint | null;

/**
 * 削る年の並び（古い順）。切れ目の年 `times` と、それぞれの止める年（`stopAt`。無ければ記録の
 * 終わり）までの間に始まる、削る面の歴史の錨の年（`inside`）。同じ年は 1 度だけ含める。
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
  // 年の数が多いので、歴史の錨の年は歴史ごとに 1 度だけ数値に変える。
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

/** `time` を含む重なりの期間。期間の情報が無いか、どの期間にも入らなければ undefined。 */
function spanAt(conflictTime: Conflict['time'], time: TimePoint): { readonly until: TimePoint | null } | undefined {
  if (conflictTime.kind !== 'range') return undefined;
  return conflictTime.spans.find(
    (sp) => compareTime(sp.from, time, calendar) <= 0 && (sp.until === null || compareTime(time, sp.until, calendar) < 0),
  );
}

/**
 * `time` を含む重なりの期間の終わり（その年からは重ならない）。終わらないか、期間の情報が
 * 無ければ null。
 */
function spanUntil(conflictTime: Conflict['time'], time: TimePoint): TimePoint | null {
  return spanAt(conflictTime, time)?.until ?? null;
}

/**
 * 重なりが `time` に続いているか。その年だけを調べた検出には終わりが無いので、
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
 * `adjustId` を `times` の年に削る前に、止める年（`stopOf`）で歴史の錨を分ける
 * （{@link splitSeriesAt}）。削りは次の錨まで効くので、分ければ、止める年より新しい年は削る前の
 * 形のまま残る。止める年が無い・その年にすでに錨がある・存在しないなら、分けない。
 */
function splitAtStops(state: DomainRoot, adjustId: FeatureId, times: readonly TimePoint[], stopOf: StopOf): DomainRoot {
  let work = state;
  for (const time of times) {
    const found = findHistoryIn(work.histories, adjustId);
    if (found === undefined) continue;
    const end = stopOf(found.history.featureId, time);
    if (end === null) continue;
    const split = splitSeriesAt(found.history.series, found.history.featureId, end, calendar, 'overlapTrimmed');
    if (split === found.history.series) continue;
    const history: FeatureHistory = { featureId: found.history.featureId, series: split };
    work = { ...work, histories: work.histories.map((h, i) => (i === found.index ? history : h)) };
  }
  return work;
}
