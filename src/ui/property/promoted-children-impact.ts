// UI layer (右サイドバー / 時間軸): 上位領域の存続期間の編集で最上位になる下位領域の文言（B761）。確定と同じ
// ドライラン前後の記録から集計する（`domain/affiliation/children-left-top-level.ts`）。歴史の錨を削除する前と
// 存続期間を保存する前の確認が、この関数を使う。「この年で終了する」の確認は、表示中の年を基準に判定するため別の
// 文言を持つ（`end-here-impact.ts`）。純粋。

import {
  childrenLeftTopLevel, directDomainsLeftTopLevel, type EndedWithParent,
} from '../../domain/affiliation/children-left-top-level';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { idToString, type FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import type { ImpactChoice, ImpactGroup } from '../shell/ImpactConfirmDialog';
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

/** 上位領域が終わった後に、最上位の地物として残る直轄領の文。 */
export function releasedDirectDomainLines(before: DomainRoot, after: DomainRoot, calendar: Calendar): readonly string[] {
  return directDomainsLeftTopLevel(before.histories, after.histories, calendar).map(({ featureId, at, returnsAt }) =>
    PROPERTY_STRINGS.endHereImpactDirectDomainStays(
      featureDisplayNameIn(after.histories, featureId, at, calendar) ?? idToString(featureId),
      formatTimePoint(at), returnsAt === null ? null : formatTimePoint(returnsAt),
    ));
}

/** 上位領域と同じ年に終わる下位領域と直轄領の文（下位領域は、終わる年と戻る年が同じものを 1 文にまとめる）。 */
export function endedTogetherLines(root: DomainRoot, ended: readonly EndedWithParent[], calendar: Calendar): readonly string[] {
  const label = (t: TimePoint | null): string | null => (t === null ? null : formatTimePoint(t));
  const nameOf = ({ featureId, at }: EndedWithParent): string =>
    featureDisplayNameIn(root.histories, featureId, at, calendar) ?? idToString(featureId);
  const groups = new Map<string, EndedWithParent[]>();
  for (const e of ended) {
    if (e.directDomain) continue;
    const key = `${formatTimePoint(e.at)} ${label(e.returnsAt) ?? ''}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [
    ...[...groups.values()].map((group) => PROPERTY_STRINGS.endChildrenEnds(
      group.length, summarizeNames(group.map(nameOf)), formatTimePoint(group[0]!.at), label(group[0]!.returnsAt),
    )),
    ...ended.filter((e) => e.directDomain).map((e) =>
      PROPERTY_STRINGS.endChildrenDirectDomainEnds(nameOf(e), formatTimePoint(e.at), label(e.returnsAt))),
  ];
}

/** 下位領域を残すか、同じ年に終わらせるかの選択肢の値。 */
export const END_CHILDREN_CHOICE = { Keep: 'keep', Together: 'together' } as const;
export type EndChildrenChoice = (typeof END_CHILDREN_CHOICE)[keyof typeof END_CHILDREN_CHOICE];

/** 選んだ値を、操作に渡す真偽にする。選択肢を出していなければ undefined（今の終わりと同じにする）。 */
export function endsWithChildrenOf(choice: string | undefined): boolean | undefined {
  return choice === undefined ? undefined : choice === END_CHILDREN_CHOICE.Together;
}

/** 確認の画面の選択肢。`marked` は今の記録で一緒に終わるか、`groupsOf` は選択肢ごとの影響の一覧。 */
export function endChildrenChoices(marked: boolean, groupsOf: (withChildren: boolean) => readonly ImpactGroup[]): ImpactChoice {
  return {
    heading: PROPERTY_STRINGS.endChildrenHeading,
    options: [
      { value: END_CHILDREN_CHOICE.Keep, label: PROPERTY_STRINGS.endChildrenKeep, groups: groupsOf(false) },
      { value: END_CHILDREN_CHOICE.Together, label: PROPERTY_STRINGS.endChildrenTogether, groups: groupsOf(true) },
    ],
    defaultValue: marked ? END_CHILDREN_CHOICE.Together : END_CHILDREN_CHOICE.Keep,
  };
}

/** 確認の画面の群。`lines` が空なら出ない。 */
export function promotedChildrenGroup(lines: readonly string[]): ImpactGroup {
  return { testId: 'promoted', heading: PROPERTY_STRINGS.endHereImpactHeadingPromoted, lines };
}
