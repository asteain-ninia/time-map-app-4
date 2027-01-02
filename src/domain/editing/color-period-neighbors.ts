// 自動配色の色が効く期間に、色を書く面と隣り合う面を探す。
//
// 色は、次の歴史の錨まで効く。その途中から始まる面や、形が変わる面とも同じ色にならないように、
// 期間全体の隣を調べる。
//
// 隣り合うのは、同じ頂点を引き、その年の上位領域も同じ末端地物どうし。その年だけの地物から作る
// グラフ（`coloring/adjacency-from-features.ts`）と同じ答えになる。ここでは年ごとに地物を集めず、
// 記録の期間の重なりから求める。純粋。

import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { intersectIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import type { PeriodNeighbor } from '../coloring/auto-color';
import { FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../feature';
import { existenceIndexOf, existenceIntervals, firstOwnerHistories, hasEndWithChildren, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, duration, durationNormalized, normalize, type Normalized } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { colorWriteSpans } from './recolor-at-time';
import { countryColorPeriodNeighbors, hasHistoricalCountryRecords } from './country-color-period-neighbors';

export interface ColorPeriodOptions {
  /** より新しい年の歴史の錨にも同じ色を書く地物（{@link colorWriteSpans}）。 */
  readonly intoLaterAnchors?: ReadonlySet<FeatureId> | undefined;
  /** 地物ごとの、調べる期間の終わり。ここにある地物は、これより古い期間だけを調べる。 */
  readonly until?: ReadonlyMap<FeatureId, TimePoint> | undefined;
}

/**
 * 見つかった隣の記録。`from`・`to` は、期間の重なりを日数で表したもの。重なりの一部だけで隣り
 * 合うときは、その期間を `layered` に入れる。
 */
interface Found {
  readonly feature: LeafFeature;
  readonly planned: boolean;
  readonly from: Normalized;
  readonly to: Normalized | null;
  readonly layered: readonly TimeInterval[] | undefined;
}

/** 色を書く記録。形と、調べる期間（日数）と、見つけた隣。 */
interface WrittenRecord {
  readonly id: FeatureId;
  readonly feature: LeafFeature;
  readonly interval: TimeInterval;
  readonly from: Normalized;
  readonly to: Normalized | null;
  readonly found: Found[];
}

/** 歴史の錨 1 つが有効な区間（日数に直した始まりと終わり）。長さの無い歴史の錨は null。 */
type EntrySpan = { readonly interval: TimeInterval; readonly from: Normalized; readonly to: Normalized | null } | null;

/** 系列ごとの、歴史の錨が有効な区間のキャッシュ（確定で入れ替わらなかった系列は作り直さない）。 */
const spansByHistory = new WeakMap<FeatureHistory, { readonly calendar: Calendar; readonly spans: readonly EntrySpan[] }>();

function entrySpans(history: FeatureHistory, calendar: Calendar): readonly EntrySpan[] {
  const known = spansByHistory.get(history);
  if (known !== undefined && known.calendar === calendar) return known.spans;
  const entries = history.series.entries;
  const spans = entries.map((entry, i): EntrySpan => {
    const end = effectiveEnd(entries, i, calendar);
    const from = normalize(entry.start, calendar);
    const to = end === null ? null : normalize(end, calendar);
    return to !== null && from >= to ? null : { interval: { start: entry.start, end }, from, to };
  });
  spansByHistory.set(history, { calendar, spans });
  return spans;
}

/**
 * `ids` の地物の色を `anchorTime` から書くとき、その色が効く期間に隣り合う面の記録。隣が無ければ
 * 空の配列。その年に記録の無い地物は入れない。
 */
export function colorPeriodNeighbors(
  histories: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: ColorPeriodOptions = {},
): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> {
  if (hasHistoricalCountryRecords(histories)) return countryColorPeriodNeighbors(histories, ids, anchorTime, calendar, options);
  const out = new Map<FeatureId, readonly PeriodNeighbor[]>();
  for (const [id, found] of findPeriodNeighbors(histories, ids, anchorTime, calendar, options)) {
    const neighbors: PeriodNeighbor[] = [];
    for (const { feature, planned, from, to, layered } of found) {
      let days = 0;
      let forever = false;
      if (layered === undefined) {
        if (to === null) forever = true;
        else days = durationNormalized(from, to);
      } else {
        for (const iv of layered) {
          if (iv.end === null) forever = true;
          else days += duration(iv.start, iv.end, calendar);
        }
      }
      neighbors.push({ neighbor: feature.id, fill: feature.color.fillColor, planned, forever, days });
    }
    out.set(id, neighbors);
  }
  return out;
}

function findPeriodNeighbors(
  histories: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: ColorPeriodOptions,
): ReadonlyMap<FeatureId, readonly Found[]> {
  const out = new Map<FeatureId, Found[]>();
  // この塗り直しが色を書く記録（歴史の錨ごとの地物）。
  const written = new Map<AnchorEntry, Set<FeatureId>>();
  const citing = new Map<VertexId, WrittenRecord[]>();
  // 調べる期間の終わりのうち、最も新しいもの。終わりの無い期間があれば null。
  let latest: Normalized | null | undefined;
  for (const [id, spans] of colorWriteSpans(histories, ids, anchorTime, calendar, options.intoLaterAnchors)) {
    const found: Found[] = [];
    out.set(id, found);
    const until = options.until?.get(id);
    for (const span of spans) {
      const writtenIds = written.get(span.entry);
      if (writtenIds === undefined) written.set(span.entry, new Set([id]));
      else writtenIds.add(id);
      if (span.feature.kind !== FEATURE_KIND.Leaf) continue;
      const interval = until === undefined ? span.interval : clipEnd(span.interval, until, calendar);
      if (interval === undefined) continue;
      const to = interval.end === null ? null : normalize(interval.end, calendar);
      if (latest !== null) latest = to === null || latest === undefined || latest < to ? to : latest;
      const record: WrittenRecord = {
        id, feature: span.feature, interval, from: normalize(interval.start, calendar), to, found,
      };
      const cited = new Set<VertexId>();
      for (const ring of span.feature.shape.rings) for (const vertexId of ring.vertexIds) cited.add(vertexId);
      for (const vertexId of cited) {
        const list = citing.get(vertexId);
        if (list === undefined) citing.set(vertexId, [record]);
        else list.push(record);
      }
    }
  }
  if (citing.size === 0 || latest === undefined) return out;

  const since = normalize(anchorTime, calendar);
  let index: ExistenceIndex | undefined;
  // 上位領域と一緒に終わる地物がある記録では、ふつうの面も記録の年に存在するとは限らない。
  const endedWithParent = hasEndWithChildren(histories);
  const existence = (id: FeatureId): readonly TimeInterval[] =>
    existenceIntervals((index ??= existenceIndexOf(histories, calendar)), id);
  // その形と頂点を共有する「色を書く記録」。
  const sharingOf = (shape: LeafFeature['shape']): Set<WrittenRecord> | null => {
    let sharing: Set<WrittenRecord> | null = null;
    const rings = shape.rings;
    for (let r = 0; r < rings.length; r += 1) {
      const vertexIds = rings[r]!.vertexIds;
      for (let v = 0; v < vertexIds.length; v += 1) {
        const records = citing.get(vertexIds[v]!);
        if (records === undefined) continue;
        for (const record of records) (sharing ??= new Set()).add(record);
      }
    }
    return sharing;
  };

  for (const history of firstOwnerHistories(histories)) {
    const entries = history.series.entries;
    const spans = entrySpans(history, calendar);
    // 同じ形を持ち続ける歴史の錨（名前だけ変えた歴史の錨など）は、頂点を 1 度だけ調べる。
    let lastShape: LeafFeature['shape'] | undefined;
    let lastSharing: Set<WrittenRecord> | null = null;
    for (let i = 0; i < entries.length; i += 1) {
      const span = spans[i];
      if (span === null || span === undefined) continue;
      if ((span.to !== null && span.to <= since) || (latest !== null && span.from >= latest)) continue;
      const entry = entries[i]!;
      const features = entry.anchor.snapshot.features;
      for (let k = 0; k < features.length; k += 1) {
        const feature = features[k]!;
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        if (feature.shape !== lastShape) {
          lastShape = feature.shape;
          lastSharing = sharingOf(feature.shape);
        }
        if (lastSharing === null) continue;
        const planned = written.get(entry)?.has(feature.id) === true;
        for (const record of lastSharing) {
          if (record.id === feature.id) continue;
          // 2 つの区間の重なり。
          const startsLater = record.from >= span.from;
          const endsEarlier = span.to === null || (record.to !== null && record.to <= span.to);
          const from = startsLater ? record.from : span.from;
          const to = endsEarlier ? record.to : span.to;
          if (to !== null && from >= to) continue;
          let layered: readonly TimeInterval[] | undefined;
          if (endedWithParent || !plainSameLayer(record.feature, feature)) {
            const overlap: TimeInterval = {
              start: startsLater ? record.interval.start : span.interval.start,
              end: endsEarlier ? record.interval.end : span.interval.end,
            };
            layered = sameLayerIntervals(record.feature, feature, overlap, existence, calendar, endedWithParent);
            if (layered.length === 0) continue;
          }
          record.found.push({ feature, planned, from, to, layered });
        }
      }
    }
  }
  return out;
}

/** `interval` のうち `until` より前の部分（残らなければ undefined）。 */
function clipEnd(interval: TimeInterval, until: TimePoint, calendar: Calendar): TimeInterval | undefined {
  if (compare(interval.start, until, calendar) >= 0) return undefined;
  if (interval.end !== null && compare(interval.end, until, calendar) <= 0) return interval;
  return { start: interval.start, end: until };
}

/** どちらも直轄領ではなく、所属も同じか。同じなら、重なりの全体で同じ階層にある。 */
function plainSameLayer(a: LeafFeature, b: LeafFeature): boolean {
  return a.parentId === b.parentId && a.directDomain !== true && b.directDomain !== true;
}

/**
 * 重なり `overlap` のうち、どちらも存在して同じ階層にある期間。直轄領は存在する期間だけを見る。
 * `endedWithParent` なら、ほかの面も同じ。所属が違っても、どちらも最上位として扱われる間は、
 * 同じ階層とみなす。
 */
function sameLayerIntervals(
  a: LeafFeature,
  b: LeafFeature,
  overlap: TimeInterval,
  existence: (id: FeatureId) => readonly TimeInterval[],
  calendar: Calendar,
  endedWithParent: boolean,
): readonly TimeInterval[] {
  let out: readonly TimeInterval[] = [overlap];
  if (endedWithParent || isDirectDomainLeaf(a)) out = intersectIntervals(out, existence(a.id), calendar);
  if (endedWithParent || isDirectDomainLeaf(b)) out = intersectIntervals(out, existence(b.id), calendar);
  if (a.parentId === b.parentId) return out;
  if (a.parentId !== undefined) out = subtractIntervals(out, existence(a.parentId), calendar);
  if (b.parentId !== undefined) out = subtractIntervals(out, existence(b.parentId), calendar);
  return out;
}
