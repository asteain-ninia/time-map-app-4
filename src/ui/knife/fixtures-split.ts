// 面を分けて、画面と同じ手順で確定するテストの部品。
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import type { LeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import {
  arrangeIslands,
  checkSplittable,
  createClosedKnifeLine,
  createInheritanceChoiceAt,
  createOpenKnifeLine,
  prepareSplit,
  INITIAL_PLACES,
  SPLIT_CHECK_STATUS,
  toEditProposal,
} from '../../domain/knife/index';

import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y } from '../fixtures-vanish-shape';
import type { LonLat } from '../fixtures-world-circling';
import { featureByIdAt, verticesAt } from '../live-lookup';
import { splitOnScreen } from '../../test-support/screen-proposals';

export const lineOf = (points: readonly LonLat[], closed = false) =>
  (closed ? createClosedKnifeLine : createOpenKnifeLine)(points.map(([lon, lat]) => createCoordinate(lon, lat)));

/**
 * `target` を線で分ける、確定の手続きを始める。新しい地物の番号は NEW1・NEW2…。
 * `places` は飛び地の行き先。続けて分けるときは、番号が重ならないように `idsFrom` を進める。
 */
export function beginSplit(root: DomainRoot, target: string, points: readonly LonLat[], { closed = false, inherit = 0, year = 1000, places = INITIAL_PLACES, idsFrom = 0 } = {}) {
  let n = idsFrom;
  let f = idsFrom;
  const ids = {
    nextFeatureId: () => asFeatureId(`NEW${String((f += 1))}`),
    nextVertexId: () => asVertexId(`new-v${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r${String((n += 1))}`),
  };
  const feature = featureByIdAt(root, Y(year), F(target)) as LeafFeature;
  const store = verticesAt(root, Y(year));
  const line = lineOf(points, closed);
  const check = checkSplittable(feature, store, line);
  if (check.status !== SPLIT_CHECK_STATUS.Splittable) throw new Error(`${check.reason}: ${check.message}`);
  const proposal = splitOnScreen(root, Y(year), {
    target: feature,
    store: store.byId,
    result: arrangeIslands(prepareSplit(feature, store, line).result!, inherit, places),
    choice: createInheritanceChoiceAt(inherit),
    nonInherited: { attributes: createBasicAttributes('新', 0, 9999), color: feature.color },
    ids,
  });
  const binding = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  const edit = toEditProposal(proposal, Y(year));
  return { binding, edit, first: binding.startProcess(edit) };
}
export const trySplit = (...args: Parameters<typeof beginSplit>) => beginSplit(...args).first;
export function split(...args: Parameters<typeof trySplit>): DomainRoot {
  const result = trySplit(...args);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result).slice(0, 400));
  return result.state;
}
