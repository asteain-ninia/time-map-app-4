// UI layer (property): 詳細のパネルの「続く」の文を、根と地物から引く（4 回目の 1-7）。
//
// 右の欄（`PropertyPanel`）と同じ区間（`liveExistenceIndex` の存在する区間。地図・一覧と同じ読み取り）から、
// 同じ `existenceLabelOf` の 1 本で文にする。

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
