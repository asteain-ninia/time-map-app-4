// 歴史の錨が無くなる前の確認が言う、利用者が書いた変化の文。［○年で終了する］と歴史の錨の削除の両方が使う。

import { copiesFormerChildren } from '../../domain/affiliation/aggregate-leaf-period';
import type { AnchorEntry } from '../../domain/anchor-series';
import type { FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt } from '../live-lookup';

import { ANCHOR_DIFF_STRINGS, changeSentence, userChangesBetween } from './anchor-diff';
import { shownFeatureName } from './derived-values';
import { PROPERTY_STRINGS } from './messages';

/** `entry` が無くなって `previous`（1 つ古い歴史の錨）の内容が続くとき、無くなる変化の文。言うことが無ければ undefined。 */
export function removedAnchorChangesText(
  root: DomainRoot,
  featureId: FeatureId,
  { previous, entry }: { readonly previous: AnchorEntry; readonly entry: AnchorEntry },
  calendar: Calendar,
): string | undefined {
  const parentName = (id: FeatureId, ...years: readonly TimePoint[]): string => {
    const parent = years.map((year) => featureByIdAt(root, year, id)).find((f) => f !== undefined);
    return parent === undefined ? PROPERTY_STRINGS.unknownParentName : shownFeatureName(parent);
  };
  const changes = userChangesBetween(previous, entry, featureId, {
    before: (id) => parentName(id, entry.start, previous.start),
    after: (id) => parentName(id, entry.start),
  }, () => !copiesFormerChildren(root.histories, featureId, entry, calendar));
  return changes.length === 0 ? undefined : changes.map(changeSentence).join(ANCHOR_DIFF_STRINGS.separator);
}

/**
 * ［○年で終了する］で無くなる歴史の錨 `entry` について確認で言うこと。変化が無い歴史の錨も、無くなることは言う（B1153）。
 * ただし、下位領域の有無で面と集約地物が入れ替わっただけの歴史の錨は、アプリが作ったものなので言わない（B971。undefined）。
 */
export function removedAnchorNotice(
  root: DomainRoot,
  featureId: FeatureId,
  removed: { readonly previous: AnchorEntry; readonly entry: AnchorEntry },
  calendar: Calendar,
): { readonly changes: string | undefined } | undefined {
  const changes = removedAnchorChangesText(root, featureId, removed, calendar);
  const kindIn = ({ anchor }: AnchorEntry) => anchor.snapshot.features.find((f) => f.id === featureId)?.kind;
  return changes === undefined && kindIn(removed.previous) !== kindIn(removed.entry) ? undefined : { changes };
}
