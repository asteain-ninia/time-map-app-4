// U10 の末端地物ペア排他検出（FR-26 / FR-27、ドメイン層、純粋関数）。
//
// 地図全体の規則: 末端地物（形状を保持し下位領域を持たない地物）同士が正の面積で
// 重なってはならない。境界での接触（共有辺、共有頂点、面積 0 の接触）は重なりではない（FR-26）。
// 集約地物には排他制約がなく、空間インデックスにも判定にも入れない（FR-27 / 教訓 5.25）。
// この関数は末端地物の形状だけを受け取る。そのため、集約地物を除外する規則は型の境界で強制され、
// 集約地物は入力リストに含まれない。
//
// 判定の 1 か所での定義（教訓 5.30）: 正の面積の重なりか境界での接触かは、U06 の
// `settledIntersection` で判定する。これは他の部分と共有する防御パイプライン付きの計算
// ライブラリであり、座標の格子への丸めで結果が壊れた場合は組み直す。
// ここに別の判定処理を実装しない。共通部分が空でないマルチポリゴンであれば重なりとみなす。
// 空であれば（離れている場合、または面積 0 の辺や頂点での接触の場合）重なりではない。
//
// 日付変更線（技術方針 R3 / spec §世界端ラップ対応）: 経度は連続したスカラー値である。
// +180° 付近と −180° 付近に保存された 2 つの末端地物が、地図上では隣接することがある。
// これを検出するため、U05 の `worldWrapReplicas` で各形状の ±360° の複製を生成し、
// 複製も空間インデックスの登録と判定の対象にする。ただし、ある形状と自身の複製が重なっているとは
// 報告しない。複製は 1 周離れた同じ地物であるためである。
//
// 候補の絞り込み（NFR 5.1 / 5.2）: 各末端地物の外接矩形で R-tree を検索し、
// 近接するものだけにコストの高い幾何判定を実行する。これにより O(n²) の全組走査を避ける。
// 組は (min id, max id) の順に正規化して 1 回だけ報告し、二重に数えない（spec §注意点「ペアの二重
// 計上」）。

import type { WorldCoordinate } from '../coordinate';
import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import { alignMultiPolygon, LONGITUDE_PERIOD, worldWrapReplicas, type WrapReplica } from '../geo/seam';
import { isOk, overlapIsBelowGrid, settledIntersection } from '../geometry/boolean-ops';
import { pointInPolygon, POINT_LOCATION, isMultiPolygonValid } from '../geometry/index';
import { quantizeMultiPolygon } from '../geometry/quantize';
import { toCellPolygon, cellOutlineIsSimple, proveSimpleOutlinesSeparated, type CellPolygon } from '../geometry/ring-relation';
import {
  EMPTY_MULTI_POLYGON,
  isMultiPolygonEmpty,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/types';
import { worldAreaOfPlanar, worldOverlap } from '../world-ring/world-land';
import type { WorldArea } from '../world-ring/world-ring';
import { multiPolygonBBox, bboxesIntersect, type BBox } from './bbox';
import { SpatialIndex, type IndexEntry } from './rtree';

/** 排他判定に必要な項目だけに絞った末端地物の情報。 */
export interface TerminalShape {
  readonly id: FeatureId;
  /** 評価済みの末端地物の形状（連続した経度のリング、U05）。 */
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面の土地（技術方針 §6.27）。あれば重なりはこちらで計算し、`shape` は候補を絞る範囲にだけ
   * 使う（`./terminals` の `terminalShapeOf`）。
   */
  readonly world?: WorldArea;
}

/** 検出した重なり 1 件。順序なしの ID の組と、重なり領域そのものを持つ。 */
export interface OverlapPair {
  readonly a: FeatureId;
  readonly b: FeatureId;
  /**
   * 共通部分の領域。1 つの重なりが複数の離れた断片に分かれることがある（教訓 5.1）ため、
   * すべての断片を保持する。報告される組では常に空でない。
   */
  readonly overlap: GeoMultiPolygon;
  /**
   * 重なりが、すべての箇所で座標の格子より細い断片だけからなることを示す印
   * （`geometry/boolean-ops.ts` の `overlapIsBelowGrid`。B457 の残り）。
   * 座標は座標の格子より細かく表せないため、このような重なりは、どちらの面を削っても丸め誤差で
   * 残ることがある。
   *
   * 検出処理はこの重なりも返す。削れば消える形が多いため、重なりの解決処理は残っている間削り
   * 続ける。重なりとして数えない箇所は、この印で判別する。
   * - 確定の手続き（`consistency/orchestrator.ts`）: 上限まで削っても残る場合、確定を拒否しない。
   * - 読み込み時の検査（`persistence/consistency.ts`）: 開いた書類の重なりとして挙げない。
   * - 形を変えない編集の確定検査（`ui/consistency-overlap-detector.ts` の `detectAllOverlaps`）:
   *   既存の重なりとして利用者に確認しない。
   * - 読み込み時の修復の差し引き（`ui/file-ops/repair-overlap-subtract.ts`）: 削った後に
   *   残っていても拒否しない。
   *
   * 座標の格子より太い箇所が 1 か所でもあればこの印は付かない。
   * 幅が座標の格子 1 つ分の細長い重なりも、長い細片の端に付いた小さな領域も、
   * 通常の重なりとして数える。
   */
  readonly belowGrid?: true;
  /**
   * 世界を一周する輪を持つ面が入る組。`overlap` は西経 180 度から東経 180 度までの 1 周分で、座標の丸めだけでできる
   * 細い片は入らない。
   */
  readonly world?: true;
}

/**
 * 幾何判定の呼び出し回数を数えるカウンター。候補の絞り込みによって判定回数が N(N-1)/2 ではなく O(n)
 * 程度に抑えられていることをテストで示すために渡す（受け入れ基準 3 / 5。
 * 退行を計測で検出する、教訓 1.7）。
 */
export interface PredicateCounter {
  count: number;
}

export interface DetectOptions {
  /**
   * 日付変更線用の複製に使う ±360° の周回オフセット。既定値の {-1, 0, +1}（西、元の位置、
   * 東）で両側の日付変更線をまたぐ隣接を網羅する。{0} のみを渡すと日付変更線の処理を無効にできる。
   * テストで挙動を切り分けるために使う。
   */
  readonly seamTurns?: readonly number[];
  /** 任意の幾何判定呼び出し回数カウンター。絞り込みテストやベンチマークで使う。 */
  readonly counter?: PredicateCounter;
  /**
   * これらの地物のいずれかを含む組だけを調べる。形状が変わった面がこの集合であれば、
   * 他の組の重なりは変わらないため調べる必要がない。実データの全組の検査は 1 回あたり 1 秒かかる。
   * 空の集合を渡した場合は何も調べない。
   */
  readonly onlyInvolving?: ReadonlySet<FeatureId>;
  /** 偽を返す組は調べない。`a` と `b` の並びは、返す組（{@link OverlapPair}）と同じである。 */
  readonly onlyPair?: (a: FeatureId, b: FeatureId) => boolean;
  /**
   * 前に調べた組の共通部分のキャッシュ（{@link createOverlapRecall}）。
   * 座標が同じ組では集合演算を呼び直さない。
   */
  readonly recall?: OverlapRecall;
  /** 読み込みの整合性検査でだけ、同じ境の正常な単純外周について積なしの証明を試す（B227）。 */
  readonly proveSharedBoundaryDisjoint?: boolean;
}

/**
 * 組ごとに、最後に計算した共通部分のキャッシュ。年の切れ目を続けて調べる 1 回の検出の間だけ
 * 保持する。同じ面の名前だけが異なる記録や、確定済みと結果が同じ形状は、別のオブジェクトでも座標が
 * 同じである。共通部分は 2 つの形状の座標だけで決まるため、リングの並びと座標がすべて同じであれば、
 * 前の共通部分をそのまま答えとして使える。
 */
export interface OverlapRecall {
  readonly last: Map<string, RecalledOverlap>;
}

interface RecalledOverlap {
  readonly a: GeoMultiPolygon;
  readonly b: GeoMultiPolygon;
  readonly worldA: WorldArea | undefined;
  readonly worldB: WorldArea | undefined;
  readonly piece: GeoMultiPolygon | undefined;
  /** `piece` が座標の格子より細い断片だけからなるか（{@link OverlapPair.belowGrid}）。 */
  readonly belowGrid: boolean;
}

export function createOverlapRecall(): OverlapRecall {
  return { last: new Map() };
}

function sameGeometry(a: GeoMultiPolygon, b: GeoMultiPolygon): boolean {
  if (a === b) return true;
  return (
    a.length === b.length &&
    a.every((poly, i) => {
      const otherPoly = b[i]!;
      return (
        poly.length === otherPoly.length &&
        poly.every((ring, j) => {
          const otherRing = otherPoly[j]!;
          return (
            ring.length === otherRing.length &&
            ring.every((c, k) => {
              const d = otherRing[k]!;
              return c === d || (Object.is(c.lon, d.lon) && Object.is(c.lat, d.lat));
            })
          );
        })
      );
    })
  );
}

const DEFAULT_SEAM_TURNS: readonly number[] = [-1, 0, 1];

/**
 * 末端地物の形状を、空間インデックスへの登録や判定の前に日付変更線をまたいで連続した形にする（M6 の
 * 根本修正）。U08 の `resolveLeafShape` は日付変更線を処理せず、保存されたままの代表値を返す。
 * そのため、日付変更線をまたぐ単一の末端地物が範囲 [-180, 180) に収められた状態で
 * 保存されていることがある（例: `[179, −179, …]` というリング）。
 * そのまま読むと外接矩形が世界を反対側に回り込み、約 2° ではなく約 358° の幅になる。
 * その結果、候補の絞り込みが破綻して全組走査になる（NFR 5.1/5.2 の退行）。
 * さらに、polygon-clipping に逆向きのリングが渡り、存在しない重なりが出たり実際の重なりを見
 * 落としたりする。`replicateShape` はリング全体を ±360° ずらすだけなので、リング内部の 179 から
 * −179 への飛びを修復できない。
 *
 * 日付変更線での連続化は `alignMultiPolygon` の 1 か所で定義する（監査の根本原因 A/B）。
 * この関数は各リングの経度を、閉じる辺も含めて連続した値に直し、さらに外周、穴、
 * 飛び地のすべてのリングを 1 つの共通の枝にそろえる。これにより、範囲 [-180, 180) に収められていた
 * リングは本来の約 2° 幅の連続した形状になり、日付変更線の反対側にあった穴が 1 周ずれて
 * 配置されることもなくなる。すでに連続しており単一の枝にある形状に対しては何もしない。
 * 純粋関数であり、入力を変更しない。
 *
 * 形状オブジェクトごとに 1 回だけ計算してキャッシュする。
 * 形状は書き換えない値であり、末端地物の形状キャッシュ（`TerminalShapeCache`）が変更されていない
 * 面に対して同じオブジェクトを返す。そのため、後続の年の切れ目を続けて調べるときに、
 * 変化のない面をそろえ直さずに済む。WeakMap のキーは弱い参照なので、形状への参照が無くなれば
 * キャッシュも回収される。返す値は読み取り専用として扱うこと。
 */
export function seamContinuousShape(shape: GeoMultiPolygon): SeamContinuousShape {
  const known = continuousShapes.get(shape);
  if (known !== undefined) return known;
  const aligned = alignMultiPolygon(shape) as GeoMultiPolygon;
  const made: SeamContinuousShape = { shape: aligned, bbox: multiPolygonBBox(aligned) };
  continuousShapes.set(shape, made);
  return made;
}

/** 連続した経度に直した形状と、その外接矩形。頂点が 1 つも無い形状の場合は undefined になる。 */
export interface SeamContinuousShape {
  readonly shape: GeoMultiPolygon;
  readonly bbox: BBox | undefined;
}

const continuousShapes = new WeakMap<GeoMultiPolygon, SeamContinuousShape>();

/** マルチポリゴンのすべてのリングを `turns` 周分ずらす。リング単位の移動には U05 を使う。 */
function replicateShape(shape: GeoMultiPolygon, turns: number): GeoMultiPolygon {
  return shape.map((poly) =>
    poly.map((ring) => {
      // 1 つの周回オフセットを指定した `worldWrapReplicas` は常に複製を 1 つだけ返す。
      // ±360° のオフセット処理を 1 か所で定義するため、再実装せず U05 を使う。
      const replicas: WrapReplica[] = worldWrapReplicas(ring, [turns]);
      const replica = replicas[0];
      return (replica?.ring ?? ring) as GeoRing;
    }),
  );
}

/** 末端地物の配置候補。必要に応じて日付変更線方向にずらした形状と、その外接矩形を持つ。 */
interface Placement {
  readonly id: FeatureId;
  readonly turns: number;
  /** ずらす前の、日付変更線について連続した形状。 */
  readonly base: GeoMultiPolygon;
  readonly bbox: BBox;
  readonly world: WorldArea | undefined;
  /**
   * `base` を `turns` 周分ずらした形状。候補として最初に必要になったときに {@link placedShape} が
   * 生成する。
   */
  shape: GeoMultiPolygon | undefined;
}

function placedShape(p: Placement): GeoMultiPolygon {
  p.shape ??= replicateShape(p.base, p.turns);
  return p.shape;
}

/**
 * 複製を生成せずに、{@link replicateShape}`(shape, turns)` の外接矩形を求める。
 * 複製を作って座標から計算した結果とビット単位で一致する。
 * 一定の値を足して丸めても大小の順序は逆転しないため、最小の経度と最大の経度は移動後もそのまま
 * 最小と最大になる。
 */
function shiftedBBox(box: BBox, turns: number): BBox {
  const delta = turns * LONGITUDE_PERIOD;
  return { minX: box.minX + delta, minY: box.minY, maxX: box.maxX + delta, maxY: box.maxY };
}

// --- 候補の早期除外: 配置候補が共通の外接矩形に届くか -----------------------
//
// R-tree と `bboxesIntersect` の事前フィルターは、形状全体の外接矩形が離れている組を除外する。
// しかし、広い外接矩形（広範囲に島が散らばる国や、半球にまたがる形状など）は、
// 実際の形状がまったく近づかない多数の地物の外接矩形と交差する。
// たとえば、大きな形状の凹んだ部分の内側や、外接矩形の内側にあるがどの辺からも遠い位置に小さな
// 地物がある場合である。このような組も、事前フィルターだけでは毎回 `polygon-clipping` の共通部分
// 計算を実行し、結果が空になっていた。実データの読み込みベンチマークでは、外接矩形の候補組の約 1/3
// と、集合演算の時間の半分がこれに該当していた。この高速な線形判定で、計算ライブラリを呼ぶ
// 前にそれらを除外する（task 手順 3(b)）。
//
// 正しさの根拠（出力はバイト単位で完全に不変である必要がある）: A∩B は A∩B ⊆ A ⊆ bbox(A) かつ A∩B ⊆
// B ⊆ bbox(B) であるため、常に R = bbox(A) ∩ bbox(B) の内側に収まる。
// つまり A∩B ⊆ A∩R かつ A∩B ⊆ B∩R が成り立つ。したがって、どちらかの側が R にまったく届かなければ A
// ∩B は確実に空であり、集合演算の呼び出しを省略できる。この判定が除外するのは、
// 計算ライブラリが空を返す組だけである。実際の重なりを除外することはないため、
// 報告される組の集合も、蓄積された重なり形状も、絞り込みを行わない場合と一致する。
// `overlap.test.ts` の単純な参照実装が、日付変更線処理を有効にした状態でこの一致を検証している。
// この除外は空間インデックスを使う検出器にだけ適用し、参照実装は全組を調べるままにして等価性を
// 保つ。
//
// 「R に届く」という判定自体は、「P ∩ R ≠ ∅」の安全側の過剰近似である。以下の 2 条件で判定する。
// - (1) P のいずれかの辺の外接矩形が R と交差する。P の境界が R に入る場合（P の頂点が R にある
//   場合や、辺が R を通過する場合）をすべて網羅する。
// - (2) R が P の内部に完全に含まれる。P の境界が R に一切入らない場合でも、
//   R の 1 つの角が P の外周の内側にあれば検出できる。
//
// true を返しすぎた場合は除外を見送るだけで結果は正しい。
// 誤って false を返すと検出漏れになるが、(1) と (2) の組み合わせでそれが起きないことは保証される。
// 穴は (2) では無視する。角が穴の中に落ちても組を除外せず残すため、安全側の過剰近似になる。

/**
 * 交差することが分かっている 2 つの外接矩形の共通領域。接しているだけの場合は、
 * つぶれた線や点になることがある。前提条件: `bboxesIntersect(a, b)`。
 */
function bboxOverlapRect(a: BBox, b: BBox): BBox {
  return {
    minX: Math.max(a.minX, b.minX),
    minY: Math.max(a.minY, b.minY),
    maxX: Math.min(a.maxX, b.maxX),
    maxY: Math.min(a.maxY, b.maxY),
  };
}

/**
 * 線分 [p→q] の軸に平行な外接矩形が、矩形 `r` と境界を含めて交差すれば true を返す。
 * 「辺が r と交差する」ことの安全側の近似であり、実際に r に入る辺は必ず通過する。
 * そのため、この判定に頼っても実際の重なりを取りこぼすことはない。
 */
function edgeBoxMeetsRect(p: WorldCoordinate, q: WorldCoordinate, r: BBox): boolean {
  const minLon = p.lon < q.lon ? p.lon : q.lon;
  const maxLon = p.lon < q.lon ? q.lon : p.lon;
  if (minLon > r.maxX || maxLon < r.minX) return false;
  const minLat = p.lat < q.lat ? p.lat : q.lat;
  const maxLat = p.lat < q.lat ? q.lat : p.lat;
  return minLat <= r.maxY && maxLat >= r.minY;
}

/**
 * 形状 `mp` が矩形 `r` と交差する可能性があれば true を返す。
 * 上記で説明した、正しさが保証された「R に届く」判定である。
 * 全リングの全辺を 1 回走査し、どの辺も r に届かない場合だけ、R が P の内部に完全に含まれるかを
 * 調べるために外周との内外判定を 1 回行う。
 */
function shapeReachesRect(mp: GeoMultiPolygon, r: BBox): boolean {
  for (const poly of mp) {
    for (const ring of poly) {
      const n = ring.length;
      for (let i = 0; i < n; i += 1) {
        const p = ring[i];
        const q = ring[(i + 1) % n];
        if (p === undefined || q === undefined) continue;
        if (edgeBoxMeetsRect(p, q, r)) return true;
      }
    }
  }
  // P の境界が R に入っていないため、P∩R が空でないのは R が P の内部に完全に含まれる
  // 場合だけである。R の 1 つの角を各断片の外周に対して調べれば判定できる（pointInPolygon を点と
  // ポリゴンの内外判定の 1 か所での定義とする、教訓 5.30。
  // 穴は無視するため安全側の過剰近似になる）。厳密な `outside` 以外の結果であれば組を残す。
  const corner: WorldCoordinate = { lon: r.minX, lat: r.minY };
  for (const poly of mp) {
    const outer = poly[0];
    if (outer !== undefined && pointInPolygon(corner, [outer]) !== POINT_LOCATION.Outside) {
      return true;
    }
  }
  return false;
}

// B227: 既存の積で結果が空の形だけを、共有境のより狭い証明で除く。
// 1回の検出の中だけ量子化済みの外周を覚える。上限は速度・記憶量のためだけで、超える形は従来の積へ戻す。
const PROOF_VERTEX_BUDGET = 250_000;
interface EligibleOutline {
  readonly cells: CellPolygon;
  readonly quantized: GeoRing;
  readonly keys: ReadonlySet<string>;
  simple: boolean | undefined;
}
interface OutlineMemo {
  readonly outlines: WeakMap<GeoMultiPolygon, EligibleOutline | null>;
  vertices: number;
}
const pointKey = (p: WorldCoordinate): string => `${String(p.lon)},${String(p.lat)}`;

function eligibleOutline(shape: GeoMultiPolygon, memo: OutlineMemo): EligibleOutline | null {
  const known = memo.outlines.get(shape);
  if (known !== undefined) return known;
  let result: EligibleOutline | null = null;
  try {
    const polygon = shape.length === 1 ? shape[0] : undefined;
    const ring = polygon?.length === 1 ? polygon[0] : undefined;
    // 穴・複数片・輪がつぶれる形・極端な座標は従来の積に任せる。整数格子とその半分が厳密に表せる範囲。
    if (ring !== undefined && ring.length >= 3 && ring.length + memo.vertices <= PROOF_VERTEX_BUDGET &&
      ring.every(p => Math.abs(p.lon) <= 720 && Math.abs(p.lat) <= 90)) {
      const quantized = quantizeMultiPolygon(shape)[0]![0]!;
      if (quantized.length === ring.length) {
        result = { cells: toCellPolygon([quantized]), quantized, keys: new Set(quantized.map(pointKey)), simple: undefined };
        memo.vertices += quantized.length;
      }
    }
  } catch { /* 不確かな形は旧処理で判定する。 */ }
  memo.outlines.set(shape, result);
  return result;
}

function isSimpleOutline(outline: EligibleOutline): boolean {
  outline.simple ??= isMultiPolygonValid([[outline.quantized]]) && cellOutlineIsSimple(outline.cells[0]!);
  return outline.simple;
}

function provenNoOverlap(a: GeoMultiPolygon, b: GeoMultiPolygon, memo: OutlineMemo): boolean {
  const aa = eligibleOutline(a, memo);
  if (aa === null) return false;
  const bb = eligibleOutline(b, memo);
  if (bb === null) return false;
  try {
    // 同じ頂点を持つ組にだけ絞る（速度のため）。単純な輪の検査はこの段階で1回だけ行う。
    const small = aa.keys.size <= bb.keys.size ? aa : bb;
    const large = small === aa ? bb : aa;
    let shared = false;
    for (const key of small.keys) {
      if (large.keys.has(key)) { shared = true; break; }
    }
    if (!shared || !isSimpleOutline(aa) || !isSimpleOutline(bb)) return false;
    return proveSimpleOutlinesSeparated(aa.cells[0]!, bb.cells[0]!, aa.quantized, bb.quantized);
  } catch {
    return false;
  }
}

/**
 * 与えられた末端地物の形状の中から、正の面積を持つ重なりをすべて検出する。
 * R-tree で候補を絞り込み、U05 の複製を使って日付変更線をまたぐ組も検出する。
 *
 * 純粋関数であり、同じ入力からは同じ出力が返り、入力を変更しない。
 * 返される組は正規化された ID の順で重複がなく、それぞれ重なり領域の全体を持つ。
 */
export function detectTerminalOverlaps(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): OverlapPair[] {
  const steps = detectTerminalOverlapSteps(terminals, options);
  for (;;) {
    const step = steps.next();
    if (step.done === true) return step.value;
  }
}

/**
 * {@link detectTerminalOverlaps} を、集合演算 1 回ごとに区切って進めるジェネレーター版。
 * 大きな面では 1 つの年の切れ目だけで画面が止まって見えるため、確定の手続きはこの区切りで画面に
 * 処理を譲る。
 */
export function* detectTerminalOverlapSteps(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): Generator<void, OverlapPair[], void> {
  const seamTurns = options.seamTurns ?? DEFAULT_SEAM_TURNS;
  const counter = options.counter;
  const onlyInvolving = options.onlyInvolving;
  const outlineMemo: OutlineMemo | undefined = options.proveSharedBoundaryDisjoint === true
    ? { outlines: new WeakMap(), vertices: 0 }
    : undefined;

  // 1. 配置候補を作成する。元の位置（turns 0）と、広がりのある形状に対する各周回の複製を追加する。
  //    turns 0 の複製は元の位置と重複するため、0 以外の周回だけを別候補として追加する。
  const placements: Placement[] = [];
  for (const t of terminals) {
    // 最初に、保存されたままの代表形状を日付変更線について連続した形にする（M6）。
    // これにより、外接矩形とすべての ±360° の複製が、逆向きに折り返していないリングから生成される。
    const { shape, bbox } = seamContinuousShape(t.shape);
    if (bbox === undefined) continue; // 空の形状なので何とも重ならない。
    placements.push({ id: t.id, turns: 0, base: shape, bbox, world: t.world, shape });
    for (const turns of seamTurns) {
      if (turns === 0) continue;
      placements.push({ id: t.id, turns, base: shape, bbox: shiftedBBox(bbox, turns), world: t.world, shape: undefined });
    }
  }

  // 2. 検索矩形から日付変更線方向にずれた近隣も見つけられるよう、すべての配置候補（元の位置と
  //    複製）を空間インデックスに登録する。
  const index = new SpatialIndex<number>();
  const entries: IndexEntry<number>[] = placements.map((p, i) => ({
    ref: i,
    minX: p.bbox.minX,
    minY: p.bbox.minY,
    maxX: p.bbox.maxX,
    maxY: p.bbox.maxY,
  }));
  index.bulkLoad(entries);

  // 3. 元の位置の各配置候補について、その外接矩形で検索し、候補だけを判定する。
  //    クエリの基点を正規側（turns 0 で、`a.id` が組の小さい方の ID）に固定することで、
  //    各組を 1 方向からだけ処理する。候補側には、他方の地物のどの配置候補（元の位置または複製）も
  //    来得る。
  //
  // 正規側に固定する理由は 2 つある。
  // - 単純な参照実装と同じ判定の組み合わせ（元の位置の A に対する、B の各 ±360° 周回）になるため、
  //   空間インデックスを使う場合と参照実装とで重なり形状が断片単位で一致する（絞り込みの正しさの
  //   不変条件）。A の元の位置 ∩ B+1 は、A−1 ∩ B の元の位置を 1 周ずらしたものと同じ共通
  //   部分であるため、A の複製も基点にしなくても組全体を捉えられる。
  // - 二重計上を防ぐ。A の元の位置 ∩ B の元の位置と、B の元の位置 ∩ A の元の位置は同じ幾何
  //   領域である。小さい方の ID だけを起点にすることで 1 回だけ記録する。
  //
  // A が 2 つの周回にまたがるほど広い場合、1 つの組 (A, B) が B の複数の配置候補（元の位置と ±360°
  // の複製）を通じて見つかることがある。「すでに見た組」として処理を打ち切り最初の断片だけを
  // 残すと、別の周回の重なりが落ちてしまう（片落とし禁止、教訓 5.1）。
  // そのため、参照実装と同じく、同じ組の全配置候補から得られた空でない共通部分の断片をすべて
  // 蓄積し、各組を重なり領域全体とともに 1 回だけ返す（受け入れ基準 3「取りこぼさない」）。
  const accumulated = new Map<string, OverlapPair>();
  for (const a of placements) {
    if (a.turns !== 0) continue; // 元の位置の配置候補だけを基点にする。
    const aKey = idToString(a.id);
    const candidates = index.search(a.bbox);
    for (const cand of candidates) {
      const b = placements[cand.ref];
      if (b === undefined) continue;
      // 自分自身（同じ地物 ID）は飛ばす。地物は自分自身と重ならず、自身の ±360° の複製も 1 周離れた
      // 同じ地物であるためである（排他検証から自己複製を除外）。
      if (b.id === a.id) continue;
      // 正規の向きだけを処理する。各組を小さい方の ID の基点から処理する。
      // これは参照実装の i<j の順序に対応し、A∩B の二重計上を避け、参照実装の判定の組み合わせ（A の
      // 元の位置 × B の各周回）と一致させる。
      if (aKey > idToString(b.id)) continue;
      if (onlyInvolving !== undefined && !onlyInvolving.has(a.id) && !onlyInvolving.has(b.id)) {
        continue;
      }
      if (options.onlyPair?.(a.id, b.id) === false) continue;
      // 一周の輪を持つ面が入る組は、全部の周を 1 回で計算する。
      const circles = a.world !== undefined || b.world !== undefined;
      if (circles && b.turns !== 0) continue;
      // 軽量な除外判定。検索は境界を含むため、外接矩形が実際に交差するか確認する。
      if (!bboxesIntersect(a.bbox, b.bbox)) continue;

      // コストの高い `polygon-clipping` 計算ライブラリの前に行う、正しさが保証された早期除外。
      // A∩B は共通の外接矩形に含まれるため、どちらかの側がその矩形に届かなければ共通部分は確実に
      // 空である（shapeReachesRect を参照）。この組を飛ばしても検出結果の出力は変わらず、
      // 空の結果を返す計算ライブラリの呼び出しを避けられるだけである（完全不変）。
      const overlapBox = bboxOverlapRect(a.bbox, b.bbox);
      // B227: 共通部分を囲む外接矩形が線か点であれば、共通部分に正の面積は無い。
      // 座標の格子によるしきい値は設けず、幅と高さがともに正であれば、どんなに細くても従来どおり
      // U06 に判断を任せる。
      if (overlapBox.minX >= overlapBox.maxX || overlapBox.minY >= overlapBox.maxY) continue;
      const aShape = placedShape(a);
      const bShape = placedShape(b);
      if (!shapeReachesRect(aShape, overlapBox) || !shapeReachesRect(bShape, overlapBox)) {
        continue;
      }

      if (outlineMemo !== undefined && provenNoOverlap(aShape, bShape, outlineMemo)) continue;
      const recalled = options.recall?.last.get(placementKey(a, b));
      let piece: GeoMultiPolygon | undefined;
      let belowGrid: boolean;
      if (
        recalled !== undefined && recalled.worldA === a.world && recalled.worldB === b.world &&
        sameGeometry(recalled.a, aShape) && sameGeometry(recalled.b, bShape)
      ) {
        ({ piece, belowGrid } = recalled);
      } else {
        yield;
        if (counter !== undefined) counter.count += 1;
        piece = circles ? worldOverlapArea({ shape: aShape, world: a.world }, { shape: bShape, world: b.world }) : overlapArea(aShape, bShape);
        belowGrid = !circles && piece !== undefined && overlapIsBelowGrid(aShape, bShape, piece);
        options.recall?.last.set(placementKey(a, b), {
          a: aShape, b: bShape, worldA: a.world, worldB: b.world, piece, belowGrid,
        });
      }
      if (piece === undefined) continue; // 境界での接触または離れている状態なので重なりではない。

      // この配置候補の断片を、組の累積中の重なり領域に追加する。
      // B の各配置候補（元の位置と複製）がそれぞれの形状を寄与するため、どれ 1 つも落とさない
      // （受け入れ基準 3 に基づく重なり領域全体の保持）。
      const key = pairKey(a.id, b.id);
      const prior = accumulated.get(key);
      accumulated.set(
        key,
        prior === undefined
          ? { ...makePair(a.id, b.id, piece, belowGrid), ...(circles ? { world: true as const } : {}) }
          : makePair(prior.a, prior.b, [...prior.overlap, ...piece], prior.belowGrid === true && belowGrid),
      );
    }
  }

  return [...accumulated.values()];
}

/**
 * 2 つの形状の正の面積を持つ共通部分を返す。重ならない場合（離れている場合、
 * または辺や頂点で接するだけで面積が 0 の場合）は undefined を返す。
 *
 * `intersection` ではなく `settledIntersection` を呼ぶ（B457）。
 * `intersection` は、交点を座標の格子へ丸めた形状が検査に失敗すると拒否する。
 * その拒否を「重ならない」と解釈すると、100 平方度を超える重なりでも、横に座標の格子以下の細片が
 * 出るだけで見逃す。`settledIntersection` でも拒否されるのは、数値でない座標、
 * 組み直しの上限まで収まらない形状、原点を替えても計算ライブラリが例外を投げる形状だけである。
 * `intersection` が拒否する乱数の 10,936 組では、いずれも 0 件であった。
 */
function overlapArea(a: GeoMultiPolygon, b: GeoMultiPolygon): GeoMultiPolygon | undefined {
  const res = settledIntersection(a, b);
  if (!isOk(res)) return undefined;
  if (isMultiPolygonEmpty(res.result)) return undefined;
  return res.result;
}

interface WorldOrPlanar {
  readonly shape: GeoMultiPolygon;
  readonly world?: WorldArea | undefined;
}

/** 一周の輪を持つ面が入る組の {@link overlapArea}。計算できない組は、確定の関門（`ui/world-circling-gate.ts`）が断る。 */
function worldOverlapArea(a: WorldOrPlanar, b: WorldOrPlanar): GeoMultiPolygon | undefined {
  const area = ({ shape, world }: WorldOrPlanar): WorldArea => world ?? worldAreaOfPlanar(shape);
  const overlap = worldOverlap(area(a), area(b));
  return overlap === undefined || isMultiPolygonEmpty(overlap) ? undefined : overlap;
}

/**
 * 順序なしの組に対する安定したキー。小さい方の ID 文字列を先頭にする（正規化された順序）。
 *
 * 先頭の ID の長さを前に付ける（B137 の審査）。ID には任意の文字列が許されるため、
 * 区切り文字の NUL も含まれ得る。区切り文字でつなぐだけでは `('a', 'b\u0000c')` と
 * `('a\u0000b', 'c')` が同じキーになり、後の組が先の組に混ざって消えた。
 * 長さがあれば 2 つの ID の境目は 1 通りに決まる。区切りの NUL は読みやすさのためだけに残す。
 * ソースをテキストのまま保つため、`\u0000` のエスケープで記述する。
 */
function pairKey(x: FeatureId, y: FeatureId): string {
  const sx = idToString(x);
  const sy = idToString(y);
  const [lo, hi] = sx <= sy ? [sx, sy] : [sy, sx];
  return `${String(lo.length)}:${lo}\u0000${hi}`;
}

/** 組と、相手をずらした周回の数からなるキー。複製ごとに共通部分が異なる。 */
function placementKey(a: Placement, b: Placement): string {
  return `${String(b.turns)}:${pairKey(a.id, b.id)}`;
}

/** 正規化された (min id, max id) の順で組を作成する。 */
function makePair(x: FeatureId, y: FeatureId, overlap: GeoMultiPolygon, belowGrid: boolean): OverlapPair {
  const sx = idToString(x);
  const sy = idToString(y);
  const [a, b] = sx <= sy ? [x, y] : [y, x];
  return { a, b, overlap, ...(belowGrid ? { belowGrid: true as const } : {}) };
}

// --- 参照実装（絞り込みの正しさのテスト用） ---------------------------------

/**
 * 全組を走査する単純な参照実装の検出器。空間インデックスを使わず、同じ U06 の判定と日付変更線の複製
 * 処理ですべての組を調べる。空間インデックス版の `detectTerminalOverlaps` が同じ集合を返すことを
 * テストで示し（受け入れ基準 3: 絞りが取りこぼさない）、幾何判定の呼び出し回数の優位性を
 * ベンチマークで測る（基準 5）ために使う。
 */
export function detectTerminalOverlapsNaive(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): OverlapPair[] {
  const seamTurns = options.seamTurns ?? DEFAULT_SEAM_TURNS;
  const counter = options.counter;
  const reported = new Map<string, OverlapPair>();

  for (let i = 0; i < terminals.length; i += 1) {
    const a = terminals[i];
    if (a === undefined) continue;
    // インデックスを使う検出器と同じ、日付変更線での連続化（M6）を行う。
    // 両方の検出器で同一の形状を判定し、候補の絞り込みが正しいことを保つ。
    const { shape: aShape, bbox: aBox } = seamContinuousShape(a.shape);
    if (aBox === undefined) continue;
    for (let j = i + 1; j < terminals.length; j += 1) {
      const b = terminals[j];
      if (b === undefined) continue;
      const { shape: bShape, bbox: bBox } = seamContinuousShape(b.shape);
      if (bBox === undefined) continue;
      if (a.id === b.id) continue;
      if (a.world !== undefined || b.world !== undefined) {
        if (counter !== undefined) counter.count += 1;
        const piece = worldOverlapArea(a, b);
        if (piece !== undefined) reported.set(pairKey(a.id, b.id), { ...makePair(a.id, b.id, piece, false), world: true });
        continue;
      }

      // 元の位置の A を、元の位置の B および B のすべての ±360° の複製に対して判定する。
      let overlap: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
      let belowGrid = true;
      for (const turns of seamTurns) {
        const shiftedB = turns === 0 ? bShape : replicateShape(bShape, turns);
        if (counter !== undefined) counter.count += 1;
        const piece = overlapArea(aShape, shiftedB);
        if (piece !== undefined) {
          // 複製ごとに見つかった重なりをすべて集める。片落としは禁止する（教訓 5.1）。
          overlap = [...overlap, ...piece];
          belowGrid &&= overlapIsBelowGrid(aShape, shiftedB, piece);
        }
      }
      if (!isMultiPolygonEmpty(overlap)) {
        reported.set(pairKey(a.id, b.id), makePair(a.id, b.id, overlap, belowGrid));
      }
    }
  }
  return [...reported.values()];
}
