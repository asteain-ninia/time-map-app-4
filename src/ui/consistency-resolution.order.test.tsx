import { expect, it } from 'vitest';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { asRingId, asVertexId } from '../domain/ids';
import { landOfShape, measureLand, sameLand } from '../domain/promotion/land';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding } from './consistency-binding';
import { F, Y, hist, issues, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';

function box(id: string, west: number, east: number, south = 0, north = 12, corner = west) {
  const vertices = verts([
    [id + '0', corner, south], [id + '1', east, south],
    [id + '2', east, north], [id + '3', west, north],
  ]);
  return { features: [leafOf(id, vertices.map((v) => v.id))], vertices };
}

function resolve(k: string, w: string, z: string, reverse: boolean, mode: 'short' | 'long' | 'overlap') {
  const later = box(k, 68, 150, 0, 12, mode === 'overlap' ? 98 : 141);
  if (mode === 'overlap') {
    later.vertices.push(...verts([[k + '4', 38, 6]]));
    later.features = [leafOf(k, later.vertices.map((v) => v.id))];
  }
  const histories = [
    hist(k, [
      { year: 900, ...box(k, 68, 150) },
      { year: 1900, ...later },
    ]),
    hist(w, [{ year: 900, ...box(w, -90, -62, -2, 14) }]),
    hist(z, [{ year: 900, ...(mode === 'short' ? box(z, -10, 20, -3, 3) : box(z, -10, 20, 9, 15)) }]),
  ];
  const root = project(reverse ? histories.reverse() : histories);
  let n = 0;
  const binding = createLiveAddBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`v${++n}`),
    nextRingId: () => asRingId(`r${++n}`),
  });
  const x = box('X', -76, 80);
  const proposal = createEditProposal(F('X'), Y(1000), {
    feature: x.features[0]!, vertices: x.vertices, sharedCandidateIds: new Map(),
  });
  const asked = binding.startProcess(proposal);
  if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
  expect(asked.conflicts).toHaveLength(3);
  const result = applyToEnd(binding, proposal)(asked.conflicts.map(({ id, a, b }) => ({
    conflictId: id, adjustFeatureId: F('X'),
    priorityFeatureId: a.featureId === F('X') ? b.featureId : a.featureId,
  })));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
  const state = result.command.execute(root).state;
  function land(id: string, year: number) {
    const f = featureByIdAt(state, Y(year), F(id));
    if (f?.kind !== 'leaf') throw new Error(id);
    return landOfShape(f.shape, verticesAt(state, Y(year)))!;
  }
  return { state, land };
}

// 1000 年の X は幅 130、高さ 12。Z が南の辺を切れば、K の南西が東へ動いても長い辺はできない。
// Z が北の辺を切る例では、長い辺ができる場合と K の西の辺が折れて重なる場合の両方で、
// 元の X から W・Z と K（斜辺が切り取る三角形や台形）を引いた面積を確かめる。
it.each([
  ['short', '南の辺が分かれて短くなるので、角に付いて動く', 1908],
  ['long', '南の辺が 180 度を超えるので、元の形から全部引き直す', 142 * 12 - 90 - 12 * (12 * 12 / 73) / 2],
  ['overlap', '東の境が折れて重なるので、元の形から全部引き直す', 142 * 12 - 90 - (42 * 4.2 / 2 + (42 + 12) * 6 / 2)],
] as const)('番号や記録順を変えても同じ土地になる（%s）%s', (mode, _label, area) => {
  const first = resolve('K', 'W', 'Z', false, mode);
  for (const [k, w, z] of [['K', 'W', 'Z'], ['K', 'Z', 'W'], ['W', 'K', 'Z'], ['W', 'Z', 'K'], ['Z', 'K', 'W'], ['Z', 'W', 'K']] as const) {
    for (const reverse of [false, true]) {
      const other = resolve(k, w, z, reverse, mode);
      for (const year of [1000, 1900]) {
        for (const [a, b] of [['X', 'X'], ['K', k], ['Z', z], ['W', w]] as const) {
          expect(sameLand(first.land(a, year), other.land(b, year))).toBe(true);
        }
      }
      expect(issues(other.state)).toEqual([]);
    }
  }
  expect(issues(first.state)).toEqual([]);
  expect(measureLand(first.land('X', 1000))?.deg2).toBeCloseTo(1470);
  expect(measureLand(first.land('X', 1900))?.deg2).toBeCloseTo(area);
});
