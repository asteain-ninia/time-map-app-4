// 自動配色で書く色が効く期間に、色を書く面と隣り合う面（FR-101。`docs/技術方針.md` §6.9）。
//
// 色は `anchorTime` の歴史の錨に書かれ、その地物の次の歴史の錨まで効く（`recolor-at-time.ts` の `colorWriteSpans`）。その期間の
// 途中から始まる隣や、途中で形の変わる隣とも同じ色にならないように、色を選ぶ側（`coloring/auto-color.ts`）へ期間の隣を渡す。
//
// 隣り合いの決まりは、年の断面から作るグラフ（`coloring/adjacency-from-features.ts`）と同じにする: 同じ頂点 id を引く末端地物
// どうしで、その年の実効の上位領域（`hierarchy/effective-parent.ts`）が同じもの。ここでは年ごとの断面を組まず、記録の区間の
// 重なりで同じ答えを出す（`color-period-neighbors.test.ts` が、年ごとのグラフと突き合わせる）。調べるのは、色を書く面が引く
// 頂点を引いている記録だけで、全部の系列を 1 度だけ見る。純粋。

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
  /** 後の年の歴史の錨にも同じ色を書く地物（{@link colorWriteSpans}）。 */
  readonly intoLaterAnchors?: ReadonlySet<FeatureId> | undefined;
  /** 地物ごとの、参照する期間の終了時点。ここにある地物は、色が有効な期間のうち、この時点より前だけを対象にする。 */
  readonly until?: ReadonlyMap<FeatureId, TimePoint> | undefined;
}

/**
 * 見つかった隣接記録 1 件。2 つの記録の有効期間の重なりを、日数に変換した値（`from`・`to`）で
 * 保持する。階層や直轄領の規則により重なりの一部だけが隣接する場合は、その区間を `layered` に
 * 保持する。
 */
interface Found {
  readonly feature: LeafFeature;
  readonly planned: boolean;
  readonly from: Normalized;
  readonly to: Normalized | null;
  readonly layered: readonly TimeInterval[] | undefined;
}

/** 色を書く記録 1 つ: 形と、見る区間（`from`・`to` は日数に直した始まりと終わり）と、見つけた隣。 */
interface WrittenRecord {
  readonly id: FeatureId;
  readonly feature: LeafFeature;
  readonly interval: TimeInterval;
  readonly from: Normalized;
  readonly to: Normalized | null;
  readonly found: Found[];
}

/** 歴史の錨 1 つが効く区間（日数に直した始まりと終わり）。長さの無い歴史の錨は null。 */
type EntrySpan = { readonly interval: TimeInterval; readonly from: Normalized; readonly to: Normalized | null } | null;

/** 系列ごとの、歴史の錨が効く区間の覚え（確定で入れ替わらなかった系列は作り直さない）。 */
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
 * `ids` の地物の色を `anchorTime` から設定するとき、その色が有効な期間に隣接する面情報の記録（地物ごと。
 * 隣接がなければ空配列）。その年に記録の無い地物は含めない。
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
  // 参照する区間の終了時点のうち最も新しいもの（終了のない区間があれば null）。これより新しい歴史の錨は
  // 参照しない。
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
    // 同じ形を持ち続ける歴史の錨（名前だけ変えた歴史の錨など）は、頂点を 1 度だけ見る。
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

/** 直轄領ではなく、所属先も同じ 2 つの記録か（有効期間の重なりの全体で、どちらも存在して同じ階層に属する）。 */
function plainSameLayer(a: LeafFeature, b: LeafFeature): boolean {
  return a.parentId === b.parentId && a.directDomain !== true && b.directDomain !== true;
}

/**
 * 記録 `a` と記録 `b` の有効期間の重なり `overlap` のうち、どちらも存在して同じ階層に属する区間。各年の判定規則と
 * 同じく、直轄領と、`endedWithParent` ならすべての面は、存在する区間だけを対象とする（`hierarchy/existence.ts` の規則 3・6）。所属先の上位領域が同じなら同じ
 * 階層とする。異なる場合は、どちらも最上位として扱われる間（所属が無いか、所属先の上位領域が存在しない間。B191）だけ
 * 同じ階層とする。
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
