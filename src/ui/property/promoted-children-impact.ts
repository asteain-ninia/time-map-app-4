// 上位領域の存続期間の編集で、最上位になる下位領域についての文。確定と同じ処理を試した前後の
// 記録から求める（`domain/affiliation/children-left-top-level.ts`）。歴史の錨を削除する前と、
// 存続期間を保存する前の確認で使う。「この年で終了する」は、表示している年を基準にするため別の文を
// 使う（`end-here-impact.ts`）。

import {
  childrenLeftTopLevel, childrenOfEndedParentsLeftTopLevel, directDomainsLeftTopLevel, type EndedWithParent,
} from '../../domain/affiliation/children-left-top-level';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { idToString, type FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import type { ImpactChoice, ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatTimePoint } from '../timeline/time-display';

import { summarizeNames } from './delete-impact';
import { rangesText } from './direct-domain-inputs-impact';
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
    const range = rangesText(intervals);
    const name = featureDisplayNameIn(before.histories, featureId, intervals[0]!.start, calendar) ?? idToString(featureId);
    byRange.set(range, [...(byRange.get(range) ?? []), name]);
  }
  return [
    ...[...byRange].map(([range, names]) => PROPERTY_STRINGS.promotedChildren(names.length, summarizeNames(names), range)),
    ...promotedDescendantLines(before, after.histories, parentId, calendar),
  ];
}

/** 一緒に終了する上位領域と、その下で最上位になる地物を示す。 */
export function promotedDescendantLines(
  before: DomainRoot,
  after: DomainRoot['histories'],
  targetId: FeatureId,
  calendar: Calendar,
): readonly string[] {
  const groups = new Map<string, { parent: string; range: string; names: string[] }>();
  for (const { endedParentId, featureId, intervals } of childrenOfEndedParentsLeftTopLevel(before.histories, after, targetId, calendar)) {
    for (const interval of intervals) {
      const range = rangesText([interval]);
      const key = JSON.stringify([endedParentId, range]);
      const name = (id: FeatureId): string =>
        featureDisplayNameIn(before.histories, id, interval.start, calendar) ?? idToString(id);
      const group = groups.get(key) ?? { parent: name(endedParentId), range, names: [] };
      group.names.push(name(featureId));
      groups.set(key, group);
    }
  }
  return [...groups.values()].map(({ parent, range, names }) =>
    PROPERTY_STRINGS.promotedDescendants(parent, names.length, summarizeNames(names), range));
}

/** 上位領域が終わった後に、最上位の地物として残る直轄領の文。 */
export function releasedDirectDomainLines(before: DomainRoot, after: DomainRoot, calendar: Calendar): readonly string[] {
  return directDomainsLeftTopLevel(before.histories, after.histories, calendar).map(({ featureId, at, returnsAt }) =>
    PROPERTY_STRINGS.endHereImpactDirectDomainStays(
      featureDisplayNameIn(after.histories, featureId, at, calendar) ?? idToString(featureId),
      formatTimePoint(at), returnsAt === null ? null : formatTimePoint(returnsAt),
    ));
}

/**
 * 上位領域と同じ年に終わる下位領域と直轄領の文。終わる年と戻る年が同じ下位領域は、
 * 1 文にまとめる。
 */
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

/**
 * 選択した値を、操作に渡す真偽値に変換する。選択肢を表示していなければ undefined とし、現在の
 * 終了状態と同じになる。
 */
export function endsWithChildrenOf(choice: string | undefined): boolean | undefined {
  return choice === undefined ? undefined : choice === END_CHILDREN_CHOICE.Together;
}

/** 確認の選択肢。`marked` は、いまの記録で一緒に終わるか。`groupsOf` は、選択肢ごとの影響の一覧。 */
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
