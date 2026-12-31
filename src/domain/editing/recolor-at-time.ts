// 見ている年の歴史の錨の色だけを書き換える（自動配色。FR-100・FR-101）。純粋。
//
// ほかの年の歴史の錨は変えない。例外は、`intoLaterAnchors` に挙げた地物。同じ確定がより新しい年の
// 歴史の錨まで作ったので、書く前の色と同じ色のものにも、同じ色を書く。
//
// 国の色を変えた期間では、利用者が色を直していない直轄領の色も揃える。

import { createAnchorSnapshot, type Anchor } from '../anchor';
import { applyPastEdit, effectiveEnd, withEntrySnapshot, type AnchorEntry, type AnchorSeries } from '../anchor-series';
import { intersectIntervals, insideAny, splitSeriesAtTimes, type TimeInterval } from '../affiliation/series-intervals';
import { aggregateRecordIntervals, existenceIndexOf, existenceIntervals, hasEndWithChildren, type ExistenceIndex } from '../hierarchy/existence';
import type { Calendar } from '../time/calendar';
import { compare } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { FeatureId } from '../ids';
import { FEATURE_KIND, isAreaFeature, isDirectDomainLeaf, pruneVertexStore, withColor, type Feature } from '../feature';
import { colorInfoEqual, type ColorInfo, type FeatureColorInfo } from '../attributes';
import type { FeatureHistory } from '../persistence/serialize';
import { recordInSeriesAt } from './containing-history';
import { anchorFor, snapshotOrEmpty } from './anchor-write';

/**
 * `featureId` の色を、`anchorTime` から書き換える。受け取るのは色だけなので、ほかの地物や頂点を
 * 持ち込むことは無い。より古い歴史の錨の色は変わらない。その年に存在しなければ、何も変えない。
 * 純粋。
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

/** {@link rewriteFeatureColorsAtTime} に渡す、1 件の色。 */
export interface FeatureColorWrite {
  readonly featureId: FeatureId;
  readonly color: ColorInfo;
}

/**
 * たくさんの色を、一度に書く。結果は、並びの順に 1 件ずつ {@link rewriteFeatureColorAtTime} で
 * 書いたのと同じ。1 件ずつ書くと、書くたびに全部の系列を調べるので、数千件では遅い。
 *
 * 同じになるのは、色を書いても、どの系列に書くかが変わらないため。`intoLaterAnchors` の地物は、
 * より新しい年の歴史の錨にも書く。純粋。
 */
export function rewriteFeatureColorsAtTime(
  histories: readonly FeatureHistory[],
  writes: readonly FeatureColorWrite[],
  anchorTime: TimePoint,
  calendar: Calendar,
  intoLaterAnchors: ReadonlySet<FeatureId> = NO_FEATURES,
): readonly FeatureHistory[] {
  if (writes.length === 0) return histories;
  // 同じ地物に 2 回書き込む場合や、上位領域とその直轄領の両方に書き込む場合は、前の書き込みが後の
  // 書き込みに影響する。これらは順番に書き込む。
  if (writes.length > 1) {
    const ordered = orderedWrites(histories, writes);
    if (ordered.size > 0) {
      // 順番に書くのは、影響し合うものだけ。ほかはまとめて書く。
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
  // 国の色が変わる期間だけを覚え、直轄領に同じ色を書く。
  const changedParents = new Map<FeatureId, ColorInfo>();
  for (const { featureId, color } of writes) {
    const index = locate(featureId);
    if (index === undefined) continue;
    const history = (next ?? histories)[index];
    if (history === undefined) continue;
    const own = recordInSeriesAt(history.series, featureId, anchorTime, calendar)?.feature;
    // 面情報だけに書く。記録があっても存在しない国と直轄領や、同じ色のときは何も変えない。
    if (own === undefined || !isAreaFeature(own) || colorInfoEqual(own.color, color) || !present(own, anchorTime)) continue;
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
    // 同じ直轄領を持つ 2 つの上位領域に書くときも、書く先が重なる。
    const participating = [...directParentsOf(h)].filter((id) => ids.has(id));
    if (ids.has(h.featureId)) participating.push(h.featureId);
    if (participating.length > 1) for (const id of participating) ordered.add(id);
  }
  return ordered;
}

/**
 * 存在を調べる必要があるのは、集約地物と直轄領、上位領域と一緒に終わる地物がある記録だけ。
 * ほかの地物は、記録の年に存在する。
 */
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
 * 上位領域の色を書き換えた期間だけ、利用者が色を直していない直轄領を、同じ色に揃える。
 * ほかの年の色と名前は変えない。`syncDirectDomainLooks` は名前も揃えるので、ここでは使わない。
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
        // 書くのは、直轄領が存在する期間だけ。存在しない年のために、色だけの歴史の錨は作らない。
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
 * `anchorTime` より新しい歴史の錨のうち、`featureId` の色が `from`（書き込み前の色）と同じものを
 * `to` にする。異なる色は、手本の直轄領の色か利用者が指定した色なので変更しない。`from` が無ければ
 * 何も変えない。純粋関数。
 */
function recolorLaterAnchors(
  series: AnchorSeries,
  featureId: FeatureId,
  from: FeatureColorInfo | undefined,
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

/**
 * `anchorTime` より後に始まる歴史の錨 `entry` の `featureId` の記録で、色が `from` と同じもの。
 * {@link recolorLaterAnchors} が書く。
 */
function laterRecordToRecolor(
  entry: AnchorEntry,
  featureId: FeatureId,
  from: FeatureColorInfo,
  anchorTime: TimePoint,
  calendar: Calendar,
): Feature | undefined {
  if (compare(entry.start, anchorTime, calendar) <= 0) return undefined;
  return entry.anchor.snapshot.features.find((f) => f.id === featureId && isAreaFeature(f) && colorInfoEqual(f.color, from));
}

/** 色の書き込みが届く記録 1 つと、その色が効く区間。 */
export interface ColorWriteSpan {
  /** 記録が載っている歴史の錨。 */
  readonly entry: AnchorEntry;
  /** 色を書く前の記録。 */
  readonly feature: Feature;
  /** 書いた色が効く期間。最初の 1 つは、`anchorTime` から、その歴史の錨の終わりまで。 */
  readonly interval: TimeInterval;
}

/**
 * {@link rewriteFeatureColorsAtTime} で書き込んだ色が反映される記録と、その期間を地物ごとに返す。
 * 自動配色が隣接する地物を調べるのに使う。その年に記録の無い地物は含まれない。純粋関数。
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
    if (at === undefined || !isAreaFeature(at.feature) || !present(at.feature, anchorTime)) continue;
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
 * `featureId` の系列の位置を引く表。系列を調べるのは 1 度だけ。`anchorTime` に無ければ
 * undefined。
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

/** 1 つの系列の、`featureId` の色を `anchorTime` から書き換えたもの。純粋。 */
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
      // もうある地物の色だけを変え、新しい地物は足さない。
      const features =
        target === undefined
          ? base.features
          : base.features.map((f) => (f.id === featureId ? withColor(f, color) : f));
      // 頂点は変わらないので、元の頂点を使う。
      const store = pruneVertexStore(base.vertices, features);
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
}
