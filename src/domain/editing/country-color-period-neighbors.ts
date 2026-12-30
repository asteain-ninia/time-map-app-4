// B587: 色を書く期間で、土地の引用を、実際にその年に属する国の色と下位領域の色へ結び付ける。
// 年ごとの全断面を作らず、歴史の錨・所属・存在の区間を交差させる。
import { effectiveEnd, type AnchorEntry } from '../anchor-series';
import { intersectIntervals, mergeIntervals, subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { hasCountryRecords, siblingColorId, type ColorClaim } from '../coloring/country-adjacency';
import type { PeriodNeighbor } from '../coloring/auto-color';
import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { existenceIndexOf, existenceIntervals, firstOwnerHistories, hasEndWithChildren } from '../hierarchy/existence';
import type { FeatureId, VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import { compare, duration, normalize } from '../time/normalized';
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

interface LeafRun {
  readonly feature: LeafFeature;
  readonly interval: { readonly start: TimePoint; end: TimePoint | null };
}
interface HistoryMaterial {
  readonly calendar: Calendar;
  readonly leaves: readonly LeafRun[];
  readonly ids: ReadonlySet<FeatureId>;
  /** 存在の読み取り専用。色の履歴を書く系列には使用しない。 */
  readonly compactHistory: FeatureHistory;
  readonly source: FeatureHistory;
  readonly singleOwner: boolean;
}
const materialMemo = new WeakMap<FeatureHistory, HistoryMaterial>();
const touches = (end: TimePoint | null, start: TimePoint, calendar: Calendar): boolean =>
  end !== null && (end === start || compare(end, start, calendar) === 0);

/** 国の色を見る引用は頂点の集合だけ。名前、輪の順、座標、色が変わっても引用と所属が同じならまとめられる。 */
function sameClaims(a: LeafFeature, b: LeafFeature): boolean {
  if (a === b) return true;
  if (a.parentId !== b.parentId || a.directDomain !== b.directDomain || a.directDomainColorByUser !== b.directDomainColorByUser) return false;
  if (a.shape === b.shape) return true;
  const left = citedVertices(a.shape);
  const right = citedVertices(b.shape);
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

/** 同じ引用・所属が連続する期間の材料。色の履歴はここでまとめず、隣だと分かった後で読む。 */
function historyMaterial(history: FeatureHistory, calendar: Calendar): HistoryMaterial {
  const known = materialMemo.get(history);
  if (known?.calendar === calendar) return known;
  const leaves: LeafRun[] = [];
  const last = new Map<FeatureId, LeafRun>();
  const ids = new Set<FeatureId>();
  const compact: AnchorEntry[] = [];
  let compactable = true;
  let lastEnd: TimePoint | null | undefined;
  const entries = history.series.entries;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    const end = effectiveEnd(entries, i, calendar);
    if (end !== null && compare(entry.start, end, calendar) >= 0) {
      compactable = false;
      // 遅延する色の読み取りも、壊れた期間では元の錨を漏らさない。
      for (const feature of entry.anchor.snapshot.features) ids.add(feature.id);
      continue;
    }
    if (compactable) {
      const fs = entry.anchor.snapshot.features;
      const own = fs[0];
      const prev = compact[compact.length - 1];
      const old = prev?.anchor.snapshot.features[0];
      if (fs.length !== 1 || own?.id !== history.featureId ||
        (lastEnd !== undefined && !touches(lastEnd, entry.start, calendar) &&
          (lastEnd === null || compare(lastEnd, entry.start, calendar) > 0))) {
        compactable = false;
      } else if (prev !== undefined && old !== undefined && touches(lastEnd ?? null, entry.start, calendar) &&
        old.kind === own.kind && old.parentId === own.parentId && old.directDomain === own.directDomain) {
        // 存在の集合は同じ。後ろの錨の終わりを、先頭の写しに引き継ぐ。
        compact[compact.length - 1] = { ...prev, end: entry.end };
      } else compact.push(entry);
      lastEnd = end;
    }
    for (const feature of entry.anchor.snapshot.features) {
      ids.add(feature.id);
      if (feature.kind !== FEATURE_KIND.Leaf) continue;
      const prev = last.get(feature.id);
      if (prev !== undefined && touches(prev.interval.end, entry.start, calendar) && sameClaims(prev.feature, feature)) {
        prev.interval.end = end;
        continue;
      }
      const run = { feature, interval: { start: entry.start, end } };
      leaves.push(run);
      last.set(feature.id, run);
    }
  }
  const compactHistory = compactable && compact.length < entries.length
    ? { featureId: history.featureId, series: { entries: compact } }
    : history;
  const result = { calendar, leaves, ids, compactHistory, source: history, singleOwner: compactable };
  materialMemo.set(history, result);
  return result;
}

/** 各時点で地物の記録が持ち主 1 件ずつなら、同じ土地から最上位層と下位層にそれぞれ高々 1 色が出る。
 * ほかの土地の引用がない頂点では、異なる色の同じ層の辺は作れない。壊れた錨や、覚えの上限を超える地図は
 * 全件読む経路に戻す。引用の覚えはこの計算中だけ持つ。 */
function runsWithOtherCitations(materials: readonly HistoryMaterial[]): ReadonlySet<LeafRun> | undefined {
  if (!materials.every((m) => m.singleOwner)) return undefined;
  if (materials.reduce((sum, m) => sum + m.leaves.length, 0) > 50_000) return undefined;
  const shared = new Set<LeafRun>();
  const first = new Map<VertexId, LeafRun>();
  for (const material of materials) for (const run of material.leaves) {
    for (const id of citedVertices(run.feature.shape)) {
      const prev = first.get(id);
      if (prev === undefined) {
        if (first.size >= 200_000) return undefined;
        first.set(id, run);
      } else {
        shared.add(prev);
        shared.add(run);
      }
    }
  }
  return shared;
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
  const materials: HistoryMaterial[] = [];
  const sources = new Map<FeatureId, FeatureHistory[]>();
  for (const history of firstOwnerHistories(histories)) {
    const material = historyMaterial(history, calendar);
    materials.push(material);
    for (const id of material.ids) {
      const owner = sources.get(id) ?? [];
      owner.push(history);
      sources.set(id, owner);
    }
  }
  // 存在を読む区間だけ、同じ種類・所属・直轄領の印で続く錨をまとめて既存の存在索引を通す。決まり 2 の子
  // の区間の和と解散の年の端は同じ。持ち主以外にも記録を持つ場合は元の系列で読む。
  const ordinaryOwnership = materials.every((m) => m.singleOwner);
  // 上位領域と一緒に終わったままの年に始まる錨は、その年から戻る印になるので（決まり 6）、まとめずに読む。
  const compact = ordinaryOwnership && !hasEndWithChildren(histories)
    ? materials.map((m) => [...m.ids].every((id) => sources.get(id)?.length === 1)
      ? m.compactHistory : m.source)
    : histories;
  const index = existenceIndexOf(compact, calendar);
  const present = (id: FeatureId) => existenceIntervals(index, id);
  // 所属先だけが同じで続く区間は、葉の形が別の錨になっていても根をたどる上では同じ。
  const parentMemo = new Map<FeatureId, readonly { parent: FeatureId | undefined; intervals: readonly TimeInterval[] }[]>();
  function parentRuns(id: FeatureId) {
    const known = parentMemo.get(id);
    if (known !== undefined) return known;
    if (!ordinaryOwnership) {
      // 複数の記録を持つ地物では、親の区間や根の読み取り順を変えない。
      const result = (index.spansOf.get(id) ?? []).map((span) => ({
        parent: span.parentId, intervals: intersectIntervals([span.interval], present(id), calendar),
      }));
      parentMemo.set(id, result);
      return result;
    }
    const raw = new Map<FeatureId | undefined, TimeInterval[]>();
    for (const span of index.spansOf.get(id) ?? []) {
      const group = raw.get(span.parentId) ?? [];
      group.push(span.interval);
      raw.set(span.parentId, group);
    }
    const result = [...raw].map(([parent, intervals]) => ({
      parent, intervals: intersectIntervals(mergeIntervals(intervals, calendar), present(id), calendar),
    }));
    parentMemo.set(id, result);
    return result;
  }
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
    for (const { parent, intervals } of parentRuns(id)) {
      const live = intersectIntervals(intervals, [wantedInterval], calendar);
      if (live.length === 0) continue;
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

  const sharedRuns = runsWithOtherCitations(materials);
  // 壊れた複数所有の記録などでは、従来と同じ錨・同じ順で根をたどる。
  function* rawLeaves(history: FeatureHistory): Iterable<LeafRun> {
    const entries = history.series.entries;
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const interval = { start: entry.start, end: effectiveEnd(entries, i, calendar) };
      for (const feature of entry.anchor.snapshot.features) {
        if (feature.kind === FEATURE_KIND.Leaf) yield { feature, interval };
      }
    }
  }
  const shapes: ShapeRecord[] = [];
  for (const material of materials) for (const run of ordinaryOwnership ? material.leaves : rawLeaves(material.source)) {
    if (sharedRuns !== undefined && !sharedRuns.has(run)) continue;
    const { feature, interval } = run;
    const here = intersectIntervals([interval], scope, calendar);
    if (here.length === 0) continue;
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
  // 隣だと分かった色だけ、その歴史の錨を読む。色・planned・日数は各錨で判定するので色の記録は併合しない。
  const records = new Map<FeatureId, readonly ColorRecord[]>();
  function recordsOf(id: FeatureId): readonly ColorRecord[] {
    const known = records.get(id);
    if (known !== undefined) return known;
    const out: ColorRecord[] = [];
    for (const history of sources.get(id) ?? []) {
      const entries = history.series.entries;
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const interval = { start: entry.start, end: effectiveEnd(entries, i, calendar) };
        if (intersectIntervals([interval], scope, calendar).length === 0) continue;
        for (const feature of entry.anchor.snapshot.features) if (feature.id === id) out.push({ entry, feature, interval });
      }
    }
    records.set(id, out);
    return out;
  }
  for (const [id, neighbors] of shared) {
    const result = output.get(id)!;
    for (const [neighbor, spans] of neighbors) {
      const intervals = mergeIntervals(spans, calendar);
      const changing = new Set(written.get(neighbor)?.map((span) => span.entry) ?? []);
      for (const record of recordsOf(neighbor)) {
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
