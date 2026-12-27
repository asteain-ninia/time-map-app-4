// UI 層（map）: 描画処理とリアルタイムの当たり判定で共有する表示解決キャッシュ（教訓 5.29 の単一
// 真実源、bughunt2 の性能改善）。
//
// このファイルが存在する理由: `committed-features.buildCommittedFeatures`（レンダラーの
// フレームごとの描画入力）と、`live-hit-test.liveHitTestAt` / `drawnAreaAt`（ポインター
// 押下ごとおよび分割ツールのクリックごと）は、どちらも同じ表示領域集合を最初から解決している。
//
// `featuresAt(root, time) + verticesAt(root, time)` → 面情報の絞り込み →
// `buildForest(areaFeatures)` → `resolveDisplayControl(forest, store, displayControl)`
//
// これは U34 の階層・表示パイプライン全体にあたる。共有キャッシュが無いと、
// 描画（`committed-features`）直後のポインター押下（`live-hit-test`）で同じ解決処理を 2 回目として
// 最初から実行し、分割ツールのクリックでは 3 回目を独立に実行してしまう。
// 入力がバイト単位で同一であっても同様である。階層が大きいと、押下から選択までの経路（同期的な再
// 描画を先に実行する）に不要な遅延が生じる。
//
// 「描画と同じ単一真実源」（教訓 5.29）は 1 回の計算にまとめ、操作ごとに 2 回や 3 回と再
// 計算しない。このモジュールは、3 つの不変な入力 `(root, time, displayControl)` の参照の同一性を
// キーとして、解決済みの結果をキャッシュする。これらの入力は U16 ストアで丸ごと差し替えられ、
// その場で書き換えられないため、参照の一致は値の一致と等しい。
// これにより描画と当たり判定が同じ解決済み配列を共有し、パイプラインは利用者や呼び出し
// 側ごとではなく `(domain, time, displayControl)` の世代ごとに 1 回だけ実行される。
//
// 正しさと振る舞いの不変性: 返される結果は従来の各呼び出しが計算していたものと完全に同じである
// （`featuresAt` / `verticesAt` / `buildForest` / `resolveDisplayControl` の出力と順序が同じ）。
// 見た目への変換（`selectedId` にも依存するスタイル・ラベル・選択状態）は `committed-features` に
// 残し、選択に依存しない共通の解決部分だけをキャッシュする。
// キャッシュが外れた場合は同じ計算を再実行するため、新しい `displayControl` オブジェクトを渡す
// 呼び出し側（例: `live-hit-test` のデフォルトの代わりの値や単体テスト）でも制御に応じた結果を再
// 計算する。
//
// 純粋性: キャッシュする結果は純粋な補助関数で組み立て、入力を書き換えない。
// モジュールはプロセス内で小さな上限付きキャッシュを保持するが、これは純粋関数のキャッシュ（同じ
// キーなら同じ値）であり、第 2 の真実源ではない。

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

/**
 * 描画処理と当たり判定で共有する、フレームごとの解決済み結果。
 * 各フィールドはキャッシュ導入前に両呼び出し側が個別に導出していたものと同じであり、
 * ここで 1 回だけ計算して再利用する。
 */
export interface DisplayResolution {
  /**
   * `time` 時点で有効なすべての地物（U09）。両方の経路が使っていたのと同じ `featuresAt` の
   * 結果である。
   */
  readonly features: readonly Feature[];
  /**
   * `features` から抽出した面情報（末端地物と集約地物）。
   * `buildForest` の入力として使われたリストそのものである。
   * 描画経路の表示変換（`committed-features` の `buildAreas`）が世代ごとに同じ O(n) の
   * 走査をもう一度行わずに済むよう公開している（bughunt3）。
   */
  readonly areaFeatures: readonly Feature[];
  /**
   * `areaFeatures` を `FeatureId` で索引付けしたマップ。描画経路の ID 引きによる表示変換で使う
   * （`committed-features` の `buildAreas` が各解決済み形状の `featureId` から元の地物のスタイルと
   * ラベルを引く）。このマップは選択状態に依存せず、不変な順序付き地物配列だけで決まる。
   * ここで 1 回だけ作って再利用すれば、選択の切り替え時（選択状態をキーに含む出力キャッシュが外れて
   * 表示変換が再実行されるとき）に、全面情報分の O(n) マップを毎回作り直さずに済む（bughunt3）。
   * 地物配列ごとに 1 回だけ構築し、描画経路と読み取り専用で共有する。
   */
  readonly areaFeaturesById: ReadonlyMap<FeatureId, Feature>;
  /**
   * `time` 時点で有効な頂点ストア（U09）。両方の経路が使っていたのと同じ `verticesAt` の
   * 結果である。
   */
  readonly vertices: VertexStore;
  /** 面情報（末端地物と集約地物）から構築したフォレスト。`buildForest` の結果である。 */
  readonly forest: Forest;
  /** `displayControl` に対して U34/U08 で解決した表示形状（判定とジオメトリ）。 */
  readonly resolved: ResolvedDisplayShapes;
  /**
   * このフレームで自身の掴める頂点を公開する地物 ID の集合。
   * 自身の実形状で描画される面情報（判定が Real）と、すべての点情報・線情報（常に直接描画される）が
   * 含まれる。集約表示される面情報（判定が Aggregate）は派生したジオメトリを描くため自身の掴める
   * 頂点を持たず、省略された末端地物はそもそも描画されないため、どちらもこの集合に含まれない（Codex
   * #2: 非表示頂点は拾わない）。
   *
   * 選択状態に依存せず、`(root, time, displayControl)` だけで決まる。
   * 解決世代ごとに 1 回だけ構築し、リアルタイムの当たり判定がポインターイベントごとに作り
   * 直さないようにする（bughunt3、{@link owners} を参照）。
   */
  readonly grabbable: ReadonlySet<FeatureId>;
  /**
   * 掴めるすべての頂点の所有地物マップ（`point.vertexId` / `line.vertexIds` / 末端地物リングの
   * `vertexIds`）。対象は {@link grabbable} に含まれる地物に限定され、共有頂点では最初に見つかった
   * 所有地物が優先される。リアルタイムの当たり判定の頂点近接判定が走査するのは、
   * このマップそのものである。表示の絞り込みは考慮しないため、絞り込みが有効なときは
   * `filtered-display.ts` の `visibleVertexOwners` で所有地物を選び直す（`docs/実装済み.md` の B42）。
   *
   * ここに置く理由（bughunt3、ポインターイベントごとの O(n·v) マップ再構築）: このマップは
   * `(features, grabbable, vertices)` の純粋関数であり、これら 3 つも
   * `(root, time, displayControl)` の純粋関数である。`liveHitTestAt` 内で構築していたときは、
   * ポインターイベントごとに最初から作り直していた（末端地物 5000 件 × 100 頂点なら、
   * 近接判定の前に 500,000 回のマップ挿入が発生していた）。
   * 描画と当たり判定がすでに共有している同じキャッシュで世代ごとに 1 回だけ計算すれば、
   * 変更のない状態でのポインター移動はキャッシュヒットとなり、再挿入は 0 回になる（教訓 5.29 の単一
   * 真実源、単一の計算）。
   */
  readonly owners: ReadonlyMap<VertexId, FeatureId>;
}

/**
 * キャッシュの 1 エントリ。参照比較に使う 3 つのキーと、それらから生成した解決済み結果を保持する。
 */
interface CacheEntry {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly control: DisplayControlInput;
  readonly value: DisplayResolution;
}

// 上限付きの小さな LRU キャッシュ。サイズ 2 あれば、現実的な交互アクセスを、キャッシュを上限なく
// 大きくせずに収められる。具体的には、ストアの現在の `(root, time, displayControl)` 世代を
// レンダラーと当たり判定で共有しつつ、ときおり一時的なデフォルト制御（当たり判定の代わりの値や単体
// テスト）が挟まる場合である。ストアは参照を新しいものに差し替えるだけで古い世代は
// 再参照されないため、これより大きいキャッシュはメモリを保持するだけで不要である。
const CACHE_CAPACITY = 2;
const cache: CacheEntry[] = [];

// 増分ジオメトリ解決キャッシュ（bughunt3）。パイプラインの実行をまたいで保持し、下の
// `resolveDisplayControl` に渡す。上の `(root, time, control)` キーのキャッシュは 3 つの
// 参照すべてが一致したときだけ再計算を省略できるため、スライダー操作で `control` が新しい
// オブジェクトに差し替わると外れて、`computeDisplayResolution` が U34/U08 パイプラインを
// 再実行する。このジオメトリキャッシュが無ければ、`forest` と `vertices` がバイト単位で
// 同一であっても、描画可能なすべての集約地物の集約形状（末端地物からのボトムアップな和集合）を
// 再計算してしまう。このキャッシュがあれば、サブツリー（地物と頂点オブジェクト）の参照が
// 同じであれば前回の解決済みジオメトリを再利用して和集合を省略でき、実際にジオメトリが変わった
// ノードだけが再解決される。純粋関数のキャッシュ（同じ入力なら同じ値）であるため、結果が
// 変わることはない。
const geometryCache: DisplayShapeCache = createDisplayShapeCache();

// B490: `featuresAt` は同じ `(root, time)` に対して共有される読み取り専用の順序付き配列を返す。
// 面情報の絞り込み結果・その索引・フォレストは、この配列だけで決まり、表示制御や頂点ストアには
// 依存しない。ID の部分集合や順序を無視した比較ではなく、配列の参照の同一性で再利用する。
// 新しい配列であれば新しいフォレストを構築する。WeakMap のキーなので、古い配列は保持されない。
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

/**
 * 不変な 3 つのキーすべての参照が一致するかを判定する。どれも書き換えられないため、
 * 参照の一致は値の一致と等しい。
 */
function matches(
  entry: CacheEntry,
  root: DomainProject,
  time: TimePoint,
  control: DisplayControlInput,
): boolean {
  return entry.root === root && entry.time === time && entry.control === control;
}

/**
 * `(root, time, control)` に対する表示解決結果を 1 回だけ計算し、レンダラー
 * （`committed-features`）とリアルタイムの当たり判定（`live-hit-test`）で共有する。
 * 参照が一致してキャッシュヒットした場合はキャッシュ内の結果をそのまま返す。
 * 外れた場合はパイプライン全体を実行し（以前のインライン計算と同一）、結果を LRU キャッシュ（上限
 * {@link CACHE_CAPACITY}）に保存する。
 *
 * 3 つのキーは参照の同一性で比較する。どれも U16 ストア（`domain` / `currentTime` /
 * `displayControl`）によって丸ごと差し替えられ、その場で書き換えられないため、
 * 参照の一致は値の一致と等しい。呼び出し側が毎回新しい `control` オブジェクトを作る場合（例: 当たり
 * 判定のデフォルトの代わりの値やテスト）は、この外側のキャッシュは必ず外れて制御に応じた結果を再
 * 計算するため、古い結果や誤った結果が返ることはない。
 */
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

/**
 * `(root, time, control)` に対してパイプライン全体を実行する。
 * キャッシュ導入前に `committed-features` と `live-hit-test` がそれぞれインラインで実行していた
 * 計算そのものである。キャッシュを通さない結果が必要なテスト向けに公開しており、
 * 本番コードは {@link resolveDisplayFor} を経由する。
 */
export function computeDisplayResolution(
  root: DomainProject,
  time: TimePoint,
  control: DisplayControlInput,
): DisplayResolution {
  const features = featuresAt(root, time);
  const vertices = verticesAt(root, time);
  const { areaFeatures, areaFeaturesById, forest } = areaStructureFor(features);
  // 同じフォレストと頂点ストアの組み合わせなら、すでに検証済みのジオメトリエントリはサブツリーと
  // 頂点スナップショットの走査も省略できる。新しく表示されたエントリや未検証のエントリは、
  // 引き続き検証を通す。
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

/**
 * このフレームで自身の掴める頂点を公開する地物の集合を作る。
 * 自身の実形状で描画される面情報（判定が Real）と、すべての点情報・線情報（常に直接描画される）を
 * 含める。集約表示される面情報（判定が Aggregate）は派生ジオメトリを描画して自身の掴める頂点を
 * 持たず、省略された末端地物はそもそも描画されないため、どちらも頂点を提供しない（Codex #2: 非表示
 * 頂点は拾わない）。bughunt3 でここへ移す前にリアルタイムの当たり判定がインラインで作っていた
 * 集合そのものであり、振る舞いは変わらない。
 */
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
 * このフレームで線が実際に描画されるか（レンダラーが塗るか）を判定する。
 * `committed-features` の条件（全頂点解決かつ解決済み頂点が 2 以上）と一致させ、
 * 当たり判定の対象と描画される対象をそろえる。描画されない線は掴める頂点を提供しない。
 *
 * 単一の真実源（教訓 5.30）: 頂点所有マップの構築（ここ）と、リアルタイムの当たり判定の線本体判定
 * （これをインポートする `live-hit-test.ts`）のどちらも、この 1 つの述語で「描かれる線か」を
 * 決める。これにより描画と当たり判定の条件が食い違わない。
 *
 * 1. 全頂点の解決が必須（bughunt 描画とヒットの不一致）: `committed-features` は `vertexId` が 1
 *    つでも未解決（resolvable=false）なら線全体の描画要素を破棄する。
 *    線 `[v1, missing, v2]` は描画されないため、その頂点や線分はどれも当たり判定の対象にならない。
 * 2. 最小頂点数（bughunt 1頂点 line は描画されないのに掴める）: 線が有効な折れ線になるには解決済み
 *    頂点が 2 以上必要である（FR-19）。「2頂点未満は描かない」という規則は、
 *    ドメイン層の単一の述語 `isDrawableLineVertexCount` にある。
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
 * 確定済みのすべての頂点の所有地物（`point.vertexId` / `line.vertexIds` / 末端地物リングの
 * `vertexIds`）を収集する。ただし対象は ID が `grabbable` に含まれる地物だけである。
 * 共有頂点では最初に見つかった所有地物が優先される。共有頂点でもいずれか 1 つの実在する所有地物を
 * 選べればよく、U22 の仕様にはそれで足りる。集約地物は自身の頂点を持たない（形状は
 * 派生される）ため、仮に存在しても収集しない。
 *
 * 線情報はさらに全頂点解決が必須である（`lineFullyResolved`）。
 * 一部が壊れて描画要素が破棄された線情報は掴める頂点を提供しない。
 * 見えない線の残存端点が選択可能なまま残ってはならない（bughunt 単一真実源: `committed-features` と
 * 同じ全頂点解決チェック）。
 *
 * リアルタイムの当たり判定のフレームごとのデフォルト制御の代わりの処理やテストのために
 * 公開している。本番フレームでは {@link DisplayResolution} の構築済み `owners` を読む。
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
        // レンダラーの全頂点解決の条件に合わせる。未解決の頂点が 1 つでもある線は描画されないため、
        // どの頂点も掴めない。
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

/**
 * キャッシュした結果をすべて破棄する。キーは入力の参照の同一性なので、破棄しなくても古い結果が
 * 返されることはない。別の書類を開いたときに、前の書類の地物と形を手放すために呼ぶ（B792。
 * `mount/render.ts`）。再計算の回数を検証するテストが、空の状態から始めるためにも呼ぶ。
 */
export function clearDisplayResolutionCache(): void {
  cache.length = 0;
  areaStructures = new WeakMap();
  // 増分ジオメトリキャッシュのエントリも破棄し、キャッシュ無しの再計算回数や和集合の回数を検証する
  // テストがクリーンな状態から始められるようにする。記録済みのフォレストとストアもリセットし、
  // キャッシュ全体を使う高速経路が古い世代に一致せず、前の世代のオブジェクトも
  // 保持されないようにする（bughunt3）。
  geometryCache.entries = new Map();
  geometryCache.forest = undefined;
  geometryCache.store = undefined;
  geometryCache.validated = new WeakSet();
  geometryCache.unions.clear();
}
