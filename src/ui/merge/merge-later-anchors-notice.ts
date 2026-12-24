// UI layer (merge): **結合のダイアログが、結合した年より新しい年について言う行**（B218）。
//
// - 結果地物が引き継ぐ変化: 末端地物どうしの結合で、結果地物の形が変わる年・主体が終わる年・結果地物が終わる年・終わった後に
//   また現れる主体。確定と同じ計画（`domain/merge/result-series.ts`）から言う（教訓 5.26 / 5.29）。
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
import type { FeatureId } from '../../domain/ids';
import { planMergeTargetFates } from '../../domain/merge/later-anchors';
import { msgMergeLaterShape } from '../../domain/merge/messages';
import { classifyMerge, mergeEndingTargets, MERGE_KIND } from '../../domain/merge/proposal';
import { mergeDirectDomainRefusal } from '../../domain/merge/result-direct-domain';
import { mergeTargetReturns } from '../../domain/merge/result-period';
import { previewMergeResultSeries, type MergeSeriesStep } from '../../domain/merge/result-series';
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

function inheritedLinesOf(steps: readonly MergeSeriesStep[], end: TimePoint | null, nameOf: NameOf): string[] {
  const lines = steps.flatMap((step) => {
    const changes = [
      ...step.changed.map((id) => MERGE_OPTIONS_STRINGS.inheritedShapeChange(nameOf(id))),
      ...step.ended.map((id) => MERGE_OPTIONS_STRINGS.inheritedPartEnds(nameOf(id))),
    ];
    // 頂点の番号だけが替わる時点は言わない。
    return changes.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(step.at), changes)];
  });
  if (end !== null) {
    lines.push(MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(end), [MERGE_OPTIONS_STRINGS.inheritedResultEnds]));
  }
  return lines;
}

/**
 * `at` に `targetIds` を結合するときの、結合した年より新しい年について言うこと。`features` は結合の提案に渡すのと同じ、`at` の年の
 * 地物。
 */
export function mergeLaterNotice(
  histories: readonly FeatureHistory[],
  features: readonly Feature[],
  targetIds: readonly FeatureId[],
  at: TimePoint,
  calendar: Calendar,
): MergeLaterNotice {
  if (targetIds.length === 0) return NO_MERGE_LATER_NOTICE;
  const nameOf: NameOf = (id) => {
    const feature = features.find((f) => f.id === id);
    return feature === undefined ? String(id) : featureDisplayName(feature);
  };
  const endingIds = mergeEndingTargets(features, targetIds);
  const leafOnly = classifyMerge(buildForest(features), targetIds) === MERGE_KIND.LeafOnly;
  const plan = leafOnly ? previewMergeResultSeries(histories, targetIds, at, calendar) : undefined;
  const refused = leafOnly
    ? plan
    : mergeDirectDomainRefusal(histories, endingIds.flatMap((id) => features.find((f) => f.id === id) ?? []), at, calendar);
  if (refused?.kind === 'refused') {
    return {
      ...NO_MERGE_LATER_NOTICE,
      refusal: msgMergeLaterShape(formatTimePoint(refused.at), refused.featureIds.map(nameOf)),
    };
  }
  const steps = plan?.kind === 'ok' ? plan.steps : [];
  const fates = planMergeTargetFates(histories, endingIds, at, calendar);
  const yearsOf = (starts: readonly TimePoint[]): string => starts.map(formatTimePoint).join(MERGE_OPTIONS_TEXT.yearSeparator);
  const laterAnchorLines = fates.flatMap((fate) => {
    if (!features.some((f) => f.id === fate.featureId)) return [];
    const shapeInherited = (t: TimePoint): boolean =>
      steps.some((step) => step.changed.includes(fate.featureId) && compare(step.at, t, calendar) === 0);
    const lost = fate.laterAnchorStarts.filter((t) => !shapeInherited(t));
    const shapeOnly = fate.laterStartsBesidesShape.filter(shapeInherited);
    const name = nameOf(fate.featureId);
    return [
      ...(lost.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.laterAnchorsLine(name, yearsOf(lost))]),
      ...(shapeOnly.length === 0 ? [] : [MERGE_OPTIONS_STRINGS.laterAnchorsShapeOnlyLine(name, yearsOf(shapeOnly))]),
    ];
  });
  if (plan?.kind !== 'ok') return { inheritedLines: [], laterAnchorLines };
  const returns = mergeTargetReturns(histories, targetIds, at, calendar).map((back) =>
    MERGE_OPTIONS_STRINGS.inheritedTargetReturns(nameOf(back.featureId), formatTimePoint(back.at)),
  );
  return { inheritedLines: [...inheritedLinesOf(plan.steps, plan.end, nameOf), ...returns], laterAnchorLines };
}
