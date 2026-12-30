// 地物・頂点・階層・表示する形を解決した結果を、描画と当たり判定で共有するキャッシュ（教訓 5.29）。
// 鍵は `(root, time, displayControl)` の参照。どれも丸ごと差し替わり、中身は書き換わらないので、
// 参照が同じなら値も同じである。選択に依るもの（色・選択の印）はここに入れず、
// `committed-features` が付ける。

import {
  FEATURE_KIND,
  isDrawableLineVertexCount,
  type Feature,
} from '../../domain/feature';
import type { FeatureId, VertexId } from '../../domain/ids';
import { buildForest, type Forest } from '../../domain/hierarchy/forest';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex, type VertexStore } from '../../domain/vertex';
import {
  DISPLAY_VERDICT,
  createDisplayShapeCache,
  type DisplayShapeCache,
  type ResolvedDisplayShapes,
} from '../../domain/display';
import {
  resolveDisplayControl,
  type DisplayControlInput,
} from '../../render/display-pipeline';

import { featuresAt, verticesAt } from '../live-lookup';

/** 解決した結果。 */
export interface DisplayResolution {
  /** `time` に存在する全部の地物（`featuresAt`）。 */
  readonly features: readonly Feature[];
  /** `features` のうち面（末端地物と集約地物）。 */
  readonly areaFeatures: readonly Feature[];
  /** `areaFeatures` を ID で引く表。選択に依らないので、描画のたびに作り直さず使い回す。 */
  readonly areaFeaturesById: ReadonlyMap<FeatureId, Feature>;
  /** `time` の頂点の表（`verticesAt`）。 */
  readonly vertices: VertexStore;
  /** 面の階層（`buildForest`）。 */
  readonly forest: Forest;
  /** `displayControl` で決まる、描く形。 */
  readonly resolved: ResolvedDisplayShapes;
  /**
   * 自分の頂点を掴める地物。自分の形で描かれる面と、点・線の全部。集約して描かれる面と、
   * 省かれた末端地物は入らない（見えない頂点は掴めない）。
   */
  readonly grabbable: ReadonlySet<FeatureId>;
  /**
   * 掴める頂点と、所有する地物の表。共有頂点は、先に見つかった地物が持つ。ポインターが動くたびの
   * 判定に使う。表示条件は考えないので、条件が効いているときは `filtered-display.ts` の
   * `visibleVertexOwners` で選び直す。
   */
  readonly owners: ReadonlyMap<VertexId, FeatureId>;
}

/** キャッシュの 1 件。 */
interface CacheEntry {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly control: DisplayControlInput;
  readonly value: DisplayResolution;
}

// キャッシュの数。いまの世代と、一時的に挟まる 1 つの分。
const CACHE_CAPACITY = 2;
const cache: CacheEntry[] = [];

// 面の形のキャッシュ。上の鍵が替わっても残り、地物と頂点の参照が同じ面は、下位領域の和を計算し
// 直さない。
const geometryCache: DisplayShapeCache = createDisplayShapeCache();

// `featuresAt` は、同じ `(root, time)` なら同じ配列を返す。面の絞り込み・索引・階層はこの配列だけで
// 決まるので、配列の参照で使い回す。WeakMap なので、古い配列は残らない。
type AreaStructure = Pick<DisplayResolution, 'areaFeatures' | 'areaFeaturesById' | 'forest'>;
let areaStructures = new WeakMap<readonly Feature[], AreaStructure>();

function areaStructureFor(features: readonly Feature[]): AreaStructure {
  const known = areaStructures.get(features);
  if (known !== undefined) return known;
  const areaFeatures = features.filter(
    (f) => f.kind === FEATURE_KIND.Leaf || f.kind === FEATURE_KIND.Aggregate,
  );
  const areaFeaturesById = new Map<FeatureId, Feature>(areaFeatures.map((f) => [f.id, f]));
  const value = { areaFeatures, areaFeaturesById, forest: buildForest(areaFeatures) };
  areaStructures.set(features, value);
  return value;
}

/** 3 つの鍵の参照が全部同じか。 */
function matches(
  entry: CacheEntry,
  root: DomainProject,
  time: TimePoint,
  control: DisplayControlInput,
): boolean {
  return entry.root === root && entry.time === time && entry.control === control;
}

/** `(root, time, control)` の結果を返す。無ければ計算してキャッシュに入れる。 */
export function resolveDisplayFor(
  root: DomainProject,
  time: TimePoint,
  control: DisplayControlInput,
): DisplayResolution {
  for (let i = 0; i < cache.length; i += 1) {
    const entry = cache[i]!;
    if (matches(entry, root, time, control)) {
      // 最もよく参照される現在の世代が最後に追い出されるよう、末尾へ移動して最新利用扱いにする。
      if (i !== cache.length - 1) {
        cache.splice(i, 1);
        cache.push(entry);
      }
      return entry.value;
    }
  }

  const value = computeDisplayResolution(root, time, control);
  cache.push({ root, time, control, value });
  if (cache.length > CACHE_CAPACITY) cache.shift();
  return value;
}

/** {@link resolveDisplayFor} の中身（キャッシュ無し）。テストのために公開している。 */
export function computeDisplayResolution(
  root: DomainProject,
  time: TimePoint,
  control: DisplayControlInput,
): DisplayResolution {
  const features = featuresAt(root, time);
  const vertices = verticesAt(root, time);
  const { areaFeatures, areaFeaturesById, forest } = areaStructureFor(features);
  // 同じ階層と頂点の表なら、確かめ済みの形は、中を調べ直さずに使う。
  const resolved = resolveDisplayControl(forest, vertices, control, geometryCache);
  const grabbable = buildGrabbable(features, resolved);
  const owners = vertexOwners(features, grabbable, vertices);
  return {
    features,
    areaFeatures,
    areaFeaturesById,
    vertices,
    forest,
    resolved,
    grabbable,
    owners,
  };
}

/** 掴める頂点を持つ地物を集める（{@link DisplayResolution.grabbable}）。 */
function buildGrabbable(
  features: readonly Feature[],
  resolved: ResolvedDisplayShapes,
): ReadonlySet<FeatureId> {
  const grabbable = new Set<FeatureId>();
  for (const area of resolved.shapes) {
    if (area.verdict === DISPLAY_VERDICT.Real) grabbable.add(area.featureId);
  }
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Point || f.kind === FEATURE_KIND.Line) {
      grabbable.add(f.id);
    }
  }
  return grabbable;
}

/**
 * 線が実際に描かれるか。描かれない線は、頂点も線も選べない。
 * 当たり判定（`live-hit-test.ts`）もこれを使う。
 *
 * 頂点が 1 つでも解決できない線は、全体が描かれない。解決できた頂点が 2 つ未満の線も描かれない
 * （`isDrawableLineVertexCount`）。
 */
export function lineFullyResolved(
  vertexIds: readonly VertexId[],
  vertices: VertexStore,
): boolean {
  let resolvedCount = 0;
  for (const vid of vertexIds) {
    if (getVertex(vertices, vid) === undefined) return false;
    resolvedCount += 1;
  }
  return isDrawableLineVertexCount(resolvedCount);
}

/**
 * `grabbable` の地物の頂点と、所有する地物を集める。共有頂点は、先に見つかった地物が持つ。
 * 集約地物は自分の頂点を持たない。描かれない線（{@link lineFullyResolved}）の頂点は入れない。
 */
export function vertexOwners(
  features: readonly Feature[],
  grabbable: ReadonlySet<FeatureId>,
  vertices: VertexStore,
): Map<VertexId, FeatureId> {
  const owners = new Map<VertexId, FeatureId>();
  const claim = (vid: VertexId, fid: FeatureId): void => {
    if (!owners.has(vid)) owners.set(vid, fid);
  };
  for (const f of features) {
    if (!grabbable.has(f.id)) continue;
    switch (f.kind) {
      case FEATURE_KIND.Point:
        claim(f.vertexId, f.id);
        break;
      case FEATURE_KIND.Line:
        if (lineFullyResolved(f.vertexIds, vertices)) {
          for (const vid of f.vertexIds) claim(vid, f.id);
        }
        break;
      case FEATURE_KIND.Leaf:
        for (const ring of f.shape.rings) {
          for (const vid of ring.vertexIds) claim(vid, f.id);
        }
        break;
      default:
        // 集約地物は自身の頂点を持たない。
        break;
    }
  }
  return owners;
}

/** キャッシュを捨てる。別のファイルを開いたときに、前の地物と形を解放する。 */
export function clearDisplayResolutionCache(): void {
  cache.length = 0;
  areaStructures = new WeakMap();
  // 形のキャッシュも空にする。
  geometryCache.entries = new Map();
  geometryCache.forest = undefined;
  geometryCache.store = undefined;
  geometryCache.validated = new WeakSet();
  geometryCache.unions.clear();
}
