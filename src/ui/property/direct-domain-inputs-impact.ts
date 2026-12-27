// UI layer (右サイドバー / 時間軸): 直轄領と一緒に無くなる、利用者が直轄領に付けた名前・色などの文（B380・B762）。
// 数えるのは確定と同じ空打ちの前後の記録から（`domain/affiliation/direct-domain-inputs.ts`）。歴史の錨を削除する前・存続期間を
// 保存する前・「この年で終了する」の前の確認が、この 1 本を通す。純粋。

import { DIRECT_DOMAIN_INPUT, type DirectDomainInput, type LostDirectDomainInputs } from '../../domain/affiliation/direct-domain-inputs';
import type { TimeInterval } from '../../domain/affiliation/series-intervals';
import { featureDisplayNameIn } from '../../domain/editing/containing-history';
import { featureDisplayName } from '../../domain/feature';
import { idToString } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { DomainRoot } from '../consistency-context';
import type { ImpactGroup } from '../shell/ImpactConfirmDialog';
import { formatTimePoint } from '../timeline/time-display';

import { PROPERTY_STRINGS, PROPERTY_TEXT } from './messages';

const INPUT_LABEL: Readonly<Record<DirectDomainInput, string>> = {
  [DIRECT_DOMAIN_INPUT.Name]: PROPERTY_STRINGS.nameLabel,
  [DIRECT_DOMAIN_INPUT.Color]: PROPERTY_STRINGS.directDomainInputColor,
  [DIRECT_DOMAIN_INPUT.KindLabel]: PROPERTY_STRINGS.kindLabelLabel,
  [DIRECT_DOMAIN_INPUT.DetailDocument]: PROPERTY_STRINGS.detailDocumentTitle,
  [DIRECT_DOMAIN_INPUT.ReferenceName]: PROPERTY_STRINGS.referenceNameLabel,
};

const rangesText = (intervals: readonly TimeInterval[]): string =>
  intervals
    .map(({ start, end }) => PROPERTY_STRINGS.anchorDeleteRange(formatTimePoint(start), end === null ? null : formatTimePoint(end)))
    .join(PROPERTY_STRINGS.existenceRunSeparator);

/** 無くなる利用者の入力の文（直轄領ごと。無ければ空）。`before` は確定の前の根（上位領域の名前を引く）。 */
export function directDomainInputLines(
  before: DomainRoot,
  lost: readonly LostDirectDomainInputs[],
  calendar: Calendar,
): readonly string[] {
  return lost.map(({ directDomain, ownerId, intervals, names = [], inputs }) => {
    const labels = inputs.map((input) => INPUT_LABEL[input]).join(PROPERTY_TEXT.nameSeparator);
    if (intervals === null) {
      return names.length > 1
        ? PROPERTY_STRINGS.directDomainInputsLostWholeNames(
            names.map((n) => ({ name: featureDisplayName(n.feature), range: rangesText(n.intervals) })), labels,
          )
        : PROPERTY_STRINGS.directDomainInputsLostWhole(featureDisplayName(directDomain), labels);
    }
    return PROPERTY_STRINGS.directDomainInputsLost(
      featureDisplayNameIn(before.histories, ownerId, intervals[0]!.start, calendar) ?? idToString(ownerId),
      featureDisplayName(directDomain),
      rangesText(intervals),
      labels,
    );
  });
}

/** 確認の画面の群。`lines` が空なら出ない。 */
export function directDomainInputsGroup(lines: readonly string[]): ImpactGroup {
  return { testId: 'direct-domain-inputs', heading: PROPERTY_STRINGS.directDomainInputsHeading, lines };
}
