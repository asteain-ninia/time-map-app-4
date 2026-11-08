// UI layer (property): 詳細のパネルの「続く」の文を、根・地物・いまの年から引く（4 回目の 1-7）。
//
// 右の欄（`PropertyPanel`）が使う系列と同じものを同じ順に引く（`SidebarContent` の
// `governingSeriesOf` → 自分の履歴）。文そのものは `existenceLabelOf` の 1 本。

import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import { resolveGoverningSeries } from '../time/governing-series';

import { existenceLabelOf } from './existence-label';

export function detailLifetimeLabel(
  root: DomainProject,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): string | undefined {
  const governing = resolveGoverningSeries(root, featureId, at, calendar, '');
  const series =
    governing?.series ?? root.histories.find((h) => h.featureId === featureId)?.series ?? null;
  if (series === null) return undefined;
  return existenceLabelOf(series.entries, featureId, calendar);
}
