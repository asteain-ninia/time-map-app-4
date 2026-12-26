// UI layer (右サイドバー / 時間軸): 上位領域の存続期間の編集で最上位になる下位領域の文（B761）。数えるのは確定と同じ空打ちの
// 前後の記録から（`domain/affiliation/children-left-top-level.ts`）。歴史の錨を削除する前と存続期間を保存する前の確認が、この
// 1 本を通す。「この年で終了する」の確認は、見ている年を基準に言うので別の文を持つ（`end-here-impact.ts`）。純粋。

import { childrenLeftTopLevel } from '../../domain/affiliation/children-left-top-level';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { idToString, type FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { DomainRoot } from '../consistency-context';
import type { ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatTimePoint } from '../timeline/time-display';

import { summarizeNames } from './delete-impact';
import { PROPERTY_STRINGS } from './messages';

/** 最上位になる下位領域の文（区間が同じものを 1 文にまとめる。無ければ空）。 */
export function promotedChildrenLines(
  before: DomainRoot,
  after: DomainRoot,
  parentId: FeatureId,
  calendar: Calendar,
): readonly string[] {
  const byRange = new Map<string, string[]>();
  for (const { featureId, intervals } of childrenLeftTopLevel(before.histories, after.histories, parentId, calendar)) {
    const range = intervals
      .map(({ start, end }) => PROPERTY_STRINGS.anchorDeleteRange(formatTimePoint(start), end === null ? null : formatTimePoint(end)))
      .join(PROPERTY_STRINGS.existenceRunSeparator);
    const name = featureDisplayNameIn(before.histories, featureId, intervals[0]!.start, calendar) ?? idToString(featureId);
    byRange.set(range, [...(byRange.get(range) ?? []), name]);
  }
  return [...byRange].map(([range, names]) => PROPERTY_STRINGS.promotedChildren(names.length, summarizeNames(names), range));
}

/** 確認の画面の群。`lines` が空なら出ない。 */
export function promotedChildrenGroup(lines: readonly string[]): ImpactGroup {
  return { testId: 'promoted', heading: PROPERTY_STRINGS.endHereImpactHeadingPromoted, lines };
}
