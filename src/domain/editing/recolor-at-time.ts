// 見ている年からの色だけの書き換え（自動の配色。FR-100 / FR-101）。1 件を書く `rewriteFeatureColorAtTime` と、多数を
// 全部の系列を 1 度だけ見て書く `rewriteFeatureColorsAtTime`。確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）だけ。純粋。

import type { Anchor } from '../anchor';
import { applyPastEdit, type AnchorSeries } from '../anchor-series';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId } from '../ids';
import { pruneVertexStore, withColor } from '../feature';
import type { ColorInfo } from '../attributes';
import type { FeatureHistory } from '../persistence/serialize';
import { snapshotAtTimeContains } from './containing-history';
import { anchorFor, snapshotOrEmpty } from './anchor-write';

/**
 * Recolour `featureId` FROM `anchorTime` — the narrow, safe entry point the U33
 * auto-recolor binding uses (FR-100 / FR-101). Unlike the general snapshot rewrite
 * it takes only a `ColorInfo`, never a whole `Feature`, so a caller cannot inject a
 * foreign feature id (`after.id !== featureId`) or dangling vertex references: it
 * looks up the EXISTING feature effective at `anchorTime` inside its own history
 * snapshot and rewrites ONLY its colour, carrying no new vertices. A past-edit, so
 * anchors before `anchorTime` keep their colour (an in-place effective-entry swap
 * would retro-pollute earlier slots — FR-55). When the feature is not effective at
 * the time the histories are returned unchanged (a lossless no-op). Pure.
 */
export function rewriteFeatureColorAtTime(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  color: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  return rewriteFeatureColorsAtTime(histories, [{ featureId, color }], anchorTime, calendar);
}

/** {@link rewriteFeatureColorsAtTime} に渡す 1 件の色の書き込み。 */
export interface FeatureColorWrite {
  readonly featureId: FeatureId;
  readonly color: ColorInfo;
}

/**
 * 色の書き込みを **並びの順に 1 件ずつ** {@link rewriteFeatureColorAtTime} した結果と同じものを、
 * 全系列を 1 度だけ見て組む（純粋）。自動の配色の塗り直しは数千件を一度に書くことがあり
 * （4 回目のバグ狩りの 1-2: 5,000 件で 1 件消すと 4,999 件を塗り直す）、1 件ずつ書くと
 * 書くたびに全系列から持ち主の系列を探し直し、全系列の配列を写し直していた（件数 × 系列数）。
 *
 * **結果が 1 件ずつと同じである理由**: 色だけの書き込みは、`anchorTime` に効いている錨が
 * 載せている地物の id の集まりを変えない（既にある錨は中身の色だけを替え、無ければ効いている
 * 錨の地物を写した錨を差し込む）。だから
 * 「どの系列に書くか」（持ち主の歴史のうち、その年に地物を載せている最初の 1 本）は、先の書き込みの
 * 前でも後でも同じ系列になる。探すのは元の系列の並びで 1 度だけ行い、同じ系列への書き込みは
 * 並びの順に重ねる（後の書き込みは先の書き込みが作った錨を書き替える ―― 1 件ずつと同じ）。
 */
export function rewriteFeatureColorsAtTime(
  histories: readonly FeatureHistory[],
  writes: readonly FeatureColorWrite[],
  anchorTime: TimePoint,
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (writes.length === 0) return histories;
  const locate = createHistoryLocator(histories, anchorTime, calendar);
  let next: FeatureHistory[] | null = null;
  for (const { featureId, color } of writes) {
    const index = locate(featureId);
    if (index === undefined) continue;
    next ??= [...histories];
    const history = next[index];
    if (history === undefined) continue;
    next[index] = {
      featureId: history.featureId,
      series: recolorSeriesAt(history, featureId, color, anchorTime, calendar),
    };
  }
  return next ?? histories;
}

/**
 * `featureId` を持ち主とする歴史のうち、`anchorTime` にその地物を載せている最初の歴史の位置を、系列の並びを 1 度だけ
 * 見て引けるようにする（純粋）。{@link findHistoryContainingIn} の段 1・段 2 と同じ答えで、見るのは持ち主の歴史だけ
 * （B58 の残りの (2)。ほかの地物の歴史の錨に載る記録へは書かない。B412）。段 3 の受け皿は持たない: 色だけの
 * 書き込みは既にある地物の色を替えるだけなので、その年に地物を載せている歴史が無ければ何も書かない。
 */
function createHistoryLocator(
  histories: readonly FeatureHistory[],
  anchorTime: TimePoint,
  calendar: Calendar,
): (featureId: FeatureId) => number | undefined {
  const owned = new Map<FeatureId, number[]>();
  histories.forEach((h, i) => {
    const list = owned.get(h.featureId);
    if (list === undefined) owned.set(h.featureId, [i]);
    else list.push(i);
  });
  return (featureId) =>
    owned.get(featureId)?.find((i) => snapshotAtTimeContains(histories[i]!, featureId, anchorTime, calendar));
}

/** 1 つの系列の中で、`featureId` の色を `anchorTime` から書き替えた系列（純粋）。 */
function recolorSeriesAt(
  history: FeatureHistory,
  featureId: FeatureId,
  color: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): AnchorSeries {
  return applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base = snapshotOrEmpty(effective);
      const target = base.features.find((f) => f.id === featureId);
      // Recolour the EXISTING feature in place only; never append a foreign one
      // (what makes the narrow signature safe — no id / geometry escape hatch).
      const features =
        target === undefined
          ? base.features
          : base.features.map((f) => (f.id === featureId ? withColor(f, color) : f));
      // Colour-only edit: the referenced vertices are unchanged, so reuse the base
      // store pruned to exactly what the features cite (identical set; no orphan).
      const store = pruneVertexStore(base.vertices, features);
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
}
