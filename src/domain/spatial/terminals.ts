// ある時点の地物の集まりから、重なりを調べる末端地物の形を取り出す。下位領域を持つ地物と、
// 面積の無い点情報・線情報は入らない。

import { createCoordinate } from '../coordinate';
import type { Feature, LeafFeature } from '../feature';
import { FEATURE_KIND } from '../feature';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import type { FeatureId, VertexId } from '../ids';
import { directChildIds, type Forest } from '../hierarchy/forest';
import { resolveFeatureArea, resolveLeafShape } from '../hierarchy/resolve-shape';
import { isMultiPolygonEmpty } from '../geometry/types';
import { shapeCirclesWorld, type Shape } from '../ring';
import { sameRecordedShape } from '../shape-record';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { isReadableRing, oneTurnRings, type WorldArea } from '../world-ring/world-ring';
import type { TerminalShape } from './overlap';

/** 全件の検査でも組を指定する検査でも、同じ規則で末端地物かどうかを判定する。 */
function mayBeTerminal(forest: Forest, id: FeatureId): boolean {
  return directChildIds(forest, id).length === 0;
}

/** 重なりを調べる面の形（{@link TerminalShape} の、地物の番号を除いたもの）。 */
export type TerminalGeometry = Omit<TerminalShape, 'id'>;

/**
 * 世界を一周する輪を持つ面。候補を絞る範囲は、どの周に描かれた相手も入るよう、東西
 * 3 周分の矩形にする。辺は半周未満に分ける。長い辺のままだと、日付変更線をまたぐ形を開く処理が
 * 短い辺とみなす。
 */
export function worldTerminal(world: WorldArea): TerminalGeometry | undefined {
  if (!world.every(({ outer, holes }) => [outer, ...holes].every(isReadableRing))) return undefined;
  const lats = oneTurnRings(world).flatMap(([outer]) => outer!.map((p) => p.lat));
  const south = lats.reduce((a, b) => Math.min(a, b));
  const north = lats.reduce((a, b) => Math.max(a, b));
  const lons = Array.from({ length: 10 }, (_, i) => -540 + 120 * i);
  return {
    shape: [[[...lons.map((lon) => createCoordinate(lon, south)), ...lons.reverse().map((lon) => createCoordinate(lon, north))]]],
    world,
  };
}

/** 面の記録の形の、重なりを調べる形。解決できなければ undefined。 */
export function terminalShapeOf(shape: Shape, store: VertexStore): TerminalGeometry | undefined {
  if (shapeCirclesWorld(shape)) {
    const world = resolveWorldArea(shape, store);
    return world === undefined ? undefined : worldTerminal(world);
  }
  const planar = resolveLeafShape(shape, store);
  return planar === undefined ? undefined : { shape: planar };
}

function resolveTerminalGeometry(forest: Forest, store: VertexStore, id: FeatureId): TerminalGeometry | undefined {
  const feature = forest.byId.get(id);
  if (feature?.kind === FEATURE_KIND.Leaf && shapeCirclesWorld(feature.shape)) return terminalShapeOf(feature.shape, store);
  const resolution = resolveFeatureArea(forest, store, id);
  return resolution.status === 'ok' && !isMultiPolygonEmpty(resolution.area) ? { shape: resolution.area } : undefined;
}

export function extractTerminalShape(forest: Forest, store: VertexStore, id: FeatureId): TerminalShape | undefined {
  if (!forest.byId.has(id) || !mayBeTerminal(forest, id)) return undefined;
  const geometry = resolveTerminalGeometry(forest, store, id);
  return geometry === undefined ? undefined : { id, ...geometry };
}

/**
 * 重なりを調べる末端地物の形を取り出す。頂点が見つからないなどで形を求められない地物は、
 * 例外にせず省く。
 *
 * `cache` を渡すと、記録された形と参照する頂点の座標が前回と同じ地物は、前回の形を使い回す。
 * 確定のたびに呼ばれるので、全部を求め直すと、5,000 件の規模で重くなる。
 *
 * 同じ形には同じオブジェクトを返す。確定の検査は、返る形が前の年と同じ物かを見て、
 * 調べ直す歴上点を決める（`ui/consistency-overlap-detector.ts` の `overlapsAtSlice`）。
 * 記録が同じ物かだけで比べると、ファイルを開き直したときに、調べる歴上点が変わる。
 */
export function extractTerminalShapes(
  forest: Forest,
  store: VertexStore,
  cache?: TerminalShapeCache,
): TerminalShape[] {
  return extract(forest, store, cache);
}

/**
 * {@link extractTerminalShapes} の結果を、頂点の表を全部組まずに作る。`cache` には、
 * 直前に別の時点で使ったものを渡す。
 *
 * `otherVertices` は、その時点から今の時点までに、使う頂点の内容が変わったかもしれない地物の
 * 集合（`hierarchy/existence.ts` の `featuresWithOtherVertices`）。地物が前回と同じ
 * オブジェクトで、この集合に無ければ、頂点を確かめずに前回の形を使う。残りだけを `storeFor` に
 * 渡して確かめ直す。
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
    if (!mayBeTerminal(forest, id)) continue; // 集約地物は対象外とする。

    if (cache !== undefined && nextEntries !== undefined) {
      const prior = cache.entries.get(id);
      if (prior !== undefined && (untouched?.(id, feature) === true || cacheEntryStillValid(prior, feature, store))) {
        // 次の年は参照を比べるだけで済むよう、覚えている地物をいまのものに差し替える。
        nextEntries.set(id, prior.feature === feature ? prior : { ...prior, feature });
        if (prior.geometry !== undefined) out.push({ id, ...prior.geometry });
        continue;
      }
    }

    const geometry = resolveTerminalGeometry(forest, store, id);
    if (cache !== undefined && nextEntries !== undefined) {
      // 形を持たない地物も `undefined` として覚え、次回に求め直さない。
      nextEntries.set(id, { feature, vertices: referencedVertexSnapshot(feature, store), geometry });
      if (geometry !== undefined) out.push({ id, ...geometry });
      continue;
    }

    if (geometry !== undefined) out.push({ id, ...geometry });
  }
  if (cache !== undefined && nextEntries !== undefined) {
    // 入れ替えることで、無くなった地物の古い形が残らない。
    cache.entries = nextEntries;
  }
  return out;
}

/** 地物 1 つの、求めた形と、そのときの地物と頂点。形を持たなければ `geometry` は `undefined`。 */
interface CacheEntry {
  readonly feature: Feature;
  readonly vertices: VertexStore;
  readonly geometry: TerminalGeometry | undefined;
}

/**
 * {@link extractTerminalShapes} が前回の形を保持しておくキャッシュ。呼び出しをまたいで同じものを
 * 渡す。中身はその場で書き換わるので、関係のない地物の集まりの間で使い回さない。
 */
export interface TerminalShapeCache {
  entries: Map<FeatureId, CacheEntry>;
}

export function createTerminalShapeCache(): TerminalShapeCache {
  return { entries: new Map() };
}

/** 形を求めたときに使った頂点。形を持たない地物では空になる。 */
function referencedVertexSnapshot(feature: Feature, store: VertexStore): VertexStore {
  const byId = new Map<VertexId, Vertex>();
  if (feature.kind !== FEATURE_KIND.Leaf) return { byId };
  for (const ring of (feature as LeafFeature).shape.rings) {
    for (const vid of ring.vertexIds) {
      const vertex = getVertex(store, vid);
      // 見つからない頂点は入れない。後で確かめるときも見つからなければ、変わっていないとみなす。
      if (vertex !== undefined) byId.set(vid, vertex);
    }
  }
  return { byId };
}

/** キャッシュした形状がまだ有効か。記録された形状と、使う頂点の座標がすべて同じなら有効。 */
function cacheEntryStillValid(entry: CacheEntry, feature: Feature, store: VertexStore): boolean {
  const was = entry.feature;
  if (feature.kind !== FEATURE_KIND.Leaf || was.kind !== FEATURE_KIND.Leaf) return was === feature;
  return sameRecordedShape(was, entry.vertices, feature, store);
}
