// UI layer (merge): **結合のダイアログが、結合した年より新しい年について言う行**（B218）。
//
// - 結果地物が引き継ぐ変化: 末端地物どうしの結合で、結果地物の形が変わる年・主体が終わる年・結果地物が終わる年・終わった後に
//   また現れる主体。確定と同じ計画（`domain/merge/result-series.ts`）から言う（教訓 5.26 / 5.29）。
// - 結合で消える地物の後の年の錨: 消える地物は結合した年で終わるので、一緒に無くなる錨の年。数え方は確定と同じ（消える地物は
//   `mergeEndingTargets`、後の年の錨は `planMergeTargetFates` を確定の前の記録に当てる。アプリが帳簿のために割っただけの錨は
//   入らない）。結果地物が形の変化を引き継ぐ年は、上の行が言うのでここでは言わない（名前だけを変えた年などが残る）。
//
// ここは文にするだけ。純粋。

import { featureDisplayName, type Feature } from '../../domain/feature';
import { buildForest } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import { planMergeTargetFates } from '../../domain/merge/later-anchors';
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

/** 結合のダイアログが、結合した年より新しい年について言う行（どちらも無ければ空）。 */
export interface MergeLaterNotice {
  /** 結果地物が引き継ぐ変化（同じ時点は 1 行）。 */
  readonly inheritedLines: readonly string[];
  /** 結合で消える地物の、一緒に無くなる後の年の錨（「「国 N」には、3500年からの錨があります。」）。 */
  readonly laterAnchorLines: readonly string[];
}

export const NO_MERGE_LATER_NOTICE: MergeLaterNotice = { inheritedLines: [], laterAnchorLines: [] };

type NameOf = (id: FeatureId) => string;

function inheritedLinesOf(plan: MergeSeriesPlan, nameOf: NameOf): string[] {
  if (plan.kind === 'refused') return [msgMergeLaterShape(formatTimePoint(plan.at), plan.featureIds.map(nameOf))];
  const lines = plan.steps.map((step) =>
    MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(step.at), [
      ...step.changed.map((id) => MERGE_OPTIONS_STRINGS.inheritedShapeChange(nameOf(id))),
      ...step.ended.map((id) => MERGE_OPTIONS_STRINGS.inheritedPartEnds(nameOf(id))),
    ]),
  );
  if (plan.end !== null) {
    lines.push(MERGE_OPTIONS_STRINGS.inheritedAt(formatTimePoint(plan.end), [MERGE_OPTIONS_STRINGS.inheritedResultEnds]));
  }
  return lines;
}

/**
 * `at` に `targetIds` を結合するときの、結合した年より新しい年についての行。`features` は結合の提案に渡すのと同じ、`at` の年の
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
  const plan =
    classifyMerge(buildForest(features), targetIds) === MERGE_KIND.LeafOnly
      ? previewMergeResultSeries(histories, targetIds, at, calendar)
      : undefined;
  const steps = plan?.kind === 'ok' ? plan.steps : [];
  const fates = planMergeTargetFates(histories, mergeEndingTargets(features, targetIds), at, calendar);
  const laterAnchorLines = fates.flatMap((fate) => {
    const starts = fate.laterAnchorStarts.filter(
      (t) => !steps.some((step) => step.changed.includes(fate.featureId) && compare(step.at, t, calendar) === 0),
    );
    if (starts.length === 0 || !features.some((f) => f.id === fate.featureId)) return [];
    const years = starts.map(formatTimePoint).join(MERGE_OPTIONS_TEXT.yearSeparator);
    return [MERGE_OPTIONS_STRINGS.laterAnchorsLine(nameOf(fate.featureId), years)];
  });
  if (plan === undefined) return { inheritedLines: [], laterAnchorLines };
  const returns = mergeTargetReturns(histories, targetIds, at, calendar).map((back) =>
    MERGE_OPTIONS_STRINGS.inheritedTargetReturns(nameOf(back.featureId), formatTimePoint(back.at)),
  );
  return { inheritedLines: [...inheritedLinesOf(plan, nameOf), ...returns], laterAnchorLines };
}
