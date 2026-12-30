import { collapseRecords } from '../affiliation/own-series';
import { citedAnywhere } from '../editing/connect-new-borders';
import { dropCollinearVertex } from '../editing/shape-neutral-vertex';
import { BOOLEAN_OP } from '../geometry/boolean-ops';
import { storedCoordinate } from '../geo/seam';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { buildWorldPieceShape, createVertexPool, groupVerticesByKey, type PieceIdPorts } from '../piece-vertices';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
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

/**
 * 切り取った面 `faceId` の角を重なりの検出より前に入れた隣の記録から、重なりの解決で面が失った角を除く。`before` は確定の前、
 * `shared` は角を入れた直後、`after` は解決の後の記録。
 *
 * ほかの面の角になっているものは残す（{@link dropCollinearVertex}）。角を入れるときに分けた歴史の錨は、1 つ古い
 * 歴史の錨と中身が同じになれば、まとめて元に戻す。確定の前からある歴史の錨は、中身が同じでもまとめない。
 */
export function withoutLostCorners(
  before: readonly FeatureHistory[],
  shared: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  faceId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  const was = new Map(before.map((h) => [h.featureId, h] as const));
  const addedTo = (h: FeatureHistory): readonly VertexId[] => {
    const own = citedAnywhere([was.get(h.featureId)!]);
    return [...citedAnywhere([h])].filter((id) => !own.has(id));
  };
  const receivers = shared.filter((h) => h.featureId !== faceId && was.has(h.featureId) && was.get(h.featureId) !== h);
  if (receivers.length === 0) return after;
  const kept = citedAnywhere(after.filter((h) => h.featureId === faceId));
  const lost = new Set(receivers.flatMap(addedTo).filter((id) => !kept.has(id)));
  const dropped = [...lost].reduce((histories, id) => dropCollinearVertex(histories, id, at, calendar), after);
  const received = new Set(receivers.map((h) => h.featureId));
  return collapseRecords(
    dropped,
    ({ featureId }, { start }) =>
      received.has(featureId) && !was.get(featureId)!.series.entries.some((e) => compare(e.start, start, calendar) === 0),
    calendar,
  );
}
