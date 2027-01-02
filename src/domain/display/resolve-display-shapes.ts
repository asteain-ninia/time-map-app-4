// 表示の決定（`depth-focus.ts`）に従って、描く形を求める。描画・当たり判定・ラベルは、どれもここで
// 求めた形を使う。離れた断片もすべて含む。

import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { alignMultiPolygon } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry/types';
import type { AreaUnionMemo, ShapeResolutionFailure } from '../hierarchy/resolve-shape';
import { descendantIds, hasChildren, type Forest } from '../hierarchy/forest';
import type { FeatureId, VertexId } from '../ids';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import { resolveDrawnArea } from '../world-ring/feature-world-area';
import { oneTurnRings, type WorldArea } from '../world-ring/world-ring';

import {
  DISPLAY_VERDICT,
  type DisplayDecision,
  type DisplayDecisionMap,
} from './depth-focus';

/**
 * 描く地物と、その形。`geometrySourceId` は、どの地物の形を使ったか。下位領域を合わせた形なら
 * `rollUpTargetId`、そうでなければその地物自身である。
 */
export interface ResolvedDisplayShape {
  readonly featureId: FeatureId;
  readonly verdict: typeof DISPLAY_VERDICT.Real | typeof DISPLAY_VERDICT.Aggregate;
  readonly geometrySourceId: FeatureId;
  /** 描く形。輪の経度は連続した値に直してある（{@link unwrapShape}）。 */
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面の、本当の土地。このとき `shape` は輪を 1 周分だけ開いたもので、
   * 範囲を測るためだけに使う。塗り・輪郭線・点の内外は `world` で決める。
   */
  readonly world?: WorldArea;
  readonly emphasized: boolean;
}

/** 形を求められなかった地物。描く対象には入れない。 */
export interface ResolvedDisplayFailure {
  readonly featureId: FeatureId;
  readonly geometrySourceId: FeatureId;
  readonly reason: ShapeResolutionFailure;
}

/** すべての描画可能な判定を解決した結果である。 */
export interface ResolvedDisplayShapes {
  readonly shapes: readonly ResolvedDisplayShape[];
  readonly failures: readonly ResolvedDisplayFailure[];
}

/** 形を使う地物の id。 */
export function geometrySourceFor(decision: DisplayDecision): FeatureId {
  return decision.verdict === DISPLAY_VERDICT.Aggregate
    ? decision.rollUpTargetId ?? decision.featureId
    : decision.featureId;
}

/**
 * 輪の経度を連続した値に直す。保存された値のままでは、日付変更線をまたぐ面が約
 * 358 度の幅になり、地図を遠回りする形で描かれる。
 */
function unwrapShape(shape: GeoMultiPolygon): GeoMultiPolygon {
  // 断片ごとに、外周を基準にそろえる。輪ごとに直すと、日付変更線の反対側から始まる穴が 1 周ずれる。
  // 全部の断片を 1 つの基準にそろえると、離れた飛び地が不自然な所へ動く。
  return shape.map((polygon) => alignMultiPolygon([polygon])[0]!);
}

/** 1 つの形状取得元の、描画と当たり判定に渡す形。 */
type DrawnShape = Pick<ResolvedDisplayShape, 'shape' | 'world'>;

/**
 * 地物の形を、描画と当たり判定に使う形に直す。世界を一周するかと、使う土地は
 * {@link resolveDrawnArea} が決める。求められなければ理由を返す。
 */
function resolveDrawnShape(
  forest: Forest,
  store: VertexStore,
  geometrySourceId: FeatureId,
  unions: AreaUnionMemo | undefined,
): { readonly drawn: DrawnShape | undefined; readonly failure: ShapeResolutionFailure | undefined } {
  const drawn = resolveDrawnArea(forest, store, geometrySourceId, unions);
  if (drawn.kind === 'failed') return { drawn: undefined, failure: drawn.reason };
  return {
    drawn: drawn.kind === 'planar' ? { shape: unwrapShape(drawn.area) } : { shape: oneTurnRings(drawn.area), world: drawn.area },
    failure: undefined,
  };
}

/** 求めた形と、そのときの入力。求められなければ `failure` に理由を入れ、同じ計算を繰り返さない。 */
interface GeometryCacheEntry {
  /** ID をキーとした、取得元の地物オブジェクトと全子孫の地物オブジェクト。 */
  readonly featureRefs: ReadonlyMap<FeatureId, Feature>;
  /** ID をキーとした、上記の地物が参照するすべての頂点オブジェクト。 */
  readonly vertexRefs: ReadonlyMap<VertexId, Vertex>;
  /** 解決済みの形状。解決に失敗した場合は undefined。 */
  readonly drawn: DrawnShape | undefined;
  readonly failure: ShapeResolutionFailure | undefined;
}

/**
 * {@link resolveDisplayShapes} が、前に求めた形を覚えておくもの。呼び出しをまたいで同じものを
 * 渡す。中身は書き換わるので、別のプロジェクトとは共有しない。
 *
 * 末端地物は形と頂点、集約地物は自身と下位領域の全地物と頂点が同じときに使い回す。
 * `forest` と `store` が前回と同じなら、前回確かめた形は
 * 確かめ直さずに使う。深さのスライダーを動かしただけなら、これで済む。
 *
 * 形を作り直すときも、下位領域を合わせる途中の結果のうち、変わらない組は `unions` から使う
 * （{@link AreaUnionMemo}）。
 */
export interface DisplayShapeCache {
  entries: Map<FeatureId, GeometryCacheEntry>;
  /** 前回の実行時の forest（検証済み項目に対する高速経路用）。 */
  forest: Forest | undefined;
  /** 前回の実行時の頂点ストア。 */
  store: VertexStore | undefined;
  /** 記録済みの forest と store の組で実際に解決または検証された項目。 */
  validated: WeakSet<GeometryCacheEntry>;
  /** 下位領域を合わせる途中の結果。地物ごとに直近の 1 回分。 */
  readonly unions: AreaUnionMemo;
}

/** 覚えておく形の数の上限。 */
export const GEOMETRY_CACHE_CAPACITY = 4096;

export function createDisplayShapeCache(): DisplayShapeCache {
  return { entries: new Map(), forest: undefined, store: undefined, validated: new WeakSet(), unions: new Map() };
}

/** 末端地物が形状リングを通じて参照する頂点オブジェクトを ID ごとに収集する。 */
function collectLeafVertexRefs(
  feature: Feature,
  store: VertexStore,
  into: Map<VertexId, Vertex>,
): void {
  if (feature.kind !== FEATURE_KIND.Leaf) return;
  for (const ring of (feature as LeafFeature).shape.rings) {
    for (const vid of ring.vertexIds) {
      const vertex = getVertex(store, vid);
      // 見つからない頂点は入れない。確かめ直すときも見つからなければ、変わっていないとみなす。
      if (vertex !== undefined) into.set(vid, vertex);
    }
  }
}

/** 形を求めるのに使う地物と頂点を集める。地物が無ければ undefined。 */
function snapshotInputs(
  forest: Forest,
  store: VertexStore,
  geometrySourceId: FeatureId,
): { featureRefs: Map<FeatureId, Feature>; vertexRefs: Map<VertexId, Vertex> } | undefined {
  const source = forest.byId.get(geometrySourceId);
  if (source === undefined) return undefined;
  const featureRefs = new Map<FeatureId, Feature>();
  const vertexRefs = new Map<VertexId, Vertex>();
  featureRefs.set(geometrySourceId, source);
  collectLeafVertexRefs(source, store, vertexRefs);
  for (const id of descendantIds(forest, geometrySourceId)) {
    const f = forest.byId.get(id);
    if (f === undefined) continue;
    featureRefs.set(id, f);
    collectLeafVertexRefs(f, store, vertexRefs);
  }
  return { featureRefs, vertexRefs };
}

/** 末端地物の描画には名前や色を使わない。頂点の表を作り直さず、輪から直接照合する。 */
function sameLeafGeometry(entry: GeometryCacheEntry, forest: Forest, store: VertexStore, id: FeatureId): boolean {
  if (!entry.drawn || entry.featureRefs.size !== 1 || hasChildren(forest, id)) return false;
  const previous = entry.featureRefs.get(id);
  const current = forest.byId.get(id);
  if (previous?.kind !== FEATURE_KIND.Leaf || current?.kind !== FEATURE_KIND.Leaf || previous.shape !== current.shape) return false;
  for (const ring of current.shape.rings) {
    for (const vertexId of ring.vertexIds) {
      if (getVertex(store, vertexId) !== entry.vertexRefs.get(vertexId)) return false;
    }
  }
  return true;
}

/** キャッシュした形がまだ使えるか。地物と頂点が、すべて同じオブジェクトなら使える。 */
function geometryEntryStillValid(
  entry: GeometryCacheEntry,
  snapshot: { featureRefs: Map<FeatureId, Feature>; vertexRefs: Map<VertexId, Vertex> },
): boolean {
  if (entry.featureRefs.size !== snapshot.featureRefs.size) return false;
  if (entry.vertexRefs.size !== snapshot.vertexRefs.size) return false;
  for (const [id, f] of snapshot.featureRefs) {
    if (entry.featureRefs.get(id) !== f) return false;
  }
  for (const [vid, v] of snapshot.vertexRefs) {
    if (entry.vertexRefs.get(vid) !== v) return false;
  }
  return true;
}

/**
 * 描く地物の形をすべて求める。描かない地物は除く。`cache` を渡すと、変わっていない形を使い回す。
 * 結果は、渡さないときと同じである。
 */
export function resolveDisplayShapes(
  forest: Forest,
  store: VertexStore,
  decisions: DisplayDecisionMap,
  cache?: DisplayShapeCache,
): ResolvedDisplayShapes {
  const shapes: ResolvedDisplayShape[] = [];
  const failures: ResolvedDisplayFailure[] = [];
  // 今回使う形。2 つの地物が同じ形を使うなら、求めるのは 1 回だけにする。
  const nextEntries = cache !== undefined ? new Map<FeatureId, GeometryCacheEntry>() : undefined;
  const validated = cache === undefined ? undefined
    : cache.forest === forest && cache.store === store
      ? cache.validated
      : new WeakSet<GeometryCacheEntry>();

  for (const [, decision] of decisions) {
    if (decision.verdict === DISPLAY_VERDICT.Omitted) continue;

    const geometrySourceId = geometrySourceFor(decision);

    if (cache !== undefined && nextEntries !== undefined && validated !== undefined) {
      let entry = nextEntries.get(geometrySourceId);
      if (entry === undefined) {
        const prior = cache.entries.get(geometrySourceId);
        if (prior !== undefined && (validated.has(prior) || sameLeafGeometry(prior, forest, store, geometrySourceId))) {
          entry = prior;
        } else {
          const snapshot = snapshotInputs(forest, store, geometrySourceId);
          if (prior !== undefined && snapshot !== undefined && geometryEntryStillValid(prior, snapshot)) {
            entry = prior;
          } else {
            entry = resolveGeometryEntry(forest, store, geometrySourceId, snapshot, cache.unions);
          }
        }
        validated.add(entry);
        nextEntries.set(geometrySourceId, entry);
      }
      if (entry.drawn === undefined) {
        failures.push({
          featureId: decision.featureId,
          geometrySourceId,
          reason: entry.failure!,
        });
        continue;
      }
      shapes.push({
        featureId: decision.featureId,
        verdict: decision.verdict,
        geometrySourceId,
        ...entry.drawn,
        emphasized: decision.emphasized,
      });
      continue;
    }

    const { drawn, failure } = resolveDrawnShape(forest, store, geometrySourceId, undefined);
    if (drawn === undefined) {
      failures.push({ featureId: decision.featureId, geometrySourceId, reason: failure! });
      continue;
    }
    shapes.push({
      featureId: decision.featureId,
      verdict: decision.verdict,
      geometrySourceId,
      ...drawn,
      emphasized: decision.emphasized,
    });
  }

  if (cache !== undefined && nextEntries !== undefined && validated !== undefined) {
    // 今回使わなかった形も、上限まで覚えておく。深さのスライダーを上げると集約地物は
    // 描かれなくなるが、捨てると、戻したときに下位領域を合わせ直すことになる（63 個の下位領域で約
    // 2.4 秒かかった）。使うときは、必ず確かめ直す。
    if (nextEntries.size < GEOMETRY_CACHE_CAPACITY) {
      for (const [sourceId, entry] of cache.entries) {
        if (nextEntries.size >= GEOMETRY_CACHE_CAPACITY) break;
        if (!nextEntries.has(sourceId)) nextEntries.set(sourceId, entry);
      }
    }
    cache.entries = nextEntries;
    for (const id of cache.unions.keys()) if (!forest.byId.has(id)) cache.unions.delete(id);
    // forest と store の組と、その組に対して実際に検査した項目だけを記録する。
    cache.forest = forest;
    cache.store = store;
    cache.validated = validated;
  }
  return { shapes, failures };
}

/** 形を求め、使った入力と一緒に返す。 */
function resolveGeometryEntry(
  forest: Forest,
  store: VertexStore,
  geometrySourceId: FeatureId,
  snapshot: { featureRefs: Map<FeatureId, Feature>; vertexRefs: Map<VertexId, Vertex> } | undefined,
  unions: AreaUnionMemo,
): GeometryCacheEntry {
  // 地物が無いときは、求められなかった理由だけを覚える。
  const refs = snapshot ?? { featureRefs: new Map(), vertexRefs: new Map() };
  return { ...refs, ...resolveDrawnShape(forest, store, geometrySourceId, unions) };
}
