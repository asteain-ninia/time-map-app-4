// B85 第1項: 結合の確定にも、分割・穴あけと同じ穴・飛び地／形のチェックを行う。結合本体（和）は
// 不変条件検査で守られているが、重なり解決の削りや頂点の付け替えで壊れた面が確定へ至る経路は
// チェックが無いと素通りする。ここでは結果地物の形が壊れている提案を束ねへ渡し、確定せずに
// 拒否することを検証する（通常の結合は通り続ける）。

import { describe, expect, it } from 'vitest';

import { parentNone } from '../../domain/affiliation/decision';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { createLeafFeature, type Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import { MERGE_STATUS, toMergeEditProposal, type MergeProposal } from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import type { DomainProject, FeatureHistory } from '../../domain/persistence/index';
import { createHoleRing, createShape } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';

import { createLiveMergeBinding } from '../consistency-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const Y = timePointYear;

function idPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

function hist(id: string, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: { entries: [createAnchorEntry(anchorOf(`anc-${id}`, features, vertices), Y(0), null)] },
  };
}

/** 隣り合う A（0〜10）・B（10〜20）の世界。 */
function world(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
  return {
    histories: [hist('A', [a.feature], a.vertices), hist('B', [b.feature], b.vertices)],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function proposalOf(root: DomainProject, ids: ShapeToolIdPorts): MergeProposal {
  const merge = mergeOnScreen(root, Y(0), {
    features: featuresAt(root, Y(0)),
    vertices: verticesAt(root, Y(0)),
    targetIds: [fid('A'), fid('B')],
    parentDecision: parentNone,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('結果', 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
    },
    ids,
  });
  if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(merge)}`);
  return merge.proposal;
}

describe('B85: 結合の確定の穴・飛び地／形の関門', () => {
  it('通常の結合は確定する', () => {
    const root = world();
    const ids = idPorts();
    const outcome = createLiveMergeBinding({
      getRoot: () => root,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    }).startProcess(toMergeEditProposal(proposalOf(root, ids), Y(0)));
    expect(outcome.status).toBe(PROCESS_STATUS.Committed);
  });

  it('結果地物の穴が外周からはみ出す形は確定せず、理由を言う', () => {
    const root = world();
    const ids = idPorts();
    const proposal = proposalOf(root, ids);
    const result = proposal.nextFeatures.find((f) => f.id === proposal.resultFeatureId);
    if (result?.kind !== 'leaf') throw new Error('結果地物が末端でない');
    const outer = result.shape.rings[0]!;
    // 外周（0〜20 × 0〜10）の外へはみ出す穴を結果地物へ足した提案。
    const holeVertices = [
      createVertex(asVertexId('hole-0'), createCoordinate(18, 4)),
      createVertex(asVertexId('hole-1'), createCoordinate(24, 4)),
      createVertex(asVertexId('hole-2'), createCoordinate(24, 6)),
      createVertex(asVertexId('hole-3'), createCoordinate(18, 6)),
    ];
    const broken = createLeafFeature(
      result.id,
      result.attributes,
      result.color,
      createShape([outer, createHoleRing(asRingId('hole-r'), holeVertices.map((v) => v.id), outer.id)]),
    );
    const brokenProposal: MergeProposal = {
      ...proposal,
      nextFeatures: proposal.nextFeatures.map((f) => (f.id === result.id ? broken : f)),
      nextVertices: createVertexStore([...proposal.nextVertices.byId.values(), ...holeVertices]),
    };
    const outcome = createLiveMergeBinding({
      getRoot: () => root,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    }).startProcess(toMergeEditProposal(brokenProposal, Y(0)));
    expect(outcome.status).toBe(PROCESS_STATUS.Rejected);
    if (outcome.status === PROCESS_STATUS.Rejected) {
      expect(outcome.message).toContain('この形を確定しませんでした');
    }
  });
});
