import { expect, it } from 'vitest';

import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { uniteLeafShapes } from '../domain/merge/leaf-union';
import { getVertex } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding } from './consistency-binding';
import { Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';

// 五角形 A の南端を、三角形 B の先がかすめる。B を残して A を削る。
function trim(tip: readonly [number, number], reverse = false, side = 108.4791566) {
  const t = Y(1000);
  const a = verts([
    ['a0', 109.3322534, 10.5288226], ['a1', 108.2307491, 11.6387813], ['a2', 105.4349329, 9.0658407],
    ['a3', 106.973772, 7.8588699], ['a4', 108.374174, 9.0876807],
  ]);
  const b = verts([
    ['b0', ...tip], ['b1', 106.4791558, 12.7768312], ['b2', side, 12.7768277],
  ]);
  const old = leafOf('A', a.map(v => v.id));
  const root = project([hist('A', [{ year: 1000, features: [old], vertices: a }])]);
  let n = 0;
  const ids = {
    nextVertexId: () => asVertexId(`v${++n}`),
    nextRingId: () => asRingId(`r${++n}`),
  };
  const binding = createLiveAddBinding({ getRoot: () => root, ...ids });
  const proposal = createEditProposal(asFeatureId('B'), t, {
    feature: leafOf('B', (reverse ? [...b].reverse() : b).map(v => v.id)),
    vertices: b,
    sharedCandidateIds: new Map(),
  });
  const first = binding.startProcess(proposal);
  if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
  const done = applyToEnd(binding, proposal)([
    { conflictId: first.conflicts[0]!.id, priorityFeatureId: asFeatureId('B'), adjustFeatureId: old.id },
  ]);
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
  const left = featureByIdAt(done.state, t, old.id);
  const kept = featureByIdAt(done.state, t, asFeatureId('B'));
  if (left?.kind !== 'leaf' || kept?.kind !== 'leaf') throw new Error('面がない');
  const store = verticesAt(done.state, t);
  const cuts = left.shape.rings.flatMap(r => r.vertexIds.filter(id => !a.some(v => v.id === id)));
  return { cuts, pieces: left.shape.rings, border: kept.shape.rings[0]!.vertexIds, store, merge: () => uniteLeafShapes([left, kept], store, ids, () => true) };
}

it.each([false, true])('三角形の左右の辺がどちらも 2 目盛り以内にある交点も、それぞれの辺に入れる（逆順 %s）', reverse => {
  const { cuts, border, merge, store } = trim([106.9737717, 7.8588696], reverse);
  expect(new Set(cuts).size).toBe(4);
  for (const id of cuts) expect(border).toContain(id);
  for (const i of [0, 2]) {
    const p = border.indexOf(cuts[i]!);
    expect([border[(p + 1) % border.length], border[(p + border.length - 1) % border.length]]).toContain(cuts[i + 1]);
  }
  const result = merge();
  if (result.kind !== 'ok') throw new Error(result.kind);
  expect(result.shape.rings).toHaveLength(1);
  for (const id of cuts) expect(result.vertices).toContainEqual(getVertex(store, id));
});

it('三角形の左右の交点が同じ目盛りに丸まるとき、分かれた 2 つの片と三角形が同じ頂点を引く', () => {
  const { cuts, pieces, border, store } = trim([106.9737717, 7.85887]);
  expect(pieces).toHaveLength(2);
  const at = (id: ReturnType<typeof asVertexId>) => JSON.stringify(getVertex(store, id)!.coordinate);
  const touching = pieces.map(r => r.vertexIds.find(id => at(id) === JSON.stringify({ lon: 106.9737717, lat: 7.8588701 })));
  expect(touching[0]).toBeDefined();
  expect(touching[1]).toBe(touching[0]);
  for (const id of cuts) expect(border).toContain(id);
});

it('丸めた交点を片方の辺に入れると輪が壊れるとき、もう片方の辺に入れる', () => {
  const { cuts, border } = trim([106.9737717, 7.8588698], false, 106.4791566);
  expect(cuts.length).toBeGreaterThan(0);
  for (const id of cuts) expect(border).toContain(id);
});
