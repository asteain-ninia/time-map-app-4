// U11: shared-vertex system — value-object + ID-reference sharing, group
// derivation (reverse index), the unshare command, the zero-length-edge judgement,
// unshare auto-resharing suppression, and the vertex-remap / shared-edge-cut
// shapes split and merge hand over. (FR-30 / FR-32 / FR-33 / FR-95)
//
// 共有にする（吸着）・共有頂点の連動した移動・分割と合体での共有の引き継ぎ・共有辺の途中の切断は、
// 編集の確定（`editing/` の `apply-proposal.ts`・`apply-carve-proposal.ts`・`apply-merge-proposal.ts`・`vertex-remap-snap.ts`）と頂点の付け替え（`editing/shape-neutral-vertex.ts`）が
// プロジェクトの歴史の上で行う。ここに残るのは、その年の断面の上の導出と共有解除だけである。
//
// LAYER: pure `domain` logic. No React / Electron / Canvas / RBush /
// polygon-clipping import. The unshare command consumes an already-chosen shape reference
// (the right-click menu decides which one).
//
// SINGLE SOURCE OF TRUTH (技術方針 R6 / 開発ガイド §4): vertex coordinates live
// in exactly one VertexStore; rings (面情報) and line paths (線情報) reference
// vertices by ID only. "Sharing" === one VertexId referenced by ≥2 distinct
// shape references. The shared-vertex group is NEVER a stored entity; it is
// DERIVED at runtime from the reverse index, and every consumer (the shared-vertex
// marker, the unshare menu and command, the four-colour adjacency) uses that one
// derivation (ドリフト防止 / 教訓5.30 過少共有の戒め).

import { samePointAcrossSeam } from './geo/seam';
import { nextRawId, type IdGeneratorState, type TimeSource } from './id-generator';
import { asVertexId, stringTupleKey, type FeatureId, type VertexId } from './ids';
import { createVertex, getVertex, setVertex, type VertexStore } from './vertex';

// ---------------------------------------------------------------------------
// Shape reference: which (feature, ring/path, position) cites a vertex.
// ---------------------------------------------------------------------------
//
// A vertex's shape references are the (feature, ring-or-path, list position)
// sites that hold its VertexId. Two distinct sites referencing one VertexId are
// a share. The "container" identifies a single ring (by RingId) of a leaf
// feature OR the path of a line feature.

/** The container of a vertex citation: one ring of a leaf, or a line's path. */
export type ShapeContainer =
  | { readonly kind: 'ring'; readonly featureId: FeatureId; readonly ringId: string }
  | { readonly kind: 'line'; readonly featureId: FeatureId };

/** A single citation of a vertex: a container plus the position in its ID list. */
export interface ShapeReference {
  readonly container: ShapeContainer;
  /** Index into the container's ordered vertexId list. */
  readonly position: number;
}

/** Stable string key identifying a container (for same-container detection). */
export function containerKey(container: ShapeContainer): string {
  return container.kind === 'ring'
    ? stringTupleKey(['ring', container.featureId, container.ringId])
    : stringTupleKey(['line', container.featureId]);
}

// ---------------------------------------------------------------------------
// State the commands operate on.
// ---------------------------------------------------------------------------
//
// This unit does not own the full app state (U03 does). It operates on the two
// pieces it needs as a single immutable value: the vertex store (the one
// coordinate source) and the container vertexId lists (the form references).
// Each container is keyed by containerKey -> ordered VertexId list. Commands
// return a new SharedVertexState; the input is never mutated (教訓5.17/5.22).

export interface SharedVertexState {
  readonly vertices: VertexStore;
  /** containerKey -> the container descriptor + its ordered vertexId list. */
  readonly containers: ReadonlyMap<string, ContainerEntry>;
}

export interface ContainerEntry {
  readonly container: ShapeContainer;
  readonly vertexIds: readonly VertexId[];
}

export function createSharedVertexState(
  vertices: VertexStore,
  containers: readonly ContainerEntry[],
): SharedVertexState {
  const map = new Map<string, ContainerEntry>();
  for (const entry of containers) {
    map.set(containerKey(entry.container), entry);
  }
  return { vertices, containers: map };
}

function withContainers(
  state: SharedVertexState,
  containers: ReadonlyMap<string, ContainerEntry>,
): SharedVertexState {
  return { vertices: state.vertices, containers };
}

function withVertices(state: SharedVertexState, vertices: VertexStore): SharedVertexState {
  return { vertices, containers: state.containers };
}

// ---------------------------------------------------------------------------
// Reverse index + group derivation (THE single derivation; §4.1).
// ---------------------------------------------------------------------------

/**
 * Build the reverse index: VertexId -> every ShapeReference citing it. This is
 * the single derivation every consumer of "which shapes cite this vertex" uses.
 * Order of references follows container iteration then position
 * (deterministic). `onlyVertices` limits the keys collected, never the containers or the order of references.
 */
export function buildReverseIndex(
  state: SharedVertexState,
  onlyVertices?: ReadonlySet<VertexId>,
): ReadonlyMap<VertexId, readonly ShapeReference[]> {
  const index = new Map<VertexId, ShapeReference[]>();
  for (const entry of state.containers.values()) {
    for (let position = 0; position < entry.vertexIds.length; position += 1) {
      const vid = entry.vertexIds[position];
      if (vid === undefined || (onlyVertices !== undefined && !onlyVertices.has(vid))) continue; // noUncheckedIndexedAccess discipline
      const ref: ShapeReference = { container: entry.container, position };
      const list = index.get(vid);
      if (list === undefined) index.set(vid, [ref]);
      else list.push(ref);
    }
  }
  return index;
}

/**
 * All shape references citing a vertex id (empty when the id is unreferenced).
 *
 * Each call builds the full reverse index (O(C·L) over all containers). When a
 * caller needs the references of MANY vertices of one state (e.g. a batch
 * unshare), build the index ONCE with `buildReverseIndex`
 * and pass it via `index` so the scan is not repeated per vertex (バグハント3:
 * referencesOf を頂点ごとに呼ぶと全コンテナを毎回走査する性能退行を回避).
 * Passing an index built from a DIFFERENT state is the caller's responsibility.
 */
export function referencesOf(
  state: SharedVertexState,
  vertexId: VertexId,
  index?: ReadonlyMap<VertexId, readonly ShapeReference[]>,
): readonly ShapeReference[] {
  return (index ?? buildReverseIndex(state)).get(vertexId) ?? [];
}

// ---------------------------------------------------------------------------
// The zero-length-edge judgement (FR-32).
// ---------------------------------------------------------------------------

/** 同じ id または経度の継ぎ目と量子化を考慮して同じ点なら、辺の長さは 0。 */
export function isZeroLengthVertexEdge(store: VertexStore, a: VertexId, b: VertexId): boolean {
  if (a === b) return true;
  const va = getVertex(store, a);
  const vb = getVertex(store, b);
  return va !== undefined && vb !== undefined && samePointAcrossSeam(va.coordinate, vb.coordinate);
}

// ---------------------------------------------------------------------------
// Command result type (§4.8 / 教訓5.23 — symmetric touched set).
// ---------------------------------------------------------------------------

export const SHARED_VERTEX_OUTCOME = {
  Applied: 'applied',
  Rejected: 'rejected',
} as const;

export const REJECT_REASON = {
  /** A referenced vertex / container is absent — malformed input. */
  NotFound: 'not-found',
} as const;

export type RejectReasonKind = (typeof REJECT_REASON)[keyof typeof REJECT_REASON];

/** What a command touched, for symmetric execute/undo/redo notification. */
export interface SharedVertexChange {
  readonly touchedVertexIds: ReadonlySet<VertexId>;
  readonly touchedFeatureIds: ReadonlySet<FeatureId>;
  readonly createdVertexIds: ReadonlySet<VertexId>;
  readonly deletedVertexIds: ReadonlySet<VertexId>;
}

export type SharedVertexResult =
  | {
      readonly status: typeof SHARED_VERTEX_OUTCOME.Applied;
      readonly state: SharedVertexState;
      readonly change: SharedVertexChange;
    }
  | {
      readonly status: typeof SHARED_VERTEX_OUTCOME.Rejected;
      readonly reason: RejectReasonKind;
      readonly message: string;
    };

function rejected(reason: RejectReasonKind, message: string): SharedVertexResult {
  return { status: SHARED_VERTEX_OUTCOME.Rejected, reason, message };
}

function featureIdOf(container: ShapeContainer): FeatureId {
  return container.featureId;
}

// ---------------------------------------------------------------------------
// Helper: rewrite a vertex id in a container's list (immutable).
// ---------------------------------------------------------------------------

function replaceIdInContainer(
  entry: ContainerEntry,
  position: number,
  newId: VertexId,
): ContainerEntry {
  const next = entry.vertexIds.slice();
  next[position] = newId;
  return { container: entry.container, vertexIds: next };
}

// ---------------------------------------------------------------------------
// §4.6 Unshare command.
// ---------------------------------------------------------------------------
//
// Split off ONE shape reference of a shared vertex into a fresh same-coordinate
// vertex (new id). Remaining references keep the original; once the original is
// cited only once it is a normal vertex by derivation. The newly minted id is
// returned (recorded for redo, never re-minted; 教訓5.20). Coordinate source is
// the original vertex (same coordinate), so the shape itself does not change.

export interface UnshareOptions {
  /**
   * Additional raw ids to EXCLUDE when minting the new vertex id. The mint already skips
   * ids present in this state's vertex store, but that store is only the CURRENT slice a
   * caller built — ids elsewhere in the project/history are NOT visible to it. A caller
   * that mints against a live project MUST pass the project-wide raw id set here so a
   * fresh id can never collide with an id effective at another time (教訓 5.37 重複チェック).
   * Membership-tested only; never mutated.
   */
  readonly reservedIds?: ReadonlySet<string>;
}

export interface UnshareResult {
  readonly result: SharedVertexResult;
  /** The freshly minted vertex id (only meaningful when applied). */
  readonly newVertexId?: VertexId;
  /** The advanced id-generator state (for the caller to thread forward). */
  readonly idState: IdGeneratorState;
}

export function unshareReference(
  state: SharedVertexState,
  vertexId: VertexId,
  reference: ShapeReference,
  idState: IdGeneratorState,
  now: TimeSource,
  options: UnshareOptions = {},
): UnshareResult {
  const original = getVertex(state.vertices, vertexId);
  if (original === undefined) {
    return {
      result: rejected(REJECT_REASON.NotFound, `unshare target ${vertexId} not in store`),
      idState,
    };
  }
  const key = containerKey(reference.container);
  const entry = state.containers.get(key);
  if (entry === undefined || entry.vertexIds[reference.position] !== vertexId) {
    return {
      result: rejected(
        REJECT_REASON.NotFound,
        `reference ${key}#${reference.position} does not cite ${vertexId}`,
      ),
      idState,
    };
  }

  // Mint a new id (skip ids already used as vertex ids AND any caller-supplied
  // project-wide reservation — the state's store is only the current slice, 教訓 5.37).
  const existing = new Set<string>();
  for (const id of state.vertices.byId.keys()) existing.add(id);
  if (options.reservedIds !== undefined) {
    for (const id of options.reservedIds) existing.add(id);
  }
  const generated = nextRawId('v', idState, now, existing);
  const newId = asVertexId(generated.value);
  const newVertex = createVertex(newId, original.coordinate);

  let next = withVertices(state, setVertex(state.vertices, newVertex));
  const containers = new Map(next.containers);
  containers.set(key, replaceIdInContainer(entry, reference.position, newId));
  next = withContainers(next, containers);

  return {
    result: {
      status: SHARED_VERTEX_OUTCOME.Applied,
      state: next,
      change: {
        touchedVertexIds: new Set([vertexId, newId]),
        touchedFeatureIds: new Set([featureIdOf(reference.container)]),
        createdVertexIds: new Set([newId]),
        deletedVertexIds: new Set(),
      },
    },
    newVertexId: newId,
    idState: generated.state,
  };
}

// ---------------------------------------------------------------------------
// §4.6.3 Auto-resharing suppression (judged purely; session holds the flag).
// ---------------------------------------------------------------------------
//
// After an unshare, the involved vertex must not immediately re-snap into a
// share until it has once moved beyond the snap distance. The flag itself lives
// in session state (not domain truth); this unit provides only the pure threshold rule:
// whether suppression should lift given this distance.

/**
 * Should suppression lift? It lifts once the vertex has moved strictly beyond
 * the snap distance (一度スナップ距離外へ離れたら解除). Distance and snap
 * distance are supplied by the caller (this unit does not compute screen-space
 * distance — that is U24's, §2.2).
 */
export function shouldLiftSuppression(
  movedDistance: number,
  snapDistance: number,
): boolean {
  return movedDistance > snapDistance;
}

// ---------------------------------------------------------------------------
// §4.7 Continuity (split / merge / shared-edge cut): the shapes they hand over.
// ---------------------------------------------------------------------------
//
// The transfer itself runs on the project's histories (`editing/apply-carve-proposal.ts`,
// `editing/apply-merge-proposal.ts`, `editing/vertex-remap-snap.ts`
// and `editing/shape-neutral-vertex.ts` repoint every citation through the remap and
// insert the cut vertex into the partner's edge, FR-95).

/** A mapping from an old vertex id to its successor (after split/merge). */
export type VertexRemap = ReadonlyMap<VertexId, VertexId>;
