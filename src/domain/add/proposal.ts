// U23 — add edit-proposal assembly (FR-76 / FR-59 / FR-77 / FR-39 / 教訓 5.15 /
// 5.16 / 5.19).
//
// Pure domain logic that assembles the INDIVISIBLE edit proposal handed to U13
// (spec §追加編集案): the new feature's first anchor as ONE complete-state
// snapshot — shape + attributes + color + parent linkage + the new vertices —
// keyed at the current timeline time as the anchor start. The proposal is built
// as a single value (FR-59 一体性): attributes / shape / parent are NEVER split
// into separate commands.
//
// 教訓 5.15 / 5.16: the anchor start is the UI-context CURRENT TIME (a full
// TimePoint value), NOT the system clock and NOT a decomposed year/month/day —
// the caller passes the complete `TimePoint` straight through.
//
// What this module does NOT do (spec §やらないこと): it does not run U13, detect
// conflicts, or mutate any shared state. It produces a value; the UI hands it to
// U13's `startProcess`. Vertex / feature ID minting is delegated to the injected
// id services so the proposal stays pure and deterministic (NFR 5.8 / 教訓 5.20).

import { ADD_TOOL_KIND } from './session';
import {
  createEditProposal,
  type EditProposal,
} from '../consistency/types';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  newFeatureOptional,
  type Feature,
  type NewFeatureProperties,
} from '../feature';
import { storedCoordinate } from '../geo/seam';
import { asFeatureId, asRingId, asVertexId, type FeatureId, type RingId, type VertexId } from '../ids';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide, type Ring, type Shape } from '../ring';
import type { TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { WorldCoordinate } from '../coordinate';

import {
  PARENT_SELECTION_KIND,
  type ParentSelection,
} from './session';
import { draftCoordinates, type DraftHole, type ShapeDraft } from './shape-draft';

// --- The U23 snapshot (opaque to U13; spec §追加編集案) ----------------------

/**
 * The complete first-anchor snapshot for an added feature (spec §追加編集案,
 * FR-59). It bundles, as ONE value:
 *   - `feature`: the new feature (point / line / leaf) with its attributes,
 *     color, vertex/ring references AND parent linkage already applied,
 *   - `vertices`: every newly-minted vertex the feature references (教訓 5.20:
 *     undo info must capture dependent data; the snapshot is plain data),
 *   - `sharedCandidateIds`: for each new vertex that snapped onto an existing
 *     vertex, the existing feature id to share with (FR-30〜33). Empty when no
 *     placement snapped. This is advisory data the host's U13 port uses to wire
 *     shared vertices in the SAME undo unit; it is opaque to U13's orchestrator.
 *
 * U13 never reads inside this snapshot — it forwards it through its ports
 * (技術方針 / U13 contract). It is the `Snapshot` type parameter of
 * {@link EditProposal}.
 */
export interface AddSnapshot {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
  /** New-vertex-id → existing feature id to share with (FR-30〜33). */
  readonly sharedCandidateIds: ReadonlyMap<VertexId, FeatureId>;
  /** 左右の端がつながる面を、一周の輪郭に書き直したか（B665）。確定した後に知らせる。 */
  readonly endsJoined?: true;
  /** 上位領域の土地だけに切り取ったことを確定後に知らせる。 */
  readonly cropped?: true;
}

/** The fully-typed proposal this unit produces for U13. */
export type AddProposal = EditProposal<AddSnapshot>;

// --- ID minting ports (injected; pure & deterministic) ----------------------

/**
 * Minimal ID services the assembly needs. Injected so the proposal is built
 * without hidden global state and is deterministic under test (NFR 5.8 / 教訓
 * 5.37). The host backs these with U03's `nextRawId` + the branded constructors.
 */
export interface AddIdPorts {
  /** Mint a fresh feature id (not colliding with any existing feature). */
  readonly nextFeatureId: () => FeatureId;
  /** Mint a fresh vertex id (not colliding with any existing vertex). */
  readonly nextVertexId: () => VertexId;
}

// --- Parent linkage (FR-77 / FR-39) -----------------------------------------

/**
 * Resolve the optional `parentId` to attach to the new feature from the parent
 * selection (FR-77). Both 親なし (TopLevel) and Unset map to NO parent =
 * top-level (FR-39 最上位フラグ真 ⇔ 親領域なし同値: a feature with no parentId IS
 * top-level — there is no separate flag, so 親なし is simply the absence of a
 * parent). Only an explicit Parent selection yields a parentId. For point / line
 * the selection is always Unset → no parent.
 */
export function resolveParentId(parent: ParentSelection): FeatureId | undefined {
  return parent.kind === PARENT_SELECTION_KIND.Parent ? parent.parentId : undefined;
}

// --- Feature + vertex construction ------------------------------------------

interface BuiltGeometry {
  readonly vertices: Vertex[];
  readonly vertexIds: VertexId[];
  readonly sharedCandidateIds: Map<VertexId, FeatureId>;
}

/**
 * Mint a vertex per draft coordinate, recording any shared-candidate linkage.
 *
 * **吸着した頂点は採番しない（増分 3、FR-30〜33）**。このリポジトリで「頂点を共有して
 * いる」とは **2 つの地物が同じ `VertexId` を参照している**ことなので、吸着先の既存の
 * 頂点 id（`placed.sharedVertexId`）があるときは **新しく採番せずにその id をそのまま
 * 使う**。こうすると新しい地物と隣の地物が同じ id を指すことになり、あとでどちらかの
 * 角を動かすと（`applyMovedVerticesToHistories` が同じ id を挙げる全履歴へ新しい座標を
 * 配るので）**もう一方も追随する** ―― 境界が裂けない。
 *
 * 頂点の**体**（座標）は共有の場合も `vertices` に入れる。新しい地物の錨のスナップショットは
 * 「その時点の全体の写し」なので、参照している頂点の体が入っていないと読み直しの整合
 * チェックに引っかかる。座標は吸着元からそのまま写した値なので、同じ id の 2 つの体は
 * 必ず一致する（食い違いようがない）。
 *
 * **周回をそろえる（増分 3 の手直し A2）**。吸着した頂点の体は相手の周回のまま入れる
 * しかない（同じ id を指す 2 つの地物の体が食い違ってはいけない）。ところが下書きの座標は
 * 「押した場所と同じ周回」に寄せてあるので、日付変更線の向こうで描いていると
 * **吸着した 1 点だけが 360 度離れた値**になり、保存されるリングの中に 360 度の飛びが入る。
 * 読み込み側はリングごとに連続へ戻すので形そのものは復元されるが、**当たり判定のように
 * 生のリングをそのまま多角形として扱う経路**では別の形に見えてしまう（バグ狩り #1）。
 * そこで **吸着した頂点の体を基準に、吸着していない頂点の体を同じ周回へ丸ごと寄せる**。
 * こうすると保存されるリングは飛びの無い連続な列になり、共有頂点の体は 1 ビットも動かない。
 */
/**
 * 配置した 1 点が引く頂点（id と体）。地物の追加と、穴・飛び地の追加（`ring-edit/commands.ts`）が同じこの 1 本で決める。
 *
 * - 既存の頂点へ吸着した点（`sharedVertexId` がある）は、採番せずにその id を使う（＝共有になる）。体は吸着先の
 *   保存されている座標（`sharedVertexCoordinate`）のまま（同じ id を指す 2 つの地物の体が食い違うと、読み込みの
 *   整合チェックが咎める）。
 * - 吸着していない点は採番し、保存の形に畳む（B113）。リングは隣り合う頂点を最短の向きでつなぐので形は変わらず、
 *   周回が違う体が混ざっても 360 度の飛びとは読まれない。
 */
export function vertexOfPlacement(
  coordinate: WorldCoordinate,
  sharedVertexId: VertexId | null | undefined,
  sharedVertexCoordinate: WorldCoordinate | null | undefined,
  nextVertexId: () => VertexId,
): Vertex {
  const id = sharedVertexId != null ? sharedVertexId : nextVertexId();
  return createVertex(id, sharedVertexCoordinate ?? storedCoordinate(coordinate));
}

function buildGeometry(draft: ShapeDraft, ids: AddIdPorts): BuiltGeometry {
  const coords = draftCoordinates(draft);
  const vertices: Vertex[] = [];
  const vertexIds: VertexId[] = [];
  const sharedCandidateIds = new Map<VertexId, FeatureId>();
  draft.vertices.forEach((placed, index) => {
    const coordinate = coords[index];
    // coords is derived 1:1 from draft.vertices, so `coordinate` is always present;
    // guard for noUncheckedIndexedAccess.
    if (coordinate === undefined) return;
    const shared = placed.sharedCandidateId;
    // 吸着した頂点は既存の id と体を使い回す（＝共有になる）。していなければ採番する。
    const vertex = vertexOfPlacement(coordinate, placed.sharedVertexId, placed.sharedVertexCoordinate, ids.nextVertexId);
    vertices.push(vertex);
    vertexIds.push(vertex.id);
    if (shared != null) {
      sharedCandidateIds.set(vertex.id, shared);
    }
  });
  return { vertices, vertexIds, sharedCandidateIds };
}

function shapeOfFace(
  vertexIds: readonly VertexId[],
  nextRingId: () => RingId,
  circlingSide: PoleSide | undefined,
  holes: readonly DraftHole[],
): Shape {
  const outerId = nextRingId();
  let from = vertexIds.length - holes.reduce((sum, { vertexCount }) => sum + vertexCount, 0);
  const rings: Ring[] = [createTerritoryRing(outerId, vertexIds.slice(0, from), undefined, circlingSide)];
  for (const hole of holes) {
    rings.push(createHoleRing(nextRingId(), vertexIds.slice(from, from + hole.vertexCount), outerId, hole.circlingSide));
    from += hole.vertexCount;
  }
  return createShape(rings);
}

/**
 * 左右の端がつながって一周の輪郭に書き直した面（B665）の、記録される形と頂点。書き直していなければ undefined。
 * 上位領域の既定値を決めるため、保存前に土地を測る際に使う。番号は仮のもの。
 */
export function joinedFaceShape(draft: ShapeDraft): { readonly shape: Shape; readonly vertices: VertexStore } | undefined {
  if (draft.kind !== ADD_TOOL_KIND.Face || draft.joinedHoles === undefined) return undefined;
  let n = 0;
  const { vertices, vertexIds } = buildGeometry(draft, {
    nextFeatureId: () => asFeatureId('drawn'),
    nextVertexId: () => asVertexId(`drawn-v${String((n += 1))}`),
  });
  const shape = shapeOfFace(vertexIds, () => asRingId(`drawn-r${String((n += 1))}`), draft.circlingSide, draft.joinedHoles);
  return { shape, vertices: createVertexStore(vertices) };
}

// --- Public: assemble the proposal ------------------------------------------

export interface AssembleProposalInput {
  readonly draft: ShapeDraft;
  readonly properties: NewFeatureProperties;
  readonly parent: ParentSelection;
  /** The current timeline time — the anchor start (教訓 5.15 / 5.16). */
  readonly currentTime: TimePoint;
  readonly ids: AddIdPorts;
  /**
   * Mint a fresh ring id (face only). Injected like the other id ports; omitted
   * for point/line where no ring is needed.
   */
  readonly nextRingId?: () => RingId;
}

/**
 * Assemble the indivisible {@link AddProposal} for U13 (spec §保存・錨確定,
 * FR-59 / FR-76). Steps, all in ONE value:
 *   1. mint vertices for the draft coordinates (recording shared-vertex links),
 *   2. build the new feature of the draft's kind, with attributes / color /
 *      optional kindLabel and (face only) the resolved parentId (FR-77 / FR-39),
 *   3. wrap it as the first-anchor snapshot,
 *   4. key the proposal at the current timeline time (教訓 5.15 / 5.16).
 *
 * The returned proposal's `featureId` is the new feature's id, so the host can
 * re-resolve selection from it after commit (教訓 5.11). For a face, `nextRingId`
 * MUST be supplied (a leaf needs a ring id); a missing ring-id port for a face
 * throws an internal error rather than building an invalid shape.
 */
export function assembleAddProposal(input: AssembleProposalInput): AddProposal {
  const { draft, properties, parent, currentTime, ids } = input;
  const geometry = buildGeometry(draft, ids);
  const featureId = ids.nextFeatureId();

  const feature = buildFeature(
    draft,
    featureId,
    properties,
    geometry.vertexIds,
    parent,
    input.nextRingId,
  );

  const snapshot: AddSnapshot = {
    feature,
    vertices: geometry.vertices,
    sharedCandidateIds: geometry.sharedCandidateIds,
    ...(draft.kind === ADD_TOOL_KIND.Face && draft.joinedHoles !== undefined ? { endsJoined: true } : {}),
  };
  return createEditProposal(featureId, currentTime, snapshot);
}

function buildFeature(
  draft: ShapeDraft,
  featureId: FeatureId,
  properties: NewFeatureProperties,
  vertexIds: readonly VertexId[],
  parent: ParentSelection,
  nextRingId: (() => RingId) | undefined,
): Feature {
  // 上位領域を持つのは面情報だけ（FR-34）。
  const pointLineOptional = newFeatureOptional(undefined, properties.kindLabel);
  switch (draft.kind) {
    case ADD_TOOL_KIND.Point: {
      const vid = vertexIds[0];
      if (vid === undefined) {
        throw new Error('U23: point proposal has no vertex (internal inconsistency)');
      }
      return createPointFeature(featureId, properties.attributes, properties.color, vid, pointLineOptional);
    }
    case ADD_TOOL_KIND.Line:
      return createLineFeature(
        featureId,
        properties.attributes,
        properties.color,
        vertexIds,
        pointLineOptional,
      );
    case ADD_TOOL_KIND.Face: {
      if (nextRingId === undefined) {
        throw new Error('U23: face proposal requires a ring-id port (internal inconsistency)');
      }
      const shape = shapeOfFace(vertexIds, nextRingId, draft.circlingSide, draft.joinedHoles ?? []);
      return createLeafFeature(
        featureId,
        properties.attributes,
        properties.color,
        shape,
        newFeatureOptional(resolveParentId(parent), properties.kindLabel),
      );
    }
  }
}
