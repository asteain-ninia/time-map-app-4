// U10 のアダプタ。評価済みのフォレストの状態を、排他判定処理が受け取る `TerminalShape` の配列へ
// 変換する。U08（末端地物と集約地物の区別および形状解決）と、U10 の純粋な検出処理の境界にあたる
// （仕様 §依存 / §層境界、教訓 5.33）。
//
// 排他判定における末端地物とは、自身の形状を持ち下位領域を持たない地物、つまり子のない
// `Leaf` 種別の地物である。子を持つ集約地物は対象から完全に除外する（FR-27 / 教訓 5.25）。
// 配列に追加しないため、重なりの組に現れることはない。点情報と線情報も面積を持たず排他判定の対象
// 外である（FR-29）。`resolveFeatureArea` がこれらに空の領域を返すため、`extractTerminalShapes` で
// 省かれる。
//
// 純粋関数であり、フォレストと頂点ストアを読み取って新しい配列を返すだけで、何も変更しない。

import type { Feature, LeafFeature } from '../feature';
import { FEATURE_KIND } from '../feature';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import type { FeatureId, VertexId } from '../ids';
import type { GeoMultiPolygon } from '../geometry/types';
import { directChildIds, type Forest } from '../hierarchy/forest';
import { resolveFeatureArea } from '../hierarchy/resolve-shape';
import { isMultiPolygonEmpty } from '../geometry/types';
import type { TerminalShape } from './overlap';

/** 全件の検査でも組を指定する検査でも、同じ規則で末端地物かどうかを判定する。 */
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
 * 評価済みのフォレストから、排他判定の対象となる末端地物の形状を抽出する。
 *
 * 子を持たないすべての地物（結果状態の規則における末端地物、教訓 5.6）について、
 * U08 で自身の領域を求める。子を持つ地物は集約地物なので省く（FR-27）。
 * 求めた領域が空の末端地物（点情報、線情報、形状なし、または解決失敗）は排他判定の形状を持たず、
 * 何とも重なり得ないため省く。
 *
 * 頂点の欠落や和集合の拒否などで形状解決に失敗した場合は、例外を投げずに省く。
 * 排他判定は重なり合う末端地物を調べる処理であり、解決できない末端地物には判定できる
 * 領域がないためである。解決失敗を呼び出し側に報告する必要がある場合は、単一責務の原則に従い、
 * U08 の検証を別途実行する。
 *
 * 高頻度経路に関する注意（bughunt3）: 整合性チェックの統括処理は、編集確定のたびにこの配列を
 * 作り直す。仕様が想定する 5,000 個の末端地物の規模では、1 回の編集が触れるのは 1〜2 個の
 * 地物だけでも、毎回最初から実行すると 5,000 件のリング→頂点解決が走る。
 * {@link TerminalShapeCache}（{@link createTerminalShapeCache} を参照）を渡すと差分実行になる。
 * 変更のない末端地物は前回の解決済み形状を再利用し、O(R×V) の解決を省ける。
 * 地物と頂点は構造共有を伴う不変の値オブジェクトであり、編集は変更対象だけに新しいオブジェクトを
 * 作る。そのため、地物オブジェクトと参照先の全頂点オブジェクトがキャッシュ時点と同一参照であれば
 * 変更されていないことが保証され、キャッシュを使っても結果は正しい。
 */
export function extractTerminalShapes(
  forest: Forest,
  store: VertexStore,
  cache?: TerminalShapeCache,
): TerminalShape[] {
  return extract(forest, store, cache);
}

/**
 * {@link extractTerminalShapes} の結果を、頂点の表を全部組まずに作る。
 * `cache` は直前に別の断面で使ったキャッシュをそのまま渡す。
 *
 * `otherVertices` は、その断面から今の断面までに、参照する頂点の内容が変わった可能性がある地物の
 * 集合である（`hierarchy/existence.ts` の `featuresWithOtherVertices`）。
 * 地物オブジェクトがキャッシュと同一で `otherVertices` に含まれていなければ、
 * 頂点を引き直して確認せずにキャッシュの形状をそのまま使う。
 * 残りの末端地物だけを `storeFor` に渡し、その頂点が入った表で再確認する。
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

    // キャッシュの高速経路。変更のない末端地物（地物オブジェクトと、参照するすべての頂点 ID の頂点
    // オブジェクトが同一）は前回の解決済み形状を再利用し、リングから頂点への解決と和集合の計算を
    // 省く。
    if (cache !== undefined && nextEntries !== undefined) {
      const prior = cache.entries.get(id);
      if (prior !== undefined && (untouched?.(id, feature) === true || cacheEntryStillValid(prior, feature, store))) {
        nextEntries.set(id, prior);
        if (prior.shape !== undefined) out.push({ id, shape: prior.shape });
        continue;
      }
    }

    const shape = resolveTerminalGeometry(forest, store, id);
    if (cache !== undefined && nextEntries !== undefined) {
      // 次回の実行で参照同一性によって未変更の末端地物を判定できるよう、今回の解決結果を
      // 入力とともに記録する。解決不能または空で形状を持たない末端地物でも `shape` を `undefined`
      // として記録し、再実行時に再解決せず省けるようにする。
      const refs = referencedVertexSnapshot(feature, store);
      nextEntries.set(id, { feature, vertexRefs: refs, shape });
      if (shape !== undefined) out.push({ id, shape });
      continue;
    }

    if (shape !== undefined) out.push({ id, shape });
  }
  if (cache !== undefined && nextEntries !== undefined) {
    // 作り直したエントリのマップに入れ替える。フォレストから消えた末端地物は古い形状を残さず取り
    // 除き、残った末端地物は再利用または新規作成したエントリを保持する。
    cache.entries = nextEntries;
  }
  return out;
}

// --- 差分キャッシュ (bughunt3) ----------------------------------------------

/**
 * 1 つの末端地物に対する解決結果のキャッシュ。解決時の地物オブジェクトそのものと、
 * その形状が参照した頂点オブジェクトそのものを保持する。
 * 不変性と構造共有により、両方の参照同一性が成り立てば解決結果がまだ有効であることを保証できる。
 * 点情報、線情報、解決不能、または空のため排他判定の形状を持たない場合は `shape` を `undefined`
 * にし、再実行時に再解決せず省けるようにする。
 */
interface CacheEntry {
  readonly feature: Feature;
  readonly vertexRefs: ReadonlyMap<VertexId, Vertex>;
  readonly shape: GeoMultiPolygon | undefined;
}

/**
 * {@link extractTerminalShapes} 用の差分キャッシュ。整合性チェックのバインディングなどで 1 つの
 * インスタンスを編集確定をまたいで保持し、呼び出しごとに渡す。
 * 地物オブジェクトまたは参照先の頂点オブジェクトが変わった末端地物だけが再解決され、
 * 残りは前回の形状を再利用する。ライフサイクルは `extractTerminalShapes` が管理し、
 * その場で中身を更新するため、無関係なフォレスト間で共有してはならない。
 */
export interface TerminalShapeCache {
  entries: Map<FeatureId, CacheEntry>;
}

export function createTerminalShapeCache(): TerminalShapeCache {
  return { entries: new Map() };
}

/**
 * 末端地物の形状が参照する頂点オブジェクトを、解決時点で ID ごとに記録したもの。
 * 点情報・線情報・子のない集約地物は、末端として扱われても形状を通じて頂点を参照しないため、
 * 空のマップとなり、有効性の判定は地物オブジェクトの同一性だけで決まる。
 */
function referencedVertexSnapshot(feature: Feature, store: VertexStore): ReadonlyMap<VertexId, Vertex> {
  const refs = new Map<VertexId, Vertex>();
  if (feature.kind !== FEATURE_KIND.Leaf) return refs;
  for (const ring of (feature as LeafFeature).shape.rings) {
    for (const vid of ring.vertexIds) {
      const vertex = getVertex(store, vid);
      // 欠落している頂点はマップに入れずに不在として記録する。
      // 後の有効性確認も同じストアを調べるため、参照先の頂点が新しく現れるという実際の入力
      // 変化がない限り、解決不能な末端地物は解決不能のまま維持される。
      if (vertex !== undefined) refs.set(vid, vertex);
    }
  }
  return refs;
}

/**
 * 現在の入力に対してキャッシュエントリがまだ有効か判定する。
 * 地物が同一オブジェクトであり、かつ形状が参照するすべての頂点 ID が同一の頂点オブジェクトへ
 * 解決される（追加も削除もない）場合に限り有効とする。参照が 1 つでも変わっていれば編集がこの末端
 * 地物の形状に触れたことになるため、再解決が必要である。
 */
function cacheEntryStillValid(entry: CacheEntry, feature: Feature, store: VertexStore): boolean {
  if (entry.feature !== feature) return false;
  if (feature.kind !== FEATURE_KIND.Leaf) return true; // 確認する形状頂点がない。
  // 形状の各頂点 ID を現在のストアで引き直す。ID の集合は同一の地物オブジェクトによって
  // 固定されているため、各 ID に対応する頂点オブジェクトがキャッシュと一致するかだけを
  // 確認すればよい。移動した頂点は新しいオブジェクトになり、削除された頂点は `undefined`
  // になるため、どちらもこの検査に落ちて再解決される。
  for (const ring of (feature as LeafFeature).shape.rings) {
    for (const vid of ring.vertexIds) {
      if (getVertex(store, vid) !== entry.vertexRefs.get(vid)) return false;
    }
  }
  return true;
}
