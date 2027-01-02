// 地物の歴史と、ある年に有効な記録を探す共通の処理。確定処理と、確定前の集計の両方が使う。別々に
// 探すと、書き込む系列と数える系列が食い違う。

import { resolveAt, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { visibleFeatureName, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/**
 * `featureId` の歴史。1 つの地物の歴史は 1 本だけで、記録は自分の歴史にだけ入る（反する
 * ファイルは、開くときに修復する）。その年に記録があるかは見ない（{@link recordInSeriesAt}）。
 */
export function findHistoryIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
): { readonly index: number; readonly history: FeatureHistory } | undefined {
  const index = histories.findIndex((h) => h.featureId === featureId);
  if (index < 0) return undefined;
  const history = histories[index];
  if (history === undefined) return undefined;
  return { index, history };
}

/** 系列 `series` で `at` に効いている錨と、`featureId` の記録。無ければ undefined。 */
export function recordInSeriesAt(
  series: AnchorSeries,
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): { readonly entry: AnchorEntry; readonly feature: Feature } | undefined {
  const resolution = resolveAt(series, at, calendar);
  if (resolution.kind !== 'present') return undefined;
  const feature = resolution.entry.anchor.snapshot.features.find((f) => f.id === featureId);
  return feature === undefined ? undefined : { entry: resolution.entry, feature };
}

/** `featureId` の、`at` に効いている記録。自分の歴史だけを見る。無ければ undefined。 */
export function featureRecordAtIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  const found = findHistoryIn(histories, featureId);
  return found === undefined ? undefined : recordInSeriesAt(found.history.series, featureId, at, calendar)?.feature;
}

/**
 * 地物ごとの、名前のある記録のうち、錨の開始が最も新しいものの名前。開始が同じなら、自分の系列の
 * 記録を優先する。名前が空か内部 ID と同じ記録は対象にしない（{@link visibleFeatureName}）。
 */
export function latestRecordedNames(
  histories: readonly FeatureHistory[],
  calendar: Calendar,
): ReadonlyMap<FeatureId, string> {
  const best = new Map<FeatureId, { readonly start: TimePoint; readonly own: boolean; readonly name: string }>();
  for (const history of histories) {
    for (const entry of history.series.entries) {
      for (const feature of entry.anchor.snapshot.features) {
        const name = visibleFeatureName(feature);
        if (name === null) continue;
        const own = history.featureId === feature.id;
        const seen = best.get(feature.id);
        if (seen === undefined) {
          best.set(feature.id, { start: entry.start, own, name });
          continue;
        }
        const order = compare(entry.start, seen.start, calendar);
        if (order > 0 || (order === 0 && (own || !seen.own))) {
          best.set(feature.id, { start: entry.start, own, name });
        }
      }
    }
  }
  return new Map([...best].map(([id, v]) => [id, v.name]));
}

/**
 * `featureId` の表示名を記録から引く。
 *
 * 1. `at` の年に自分の記録があれば、その名前だけを見る。名前が無ければ undefined（呼び出し側が
 *    ID を使う）。ほかの年の名前は返さない。
 * 2. 自分の記録が無ければ、その年に効いている、ほかの系列に載った記録の名前。
 * 3. それも無ければ、{@link latestRecordedNames} の名前。改名した後の名前になることがある。
 *
 * `latest` は 3 の表を使い回すための引数。渡さなければ、そのたびに作る。
 */
export function featureDisplayNameIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint | undefined,
  calendar: Calendar,
  latest: () => ReadonlyMap<FeatureId, string> = () => latestRecordedNames(histories, calendar),
): string | undefined {
  if (at !== undefined) {
    const own = featureRecordAtIn(histories, featureId, at, calendar);
    // その年に存在する地物は、名前が無ければ id で表す（仮決定 74）。別年の名前へ進まない。
    if (own !== undefined) return visibleFeatureName(own) ?? undefined;
    // その年に有効な写し（ほかの系列の歴史の錨に含まれる記録）。複数あれば歴史の錨の始まりが最も
    // 新しいもの。
    let copy: { readonly start: TimePoint; readonly name: string } | undefined;
    for (const history of histories) {
      if (history.featureId === featureId) continue;
      const found = recordInSeriesAt(history.series, featureId, at, calendar);
      if (found === undefined) continue;
      const name = visibleFeatureName(found.feature);
      if (name === null) continue;
      if (copy === undefined || compare(found.entry.start, copy.start, calendar) >= 0) {
        copy = { start: found.entry.start, name };
      }
    }
    if (copy !== undefined) return copy.name;
  }
  return latest().get(featureId);
}
