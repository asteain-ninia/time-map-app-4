// 頂点の選択の見直しに使う、いまの根での頂点の持ち主の判定。描画や当たり判定と同じ対応表を
// 読むので、「掴める頂点」と食い違わない。

import type { DomainProject } from '../domain/persistence/index';
import type { FeatureId, VertexId } from '../domain/ids';
import type { TimePoint } from '../domain/time/time-point';

import type { FilterState } from './discovery/index';
import { resolveDisplayFor } from './map/display-resolution-cache';
import { vertexOwnersUnderFilter } from './map/filtered-display';
import type { DisplayControl } from './state/session';
import type { DisplayGrabbabilityResolver } from './state/grabbability';

/**
 * いまの根に結び付けた {@link DisplayGrabbabilityResolver} を作る。根は呼ばれるたびに
 * `getRoot` で読むので、確定の直後は確定した根で答える。
 *
 * 表示の解決は `ownerOf` が呼ばれたときにだけ行う。結果はキャッシュされ、次の描画でも使われる。
 */
export function createLiveGrabbabilityResolver(
  getRoot: () => DomainProject,
): DisplayGrabbabilityResolver {
  return {
    displayOwnersAt: (time: TimePoint, control: DisplayControl, filter: FilterState) => ({
      ownerOf: (vertexId: VertexId): FeatureId | null =>
        vertexOwnersUnderFilter(resolveDisplayFor(getRoot(), time, control), filter).get(vertexId) ??
        null,
    }),
  };
}
