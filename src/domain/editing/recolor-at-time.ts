// 見ている年からの色だけの書き換え（自動の配色。FR-100 / FR-101）。1 件を書く `rewriteFeatureColorAtTime` と、多数を
// 全部の系列を 1 度だけ見て書く `rewriteFeatureColorsAtTime`。確定のファイルのうち、読み込むのは土台（`anchor-write.ts`）だけ。純粋。
//
// 書くのは見ている年の歴史の錨だけ（`docs/技術方針.md` §6.9）。例外は、
// 呼び手が `intoLaterAnchors` に挙げた地物（同じ確定が後の年の歴史の錨まで作った地物）で、後の年の歴史の錨のうち、
// 見ている年の書き込む前の色と同じ色のものにも同じ色を書く。国の色を変えた区間では、利用者が色を直した印のない
// 直轄領の色も揃える（B303・B587）。区間の外の色や名前を変えない。

import { createAnchorSnapshot, type Anchor } from '../anchor';
import { applyPastEdit, effectiveEnd, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { intersectIntervals, insideAny, splitSeriesAtTimes, type TimeInterval } from '../affiliation/series-intervals';
import { aggregateRecordIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren, type ExistenceIndex } from '../hierarchy/existence';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { FeatureId } from '../ids';
import { FEATURE_KIND, isDirectDomainLeaf, pruneVertexStore, withColor, type Feature } from '../feature';
import { colorInfoEqual, type ColorInfo } from '../attributes';
import type { FeatureHistory } from '../persistence/serialize';
import { recordInSeriesAt } from './containing-history';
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
  intoLaterAnchors?: ReadonlySet<FeatureId>,
): readonly FeatureHistory[] {
  return rewriteFeatureColorsAtTime(histories, [{ featureId, color }], anchorTime, calendar, intoLaterAnchors);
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
 * 「どの系列に書くか」（その年に地物を載せている、持ち主の歴史）は、先の書き込みの
 * 前でも後でも同じ系列になる。探すのは元の系列の並びで 1 度だけ行い、同じ系列への書き込みは
 * 並びの順に重ねる（後の書き込みは先の書き込みが作った錨を書き替える ―― 1 件ずつと同じ）。
 *
 * `intoLaterAnchors` の地物は、後の年の歴史の錨にも書く（先頭の注記）。
 */
export function rewriteFeatureColorsAtTime(
  histories: readonly FeatureHistory[],
  writes: readonly FeatureColorWrite[],
  anchorTime: TimePoint,
  calendar: Calendar,
  intoLaterAnchors: ReadonlySet<FeatureId> = NO_FEATURES,
): readonly FeatureHistory[] {
  if (writes.length === 0) return histories;
  // 同じ国へ2回書くと、1回目の色が2回目に「後の錨へ引き継ぐ色」になる。親と直轄領を両方書く場合にも
  // 前の書き込みの結果が後の書き込みに影響する。これらは順番どおりに処理する（通常の独立した色の計画は一括）。
  if (writes.length > 1) {
    const ordered = orderedWrites(histories, writes);
    if (ordered.size > 0) {
      // 波及する直轄領が同じ、または同じ id を複数回書くものだけを分離する。関係のない州は一括のまま。
      let sequential = rewriteFeatureColorsAtTime(histories, writes.filter((w) => !ordered.has(w.featureId)), anchorTime, calendar, intoLaterAnchors);
      for (const write of writes) if (ordered.has(write.featureId)) {
        sequential = rewriteFeatureColorsAtTime(sequential, [write], anchorTime, calendar, intoLaterAnchors);
      }
      return sequential;
    }
  }
  const locate = createHistoryLocator(histories, anchorTime, calendar);
  const present = colorPresence(histories, calendar);
  let next: FeatureHistory[] | null = null;
  // 国の色が変わる区間だけを控え、直轄領へ同じ色を渡す。末端だけの保存には追加の走査を行わない。
  const changedParents = new Map<FeatureId, ColorInfo>();
  for (const { featureId, color } of writes) {
    const index = locate(featureId);
    if (index === undefined) continue;
    const history = (next ?? histories)[index];
    if (history === undefined) continue;
    const own = recordInSeriesAt(history.series, featureId, anchorTime, calendar)?.feature;
    // 記録があっても存在しない国・直轄領には色の錨を作らない。同じ色の書き直しもまったく変更しない。
    if (own === undefined || colorInfoEqual(own.color, color) || !present(own, anchorTime)) continue;
    const from = intoLaterAnchors.has(featureId) ? own.color : undefined;
    const atTime = recolorSeriesAt(history, featureId, color, anchorTime, calendar);
    const series = recolorLaterAnchors(atTime, featureId, from, color, anchorTime, calendar, present);
    if (series === history.series) continue;
    next ??= [...histories];
    if (own?.kind === FEATURE_KIND.Aggregate || (series !== atTime && series.entries.some((entry) =>
      entry.anchor.snapshot.features.some((f) => f.id === featureId && f.kind === FEATURE_KIND.Aggregate)))) {
      changedParents.set(featureId, color);
    }
    next[index] = { featureId: history.featureId, series };
  }
  if (next === null) return histories;
  return changedParents.size === 0 ? next :
    followParentRecolor(histories, next, changedParents, anchorTime, calendar, intoLaterAnchors);
}

/** 同時に書く地物の中に、いずれかの歴史の錨で直轄領と上位領域の関係があるか。 */
const directParentsMemo = new WeakMap<FeatureHistory, ReadonlySet<FeatureId>>();
function directParentsOf(history: FeatureHistory): ReadonlySet<FeatureId> {
  const known = directParentsMemo.get(history);
  if (known !== undefined) return known;
  const parents = new Set<FeatureId>();
  for (const entry of history.series.entries) for (const f of entry.anchor.snapshot.features) {
    if (f.id === history.featureId && isDirectDomainLeaf(f) && f.parentId !== undefined) parents.add(f.parentId);
  }
  directParentsMemo.set(history, parents);
  return parents;
}

function orderedWrites(histories: readonly FeatureHistory[], writes: readonly FeatureColorWrite[]): ReadonlySet<FeatureId> {
  const ids = new Set<FeatureId>();
  const ordered = new Set<FeatureId>();
  for (const { featureId } of writes) {
    if (ids.has(featureId)) ordered.add(featureId);
    ids.add(featureId);
  }
  for (const h of histories) {
    // 直轄領自身が書き込みに入らなくても、同じ直轄領の別の時期の親を両方書く場合は波及先が重なる。
    const participating = [...directParentsOf(h)].filter((id) => ids.has(id));
    if (ids.has(h.featureId)) participating.push(h.featureId);
    if (participating.length > 1) for (const id of participating) ordered.add(id);
  }
  return ordered;
}

/** ふつうの地物は記録の年に存在する。存在の索引が必要なのは集約地物と直轄領、上位領域と一緒に終わる地物がある記録だけ。 */
function colorPresence(histories: readonly FeatureHistory[], calendar: Calendar): (f: Feature, at: TimePoint) => boolean {
  let index: ExistenceIndex | undefined;
  const endedWithParent = hasEndWithChildren(histories);
  return (f, at) => {
    if (!endedWithParent && f.kind !== FEATURE_KIND.Aggregate && !isDirectDomainLeaf(f)) return true;
    index ??= existenceIndexOf(histories, calendar);
    return insideAny(at, existenceIntervals(index, f.id), calendar);
  };
}

/**
 * 親の色の今回の書き換えが届く区間だけ、利用者の色の印を持たない直轄領を揃える（B303・B587）。
 * `syncDirectDomainLooks` は所属・期間・属性の変更後に名前も含めて揃える処理。ここは既に確定した記録への
 * 自動配色なので、今回の書き込み範囲を基準にして既存の別の年の色や名前を巻き込まない。
 * 同じ直轄領の記録で親が途切れる間は前の色を保つ。存在しない年への色のためだけの錨は増やさない。
 */
function followParentRecolor(
  before: readonly FeatureHistory[], after: readonly FeatureHistory[], parents: ReadonlyMap<FeatureId, ColorInfo>,
  at: TimePoint, calendar: Calendar, intoLater: ReadonlySet<FeatureId>,
): readonly FeatureHistory[] {
  const changed = new Map<FeatureId, readonly TimeInterval[]>();
  let index: ExistenceIndex | undefined;
  const readIndex = (): ExistenceIndex => index ??= existenceIndexOf(after, calendar);
  const recordedParent = new Map<FeatureId, readonly TimeInterval[]>();
  const aggregateRecordsOf = (id: FeatureId): readonly TimeInterval[] => {
    const known = recordedParent.get(id);
    if (known !== undefined) return known;
    const intervals = aggregateRecordIntervals(readIndex(), id);
    recordedParent.set(id, intervals);
    return intervals;
  };
  for (const [id, spans] of colorWriteSpans(before, parents.keys(), at, calendar, intoLater)) {
    const color = parents.get(id)!;
    changed.set(id, spans.filter((span) =>
      span.feature.kind === FEATURE_KIND.Aggregate && !colorInfoEqual(span.feature.color, color)).map((span) => span.interval));
  }
  let any = false;
  const out = after.map((history) => {
    if (![...directParentsOf(history)].some((id) => changed.has(id))) return history;
    const entries = history.series.entries;
    const changes: { interval: TimeInterval; color: ColorInfo }[] = [];
    const append = (interval: TimeInterval, color: ColorInfo): void => {
      const last = changes.at(-1);
      if (last !== undefined && colorInfoEqual(last.color, color) &&
          (last.interval.end === null || compare(last.interval.end, interval.start, calendar) >= 0)) {
        const end = last.interval.end === null || interval.end === null ? null :
          compare(last.interval.end, interval.end, calendar) >= 0 ? last.interval.end : interval.end;
        last.interval = { start: last.interval.start, end };
      } else changes.push({ interval, color });
    };
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const own = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
      if (own === undefined || !isDirectDomainLeaf(own) || own.directDomainColorByUser === true ||
        own.parentId === undefined) continue;
      const color = parents.get(own.parentId);
      const intervals = changed.get(own.parentId);
      if (color === undefined || intervals === undefined || colorInfoEqual(own.color, color)) continue;
      const end = effectiveEnd(entries, i, calendar);
      for (const interval of intersectIntervals([{ start: entry.start, end }], intervals, calendar)) {
        // 書くのは直轄領が実際に存在する区間だけ。親の記録が無い年は同じ錨の前の色を保ち、直轄領自身が
        // 存在しないときは戻る年まで前の色を引き継ぐ（不在の年に復元用の色錨を作らない）。
        const visible = existenceIntervals(readIndex(), history.featureId);
        const attached = intersectIntervals(visible, aggregateRecordsOf(own.parentId), calendar);
        for (const part of intersectIntervals([interval], attached, calendar)) {
          let until = part.end;
          if (until !== null && !insideAny(until, attached, calendar)) {
            until = attached.find((iv) => compare(iv.start, until!, calendar) > 0)?.start ?? null;
          }
          if (end !== null && (until === null || compare(until, end, calendar) > 0)) until = end;
          append({ start: part.start, end: until }, color);
        }
      }
    }
    if (changes.length === 0) return history;
    const split = splitSeriesAtTimes(history.series, history.featureId,
      changes.flatMap(({ interval }) => interval.end === null ? [interval.start] : [interval.start, interval.end]),
      calendar, (entry) => {
        const own = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
        return own !== undefined && isDirectDomainLeaf(own) && own.directDomainColorByUser !== true;
      });
    const updated = split.entries.map((entry) => {
      const change = changes.find(({ interval }) => insideAny(entry.start, [interval], calendar));
      if (change === undefined) return entry;
      const snapshot = entry.anchor.snapshot;
      return withEntrySnapshot(entry, createAnchorSnapshot(snapshot.features.map((f) =>
        f.id === history.featureId ? withColor(f, change.color) : f), snapshot.vertices));
    });
    any = true;
    return { ...history, series: { entries: updated } };
  });
  return any ? out : after;
}

const NO_FEATURES: ReadonlySet<FeatureId> = new Set();

/**
 * `anchorTime` より新しい年に始まる歴史の錨のうち、`featureId` の色が `from`（表示中の年の書き込み前の色）と
 * 同じものを `to` にする（純粋関数）。色が異なる錨は、手本の直轄領のより新しい年の色や、利用者が決めた色を
 * 写したものなので変更しない。`from` が無ければ何も変更しない。
 */
function recolorLaterAnchors(
  series: AnchorSeries,
  featureId: FeatureId,
  from: ColorInfo | undefined,
  to: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
  present: (f: Feature, at: TimePoint) => boolean,
): AnchorSeries {
  if (from === undefined || colorInfoEqual(from, to)) return series;
  let changed = false;
  const entries = series.entries.map((entry) => {
    const record = laterRecordToRecolor(entry, featureId, from, anchorTime, calendar);
    if (record === undefined || !present(record, entry.start)) return entry;
    const { features, vertices } = entry.anchor.snapshot;
    changed = true;
    return withEntrySnapshot(
      entry,
      createAnchorSnapshot(features.map((f) => (f.id === featureId ? withColor(f, to) : f)), vertices),
    );
  });
  return changed ? { entries } : series;
}

/** `anchorTime` より後に始まる歴史の錨 `entry` に載る `featureId` の記録のうち、色が `from` と同じもの（{@link recolorLaterAnchors} が書く記録）。 */
function laterRecordToRecolor(
  entry: AnchorEntry,
  featureId: FeatureId,
  from: ColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  if (compare(entry.start, anchorTime, calendar) <= 0) return undefined;
  return entry.anchor.snapshot.features.find((f) => f.id === featureId && colorInfoEqual(f.color, from));
}

/** 色の書き込みが届く記録 1 つと、その色が効く区間。 */
export interface ColorWriteSpan {
  /** 記録が載っている歴史の錨。 */
  readonly entry: AnchorEntry;
  /** 色を書く前の記録。 */
  readonly feature: Feature;
  /** 書いた色が効く区間（最初の 1 つは `anchorTime` から、その歴史の錨の効く終わりまで）。 */
  readonly interval: TimeInterval;
}

/**
 * {@link rewriteFeatureColorsAtTime} が `featureIds` の色を書くとき、色が届く記録と、その色が効く区間（純粋）。地物ごとに、
 * `anchorTime` に効いている歴史の錨の記録（`anchorTime` から、その歴史の錨の効く終わりまで）と、`intoLaterAnchors` の地物なら
 * 同じ色の後の年の歴史の錨の記録。その年に記録の無い地物は入らない。自動配色が、色の効く期間の隣を調べるのに使う。
 */
export function colorWriteSpans(
  histories: readonly FeatureHistory[],
  featureIds: Iterable<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  intoLaterAnchors: ReadonlySet<FeatureId> = NO_FEATURES,
): ReadonlyMap<FeatureId, readonly ColorWriteSpan[]> {
  const locate = createHistoryLocator(histories, anchorTime, calendar);
  const present = colorPresence(histories, calendar);
  const out = new Map<FeatureId, readonly ColorWriteSpan[]>();
  for (const featureId of featureIds) {
    const index = locate(featureId);
    const entries = index === undefined ? undefined : histories[index]?.series.entries;
    if (entries === undefined) continue;
    const at = recordInSeriesAt({ entries }, featureId, anchorTime, calendar);
    if (at === undefined || !present(at.feature, anchorTime)) continue;
    const spans: ColorWriteSpan[] = [
      { entry: at.entry, feature: at.feature, interval: { start: anchorTime, end: effectiveEnd(entries, entries.indexOf(at.entry), calendar) } },
    ];
    if (intoLaterAnchors.has(featureId)) {
      entries.forEach((entry, i) => {
        const feature = laterRecordToRecolor(entry, featureId, at.feature.color, anchorTime, calendar);
        if (feature === undefined || !present(feature, entry.start)) return;
        const end = effectiveEnd(entries, i, calendar);
        if (end !== null && compare(entry.start, end, calendar) >= 0) return;
        spans.push({ entry, feature, interval: { start: entry.start, end } });
      });
    }
    out.set(featureId, spans);
  }
  return out;
}

/**
 * `featureId` の歴史の位置を、系列の並びを 1 度だけ走査して参照できるようにする（純粋関数）。色だけの書き込みは既存の
 * 地物の色を変えるだけなので、`anchorTime` に地物が存在しなければ undefined。
 */
function createHistoryLocator(
  histories: readonly FeatureHistory[],
  anchorTime: TimePoint,
  calendar: Calendar,
): (featureId: FeatureId) => number | undefined {
  const owned = new Map(histories.map((h, i) => [h.featureId, i] as const));
  return (featureId) => {
    const i = owned.get(featureId);
    if (i === undefined) return undefined;
    return recordInSeriesAt(histories[i]!.series, featureId, anchorTime, calendar) === undefined ? undefined : i;
  };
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
