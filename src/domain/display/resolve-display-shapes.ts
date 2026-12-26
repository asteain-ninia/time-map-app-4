// U34 → U08 → U19 の形状解決アダプターである（受け入れ基準5、教訓 5.29 / 5.1 / 5.33）。
//
// このモジュールは工程間の契約の境界を担う。U34 の `buildDisplayDecisions` は地物ごとに判定
// 結果だけを選び、Aggregate の場合は集約形状を描画すべき丸め先の地物を選ぶ。幾何データは含まない。
// そのままでは利用側（U19 / feature-layer）が丸め先の地物を再導出して形状を独自に
// 解決することになり、2 つの判断が食い違う恐れがある。これは教訓 5.29 が禁じる、
// 描画・当たり判定・ラベルの形状と U34 の丸め判定のずれである。
//
// このモジュールでは 1 つの規則でその隙間を埋める。描画可能な Aggregate 判定では、
// `resolveFeatureArea(forest, store, rollUpTargetId)` による U08 の単一の派生形状解決（下位領域の
// 和）を形状とする。描画可能な Real 判定では、その地物自身の解決済み領域を同じ `resolveFeatureArea`
// から得る。これにより末端地物自身の形状と集約地物の和集合を 1 つの取得元で扱う。
// 省略された判定からは何も生成しない（受け入れ基準1: 省略は描画指示に現れない）。
// 戻り値は U19 が塗り・当たり判定・ラベルにそのまま使う `GeoMultiPolygon` であり、
// 「U34 が選んだ丸め先」と「U19 が描く形状」が同一由来で一致する。
//
// ここでは和集合の計算や幾何データの生成を行わない（spec §やらないこと）。
// `resolveFeatureArea` を唯一の形状取得元とし、戻り値の `area` を要素を統合せずそのまま渡すため、
// 飛び地（複数片）を欠落させない（教訓 5.1）。
//
// 純粋関数として動作する（受け入れ基準6）。forest、判定マップ、頂点ストアを読み取って新しいリストを
// 返し、入力を変更しない。

import { FEATURE_KIND, type Feature, type LeafFeature } from '../feature';
import { alignMultiPolygon } from '../geo/seam';
import type { GeoMultiPolygon } from '../geometry/types';
import {
  resolveFeatureArea,
  SHAPE_RESOLUTION_FAILURE,
  type AreaUnionMemo,
  type ShapeResolutionFailure,
} from '../hierarchy/resolve-shape';
import { descendantIds, type Forest } from '../hierarchy/forest';
import type { FeatureId, VertexId } from '../ids';
import { getVertex, type Vertex, type VertexStore } from '../vertex';
import { resolveFeatureWorldArea, wholeWorldOfFrame } from '../world-ring/feature-world-area';
import { oneTurnRings, type WorldArea } from '../world-ring/world-ring';

import {
  DISPLAY_VERDICT,
  type DisplayDecision,
  type DisplayDecisionMap,
} from './depth-focus';

/**
 * 解決済みの 1 件の描画対象である。表示判定と、U19 が使用すべき幾何データを組にして保持する。
 * `geometrySourceId` はどの地物の U08 解決結果から `shape` を得たかを記録する。
 *
 * - Aggregate の場合は、U34 が丸め先として選んだ `rollUpTargetId` である。
 * - Real の場合は、その地物自身（自身の解決済み領域）である。
 *
 * この ID が、描画形状と U34 の丸め判定が同じ取得元に基づくことの唯一の根拠になる（教訓 5.29）。
 * `shape` は `resolveFeatureArea` が返した値を複数片のまま保持する。
 */
export interface ResolvedDisplayShape {
  readonly featureId: FeatureId;
  readonly verdict: typeof DISPLAY_VERDICT.Real | typeof DISPLAY_VERDICT.Aggregate;
  /** `shape` を生成した U08 の解決対象地物（丸め先の地物または自身）。 */
  readonly geometrySourceId: FeatureId;
  /**
   * U08 で解決された単一の幾何データである。すべての片を保持する（教訓 5.1）。
   * 各リングの経度を連続した値に直している（U05 `unwrapRing`）。
   * これにより、日付変更線をまたぐ面情報が誤った約 358° の幅にならず、短い側で描画・当たり
   * 判定される。詳細は `unwrapShape` を参照。これは committed-features.ts の線情報の処理と
   * 動作をそろえるためである。
   */
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面だけにある、本当の土地。このとき `shape` は輪を 1 周分だけ展開したもので、範囲を測るために
   * だけ使う。塗り・輪郭線・点の内外は `world` で決める。
   */
  readonly world?: WorldArea;
  readonly emphasized: boolean;
}

/**
 * U08 での解決に失敗した判定である。頂点の欠落、下位地物の欠落、和集合の拒否が該当する。
 * 例外は投げずデータとして返す（教訓 5.26）。これにより、呼び出し側はその地物をスキップするか
 * 報告するかを判断できる。幾何データを解決できなかった地物は描画対象リストに含めない。
 */
export interface ResolvedDisplayFailure {
  readonly featureId: FeatureId;
  readonly geometrySourceId: FeatureId;
  readonly reason: ShapeResolutionFailure;
}

/** すべての描画可能な判定を解決した結果である（受け入れ基準5）。 */
export interface ResolvedDisplayShapes {
  /** U08 で解決済みの幾何データを持つ描画対象の地物一覧。判定順を保つ。 */
  readonly shapes: readonly ResolvedDisplayShape[];
  /** U08 での解決に失敗した描画対象の地物一覧（`shapes` からは除外される）。 */
  readonly failures: readonly ResolvedDisplayFailure[];
}

/**
 * 判定の根拠となる U08 派生形状を持つ地物 ID を返す。Aggregate では U34 が丸め先に選んだ地物、
 * Real ではその地物自身である。「どの地物の形状を使うか」をこの 1 か所だけで決める。
 * これにより、U19 が U34 の選択結果と異なる取得元を選ぶことを防ぐ（教訓 5.29）。
 */
export function geometrySourceFor(decision: DisplayDecision): FeatureId {
  return decision.verdict === DISPLAY_VERDICT.Aggregate
    ? decision.rollUpTargetId ?? decision.featureId
    : decision.featureId;
}

/**
 * 解決済み領域のすべてのリングの経度を連続した値に直す。
 * U05 の `unwrapRing` を通じて、U04 にある単一の ±360° 周回計算処理に委譲する。
 *
 * 理由: 線情報の処理との日付変更線での整合性を取るためである（HB-14 / FR-07 / 技術方針 R3 単一真実
 * 源）。日付変更線をまたぐ地物は、経度を範囲 [-180, 180) に収めた代表値で保存されている（例: 経度
 * 179 と -179 が隣接する）。U03 の `WorldCoordinate` は連続した経度であり [-180, 180) の外にあり
 * 得るが、連続した値に直されているとは限らない。U08 の `resolveFeatureArea` は日付変更線の処理を
 * 行わず生の頂点座標からリングを解決するため、日付変更線をまたぐリングの経度幅が約 358°
 * になることがある。その結果、描画層の連続した経度の契約（feature-layer と canvas2d-renderer の
 * `primitiveLonSpan`、および当たり判定の `multiPolygonLonSpan`）がその誤った幅をもとに ±360° の
 * 複製を並べてしまう。これにより、ポリゴンが地図全体を遠回りする形で描画・当たり判定される。
 * 線情報では committed-features.ts の `unwrapLonSequence` で同じ問題を防いでいたが、
 * 面情報では未対応だった。描画（committed-features → buildDisplayAreas）と当たり判定（live-hit-test
 * → drawnAreas）の両方が参照するこの 1 か所で変換することで、不均衡を解消し、
 * 描画と当たり判定を完全に一致させる（教訓 5.29）。リング単位の変換により、
 * 各片を統合せず連結したリングごとに連続性を保つ（教訓 5.1）。
 * 上流の和集合計算は変更せず生の代表値のまま扱い、線情報が最終的な頂点列を連続した値に直すのと
 * 同じく、最終的な描画・当たり判定用の幾何データだけを連続した値に直す。
 *
 * ポリゴン単位の位置合わせ（監査の根本原因 A、H4 / M7 / M11 / L11）: リングごとに独立して経度を
 * 連続した値に直すと、各リングが自身の先頭頂点を基準にする。
 * そのため、日付変更線をまたぐ外周リングと、日付変更線の反対側の頂点から始まる穴（または
 * 飛び地）は、幾何的には一致していても約 360° 離れて配置される。
 * これにより、穴が 1 周分ずれた位置に開いて穴透過が崩れ、描画と当たり判定が約 358° の幅から複製を
 * 並べ、ラベルの重心もずれる。そこで、リング間の位置合わせの単一の真実源である
 * {@link alignMultiPolygon} を経由し、各ポリゴン片のすべてのリングを経度が連続した値に
 * 直したうえで、自身の外周リングの周回にそろえる。飛び地は欠落させない（教訓 5.1）。
 * `alignMultiPolygon` は既定で先頭片の外周を基準にするため、ポリゴン片ごとに呼び出す。
 * これにより、離れた飛び地を単一の周回へ強制的にまとめず、それぞれ自然な位置に保つ。
 */
function unwrapShape(shape: GeoMultiPolygon): GeoMultiPolygon {
  // ポリゴン片ごとに独立して位置合わせを行う。各片の外周リングをその片の穴の基準にすることで、
  // 穴は外周と同じ周回に正しく収まり、離れた飛び地は誤って統合されず自身の自然な位置を保つ。
  return shape.map((polygon) => alignMultiPolygon([polygon])[0]!);
}

/** 1 つの形状取得元の、描画と当たり判定に渡す形。 */
type DrawnShape = Pick<ResolvedDisplayShape, 'shape' | 'world'>;

/**
 * 形状取得元を、描画と当たり判定に渡す形へ解決する。
 *
 * 日付変更線をまたぐリングが、範囲 [-180, 180) に収められて約 358° に広がる値にならないよう、経度を連続した値に
 * 直す（{@link unwrapShape}）。飛び地は片落とししない（教訓 5.1）。世界を一周する輪を持つ面は `resolveFeatureArea` が
 * 断るので、そのときだけ {@link resolveFeatureWorldArea} で計算する。それでも求められなければ、断りの理由を返す。
 * 普通の下位領域の和が地図の四角の全部になる集約地物も、世界の全部の面にする（{@link wholeWorldOfFrame}）。
 */
function resolveDrawnShape(
  forest: Forest,
  store: VertexStore,
  geometrySourceId: FeatureId,
  unions: AreaUnionMemo | undefined,
): { readonly drawn: DrawnShape | undefined; readonly failure: ShapeResolutionFailure | undefined } {
  const resolution = resolveFeatureArea(forest, store, geometrySourceId, unions);
  if (resolution.status === 'ok') {
    const whole = forest.byId.get(geometrySourceId)?.kind === FEATURE_KIND.Aggregate ? wholeWorldOfFrame(resolution.area) : undefined;
    return { drawn: whole === undefined ? { shape: unwrapShape(resolution.area) } : { shape: oneTurnRings(whole), world: whole }, failure: undefined };
  }
  const world = resolution.reason.kind === SHAPE_RESOLUTION_FAILURE.WorldCircling
    ? resolveFeatureWorldArea(forest, store, geometrySourceId, unions)
    : undefined;
  return world === undefined
    ? { drawn: undefined, failure: resolution.reason }
    : { drawn: { shape: oneTurnRings(world), world }, failure: undefined };
}

// --- 差分更新の形状解決キャッシュ（bughunt3） -------------------------------
//
// 理由: `resolveDisplayShapes` は表示パイプラインの呼び出しごとに実行され、
// 描画可能な集約地物ごとに U08 の `resolveFeatureArea` へ集約形状を要求する。
// これは、明示的なスタックを使った後順走査で、末端地物から順に全子孫の解決済み領域の和集合を求める
// 処理である。仕様上の規模（5,000 地物、10 階層）のような深く広い階層では、
// この和集合計算が主な負荷になる。共有の表示解決キャッシュ（ui/map/display-resolution-cache.ts）は
// `(root, time, displayControl)` のすべてが参照同一のときだけ再利用する。
// そのため、階層深度のスライダーを 1 目盛り動かして `displayControl` だけが新しいオブジェクトに差し
// 替わると、`forest` と頂点が同一でもキャッシュに当たらず、ポリゴンが 1 つも変わっていなくても
// 末端から和集合の木全体を再計算していた（bughunt3 で発見）。
//
// 対策（spatial/terminals.ts と同じ手法）: パイプライン実行をまたいで 1 つのキャッシュを保持し、
// 解決済み形状を `geometrySourceId` をキーとして格納する。
// U08 の解決に入力される以下のすべてが解決時と参照同一である場合だけ、キャッシュ済みの項目を再
// 利用する。
//
// - 部分木の地物 ID の並び順を含む集合（下位領域の追加、削除、所属変更で和集合の対象が変わるため
//   無効化する）。
// - 対象地物と全子孫の地物オブジェクト（いずれかの末端地物の形状を編集すると新しい
//   オブジェクトになり、参照が変わるため再解決する）。
// - それらの地物が参照するすべての頂点オブジェクト（頂点を移動すると新しいオブジェクトになるため再
//   解決する）。
//
// 地物と頂点は構造共有を伴う不変の値オブジェクトであり、U16 は編集で影響を受けた部分だけを新しい
// オブジェクトに差し替える。そのため、末端地物キャッシュと同じ理由で、部分木全体の
// スナップショットが参照同一であれば解決済み形状が変わっていないことの証明になる。
// 階層深度のスライダーの操作など `forest` と頂点が変わらない更新では、ボトムアップの再計算をすべて
// 省き、O(描画対象数) のハッシュ参照だけで済む。実際に形状や構造が編集された場合は参照が一致せず再
// 解決されるため、古い結果が残ることはない。

/**
 * 1 件のキャッシュ済み形状解決結果である。解決済み `shape` の計算元となった入力を参照同一性で
 * 保持する。`shape` は U19 にそのまま渡せる経度を連続した値に直した `GeoMultiPolygon` である。
 * キャッシュ命中時は生の和集合ではなく最終的な描画用形状を再利用する。
 * 解決できなかった場合は `failure` に失敗理由を保持し、再実行時に同じ失敗計算を繰り
 * 返さないようにする。
 */
interface GeometryCacheEntry {
  /** ID をキーとした、取得元の地物オブジェクトと全子孫の地物オブジェクト。 */
  readonly featureRefs: ReadonlyMap<FeatureId, Feature>;
  /** ID をキーとした、上記の地物が参照するすべての頂点オブジェクト。 */
  readonly vertexRefs: ReadonlyMap<VertexId, Vertex>;
  /** 解決済みの形状。解決に失敗した場合は undefined。 */
  readonly drawn: DrawnShape | undefined;
  /** `drawn` が undefined のときの失敗理由（データとして返す。教訓 5.26）。 */
  readonly failure: ShapeResolutionFailure | undefined;
}

/**
 * {@link resolveDisplayShapes} 用の差分更新キャッシュである。
 * 表示パイプラインの実行をまたいで 1 つのインスタンスを保持し（共有の表示解決キャッシュなど）、
 * 毎回の呼び出しで渡す。取得元の地物、部分木全体の構造、参照する全頂点が前回と参照同一の描画
 * 対象は、日付変更線の経度を連続した値に直した解決済み形状を再利用し、U08 の和集合計算を省略する。
 * このキャッシュは `resolveDisplayShapes` が直接更新するため、無関係なドメイン間で共有しない。
 *
 * キャッシュ全体の高速経路（bughunt3: スナップショットの走査自体がキャッシュされていなかった）:
 * 項目ごとの有効性確認では、参照比較のために `descendantIds` による O(部分木) の深さ優先探索と
 * 頂点の再走査で部分木全体のスナップショットを作り直す。
 * U16 のストアが `displayControl` だけを入れ替え、同じ `forest` と `store`（不変のドメインと
 * 時間から純粋関数で導出）を渡すスライダー移動でも、キャッシュ命中ごとに全集約地物の部分木を O(k·n)
 * で再走査してしまい、和集合の省略効果が大きく失われていた。
 * そこで、項目を解決または検証したときの `forest` と `store` を記録する。
 * 次回も同一の組が渡された場合、その組で検証済みの項目は入力空間が変わっていないとみなせる
 * （`forest` と `store` は不変の地物・頂点の値オブジェクトから純粋に導出されるため）。
 * ただし、その組でまだ検証していない保持済みの項目は、従来どおりスナップショット検証を行う。
 * 古い `forest` や `store` を保持せず、項目の同一性で検証済みかどうかを記録する。
 *
 * 形状を作り直す際も、下位領域を統合する途中の結果のうち変化しない組は `unions` から再利用する
 * （{@link AreaUnionMemo}）。フォレストに無くなった地物の分は、描画のたびに破棄する。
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

/**
 * 保持する形状キャッシュ項目の上限数である。各項目は解決済み形状への参照だけを持つ軽い構造だが、
 * 多数の異なる丸め先を扱う長時間のセッションで Map が無制限に増えるのを防ぐために設けている。
 * 実際のプロジェクトの面情報数より十分大きい値である。
 */
export const GEOMETRY_CACHE_CAPACITY = 4096;

/** 空の {@link DisplayShapeCache} を作成する。 */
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
      // 欠落した頂点は登録しない。有効性確認では同じストアを再検査するため、その頂点が現れない限り
      // 解決不能な状態が維持される。
      if (vertex !== undefined) into.set(vid, vertex);
    }
  }
}

/**
 * `geometrySourceId` の U08 解決が依存する全入力を参照でスナップショット取得する。
 * 対象は、取得元の地物、その全子孫（和集合の対象）、およびそれらが参照する全頂点である。
 * 取得元の地物自体が forest に存在しない場合（古い丸め先）は undefined を返す。
 * 呼び出し側は再解決へ進み、そこで MissingChild の失敗として返す。
 */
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
  // `descendantIds` は循環に対して安全である（教訓 5.28）。
  // 破損や循環を含む部分木でも有限の ID 集合を返し、`resolveFeatureArea` の visited 集合が走査する
  // ノードと完全に一致する。
  for (const id of descendantIds(forest, geometrySourceId)) {
    const f = forest.byId.get(id);
    if (f === undefined) continue;
    featureRefs.set(id, f);
    collectLeafVertexRefs(f, store, vertexRefs);
  }
  return { featureRefs, vertexRefs };
}

/**
 * 現在の `forest` と `store` に対して、キャッシュ項目がまだ有効かどうかを判定する。
 * 部分木の地物オブジェクトと参照頂点オブジェクトのスナップショットがキャッシュと参照同一（要素数が
 * 同じで、各 ID のオブジェクトが同一）である場合だけ有効とする。
 * つまり、そのノードの U08 解決が読み取る値に一切変更がない状態である。
 * 追加、削除、所属変更、形状編集、頂点移動のいずれかがあれば参照が変わり、この検査は偽を返す。
 */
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
 * すべての描画可能な判定の幾何データを、U08 の単一の解決処理で取得する。
 * 省略された判定は除外する（受け入れ基準1）。残りの各判定では、下流の描画・当たり判定・ラベルと同じ
 * `resolveFeatureArea(forest, store, geometrySourceFor(decision))` を使い、
 * 返された `area` を変更せず渡すことで複数片（飛び地）をすべて反映する（教訓 5.1）。
 * 純粋関数であり、新しい配列を作って返し、入力を変更しない。
 *
 * パイプライン実行をまたいで保持する任意の {@link DisplayShapeCache} を渡すと、
 * 形状解決を差分更新できる（bughunt3）。取得元の地物、部分木構造、参照頂点のすべてが前回と参照
 * 同一の描画対象は、解決済み形状を再利用し、和集合計算をすべて省略する。
 * 地物と頂点は構造共有を伴う不変の値オブジェクトであるためキャッシュは正しく動作し、
 * キャッシュなしの場合と完全に一致する出力を返す。
 */
export function resolveDisplayShapes(
  forest: Forest,
  store: VertexStore,
  decisions: DisplayDecisionMap,
  cache?: DisplayShapeCache,
): ResolvedDisplayShapes {
  const shapes: ResolvedDisplayShape[] = [];
  const failures: ResolvedDisplayFailure[] = [];
  // 今回の実行で描画する取得元用の新しい項目マップである。
  // 未使用の項目も後段で保持される場合があるが、新しい入力に対して検証済みとはみなさない。
  // キャッシュのキーは `geometrySourceId` であるため、2 つの判定が同じ丸め先を参照する場合は 1
  // 回だけ解決し、2 つ目は作成直後の項目を再利用する。
  const nextEntries = cache !== undefined ? new Map<FeatureId, GeometryCacheEntry>() : undefined;
  // キャッシュ全体の高速経路（bughunt3）。前回の実行が参照の同じ forest と store に対して解決を
  // 行っていた場合、検証済みの項目では部分木のスナップショット作成を省略できる。
  // 保持されたまま未検証の項目は、引き続き検査する。
  const validated = cache === undefined ? undefined
    : cache.forest === forest && cache.store === store
      ? cache.validated
      : new WeakSet<GeometryCacheEntry>();

  for (const [, decision] of decisions) {
    if (decision.verdict === DISPLAY_VERDICT.Omitted) continue;

    const geometrySourceId = geometrySourceFor(decision);

    if (cache !== undefined && nextEntries !== undefined && validated !== undefined) {
      // 今回の実行ですでに作成した項目（共有の集約先）があればそれを再利用する。
      // なければ前回の実行から引き継いだ有効な項目を再利用し、それもなければ新しく解決する。
      let entry = nextEntries.get(geometrySourceId);
      if (entry === undefined) {
        const prior = cache.entries.get(geometrySourceId);
        if (prior !== undefined && validated.has(prior)) {
          // forest と store が、`prior` を前回検証したときと参照一致しているため、
          // 部分木全体の地物オブジェクトと参照先の頂点は変化していない。
          // 有効性の検査で通常行うスナップショット作成の DFS を省略し、`prior` をそのまま再
          // 利用する。
          entry = prior;
        } else {
          // 項目が存在しないか、この forest と store の組に対して未検査である。
          // 部分木のスナップショットを作成し、既存の項目があれば参照の一致で検証する。
          // 一致しない場合にのみ、新しく解決し直す。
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
    // 今回の実行で使わなかった項目も、{@link GEOMETRY_CACHE_CAPACITY} を上限として保持する。
    // これは実データでの計測に基づく。項目を破棄していた場合、利用者が階層深度のスライダーを上げた
    // 瞬間に、計算負荷の高い集約地物の和集合のキャッシュが失われていた。
    // たとえばデーレ共和国は 63 個の下位領域の和集合であり、計算に約 2.4 秒かかる。
    // 階層深度が 1 以上になると展開された集約地物は Omitted 扱いとなるため、
    // その項目が消えてしまう。元の階層深度に戻したり、その後で時間スライダーを
    // 動かしたりするたびに、和集合全体を再計算することになっていた。
    // なお、未使用の項目を保持しても、検証済みとは見なさない。
    // 保持した項目を使うときは、同じ forest と store の組に対してすでに検査済みであるか、
    // 最初に使用する時点で部分木のスナップショットから再検証する必要がある。
    // 上限を設けることで、マップの要素数が増え続けるのを防ぐ。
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

/**
 * 1 つの形状取得元を新しく解決し、{@link GeometryCacheEntry} にまとめる。
 * 中身はスナップショットと、経度を連続した値に直した形状、または失敗理由である。
 * 形状はキャッシュを使わない経路と同じ {@link resolveDrawnShape} で作る。そのため、キャッシュがヒットした場合の結果は、キャッシュを使わない実行とバイト単位で
 * 一致し、振る舞いは変わらない。
 */
function resolveGeometryEntry(
  forest: Forest,
  store: VertexStore,
  geometrySourceId: FeatureId,
  snapshot: { featureRefs: Map<FeatureId, Feature>; vertexRefs: Map<VertexId, Vertex> } | undefined,
  unions: AreaUnionMemo,
): GeometryCacheEntry {
  // 形状取得元が解決できる場合、スナップショットは必ず存在する。
  // undefined の場合は forest にその取得元が存在せず、resolveFeatureArea が MissingChild の失敗を
  // 返す。その際は空の参照マップとともに記録し、次回の実行で再試行されるようにする。
  const refs = snapshot ?? { featureRefs: new Map(), vertexRefs: new Map() };
  return { ...refs, ...resolveDrawnShape(forest, store, geometrySourceId, unions) };
}
