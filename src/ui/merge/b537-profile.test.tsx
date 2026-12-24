// B537: 実際の結合の予告・提案・関門を通す。通常は小さい材料で回数と記録を固定し、
// GIMOZA_B537_PROFILE=1 で各4,499頂点・10歴上点の測定をする（時間は機械に依るため表示だけ）。
import { describe, expect, it, vi } from 'vitest';

import { parentNone } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { fid, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature } from '../../domain/feature';
import { quantizeScalar } from '../../domain/geometry/index';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { buildMergeProposal, MERGE_STATUS, propertyNew, toMergeEditProposal } from '../../domain/merge/index';
import type { DomainProject } from '../../domain/persistence/index';
import { serialize } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import * as periodicModule from '../../domain/promotion/periodic-union';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { createVertex } from '../../domain/vertex';
import { createMergeVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveMergeBinding } from '../consistency-binding';

import { calendar, hist, project, timeOf } from './fixtures-merge-result-series';
import { mergeLaterNotice } from './merge-later-anchors-notice';

const profile = process.env.GIMOZA_B537_PROFILE === '1';
const count = profile ? 4499 : 600;
const times = profile ? 10 : 3;

function input(offset: number): DomainProject {
  const history = (id: string, cx: number) => hist(id, Array.from({ length: times }, (_, i) => {
    const vertices = Array.from({ length: count }, (_, j) => {
      const a = j * 2 * Math.PI / count;
      return createVertex(asVertexId(`${id}-v-${String(j)}`), createCoordinate(
        quantizeScalar(cx + offset + 0.12 * i + 8 * Math.cos(a)),
        quantizeScalar(0.08 * i + 8 * Math.sin(a)),
      ));
    });
    const feature = createLeafFeature(
      fid(id), createBasicAttributes(id, 100, 100), leafTile(id, 0, 0, 1, 1).feature.color,
      createShape([createTerritoryRing(asRingId(`${id}r`), vertices.map((v) => v.id))]),
    );
    return [100 + i * 10, { feature, vertices }] as const;
  }));
  return project([history('A', -15), history('B', 15)]);
}

function measured<T>(name: string, run: () => T): T {
  const start = performance.now();
  const result = run();
  if (profile) console.log(`${name}: ${(performance.now() - start).toFixed(1)}ms`);
  return result;
}

function commit(root: DomainProject) {
  const at = timeOf(100);
  const { features, store } = effectiveStateAt(root, at, calendar);
  const targetIds = [fid('A'), fid('B')];
  let f = 0, v = 0, r = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`res-${String(++f)}`),
    nextVertexId: () => asVertexId(`nv-${String(++v)}`),
    nextRingId: () => asRingId(`nr-${String(++r)}`),
  };
  const built = measured('提案', () => buildMergeProposal({
    features, vertices: store, targetIds, parentDecision: parentNone,
    propertyDecision: propertyNew({ attributes: createBasicAttributes('merged', 100, 100), color: features[0]!.color }),
    ids, reusable: createMergeVertexReuseCheck(root.histories, at, calendar),
  }));
  expect(built.status).toBe(MERGE_STATUS.Proposal);
  if (built.status !== MERGE_STATUS.Proposal) throw new Error('提案が断られた');
  const result = measured('確定', () => createLiveMergeBinding({
    getRoot: () => root, nextRingId: ids.nextRingId, nextVertexId: ids.nextVertexId,
  }).startProcess(toMergeEditProposal(built.proposal, at)));
  expect(result.status).toBe(PROCESS_STATUS.Committed);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('確定が断られた');
  expect(result.state.histories.find((h) => h.featureId === built.proposal.resultFeatureId)?.series.entries).toHaveLength(times);
  return result.state;
}

describe('B537: 末端地物2つの新しい年の形を引き継ぐ結合', () => {
  it('予告で求めた座標の和を確定で使い回しても、結果の完全な記録は変わらない', () => {
    const root = input(0.0111);
    const at = timeOf(100);
    const { features } = effectiveStateAt(root, at, calendar);
    const call = vi.spyOn(periodicModule, 'periodicUnion');
    try {
      const notice = measured('予告', () => mergeLaterNotice(root.histories, features, [fid('A'), fid('B')], at, calendar));
      expect(notice.refusal).toBeUndefined();
      expect(notice.inheritedLines).toHaveLength(times - 1);
      expect(call).toHaveBeenCalledTimes(times);
      const first = commit(root);
      expect(call).toHaveBeenCalledTimes(times);
      // 別の座標の材料を先に直接確定し、予告無しで何回も新しい和を作ることも確認する。
      const other = input(0.2211);
      const cold = commit(other);
      expect(call).toHaveBeenCalledTimes(2 * times);
      const again = commit(input(0.2211));
      expect(call).toHaveBeenCalledTimes(2 * times);
      expect(serialize(again)).toEqual(serialize(cold));
      expect(serialize(commit(root))).toEqual(serialize(first));
    } finally {
      call.mockRestore();
    }
  }, 120000);
});
