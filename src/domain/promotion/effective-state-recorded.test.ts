// 書く側が参照する年の状態（`effectiveStateAt`）は、記録された状態のままにする（問 2 の段 Q2-1）。確定の途中の
// 記録には、読み取りでは存在しない記録（末端地物の下へ移したばかりの直轄領など）がある。読み取りを通すと、その
// 直轄領を下位領域に数えずに行き先の作り替えが空振りし、確定処理が「could not materialize the direct domain」で例外を
// 投げた（前後の比較で見つけた）。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../anchor-series';
import { parentExisting } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../editing/apply-affiliation-proposal';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import { effectiveStateAt } from './materialize-over-time';
import { collectRawIds } from '../project-ids';

const y = timePointYear;

function own(feature: Feature, vertices: readonly Vertex[]): FeatureHistory {
  return { featureId: feature.id, series: { entries: [createAnchorEntry(anchorOf(`${String(feature.id)}@0`, [feature], vertices), y(0), null)] } };
}

/** 集約地物 B（下位領域は A と直轄領 D）と、離れた所の最上位の面 L。 */
function world(): DomainProject {
  const tile = leafTile('D', 0, 0, 10, 10, 'B');
  if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
  const d = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
    parentId: fid('B'),
    directDomain: true,
  });
  const a = leafTile('A', 10, 0, 10, 10, 'B', [tile]);
  const l = leafTile('L', 40, 0, 10, 10);
  return {
    histories: [own(aggregate('B'), []), own(a.feature, a.vertices), own(d, tile.vertices), own(l.feature, l.vertices)],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('書く側の年の断面は記録の断面（問 2）', () => {
  it('所属変更で直轄領を末端地物の下へ移すと、行き先が集約地物に作り替わって確定する', () => {
    const root = world();
    const at = y(100);
    const { features, store } = effectiveStateAt(root, at, CAL);
    const built = buildAffiliationProposalForTargets(features, [fid('D')], parentExisting(fid('L')), {
      idState: createIdGeneratorState(0, 1000),
      now: () => 1,
      vertexStore: store,
      reservedIds: collectRawIds(root),
    });
    if (built.status !== 'proposal') throw new Error(built.status);
    const after = applyAffiliationProposal(root, toAffiliationEditProposal(built.proposal, at), CAL);
    expect(effectiveStateAt(after, at, CAL).features.find((f) => f.id === fid('L'))?.kind).toBe(FEATURE_KIND.Aggregate);
  });
});
