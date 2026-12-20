// ある年に地物を載せている記録（系列）を探す 1 本。確定（`apply-proposal.ts`・`apply-*-proposal.ts` とその部品の各手順）と、確定と同じ区間を
// 先に数える計画（`affiliation/emptied-parents.ts` の結ぶの計画）が同じものを使う（教訓 5.44。別々に探すと、
// 書き込む系列と数える系列が食い違う）。純粋。

import { resolveAt, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { featureDisplayName, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';

/** `featureId` を名前に持つ最初の系列（その年に載せているかは見ない）。 */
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
 * True iff the history's snapshot EFFECTIVE at `anchorTime` carries `featureId` as
 * one of its features. This is the time-correct containment test: a history may own
 * the feature id yet not be effective at the edit time (a duplicate-owner history
 * covering a disjoint period — Codex true-positive), in which case it must NOT be the
 * edit target. Pure.
 */
export function snapshotAtTimeContains(
  history: FeatureHistory,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): boolean {
  return recordInSeriesAt(history.series, featureId, anchorTime, calendar) !== undefined;
}

/**
 * 系列 `series` の `at` に効いている錨と、その錨に載る `featureId` の記録（その年に効く錨が無い・錨に載っていなければ
 * undefined）。効く錨は `resolveAt` が決める（始まりが `at` 以前で最も遅い錨を、その錨の終わりで切る）。系列を 1 本
 * 決めてから引く所（自分の歴史・上位領域の歴史・編集の前後の系列）は、これで引く。どの歴史に書かれた記録かを
 * 探すなら {@link featureRecordAtIn}。純粋。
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
 * `findHistoryContaining`（`anchor-write.ts`）over an arbitrary history list, so callers that thread
 * an evolving list (the merge slice, which rewrites across three steps) reuse the SAME
 * tiered, time-correct containment lookup without re-wrapping a DomainProject
 * (single truth source, 教訓 5.30). Pure.
 *
 * 見るのは `featureId` を持ち主とする歴史だけ（記録の置き場は自分の歴史の錨の 1 通り。B58。開くときに揃い、
 * どの確定もほかの地物の歴史の錨へ書かない）。持ち主が同じ歴史が 2 本ある壊れたファイル（読み込みの検査の
 * 「持ち主の重複」の行。修復で 1 本になる）でも、編集の年に効いている方へ書く。
 */
export function findHistoryContainingIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly index: number; readonly history: FeatureHistory } | undefined {
  // Tier 1: the history keyed by the id itself AND effective-containing at the time.
  const own = findHistoryIn(histories, featureId);
  if (own !== undefined && snapshotAtTimeContains(own.history, featureId, anchorTime, calendar)) {
    return own;
  }
  // Tier 2: among duplicate owners, the one whose effective snapshot carries the feature at the time.
  for (let index = 0; index < histories.length; index += 1) {
    const history = histories[index];
    if (history === undefined || history.featureId !== featureId) continue;
    if (snapshotAtTimeContains(history, featureId, anchorTime, calendar)) {
      return { index, history };
    }
  }
  // Tier 3: defensive fallback to the first own-keyed history (feature absent at the
  // time everywhere — gated upstream; keeps a defined insertion target without throwing).
  return own;
}

/**
 * `featureId` の、`at` に効いている記録（{@link findHistoryContainingIn} と同じ探し方で引く。居なければ undefined）。確定の
 * 手順と、確定と同じ区間を先に数える計画（`affiliation/emptied-parents.ts`）が同じものを使う。
 */
export function featureRecordAtIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  return found === undefined ? undefined : recordInSeriesAt(found.history.series, featureId, at, calendar)?.feature;
}

/**
 * `featureId` の表示名を、記録のどこかから引く。その年に自分の記録が無い地物（終わった上位領域など）を
 * 断りの文で言うとき用（B432）。引く順: `at` の年の自分の記録 → 自分の系列の記録（新しい順）→
 * ほかの系列の錨に載った写し（`calendar` があれば錨の始まりが新しいもの）。所有者が付けた名前を
 * 出すためのもので、記録がどこにも無ければ undefined（呼び手が id へ落とす）。純粋。
 */
export function featureDisplayNameIn(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at?: TimePoint,
  calendar?: Calendar,
): string | undefined {
  if (at !== undefined && calendar !== undefined) {
    const record = featureRecordAtIn(histories, featureId, at, calendar);
    if (record !== undefined) return featureDisplayName(record);
  }
  const own = histories.filter((h) => h.featureId === featureId);
  for (const h of own) {
    for (let i = h.series.entries.length - 1; i >= 0; i -= 1) {
      const feature = h.series.entries[i]!.anchor.snapshot.features.find((f) => f.id === featureId);
      if (feature !== undefined) return featureDisplayName(feature);
    }
  }
  let best: { readonly start: TimePoint; readonly name: string } | undefined;
  for (const h of histories) {
    if (h.featureId === featureId) continue;
    for (const entry of h.series.entries) {
      const feature = entry.anchor.snapshot.features.find((f) => f.id === featureId);
      if (feature === undefined) continue;
      if (calendar === undefined) return featureDisplayName(feature);
      if (best === undefined || compare(entry.start, best.start, calendar) > 0) {
        best = { start: entry.start, name: featureDisplayName(feature) };
      }
    }
  }
  return best?.name;
}
