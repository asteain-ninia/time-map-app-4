import { FEATURE_KIND, isDirectDomainLeaf, type AggregateFeature, type Feature, type LeafFeature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import { compare, isWithin } from '../time/normalized';
import { existenceIndexOf, existingSliceAt, type Slice } from './existence';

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

/** 形の編集先。国の属性と直轄領自身の名前・色はそれぞれの記録に残す。 */
export function soleDirectDomainAt(
  histories: readonly FeatureHistory[],
  id: FeatureId,
  time: TimePoint,
  calendar: Calendar,
): { readonly domain: LeafFeature; readonly stopsAt: TimePoint | null } | undefined {
  const index = existenceIndexOf(histories, calendar);
  const current = (owner: FeatureId) => index.spansOf.get(owner)?.find(
    s => isWithin(time, s.interval.start, s.interval.end, calendar),
  );
  const country = current(id);
  if (country?.kind !== FEATURE_KIND.Aggregate) return undefined;
  const { features } = existingSliceAt(histories, time, calendar);
  const domain = soleDomains(features).get(id);
  if (domain === undefined) return undefined;
  // どちらかの錨が替われば、画面で編集した国の記録もそこまで。
  const a = country.interval.end;
  const b = current(domain.id)?.interval.end ?? null;
  return { domain, stopsAt: a === null || (b !== null && compare(b, a, calendar) < 0) ? b : a };
}

// 同じ国と形からは同じ地物を返す。別の年の断面と参照で比べる箇所でも、編集と区別できる。
const copies = new WeakMap<AggregateFeature, WeakMap<LeafFeature, LeafFeature>>();

function singleArea(country: AggregateFeature, domain: LeafFeature): LeafFeature {
  let byDomain = copies.get(country);
  if (byDomain === undefined) copies.set(country, (byDomain = new WeakMap()));
  let leaf = byDomain.get(domain);
  if (leaf === undefined) {
    leaf = { ...country, kind: FEATURE_KIND.Leaf, shape: domain.shape };
    byDomain.set(domain, leaf);
  }
  return leaf;
}

/** 国の名前・色・所属のまま直轄領の形を使う。頂点は直轄領の錨の位置に残し、表の重ね順を保つ。 */
export function asSingleAreas(slice: Slice): Slice {
  const domains = soleDomains(slice.features);
  if (domains.size === 0) return slice;
  const replacements = new Map<Feature, Feature | undefined>();
  for (const f of slice.features) {
    if (f.kind !== FEATURE_KIND.Aggregate) continue;
    const domain = domains.get(f.id);
    if (domain === undefined) continue;
    replacements.set(f, singleArea(f, domain));
    replacements.set(domain, undefined);
  }
  if (replacements.size === 0) return slice;
  const entries = slice.entries.map(entry => {
    if (!entry.features.some(f => replacements.has(f))) return entry;
    return { ...entry, features: entry.features.flatMap(f => replacements.has(f) ? replacements.get(f) ?? [] : f) };
  });
  return { ...slice, entries, features: entries.flatMap(e => e.features) };
}
