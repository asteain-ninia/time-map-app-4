// 合体した年より新しい年について、結合のダイアログで言う文。確定と同じ計画から作る。
//
// - 結果地物が引き継ぐ変化: 形が変わる年、主体が終わる年、結果地物が終わる年、また現れる主体。
//   集約地物を含むなら、直轄領の形が変わる年。
// - 消える歴史の錨: 消える地物の、より新しい歴史の錨の年。形だけが変わる年は上の行が言うので除く。
//   名前なども変わる年では、形のほかは引き継がないと言う。
// - 結合できない断り: 合わせた形を作れない年があるとき。上の 2 つは出さない。

import { featureRecordAtIn, findHistoryIn } from '../../domain/editing/containing-history';
import { featureDisplayName, type Feature } from '../../domain/feature';
import { FEATURE_NAME_TEXT } from '../../domain/feature-name-strings';
import { buildForest } from '../../domain/hierarchy/forest';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { FeatureId } from '../../domain/ids';
import { planMergeTargetFates } from '../../domain/merge/later-anchors';
import { planMergeLaterEvents, type MergeChildChange, type MergeLaterEvents } from '../../domain/merge/later-events';
import { msgMergeLaterShape } from '../../domain/merge/messages';
import { classifyMerge, mergeEndingTargets, MERGE_KIND } from '../../domain/merge/proposal';
import { mergeTargetReturns } from '../../domain/merge/result-period';
import { previewMergeResultSeries, type MergeSeriesPlan } from '../../domain/merge/result-series';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import { summarizeNames } from '../property/delete-impact';
import { MERGE_OPTIONS_STRINGS, MERGE_OPTIONS_TEXT } from './strings';

/** 結合のダイアログが、結合した年より新しい年について言うこと（何も無ければ行は空）。 */
export interface MergeLaterNotice {
  /**
   * より新しい年に合わせた形を作れないため結合できない理由。結合できる場合は無く、ある場合は行が
   * 空になる。
   */
  readonly refusal?: string;
  /** 結果地物が引き継ぐ変化（同じ時点は 1 行）。 */
  readonly inheritedLines: readonly string[];
  /**
   * 消える地物の、一緒に消えるより新しい歴史の錨（「「国 N」には、3500年からの
   * 錨があります。」）と、形の変化だけを引き継ぐ歴史の錨の行。
   */
  readonly laterAnchorLines: readonly string[];
}

export const NO_MERGE_LATER_NOTICE: MergeLaterNotice = { inheritedLines: [], laterAnchorLines: [] };

type NameOf = (id: FeatureId) => string;

/** 合体した年より新しい 1 つの時点の変化。 */
interface LaterChange {
  readonly at: TimePoint;
  /** 形の変化を結果地物が引き継ぐ主体。 */
  readonly changed: readonly { readonly featureId: FeatureId; readonly text: string }[];
  /** 終わって、結果地物からその部分が外れる主体。 */
  readonly ended: readonly FeatureId[];
  readonly children: readonly string[];
}

/** 末端地物どうしの計画の変化。 */
function changesOfSeries(plan: MergeSeriesPlan | undefined, nameOf: NameOf): LaterChange[] {
  if (plan?.kind !== 'ok') return [];
  return plan.steps.map(({ at, changed, ended }) => ({
    at,
    changed: changed.map((featureId) => ({ featureId, text: MERGE_OPTIONS_STRINGS.inheritedShapeChange(nameOf(featureId)) })),
    ended,
    children: [],
  }));
}

/** その年の同じ変化を州ごとに繰り返さず、行き先ごとにまとめる。 */
function childChangeLines(changes: readonly MergeChildChange[], nameOf: NameOf): string[] {
  const groups: { change: MergeChildChange; ids: FeatureId[] }[] = [];
  for (const change of changes) {
    const group = groups.find((g) =>
      g.change.kind === change.kind &&
      (change.kind !== 'moved' || (g.change.kind === 'moved' && g.change.destinationId === change.destinationId)));
    if (group === undefined) groups.push({ change, ids: [change.featureId] });
    else group.ids.push(change.featureId);
  }
  const order: Record<MergeChildChange['kind'], number> = { moved: 0, topLevel: 1, ended: 2, added: 3 };
  const parentKey = (c: MergeChildChange): string => c.kind === 'moved' ? String(c.destinationId) : '';
  groups.sort((a, b) => order[a.change.kind] - order[b.change.kind] ||
    (parentKey(a.change) < parentKey(b.change) ? -1 : parentKey(a.change) > parentKey(b.change) ? 1 : 0));
  return groups.map(({ change, ids }) => {
    const names = summarizeNames(ids.sort().slice(0, 2).map((id) => FEATURE_NAME_TEXT.quoted(nameOf(id))), 2, ids.length, '');
    switch (change.kind) {
      case 'moved': return MERGE_OPTIONS_STRINGS.inheritedChildrenMoved(names, nameOf(change.destinationId));
      case 'topLevel': return MERGE_OPTIONS_STRINGS.inheritedChildrenTopLevel(names);
      case 'ended': return MERGE_OPTIONS_STRINGS.inheritedChildrenEnded(names);
      case 'added': return MERGE_OPTIONS_STRINGS.inheritedChildrenAdded(names);
    }
  });
}

/** 集約地物を含む結合の計画の変化。 */
function changesOfEvents(
  { events }: Extract<MergeLaterEvents, { readonly kind: 'ok' }>,
  nameOf: NameOf,
  nameAt: (id: FeatureId, at: TimePoint) => string,
): LaterChange[] {
  return events.map(({ at, changed, ended, children }) => ({
    at,
    changed: changed.map(({ featureId, asLeaf }) => ({
      featureId,
      text: (asLeaf ? MERGE_OPTIONS_STRINGS.inheritedLeafIntoDirectDomain : MERGE_OPTIONS_STRINGS.inheritedDirectDomainChange)(
        nameOf(featureId),
      ),
    })),
    ended,
    children: childChangeLines(children, (id) => nameAt(id, at)),
  }));
}

function inheritedLinesOf(laterChanges: readonly LaterChange[], end: TimePoint | null, nameOf: NameOf): string[] {
  const lines = laterChanges.flatMap(({ at, changed, ended, children }) => {
    const changes = [...changed.map((c) => c.text), ...ended.map((id) => MERGE_OPTIONS_STRINGS.inheritedPartEnds(nameOf(id))), ...children];
    // 頂点の番号だけが替わる時点は言わない。
    return changes.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(at), changes)];
  });
  if (end !== null) {
    lines.push(MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(end), [MERGE_OPTIONS_STRINGS.inheritedResultEnds]));
  }
  return lines;
}

/**
 * `at` に `targetIds` を合体するときの、より新しい年についての文。`features` は `at` に存在する
 * 地物。`carryAcrossAbsence` は、存在しない期間の後の扱いの選択。選択肢を表示していなければ
 * 渡さない。
 */
export function mergeLaterNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
  carryAcrossAbsence?: CarryAcrossAbsence,
): MergeLaterNotice {
  if (targetIds.length === 0) return NO_MERGE_LATER_NOTICE;
  const nameOf: NameOf = (id) => {
    const feature = features.find((f) => f.id === id);
    return feature === undefined ? String(id) : featureDisplayName(feature);
  };
  const endingIds = mergeEndingTargets(features, targetIds);
  const leafOnly = classifyMerge(buildForest(features), targetIds) === MERGE_KIND.LeafOnly;
  const plan = leafOnly
    ? previewMergeResultSeries(histories, targetIds, at, calendar, {
        omitEmptyNotice: true,
        ...(carryAcrossAbsence === undefined ? {} : { carryAcrossAbsence }),
      })
    : planMergeLaterEvents(histories, targetIds, endingIds, at, calendar, carryAcrossAbsence);
  if (plan?.kind === 'refused') {
    return {
      ...NO_MERGE_LATER_NOTICE,
      refusal: msgMergeLaterShape(formatTimePoint(plan.at), plan.featureIds.map(nameOf)),
    };
  }
  // 新しく加わる州などは結合した年には無い。変化した年の名前を使い、終了で記録が無い時は直前の名を使う。
  const nameAt = (id: FeatureId, time: TimePoint): string => {
    const record = featureRecordAtIn(histories, id, time, calendar);
    if (record !== undefined) return featureDisplayName(record);
    const entries = findHistoryIn(histories, id)?.history.series.entries ?? [];
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i]!;
      if (compare(entry.start, time, calendar) >= 0) continue;
      const previous = entry.anchor.snapshot.features.find((f) => f.id === id);
      if (previous !== undefined) return featureDisplayName(previous);
    }
    return nameOf(id);
  };
  const laterChanges = plan !== undefined && 'events' in plan
    ? changesOfEvents(plan, nameOf, nameAt)
    : changesOfSeries(plan, nameOf);
  const fates =
    plan !== undefined && 'events' in plan ? plan.fates : planMergeTargetFates(histories, endingIds, at, calendar, carryAcrossAbsence);
  const yearsOf = (starts: readonly TimePoint[]): string => starts.map(formatTimePoint).join(MERGE_OPTIONS_TEXT.yearSeparator);
  const laterAnchorLines = fates.flatMap((fate) => {
    if (!features.some((f) => f.id === fate.featureId)) return [];
    const shapeInherited = (t: TimePoint): boolean =>
      laterChanges.some((c) => c.changed.some((x) => x.featureId === fate.featureId) && compare(c.at, t, calendar) === 0);
    const lost = fate.laterAnchorStarts.filter((t) => !shapeInherited(t));
    const shapeOnly = fate.laterStartsBesidesShape.filter(shapeInherited);
    const name = nameOf(fate.featureId);
    return [
      ...(lost.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.laterAnchorsLine(name, yearsOf(lost))]),
      ...(shapeOnly.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.laterAnchorsShapeOnlyLine(name, yearsOf(shapeOnly))]),
    ];
  });
  if (plan === undefined) return { inheritedLines: [], laterAnchorLines };
  const returns = ('events' in plan ? plan.returns : mergeTargetReturns(histories, targetIds, at, calendar, carryAcrossAbsence)).map((back) =>
    MERGE_OPTIONS_STRINGS.inheritedTargetReturns(nameOf(back.featureId), formatTimePoint(back.at)),
  );
  return { inheritedLines: [...inheritedLinesOf(laterChanges, plan.end, nameOf), ...returns], laterAnchorLines };
}
