// 面の作図のうち、世界を一周する輪郭（FR-07）と、北極から南極まで届く面の、土地の側に関わる操作。読み方は
// `world-ring/circling-draft.ts` と `world-ring/pole-span.ts` の 1 本ずつで、線と点の作図には無い。

import type { WorldCoordinate } from '../coordinate';
import {
  canCircleDraft,
  firstPointWithin as firstCirclingPointWithin,
  oppositeSide,
  readCirclingDraft,
  type CirclingReading,
} from '../world-ring/circling-draft';
import { oppositeSpanSide, readPoleSpanDraft, SAME_WIDTH, type PoleSpanDraft } from '../world-ring/pole-span';

import { ADD_TOOL_KIND, placedVertex, type AddSession, type PlacedVertex } from './session';

/** 一周と決められるのは、面の作図で 1〜2 点を置いた間だけである。 */
export const canCircleWorld = (session: AddSession): boolean =>
  session.tool === ADD_TOOL_KIND.Face && canCircleDraft(session);

/** 利用者が一周と決めた作図にする。 */
export const circleWorld = (session: AddSession): AddSession => ({ ...session, circledByUser: true });

/** 作図中の形が世界を一周するなら、その輪郭。一周しなければ null。 */
export const readCircling = (session: AddSession): CirclingReading<PlacedVertex> | null =>
  session.tool === ADD_TOOL_KIND.Face ? readCirclingDraft(session, (p) => placedVertex(p)) : null;

/** 作図中の形が両方の極に 1 度ずつ触れるなら、土地の側を選んだ形。両側が同じ広さなら {@link SAME_WIDTH}、ほかは null。 */
export const readPoleSpan = (session: AddSession): PoleSpanDraft<PlacedVertex> | typeof SAME_WIDTH | null =>
  session.tool === ADD_TOOL_KIND.Face ? readPoleSpanDraft(session.vertices, session.spanSide, (p) => placedVertex(p)) : null;

/** 確定すると記録する点の並び。両方の極に触れる面なら、土地の側を極の点で表した並び。 */
export function writtenVertices(session: AddSession): readonly PlacedVertex[] {
  const span = readPoleSpan(session);
  return span === null || span === SAME_WIDTH ? session.vertices : span.vertices;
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
