// 右サイドバーと選択中の地物を編集するコマンドで、頂点の持ち主と対象の判定を共有する。
import type { DomainProject } from '../../domain/persistence';
import type { VertexOwnerLookup } from '../../domain/selection';
import type { TimePoint } from '../../domain/time/time-point';
import type { DisplayControlInput } from '../../render/display-pipeline';
import type { FilterState } from '../discovery/filter-state';
import { resolveDisplayFor } from '../map/display-resolution-cache';
import { vertexContextLookupUnderFilter } from '../map/filtered-display';
import type { SessionStoreState } from '../state/store';
import { decideDisplay, targetFeatureIdOf } from './selection-display';

export function propertyOwnerLookup(
  domain: DomainProject, time: TimePoint, control: DisplayControlInput, filter: FilterState,
): VertexOwnerLookup {
  return vertexContextLookupUnderFilter(resolveDisplayFor(domain, time, control), filter);
}

export function selectedPropertyTarget(
  state: Pick<SessionStoreState<DomainProject>, 'selection' | 'domain' | 'currentTime' | 'displayControl' | 'filter'>,
) {
  let lookup: VertexOwnerLookup | undefined;
  const readLookup = () => (lookup ??= propertyOwnerLookup(
    state.domain, state.currentTime, state.displayControl, state.filter,
  ));
  return targetFeatureIdOf(decideDisplay({
    activeFeatureId: state.selection.activeFeature,
    vertexIds: state.selection.vertexIds,
    // 地物が選ばれているときや頂点の選択がないときには、持ち主の表を引く必要がない。
    ownerLookup: {
      ownerOf: id => readLookup().ownerOf(id),
      uniqueCommonOwnerOf: ids => readLookup().uniqueCommonOwnerOf?.(ids) ?? null,
    },
  }));
}
