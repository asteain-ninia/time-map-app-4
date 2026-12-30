// 重なりの解決で空いた国の土地を、直轄領に入れる（`fill-released-land.ts`）。画面と同じバインディングで確定する。
import { describe, expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { buildForest } from '../domain/hierarchy/forest';
import { asRingId, asVertexId } from '../domain/ids';
import { resolveFeatureWorldArea } from '../domain/world-ring/feature-world-area';
import { sameWorldLand, worldLandDeg2 } from '../domain/world-ring/world-land';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { aggOf, F, hist, issues, project, reopen, starts, verts, Y } from './fixtures-vanish-shape';
import { box, face, landAt, type Face, type LonLat } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';

/** 900 年から続き、`moves` の角が 1200 年に動く面（動かなければ歴史の錨は 1 本）。 */
function since900(f: Face, moves: Readonly<Record<string, LonLat>> = {}) {
  const at = (v: Face['vertices'][number]) => moves[`${v.coordinate.lon}/${v.coordinate.lat}`];
  const later = f.vertices.map((v) => { const to = at(v); return to === undefined ? v : { ...v, coordinate: { lon: to[0], lat: to[1] } }; });
  return hist(String(f.feature.id), [
    { year: 900, features: [f.feature], vertices: f.vertices },
    ...(f.vertices.some(at) ? [{ year: 1200, features: [f.feature], vertices: later }] : []),
  ]);
}
const country = (id = 'P', parent?: string) => hist(id, [{ year: 900, features: [aggOf(id, parent)], vertices: [] }]);
const direct = { parent: 'P', directDomain: true }, state = { parent: 'P' };
const west = face('D', box(0, 0, 20, 40), [], [], direct);
const east = face('S', box(20, 0, 40, 40), [], [], state);

function ids(root: DomainRoot) {
  let n = 0;
  return { getRoot: () => root, nextVertexId: () => asVertexId(`n${++n}`), nextRingId: () => asRingId(`nr${++n}`) };
}

/** `binding` で `proposal` を確定する。重なりは全部、`kept` のうち先にあるものを残す。 */
function settle<P>(binding: { startProcess: (p: P) => { readonly status: string } } & Parameters<typeof applyToEnd<P>>[0], proposal: P, kept: readonly string[]): DomainRoot {
  expect(binding.startProcess(proposal).status).toBe(PROCESS_STATUS.ConflictsPending);
  const result = binding.startProcess(proposal) as ReturnType<ReturnType<typeof applyToEnd<P>>>;
  if (result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(result.status);
  const rank = (id: string) => (kept.includes(id) ? kept.indexOf(id) : kept.length);
  const done = applyToEnd(binding, proposal)(result.conflicts.map((c) => {
    const [win, lose] = rank(c.a.featureId) <= rank(c.b.featureId) ? [c.a, c.b] : [c.b, c.a];
    return { conflictId: c.id, priorityFeatureId: win.featureId, adjustFeatureId: lose.featureId };
  }));
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status === PROCESS_STATUS.Rejected ? done.message : done.status);
  expect(issues(done.state)).toEqual([]);
  return reopen(done.state);
}

/** 1000 年に P の下位領域 C を描く。 */
function draw(root: DomainRoot, points: readonly LonLat[], kept: readonly string[]): DomainRoot {
  const c = face('C', { at: points }, [], [], state);
  return settle(createLiveAddBinding(ids(root)), createEditProposal(F('C'), Y(1000), { feature: c.feature, vertices: c.vertices, sharedCandidateIds: new Map() }), kept);
}

const areaOf = (root: DomainRoot, year: number, id = 'P'): number => {
  const area = resolveFeatureWorldArea(buildForest(featuresAt(root, Y(year))), verticesAt(root, Y(year)), F(id));
  return area === undefined ? 0 : worldLandDeg2(area)!;
};
const landOf = (root: DomainRoot, year: number, id = 'P') => resolveFeatureWorldArea(buildForest(featuresAt(root, Y(year))), verticesAt(root, Y(year)), F(id))!;
const recordOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id));

describe('重なりの解決で空いた国の土地を直轄領に入れる（B1051）', () => {
  const inside: readonly LonLat[] = [[10, 10], [30, 10], [30, 30], [10, 30]];

  it('残した州の境が新しい年に退いたら、間の土地は直轄領になる', () => {
    const root = project([country(), since900(west, { '20/40': [24, 40] }), since900(east, { '20/40': [24, 40] })]);
    const after = draw(root, inside, ['S']);
    for (const year of [900, 1000, 1200]) expect(sameWorldLand(landOf(after, year), landOf(root, year))).toBe(true);
    expect(worldLandDeg2(landAt(after, 'C', 1200)!)).toBeCloseTo(200, 5);
    expect(starts(after, 'S')).toEqual(['900', '1200']);
    expect(starts(after, 'D')).toEqual(['900', '1000', '1200']);
  });

  it('形の変わらない歴史の錨が挟まっても、境が戻った年からは直轄領に足さない', () => {
    const moved: Readonly<Record<string, LonLat>> = { '20/40': [24, 40] };
    const back = (h: ReturnType<typeof since900>, years: readonly number[]) => {
      const [first, second] = h.series.entries.map((e) => e.anchor.snapshot);
      return hist(String(h.featureId), [900, 1200, ...years].map((year) => {
        const from = year === 900 || year === 1300 ? first! : second!;
        return { year, features: from.features, vertices: [...from.vertices.byId.values()] };
      }));
    };
    const root = project([country(), back(since900(west, moved), [1300]), back(since900(east, moved), [1250, 1300])]);
    const after = draw(root, inside, ['S']);
    for (const year of [1000, 1200, 1250, 1300]) expect(sameWorldLand(landOf(after, year), landOf(root, year))).toBe(true);
    expect(starts(after, 'S')).toEqual(['900', '1200', '1250', '1300']);
    expect(starts(after, 'D')).toEqual(['900', '1000', '1200', '1300']);
  });

  it('描いた面を残し、その角が新しい年に動いたら、削った州との間の土地は直轄領になる', () => {
    const root = project([country(), since900(west, { '0/40': [0, 30] }), since900(east)]);
    const after = draw(root, [[0, 40], [0, 10], [30, 10]], ['C']);
    for (const year of [900, 1000, 1200]) expect(sameWorldLand(landOf(after, year), landOf(root, year))).toBe(true);
  });

  it('連合の中の国でも、空いた土地は国の直轄領に入り、連合の直轄領は変わらない', () => {
    const union = face('UD', box(40, 0, 60, 40), [], [], { parent: 'U', directDomain: true });
    const root = project([country('U'), country('P', 'U'), since900(west, { '20/40': [24, 40] }), since900(east, { '20/40': [24, 40] }), since900(union)]);
    const after = draw(root, inside, ['S']);
    expect(areaOf(after, 1200)).toBeCloseTo(1600, 5);
    expect(recordOf(after, 'UD')).toEqual(recordOf(root, 'UD'));
  });

  it('隣国を残したときは、隣国の土地も、隣国が退いて空いた国の外の土地も、直轄領にしない', () => {
    // 1200 年に隣国の境が 40 から 44 へ退く。国の境は動かないので、間は元からどの国でもない。
    const neighbour = face('Q', { at: [[41, 0], [60, 0], [60, 40], [41, 40]] });
    const root = project([country(), since900(west), since900(east), since900(neighbour, { '41/0': [44, 0], '41/40': [44, 40] })]);
    const after = draw(root, [[10, 10], [50, 10], [50, 30], [10, 30]], ['Q', 'C']);
    expect(recordOf(after, 'Q')?.series.entries.map((e) => e.start.year)).toEqual([900, 1200]);
    expect(sameWorldLand(landAt(after, 'Q', 1200)!, landAt(root, 'Q', 1200)!)).toBe(true);
    // C が国の外で持つのは、描いた年に残った 40〜41 の帯だけ。
    expect(areaOf(after, 1200)).toBeCloseTo(1620, 5);
  });

  it('州だけで全域を覆っていた国には、直轄領を新しく作らない', () => {
    const only = face('A', box(0, 0, 20, 40), [], [], state);
    const root = project([country(), since900(only, { '0/40': [0, 30] }), since900(east)]);
    const after = draw(root, [[0, 40], [0, 10], [30, 10]], ['C']);
    expect(featuresAt(after, Y(1200)).filter((f) => f.kind === 'leaf' && f.directDomain === true)).toEqual([]);
    // 空いた約 16.7 平方度は、どの面のものでもないまま残る（現状.md の B1052）。
    expect(areaOf(after, 1200)).toBeCloseTo(1500 - 50 / 3, 3);
  });

  it('州だけで全域を覆っていた国の土地は、その国を束ねる連合の直轄領にも入れない', () => {
    const only = face('A', box(0, 0, 20, 40), [], [], state);
    const union = face('UD', box(40, 0, 60, 40), [], [], { parent: 'U', directDomain: true });
    const root = project([country('U'), country('P', 'U'), since900(only, { '0/40': [0, 30] }), since900(east), since900(union)]);
    const after = draw(root, [[0, 40], [0, 10], [30, 10]], ['C']);
    expect(recordOf(after, 'UD')).toEqual(recordOf(root, 'UD'));
  });

  it('面の移動の後の解決でも、隣国が退いた年の国の土地は直轄領になる', () => {
    const outline: readonly LonLat[] = [[-6.2, 15.7], [5.6, -12.8], [26.8, -3.2], [3.3, 10.9], [0, 29.2]];
    const corner = { '3.3/10.9': [4, 13.2] as LonLat };
    const s = face('S', { at: outline.slice(0, 3) }, [], [], state);
    const root = project([
      country(),
      since900(face('D', { at: [outline[0]!, outline[2]!, outline[3]!, outline[4]!] }, [], [], direct), corner),
      since900(s),
      since900(face('Q', box(-50, -50, 50, 50), [{ at: outline }]), corner),
    ]);
    expect(issues(root)).toEqual([]);
    const moved = verts(s.vertices.map((v, i) => [`m${i}`, Math.round((v.coordinate.lon + 0.6) * 10) / 10, Math.round((v.coordinate.lat + 9.8) * 10) / 10] as const));
    const after = settle(
      createLiveShapeEditBinding(ids(root), UI_COMMAND_LABEL.VertexMove),
      createEditProposal(F('S'), Y(1000), { feature: s.feature, vertices: moved, movedVertexRenames: new Map(s.vertices.map((v, i) => [v.id, moved[i]!.id])) }),
      ['Q'],
    );
    const everyLand = (year: number) => areaOf(after, year) + worldLandDeg2(landAt(after, 'Q', year)!)!;
    expect(everyLand(1200)).toBeCloseTo(everyLand(1000), 4);
  });
});
