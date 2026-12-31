// 重なりの解決の画面に出す、地物の呼び名。名前があれば名前、無ければ「名前のない面（1500年に
// 作成）」。内部の id は出さない。年は、その地物が最初に記録された年。

import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { FEATURE_KIND, visibleFeatureName, type Feature, type FeatureKind } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/index';
import { formatTimePoint } from '../timeline/time-display';
import { PARTICIPANT_KIND_TEXT, PARTICIPANT_NAME_STRINGS } from './strings';

/** 名前が無いときの種別の語。集約地物も、地図では面に見えるので「面」と呼ぶ。 */
export const UNNAMED_KIND_WORD: Readonly<Record<FeatureKind, string>> = {
  [FEATURE_KIND.Point]: PARTICIPANT_KIND_TEXT.kindPoint,
  [FEATURE_KIND.Line]: PARTICIPANT_KIND_TEXT.kindLine,
  [FEATURE_KIND.Leaf]: PARTICIPANT_KIND_TEXT.kindLeaf,
  [FEATURE_KIND.Aggregate]: PARTICIPANT_KIND_TEXT.kindAggregate,
};

/** 種類の分からない地物（どこにも見つからない）を呼ぶ語。 */
export const UNKNOWN_KIND_WORD = PARTICIPANT_KIND_TEXT.unknownKind;

/** 呼び名を作る。`withYear` なら、名前があっても作成の年を添える。 */
export function featureCallName(
  name: string | null,
  kindWord: string,
  createdLabel: string | undefined,
  withYear = false,
): string {
  if (name === null) {
    return createdLabel === undefined
      ? PARTICIPANT_NAME_STRINGS.unnamed(kindWord)
      : PARTICIPANT_NAME_STRINGS.unnamedWithYear(kindWord, createdLabel);
  }
  return withYear && createdLabel !== undefined
    ? PARTICIPANT_NAME_STRINGS.namedWithYear(name, createdLabel)
    : name;
}

/**
 * その地物が最初に記録された時刻。その地物が含まれていない歴史の錨は数えない。見つからなければ
 * undefined。
 */
export function createdAtOf(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  calendar: Calendar,
): TimePoint | undefined {
  let earliest: TimePoint | undefined;
  for (const entry of histories.find((h) => h.featureId === featureId)?.series.entries ?? []) {
    if (!entry.anchor.snapshot.features.some((f) => f.id === featureId)) continue;
    if (earliest === undefined || compare(entry.start, earliest, calendar) < 0) earliest = entry.start;
  }
  return earliest;
}

/** 重なりの解決の画面に出す呼び名。見えない文字だけの名前は、名前が無いとみなす。 */
export function participantDisplayName(feature: Feature, createdAt: TimePoint | undefined): string {
  return featureCallName(
    visibleFeatureName(feature),
    UNNAMED_KIND_WORD[feature.kind],
    createdAt === undefined ? undefined : formatTimePoint(createdAt),
  );
}
