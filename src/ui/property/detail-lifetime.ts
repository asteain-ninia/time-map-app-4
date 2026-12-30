// 詳細パネルの存続期間の文。右サイドバーと同じ期間から、同じ {@link existenceLabelOf} で作る。

import { displayedIntervals } from '../../domain/hierarchy/sole-direct-domain';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';

import { liveExistenceIndex } from '../live-lookup';

import { existenceLabelOf } from './existence-label';

export function detailLifetimeLabel(
  root: DomainProject,
  featureId: FeatureId,
  calendar: Calendar,
): string | undefined {
  return existenceLabelOf(displayedIntervals(liveExistenceIndex(root, calendar), featureId));
}
