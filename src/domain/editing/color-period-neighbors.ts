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
import { intersectIntervals, subtractIntervals, type TimeInterval } from '../affiliation/interval-edit';
import type { PeriodNeighbor } from '../coloring/auto-color';
import { FEATURE_KIND, isDirectDomainLeaf, type LeafFeature } from '../feature';
import { existenceIndexOf, existenceIntervals, firstOwnerHistories, type ExistenceIndex } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, duration } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import { colorWriteSpans } from './recolor-at-time';

export interface ColorPeriodOptions {
  /** 後の年の歴史の錨にも同じ色を書く地物（{@link colorWriteSpans}）。 */
  readonly intoLaterAnchors?: ReadonlySet<FeatureId> | undefined;
  /** 地物ごとの、見る期間の終わり。ここにある地物は、色が効く期間のうち、この時点より前だけを見る。 */
  readonly until?: ReadonlyMap<FeatureId, TimePoint> | undefined;
}

/** 色が効く期間に隣り合う面の記録 1 つと、隣り合う区間。 */
export interface PeriodContact {
  /** 隣の面の記録。 */
  readonly feature: LeafFeature;
  /** この塗り直しが隣の色も書く記録か。 */
  readonly planned: boolean;
  /** 隣り合う区間（古い順で、重ならない）。 */
  readonly intervals: readonly TimeInterval[];
}

/** 色を書く記録 1 つ: 形と、見る区間と、見つけた隣。 */
interface WrittenRecord {
  readonly id: FeatureId;
  readonly feature: LeafFeature;
  readonly interval: TimeInterval;
  readonly contacts: PeriodContact[];
}

/**
 * `ids` の地物の色を `anchorTime` から書くとき、その色が効く期間に隣り合う面の記録（地物ごと。隣が無ければ空の並び）。
 * その年に記録の無い地物は入らない。
 */
export function colorPeriodNeighbors(
  histories: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: ColorPeriodOptions = {},
): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> {
  const out = new Map<FeatureId, readonly PeriodNeighbor[]>();
  for (const [id, contacts] of colorPeriodContacts(histories, ids, anchorTime, calendar, options)) {
    out.set(id, contacts.map(({ feature, planned, intervals }) => {
      let days = 0;
      let forever = false;
      for (const iv of intervals) {
        if (iv.end === null) forever = true;
        else days += duration(iv.start, iv.end, calendar);
      }
      return { neighbor: feature.id, fill: feature.color.fillColor, planned, forever, days };
    }));
  }
  return out;
}

/** {@link colorPeriodNeighbors} と同じ隣を、隣り合う区間のまま返す。 */
export function colorPeriodContacts(
  histories: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  anchorTime: TimePoint,
  calendar: Calendar,
  options: ColorPeriodOptions = {},
): ReadonlyMap<FeatureId, readonly PeriodContact[]> {
  const out = new Map<FeatureId, PeriodContact[]>();
  // この塗り直しが色を書く記録（歴史の錨ごとの地物）。
  const written = new Map<AnchorEntry, Set<FeatureId>>();
  const citing = new Map<VertexId, WrittenRecord[]>();
  // 見る区間の終わりのうち最も新しいもの（終わりの無い区間があれば null）。これより新しい歴史の錨は見ない。
  let latest: TimePoint | null | undefined;
  for (const [id, spans] of colorWriteSpans(histories, ids, anchorTime, calendar, options.intoLaterAnchors)) {
    const contacts: PeriodContact[] = [];
    out.set(id, contacts);
    const until = options.until?.get(id);
    for (const span of spans) {
      const writtenIds = written.get(span.entry);
      if (writtenIds === undefined) written.set(span.entry, new Set([id]));
      else writtenIds.add(id);
      if (span.feature.kind !== FEATURE_KIND.Leaf) continue;
      const interval = until === undefined ? span.interval : clipEnd(span.interval, until, calendar);
      if (interval === undefined) continue;
      if (latest !== null) {
        latest = interval.end === null || latest === undefined || compare(latest, interval.end, calendar) < 0
          ? interval.end
          : latest;
      }
      const record: WrittenRecord = { id, feature: span.feature, interval, contacts };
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

  let index: ExistenceIndex | undefined;
  const existence = (id: FeatureId): readonly TimeInterval[] =>
    existenceIntervals((index ??= existenceIndexOf(histories, calendar)), id);

  for (const history of firstOwnerHistories(histories)) {
    const entries = history.series.entries;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      if (latest !== null && compare(entry.start, latest, calendar) >= 0) continue;
      const end = effectiveEnd(entries, i, calendar);
      if (end !== null && (compare(end, anchorTime, calendar) <= 0 || compare(entry.start, end, calendar) >= 0)) continue;
      const effective: TimeInterval = { start: entry.start, end };
      for (const feature of entry.anchor.snapshot.features) {
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        let sharing: Set<WrittenRecord> | undefined;
        for (const ring of feature.shape.rings) {
          for (const vertexId of ring.vertexIds) {
            const records = citing.get(vertexId);
            if (records === undefined) continue;
            for (const record of records) if (record.id !== feature.id) (sharing ??= new Set()).add(record);
          }
        }
        if (sharing === undefined) continue;
        for (const record of sharing) {
          const together = sameLayerIntervals(record.feature, feature, [record.interval], [effective], existence, calendar);
          if (together.length === 0) continue;
          record.contacts.push({ feature, planned: written.get(entry)?.has(feature.id) === true, intervals: together });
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

/**
 * 記録 `a`（区間 `during`）と記録 `b`（区間 `effective`）が、どちらも存在して同じ階層に居る区間。年の断面の決まりと同じ:
 * 直轄領は存在する区間だけ（`hierarchy/existence.ts` の決まり 3）。所属の指す上位領域が同じなら同じ階層。違うなら、どちらも
 * 最上位と読まれる間（所属が無いか、指す上位領域が存在しない間。B191）だけ同じ階層。
 */
function sameLayerIntervals(
  a: LeafFeature,
  b: LeafFeature,
  during: readonly TimeInterval[],
  effective: readonly TimeInterval[],
  existence: (id: FeatureId) => readonly TimeInterval[],
  calendar: Calendar,
): readonly TimeInterval[] {
  let out = intersectIntervals(during, effective, calendar);
  if (out.length === 0) return out;
  if (isDirectDomainLeaf(a)) out = intersectIntervals(out, existence(a.id), calendar);
  if (isDirectDomainLeaf(b)) out = intersectIntervals(out, existence(b.id), calendar);
  if (a.parentId === b.parentId) return out;
  if (a.parentId !== undefined) out = subtractIntervals(out, existence(a.parentId), calendar);
  if (b.parentId !== undefined) out = subtractIntervals(out, existence(b.parentId), calendar);
  return out;
}
