import { FEATURE_KIND, isDirectDomainLeaf, type AggregateFeature, type Feature, type LeafFeature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { VertexStore } from '../vertex';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { resolveAt, endTime } from '../anchor-series';
import { compare, isWithin } from '../time/normalized';
import { subtractIntervals, type TimeInterval } from '../affiliation/series-intervals';
import { directDomainReading, existenceIndexOf, existenceIntervals, existingChildIntervals, existingSliceAt, type ExistenceIndex, type Slice } from './existence';

/** 存在する下位領域が直轄領 1 つだけの国。存在しない州の記録は数えない。 */
function soleDomains(features: readonly Feature[]): Map<FeatureId, LeafFeature> {
  const domains = new Map<FeatureId, LeafFeature>();
  const seen = new Set<FeatureId>();
  for (const f of features) {
    const p = f.parentId;
    if (p === undefined) continue;
    if (seen.has(p)) domains.delete(p);
    else if (f.kind === FEATURE_KIND.Leaf && isDirectDomainLeaf(f)) domains.set(p, f);
    seen.add(p);
  }
  return domains;
}

/** 地図で独立した地物として見える期間。解散した年や通常の面だった年はそのまま残す。 */
export function displayedIntervals(index: ExistenceIndex, id: FeatureId): readonly TimeInterval[] {
  const present = existenceIntervals(index, id);
  const parents = new Set((index.spansOf.get(id) ?? []).flatMap(s => s.directDomainOf ?? []));
  if (parents.size === 0) return present;
  const hidden = [...parents].flatMap(parent => {
    const { attached } = directDomainReading(index, id, parent);
    const others = existingChildIntervals(index, parent).filter(c => c.childId !== id).map(c => c.interval);
    return subtractIntervals(attached, others, index.calendar);
  });
  return subtractIntervals(present, hidden, index.calendar);
}

/** 形の編集先。国の属性と直轄領自身の名前・色はそれぞれの記録に残す。 */
export function soleDirectDomainAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): { readonly domain: LeafFeature; readonly vertices: VertexStore; readonly stopsAt: TimePoint | null } | undefined {
  const index = existenceIndexOf(histories, calendar);
  const current = (owner: FeatureId) => index.spansOf.get(owner)?.find(
    s => isWithin(time, s.interval.start, s.interval.end, calendar),
  );
  const country = current(id);
  if (country?.kind !== FEATURE_KIND.Aggregate) return undefined;
  const { features, entries } = existingSliceAt(histories, time, calendar);
  const domain = soleDomains(features).get(id);
  if (domain === undefined) return undefined;
  const vertices = entries.find(e => e.features.includes(domain))!.vertices;
  // どちらかの錨が替われば、画面で編集した国の記録もそこまで。
  return { domain, vertices, stopsAt: boundariesAfter(histories, [id, domain.id], time, calendar)[0]?.at ?? null };
}

/**
 * 地物 `ids` の、`time` より新しい歴史の錨の始まりと終わり（古い順）。`starts` は、
 * その年に始まる歴史の錨があるか。
 */
function boundariesAfter(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  time: TimePoint,
  calendar: Calendar,
): readonly { readonly at: TimePoint; readonly starts: boolean }[] {
  const all = ids.flatMap(id => histories.find(h => h.featureId === id)?.series.entries ?? []).flatMap(({ start, end }) => [
    { at: start, starts: true },
    ...(end === null ? [] : [{ at: endTime(end), starts: false }]),
  ]);
  return all.filter(b => compare(b.at, time, calendar) > 0)
    .sort((a, b) => compare(a.at, b.at, calendar) || Number(b.starts) - Number(a.starts))
    .filter((b, i, sorted) => i === 0 || compare(b.at, sorted[i - 1]!.at, calendar) !== 0);
}

/** 地物の、より新しい年の形の記録 1 件。 */
export interface LaterShape {
  readonly start: TimePoint;
  /** 形を持つ記録。集約地物の年の国なら直轄領。 */
  readonly leaf: LeafFeature;
  readonly vertices: VertexStore;
  /**
   * 歴史の錨が始まる年か。偽なら、国の記録だけが終わる年（{@link soleDirectDomainAt} の
   * `stopsAt`）。
   */
  readonly anchored: boolean;
}

/**
 * 地物 `id` の、`time` より新しい年の形の記録（古い順）。`time` に直轄領だけの国なら、
 * 国と直轄領の両方の歴史の錨を見て、国が末端地物の年は国の形、ほかの年は直轄領の形を返す。
 * 最初の年は、形の編集が止まる年（`stopsAt`）と同じになる。
 */
export function laterShapesOf(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): readonly LaterShape[] {
  const owner = shapeOwnerAt(histories, id, time, calendar);
  const ids = owner === id ? [id] : [id, owner];
  return boundariesAfter(histories, ids, time, calendar).flatMap(({ at, starts }, i) => {
    if (!starts && i > 0) return [];
    for (const holder of ids) {
      const found = histories.find(h => h.featureId === holder);
      const record = found === undefined ? undefined : resolveAt(found.series, at, calendar);
      if (record?.kind !== 'present') continue;
      const { features, vertices } = record.entry.anchor.snapshot;
      const leaf = features.find(f => f.id === holder);
      if (leaf?.kind === FEATURE_KIND.Leaf) return [{ start: at, leaf, vertices, anchored: starts }];
    }
    return [];
  });
}

/** 地物 `id` の、`time` の形の記録を持つ地物。直轄領だけの国なら直轄領、ほかは `id` のまま。 */
export function shapeOwnerAt(histories: readonly FeatureHistory[], id: FeatureId, time: TimePoint, calendar: Calendar): FeatureId {
  return soleDirectDomainAt(histories, id, time, calendar)?.domain.id ?? id;
}

// 同じ国と形からは同じ地物を返す。別の年のデータと参照で比べる箇所でも、編集と区別できる。
const copies = new WeakMap<AggregateFeature, WeakMap<LeafFeature, LeafFeature>>();

export function singleArea(country: AggregateFeature, domain: LeafFeature): LeafFeature {
  let byDomain = copies.get(country);
  if (byDomain === undefined) copies.set(country, (byDomain = new WeakMap()));
  let leaf = byDomain.get(domain);
  if (leaf === undefined) {
    leaf = { ...country, kind: FEATURE_KIND.Leaf, shape: domain.shape };
    byDomain.set(domain, leaf);
  }
  return leaf;
}

/** 1 枚の面として見せる国は末端地物に、その直轄領は undefined に替える対応。 */
function singleAreaReplacements(features: readonly Feature[]): ReadonlyMap<Feature, Feature | undefined> {
  const domains = soleDomains(features);
  const replacements = new Map<Feature, Feature | undefined>();
  if (domains.size === 0) return replacements;
  for (const f of features) {
    if (f.kind !== FEATURE_KIND.Aggregate) continue;
    const domain = domains.get(f.id);
    if (domain === undefined) continue;
    replacements.set(f, singleArea(f, domain));
    replacements.set(domain, undefined);
  }
  return replacements;
}

/** 地物 `feature` の、地図での姿。国と 1 枚の面で見せる直轄領なら国、ほかは `feature` のまま。 */
export function displayedAs(features: readonly Feature[], feature: Feature): Feature {
  if (!isDirectDomainLeaf(feature)) return feature;
  const country = features.find(f => f.id === feature.parentId);
  if (country?.kind !== FEATURE_KIND.Aggregate) return feature;
  const domain = soleDomains(features).get(country.id);
  return domain?.id === feature.id ? singleArea(country, domain) : feature;
}

/**
 * 地物 `features` を、地図に出る形で返す（直轄領だけの国は 1 枚の面）。結合と所属の変更は記録の
 * 形の地物を扱うので、対象にできるかの判定と、名前・種類・一覧の表示にだけ使う。
 */
export function displayedFeatures(features: readonly Feature[]): readonly Feature[] {
  const replacements = singleAreaReplacements(features);
  if (replacements.size === 0) return features;
  return features.flatMap(f => replacements.has(f) ? replacements.get(f) ?? [] : f);
}

/** 国の名前・色・所属のまま直轄領の形を使う。頂点は直轄領の錨の位置に残し、表の重ね順を保つ。 */
export function asSingleAreas(slice: Slice): Slice {
  const replacements = singleAreaReplacements(slice.features);
  if (replacements.size === 0) return slice;
  const entries = slice.entries.map(entry => {
    if (!entry.features.some(f => replacements.has(f))) return entry;
    return { ...entry, features: entry.features.flatMap(f => replacements.has(f) ? replacements.get(f) ?? [] : f) };
  });
  return { ...slice, entries, features: entries.flatMap(e => e.features) };
}
