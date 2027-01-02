// 表示条件（FR-113）の判定。描画・当たり判定・検索・一覧が、全部ここの結果を使う。
//
// 判定は、深さで畳んだ後に描く地物（`resolved.shapes`）へ適用する。畳まれた末端地物が、
// 表示条件で現れることはない。点と線は畳まれないので、そのまま判定する。
//
// 条件が無いとき（{@link isFilterInert}）は `null` を返し、何も計算しない。深さの計算も、
// 深さの条件があるときだけ行う。

import { FEATURE_KIND, referencedVertexIds, type Feature } from '../../domain/feature';
import { derivedDepths, isDepthUndefined } from '../../domain/hierarchy/depth';
import { DISPLAY_VERDICT } from '../../domain/display';
import { leafDescendantIds, type Forest } from '../../domain/hierarchy/forest';
import type { FeatureId, VertexId } from '../../domain/ids';
import type { VertexOwnerLookup } from '../../domain/selection';
import {
  hiddenReasonOf,
  isEmphasizedByOtherAxis,
  isFilterInert,
  resolveFeatureDisplay,
  type FeatureDisplayMeta,
  type FilterState,
  type HiddenReason,
  type ResolvedFeatureDisplay,
} from '../discovery/index';

import { lineFullyResolved, vertexOwners, type DisplayResolution } from './display-resolution-cache';

// 階層ごとの、深さの表。`Forest` の参照で使い回す。
const depthsByForest = new WeakMap<Forest, ReadonlyMap<FeatureId, number>>();

function depthsFor(forest: Forest): ReadonlyMap<FeatureId, number> {
  const cached = depthsByForest.get(forest);
  if (cached !== undefined) return cached;
  const depths = derivedDepths(forest);
  depthsByForest.set(forest, depths);
  return depths;
}

/** 地物の深さ。無いか循環していれば `null`。 */
function depthOf(forest: Forest, id: FeatureId): number | null {
  const d = depthsFor(forest).get(id);
  return d === undefined || isDepthUndefined(d) ? null : d;
}

/** 判定の結果。`displayById` は描く候補の全部、`visibleIds` はそのうち見えるもの。 */
export interface FilteredDisplay {
  /** 地物 ID をキーにした、描画候補ごとの判定（可視性・不透明度・強調）。 */
  readonly displayById: ReadonlyMap<FeatureId, ResolvedFeatureDisplay>;
  /** 可視な地物の ID 集合（描画・当たり判定・検索の母集合）。 */
  readonly visibleIds: ReadonlySet<FeatureId>;
}

/** キャッシュの 1 件。`null` は条件が無いこと。 */
interface CacheEntry {
  readonly resolution: DisplayResolution;
  readonly filter: FilterState;
  readonly value: FilteredDisplay | null;
}

// キャッシュの数。鍵は `(resolution, filter)` の参照。
const CACHE_CAPACITY = 4;
const cache: CacheEntry[] = [];

/** 判定を返す。条件が無ければ `null`。同じ参照の組なら、前の結果を返す。 */
export function resolveFilteredDisplay(
  resolution: DisplayResolution,
  filter: FilterState,
): FilteredDisplay | null {
  for (let i = 0; i < cache.length; i += 1) {
    const entry = cache[i]!;
    if (entry.resolution === resolution && entry.filter === filter) {
      // 直近で使われた位置へ移す。描画と当たり判定の両方が現在の組を参照するため。
      if (i !== cache.length - 1) {
        cache.splice(i, 1);
        cache.push(entry);
      }
      return entry.value;
    }
  }
  const value = computeFilteredDisplay(resolution, filter);
  cache.push({ resolution, filter, value });
  if (cache.length > CACHE_CAPACITY) cache.shift();
  return value;
}

/** {@link resolveFilteredDisplay} の中身（キャッシュ無し）。テストのために公開している。 */
export function computeFilteredDisplay(
  resolution: DisplayResolution,
  filter: FilterState,
): FilteredDisplay | null {
  if (isFilterInert(filter)) return null;

  const { features, areaFeaturesById, forest, resolved } = resolution;

  // 深さは、深さの条件があるときだけ求める。
  const needDepth =
    filter.depthThreshold !== null || filter.emphasizedDepth !== null;
  const areaDepth = (id: FeatureId): number | null =>
    needDepth ? depthOf(forest, id) : null;

  const displayById = new Map<FeatureId, ResolvedFeatureDisplay>();
  const visibleIds = new Set<FeatureId>();

  // 面は、畳んだ後に描く形ごとに判定する。
  for (const shape of resolved.shapes) {
    const source = areaFeaturesById.get(shape.featureId);
    // 元の地物が見つからなくても、描画を落とさず末端地物として扱う。
    const kind = source !== undefined ? source.kind : FEATURE_KIND.Leaf;
    const meta: FeatureDisplayMeta = {
      id: shape.featureId,
      kind,
      depth: areaDepth(shape.featureId),
      // 種別（FR-40 のラベル）ごとの 3 つの切り替えで参照する軸。未設定の場合は空文字にする。
      kindLabel: source?.kindLabel ?? '',
    };
    const verdict = resolveFeatureDisplay(filter, meta, true);
    displayById.set(shape.featureId, verdict);
    if (verdict.visible) visibleIds.add(shape.featureId);
  }

  // 点と線は、深さの条件を受けない。
  for (const feature of features) {
    if (feature.kind !== FEATURE_KIND.Point && feature.kind !== FEATURE_KIND.Line) {
      continue;
    }
    const meta: FeatureDisplayMeta = {
      id: feature.id,
      kind: feature.kind,
      depth: null,
      kindLabel: feature.kindLabel ?? '',
    };
    const verdict = resolveFeatureDisplay(filter, meta, true);
    displayById.set(feature.id, verdict);
    if (verdict.visible) visibleIds.add(feature.id);
  }

  return { displayById, visibleIds };
}

const visibleOwnersCache = new WeakMap<FilteredDisplay, ReadonlyMap<VertexId, FeatureId>>();

/**
 * 掴める頂点と所有する地物の表。条件があれば {@link visibleVertexOwners} を返す。
 * `resolution.owners` を直接読むと、隠れた地物が持ち主になることがあるので、必ずこれを通す。
 */
export function vertexOwnersUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
): ReadonlyMap<VertexId, FeatureId> {
  const filtered = resolveFilteredDisplay(resolution, filter);
  return filtered === null ? resolution.owners : visibleVertexOwners(resolution, filtered);
}

/**
 * 見えている地物の中で持ち主を選び直した表。共有頂点の最初の持ち主が隠れていても、見えている別の
 * 地物が使っていれば掴める。参照するときは {@link vertexOwnersUnderFilter} を通す。
 */
export function visibleVertexOwners(
  resolution: DisplayResolution,
  filtered: FilteredDisplay,
): ReadonlyMap<VertexId, FeatureId> {
  const cached = visibleOwnersCache.get(filtered);
  if (cached !== undefined) return cached;
  const visibleGrabbable = new Set<FeatureId>();
  for (const id of resolution.grabbable) {
    if (filtered.visibleIds.has(id)) visibleGrabbable.add(id);
  }
  const owners = vertexOwners(resolution.features, visibleGrabbable, resolution.vertices);
  visibleOwnersCache.set(filtered, owners);
  return owners;
}

const contextLookups = new WeakMap<DisplayResolution, WeakMap<FilterState, VertexOwnerLookup>>();

/**
 * 頂点選択コンテキストには、最初の持ち主だけでなく、共有頂点を含む全頂点を1件で持つ地物も使う。
 * 表の持ち主が複数に分かれたときだけ、描画・当たり判定と同じ候補から探す。
 */
export function vertexContextLookupUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
): VertexOwnerLookup {
  let lookups = contextLookups.get(resolution);
  if (lookups === undefined) {
    lookups = new WeakMap();
    contextLookups.set(resolution, lookups);
  }
  const cached = lookups.get(filter);
  if (cached !== undefined) return cached;
  const owners = vertexOwnersUnderFilter(resolution, filter);
  const filtered = resolveFilteredDisplay(resolution, filter);
  const uniqueBySelection = new WeakMap<ReadonlySet<VertexId>, FeatureId | null>();
  const lookup: VertexOwnerLookup = {
    ownerOf: id => owners.get(id) ?? null,
    uniqueCommonOwnerOf(ids) {
      const known = uniqueBySelection.get(ids);
      if (known !== undefined) return known;
      let common: FeatureId | null = null;
      if (ids.size > 0) {
        for (const feature of resolution.features) {
          if (!resolution.grabbable.has(feature.id) ||
              (filtered !== null && !filtered.visibleIds.has(feature.id)) ||
              (feature.kind === FEATURE_KIND.Line && !lineFullyResolved(feature.vertexIds, resolution.vertices))) continue;
          const referenced = referencedVertexIds(feature);
          if (referenced.length < ids.size) continue;
          // 輪をまたいで同じ番号が出ても、選択された頂点の数は重ねて数えない。
          const matched = new Set(referenced.filter(id => ids.has(id)));
          if (matched.size !== ids.size) continue;
          if (common !== null) {
            common = null;
            break;
          }
          common = feature.id;
        }
      }
      uniqueBySelection.set(ids, common);
      return common;
    },
  };
  lookups.set(filter, lookup);
  return lookup;
}

const ownersWithOmittedCache = new WeakMap<
  DisplayResolution,
  WeakMap<FilterState, ReadonlyMap<VertexId, FeatureId>>
>();

/**
 * {@link vertexOwnersUnderFilter} に、上位領域が 1 つの面として表示されているために地図に
 * 出ていない末端地物（直轄領を含む）の頂点を足した表。描画と通常の当たり判定には使わず、追加・
 * 穴・飛び地・頂点ドラッグの吸着で使う。表示の深さは見え方の設定なので、頂点を共有できるかどうかを
 * 変えない。
 *
 * 足すのは、その末端地物自身と、代わりに表示されている上位領域の両方が、表示の絞り込みで
 * 隠れていないものだけである。共有頂点の持ち主は、表示されている地物が先に決まる。
 * 表の並びは地物の順で、表示の深さによらない。同じ位置に別々の頂点があって距離も同じときは、
 * 表の後ろの頂点が選ばれるので、並びが違うと吸着先も変わる。
 */
export function vertexOwnersWithOmitted(
  resolution: DisplayResolution,
  filter: FilterState,
): ReadonlyMap<VertexId, FeatureId> {
  let byFilter = ownersWithOmittedCache.get(resolution);
  if (byFilter === undefined) {
    byFilter = new WeakMap();
    ownersWithOmittedCache.set(resolution, byFilter);
  }
  const cached = byFilter.get(filter);
  if (cached !== undefined) return cached;

  const drawnOwners = vertexOwnersUnderFilter(resolution, filter);
  const drawnAreas = new Set(resolution.resolved.shapes.map((shape) => shape.featureId));
  const omitted = new Set<FeatureId>();
  for (const shape of resolution.resolved.shapes) {
    if (shape.verdict !== DISPLAY_VERDICT.Aggregate) continue;
    if (!isFeatureVisibleUnderFilter(resolution, filter, shape.featureId)) continue;
    for (const id of leafDescendantIds(resolution.forest, shape.featureId)) {
      if (!drawnAreas.has(id) && isFeatureVisibleUnderFilter(resolution, filter, id)) omitted.add(id);
    }
  }
  let owners = drawnOwners;
  if (omitted.size > 0) {
    const visibleIds = resolveFilteredDisplay(resolution, filter)?.visibleIds;
    const candidates = new Set([
      ...omitted,
      ...[...resolution.grabbable].filter((id) => visibleIds === undefined || visibleIds.has(id)),
    ]);
    // 後ろの表は持ち主だけを上書きし、並びは変えない。
    owners = new Map([...vertexOwners(resolution.features, candidates, resolution.vertices), ...drawnOwners]);
  }
  byFilter.set(filter, owners);
  return owners;
}

/**
 * 表示条件の下で見えるか。ツールの対象・選択の見直し・一覧が使う。
 *
 * 畳まれて描かれていない末端地物も、自分の種類と深さで判定する。畳まれているだけなら見える
 * 扱いにし、ツールの対象にできる。その歴上点に無い地物は false。
 */
export function isFeatureVisibleUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
): boolean {
  if (isFilterInert(filter)) return true;
  // 描画されている地物は、描画と当たり判定で共有する判定を再利用する。
  const filtered = resolveFilteredDisplay(resolution, filter);
  if (filtered !== null) {
    const drawn = filtered.displayById.get(featureId);
    if (drawn !== undefined) return drawn.visible;
  }
  // 描かれていない地物は、自分の種類と深さで判定する。
  const feature =
    resolution.areaFeaturesById.get(featureId) ??
    resolution.features.find((f) => f.id === featureId);
  if (feature === undefined) return false;
  const needDepth =
    filter.depthThreshold !== null || filter.emphasizedDepth !== null;
  const depth = needDepth ? depthOf(resolution.forest, featureId) : null;
  return resolveFeatureDisplay(
    filter,
    { id: featureId, kind: feature.kind, depth, kindLabel: feature.kindLabel ?? '' },
    true,
  ).visible;
}

/**
 * 隠れている理由（見えていれば `null`）。判定の材料は {@link isFeatureVisibleUnderFilter} と
 * 同じ。
 */
export function hiddenReasonUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
): HiddenReason | null {
  if (isFilterInert(filter)) return null;
  const feature =
    resolution.areaFeaturesById.get(featureId) ??
    resolution.features.find((f) => f.id === featureId);
  if (feature === undefined) return null;
  return reasonForFeature(resolution.forest, filter, feature);
}

/**
 * 複数の地物の理由をまとめて求める。一覧では 1 件ずつ {@link hiddenReasonUnderFilter} を呼ばない
 * （件数の 2 乗の計算になる）。
 */
export function hiddenReasonsUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
  features: readonly Feature[],
): Map<FeatureId, HiddenReason> {
  const out = new Map<FeatureId, HiddenReason>();
  if (isFilterInert(filter)) return out;
  for (const feature of features) {
    const reason = reasonForFeature(resolution.forest, filter, feature);
    if (reason !== null) out.set(feature.id, reason);
  }
  return out;
}

function reasonForFeature(
  forest: Forest,
  filter: FilterState,
  feature: Feature,
): HiddenReason | null {
  const needDepth = filter.depthThreshold !== null || filter.emphasizedDepth !== null;
  const depth = needDepth ? depthOf(forest, feature.id) : null;
  return hiddenReasonOf(filter, {
    id: feature.id,
    kind: feature.kind,
    depth,
    kindLabel: feature.kindLabel ?? '',
  });
}

/**
 * 個別の強調のほか（種類・深さ・個別の指定）で強調されているか。真なら、右クリックの「この地物を
 * 強調」「強調を解除」では状態を変えられないので、項目を無効にする。その時点に存在しない地物は
 * `false`。
 */
export function isEmphasizedByOtherAxisUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
  featureId: FeatureId,
): boolean {
  if (isFilterInert(filter)) return false;
  const feature =
    resolution.areaFeaturesById.get(featureId) ??
    resolution.features.find((f) => f.id === featureId);
  if (feature === undefined) return false;
  // 深さは深さ軸が有効なときだけ参照する（一括処理と同じ早期終了）。
  const needDepth =
    filter.depthThreshold !== null || filter.emphasizedDepth !== null;
  const depth = needDepth ? depthOf(resolution.forest, featureId) : null;
  return isEmphasizedByOtherAxis(filter, {
    id: featureId,
    kind: feature.kind,
    depth,
    kindLabel: feature.kindLabel ?? '',
  });
}

/** キャッシュを捨てる。別のファイルを開いたときに、前の判定を解放する。 */
export function clearFilteredDisplayCache(): void {
  cache.length = 0;
}
