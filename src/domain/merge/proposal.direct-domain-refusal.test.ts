// B274: 結果地物の上位領域に選んだ末端地物から直轄領を作れないとき、結合も所属変更と同じく提案の段で、同じ文で断る。
//
//   npx vitest run src/domain/merge/proposal.direct-domain-refusal.test.ts

import { afterEach, describe, expect, it, vi } from 'vitest';

import { parentCreateWithTerminal, parentExisting, CREATE_TERMINAL, type ParentDecision } from '../affiliation/decision';
import { MSG_AFFILIATION_WORLD_CIRCLING } from '../affiliation/messages';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createLeafFeature, withLeafShape, type LeafFeature } from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import type { DirectDomainForLeafResult } from '../promotion';
import { createShape, createTerritoryRing } from '../ring';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { PROPERTY_DECISION } from './decision';
import { MSG_MERGE_OPERATION_NAME } from './messages';
import { buildMergeProposal, MERGE_STATUS } from './proposal';

type Stage = Extract<DirectDomainForLeafResult, { kind: 'unresolved' }>['stage'];
const fake = vi.hoisted(() => ({ stage: undefined as string | undefined }));

vi.mock('../promotion', async (importOriginal) => {
  const real = await importOriginal<typeof import('../promotion')>();
  return {
    ...real,
    buildDirectDomainForLeaf: (...args: Parameters<typeof real.buildDirectDomainForLeaf>) =>
      fake.stage === undefined ? real.buildDirectDomainForLeaf(...args) : { kind: 'unresolved', stage: fake.stage },
  };
});

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

function face(id: string, corners: readonly (readonly [string, number, number])[]): Face {
  const vertices = corners.map(([v, lon, lat]) => createVertex(asVertexId(v), createCoordinate(lon, lat)));
  return {
    vertices,
    feature: createLeafFeature(
      asFeatureId(id),
      createBasicAttributes(id, 0, 0),
      createColorInfo(true, '#111111', '#222222', '#333333'),
      createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    ),
  };
}

const a = face('A', [['a0', 40, 2], ['m0', 42, 2], ['m1', 42, 4], ['a1', 40, 4]]);
const b = face('B', [['m0', 42, 2], ['b0', 44, 2], ['b1', 44, 4], ['m1', 42, 4]]);
/** A と B を合わせた形。所属変更で P の下へ移す。 */
const ab = face('AB', [['a0', 40, 2], ['m0', 42, 2], ['b0', 44, 2], ['b1', 44, 4], ['m1', 42, 4], ['a1', 40, 4]]);
const square = face('P', [['p0', 30, 0], ['p1', 60, 0], ['p2', 60, 10], ['p3', 30, 10]]);
/** 北緯 60 度で世界を一周する輪と、極へ向かう経線の決まらない輪を持つ面。残りの土地を計算できない。 */
const poleToPole = ((): Face => {
  const cap = face('P', [['p0', 0, 60], ['p1', 120, 60], ['p2', -120, 60]]);
  const strip = face('strip', [['s0', 10, 90], ['s1', 20, 90], ['s2', 20, -90], ['s3', 10, -90]]);
  const circle = createTerritoryRing(asRingId('r-P'), cap.vertices.map((v) => v.id), undefined, 'north');
  return {
    vertices: [...cap.vertices, ...strip.vertices],
    feature: withLeafShape(cap.feature, createShape([circle, ...strip.feature.shape.rings])),
  };
})();
/** 下の辺の途中に、A と AB の左下の頂点 a0 が乗る。 */
const touching = face('P', [['p0', 30, 2], ['p1', 60, 2], ['p2', 60, 10], ['p3', 30, 10]]);

function reparent(parent: Face) {
  return buildAffiliationProposalForTargets([ab.feature, parent.feature], [ab.feature.id], parentExisting(parent.feature.id), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore([...ab.vertices, ...parent.vertices]),
  });
}

function merge(parent: Face, decision: ParentDecision = parentExisting(parent.feature.id)) {
  let n = 0;
  return buildMergeProposal({
    features: [a.feature, b.feature, parent.feature],
    vertices: createVertexStore([...a.vertices, ...b.vertices, ...parent.vertices]),
    targetIds: [a.feature.id, b.feature.id],
    parentDecision: decision,
    propertyDecision: { kind: PROPERTY_DECISION.Inherit, sourceId: a.feature.id },
    ids: {
      nextFeatureId: () => asFeatureId(`f${String((n += 1))}`),
      nextVertexId: () => asVertexId(`v${String((n += 1))}`),
      nextRingId: () => asRingId(`r${String((n += 1))}`),
    },
  });
}

afterEach(() => {
  fake.stage = undefined;
});

describe('B274: 上位領域に選んだ末端地物から直轄領を作れない結合を、提案の段で断る', () => {
  it('残りの土地を計算できない上位領域では、所属変更と同じ文で断る', () => {
    const moved = reparent(poleToPole);
    expect(moved).toMatchObject({ status: 'rejected', kind: 'world-circling', message: MSG_AFFILIATION_WORLD_CIRCLING });
    expect(merge(poleToPole)).toMatchObject({
      status: MERGE_STATUS.Rejected,
      kind: 'direct-domain',
      message: MSG_AFFILIATION_WORLD_CIRCLING,
      detail: { reason: 'world-circling' },
    });
  });

  it('新しく作る上位領域を挟んで置くときも断る', () => {
    const decision = parentCreateWithTerminal({ name: 'N' }, { kind: CREATE_TERMINAL.ExistingTop, topId: poleToPole.feature.id });
    expect(merge(poleToPole, decision)).toMatchObject({ kind: 'direct-domain', message: MSG_AFFILIATION_WORLD_CIRCLING });
  });

  const stages: readonly Stage[] = ['world-circling', 'original', 'children', 'diff', 'add-up', 'build', 'long-edge', 'area-mismatch'];
  for (const [name, parent] of [['頂点が辺の途中に乗らない', square], ['頂点が辺の途中に乗る', touching]] as const) {
    it.each(stages)(`${name}形: 段 %s の種別と文が所属変更と同じ（操作の名前だけが違う）`, (stage) => {
      fake.stage = stage;
      const moved = reparent(parent);
      const merged = merge(parent);
      if (moved.status === 'proposal' || merged.status !== MERGE_STATUS.Rejected) throw new Error('断らなかった');
      expect(merged.kind).toBe('direct-domain');
      expect(merged.detail).toMatchObject({ reason: moved.kind, featureId: parent.feature.id });
      expect(merged.message).toBe(
        moved.message
          .replace('「AB」の頂点', '「A」の頂点')
          .replaceAll('「AB」', '「A」')
          .replace('所属変更を確定', `${MSG_MERGE_OPERATION_NAME}を確定`)
          .replace('もう一度所属変更して', `もう一度${MSG_MERGE_OPERATION_NAME}して`),
      );
    });
  }

  it('直轄領を作れるなら断らず、試しに作った直轄領の番号は結果に出ない', () => {
    const made = merge(square);
    if (made.status !== MERGE_STATUS.Proposal) throw new Error(made.message);
    const top = merge(square, { kind: 'none' });
    if (top.status !== MERGE_STATUS.Proposal) throw new Error(top.message);
    expect(made.proposal.createdIds).toEqual(top.proposal.createdIds);
    expect(made.proposal.nextFeatures.map((f) => f.id)).toEqual(top.proposal.nextFeatures.map((f) => f.id));
  });
});
