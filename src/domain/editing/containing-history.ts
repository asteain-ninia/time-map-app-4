// 地物の歴史（系列）と、ある年に有効な記録を探す共通処理。確定処理（`apply-proposal.ts`・`apply-*-proposal.ts` とその
// 各手順）と、確定と同じ区間を事前に数える処理（`affiliation/emptied-parents.ts` の結ぶの計画）の両方で使う（教訓
// 5.44。別々に探すと、書き込む系列と数える系列が食い違う）。純粋。

import { resolveAt, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { visibleFeatureName, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/**
 * `featureId` の歴史を返す。記録の置き場は自身の歴史の錨の 1 通りだけで、1 つの地物の歴史は 1 本だけである（技術方針
 * §6.15。どちらに反するファイルも、開くときの検査で検出し、修復ダイアログで修正する）。そのため確定時の書き込み
 * 先もこれで取得する。その年に地物が記録されているかは確認しない（{@link recordInSeriesAt}）。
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

/**
 * 系列 `series` において `at` に有効な歴史の錨と、その錨に含まれる `featureId` の記録を返す（その年に有効な錨が無い、
 * または錨に含まれていなければ undefined）。有効な錨は `resolveAt` が判定する（開始が `at` 以前で最も新しい錨を選び、
 * その錨の終了で区切る）。系列を 1 本決めてから取得する箇所（自身の歴史・上位領域の歴史・編集前後の系列）ではこれを
 * 使う。どの歴史に書かれた記録かを探す場合は {@link featureRecordAtIn} を使う。純粋。
 */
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

/**
 * `featureId` の、`at` に有効な記録を返す（自身の歴史のみを参照し、無ければ undefined）。確定の
 * 手順と、確定と同じ区間を事前に数える計画（`affiliation/emptied-parents.ts`）の両方でこれを使う。
 */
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
 * 記録のどこかにある名前のうち、**名前のある記録で錨の始まりが最も新しいもの**を地物ごとに集めた表。
 * 自分の系列の記録と、ほかの系列の錨に載った写しは、始まりが同じときにだけ自分の系列を優先する（
 * 写しは古い可能性があるため）。名前が空・内部 ID と同じ記録は「名前が無い」として数えない
 * （{@link visibleFeatureName}）。名前のある記録がどこにも無い地物は表に入らない。
 *
 * 記録から名前を引く決まりはこの表と {@link featureDisplayNameIn} の 1 本で、修復ダイアログの
 * 呼び名（`ui/file-ops/repair-names.ts`）も読み込み検査の報告行（`persistence/consistency.ts`）も
 * ここを通る（教訓 5.44。引く順の写しを作らない）。純粋。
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
 * `featureId` の表示名を、記録のどこかから引く。その年に自分の記録が無い地物（終わった上位領域など）を
 * 断りの文で言うとき用（B432）。名前の決まり（仮決定 74）: **その年に居る地物は、一覧・地図と同じく
 * 名前が無ければ id で呼ぶ。記録から引くのは、その年に居ない地物だけ。** 引く順は 1 つに決める:
 *   1. `at` の年に自分の記録があれば、その記録の名前だけを見る。名前が無ければ undefined を返し、
 *      別年の名前は返さない（呼び手が id へ落とす）。
 *   2. 自分の記録が無ければ、その年に効く写し（ほかの系列に載った記録）の名前。
 *   3. 写しも無ければ、名前のある記録のうち、錨の始まりが最も新しいもの
 *      （{@link latestRecordedNames}。始まりが同じときにだけ自分の系列を優先）。
 * その年に効く写し（2）は、その年の名前として、後の年の新しい記録（3）より先に返す。
 * 名前のある記録がどこにも無ければ undefined（呼び手が id へ落とす）。
 *
 * `at` が記録の途切れの中の年だと、3 は後の年の名前を返すことがある。その年に記録が無い地物を
 * 呼ぶための名前であり、改名後の名前で呼ぶのが画面のほかの場所（修復ダイアログ）と揃う。
 * `latest` は 3 の表を呼び手が使い回すための口（予告のように描くたびに何度も引く所用。
 * 渡さなければ引くたびに作る）。純粋。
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
    // その年に居る地物は、名前が無ければ id で呼ぶ（仮決定 74）。別年の名前へ進まない。
    if (own !== undefined) return visibleFeatureName(own) ?? undefined;
    // その年に効く写し（ほかの系列の錨に載った記録）。複数あれば錨の始まりが最も新しいもの。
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
