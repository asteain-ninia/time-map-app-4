// 歴史の錨がなくなる前の確認に表示する、利用者が入力した変更内容の文。「この年で終了する」と、
// 歴史の錨の削除で使う。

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

/**
 * `entry` が無くなって、1 つ古い `previous` の内容が続くときに、無くなる変化の文。無ければ
 * undefined。
 */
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
 * 「この年で終了する」で無くなる歴史の錨 `entry` について知らせる内容。変化が無くても、歴史の錨が
 * 無くなることは知らせる。下位領域の有無で面と集約地物が入れ替わっただけのものは、アプリが
 * 作ったものなので知らせない（undefined）。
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
