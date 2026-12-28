// UI 層（map）における共有頂点の共通導出処理。特定の歴上点の地物集合をドメインの
// `SharedVertexState` への入力と、共有頂点 ID の集合へ変換する唯一の場所である（FR-30 / FR-33）。
//
// このファイルを置いた理由（単一真実源、教訓 5.29 / 5.30）: 2 つ以上の異なる形状参照から
// 参照されている頂点を共有頂点とする。2 つの地物から参照される場合と、1 つの末端地物の 2 つの
// リングから参照される場合が該当する。共有状態は保存せず常に導出する（domain shared-vertex §4.1）。
// そのため、各利用箇所は同じ解決済み地物集合と頂点ストアからドメインの `SharedVertexState` を
// 構築し、その単一の逆引きインデックスから共有頂点 ID を読み取る必要がある。
// この導出処理は以前 `active-feature-handles` 内に閉じ込められていた（FR-30 のマーカー描画経路）。
// FR-96（右クリック「共有解除」の出し分け）と FR-33（共有解除の本体処理）も完全に同じ集合を
// 必要とするため、ここへ切り出して双方からインポートする。
// これにより、コンテキストメニューで「共有解除」を表示する頂点と、マーカーで区別して描画し連動
// 移動の対象にする頂点が一致し、食い違いを防げる（教訓 5.29、二重実装禁止）。
//
// 階層深度への非依存性（FR-33 の出し分け基準）: この集合は `resolution.features`、
// すなわち `featuresAt(root, time)`（display-resolution-cache.ts）から構築する。
// これは `time` で有効な全地物の元の集合であり、displayControl や階層深度で絞り込まれていない。
// 階層深度の影響を受けるのは `resolved`、`grabbable`、`owners` のみである。
// したがって共有判定は階層深度に依存しない。操作可能な地物と、階層深度によって折りたたまれた隣接
// 領域との間で共有されている頂点も、共有頂点として扱われる。
// 呼び出し側は対象を `grabbable` に絞ってはいけない。絞ると、階層深度で非表示になっている隣接
// 領域との実際の共有が隠れてしまい、不具合の再発につながる。
//
// 純粋性: 毎回新しい値を構築し、入力を変更しない。結果の集合は解決結果バンドルの同一性をキーとして
// WeakMap にキャッシュされる。そのため、頂点座標のみが移動するドラッグ中のフレームでは、
// 同じ導出結果が再利用される。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import type { VertexId } from '../../domain/ids';
import { RING_KIND } from '../../domain/ring';
import {
  buildReverseIndex,
  createSharedVertexState,
  type ContainerEntry,
} from '../../domain/shared-vertex';
import type { VertexStore } from '../../domain/vertex';

import type { DisplayResolution } from './display-resolution-cache';

/**
 * `features` に含まれるすべてのリングと線情報の経路コンテナを、ドメインの `ContainerEntry`
 * 配列として返す。これは `SharedVertexState` の入力になる。
 * ShapeContainer になるのは末端地物のリング（領土・穴・飛び地）と線情報の経路だけであり、
 * 点情報と集約地物は含めない。点情報は単一の頂点を参照するが、ドメインモデル上は ShapeContainer を
 * 持たない。そのため、点情報の頂点が共有扱いになるのは、リングや線情報からも参照されている場合に
 * 限られる。これはドメインにおける共有の定義と一致する。
 */
export function containersOf(features: readonly Feature[]): ContainerEntry[] {
  const entries: ContainerEntry[] = [];
  for (const f of features) {
    if (f.kind === FEATURE_KIND.Line) {
      entries.push({ container: { kind: 'line', featureId: f.id }, vertexIds: f.vertexIds });
    } else if (f.kind === FEATURE_KIND.Leaf) {
      for (const ring of f.shape.rings) {
        if (ring.kind !== RING_KIND.Territory && ring.kind !== RING_KIND.Hole) continue;
        entries.push({
          container: { kind: 'ring', featureId: f.id, ringId: ring.id },
          vertexIds: ring.vertexIds,
        });
      }
    }
  }
  return entries;
}

// フレーム単位のキャッシュ（display-resolution-cache を参照）。共有頂点 ID の集合は、解決結果の
// オブジェクトが同じであれば常に同じになる。ドラッグ中は頂点座標のみが移動し、地物やコンテナの
// 構成は変わらない。そのため `resolveDisplayFor` の世代ごとに 1 回だけ計算し、同じ世代のフレーム
// 間で再利用する。解決結果のオブジェクトをキーとする WeakMap に保持するため、破棄された世代は
// ガベージコレクションで回収される。
const sharedIdCache = new WeakMap<DisplayResolution, ReadonlySet<VertexId>>();

/**
 * `resolution` の全地物から導出した共有頂点 ID の集合を返す（FR-30 / FR-33）。
 * 結果はバンドルの同一性をキーとしてキャッシュされる。単一の共有導出処理であるドメイン
 * `SharedVertexState` の逆引きインデックスから構築するため、頂点は 2 つ以上の異なる形状参照から
 * 参照されている場合のみ共有扱いになる。階層深度に依存しない元の集合を使うため、
 * grabbable の部分集合ではなく、`resolution.features`（その歴上点の全地物集合）を参照する。
 * 詳細はモジュール冒頭の注釈を参照。
 */
export function sharedVertexIdsFor(resolution: DisplayResolution): ReadonlySet<VertexId> {
  const cached = sharedIdCache.get(resolution);
  if (cached !== undefined) return cached;
  const shared = sharedVertexIdsOf(resolution.vertices, resolution.features);
  sharedIdCache.set(resolution, shared);
  return shared;
}

/**
 * 明示的に渡された `(vertices, features)` の組から共有頂点 ID の集合を導出する。
 * キャッシュを行わない点を除き、{@link sharedVertexIdsFor} と同じ計算である。
 * 元の歴上点ごとの地物集合と頂点ストアを直接保持する利用箇所のために公開している。
 * たとえば FR-33 の共有解除の起動処理は同じ入力から `SharedVertexState` を構築するため、
 * どの頂点を共有とみなすかがコンテキストメニューの出し分けと構造的に一致する。
 */
export function sharedVertexIdsOf(
  vertices: VertexStore,
  features: readonly Feature[],
): ReadonlySet<VertexId> {
  const state = createSharedVertexState(vertices, containersOf(features));
  const index = buildReverseIndex(state);
  const shared = new Set<VertexId>();
  for (const [vid, refs] of index) {
    if (refs.length >= 2) shared.add(vid);
  }
  return shared;
}
