// U10 adapter — turn an evaluated forest state into the TerminalShape list the
// exclusion detector consumes. This is the seam between U08 (terminal/aggregate
// distinction + shape resolution) and U10's pure detection (spec §依存 / §層境界
// 教訓5.33).
//
// A feature is a terminal for exclusion purposes when it OWNS a shape and has no
// sub-regions — i.e. a childless LEAF. An aggregate (any feature with children)
// is excluded entirely (FR-27 / 教訓5.25): it is never added to the list, so it
// can never appear in an overlap pair. Points and lines carry no area and are
// not exclusion targets either (FR-29) — `resolveFeatureArea` returns an empty
// area for them, which `extractTerminalShapes` drops.
//
// Pure: reads the forest + vertex store, returns a fresh list, mutates nothing.

import type { Feature, LeafFeature } from '../feature';
import { FEATURE_KIND } from '../feature';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import type { FeatureId, VertexId } from '../ids';
import type { GeoMultiPolygon } from '../geometry/types';
import { directChildIds, type Forest } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { isMultiPolygonEmpty } from '../geometry/types';
import { sameRecordedShape } from '../shape-record';
import type { TerminalShape } from './overlap';

/** 全件の検査でも、組を指定する検査でも同じ末端・面の規則で読む。 */
function mayBeTerminal(forest: Forest, id: FeatureId): boolean {
  return directChildIds(forest, id).length === 0;
}

function resolveTerminalGeometry(forest: Forest, store: VertexStore, id: FeatureId): GeoMultiPolygon | undefined {
  const resolution = resolveFeatureArea(forest, store, id);
  return resolution.status === 'ok' && !isMultiPolygonEmpty(resolution.area) ? resolution.area : undefined;
}

export function extractTerminalShape(forest: Forest, store: VertexStore, id: FeatureId): TerminalShape | undefined {
  if (!forest.byId.has(id) || !mayBeTerminal(forest, id)) return undefined;
  const shape = resolveTerminalGeometry(forest, store, id);
  return shape === undefined ? undefined : { id, shape };
}

/**
 * Extract the exclusion-relevant terminal shapes from an evaluated forest.
 *
 * For every feature with NO children (a terminal by the result-state rule, 教訓
 * 5.6) we resolve its own area via U08; features with children are aggregates
 * and are skipped (FR-27). A terminal whose resolved area is empty (a point, a
 * line, or a shapeless/failed resolution) contributes no exclusion shape and is
 * omitted — it cannot overlap anything.
 *
 * A failed shape resolution (missing vertex / rejected union) is skipped rather
 * than thrown: exclusion detection answers "which terminals overlap?", and an
 * unresolvable terminal has no decidable area to test. Callers that need to
 * surface resolution failures should run U08 validation separately (单一責務).
 *
 * Hot-path note (bughunt3): the consistency orchestrator rebuilds this list on
 * EVERY edit confirm. At the spec's 5,000-terminal scale a from-scratch run does
 * 5,000 full ring→vertex resolutions per commit even though a single edit touches
 * 1–2 features. Pass a {@link TerminalShapeCache} (see {@link createTerminalShapeCache})
 * to make the run INCREMENTAL: an untouched terminal reuses its prior resolved
 * shape and skips the O(R×V) resolution entirely. A terminal is untouched when its
 * recorded shape and every referenced vertex equal the cached ones BY VALUE.
 *
 * 同じ形には同じオブジェクトを返す。後の年を順に調べる確定の検査は、返る形が前の年と同じ物かで、調べ直して削る歴上点を
 * 決める（`ui/consistency-overlap-detector.ts` の `overlapsAtSlice`）。記録が同じ物かだけで比べると、開き直した
 * 記録（歴史の錨ごとに別の物になる）で、編集を続けたときと削る歴上点が変わる。
 */
export function extractTerminalShapes(
  forest: Forest,
  store: VertexStore,
  cache?: TerminalShapeCache,
): TerminalShape[] {
  return extract(forest, store, cache);
}

/**
 * {@link extractTerminalShapes} の結果を、頂点の表を全部組まずに作る。`cache` は、直前に別の断面で使ったままの覚え。
 *
 * `otherVertices` は、その断面から今の断面までに、引く頂点の体が変わったかもしれない地物
 * （`hierarchy/existence.ts` の `featuresWithOtherVertices`）。地物が覚えと同じ物で、これに入っていなければ、覚えの形が
 * そのまま正しい（頂点を引き直して確かめない）。残りの末端だけを `storeFor` に渡し、その頂点の載った表で確かめ直す。
 */
export function extractTerminalShapesSince(
  forest: Forest,
  otherVertices: ReadonlySet<Feature>,
  storeFor: (features: readonly Feature[]) => VertexStore,
  cache: TerminalShapeCache,
): TerminalShape[] {
  const untouched = (id: FeatureId, feature: Feature): boolean =>
    cache.entries.get(id)?.feature === feature && !otherVertices.has(feature);
  const rest: Feature[] = [];
  for (const [id, feature] of forest.byId) {
    if (mayBeTerminal(forest, id) && !untouched(id, feature)) rest.push(feature);
  }
  return extract(forest, storeFor(rest), cache, untouched);
}

function extract(
  forest: Forest,
  store: VertexStore,
  cache: TerminalShapeCache | undefined,
  untouched?: (id: FeatureId, feature: Feature) => boolean,
): TerminalShape[] {
  const out: TerminalShape[] = [];
  const nextEntries = cache !== undefined ? new Map<FeatureId, CacheEntry>() : undefined;
  for (const [id, feature] of forest.byId) {
    if (!mayBeTerminal(forest, id)) continue; // aggregate: excluded.

    // Cache fast path: an untouched terminal (same recorded shape + same vertex
    // coordinates) reuses its prior resolved shape and skips the full ring→vertex
    // resolution (and any union) entirely.
    if (cache !== undefined && nextEntries !== undefined) {
      const prior = cache.entries.get(id);
      if (prior !== undefined && (untouched?.(id, feature) === true || cacheEntryStillValid(prior, feature, store))) {
        // 記録が別の物なら、次の年に記録を引き比べるだけで済むよう、覚えの記録を今の物に替える。
        nextEntries.set(id, prior.feature === feature ? prior : { ...prior, feature });
        if (prior.shape !== undefined) out.push({ id, shape: prior.shape });
        continue;
      }
    }

    const shape = resolveTerminalGeometry(forest, store, id);
    if (cache !== undefined && nextEntries !== undefined) {
      // Record this resolution against the inputs it was derived from, so a later
      // run can detect an untouched terminal. `shape` is
      // undefined for a terminal that contributed nothing (unresolvable / empty),
      // so a re-run still skips it without re-resolving.
      nextEntries.set(id, { feature, vertices: referencedVertexSnapshot(feature, store), shape });
      if (shape !== undefined) out.push({ id, shape });
      continue;
    }

    if (shape !== undefined) out.push({ id, shape });
  }
  if (cache !== undefined && nextEntries !== undefined) {
    // Swap in the rebuilt entry map: terminals that vanished from the forest drop
    // out (no stale shapes retained), survivors keep their (reused or fresh) entry.
    cache.entries = nextEntries;
  }
  return out;
}

// --- incremental cache (bughunt3) -------------------------------------------

/**
 * One cached terminal resolution: the feature and the vertices its shape referenced
 * when the shape was resolved. Both are immutable, so the resolution stays valid as
 * long as the recorded shape and those vertices have the same values.
 * `shape` is undefined when the terminal contributed no exclusion shape (a point /
 * line / unresolvable / empty), so a re-run skips it without re-resolving.
 */
interface CacheEntry {
  readonly feature: Feature;
  readonly vertices: VertexStore;
  readonly shape: GeoMultiPolygon | undefined;
}

/**
 * An incremental cache for {@link extractTerminalShapes}. Hold ONE instance across
 * edit confirms (e.g. on the consistency binding) and pass it on every call: only
 * terminals whose recorded shape or a referenced vertex changed are
 * re-resolved; the rest reuse their prior shape. Mutated in place by
 * `extractTerminalShapes` (it owns the cache's lifecycle); never share one across
 * unrelated forests.
 */
export interface TerminalShapeCache {
  entries: Map<FeatureId, CacheEntry>;
}

/** Create an empty {@link TerminalShapeCache}. */
export function createTerminalShapeCache(): TerminalShapeCache {
  return { entries: new Map() };
}

/**
 * The vertex objects a leaf's shape references, captured by id at resolution time.
 * Non-leaf terminals (point/line childless aggregate) reference nothing through a
 * shape, so their snapshot is empty and validity reduces to feature identity.
 */
function referencedVertexSnapshot(feature: Feature, store: VertexStore): VertexStore {
  const byId = new Map<VertexId, Vertex>();
  if (feature.kind !== FEATURE_KIND.Leaf) return { byId };
  for (const ring of (feature as LeafFeature).shape.rings) {
    for (const vid of ring.vertexIds) {
      const vertex = getVertex(store, vid);
      // A missing vertex is recorded as absent (not in the map); validity below
      // re-checks the same store, so an unresolvable terminal stays unresolvable
      // unless the referenced vertex appears (a real input change).
      if (vertex !== undefined) byId.set(vid, vertex);
    }
  }
  return { byId };
}

/**
 * Is a cached entry still valid for the current inputs? Valid iff the recorded shape
 * (rings, their ids and vertex ids) and the coordinates of every referenced vertex are
 * the same as when it was resolved, and no vertex has appeared / disappeared. Identical
 * objects are accepted without looking at their values.
 */
function cacheEntryStillValid(entry: CacheEntry, feature: Feature, store: VertexStore): boolean {
  const was = entry.feature;
  if (feature.kind !== FEATURE_KIND.Leaf || was.kind !== FEATURE_KIND.Leaf) return was === feature;
  return sameRecordedShape(was, entry.vertices, feature, store);
}
