import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { fid, history, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId } from '../domain/ids';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { timePointYear } from '../domain/time/time-point';
import { createLiveAffiliationBinding } from './consistency-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { featuresAt, verticesAt } from './live-lookup';

import type { DomainProject } from '../domain/persistence/serialize';

export function b411Project() {
  const tiles: ReturnType<typeof leafTile>[] = [];
  const histories = [...'ABCDEF'].map((id, i) => {
    const tile = leafTile(id, i * 10, 0, 10, 10, undefined, tiles);
    tiles.push(tile);
    return history(id, [{ year: 0, features: [tile.feature], vertices: tile.vertices }]);
  });
  let root: DomainProject = { ...buildEmptyProject(), histories };
  let next = 0;
  for (const [child, parent, year] of [['B', 'E', 2500], ['F', 'B', 1500]] as const) {
    const at = timePointYear(year);
    const proposal = buildAffiliationProposalForTargets(
      featuresAt(root, at), [fid(child)], parentExisting(fid(parent)),
      { idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(root, at), reservedIds: collectRawIds(root) },
    );
    if (proposal.status !== 'proposal') throw new Error(JSON.stringify(proposal));
    const result = createLiveAffiliationBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`b411-v-${String(++next)}`),
      nextRingId: () => asRingId(`b411-r-${String(++next)}`),
    }).startProcess(toAffiliationEditProposal(proposal.proposal, at));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    root = result.state;
  }
  return root;
}
