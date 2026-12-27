// 世界の全部の国（点の無い一周の外周 1 本。技術方針 §6.27、B660）が関わる、所属変更・下位領域の追加・重なりの
// 解決を、画面と同じ単位でまとめて確定する。土地が増減せず、編集した年より古い年が変わらず、元に戻せることを
// 確認する。
import { describe, expect, it } from 'vitest';

import { parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { serialize } from '../domain/persistence/index';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding, createLiveAffiliationBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { Y, hist, issues, project, reopen } from './fixtures-vanish-shape';
import { box, face, N, oneYear, type Face, type RingSpec } from './fixtures-world-circling';
import { featuresAt, verticesAt } from './live-lookup';

const WHOLE: RingSpec = { at: [], side: N };
const SEA = box(20, 0, 60, 30);

const access = (root: DomainRoot) => {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r${String((n += 1))}`),
  };
};
/** その年の面ごとの「上位領域・直轄領・外周の側と頂点の数・穴の頂点の数」。 */
const facesAt = (root: DomainRoot, year: number): string[] =>
  featuresAt(root, Y(year)).flatMap((f) => (f.kind !== FEATURE_KIND.Leaf ? [] : [[
    f.directDomain === true ? '直轄領' : String(f.id),
    ...(f.parentId === undefined ? [] : [`上位=${String(f.parentId)}`]),
    ...f.shape.rings.map((r) => `${r.kind === 'hole' ? '穴' : '土地'}${r.circlingSide ?? ''}${String(r.vertexIds.length)}`),
  ].join(' ')])).sort();

function committed(before: DomainRoot, result: ProcessResult<DomainRoot>): DomainRoot {
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`process:${result.status}`);
  const after = result.state;
  expect(issues(after)).toEqual([]);
  expect(serialize(result.command.undo(after).state)).toEqual(serialize(before));
  expect(serialize(reopen(after))).toEqual(serialize(after));
  return after;
}
function reparent(root: DomainRoot, year: number, id: string, decision: ParentDecision): DomainRoot {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [asFeatureId(id)], decision, {
    idState: createIdGeneratorState(), now: () => 0, reservedIds: collectRawIds(root), vertexStore: verticesAt(root, t),
  });
  if (built.status !== 'proposal') throw new Error(`proposal:${built.status}`);
  return committed(root, createLiveAffiliationBinding(access(root)).startProcess(toAffiliationEditProposal(built.proposal, t)));
}
/** 面を追加し、重なりは全部 `keep` を残す側にして確定する。 */
function add(root: DomainRoot, year: number, added: Face, keep: string): DomainRoot {
  const binding = createLiveAddBinding(access(root));
  const proposal = createEditProposal(added.feature.id, Y(year), {
    feature: added.feature, vertices: added.vertices, sharedCandidateIds: new Map(),
  });
  let result = binding.startProcess(proposal);
  for (let round = 0; round < 4 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
    result = applyToEnd(binding, proposal)(result.conflicts.map(({ id, a, b }) => {
      const [kept, trimmed] = String(a.featureId) === keep ? [a, b] : [b, a];
      return { conflictId: id, priorityFeatureId: kept.featureId, adjustFeatureId: trimmed.featureId };
    }));
  }
  return committed(root, result);
}

describe('所属変更', () => {
  const before = project([oneYear(face('A', WHOLE, [SEA])), oneYear(face('B', SEA))]);
  const apart = ['A 土地north0 穴4', 'B 土地4'];

  it('途中の年で世界の全部の国を上位領域にすると、同じ土地の直轄領ができ、外すと独立した国に戻る', () => {
    const under = reparent(before, 1200, 'B', parentExisting(asFeatureId('A')));
    expect(facesAt(under, 1000)).toEqual(apart);
    expect(facesAt(under, 1200)).toEqual(['B 上位=A 土地4', '直轄領 上位=A 土地north0 穴4']);

    const back = reparent(under, 1500, 'B', parentNone);
    expect(facesAt(back, 1000)).toEqual(apart);
    expect(facesAt(back, 1200)).toEqual(facesAt(under, 1200));
    expect(facesAt(back, 1500).filter((x) => x.startsWith('B'))).toEqual(['B 土地4']);
    expect(facesAt(back, 1500).filter((x) => x.includes('土地north0'))).toHaveLength(1);
  });

  it('世界の全部の国を、海の中の国の下位領域にできる', () => {
    const after = reparent(before, 1200, 'A', parentExisting(asFeatureId('B')));
    expect(facesAt(after, 1000)).toEqual(apart);
    expect(facesAt(after, 1200)).toEqual(['A 上位=B 土地north0 穴4', '直轄領 上位=B 土地4']);
  });
});

describe('面の追加', () => {
  const whole = face('A', WHOLE);
  const north = face('A', { at: [[0, 20], [120, 20], [-120, 20]], side: N });
  /** 1000 年は世界の全部、1500 年は北緯 20 度より北。 */
  const before = project([hist('A', [
    { year: 1000, end: 1500, features: [whole.feature], vertices: whole.vertices },
    { year: 1500, features: [north.feature], vertices: north.vertices },
  ])]);
  const drawn = box(-40, 40, 0, 60);

  it('描いた面を残すと、世界の全部の国は、どちらの年でもその範囲だけ穴になる', () => {
    const after = add(before, 1000, face('B', drawn), 'B');
    expect(facesAt(after, 1000)).toEqual(['A 土地north0 穴4', 'B 土地4']);
    expect(facesAt(after, 1500)).toEqual(['A 土地north3 穴4', 'B 土地4']);
  });

  it('世界の全部の国の下位領域を描くと、残りが、点の無い外周と穴の直轄領になる', () => {
    const child = face('B', drawn);
    const after = add(before, 1000, { ...child, feature: { ...child.feature, parentId: asFeatureId('A') } }, 'B');
    expect(facesAt(after, 1000)).toEqual(['B 上位=A 土地4', '直轄領 上位=A 土地north0 穴4']);
    expect(facesAt(after, 1500)).toEqual(['B 上位=A 土地4', '直轄領 上位=A 土地north3 穴4']);
  });

  it('世界の全部の面を描き、すでにある国を残すと、残りの土地になる', () => {
    const start = project([oneYear(face('B', drawn))]);
    expect(facesAt(add(start, 1000, whole, 'B'), 1000)).toEqual(['A 土地north0 穴4', 'B 土地4']);
  });
});
