import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { storedCoordinate } from '../geo/seam';
import { buildWorldPieceShape, createVertexPool, groupVerticesByKey, type PieceIdPorts } from '../piece-vertices';
import { createVertexStore } from '../vertex';
import { REUSE_ALWAYS, seedFromGroups } from '../vertex-reuse';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { combineWorldAreas } from '../world-ring/world-area-ops';
import { worldLandWithinRoundingOf } from '../world-ring/world-land';
import { ordinaryRing, type WorldArea } from '../world-ring/world-ring';
import { joinedFaceShape, type AddProposal } from './proposal';
import type { ShapeDraft } from './shape-draft';

export type LandCrop =
  | { readonly kind: 'cropped'; readonly area: WorldArea }
  | { readonly kind: 'empty' | 'failed' };

/** FR-29。穴あけの divideByLoop と同じ共通部分。国の土地が全部残る場合は差が空でもよい。 */
export function cropToParent(draft: ShapeDraft, parent: WorldArea | undefined): LandCrop | undefined {
  if (parent === undefined) return { kind: 'failed' };
  const joined = joinedFaceShape(draft);
  const drawn = joined === undefined
    ? [{ outer: ordinaryRing(draft.vertices.map((v) => v.sharedVertexCoordinate ?? storedCoordinate(v.coordinate))), holes: [] }]
    : resolveWorldArea(joined.shape, joined.vertices);
  if (drawn === undefined) return { kind: 'failed' };
  if (worldLandWithinRoundingOf(drawn, parent)) return undefined;
  const inside = combineWorldAreas(BOOLEAN_OP.Intersection, parent, drawn);
  if (!inside.ok) return { kind: 'failed' };
  return inside.area.length === 0 ? { kind: 'empty' } : { kind: 'cropped', area: inside.area };
}

/** 描いた点の吸着を保ち、飛び地も穴も同じ地物の輪にする。隣との接続は通常の追加の確定で行う。 */
export function croppedProposal(proposal: AddProposal, area: WorldArea, ids: PieceIdPorts): AddProposal | undefined {
  const { snapshot } = proposal;
  const { feature, vertices } = snapshot;
  if (feature.kind !== 'leaf') return undefined;
  const pool = createVertexPool();
  const seed = seedFromGroups(groupVerticesByKey(feature, createVertexStore(vertices).byId), REUSE_ALWAYS);
  const piece = buildWorldPieceShape(area, ids, pool, seed);
  if (piece === undefined) return undefined;
  const used = new Set(pool.vertices.map((v) => v.id));
  return {
    ...proposal,
    snapshot: {
      ...snapshot,
      feature: { ...feature, shape: piece.shape },
      vertices: pool.vertices,
      sharedCandidateIds: new Map([...snapshot.sharedCandidateIds].filter(([id]) => used.has(id))),
      cropped: true,
    },
  };
}
