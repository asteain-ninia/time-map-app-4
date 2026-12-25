// 終わりを外す・延ばす前の確認の材料（復活裁定 3=(イ)今のまま＋確認の文、4=(イ)選ばせる）。
//
// 終わりを延ばすと、終わらせたときに最上位になった下位領域は元の所属へ戻るし、直轄領も
// 戻る。逆に、上位領域がその期間に居なければ最上位のまま、下位領域が別の所属へ移って
// いれば戻らない。後の記録の所属が違えば、延ばした期間の所属を選ばせる。
// 材料は確定と同じ空打ち（`previewAnchorIntervalForRoot`）の結果から数えるので、板の文と
// 確定の結果が食い違わない。後の記録の所属を選ばせる形では、選択ごとに空打ちして材料を
// 作り、選んでいるほうの材料を板に出す（「戻らない上位領域」も選んだ所属で数える）。
// 材料が 1 つも無ければ null（通常の操作で毎回止めない）。

import { effectiveEnd, type AnchorEntry } from '../../domain/anchor-series';
import {
  intersectIntervals,
  mergeIntervals,
  subtractIntervals,
  type TimeInterval,
} from '../../domain/affiliation/series-intervals';
import { FEATURE_KIND, isTopLevelByUser, type Feature } from '../../domain/feature';
import { directDomainReading, existenceIndexOf, existenceIntervals, recordedChildrenWithin } from '../../domain/hierarchy/existence';
import { orderedLike } from '../../domain/hierarchy/child-lists';
import type { FeatureId } from '../../domain/ids';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import type { ImpactChoice, ImpactGroup } from '../shell/ImpactConfirmDialog';

import { ANCHOR_INTERVAL_OP, RESTORE_PARENT_CHOICE, type AnchorIntervalEditIntent } from './contracts';
import { PROPERTY_STRINGS } from './messages';

export type SetEndIntent = Extract<
  AnchorIntervalEditIntent,
  { readonly op: typeof ANCHOR_INTERVAL_OP.SetEnd }
>;

/** 延ばした期間 [元の終わり, 新しい終わり)。延ばす操作でなければ null。 */
export function extendedIntervalOf(
  entries: readonly AnchorEntry[],
  index: number,
  newEnd: TimePoint | null,
  calendar: Calendar,
): TimeInterval | null {
  const entry = entries[index];
  if (entry === undefined || entry.end === null) return null;
  if (newEnd !== null && compare(newEnd, entry.end, calendar) <= 0) return null;
  // 終わりを外しても、次の記録の始まりまでしか効かない。
  const end = newEnd ?? entries[index + 1]?.start ?? null;
  if (end !== null && compare(end, entry.end, calendar) <= 0) return null;
  return { start: entry.end, end };
}

function selfOf(entry: AnchorEntry, featureId: FeatureId): Feature | undefined {
  return entry.anchor.snapshot.features.find((f) => f.id === featureId);
}

/** 後の記録のうち、所属が対象の記録と違い、延ばした先がその始まりに届く最初のもの。 */
export interface LaterDifferentParent {
  readonly entry: AnchorEntry;
  readonly parentId: FeatureId | undefined;
}

export function laterDifferentParentOf(
  entries: readonly AnchorEntry[],
  index: number,
  featureId: FeatureId,
  extended: TimeInterval,
  calendar: Calendar,
): LaterDifferentParent | null {
  const self = entries[index] === undefined ? undefined : selfOf(entries[index], featureId);
  if (self === undefined) return null;
  for (let i = index + 1; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (compare(entry.start, extended.start, calendar) <= 0) continue;
    // 延ばした先がこの記録の始まりに届かなければ、後の記録にも届かない。
    if (extended.end !== null && compare(extended.end, entry.start, calendar) < 0) return null;
    const later = selfOf(entry, featureId);
    if (later === undefined) continue;
    if (later.parentId === self.parentId) continue;
    return { entry, parentId: later.parentId };
  }
  return null;
}

export interface UnendConfirmationMaterial {
  readonly groups: readonly ImpactGroup[];
  readonly choices?: ImpactChoice;
}

function rangeText(interval: TimeInterval): string {
  return PROPERTY_STRINGS.anchorDeleteRange(
    formatTimePoint(interval.start),
    interval.end === null ? null : formatTimePoint(interval.end),
  );
}

/**
 * 確認の板の中身。`previewHistories` は空打ちの結果、`nameAt` は仮決定 74 の名前
 * （その年に居ればその年の呼び方、居なければ記録から、無ければ id）。
 * 材料が無ければ null。
 */
export function buildUnendConfirmation(args: {
  readonly histories: readonly FeatureHistory[];
  readonly previewHistories: readonly FeatureHistory[];
  readonly intent: SetEndIntent;
  readonly calendar: Calendar;
  readonly nameAt: (featureId: FeatureId, at: TimePoint) => string;
}): UnendConfirmationMaterial | null {
  const { histories, previewHistories, intent, calendar, nameAt } = args;
  const entries = histories.find((h) => h.featureId === intent.featureId)?.series.entries;
  if (entries === undefined) return null;
  const index = entries.findIndex((e) => e.anchor.id === intent.anchorId);
  const entry = entries[index];
  if (entry === undefined) return null;
  const extended = extendedIntervalOf(entries, index, intent.newEnd, calendar);
  if (extended === null) return null;
  const self = selfOf(entry, intent.featureId);
  const beforeIndex = existenceIndexOf(histories, calendar);
  const previewIndex = existenceIndexOf(previewHistories, calendar);
  const where = (parentId: FeatureId | undefined, at: TimePoint): string =>
    PROPERTY_STRINGS.unendWhere(parentId === undefined ? null : nameAt(parentId, at));

  // d. の材料（後の記録の所属）も先に引く。a. は選んだ所属で数えるため。
  const later = laterDifferentParentOf(entries, index, intent.featureId, extended, calendar);
  // 延ばした期間の所属。後の記録の所属へ早める選択ならそちら、無ければ元の所属。
  // 最上位を選んだ（undefined）形では、選択肢の文が「最上位」と言っているので警告行は要らない。
  const chosenParentId =
    intent.restoreParentChoice === RESTORE_PARENT_CHOICE.Later && later !== null
      ? later.parentId
      : self?.parentId;

  // a. 戻らない上位領域: 選んだ所属の指す上位領域が延ばした期間の一部で存在しない。
  const parentLines: string[] = [];
  if (chosenParentId !== undefined) {
    const absent = intersectIntervals(
      subtractIntervals([extended], existenceIntervals(previewIndex, chosenParentId), calendar),
      existenceIntervals(previewIndex, intent.featureId),
      calendar,
    );
    for (const interval of absent) {
      parentLines.push(
        PROPERTY_STRINGS.unendParentAbsent(nameAt(chosenParentId, interval.start), rangeText(interval)),
      );
    }
  }

  // b. 戻らない下位領域: 終わらせる前の年にこの地物を指していた子が、延ばした期間には指していない。
  // 空打ちの結果で見る（帳簿で最上位になっていた子は戻るので数えない。印つき最上位・
  // 別の所属は戻らない）。
  const childLines: string[] = [];
  if (self?.kind === FEATURE_KIND.Aggregate) {
    const children = recordedChildrenWithin(beforeIndex, intent.featureId, [{ start: entry.start, end: extended.start }]);
    // 行の順だけは、書かれた一覧の順に合わせる。
    for (const childId of orderedLike(children, self.childIds)) {
      const own = previewHistories.find((h) => h.featureId === childId);
      const sources = own !== undefined ? [own] : previewHistories;
      const segments: { interval: TimeInterval; parentId: FeatureId | undefined; marked: boolean }[] = [];
      for (const history of sources) {
        const childEntries = history.series.entries;
        childEntries.forEach((childEntry, i) => {
          const child = selfOf(childEntry, childId);
          if (child === undefined || child.parentId === intent.featureId) return;
          const span: TimeInterval = {
            start: childEntry.start,
            end: effectiveEnd(childEntries, i, calendar),
          };
          for (const interval of intersectIntervals([span], [extended], calendar)) {
            segments.push({ interval, parentId: child.parentId, marked: isTopLevelByUser(child) });
          }
        });
      }
      segments.sort((a, b) => compare(a.interval.start, b.interval.start, calendar));
      // 同じ所属の区間はつなぐ。
      const merged: typeof segments = [];
      for (const segment of segments) {
        const last = merged[merged.length - 1];
        if (
          last !== undefined &&
          last.parentId === segment.parentId &&
          last.marked === segment.marked &&
          last.interval.end !== null &&
          compare(last.interval.end, segment.interval.start, calendar) >= 0
        ) {
          if (
            segment.interval.end === null ||
            (last.interval.end !== null && compare(segment.interval.end, last.interval.end, calendar) > 0)
          ) {
            last.interval = { start: last.interval.start, end: segment.interval.end };
          }
        } else {
          merged.push({ ...segment });
        }
      }
      for (const segment of merged) {
        childLines.push(
          PROPERTY_STRINGS.unendChildNotReturning(
            nameAt(childId, segment.interval.start),
            rangeText(segment.interval),
            where(segment.parentId, segment.interval.start),
          ),
        );
      }
    }
  }

  // c. 直轄領も戻る: 延ばした期間のうち、空打ちの前は直轄領でなく、後はこの地物の直轄領である区間。
  const directDomainLines: string[] = [];
  for (const ddId of previewIndex.spansOf.keys()) {
    const { attached } = directDomainReading(previewIndex, ddId, intent.featureId);
    if (attached.length === 0) continue;
    const was = directDomainReading(beforeIndex, ddId, intent.featureId).attached;
    const returning = intersectIntervals(subtractIntervals(attached, was, calendar), [extended], calendar);
    for (const interval of mergeIntervals(returning, calendar)) {
      directDomainLines.push(
        PROPERTY_STRINGS.unendDirectDomainReturns(nameAt(ddId, interval.start), rangeText(interval)),
      );
    }
  }

  // d. 後ろに所属の違う記録がある: 延ばした期間の所属を選ばせる。
  const laterLines =
    later === null
      ? []
      : [
          PROPERTY_STRINGS.unendLaterAffiliation(
            formatTimePoint(later.entry.start),
            where(later.parentId, later.entry.start),
          ),
        ];

  const groups: ImpactGroup[] = [
    { testId: 'unend-parent', heading: PROPERTY_STRINGS.unendHeadingParent, lines: parentLines },
    { testId: 'unend-children', heading: PROPERTY_STRINGS.unendHeadingChildren, lines: childLines },
    {
      testId: 'unend-direct-domain',
      heading: PROPERTY_STRINGS.unendHeadingDirectDomain,
      lines: directDomainLines,
    },
    { testId: 'unend-later', heading: PROPERTY_STRINGS.unendHeadingLater, lines: laterLines },
  ];
  if (groups.every((g) => g.lines.length === 0)) return null;
  return {
    groups,
    ...(later === null || self === undefined
      ? {}
      : {
          choices: {
            heading: PROPERTY_STRINGS.unendChoiceHeading,
            options: [
              {
                value: RESTORE_PARENT_CHOICE.Original,
                label: PROPERTY_STRINGS.unendChoiceOriginal(where(self.parentId, extended.start)),
              },
              {
                value: RESTORE_PARENT_CHOICE.Later,
                label: PROPERTY_STRINGS.unendChoiceLater(where(later.parentId, later.entry.start)),
              },
            ],
            defaultValue: RESTORE_PARENT_CHOICE.Original,
          },
        }),
  };
}
