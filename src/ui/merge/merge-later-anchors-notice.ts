// UI layer (merge): **結合のダイアログが、結合した年より新しい年について言う行**（B218）。
//
// - 結果地物が引き継ぐ変化: 結果地物の形（集約地物を含む結合では、その直轄領の形）が変わる年・主体が終わる年・結果地物が
//   終わる年・終わった後にまた現れる主体。確定と同じ計画から言う（末端地物どうしは `domain/merge/result-series.ts`、集約地物を
//   含む結合は `domain/merge/later-events.ts`。教訓 5.26 / 5.29）。
// - 結合で消える地物の後の年の錨: 消える地物は結合した年で終わるので、一緒に無くなる錨の年。数え方は確定と同じ（消える地物は
//   `mergeEndingTargets`、後の年の錨は `planMergeTargetFates` を確定の前の記録に当てる。アプリが帳簿のために割っただけの錨は
//   入らない）。結果地物が形の変化を引き継ぐ年は、形だけが変わるなら上の行が言うのでここでは言わない。同じ錨で名前・
//   作業メモ・所属なども変わるなら、形の変化のほかは引き継がないことを言う（名前だけを変えた年などは、無くなる錨として残る）。
// - 結合できない断り: 合わせた形を作れない年があるとき（集約地物を含む結合では、結果地物の直轄領の形。
//   `domain/merge/result-direct-domain.ts`）。確定の断りと同じ文で、上の 2 つの行は出さない。
//
// ここは文にするだけ。純粋。

import { featureDisplayName, type Feature } from '../../domain/feature';
import { buildForest } from '../../domain/hierarchy/forest';
import type { CarryAcrossAbsence } from '../../domain/affiliation/parent-carry';
import type { FeatureId } from '../../domain/ids';
import { planMergeTargetFates } from '../../domain/merge/later-anchors';
import { planMergeLaterEvents, type MergeLaterEvents } from '../../domain/merge/later-events';
import { msgMergeLaterShape } from '../../domain/merge/messages';
import { classifyMerge, mergeEndingTargets, MERGE_KIND } from '../../domain/merge/proposal';
import { mergeTargetReturns } from '../../domain/merge/result-period';
import { previewMergeResultSeries, type MergeSeriesPlan } from '../../domain/merge/result-series';
import type { FeatureHistory } from '../../domain/persistence/serialize';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { formatTimePoint } from '../timeline/time-display';
import { MERGE_OPTIONS_STRINGS, MERGE_OPTIONS_TEXT } from './strings';

/** 結合のダイアログが、結合した年より新しい年について言うこと（何も無ければ行は空）。 */
export interface MergeLaterNotice {
  /** 結合した年より新しい年に合わせた形を作れないので結合できない、という断り（結合できるなら無い。あれば行は空）。 */
  readonly refusal?: string;
  /** 結果地物が引き継ぐ変化（同じ時点は 1 行）。 */
  readonly inheritedLines: readonly string[];
  /**
   * 結合で消える地物の、一緒に無くなる後の年の錨（「「国 N」には、3500年からの錨があります。」）と、形の変化だけを
   * 引き継ぐ後の年の錨（「「国 N」の3500年からの錨は、形の変化のほかは引き継ぎません。」）。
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
}

/** 末端地物どうしの計画の変化。 */
function changesOfSeries(plan: MergeSeriesPlan | undefined, nameOf: NameOf): LaterChange[] {
  if (plan?.kind !== 'ok') return [];
  return plan.steps.map(({ at, changed, ended }) => ({
    at,
    changed: changed.map((featureId) => ({ featureId, text: MERGE_OPTIONS_STRINGS.inheritedShapeChange(nameOf(featureId)) })),
    ended,
  }));
}

/** 集約地物を含む結合の計画の変化。 */
function changesOfEvents({ events }: Extract<MergeLaterEvents, { readonly kind: 'ok' }>, nameOf: NameOf): LaterChange[] {
  return events.map(({ at, changed, ended }) => ({
    at,
    changed: changed.map(({ featureId, asLeaf }) => ({
      featureId,
      text: (asLeaf ? MERGE_OPTIONS_STRINGS.inheritedLeafIntoDirectDomain : MERGE_OPTIONS_STRINGS.inheritedDirectDomainChange)(
        nameOf(featureId),
      ),
    })),
    ended,
  }));
}

function inheritedLinesOf(laterChanges: readonly LaterChange[], end: TimePoint | null, nameOf: NameOf): string[] {
  const lines = laterChanges.flatMap(({ at, changed, ended }) => {
    const changes = [...changed.map((c) => c.text), ...ended.map((id) => MERGE_OPTIONS_STRINGS.inheritedPartEnds(nameOf(id)))];
    // 頂点の番号だけが替わる時点は言わない。
    return changes.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(at), changes)];
  });
  if (end !== null) {
    lines.push(MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(end), [MERGE_OPTIONS_STRINGS.inheritedResultEnds]));
  }
  return lines;
}

/**
 * `at` に `targetIds` を結合するときの、結合した年より新しい年についての予告メッセージ。`features` は結合の提案に
 * 渡すのと同じ、`at` の年の地物。`carryAcrossAbsence` は存在しない期間の後の扱いの選択で、選択欄を表示していなければ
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
  const laterChanges = plan !== undefined && 'events' in plan ? changesOfEvents(plan, nameOf) : changesOfSeries(plan, nameOf);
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
