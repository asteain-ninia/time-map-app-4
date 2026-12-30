// B587: 色を書く期間で、土地の引用を、実際にその年に属する国の色と下位領域の色へ結び付ける。
// 年ごとの全断面を作らず、歴史の錨・所属・存在の区間を交差させる。
import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { hasCountryRecords, siblingColorId, type ColorClaim } from '../coloring/country-adjacency';
import type { PeriodNeighbor } from '../coloring/auto-color';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { existenceIndexOf, existenceIntervals, firstOwnerHistories } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { duration, normalize } from '../time/normalized';
import type { TimePoint } from '../time/time-point';
import type { ColorPeriodOptions } from './color-period-neighbors';
import { colorWriteSpans } from './recolor-at-time';

const countryRecordMemo = new WeakMap<FeatureHistory, boolean>();
/** 普通の末端だけの記録は、従来の高速な経路のまま扱う。 */
export function hasHistoricalCountryRecords(histories: readonly FeatureHistory[]): boolean {
  return histories.some((history) => {
    const known = countryRecordMemo.get(history);
    if (known !== undefined) return known;
    const found = history.series.entries.some((e) => hasCountryRecords(e.anchor.snapshot.features));
    countryRecordMemo.set(history, found);
    return found;
  });
}

interface ColorRecord {
  readonly entry: AnchorEntry;
  readonly feature: Feature;
  readonly interval: TimeInterval;
}
interface ClaimSpan extends ColorClaim {
  readonly interval: TimeInterval;
}
interface ShapeRecord {
  readonly feature: LeafFeature;
  readonly claims: readonly ClaimSpan[];
}

const citedMemo = new WeakMap<LeafFeature['shape'], ReadonlySet<VertexId>>();
function citedVertices(shape: LeafFeature['shape']): ReadonlySet<VertexId> {
  const known = citedMemo.get(shape);
  if (known !== undefined) return known;
  const ids = new Set<VertexId>();
  for (const ring of shape.rings) for (const id of ring.vertexIds) ids.add(id);
  citedMemo.set(shape, ids);
  return ids;
}

/** 存続期間の中で、同じ国の色を指す重なりは、土地の枚数によらず一度だけ数える。 */
export function countryColorPeriodNeighbors(
  histories: readonly FeatureHistory[],
  ids: Iterable<FeatureId>,
  at: TimePoint,
  calendar: Calendar,
  options: ColorPeriodOptions,
): ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> {
  const written = colorWriteSpans(histories, ids, at, calendar, options.intoLaterAnchors);
  const output = new Map<FeatureId, PeriodNeighbor[]>();
  const wanted = new Map<FeatureId, readonly TimeInterval[]>();
  const limits: TimeInterval[] = [];
  for (const [id, records] of written) {
    output.set(id, []);
    const until = options.until?.get(id);
    const spans = records.flatMap(({ interval }) => until === undefined ? [interval] :
      intersectIntervals([interval], [{ start: at, end: until }], calendar));
    wanted.set(id, mergeIntervals(spans, calendar));
    limits.push(...spans);
  }
  if (limits.length === 0) return output;
  const scope = mergeIntervals(limits, calendar);
  const index = existenceIndexOf(histories, calendar);
  const present = (id: FeatureId) => existenceIntervals(index, id);
  // 地物がどの最上位領域に属するかの区間。親がいないときは自分が最上位。輪になった部分では国の辺を作らない。
  const rootMemo = new Map<FeatureId, Map<string, readonly ClaimSpan[]>>();
  const reading = new Set<FeatureId>();
  function rootClaims(id: FeatureId, wantedInterval: TimeInterval): readonly ClaimSpan[] {
    // 所属が時代ごとに逆になる場合がある。年を絞ってから親へ進むので、異なる時代の所属を輪と誤認しない。
    if (reading.has(id)) return [];
    const key = JSON.stringify([normalize(wantedInterval.start, calendar), wantedInterval.end === null ? null : normalize(wantedInterval.end, calendar)]);
    const memo = rootMemo.get(id) ?? new Map<string, readonly ClaimSpan[]>();
    const known = memo.get(key);
    if (known !== undefined) return known;
    reading.add(id);
    const out: ClaimSpan[] = [];
    for (const span of index.spansOf.get(id) ?? []) {
      const live = intersectIntervals(intersectIntervals([span.interval], present(id), calendar), [wantedInterval], calendar);
      if (live.length === 0) continue;
      const parent = span.parentId;
      const alone = parent === undefined ? live : subtractIntervals(live, present(parent), calendar);
      for (const interval of alone) out.push({ id, layer: undefined, interval });
      if (parent === undefined) continue;
      for (const part of intersectIntervals(live, present(parent), calendar)) out.push(...rootClaims(parent, part));
    }
    reading.delete(id);
    const merged: ClaimSpan[] = [];
    const byRoot = new Map<FeatureId, TimeInterval[]>();
    for (const claim of out) {
      const list = byRoot.get(claim.id) ?? [];
      list.push(claim.interval);
      byRoot.set(claim.id, list);
    }
    for (const [root, spans] of byRoot) for (const interval of mergeIntervals(spans, calendar)) {
      merged.push({ id: root, layer: undefined, interval });
    }
    memo.set(key, merged);
    rootMemo.set(id, memo);
    return merged;
  }

  // 同じ国・同じ層・同じ区間の引用は、土地が別々でも同じ色の引用。実体を共通にして、
  // 密な共有頂点を持つ多くの土地から、同じ区間の組を何度も比べない。
  const unique = new Map<string, ClaimSpan>();
  const intern = (claim: ClaimSpan): ClaimSpan => {
    const { id, layer, interval } = claim;
    const key = JSON.stringify([id, layer ?? null, normalize(interval.start, calendar),
      interval.end === null ? null : normalize(interval.end, calendar)]);
    const found = unique.get(key);
    if (found !== undefined) return found;
    unique.set(key, claim);
    return claim;
  };

  const records = new Map<FeatureId, ColorRecord[]>();
  const shapes: ShapeRecord[] = [];
  for (const history of firstOwnerHistories(histories)) {
    const entries = history.series.entries;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const interval = { start: entry.start, end: effectiveEnd(entries, i, calendar) };
      const here = intersectIntervals([interval], scope, calendar);
      if (here.length === 0) continue;
      for (const feature of entry.anchor.snapshot.features) {
        const rows = records.get(feature.id) ?? [];
        rows.push({ entry, feature, interval });
        records.set(feature.id, rows);
        if (feature.kind !== FEATURE_KIND.Leaf) continue;
        const claims: ClaimSpan[] = [];
        for (const interval of here) claims.push(...rootClaims(feature.id, interval));
        if (feature.parentId !== undefined) {
          const live = intersectIntervals(here, present(feature.id), calendar);
          const attached = intersectIntervals(live, present(feature.parentId), calendar);
          for (const iv of attached) claims.push({
            id: siblingColorId(feature, feature.parentId), layer: feature.parentId, interval: iv,
          });
        }
        if (claims.length > 0) shapes.push({ feature, claims: [...new Set(claims.map(intern))] });
      }
    }
  }

  // 色を書くものの引用だけを逆引きし、同じ頂点を持つほかの土地を探す。複数の共有頂点は組を増やさない。
  const citing = new Map<VertexId, Set<ClaimSpan>>();
  for (const shape of shapes) {
    const claims = shape.claims.flatMap((claim) =>
      intersectIntervals([claim.interval], wanted.get(claim.id) ?? [], calendar).map((interval) => intern({ ...claim, interval })));
    if (claims.length === 0) continue;
    for (const vertex of citedVertices(shape.feature.shape)) {
      const list = citing.get(vertex) ?? new Set<ClaimSpan>();
      for (const claim of claims) list.add(claim);
      citing.set(vertex, list);
    }
  }
  const shared = new Map<FeatureId, Map<FeatureId, TimeInterval[]>>();
  const compared = new Map<ClaimSpan, Set<ClaimSpan>>();
  for (const shape of shapes) {
    const matching = new Set<ClaimSpan>();
    for (const vertex of citedVertices(shape.feature.shape)) {
      for (const claim of citing.get(vertex) ?? []) matching.add(claim);
    }
    for (const a of matching) for (const b of shape.claims) {
      if (a.id === b.id || a.layer !== b.layer) continue;
      const checked = compared.get(a) ?? new Set<ClaimSpan>();
      if (checked.has(b)) continue;
      checked.add(b);
      compared.set(a, checked);
      const overlap = intersectIntervals([a.interval], [b.interval], calendar);
      if (overlap.length === 0) continue;
      const neighbors = shared.get(a.id) ?? new Map<FeatureId, TimeInterval[]>();
      const spans = neighbors.get(b.id) ?? [];
      spans.push(...overlap);
      neighbors.set(b.id, spans);
      shared.set(a.id, neighbors);
    }
  }
  for (const [id, neighbors] of shared) {
    const result = output.get(id)!;
    for (const [neighbor, spans] of neighbors) {
      const intervals = mergeIntervals(spans, calendar);
      const changing = new Set(written.get(neighbor)?.map((span) => span.entry) ?? []);
      for (const record of records.get(neighbor) ?? []) {
        const overlap = intersectIntervals(intervals, [record.interval], calendar);
        if (overlap.length === 0) continue;
        result.push({
          neighbor, fill: record.feature.color.fillColor, planned: changing.has(record.entry),
          forever: overlap.some((iv) => iv.end === null),
          days: overlap.reduce((sum, iv) => sum + (iv.end === null ? 0 : duration(iv.start, iv.end, calendar)), 0),
        });
      }
    }
  }
  return output;
}
