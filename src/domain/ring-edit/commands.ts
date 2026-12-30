// 末端地物の輪の追加と削除。結果の地物を返すだけで、確定は `confirm.ts` が行う。地物も歴史の錨も
// 増やさない（新しい地物を作るのは穴あけ）。
//
// 穴と飛び地の頂点の移動・追加・削除はここに無い。外周の頂点と同じ編集の経路を通り、確定の前に
// `ui/ring-hierarchy-gate.ts` が同じ {@link validateCandidate}で確かめる。

import { vertexOfPlacement } from '../add/proposal';
import type { WorldCoordinate } from '../coordinate';
import { canonicalWholeWorld } from '../editing/whole-world-outline';
import { hasLongEdge } from '../geo/long-edge';
import { samePointAcrossSeam } from '../geo/seam';
import { ringSelfIntersects } from '../geometry/predicates';
import { ringCoordinates, ringOverlapsOwnWorldTurn } from '../geometry/ring-flaws';
import { RING_CONTAINMENT } from '../geometry/ring-relation';
import {
  withLeafShape,
  type LeafFeature,
} from '../feature';
import type { RingId, VertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  isWholeWorldOutline,
  POLE_SIDE,
  RING_KIND,
  type PoleSide,
  type Ring,
  type Shape,
  type TerritoryRing,
} from '../ring';
import {
  childrenOf,
  deleteRingAndReorganize,
  validateRingHierarchy,
  type RingValidationResult,
} from '../ring-hierarchy';
import { getVertex, setVertices, type Vertex, type VertexStore } from '../vertex';
import { CIRCLING_PROBLEM, circlingProblem } from '../world-ring/circling-draft';
import { joinedOutline, outlineToward, type JoinedOutline } from '../world-ring/joined-ends';
import { continuousCorners, POLE_CORNER_PROBLEM, POLE_LAT, poleCornerProblem } from '../world-ring/pole-corner';
import { circlingRing, isReadableRing, worldRingContainment, worldRingOf, type WorldRing } from '../world-ring/world-ring';
import {
  classifyFirstClick,
  isPointInSolidFill,
  RING_ADD_MODE,
  type RingAddMode,
} from './auto-mode';
import { EITHER_SIDE, MIN_RING_VERTICES, type RingPlacement, type RingVertexShare } from './draft';

/** 新しい頂点と輪の id を作る関数。やり直しで同じ id に戻せるよう、外から渡す。 */
export interface RingIdPorts {
  readonly nextRingId: () => RingId;
  readonly nextVertexId: () => VertexId;
}

export const RING_COMMAND_STATUS = {
  Ok: 'ok',
  Rejected: 'rejected',
} as const;

export const RING_REJECT = {
  /** 極に触れる輪を読めない理由（面の追加と同じ）。 */
  ...POLE_CORNER_PROBLEM,
  /** 輪の点が 3 つに満たない。 */
  TooFewVertices: 'too-few-vertices',
  /** 1 点目がどの領土の中にも無く、穴の親が決まらない。 */
  NoEnclosingTerritory: 'no-enclosing-territory',
  /** 輪の入れ子の制約に反する。 */
  HierarchyInvalid: 'hierarchy-invalid',
  /** 対象の輪が見つからない。 */
  TargetNotFound: 'target-not-found',
  /**
   * 描いた輪に、経度で 180 度以上にわたる辺がある（技術方針 §6.8）。保存して読み直すと別の
   * 形になる。点は短いほうへ置かれる（`placedShortWay`）ので、残るのはちょうど 180 度の
   * 辺だけである。
   */
  LongEdge: 'long-edge',
  /** 世界を一周する輪郭を確定できない理由（面の追加と同じ）。 */
  ...CIRCLING_PROBLEM,
} as const;

export type RingRejectKind = (typeof RING_REJECT)[keyof typeof RING_REJECT];

/**
 * 輪の操作の結果。成功なら変更後の地物と頂点、断るなら理由を持つ。制約に反したときは、
 * 画面が該当の輪を示せるよう、検証の結果も持つ。
 */
export type RingCommandResult =
  | {
      readonly status: typeof RING_COMMAND_STATUS.Ok;
      readonly feature: LeafFeature;
      /** この操作で作った頂点。 */
      readonly vertices: readonly Vertex[];
      /**
       * 追加した輪が使う、既存の頂点（置いたときに吸着した頂点）。{@link vertices} には
       * 入らない。確定すると、対象の地物の記録にだけ追加し、ほかの地物の記録は書き換えない
       * （`FeatureSnapshot.reusedVertices`）。
       */
      readonly reusedVertices: readonly Vertex[];
      /** 左右の端まで描いた輪を、一周の輪郭に書き直したか。 */
      readonly endsJoined: boolean;
    }
  | {
      readonly status: typeof RING_COMMAND_STATUS.Rejected;
      readonly reason: RingRejectKind;
      readonly validation?: RingValidationResult;
    };

function ok(feature: LeafFeature, { vertices, reusedVertices }: AddedVertices, endsJoined: boolean): RingCommandResult {
  return { status: RING_COMMAND_STATUS.Ok, feature, vertices, reusedVertices, endsJoined };
}
function reject(reason: RingRejectKind, validation?: RingValidationResult): RingCommandResult {
  return validation === undefined
    ? { status: RING_COMMAND_STATUS.Rejected, reason }
    : { status: RING_COMMAND_STATUS.Rejected, reason, validation };
}

/** 形が輪の入れ子の制約を満たすかを確かめる。描いている途中の通知と、確定の前の拒否の両方で使う。 */
export function validateCandidate(shape: Shape, store: VertexStore): RingValidationResult {
  return validateRingHierarchy(shape, store);
}

/**
 * 制約を満たすときだけ、形を地物に入れる。世界の全部の国に一周の穴を足した形は、
 * その線を外周にした書き方に直してから確かめる（技術方針 §6.27）。
 */
function commitIfValid(
  feature: LeafFeature,
  drawn: Shape,
  store: VertexStore,
  added: AddedVertices,
  endsJoined: boolean,
): RingCommandResult {
  const vertices = setVertices(store, added.vertices);
  const shape = canonicalWholeWorld(drawn, (id) => getVertex(vertices, id)?.coordinate);
  const validation = validateCandidate(shape, vertices);
  if (!validation.valid) return reject(RING_REJECT.HierarchyInvalid, validation);
  return ok(withLeafShape(feature, shape), added, endsJoined);
}

/**
 * `point` を土地に含む、いちばん深い領土の輪。新しい穴の親になる。穴の中の飛び地で押したときに、
 * 外側の領土ではなく飛び地に穴をあけるため。無ければ undefined。
 */
function enclosingTerritoryFor(
  shape: Shape,
  store: VertexStore,
  point: WorldCoordinate,
): Ring | undefined {
  return deepestRingContaining(shape, RING_KIND.Territory, (ring) =>
    isPointInSolidFill(createShape([toTopLevel(ring), ...directHolesOf(shape, ring.id)]), store, point),
  );
}

/**
 * `contains` が真になる `kind` の輪のうち、いちばん深いもの。同じ深さなら先のもの。無ければ
 * undefined。
 */
function deepestRingContaining(shape: Shape, kind: Ring['kind'], contains: (ring: Ring) => boolean): Ring | undefined {
  let best: Ring | undefined;
  let bestDepth = -1;
  for (const ring of shape.rings) {
    if (ring.kind !== kind || !contains(ring)) continue;
    const depth = parentDepthOf(shape, ring);
    if (depth > bestDepth) {
      best = ring;
      bestDepth = depth;
    }
  }
  return best;
}

/** `point` が輪 `ring` の内側にあるか。中に入れ子になった輪は考えない。 */
function ringContainsPoint(ring: Ring, store: VertexStore, point: WorldCoordinate): boolean {
  return isPointInSolidFill(createShape([toTopLevel(ring)]), store, point);
}

/**
 * `point` を含む、いちばん深い穴の輪。無ければ undefined。穴の中に描いた飛び地は、
 * この穴の子にする。最上位に置くと、外側の領土と重なって断られる。
 */
function enclosingHoleFor(
  shape: Shape,
  store: VertexStore,
  point: WorldCoordinate,
): Ring | undefined {
  return deepestRingContaining(shape, RING_KIND.Hole, (ring) => ringContainsPoint(ring, store, point));
}

/** 輪だけを最上位の領土とみなした写し。内外の判定に使う。 */
function toTopLevel(ring: Ring): TerritoryRing {
  return createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide);
}

/** 輪の直下の穴。 */
function directHolesOf(shape: Shape, ringId: RingId): readonly Ring[] {
  return childrenOf(shape, ringId).filter((r) => r.kind === RING_KIND.Hole);
}

/** 輪の深さ。最上位は 0。 */
export function parentDepthOf(shape: Shape, ring: Ring): number {
  const byId = new Map<RingId, Ring>(shape.rings.map((r) => [r.id, r]));
  let depth = 0;
  let current: Ring | undefined = ring;
  const seen = new Set<RingId>();
  while (current !== undefined) {
    if (seen.has(current.id)) return depth; // defensive against a cycle
    seen.add(current.id);
    const parentId: RingId | undefined = current.parentRingId;
    if (parentId === undefined) return depth;
    current = byId.get(parentId);
    depth += 1;
  }
  return depth;
}

/** 1 点目が `point` の輪の親になる輪。どの穴の中でもない飛び地なら undefined。 */
export function ringParentAt(shape: Shape, mode: RingAddMode, store: VertexStore, point: WorldCoordinate): Ring | undefined {
  return mode === RING_ADD_MODE.Hole
    ? enclosingTerritoryFor(shape, store, point)
    : enclosingHoleFor(shape, store, point);
}

/** 1 点目 `point` から描く輪が、穴か飛び地かと、その輪を入れる一周の輪郭の側。 */
export function ringPlacementAt(shape: Shape, store: VertexStore, point: WorldCoordinate): RingPlacement {
  const mode = classifyFirstClick(shape, store, point);
  const container = ringParentAt(shape, mode, store, point);
  if (container !== undefined && isWholeWorldOutline(container)) return { mode, containerSide: EITHER_SIDE };
  return { mode, containerSide: container?.circlingSide ?? null };
}

/**
 * 描いた輪そのものを確定できない理由。確定できるなら null。世界を一周する輪郭の長い辺には、
 * 読み込むときに途中の点が足されている。
 */
function drawnRingProblem(
  vertices: readonly WorldCoordinate[],
  circlingSide: PoleSide | undefined,
): RingRejectKind | null {
  if (circlingSide !== undefined) return circlingProblem(circlingRing(vertices, circlingSide));
  if (vertices.length < MIN_RING_VERTICES) return RING_REJECT.TooFewVertices;
  return poleCornerProblem(vertices) ?? (hasLongEdge(continuousCorners(vertices), true) ? RING_REJECT.LongEdge : null);
}

/**
 * 穴を足す。親は、1 点目を土地に含むいちばん深い領土。
 *
 * `shares` は `vertices` と同じ順で、その点が吸着した既存の頂点（{@link mintRingVertices}）。
 * `circlingSide` は、世界を一周する穴の極の側（普通の穴なら渡さない）。
 */
export function addHole(
  feature: LeafFeature,
  vertices: readonly WorldCoordinate[],
  store: VertexStore,
  ids: RingIdPorts,
  shares: readonly (RingVertexShare | null)[] = [],
  circlingSide?: PoleSide,
): RingCommandResult {
  return addRing(feature, RING_ADD_MODE.Hole, vertices, store, ids, shares, circlingSide);
}

/**
 * 飛び地を足す。1 点目が面の外なら最上位の領土、穴の中ならその穴の子になる。`shares` と
 * `circlingSide` は {@link addHole} と同じ。
 */
export function addEnclave(
  feature: LeafFeature,
  vertices: readonly WorldCoordinate[],
  ids: RingIdPorts,
  store: VertexStore,
  shares: readonly (RingVertexShare | null)[] = [],
  circlingSide?: PoleSide,
): RingCommandResult {
  return addRing(feature, RING_ADD_MODE.Enclave, vertices, store, ids, shares, circlingSide);
}

/**
 * 描いた輪を、穴か飛び地（`mode`。1 点目で決まる）として足す。確定のときも、描いている途中の
 * 検証でもここを通る。左右の端まで描いた輪は一周の輪郭に書き直し、帯の形なら内側の輪も足して、
 * そこに収まる既存の輪を付け替える。
 */
export function addRing(
  feature: LeafFeature,
  mode: RingAddMode,
  vertices: readonly WorldCoordinate[],
  store: VertexStore,
  ids: RingIdPorts,
  shares: readonly (RingVertexShare | null)[] = [],
  circlingSide?: PoleSide,
): RingCommandResult {
  const problem = drawnRingProblem(vertices, circlingSide);
  if (problem !== null) return reject(problem);
  const parent = ringParentAt(feature.shape, mode, store, vertices[0]!);
  if (parent === undefined && mode === RING_ADD_MODE.Hole) return reject(RING_REJECT.NoEnclosingTerritory);

  const placed = vertices.map((coordinate, i): PlacedPoint => ({ coordinate, share: shares[i] ?? null }));
  const joined = circlingSide === undefined ? joinedDrawing(placed, parent) : null;
  const { outer, holes } = joined ?? { outer: { vertices: placed, circlingSide }, holes: [] };
  const drawn = mintRingVertices(outer.vertices, ids, store);
  const ring = mode === RING_ADD_MODE.Hole
    ? createHoleRing(ids.nextRingId(), drawn.vertexIds, parent!.id, outer.circlingSide)
    : createTerritoryRing(ids.nextRingId(), drawn.vertexIds, parent?.id, outer.circlingSide);
  // 書き直した形の、輪の中に残る輪。穴の中なら飛び地、飛び地の中なら穴になる。
  const inner = holes.map((hole) => {
    const made = mintRingVertices(hole.vertices, ids, store);
    const create = mode === RING_ADD_MODE.Hole ? createTerritoryRing : createHoleRing;
    return { minted: made, ring: create(ids.nextRingId(), made.vertexIds, ring.id, hole.circlingSide) };
  });
  const minted = [drawn, ...inner.map((made) => made.minted)];
  const added = { vertices: minted.flatMap((m) => m.vertices), reusedVertices: minted.flatMap((m) => m.reusedVertices) };
  const innerRings = inner.map((made) => made.ring);
  const others = withInnerParents(feature.shape, parent, innerRings, setVertices(store, added.vertices));
  return commitIfValid(feature, createShape([...others, ring, ...innerRings]), store, added, joined !== null);
}

/**
 * 足した輪と同じ親 `parent` を持つ輪のうち、書き直した形の内側の輪 `inner` に収まるものを、
 * その子にする。帯の形の穴の向こう側にもとからある穴は、中の飛び地の穴になる。
 */
function withInnerParents(shape: Shape, parent: Ring | undefined, inner: readonly Ring[], store: VertexStore): readonly Ring[] {
  const outlineOf = (ring: Ring): WorldRing | undefined => {
    const points = ringCoordinates(ring.vertexIds, store);
    const outline = points === undefined ? undefined : worldRingOf(ring, points);
    return outline !== undefined && isReadableRing(outline) ? outline : undefined;
  };
  const outlines = inner.map(outlineOf);
  if (outlines.length === 0) return shape.rings;
  return shape.rings.map((ring) => {
    if (ring.parentRingId !== parent?.id || ring.id === parent?.id) return ring;
    const own = outlineOf(ring);
    const at = outlines.findIndex((outline) =>
      own !== undefined && outline !== undefined && worldRingContainment(outline, own) === RING_CONTAINMENT.Within);
    if (at < 0) return ring;
    const create = ring.kind === RING_KIND.Hole ? createHoleRing : createTerritoryRing;
    return create(ring.id, ring.vertexIds, inner[at]!.id, ring.circlingSide);
  });
}

/** 配置した点 1 つと、それが吸着した既存の頂点。 */
interface PlacedPoint {
  readonly coordinate: WorldCoordinate;
  readonly share: RingVertexShare | null;
}

/**
 * 東の端と西の端が重なる輪を、一周の輪郭に書き直した形（技術方針 §6.27）。重ならなければ null。
 * 一周の輪の中に入れる帯は、入れる先 `parent` と同じ極の側へ広がる並びにする。入れる先が普通の
 * 輪なら一周の輪は収まらないので、書き直さない。自己交差する輪と両方の極に触れる輪も、
 * 書き直さずに検査へ渡す。
 */
function joinedDrawing(placed: readonly PlacedPoint[], parent: Ring | undefined): JoinedOutline<PlacedPoint> | null {
  if (parent !== undefined && parent.circlingSide === undefined) return null;
  const drawn = placed.map((p) => p.coordinate);
  if ([POLE_LAT, -POLE_LAT].every((pole) => drawn.some(({ lat }) => lat === pole))) return null;
  const ring = continuousCorners(drawn);
  const joined = joinedOutline(ring, placed, (p) => p.share !== null, (coordinate) => ({ coordinate, share: null }));
  if (joined === null) return null;
  const saved = placed.map((p) => p.share?.bodyCoordinate ?? p.coordinate);
  if (ringSelfIntersects(ring, saved) || ringOverlapsOwnWorldTurn(ring)) return null;
  return parent?.circlingSide === undefined ? joined : outlineToward(joined, parent.circlingSide);
}

export const RING_DELETE_OUTCOME = {
  /** 輪が消え、地物は残る。 */
  FeatureSurvives: 'feature-survives',
  /** 領土の輪が 1 つも残らないので、地物ごと消える。 */
  FeatureDeleted: 'feature-deleted',
  Rejected: 'rejected',
} as const;

/** 穴の輪を消し、中の輪を付け替える。 */
export function deleteHoleRing(
  feature: LeafFeature,
  holeRingId: RingId,
  store: VertexStore,
): RingDeleteOutcome {
  return deleteRingCommand(feature, holeRingId, store, RING_KIND.Hole);
}

/** 領土の輪（飛び地）を消し、中の輪を付け替える。最後の領土だったときは、地物ごと消える。 */
export function deleteTerritoryRing(
  feature: LeafFeature,
  territoryRingId: RingId,
  store: VertexStore,
): RingDeleteOutcome {
  return deleteRingCommand(feature, territoryRingId, store, RING_KIND.Territory);
}

/** 海の削除で無くなる海岸線（面のいちばん外側の、世界を一周する領土の輪）。無ければ空。 */
export const outerCoastlines = (shape: Shape): readonly Ring[] =>
  shape.rings.filter((r) =>
    r.kind === RING_KIND.Territory && r.parentRingId === undefined && r.circlingSide !== undefined && !isWholeWorldOutline(r));

/**
 * 世界を一周する海岸線の外側の海を消す（技術方針 §6.27）。海に面した海岸線をすべて取り除き、
 * 外周を世界全体にする。海の中の飛び地は国の土地に含まれ、飛び地と領土の穴は、新しい外周の
 * 穴として残る。一周する穴が残れば、その線が外周になる。一周する海岸線が無い面では、
 * 消す海が無いので断る。
 */
export function deleteOuterSea(feature: LeafFeature, store: VertexStore, nextRingId: () => RingId): RingDeleteOutcome {
  const { shape } = feature;
  if (outerCoastlines(shape).length === 0) return { kind: RING_DELETE_OUTCOME.Rejected, reason: RING_REJECT.TargetNotFound };
  const outers = new Set(shape.rings.filter((r) => r.parentRingId === undefined).map((r) => r.id));
  const whole = createTerritoryRing(nextRingId(), [], undefined, POLE_SIDE.North);
  const filled = createShape([whole, ...shape.rings.flatMap((ring): readonly Ring[] => {
    if (outers.has(ring.id)) return [];
    return ring.parentRingId !== undefined && outers.has(ring.parentRingId)
      ? [createHoleRing(ring.id, ring.vertexIds, whole.id, ring.circlingSide)]
      : [ring];
  })]);
  return survivingOutcome(feature, canonicalWholeWorld(filled, (id) => getVertex(store, id)?.coordinate), store);
}

export type RingDeleteOutcome =
  | {
      readonly kind: typeof RING_DELETE_OUTCOME.FeatureSurvives;
      readonly feature: LeafFeature;
    }
  | {
      readonly kind: typeof RING_DELETE_OUTCOME.FeatureDeleted;
    }
  | {
      readonly kind: typeof RING_DELETE_OUTCOME.Rejected;
      readonly reason: RingRejectKind;
      readonly validation?: RingValidationResult;
    };

/** 2 つの削除の本体。輪の種類を確かめて消し、地物が残るかを決める。 */
function deleteRingCommand(
  feature: LeafFeature,
  ringId: RingId,
  store: VertexStore,
  expectedKind: typeof RING_KIND.Hole | typeof RING_KIND.Territory,
): RingDeleteOutcome {
  const target = feature.shape.rings.find((r) => r.id === ringId);
  if (target === undefined || target.kind !== expectedKind) {
    return { kind: RING_DELETE_OUTCOME.Rejected, reason: RING_REJECT.TargetNotFound };
  }

  const shape = deleteRingAndReorganize(feature.shape, ringId);

  const hasTerritory = shape.rings.some((r) => r.kind === RING_KIND.Territory);
  if (!hasTerritory) {
    return { kind: RING_DELETE_OUTCOME.FeatureDeleted };
  }

  return survivingOutcome(feature, shape, store);
}

function survivingOutcome(feature: LeafFeature, shape: Shape, store: VertexStore): RingDeleteOutcome {
  const validation = validateCandidate(shape, store);
  if (!validation.valid) {
    return { kind: RING_DELETE_OUTCOME.Rejected, reason: RING_REJECT.HierarchyInvalid, validation };
  }
  return { kind: RING_DELETE_OUTCOME.FeatureSurvives, feature: withLeafShape(feature, shape) };
}

/** 足した輪が引く頂点。 */
interface AddedVertices {
  /** 採番した頂点。 */
  readonly vertices: readonly Vertex[];
  /** 吸着して使い回す既存の頂点。 */
  readonly reusedVertices: readonly Vertex[];
}

interface MintedRing extends AddedVertices {
  /** 輪の頂点の並び（採番した頂点と使い回す頂点）。 */
  readonly vertexIds: VertexId[];
}

/**
 * その点が吸着した既存の頂点が、いまの頂点の表（`store`）でも同じ点にあれば、その頂点を返す。
 * 置いた後に吸着先が消えたり動いたりしたときは共有せず、置いた座標に新しい頂点を作る（地物の
 * 追加の `withLiveShares` と同じ）。
 *
 * 日付変更線をまたいで同じ点なら、動いていないとみなす。座標はいまの記録の書き方のままにして、
 * 同じ id の頂点の座標を記録の間で食い違わせない。
 */
function liveShare(share: RingVertexShare | null, store: VertexStore): RingVertexShare | null {
  if (share === null) return null;
  const held = getVertex(store, share.vertexId);
  return held !== undefined && samePointAcrossSeam(held.coordinate, share.bodyCoordinate)
    ? { vertexId: held.id, bodyCoordinate: held.coordinate }
    : null;
}

/**
 * 置いた座標ごとに、輪が使う頂点を決める（{@link vertexOfPlacement}）。吸着した点は既存の
 * 頂点をそのまま使い、ほかの点には新しい頂点を作る。
 */
function mintRingVertices(
  placed: readonly PlacedPoint[],
  ids: RingIdPorts,
  store: VertexStore,
): MintedRing {
  const vertices: Vertex[] = [];
  const reusedVertices: Vertex[] = [];
  const vertexIds: VertexId[] = [];
  placed.forEach((point) => {
    const share = liveShare(point.share, store);
    const vertex = vertexOfPlacement(point.coordinate, share?.vertexId, share?.bodyCoordinate, ids.nextVertexId);
    (share === null ? vertices : reusedVertices).push(vertex);
    vertexIds.push(vertex.id);
  });
  return { vertices, reusedVertices, vertexIds };
}
