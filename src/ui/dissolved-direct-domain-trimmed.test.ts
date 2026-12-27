// 国が終わった後の年に最上位の地物として存在する直轄領は、国の州と同じ回の重なりの解決で削る順番によらず、選んだとおりに
// 削られる（B1041）。州を先に削ると国の記録が無くなり、直轄領が存在しないと読まれて、削る行が何もしなかった。
//
//   npx vitest run src/ui/dissolved-direct-domain-trimmed.test.ts

import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { asRingId, asVertexId } from '../domain/ids';
import { applyToEnd } from '../test-support/apply-to-end';

import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { aggOf, existing, existsIn, F, hist, issues, leafOf, preSave, project, verts, Y } from './fixtures-vanish-shape';

type Point = readonly [string, number, number];
const ids = (points: readonly Point[]): string[] => points.map(([id]) => id);
const square = (id: string, west: number, east: number, south: number, north: number): Point[] =>
  [[`${id}0`, west, south], [`${id}1`, east, south], [`${id}2`, east, north], [`${id}3`, west, north]];
const whole = square('p', 0, 20, 0, 20);
const state: Point[] = [whole[0]!, ['m0', 10, 0], ['m1', 10, 20], whole[3]!];
const rest: Point[] = [['m0', 10, 0], whole[1]!, whole[2]!, ['m1', 10, 20]];

/** 国 P は 200〜350 年。州 S は 200 年から、直轄領 D の記録は `domainFrom` 年から続き、P の終わった後も存在する。 */
const world = (domainFrom: number): DomainRoot => {
  const own = {
    P: hist('P', [
      { year: 100, features: [leafOf('P', ids(whole))], vertices: verts(whole) },
      { year: 200, end: 350, features: [aggOf('P')], vertices: [] },
    ]),
    S: hist('S', [{ year: 200, features: [leafOf('S', ids(state), { parent: 'P' })], vertices: verts(state) }]),
    D: hist('D', [{ year: domainFrom, features: [leafOf('D', ids(rest), { parent: 'P', directDomain: true })], vertices: verts(rest) }]),
  };
  return project([own.P, own.S, own.D]);
};

/** `year` 年に面 N を足し、重なりは全部 N を残す。 */
function addOver(root: DomainRoot, year: number, points: readonly Point[]): DomainRoot {
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  });
  const proposal = createEditProposal(F('N'), Y(year), {
    feature: leafOf('N', ids(points)), vertices: verts(points), sharedCandidateIds: new Map<never, never>(),
  });
  const apply = applyToEnd(binding, proposal);
  let result = binding.startProcess(proposal);
  for (let round = 0; result.status === PROCESS_STATUS.ConflictsPending && round < 4; round += 1) {
    result = apply(result.conflicts.map((c) => ({
      conflictId: c.id,
      priorityFeatureId: F('N'),
      adjustFeatureId: c.a.featureId === F('N') ? c.b.featureId : c.a.featureId,
    })));
  }
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${result.status}`);
  return result.state;
}

describe('国の州と、国が終わった後も残る直轄領を、同じ回に削る（B1041）', () => {
  it.each([200, 650])('直轄領の記録が %i 年からの形で、全部を覆う面を残すと、直轄領も残らない', (domainFrom) => {
    const before = world(domainFrom);
    expect(existing(before, 650)).toEqual(['D', 'S']);
    const after = addOver(before, 200, square('n', -5, 25, -5, 25));
    for (const year of [200, 400, 650]) expect(existing(after, year), `${String(year)} 年`).toEqual(['N']);
    expect(existsIn(after, 'P')).toEqual(['100-200']);
    expect(issues(after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
  });

  it('国の 1 枚の面の終わりの年ちょうどから残る直轄領も、1 枚の面と同じ回に削る', () => {
    const before = project([
      hist('P', [{ year: 100, end: 650, features: [leafOf('P', ids(whole))], vertices: verts(whole) }]),
      hist('S', [{ year: 650, features: [leafOf('S', ids(state), { parent: 'P' })], vertices: verts(state) }]),
      hist('D', [{ year: 650, features: [leafOf('D', ids(rest), { parent: 'P', directDomain: true })], vertices: verts(rest) }]),
    ]);
    expect(existing(before, 650)).toEqual(['D', 'S']);
    const after = addOver(before, 550, square('n', -5, 25, -5, 25));
    expect(existing(after, 650)).toEqual(['N']);
    expect(existsIn(after, 'P')).toEqual(['100-550']);
    expect(issues(after)).toEqual([]);
  });

  it('州の全部と直轄領の一部を覆う面を残すと、直轄領は覆われない所だけが、最上位の地物として残る', () => {
    const after = addOver(world(650), 200, square('n', -5, 15, -5, 25));
    expect(existing(after, 650)).toEqual(['D', 'N']);
    expect(issues(after)).toEqual([]);
    expect(preSave(after)).toEqual([]);
  });
});
