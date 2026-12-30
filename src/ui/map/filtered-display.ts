// 地図の UI 層で共有する FR-113 の表示絞り込み判定。描画、ライブ当たり判定、
// 検索（描画された集合を経由する）のすべてに同じ 1 回の計算結果を使う（教訓 5.29 単一真実源は単一の
// 計算で担保する、教訓 5.7 部分結線禁止）。
//
// このファイルの目的: FR-113（visibility.ts の `resolveFeatureDisplay`）は地物ごとに単一の表示判定
// `{ visible, opacity, emphasized }` を決める。描画・当たり判定・検索でこの同じ判定を
// 共有することで、「描かれているのに選択や検索ができない」「消したのに掴める」という矛盾を防ぐ。
// 本モジュールはフレームごとにその判定を行う唯一の場所であり、レンダラーと当たり判定が共有している
// {@link DisplayResolution}（display-resolution-cache）とセッションの {@link FilterState} を
// 受け取り、地物ごとの判定マップと可視 ID の集合を返す。
// 両方の利用側がこれを読むため、母集合がずれない。
//
// FR-42 との合成（ユーザー裁定）: 解決結果の描画対象面情報（`resolved.shapes`）は、
// FR-42 の集約結果である（全体の深さ N に応じて階層を畳み込んである）。
// FR-113 はその集合の上に適用される。つまり、深さフィルタ M、種別の切り替え、地物ごとの非表示、
// 不透明度を FR-42 が描画対象として選んだ地物に対して掛ける。
// したがって、FR-42 で集約地物に畳み込まれた末端地物を FR-113 が単独で再表示することはない。
// 集約地物が描画される地物であり、自身の深さを持つ。点情報と線情報には畳み込みが無いため、
// 直接絞り込まれる。
//
// 既定値での負荷ゼロ（性能の鉄則）: 既定の FilterState（全表示・不透明度 1.0・強調なし）は
// 何もしない状態である（{@link isFilterInert}）。絞り込みが無効なときは `null` を返し、
// `resolveFeatureDisplay` も O(n) の導出深さ計算も呼ばない。
// これにより、絞り込みを使っていないフレームには追加の負荷がかからない（722 地物・初回 127ms を
// 悪化させない）。導出深さの計算は深さの軸（しきい値または強調対象）が有効なときだけ実行する。
// それ以外では深さを参照しないため計算しない（教訓 5.30 二重計算回避。
// FR-42 は内部で `derivedDepths` を既に実行しているが、ここでの計算が必要なのは深さの絞り込みが
// 有効なときだけである）。
//
// 純粋性: 解決結果と絞り込み状態を読み、新しいコレクションを返す。引数は一切変更しない。
// 小さな上限付きプロセス内 LRU キャッシュ（同じ `resolution` と `filter` の組であれば同じ
// 値になる）により、1 フレーム内の描画処理と当たり判定で判定を 2 回計算するのを防ぐ。

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { derivedDepths, isDepthUndefined } from '../../domain/hierarchy/depth';
import { DISPLAY_VERDICT } from '../../domain/display';
import { leafDescendantIds, type Forest } from '../../domain/hierarchy/forest';
import type { FeatureId, VertexId } from '../../domain/ids';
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

import { vertexOwners, type DisplayResolution } from './display-resolution-cache';

// 不変の `Forest` 参照をキーにした導出深さ（U08）のキャッシュ。
// `derivedDepths` は O(n) だが、`Forest` は（ルート, 歴上点）の世代に対する純粋関数であり、
// 表示解決キャッシュと共有されるため、同じ参照がフレームや利用側をまたいで再利用される。
// その参照でキャッシュすることで、FR-113 の深さ軸（`computeFilteredDisplay`）と生の末端地物の対象
// 可否判定（`isFeatureVisibleUnderFilter`）が世代ごとに 1 回の計算を共有する（教訓 5.30 二重計算
// 回避）。WeakMap を使うため、`Forest` とともに自動で解放される。
const depthsByForest = new WeakMap<Forest, ReadonlyMap<FeatureId, number>>();

/**
 * `forest` の導出深さマップを返す。`forest` の参照同一性でキャッシュし、共有する（上の注釈を
 * 参照）。
 */
function depthsFor(forest: Forest): ReadonlyMap<FeatureId, number> {
  const cached = depthsByForest.get(forest);
  if (cached !== undefined) return cached;
  const depths = derivedDepths(forest);
  depthsByForest.set(forest, depths);
  return depths;
}

/** FR-113 における地物の深さを返す。導出深さを返し、未定義・循環・不在の場合は `null` を返す。 */
function depthOf(forest: Forest, id: FeatureId): number | null {
  const d = depthsFor(forest).get(id);
  return d === undefined || isDepthUndefined(d) ? null : d;
}

/**
 * 1 フレームの描画候補に対する FR-113 の判定結果。`displayById` はすべての描画候補
 * （`resolved.shapes` の各面情報、すなわち末端地物または集約地物、およびすべての点情報と線情報）を
 * 判定に対応付ける。`visibleIds` はその中で `visible` が真のものの部分集合であり、
 * 当たり判定と検索の母集合となる。
 */
export interface FilteredDisplay {
  /** 地物 ID をキーにした、描画候補ごとの判定（可視性・不透明度・強調）。 */
  readonly displayById: ReadonlyMap<FeatureId, ResolvedFeatureDisplay>;
  /** 可視な地物の ID 集合（描画・当たり判定・検索の母集合）。 */
  readonly visibleIds: ReadonlySet<FeatureId>;
}

/**
 * キャッシュの 1 項目。同一性キーの 2 つと、それらが生成した判定結果（`null` は無効状態）を
 * 保持する。
 */
interface CacheEntry {
  readonly resolution: DisplayResolution;
  readonly filter: FilterState;
  readonly value: FilteredDisplay | null;
}

// `(resolution, filter)` の参照同一性をキーにした小さな上限付き LRU キャッシュ。
// 容量 4 で、1 世代で実際に起こりうる切り替え（描画処理と当たり判定が共有する現在の組、
// およびスライダー操作中の一時的な値や単体テスト）を吸収する。
// どちらのキーもストアやキャッシュにより丸ごと差し替えられ、中身は変更されないため、
// 参照の一致は値の一致を意味する。古い世代が再び参照されることはない。
const CACHE_CAPACITY = 4;
const cache: CacheEntry[] = [];

/**
 * `(resolution, filter)` に対する FR-113 の判定を 1 回だけ計算し、描画処理（committed-features）と
 * ライブ当たり判定で共有する。絞り込みが無効なときは `null` を返す。
 * その場合、呼び出し側は絞り込み無しの高速経路を通るため追加の負荷がかからない。
 * 参照が一致したときはキャッシュ済みの値をそのまま返し、不一致のときは計算して LRU に保存する。
 */
export function resolveFilteredDisplay(
  resolution: DisplayResolution,
  filter: FilterState,
): FilteredDisplay | null {
  for (let i = 0; i < cache.length; i += 1) {
    const entry = cache[i]!;
    if (entry.resolution === resolution && entry.filter === filter) {
      // 最も最近使われた位置へ移す。描画と当たり判定の両方が現在の組を参照するため。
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

/**
 * `filter` の下で `resolution` の全描画候補に対する FR-113 の判定を評価する。
 * {@link resolveFilteredDisplay} がキャッシュする計算そのものである。
 * 絞り込みが無効なときは `null` を返し、地物ごとの判定を行わずに終了する。
 * 導出深さの計算は深さの軸が有効なときだけ実行する（モジュール冒頭の注釈を参照）。
 * キャッシュを通さない結果が必要なテスト向けに公開している。
 */
export function computeFilteredDisplay(
  resolution: DisplayResolution,
  filter: FilterState,
): FilteredDisplay | null {
  if (isFilterInert(filter)) return null;

  const { features, areaFeaturesById, forest, resolved } = resolution;

  // 導出深さ（U08）は FR-42 が既に使っているのと同じ単一の算出結果である。
  // 深さの軸が有効なときだけここで計算する。深さが無効な絞り込みは `meta.depth` を参照しないため
  // （`visibility.passesDepth` と `isEmphasized` はしきい値が null のとき早期終了する）、
  // 不要な O(n) の計算を避ける（教訓 5.30 過剰計算の戒め）。
  // `forest` をキーにした共有キャッシュを使う。
  const needDepth =
    filter.depthThreshold !== null || filter.emphasizedDepth !== null;
  const areaDepth = (id: FeatureId): number | null =>
    needDepth ? depthOf(forest, id) : null;

  const displayById = new Map<FeatureId, ResolvedFeatureDisplay>();
  const visibleIds = new Set<FeatureId>();

  // 面情報: FR-42 で集約された後の描画形状（末端地物または集約地物）を扱う。
  // 種別軸はどちらも面情報（`kindAxisOf(leaf|aggregate)=area`）であり、深さは描画される地物自身の
  // 導出深さである。描画形状はすべて `featuresAt` に由来するため、`presentAtTime` は真である。
  for (const shape of resolved.shapes) {
    const source = areaFeaturesById.get(shape.featureId);
    // 解決済みの形状には常に対応する元の面情報が存在する。
    // 欠落時にフレームが落ちないよう、防御的に `Leaf`（同じ面情報の軸）へフォールバックする
    // （教訓 5.18）。
    const kind = source !== undefined ? source.kind : FEATURE_KIND.Leaf;
    const meta: FeatureDisplayMeta = {
      id: shape.featureId,
      kind,
      depth: areaDepth(shape.featureId),
      // 増分 4: 種別（FR-40 のラベル）ごとの 3 つの切り替えが見る軸。未設定の場合は空文字にする。
      kindLabel: source?.kindLabel ?? '',
    };
    const verdict = resolveFeatureDisplay(filter, meta, true);
    displayById.set(shape.featureId, verdict);
    if (verdict.visible) visibleIds.add(shape.featureId);
  }

  // 点情報と線情報: 階層の集約は無く、面情報ではないため深さ軸は対象外となり、直接描画される。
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
 * 絞り込みを考慮した、掴める頂点の持ち主の対応表を返す（B42）。絞り込みが無効なら
 * `resolution.owners`（最初の持ち主）を返し、有効なら {@link visibleVertexOwners}（見えている地物の
 * 中で選び直した持ち主）を返す。当たり判定・候補・範囲選択・選択の見直し・プロパティ欄と右クリックの
 * 分類は、すべてこの関数から持ち主を取得する（§5.44）。古い表を直接参照する箇所を残すと、表示年を
 * 変更したときに持ち主が非表示の地物に書き換わってしまう。
 */
export function vertexOwnersUnderFilter(
  resolution: DisplayResolution,
  filter: FilterState,
): ReadonlyMap<VertexId, FeatureId> {
  const filtered = resolveFilteredDisplay(resolution, filter);
  return filtered === null ? resolution.owners : visibleVertexOwners(resolution, filtered);
}

/**
 * 掴める頂点の持ち主を見えている地物の中で選び直した表（`docs/実装済み.md` の B42）。
 *
 * `resolution.owners` は絞り込みを知らず、共有頂点の最初の持ち主しか保持しない。
 * その持ち主が隠れていても、見えている別の地物が同じ頂点を参照していれば、その頂点は描画されていて
 * 掴める。持ち主の選び方は `owners` と同じ `vertexOwners` を使い、母集合だけを「掴める ∩
 * 見えている」にする。非表示の地物しか参照していない頂点はこの表に含まれない。
 * 絞り込みの判定ごとに 1 回だけ作成する。参照するときは {@link vertexOwnersUnderFilter} を通す。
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

const ownersWithOmittedCache = new WeakMap<
  DisplayResolution,
  WeakMap<FilterState, ReadonlyMap<VertexId, FeatureId>>
>();

/**
 * {@link vertexOwnersUnderFilter} に、上位領域が 1 つの面として表示されているために地図に出ていない
 * 末端地物（直轄領を含む）の頂点を足した表（B678）。描画と当たり判定には使わず、追加ツールと穴・飛び地ツールの
 * 吸着だけが使う。表示の深さは見え方の設定なので、頂点を共有できるかどうかを変えない。
 *
 * 足すのは、その末端地物自身と、代わりに表示されている上位領域の両方が、表示の絞り込みで隠れていないもの
 * だけである。共有頂点の持ち主は、表示されている地物が先に決まる。表の並びは地物の順で、表示の深さによらない。
 * 同じ位置に別々の頂点があって距離も同じときは、表の後ろの頂点が選ばれるので、並びが違うと吸着先も変わる。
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
 * `featureId` が FR-113 の下で可視かどうかを返す。地物を取得または保持するすべての周辺処理
 * （ツールの対象取得 F1、選択の修復 F2、サイドバーの一覧 F3）はこの単一の判定に従う。
 * これにより、「非表示の地物は描画・当たり判定・検索・一覧・ツール取得・選択のすべてから一貫して
 * 消える」ことを保証する（Codex 整合性ギャップ、教訓 5.29 単一解決）。
 *
 * FR-42 の集約とは独立して、生の地物に対して FR-113 を適用する。
 *
 * - 描画されている地物（点情報、線情報、描画対象の面情報）は、レンダラーや当たり判定が読むのと同じ
 *   {@link resolveFilteredDisplay} の判定を再利用し、結果がずれないようにする。
 * - 描画母集合に入っていない地物（FR-42 の集約で省略された末端地物）は、同じ
 *   `resolveFeatureDisplay` で自身の種別と導出深さを判定する。
 *   これにより、種別オフ・個別非表示・深さフィルタでは隠れる一方、集約されただけで FR-113 では
 *   隠れていない末端地物はツールから対象にできる（生の末端地物の意味を保つ。
 *   N=0 で集約地物内の下位領域を分割・穴と飛び地・穴あけの各ツールで扱えるようにする。HB3-16）。
 *
 * 絞り込みが無効なときは常に可視（追加負荷ゼロ）。現在の世代に存在しない地物は非可視とする
 * （教訓 5.18 明示的空）。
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
  // 描画されていない地物（集約で省略された末端地物）は、生の地物に対して FR-113 を評価する。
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
 * その地物が隠れている理由を返す。見えている場合は `null`。増分 4 の手直し B1 / E1。
 *
 * 一覧は行を消さずに禁止アイコンを出すため、どの軸で隠れているかを特定する必要がある。
 * 判定は {@link isFeatureVisibleUnderFilter} とまったく同じ材料（生の地物の種別・種別ラベル・導出
 * 深さ）を使うため、「隠れているのに理由が無い」状態は起きない（教訓 5.29 単一解決）。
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
 * 複数の地物に対して同じ判定をまとめて行う（一覧が 5,000 行を組むときの用途）。
 *
 * 1 件ずつ {@link hiddenReasonUnderFilter} を呼んではいけない。
 * あちらは描画されていない地物を探すために `features.find` を実行するため、
 * 全件に掛けると件数の 2 乗の計算量になる（5,000 件で 2,500 万回の比較）。
 * この関数は呼び出し側が既に持っている地物の配列をそのまま受け取り、1 回の走査で終える。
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
 * `featureId` が地物ごとの `emphasizedIds` 集合以外の経路（種別軸・深さ軸・地物ごとの上書き
 * フラグ）で強調されているかどうかを返す。右クリックの「この地物を強調」「強調を解除」は
 * `emphasizedIds` しか書き換えないため、この条件が真のときは状態を変えられない。
 *
 * コンテキストメニュー（App → `AxisEmphasisLookup` → U36 compose）はこの値が真のとき項目を無効
 * 化して表示し、変化が起きないのに変更できそうに見せるのを防ぐ（表示と実際の動作を一致させる。
 * 教訓 5.6）。規則自体は discovery 層の単一の {@link isEmphasizedByOtherAxis} であり、
 * この関数は描画処理と同じ地物ごとの情報（種別と導出深さ）を渡すだけである（教訓 5.29 単一解決）。
 * 描画されている地物にも FR-42 の集約で省略された生の末端地物にも適用でき、
 * {@link isFeatureVisibleUnderFilter} と対称になっている。
 * 現在の世代に存在しない地物は `false` を返す。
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

/**
 * キャッシュ済みの判定集合をすべて破棄する。キャッシュは入力の参照同一性をキーにするため、
 * ストアが新しい参照を保持している間は古い項目が使われることはない。
 * 別の書類を開いたときに旧書類の判定を解放する（B792）。テストの分離にも使う（キャッシュ無しの再計算を検証するテストが初期状態から
 * 始めるため）。
 */
export function clearFilteredDisplayCache(): void {
  cache.length = 0;
}
