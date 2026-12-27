// U25 — pure ring-edit commands: add hole / add enclave and delete (hole /
// territory) on ONE leaf face's shape (FR-22 / FR-23 / FR-24 / FR-25). Each produces the RESULTING complete-state leaf the
// confirm path assembles into an edit proposal; none drives U13 (that is
// ./confirm) and none mutates shared state (教訓 5.17 / 5.22).
//
// LAYER: pure `domain` logic over the U06 leaf / ring / vertex model. The hard
// logic is DELEGATED, never re-implemented (単一の真実源 §4 / spec §やらないこと):
//   - ring↔hole alternation + geometric包含/非交差/非重複 validation → U07
//     {@link validateRingHierarchy} (same fn, same return, for real-time AND
//     pre-commit — 教訓 5.26);
//   - deletion-time交互構造再編 (子リング付け替え) → U07
//     {@link deleteRingAndReorganize};
//   - first-click hole/enclave自動判定 → ./auto-mode (which delegates to U06
//     {@link pointInPolygon}).
//
// 教訓 5.25 (仕様が限定した対象範囲を実装で広げない): add-hole and add-enclave only
// MUTATE THE TARGET FACE'S RING SET. They never create a new feature, a new
// history anchor, or a new geometry piece (FR-23 受け入れ基準 2). 穴あけによる新地物
// 生成 (FR-45) is a different unit's job and is NOT done here.
//
// 対概念へ判断を反映 (教訓 2.10 / 省略の禁止 §1.2): hole↔enclave add and hole↔
// territory delete are mirror pairs; both members of each pair are implemented and
// tested explicitly — neither is left "同様" and skipped.
//
// 穴・飛び地の頂点の移動・辺への追加・削除はここに無い。外周の頂点と同じ編集のドラッグと削除の経路を通り、
// 確定の前に `ui/ring-hierarchy-gate.ts` が同じ {@link validateCandidate} で止める（FR-25 / FR-87 / FR-88）。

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

// ---------------------------------------------------------------------------
// Shared injected ID minting (pure / deterministic; 教訓 5.20 / 5.37)
// ---------------------------------------------------------------------------

/**
 * ID services the add commands need. Injected so commands stay pure and
 * deterministic under test, and so a redo restores the FIRST-minted ids rather
 * than re-numbering (教訓 5.20: the caller seeds these from the original ids on
 * redo). The host backs these with U03's `nextRawId` + branded constructors.
 */
export interface RingIdPorts {
  readonly nextRingId: () => RingId;
  readonly nextVertexId: () => VertexId;
}

// ---------------------------------------------------------------------------
// The command RESULT (complete after-state of the target face)
// ---------------------------------------------------------------------------

export const RING_COMMAND_STATUS = {
  /** The command produced a valid after-state. */
  Ok: 'ok',
  /** The command was rejected (validation failed / not enough vertices / no target). */
  Rejected: 'rejected',
} as const;

export const RING_REJECT = {
  /** 極に触れる輪を読めない理由（面の追加と同じ）。 */
  ...POLE_CORNER_PROBLEM,
  /** Fewer than 3 vertices were supplied for a new ring (FR-22). */
  TooFewVertices: 'too-few-vertices',
  /** The first click could not be located inside any territory (no parent for a hole). */
  NoEnclosingTerritory: 'no-enclosing-territory',
  /** The resulting ring hierarchy violates U07's invariants (FR-24 / FR-25). */
  HierarchyInvalid: 'hierarchy-invalid',
  /** The referenced ring / vertex / edge was not found in the target face. */
  TargetNotFound: 'target-not-found',
  /**
   * 描いたリングに「1 辺で経度 180 度以上を渡る辺」がある (N-51 / 技術方針 §6.8)。
   *
   * 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
   * 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。これは不具合ではなく
   * 保存形式の恒久的な表現限界なので、**書く側で止める以外に手が無い**。追加の道具では
   * 同じ形を断っているので、ここで素通りさせると「追加では作れない形が穴 / 飛び地では
   * 作れる」という食い違いになる (増分 3 の手直し A5 / 教訓 5.29 単一真実源)。
   *
   * 下書きの点は打つたびに短いほうへ置かれる (`placedShortWay`) ので、残るのはちょうど 180 度の辺だけである。
   */
  LongEdge: 'long-edge',
  /** 世界を一周する輪郭を確定できない理由（面の追加と同じ）。 */
  ...CIRCLING_PROBLEM,
} as const;

export type RingRejectKind = (typeof RING_REJECT)[keyof typeof RING_REJECT];

/**
 * The outcome of a ring command: the new leaf + the new/changed vertex bodies the
 * confirm path must persist, OR a structured rejection (reason both
 * machine-enumerable AND mappable to a Japanese通知 — FR-115 / 教訓 5.26). The
 * rejection carries the validation result when geometry/alternation failed so the
 * UI can highlight the offending rings (同じ戻り値を共有 — 教訓 5.26).
 */
export type RingCommandResult =
  | {
      readonly status: typeof RING_COMMAND_STATUS.Ok;
      readonly feature: LeafFeature;
      /** Vertex bodies created or moved by this command (id → new body). */
      readonly vertices: readonly Vertex[];
      /**
       * 足した輪が引く、既にある頂点（配置のときに吸着した頂点。id も体も吸着先のまま）。{@link vertices} には入らない。
       * 確定はこの体を対象の地物の記録にだけ入れ、ほかの地物の記録は書き換えない（`FeatureSnapshot.reusedVertices`）。
       */
      readonly reusedVertices: readonly Vertex[];
      /** 左右の端まで描いた輪を、一周の輪郭に書き直したか（B665）。 */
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

// ---------------------------------------------------------------------------
// The shared validation gate (real-time AND pre-commit — 教訓 5.26)
// ---------------------------------------------------------------------------

/**
 * Validate a candidate shape against U07's COMBINED alternation + geometry checks,
 * the SINGLE function both real-time候補表示 and pre-commit拒否 share so the UI can
 * never let a shortcut / direct call / undo confirm a shape the live overlay would
 * have rejected (FR-25 / 教訓 5.26). Exposed so the UI can call it each interaction
 * with the exact return the commands gate on.
 */
export function validateCandidate(shape: Shape, store: VertexStore): RingValidationResult {
  return validateRingHierarchy(shape, store);
}

/**
 * Apply the candidate shape to the leaf only if it passes U07 validation. 世界の全部の国に一周の穴を足した形は、その線を
 * 外周にした書き方に直してから確かめる（技術方針 §6.27）。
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

// ---------------------------------------------------------------------------
// Add — hole (FR-22 穴作成モード)
// ---------------------------------------------------------------------------

/**
 * Find the DEEPEST territory ring whose solid contains `point` — the territory the
 * new hole should be punched into. Picks the one with the most parent-links
 * (deepest), so a click in an enclave that sits inside a hole punches the hole into
 * the enclave, not the outer territory. Returns undefined when no territory
 * contains the point (a hole has no parent → reject).
 *
 * `isPointInSolidFill` proves solidity; here we just need containment-by-territory,
 * so each territory is tested as the single-territory subshape of itself and its
 * direct holes.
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
 * Of the rings of `kind` that `contains` accepts, the one with the most parent-links
 * (the deepest); the first such in ring order on a tie. Undefined when none.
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

/**
 * Whether `point` lies strictly inside `ring`'s own boundary, ignoring any ring
 * nested in it. Reuses {@link isPointInSolidFill} over a single-ring probe shape —
 * the SAME predicate + coordinate pipeline (unwrap / quantize) every other
 * containment answer in this unit comes from, so no second inside/outside rule is
 * introduced (単一の真実源 §4).
 */
function ringContainsPoint(ring: Ring, store: VertexStore, point: WorldCoordinate): boolean {
  return isPointInSolidFill(createShape([toTopLevel(ring)]), store, point);
}

/**
 * The DEEPEST HOLE ring whose void contains `point`, or undefined when the point is
 * in no hole of this face. This is the parent an ENCLAVE drawn inside a hole must
 * take: FR-24's invariant is 領土→穴→領土→…, so a territory ring sitting in a hole is
 * that hole's CHILD, never a second top-level territory (as a top-level ring it would
 * overlap the outer territory and be rejected as enclaves-overlap). Deepest wins so a
 * hole punched into an enclave claims a point over the outer territory's hole.
 */
function enclosingHoleFor(
  shape: Shape,
  store: VertexStore,
  point: WorldCoordinate,
): Ring | undefined {
  return deepestRingContaining(shape, RING_KIND.Hole, (ring) => ringContainsPoint(ring, store, point));
}

/** A copy of `ring` re-rooted as top-level, for single-territory containment probes. */
function toTopLevel(ring: Ring): TerritoryRing {
  return createTerritoryRing(ring.id, ring.vertexIds, undefined, ring.circlingSide);
}

/** The direct hole children of `ringId` (each already parented onto it), for a subshape probe. */
function directHolesOf(shape: Shape, ringId: RingId): readonly Ring[] {
  return childrenOf(shape, ringId).filter((r) => r.kind === RING_KIND.Hole);
}

/** Parent-link depth of a ring (top-level = 0). Used to pick the deepest container. */
function parentDepthOf(shape: Shape, ring: Ring): number {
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
 * 描いた輪そのものを確定できない理由。確定できるなら null。頂点を採番する前に断る（教訓 5.22 確定までの非破壊）。
 * 経度の差が 180 度以上の辺（N-51、技術方針 §6.8）は、世界を一周する輪郭では、読むときに途中の点が足されている。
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
 * Add a HOLE ring to the target leaf (FR-22 穴作成モード / FR-23). The hole's parent
 * is the deepest territory whose solid contains the FIRST drafted vertex; the role
 * + parent placement satisfies U07's alternation, which is then re-checked by the
 * shared validation gate (教訓 5.26). Mints one vertex per drafted coordinate via
 * the injected ports (redo restores the same ids — 教訓 5.20). Adds NO feature and
 * NO anchor (FR-23 受け入れ基準 2). Rejects with a structured reason on < 3 points,
 * no enclosing territory, or a hierarchy violation.
 *
 * `shares` は `vertices` と同じ順で、その点が吸着した既存の頂点（{@link mintRingVertices}）。`circlingSide` は、世界を
 * 一周する穴の極の側（普通の穴なら渡さない）。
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

// ---------------------------------------------------------------------------
// Add — enclave / 飛び地 (FR-22 飛び地作成モード) — the mirror of addHole
// ---------------------------------------------------------------------------

/**
 * Add an ENCLAVE (飛び地) ring to the target leaf (FR-22 飛び地作成モード / FR-23).
 * An enclave is a separate territory ring of the SAME face, placed by WHERE the
 * first drafted vertex fell — the mirror of {@link addHole}'s parent lookup:
 *   - clear of the face ⇒ a TOP-LEVEL territory (a detached 飛び地);
 *   - inside one of the face's HOLES ⇒ that hole's CHILD territory, which is what
 *     FR-24's 領土→穴→領土 alternation calls for (a top-level ring there would sit
 *     inside the outer territory and be rejected as enclaves-overlap, making the
 *     structure unconstructible).
 * The role + containment + non-overlap are re-checked by the shared validation gate
 * (FR-25 飛び地非重複 / 教訓 5.26). Mints one vertex per drafted coordinate. Adds NO
 * feature and NO anchor (FR-23). Implemented and tested in its own right (教訓 2.10 —
 * neither member of the対概念 is skipped).
 *
 * `shares` と `circlingSide` は {@link addHole} と同じ。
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
 * Dispatch an add to the hole / enclave command by the auto-classified mode. The
 * caller passes the mode decided at first click ({@link classifyFirstClick}); we
 * also assert it against the drafted first vertex so the two branches stay the
 * complete partition (対概念 — 教訓 2.10). Both members are always reachable.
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
 * 足した輪と同じ親 `parent` を持つ輪のうち、書き直した形の内側の輪 `inner` に収まるものを、その子にする。帯の形の穴の向こう側に
 * もとからある穴は、中の飛び地の穴になる（領土→穴→領土の並び。FR-24）。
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
 * 東の端と西の端が重なる輪を、一周の輪郭に書き直した形（B665、技術方針 §6.27）。重ならなければ null。一周の輪の中に入れる帯は、
 * 入れる先 `parent` と同じ極の側へ広がる並びにする。入れる先が普通の輪なら、一周の輪は収まらないので書き直さない。自分と交わる
 * 輪と両方の極に触れる輪も、書き直さずに今までの検査へ渡す。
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

// ---------------------------------------------------------------------------
// Delete — hole ring / territory ring (FR-24) — explicit mirror commands
// ---------------------------------------------------------------------------

export const RING_DELETE_OUTCOME = {
  /** The face survives with the ring removed + descendants re-organized. */
  FeatureSurvives: 'feature-survives',
  /** The deletion left no territory ring → the whole leaf is deleted. */
  FeatureDeleted: 'feature-deleted',
  /** The command was rejected. */
  Rejected: 'rejected',
} as const;

/**
 * Delete an entire HOLE ring from the target leaf, delegating the子リング付け替え +
 * 交互構造維持 to U07's {@link deleteRingAndReorganize} (FR-24). The whole delete +
 * reorganize is ONE pure transition whose return value alone captures the
 * after-state, so the confirm layer can make it ONE undo unit (FR-24 / 教訓 5.20).
 * Rejected when the leaf would be left with no territory ring? No — a hole removal
 * never removes the last territory, so a survives result always carries a leaf with
 * ≥1 territory; we still gate by U07 validation (教訓 5.26).
 *
 * 対概念 (教訓 2.10): this is the hole half of the delete pair; {@link deleteTerritoryRing}
 * is the territory half. Both are implemented + tested; neither is "同様" skipped.
 */
export function deleteHoleRing(
  feature: LeafFeature,
  holeRingId: RingId,
  store: VertexStore,
): RingDeleteOutcome {
  return deleteRingCommand(feature, holeRingId, store, RING_KIND.Hole);
}

/**
 * Delete an entire TERRITORY (enclave) ring from the target leaf, delegating the
 * 子リング付け替え (its holes removed, grand-child enclaves lifted) to U07's
 * {@link deleteRingAndReorganize} (FR-24). When the removed territory was the
 * leaf's LAST territory the face can hold no area → the whole leaf is deleted
 * (FeatureDeleted), exactly as a vertex-delete that empties the territories does.
 * One pure transition = one undo unit (FR-24).
 *
 * 対概念 (教訓 2.10): the territory half of the delete pair, mirror of
 * {@link deleteHoleRing}.
 */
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
 * 世界を一周する海岸線の外側の海を削除する（FR-24、技術方針 §6.27）。海に面した海岸線を全部外し、外周を世界の全部にする。
 * 海の中の飛び地は、穴を削除したときと同じく国の土地に含まれ、飛び地と領土の穴は、新しい外周の穴として残る。一周の穴が
 * 残れば、その線が外周になる。一周する海岸線が無い面では、削除する海が無いので断る。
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

/** Shared body of the two delete commands: assert the ring exists with the
 * expected kind, run U07 reorganization, then decide survive / delete-feature. */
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
    // No territory left → the leaf cannot define an area; delete the whole face
    // (mirrors edit-ops' leaf-with-no-territory deletion — 教訓 5.18 explicit value).
    return { kind: RING_DELETE_OUTCOME.FeatureDeleted };
  }

  return survivingOutcome(feature, shape, store);
}

/** 輪を削除した後の形が正しければ、その形の面。正しくなければ断る。 */
function survivingOutcome(feature: LeafFeature, shape: Shape, store: VertexStore): RingDeleteOutcome {
  const validation = validateCandidate(shape, store);
  if (!validation.valid) {
    return { kind: RING_DELETE_OUTCOME.Rejected, reason: RING_REJECT.HierarchyInvalid, validation };
  }
  return { kind: RING_DELETE_OUTCOME.FeatureSurvives, feature: withLeafShape(feature, shape) };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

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
 * その点が吸着した既存の頂点が、いまの頂点表（`store`）でも同じ点にあれば、その頂点といまの体を返す。配置した後に
 * 記録が変わって吸着先の頂点が存在しなくなった・動いたときは、共有しない（その点は配置した座標の新しい頂点になる。
 * 地物の追加が保存のときに確かめるのと同じ。`ui/add/useAddTool.ts` の `withLiveShares`）。
 *
 * 「動いていないか」は継ぎ目をまたいで同じ点と読み（教訓 5.107）、輪が引く体はいまの記録の表記のままにする
 * （同じ id の体の表記を、同じ年の記録の間で割らない）。
 */
function liveShare(share: RingVertexShare | null, store: VertexStore): RingVertexShare | null {
  if (share === null) return null;
  const held = getVertex(store, share.vertexId);
  return held !== undefined && samePointAcrossSeam(held.coordinate, share.bodyCoordinate)
    ? { vertexId: held.id, bodyCoordinate: held.coordinate }
    : null;
}

/**
 * 配置した座標ごとに、輪が引く頂点を決める（決まりは地物の追加と同じ {@link vertexOfPlacement}）。既存の頂点へ吸着した点
 * は、その頂点を採番し直さずに引く。吸着していない点は採番する。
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

export { classifyFirstClick };
