// 結合する国などの直轄領どうしを合わせた形を作れないとき、末端地物どうしの結合と同じく提案の段で、同じ文で断る（FR-51）。
//
//   npx vitest run src/domain/merge/proposal.direct-domain-union.test.ts

import { describe, expect, it } from 'vitest';

import { parentNone } from '../affiliation/decision';
import { aggregate, fid, leafTile } from '../deletion/fixtures';
import type { Feature, LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { createVertexStore, type Vertex } from '../vertex';

import { PROPERTY_DECISION } from './decision';
import { MSG_MERGE_LONG_EDGE } from './messages';
import { buildMergeProposal, MERGE_STATUS } from './proposal';

interface Drawn {
  readonly feature: Feature;
  readonly vertices: readonly Vertex[];
}
const region = (id: string, parent?: string): Drawn => ({ feature: aggregate(id, parent), vertices: [] });
const asDirect = (drawn: Drawn): Drawn => {
  return { ...drawn, feature: { ...(drawn.feature as LeafFeature), directDomain: true } };
};

function merge(drawn: readonly Drawn[], targetIds: readonly string[]) {
  let n = 0;
  return buildMergeProposal({
    features: drawn.map((d) => d.feature),
    vertices: createVertexStore(drawn.flatMap((d) => [...d.vertices])),
    targetIds: targetIds.map(fid),
    parentDecision: parentNone,
    propertyDecision: { kind: PROPERTY_DECISION.Inherit, sourceId: fid(targetIds[0]!) },
    ids: {
      nextFeatureId: () => asFeatureId(`f${String((n += 1))}`),
      nextVertexId: () => asVertexId(`v${String((n += 1))}`),
      nextRingId: () => asRingId(`r${String((n += 1))}`),
    },
  });
}

/** 上下の辺が経度 180 度を渡る面と、東に離れた面。合わせた形は保存できない。 */
const wide = (id: string, parent?: string): Drawn => leafTile(id, -170, -80, 180, 160, parent);
const distant = (id: string, parent?: string): Drawn => leafTile(id, 60, 5, 120, 5, parent);

describe('結合した国の直轄領 1 つに合わせる形を作れない結合を、提案の段で断る', () => {
  it.each([
    ['国どうし', ['A', 'B']],
    ['国と、別の国の直轄領', ['A', 'B直']],
  ])('%s', (_, targets) => {
    const flat = merge([wide('p'), distant('q')], ['p', 'q']);
    expect(flat).toMatchObject({ status: MERGE_STATUS.Rejected, kind: 'long-edge', message: MSG_MERGE_LONG_EDGE });
    const nations = [
      region('A'), leafTile('a', 20, -60, 10, 10, 'A'), asDirect(wide('A直', 'A')),
      region('B'), leafTile('b', 40, -60, 10, 10, 'B'), asDirect(distant('B直', 'B')),
    ];
    expect(merge(nations, targets)).toMatchObject({ status: MERGE_STATUS.Rejected, kind: 'long-edge', message: MSG_MERGE_LONG_EDGE });
  });

  it('合わせた形を作れるなら断らず、試しに合わせた形の番号は編集案に出ない', () => {
    const drawn = [
      region('A'), leafTile('a', 0, 0, 10, 10, 'A'), asDirect(leafTile('A直', 10, 0, 10, 10, 'A')),
      region('B'), leafTile('b', 50, 0, 10, 10, 'B'), asDirect(leafTile('B直', 60, 0, 10, 10, 'B')),
    ];
    const made = merge(drawn, ['A', 'B直']);
    if (made.status !== MERGE_STATUS.Proposal) throw new Error(made.message);
    expect(made.proposal.createdIds).toEqual(['f1']);
    expect([...made.proposal.nextVertices.byId.keys()].filter((id) => String(id).includes('trial'))).toEqual([]);
  });
});
