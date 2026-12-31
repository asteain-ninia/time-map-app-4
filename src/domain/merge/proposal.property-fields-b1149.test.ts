// B1149: 利用者の共通欄と、地物の同一性・所属の印を混同しない。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../attributes';
import { commonOptionalOf, commonUserOptionalOf, type LeafFeature } from '../feature';

import { parentNone, propertyInherit, propertyNew } from './decision';
import { agg, COLOR, fid, makeIdPorts, rectLeaf, storeOf } from './fixtures';
import { buildMergeProposal, MERGE_STATUS } from './proposal';

const user = { kindLabel: '種別', detailDocument: '本文\n次行', referenceName: '参照' } as const;

function input(direct: boolean) {
  const a = rectLeaf('A', 0, 0, 10, 10);
  const b = rectLeaf('B', 10, 0, 20, 10);
  const source: LeafFeature = {
    ...a.feature, ...user,
    ...(direct ? {
      parentId: fid('P'), directDomain: true as const,
      directDomainNamedByUser: true as const, directDomainColorByUser: true as const,
    } : { topLevelByUser: true as const }),
  };
  const d = rectLeaf('D', -10, 0, 0, 10, 0, 100, fid('P'));
  return {
    source,
    features: direct ? [source, b.feature, agg('P'), d.feature] : [source, b.feature],
    vertices: direct ? storeOf(a, b, d) : storeOf(a, b),
    targetIds: [fid('A'), fid('B')],
    parentDecision: parentNone,
    ids: makeIdPorts(),
  };
}

describe('B1149: 引き継ぐプロパティの範囲', () => {
  it.each([true, false])('共通欄だけを引き継ぐ（直轄領=%s）', (direct) => {
    const { source, ...base } = input(direct);
    expect(commonUserOptionalOf(source)).toEqual(user);
    expect(commonOptionalOf(source)).toEqual({
      ...user, ...(direct ? { parentId: fid('P'), directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true } : { topLevelByUser: true }),
    });
    const built = buildMergeProposal({ ...base, propertyDecision: propertyInherit(source.id) });
    if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built));
    const f = built.proposal.nextFeatures.find((f) => f.id === built.proposal.resultFeatureId)!;
    expect(f).toMatchObject(user);
    for (const key of ['parentId', 'directDomain', 'directDomainNamedByUser', 'directDomainColorByUser', 'topLevelByUser']) {
      expect(f).not.toHaveProperty(key);
    }
  });

  it('新規入力で余分な欄のあるオブジェクトを渡しても、利用者が入力できる欄以外は写さない', () => {
    const { source, ...base } = input(true);
    const built = buildMergeProposal({
      ...base,
      propertyDecision: propertyNew({ ...source, attributes: createBasicAttributes('新規', 0, 100), color: COLOR }),
    });
    if (built.status !== MERGE_STATUS.Proposal) throw new Error(JSON.stringify(built));
    const f = built.proposal.nextFeatures.find((f) => f.id === built.proposal.resultFeatureId)!;
    expect(f.attributes.name).toBe('新規');
    expect(f.kindLabel).toBe(user.kindLabel);
    for (const key of ['detailDocument', 'referenceName', 'parentId', 'directDomain', 'directDomainNamedByUser', 'directDomainColorByUser', 'topLevelByUser']) {
      expect(f).not.toHaveProperty(key);
    }
  });
});
