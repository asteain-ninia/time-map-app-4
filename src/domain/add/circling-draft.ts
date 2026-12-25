// 面の作図のうち、世界を一周する輪郭に関わる操作（FR-07）。読み方は `world-ring/circling-draft.ts` の 1 本で、
// 線と点の作図は一周しない。

import type { WorldCoordinate } from '../coordinate';
import {
  canCircleDraft,
  firstPointWithin as firstCirclingPointWithin,
  oppositeSide,
  readCirclingDraft,
  type CirclingReading,
} from '../world-ring/circling-draft';

import { ADD_TOOL_KIND, placedVertex, type AddSession, type PlacedVertex } from './session';

/** 一周と決められるのは、面の作図で 1〜2 点を置いた間だけである。 */
export const canCircleWorld = (session: AddSession): boolean =>
  session.tool === ADD_TOOL_KIND.Face && canCircleDraft(session);

/** 利用者が一周と決めた作図にする。 */
export const circleWorld = (session: AddSession): AddSession => ({ ...session, circledByUser: true });

/** 作図中の形が世界を一周するなら、その輪郭。一周しなければ null。 */
export const readCircling = (session: AddSession): CirclingReading<PlacedVertex> | null =>
  session.tool === ADD_TOOL_KIND.Face ? readCirclingDraft(session, (p) => placedVertex(p)) : null;

/** 土地を反対の極の側にする。一周していない作図はそのまま返す。 */
export function flipCirclingSide(session: AddSession): AddSession {
  const side = readCircling(session)?.ring.poleSide;
  return side === undefined ? session : { ...session, circlingSide: oppositeSide(side) };
}

/** 面の作図で、一周した輪の最初の点に `at` が `reachDeg` 度以内で重なるなら、その最初の点。 */
export const firstPointWithin = (session: AddSession, at: WorldCoordinate, reachDeg: number): WorldCoordinate | null =>
  session.tool === ADD_TOOL_KIND.Face
    ? firstCirclingPointWithin(session.vertices.map((v) => v.coordinate), at, reachDeg)
    : null;
