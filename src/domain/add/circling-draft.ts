// 面の作図のうち、世界を一周する輪郭（FR-07）と、北極から南極まで届く面における土地の側に関わる操作。
// 解釈は `world-ring/circling-draft.ts` と `world-ring/pole-span.ts` の各 1 ファイルで行い、線と点の
// 作図にはない。

import type { WorldCoordinate } from '../coordinate';
import { samePointAcrossSeam } from '../geo/seam';
import type { FeatureId, VertexId } from '../ids';
import {
  beforeNextPoint,
  canCircleDraft,
  firstPointWithin as firstCirclingPointWithin,
  oppositeSide,
  placedBesideFirst,
  pressedFirst,
  readCirclingDraft,
  withFirstCorner,
  withoutClosingPoint,
  type CirclingReading,
} from '../world-ring/circling-draft';
import { oppositeSpanSide, readPoleSpanDraft, SAME_WIDTH, type PoleSpanDraft } from '../world-ring/pole-span';

import { ADD_TOOL_KIND, placedVertex, placeVertex, type AddSession, type PlacedVertex } from './session';

/** 一周と決められるのは、面の作図で 1〜2 点を置いた間だけである。 */
export const canCircleWorld = (session: AddSession): boolean =>
  session.tool === ADD_TOOL_KIND.Face && canCircleDraft(session);

/** 利用者が一周と決めた作図にする。 */
export const circleWorld = (session: AddSession): AddSession => ({ ...session, circledByUser: true });

/** 置いた点の並び。最初の点を押した所が角になるなら、その角も入る（{@link withFirstCorner}）。 */
export const placedVertices = ({ vertices, firstPresses }: AddSession): readonly PlacedVertex[] =>
  withFirstCorner(vertices, firstPresses);

/** 描いた形の点の並び。{@link placedVertices} から、面を閉じただけの点を除く（{@link withoutClosingPoint}）。 */
export const drawnVertices = (session: AddSession): readonly PlacedVertex[] =>
  session.tool === ADD_TOOL_KIND.Face ? withoutClosingPoint(placedVertices(session)) : placedVertices(session);

/**
 * `cursor` に次の点を置いた後の形から、その点を除いた作図。角も置いた点に数える。仮の線を、置いた後と同じ形に描くために使う。
 */
export function drawnToward(session: AddSession, cursor: WorldCoordinate | null): AddSession {
  if (session.tool !== ADD_TOOL_KIND.Face) return session;
  const vertices = cursor === null ? drawnVertices(session) : beforeNextPoint(placedVertices(placeVertex(session, cursor)));
  return { ...session, vertices, firstPresses: [] };
}

/** 角になる点が吸着する既存の頂点。 */
interface CornerSnap {
  readonly featureId: FeatureId;
  readonly vertexId: VertexId;
  readonly bodyCoordinate: WorldCoordinate;
}

/**
 * 最初の点を押す。`near` は、最初の点の位置にある既存の頂点。最初の点がまだ共有していなければ、角がその頂点を使う
 * （1 つの輪は同じ頂点を 2 回参照しない。FR-32）。
 */
export function pressFirst(session: AddSession, near: CornerSnap | null): AddSession {
  const first = session.vertices[0]!;
  const free = near !== null && samePointAcrossSeam(near.bodyCoordinate, first.coordinate) &&
    session.vertices.every((v) => v.sharedVertexId !== near.vertexId);
  const corner = free
    ? placedVertex(first.coordinate, near.featureId, near.vertexId, first.touchingTerminalIds, near.bodyCoordinate)
    : placedVertex(first.coordinate, null, null, first.touchingTerminalIds);
  return { ...session, firstPresses: pressedFirst(session.firstPresses, session.vertices.length, corner) };
}

/** 次の点を、吸着を切って最初の点のすぐ横に置く（{@link placedBesideFirst}）。 */
export const besideFirst = (session: AddSession): AddSession =>
  ({ ...session, firstPresses: placedBesideFirst(session.firstPresses, session.vertices.length) });

/** 作図中の形が世界を一周するなら、その輪郭。一周しなければ null。 */
export const readCircling = (session: AddSession): CirclingReading<PlacedVertex> | null =>
  session.tool === ADD_TOOL_KIND.Face
    ? readCirclingDraft({ ...session, vertices: drawnVertices(session) }, (p) => placedVertex(p))
    : null;

/** 作図中の形が両方の極に 1 度ずつ触れるなら、土地の側を選んだ形。両側が同じ広さなら {@link SAME_WIDTH}、ほかは null。 */
export const readPoleSpan = (session: AddSession): PoleSpanDraft<PlacedVertex> | typeof SAME_WIDTH | null =>
  session.tool === ADD_TOOL_KIND.Face ? readPoleSpanDraft(drawnVertices(session), session.spanSide, (p) => placedVertex(p)) : null;

/** 確定すると記録する点の並び。両方の極に触れる面なら、土地の側を極の点で表した並び。 */
export function writtenVertices(session: AddSession): readonly PlacedVertex[] {
  const span = readPoleSpan(session);
  return span === null || span === SAME_WIDTH ? drawnVertices(session) : span.vertices;
}

/** 土地を反対側にする。側を選べない作図はそのまま返す。 */
export function flipLandSide(session: AddSession): AddSession {
  const side = readCircling(session)?.ring.poleSide;
  if (side !== undefined) return { ...session, circlingSide: oppositeSide(side) };
  const span = readPoleSpan(session);
  return span === null || span === SAME_WIDTH ? session : { ...session, spanSide: oppositeSpanSide(span.side) };
}

/** 面の作図で、一周した輪の最初の点に `at` が `reachDeg` 度以内で重なるなら、その最初の点。 */
export const firstPointWithin = (session: AddSession, at: WorldCoordinate, reachDeg: number): WorldCoordinate | null =>
  session.tool === ADD_TOOL_KIND.Face
    ? firstCirclingPointWithin(session.vertices.map((v) => v.coordinate), at, reachDeg)
    : null;
