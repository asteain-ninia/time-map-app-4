// B665: 世界を一周した線の最初の点を押した後に、続けて点を置く形状を乱数で生成する。地図に描いた仮の塗りの範囲と、
// 確定した土地を比較する。確定した形は、描いた範囲と同じ土地になるか、理由を表示して拒否されるかのどちらかになる。
import { describe, expect, it } from 'vitest';

import {
  ADD_TOOL_KIND,
  confirmShape,
  CONFIRM_STATUS,
  drawnVertices,
  joinedFaceShape,
  placeVertex,
  pressFirst,
  readCircling,
  startSession,
  updatePreview,
  type AddSession,
  type ShapeDraft,
} from '../domain/add/index';
import { longEdgeStartIndexes } from '../domain/geo/long-edge';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import {
  addDraftedRing, drawnRing, placeVertex as placeRingVertex, pressFirst as pressRingFirst, RING_COMMAND_STATUS, snapshotForLeaf, startDraft,
  type RingAddDraft,
} from '../domain/ring-edit/index';
import { createVertexStore } from '../domain/vertex';
import { firstPointWithin } from '../domain/world-ring/circling-draft';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand, worldAreaOfPlanar } from '../domain/world-ring/world-land';
import { circlingRing, ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { buildAddPrimitives } from '../render/add-batch';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { project, Y } from './fixtures-vanish-shape';
import { box, face, landAt, oneYear, type LonLat } from './fixtures-world-circling';
import { UI_COMMAND_LABEL } from './shell/command-result';

const FIRST = 'first';
type Step = LonLat | typeof FIRST;
function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}
/** 一周する線を引いて最初の点を押し、折り返す・足す・極へ下ろす点を続ける。東西と上下の向きも混ぜる。 */
function randomSteps(pick: (count: number) => number): Step[] {
  const west = -180 + 10 * pick(4);
  const steps: Step[] = [[west, -20 - 5 * pick(8)]];
  for (const at of [-90, 0, 90]) steps.push([at + 10 * pick(4), -20 - 5 * pick(8)]);
  steps.push(FIRST);
  let lon = 40 + 10 * pick(18);
  for (let n = 1 + pick(6); n > 0; n -= 1) {
    steps.push(pick(8) === 0 ? FIRST : [lon, -40 - 5 * pick(10)]);
    lon -= 10 * pick(16) - 20;
  }
  if (pick(3) === 0) steps.push([lon, -90]);
  const [ew, ns] = [pick(2) * 2 - 1, pick(2) * 2 - 1];
  return steps.map((step) => (step === FIRST ? step : [((step[0] * ew + 900) % 360) - 180, step[1] * ns]));
}
let minted = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`v${String((minted += 1))}`),
  nextRingId: () => asRingId(`w${String((minted += 1))}`),
});
const at = ([lon, lat]: LonLat) => createCoordinate(lon, lat);
/** 最初の点を押せる（世界を一周している）ときだけ押す。 */
const canPress = (points: readonly ReturnType<typeof at>[]): boolean => firstPointWithin(points, points[0]!, 0) !== null;
const drawFace = (steps: readonly Step[]): AddSession =>
  steps.reduce<AddSession>((s, step) => {
    if (step !== FIRST) return placeVertex(s, at(step));
    return canPress(s.vertices.map((v) => v.coordinate)) ? pressFirst(s, null) : s;
  }, startSession(ADD_TOOL_KIND.Face));
const drawEnclave = (steps: readonly Step[]): RingAddDraft =>
  steps.reduce<RingAddDraft>((d, step) => {
    if (step !== FIRST) return placeRingVertex(d, at(step));
    return canPress(d.vertices) ? pressRingFirst(d, null) : d;
  }, startDraft(asFeatureId('A')));

/**
 * 最初の点を押す操作を使わずに、同じ形を描く作図。角の無い点の並びが世界を一周する場合はその並びを使い、一周しない
 * 場合は、最後に押した位置の後に最初の点と同じ位置の点を手動で置いた並びを使う。
 */
function drawnByHand(steps: readonly Step[]): AddSession {
  const place = (points: readonly LonLat[]): AddSession => drawFace(points);
  const points: LonLat[] = [];
  let pressed: number | null = null;
  for (const step of steps) {
    if (step !== FIRST) points.push(step);
    else if (canPress(place(points).vertices.map((v) => v.coordinate))) pressed = points.length;
  }
  const bare = place(points);
  if (pressed === null || pressed === points.length || readCircling(bare) !== null) return bare;
  return place([...points.slice(0, pressed), points[0]!, ...points.slice(pressed)]);
}

/** 地図に描いた仮の塗り。 */
const fillOf = (session: AddSession) => buildAddPrimitives(session).find((p) => p.kind === 'polygon' || p.kind === 'shape');
function drawnLand(session: AddSession): WorldArea {
  const fill = fillOf(session);
  if (fill?.kind === 'polygon') return [{ outer: ordinaryRing(fill.ring.map(({ lon, lat }) => createCoordinate(lon, lat))), holes: [] }];
  if (fill?.kind === 'shape') return worldAreaOfPlanar(fill.pieces);
  throw new Error('塗りが無い');
}
function confirmedLand(draft: ShapeDraft): WorldArea {
  const joined = joinedFaceShape(draft);
  if (joined !== undefined) return resolveWorldArea(joined.shape, joined.vertices)!;
  if (draft.kind !== ADD_TOOL_KIND.Face) throw new Error('面で無い');
  const points = draft.vertices.map((v) => v.coordinate);
  return [{ outer: draft.circlingSide === undefined ? ordinaryRing(points) : circlingRing(points, draft.circlingSide), holes: [] }];
}

describe('最初の点を押した後に続けて描いた形', () => {
  it('角を手で置いた形・仮の塗り・飛び地と、確定した土地が同じである。次の点の予告も、置いた後と同じ形である', () => {
    const pick = randomOf(11);
    const seen = { corner: 0, coast: 0 };
    for (let i = 0; i < 800; i += 1) {
      const steps = randomSteps(pick);
      const note = `${String(i)} ${JSON.stringify(steps)}`;
      const session = drawFace(steps);
      const last = steps.at(-1)!;
      // ちょうど半周の辺は、どちら回りか決まらない。
      if (last !== FIRST && longEdgeStartIndexes(drawnVertices(session).map((v) => v.coordinate), false).length === 0) {
        expect(fillOf(updatePreview(drawFace(steps.slice(0, -1)), at(last))), note).toEqual(fillOf(session));
      }

      const { feature, vertices } = face('A', steps.some((s) => s !== FIRST && s[1] < 0) ? box(0, 5, 10, 10) : box(0, -10, 10, -5));
      const store = createVertexStore(vertices);
      let n = 0;
      const enclave = drawEnclave(steps);
      const ring = addDraftedRing(feature, { ...enclave, mode: 'enclave' }, store, {
        nextRingId: () => asRingId(`r${String((n += 1))}`), nextVertexId: () => asVertexId(`n${String((n += 1))}`),
      });
      const confirmed = confirmShape(session);
      const byHand = confirmShape(drawnByHand(steps));
      expect(byHand.status, note).toBe(confirmed.status);
      const enclaved = ring.status === RING_COMMAND_STATUS.Ok
        ? createLiveShapeEditBinding(access(project([oneYear({ feature, vertices })])), UI_COMMAND_LABEL.Edit).startProcess(
          createEditProposal(feature.id, Y(1000), snapshotForLeaf(ring.feature, ring.vertices, ring.reusedVertices)))
        : null;
      expect(enclaved?.status === PROCESS_STATUS.Committed, note).toBe(confirmed.status === CONFIRM_STATUS.Ok);
      if (confirmed.status !== CONFIRM_STATUS.Ok || byHand.status !== CONFIRM_STATUS.Ok || enclaved?.status !== PROCESS_STATUS.Committed) continue;
      const land = drawnLand(session);
      expect(sameWorldLand(confirmedLand(confirmed.draft), land), note).toBe(true);
      expect(sameWorldLand(confirmedLand(byHand.draft), land), note).toBe(true);
      expect(sameWorldLand(landAt(enclaved.state, 'A')!, [...resolveWorldArea(feature.shape, store)!, ...land]), note).toBe(true);
      if (readCircling(session) !== null) seen.coast += 1;
      else if (drawnRing(enclave).length > enclave.vertices.length) seen.corner += 1;
    }
    // 角になる形と、海岸線に点を足した形の、どちらも十分に作れている。
    expect(seen.corner).toBeGreaterThan(150);
    expect(seen.coast).toBeGreaterThan(100);
  });
});
