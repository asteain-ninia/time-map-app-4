import { describe, expect, it, vi } from 'vitest';

import * as intervals from '../domain/affiliation/series-intervals';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import * as borders from '../domain/editing/share-on-borders';
import { asRingId, asVertexId } from '../domain/ids';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { shapesAt } from './fixtures-edit-rig';
import { F, Y, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, points: readonly Pt[]) => ({
  year, features: [leafOf(id, points.map(([v]) => v))], vertices: verts(points),
});
const n = 32;
const count = 7;
const edge = (id: string, x: number): Pt[] =>
  Array.from({ length: n }, (_, i) => [id + String(i), x, 10 * i / (n - 1)]);
const east = (x: number): Pt[] => [...edge('b', x).reverse(), ['br', x + 10, 0], ['bt', x + 10, 10]];
const west: Pt[] = [['al', 0, 0], ...edge('a', 8), ['at', 0, 10]];
const overlap: Pt[] = [['al', 0, -1], ['ar', 15, -1], ['at', 15, 11], ['au', 0, 11]];

function setup(moving: boolean) {
  const a = rec('A', 50, west);
  const others = Array.from({ length: count - (moving ? 2 : 1) }, (_, i) => {
    const id = 'other-' + String(i);
    const x = 30 + (i % 50) * 2;
    const y = Math.floor(i / 50) * 2;
    return hist(id, [rec(id, 50, [[id + 'l', x, y], [id + 'r', x + 1, y], [id + 't', x, y + 1]])]);
  });
  const root = project([
    ...(moving ? [hist('A', [a])] : []),
    hist('B', [rec('B', 50, east(10)), rec('B', 200, east(11))]),
    ...others,
  ]);
  let next = 0;
  const access = {
    getRoot: () => root,
    nextVertexId: () => asVertexId('v-' + String(++next)),
    nextRingId: () => asRingId('r-' + String(++next)),
  };
  return { a, access };
}

function shared(root: DomainRoot, year: number): number {
  const shapes = shapesAt(root, Y(year));
  const b = new Set(shapes.get('B')![0]!.map((v) => v.id).filter((id) => /^b\d+$/.test(id)));
  return shapes.get('A')![0]!.filter((v) => b.has(v.id)).length;
}

describe('多数の頂点が同じ年に動く境', () => {
  it('移動で角を重ねるとき、同じ履歴を同じ年で頂点の数だけ分け直さない', () => {
    const { a, access } = setup(true);
    const binding = createLiveShapeEditBinding(access, UI_COMMAND_LABEL.Edit);
    const proposal = createEditProposal(F('A'), Y(100), buildSnapshot({ feature: a.features[0]!, vertices: verts(edge('a', 10)) }));
    const split = vi.spyOn(intervals, 'splitSeriesAt');
    const splitMany = vi.spyOn(intervals, 'splitSeriesAtTimes');
    try {
      const result = binding.startProcess(proposal);
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
      expect([shared(result.state, 100), shared(result.state, 200)]).toEqual([n, 0]);
      // 試し当てと確定で最大 3 回。まとめた呼び出しの中でも、A を 200 年で分けるのは毎回 1 回だけ。
      const cuts = splitMany.mock.calls.filter(([, id]) => id === F('A')).map(([, , times]) => times.map((t) => t.year));
      expect(cuts.length).toBeGreaterThan(0);
      expect(cuts.length).toBeLessThanOrEqual(3);
      for (const years of cuts) expect(years).toEqual([200]);
      expect(split.mock.calls.filter(([, , t]) => t.year === 200).length).toBeLessThanOrEqual(count * 3);
    } finally {
      split.mockRestore();
      splitMany.mockRestore();
    }
  });

  it('削った面に同じ年に付いた角をまとめて配る', () => {
    const { access } = setup(false);
    const binding = createLiveAddBinding(access);
    const proposal = createEditProposal(F('A'), Y(100), {
      feature: leafOf('A', overlap.map(([id]) => id)), vertices: verts(overlap), sharedCandidateIds: new Map(),
    });
    const share = vi.spyOn(borders, 'shareOnBorders');
    try {
      const pending = binding.startProcess(proposal);
      if (pending.status !== PROCESS_STATUS.ConflictsPending) throw new Error(pending.status);
      const result = applyToEnd(binding, proposal)(pending.conflicts.map((c) => ({
        conflictId: c.id, priorityFeatureId: F('B'), adjustFeatureId: F('A'),
      })));
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
      expect([shared(result.state, 100), shared(result.state, 200)]).toEqual([n, n]);
      const batches = share.mock.calls.filter(([, ids]) => [...ids.keys()].some((id) => id.startsWith('b')));
      expect(batches.map(([, ids]) => ids.size)).toEqual([n]);
    } finally {
      share.mockRestore();
    }
  });
});
