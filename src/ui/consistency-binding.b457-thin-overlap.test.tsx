// B457 の残り: 重なりの解決で削った後に、座標の 1 目盛りより細い重なりが残る組は、何度削っても丸めで元へ戻り、
// 「空間的な重なりを規定回数内に解消できませんでした」と断られていた。目盛りより細い片は重なりに数えない。
// 画面と同じ束ねで、どちらの面を残しても確定でき、確定した書類がデータ整合性チェックに出ないことを見る。
//
//   npx vitest run src/ui/consistency-binding.b457-thin-overlap.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import { detectTerminalOverlaps } from '../domain/spatial/overlap';

import { createLiveAddBinding, createLiveEditBinding } from './consistency-binding';
import { Y, calendar, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featuresAt, leafShapeAt } from './live-lookup';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { applyToEnd } from '../test-support/apply-to-end';

type Corner = readonly [string, number, number];
// 面 A の角の 1 つから 1 目盛りの所に先を置いた、幅 35 目盛りほどの針の形の面 B を足す（座標は目盛りの整数 ÷ 1e7）。
const OLD_CORNERS: readonly Corner[] = [
  ['a0', 109.3322534, 10.5288226], ['a1', 108.2307491, 11.6387813], ['a2', 105.4349329, 9.0658407],
  ['a3', 106.973772, 7.8588699], ['a4', 108.374174, 9.0876807],
];
const ADDED_CORNERS: readonly Corner[] = [
  ['b0', 106.973772, 7.8588698], ['b1', 106.4791558, 12.7768312], ['b2', 106.4791568, 12.7768277],
];
// B を残すと、上限まで削っても目盛りより細い重なりが 1 組残る。
const UNFINISHED_CORNERS: readonly Corner[] = [
  ['b0', 106.9737718, 7.8588697], ['b1', 106.4791558, 12.7768312], ['b2', 106.4791566, 12.7768277],
];
const OLD = asFeatureId('A');
const ADDED = asFeatureId('B');

describe('B457 の残り: 目盛りより細い重なりが残る解決も確定できる', () => {
  for (const keep of [OLD, ADDED]) {
    it(`${keep === OLD ? '元の面' : '足した面'}を残して確定でき、確定した書類は検査に出ない`, () => {
      const root = project([
        hist('A', [{ year: 1000, features: [leafOf('A', OLD_CORNERS.map(([id]) => id))], vertices: verts(OLD_CORNERS) }]),
      ]);
      let n = 0;
      const binding = createLiveAddBinding({
        getRoot: () => root,
        nextVertexId: () => asVertexId(`v${String((n += 1))}`),
        nextRingId: () => asRingId(`r${String((n += 1))}`),
      });
      const proposal = createEditProposal(ADDED, Y(1000), {
        feature: leafOf('B', ADDED_CORNERS.map(([id]) => id)),
        vertices: verts(ADDED_CORNERS),
        sharedCandidateIds: new Map(),
      });
      const first = binding.startProcess(proposal);
      if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
      expect(first.conflicts).toHaveLength(1);

      const done = applyToEnd(binding, proposal)([
        { conflictId: first.conflicts[0]!.id, priorityFeatureId: keep, adjustFeatureId: keep === OLD ? ADDED : OLD },
      ]);
      if (done.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(done).slice(0, 300));
      expect(checkConsistency(done.state, calendar).inconsistencies).toEqual([]);
    });
  }

  it('削り切れずに確定した書類で、形を変えない保存をしても、残った細い重なりを聞かれない', () => {
    let root = project([
      hist('A', [{ year: 1000, features: [leafOf('A', OLD_CORNERS.map(([id]) => id))], vertices: verts(OLD_CORNERS) }]),
    ]);
    let n = 0;
    const access = {
      getRoot: () => root,
      nextVertexId: () => asVertexId(`v${String((n += 1))}`),
      nextRingId: () => asRingId(`r${String((n += 1))}`),
    };
    const proposal = createEditProposal(ADDED, Y(1000), {
      feature: leafOf('B', UNFINISHED_CORNERS.map(([id]) => id)),
      vertices: verts(UNFINISHED_CORNERS),
      sharedCandidateIds: new Map(),
    });
    const add = createLiveAddBinding(access);
    const first = add.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(first.status);
    const done = applyToEnd(add, proposal)([
      { conflictId: first.conflicts[0]!.id, priorityFeatureId: ADDED, adjustFeatureId: OLD },
    ]);
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
    root = done.state;
    const left = detectTerminalOverlaps([OLD, ADDED].map((id) => ({ id, shape: leafShapeAt(root, Y(1000), id)! })));
    expect(left.map((pair) => pair.belowGrid)).toEqual([true]);

    // 残した面 B の名前だけを変えて保存する。
    const kept = featuresAt(root, Y(1000)).find((f) => f.id === ADDED)!;
    const renamed = { ...kept, attributes: { ...kept.attributes, name: '改名' } };
    const saved = createLiveEditBinding(access, UI_COMMAND_LABEL.Edit).startProcess(
      createEditProposal(ADDED, Y(1000), { feature: renamed, vertices: [] }),
    );
    expect(saved.status).toBe(PROCESS_STATUS.Committed);
  });
});
