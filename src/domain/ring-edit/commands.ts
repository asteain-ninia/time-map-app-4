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

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { hasLongEdge } from '../geo/long-edge';
import { storedCoordinate } from '../geo/seam';
import type { GeoRing } from '../geometry/index';
import {
  withLeafShape,
  type LeafFeature,
} from '../feature';
import type { RingId, VertexId } from '../ids';
import {
  createHoleRing,
  createShape,
  createTerritoryRing,
  RING_KIND,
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
import { createVertex, setVertex, type Vertex, type VertexStore } from '../vertex';
import {
  classifyFirstClick,
  isPointInSolidFill,
  onBranchOfRing,
  resolveRing,
  strictlyOutsideRing,
  RING_ADD_MODE,
  type RingAddMode,
} from './auto-mode';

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
   */
  LongEdge: 'long-edge',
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
    }
  | {
      readonly status: typeof RING_COMMAND_STATUS.Rejected;
      readonly reason: RingRejectKind;
      readonly validation?: RingValidationResult;
    };

function ok(feature: LeafFeature, vertices: readonly Vertex[]): RingCommandResult {
  return { status: RING_COMMAND_STATUS.Ok, feature, vertices };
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
 * 描かれたリングに「1 辺で経度 180 度以上を渡る辺」があるか (N-51 / 技術方針 §6.8)。
 *
 * 渡ってくる `vertices` は下書き (draft.vertices) が持つ **画面由来の連続経度** の列なので、
 * そのまま述語へ掛けてよい。代表値 ([-180,180) へ畳んだ値) の列に掛けると、正常な日付
 * 変更線またぎ (179° → −179°) が 358° と出て誤爆する。リングは必ず閉じるので閉じる辺
 * (最後 → 先頭) も見る。判定そのものは `domain/geo/long-edge.ts` の 1 本だけを呼ぶ
 * (教訓 5.29 単一真実源) — 穴と飛び地の双方が同じ 1 本を通る。
 *
 * `container` は、新しい輪が内側に収まらなければならない輪（穴なら領土、穴の中の飛び地なら穴）の連続の座標。
 * その幅が経度 180 度未満なら、内側に長い辺は引けず、内側の点の居場所は画面の周によらず 1 つに決まる。だから
 * 画面の列に長い辺があっても、その輪と同じ周へ寄せた列に無ければ断らない（［0度中心］で日付変更線をまたぐ輪を
 * 地図の左右の端に分けて打った形。［180度中心］で打った形と同じ記録になる）。最上位の飛び地（収まる先が無い）と、
 * 幅が 180 度以上の輪の中では、描いたとおりの広い輪と、日付変更線をまたぐ狭い輪を見分けられない。寄せて通すと、
 * 描いた側と反対側の土地を黙って記録しうるので、画面の列だけで見る。
 *
 * 穴あけの範囲と分割の分断線も同じ 1 本で見る（B542。分断線は開いた列なので `closed` が偽になり、`container` には
 * 面の全部の点を渡す）。
 */
export function hasUnsavableLongEdge(
  vertices: readonly WorldCoordinate[],
  container: GeoRing | undefined,
  closed = true,
): boolean {
  if (!hasLongEdge(vertices, closed)) return false;
  if (container === undefined) return true;
  const lons = container.map((c) => c.lon);
  const width = [createCoordinate(Math.min(...lons), 0), createCoordinate(Math.max(...lons), 0)];
  if (hasLongEdge(width, false)) return true;
  return hasLongEdge(vertices.map((c) => onBranchOfRing(c, container)), closed);
}

/** 輪の連続の座標。輪が無い・解けないときは undefined。 */
function loopOf(ring: Ring | undefined, store: VertexStore): GeoRing | undefined {
  return ring === undefined ? undefined : resolveRing(store, ring);
}

/** Apply the candidate shape to the leaf only if it passes U07 validation. */
function commitIfValid(
  feature: LeafFeature,
  shape: Shape,
  store: VertexStore,
  newVertices: readonly Vertex[],
): RingCommandResult {
  const validation = validateCandidate(shape, store);
  if (!validation.valid) return reject(RING_REJECT.HierarchyInvalid, validation);
  return ok(withLeafShape(feature, shape), newVertices);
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
 * 穴あけの範囲が収まる領土の連続の座標（{@link hasUnsavableLongEdge} の `container`）。点のどれかが中身の
 * 内側にある領土を、打った順に探す。どの点も内側に無ければ（辺から辺へ渡した範囲）、全部の点が縁に乗る領土。
 */
export function territoryHoldingDrawing(
  shape: Shape,
  store: VertexStore,
  vertices: readonly WorldCoordinate[],
): GeoRing | undefined {
  for (const point of vertices) {
    const territory = enclosingTerritoryFor(shape, store, point);
    if (territory !== undefined) return loopOf(territory, store);
  }
  const touched = deepestRingContaining(shape, RING_KIND.Territory, (ring) => {
    const geo = resolveRing(store, ring);
    return geo !== undefined && vertices.every((point) => !strictlyOutsideRing(point, geo));
  });
  return loopOf(touched, store);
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

/** 点のどれかが縁より内側にある、最も深い輪（穴を先に見る）。縁に触れるだけの輪は数えない。 */
function ringHoldingAnyOf(shape: Shape, store: VertexStore, vertices: readonly WorldCoordinate[]): Ring | undefined {
  const holdsAny = (ring: Ring): boolean => vertices.some((point) => ringContainsPoint(ring, store, point));
  return deepestRingContaining(shape, RING_KIND.Hole, holdsAny) ?? deepestRingContaining(shape, RING_KIND.Territory, holdsAny);
}

/** A copy of `ring` re-rooted as top-level, for single-territory containment probes. */
function toTopLevel(ring: Ring): TerritoryRing {
  return createTerritoryRing(ring.id, ring.vertexIds);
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

/**
 * Add a HOLE ring to the target leaf (FR-22 穴作成モード / FR-23). The hole's parent
 * is the deepest territory whose solid contains the FIRST drafted vertex; the role
 * + parent placement satisfies U07's alternation, which is then re-checked by the
 * shared validation gate (教訓 5.26). Mints one vertex per drafted coordinate via
 * the injected ports (redo restores the same ids — 教訓 5.20). Adds NO feature and
 * NO anchor (FR-23 受け入れ基準 2). Rejects with a structured reason on < 3 points,
 * no enclosing territory, or a hierarchy violation.
 */
export function addHole(
  feature: LeafFeature,
  vertices: readonly WorldCoordinate[],
  store: VertexStore,
  ids: RingIdPorts,
): RingCommandResult {
  if (vertices.length < 3) return reject(RING_REJECT.TooFewVertices);
  const first = vertices[0];
  if (first === undefined) return reject(RING_REJECT.TooFewVertices);
  const parent = enclosingTerritoryFor(feature.shape, store, first);
  // N-51 / 技術方針 §6.8: 保存できない形は頂点を採番する前に断る (教訓 5.22 確定までの非破壊)。
  if (hasUnsavableLongEdge(vertices, loopOf(parent, store))) return reject(RING_REJECT.LongEdge);
  if (parent === undefined) return reject(RING_REJECT.NoEnclosingTerritory);

  const built = mintRingVertices(vertices, ids);
  const holeRing = createHoleRing(ids.nextRingId(), built.vertexIds, parent.id);
  const shape = createShape([...feature.shape.rings, holeRing]);
  const nextStore = withVertices(store, built.vertices);
  return commitIfValid(feature, shape, nextStore, built.vertices);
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
 */
export function addEnclave(
  feature: LeafFeature,
  vertices: readonly WorldCoordinate[],
  ids: RingIdPorts,
  store: VertexStore,
): RingCommandResult {
  if (vertices.length < 3) return reject(RING_REJECT.TooFewVertices);
  const first = vertices[0];
  if (first === undefined) return reject(RING_REJECT.TooFewVertices);
  const parentHole = enclosingHoleFor(feature.shape, store, first);
  // N-51 / 技術方針 §6.8: 穴と同じ関門を飛び地にも通す (対概念を漏らさない — 教訓 2.10)。
  // 最初の点が縁の真上なら `parentHole` は無いが、ほかの点が内側にある輪があれば、描いた所はその輪で決まる
  // （その形は下の検査が階層の不正として断る。地図の左右の端に分けて打っても、続けて打っても同じ理由になる）。
  const container = parentHole ?? ringHoldingAnyOf(feature.shape, store, vertices);
  if (hasUnsavableLongEdge(vertices, loopOf(container, store))) return reject(RING_REJECT.LongEdge);
  const built = mintRingVertices(vertices, ids);
  const enclaveRing =
    parentHole === undefined
      ? createTerritoryRing(ids.nextRingId(), built.vertexIds)
      : createTerritoryRing(ids.nextRingId(), built.vertexIds, parentHole.id);
  const shape = createShape([...feature.shape.rings, enclaveRing]);
  const nextStore = withVertices(store, built.vertices);
  return commitIfValid(feature, shape, nextStore, built.vertices);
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
): RingCommandResult {
  switch (mode) {
    case RING_ADD_MODE.Hole:
      return addHole(feature, vertices, store, ids);
    case RING_ADD_MODE.Enclave:
      return addEnclave(feature, vertices, ids, store);
  }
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

  const validation = validateCandidate(shape, store);
  if (!validation.valid) {
    return { kind: RING_DELETE_OUTCOME.Rejected, reason: RING_REJECT.HierarchyInvalid, validation };
  }
  return { kind: RING_DELETE_OUTCOME.FeatureSurvives, feature: withLeafShape(feature, shape) };
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

interface MintedRing {
  readonly vertices: Vertex[];
  readonly vertexIds: VertexId[];
}

/** Mint one vertex body per drafted coordinate (ids from the injected ports). */
function mintRingVertices(coords: readonly WorldCoordinate[], ids: RingIdPorts): MintedRing {
  const vertices: Vertex[] = [];
  const vertexIds: VertexId[] = [];
  for (const c of coords) {
    const id = ids.nextVertexId();
    // 保存の形に畳む（B113）。輪は隣り合う頂点の最短の向きでつなぐので形は変わらない。
    vertices.push(createVertex(id, storedCoordinate(c)));
    vertexIds.push(id);
  }
  return { vertices, vertexIds };
}

/** A vertex store with the given bodies set (immutable copy). */
function withVertices(store: VertexStore, vertices: readonly Vertex[]): VertexStore {
  let next = store;
  for (const v of vertices) next = setVertex(next, v);
  return next;
}

export { classifyFirstClick };
