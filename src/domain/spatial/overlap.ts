// 末端地物どうしの重なりの検出。
//
// 正の面積で重なる組を見つける。辺や頂点で接するだけなら重なりではない。重なりの判定は
// `settledIntersection` に任せ、結果が空でなければ重なりとみなす。
//
// 日付変更線の両側に分かれて保存された 2 つの面が地図の上では隣り合うことがあるので、
// 東西に 1 周ずらした形とも比べる。外接矩形の索引で近い組だけに絞り、各組は番号の小さい順に
// 1 回だけ返す。

import { coordinatesEqual, type WorldCoordinate } from '../coordinate';
import type { FeatureId } from '../ids';
import { idToString } from '../ids';
import { alignMultiPolygon, LONGITUDE_PERIOD, worldWrapReplicas, type WrapReplica } from '../geo/seam';
import { isOk, overlapIsBelowGrid, settledIntersection } from '../geometry/boolean-ops';
import { pointInPolygon, POINT_LOCATION } from '../geometry/index';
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
import { createBoundaryDisjointProof } from './disjoint-boundaries';

/** 排他判定に必要な項目だけに絞った末端地物の情報。 */
export interface TerminalShape {
  readonly id: FeatureId;
  /** 末端地物の形。輪の経度は連続した値。 */
  readonly shape: GeoMultiPolygon;
  /**
   * 世界を一周する輪を持つ面の土地（技術方針 §6.27）。あれば重なりはこちらで計算し、
   * `shape` は候補を絞る範囲にだけ使う（`./terminals` の `terminalShapeOf`）。
   */
  readonly world?: WorldArea;
}

/** 検出した重なり 1 件。順序なしの ID の組と、重なり領域そのものを持つ。 */
export interface OverlapPair {
  readonly a: FeatureId;
  readonly b: FeatureId;
  /** 重なった土地。離れた断片もすべて含み、空にはならない。 */
  readonly overlap: GeoMultiPolygon;
  /**
   * 重なりが、座標の目盛りより細い断片だけでできている印（`geometry/boolean-ops.ts` の
   * `overlapIsBelowGrid`）。どちらの面を削っても、丸めで残ることがある。
   *
   * 削れば消える形も多いので、検出はこの重なりも返し、解決の処理は残っている間は削り続ける。
   * 次の所では、重なりとして数えない。
   *
   * - 確定（`consistency/orchestrator.ts`）: 上限まで削っても残るとき、確定を断らない
   * - 読み込みの検査（`persistence/consistency.ts`）: 開いた書類の重なりとして挙げない
   * - 読み込みの修復（`ui/file-ops/repair-overlap-subtract.ts`）: 削った後に残っても断らない
   *
   * 目盛りより太い所が 1 か所でもあれば、この印は付かない。
   */
  readonly belowGrid?: true;
  /**
   * 世界を一周する輪を持つ面が入る組。`overlap` は西経 180 度から東経 180 度までの 1 周分で、
   * 座標の丸めだけでできる細い片は入らない。
   */
  readonly world?: true;
}

/** 重なりを計算した回数。候補の絞り込みが効いているかを、テストで確かめるために渡す。 */
export interface PredicateCounter {
  count: number;
}

export interface DetectOptions {
  /** 読み込み用: 境界から確実に離れる組だけ積を省く。 */
  readonly proveDisjointBeforeKernel?: boolean;
  /** 比べるときにずらす周の数。省略すると西・元・東の 3 つ。{0} だけなら日付変更線をまたがない。 */
  readonly seamTurns?: readonly number[];
  /** 任意の幾何判定呼び出し回数カウンター。絞り込みテストやベンチマークで使う。 */
  readonly counter?: PredicateCounter;
  /**
   * これらの地物を含む組だけを調べる。形が変わった面だけを渡せば、ほかの組を調べ直さずに済む。
   * 実データの全部の組を調べると、1 回に 1 秒かかる。空の集合なら何も調べない。
   */
  readonly onlyInvolving?: ReadonlySet<FeatureId>;
  /** 偽を返す組は調べない。`a` と `b` の並びは、返す組（{@link OverlapPair}）と同じである。 */
  readonly onlyPair?: (a: FeatureId, b: FeatureId) => boolean;
  /** 前に調べた組の結果（{@link createOverlapRecall}）。座標が同じ組は計算し直さない。 */
  readonly recall?: OverlapRecall;
}

/**
 * 組ごとに、最後に計算した重なりを記録しておくキャッシュ。年の切れ目を続けて調べる 1 回の検出の
 * 間だけ使う。重なりは 2 つの形の座標だけで決まるので、別のオブジェクトでも、輪の並びと座標が
 * 同じなら前回の結果を使える。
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
  /** `piece` が座標の目盛りより細い断片だけからなるか（{@link OverlapPair.belowGrid}）。 */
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
 * 形の経度を、日付変更線をまたいで連続した値に直す。保存された値のままだと、日付変更線をまたぐ約
 * 2 度の面（`[179, −179, …]`）が約 358 度の幅になり、候補を絞れず、重なりの計算も誤る。
 *
 * 形ごとに 1 回だけ計算して覚えておく。`TerminalShapeCache` は、変わっていない面に同じ
 * オブジェクトを返すので、続く年でも使える。返す値は書き換えないこと。
 */
export function seamContinuousShape(shape: GeoMultiPolygon): SeamContinuousShape {
  const known = continuousShapes.get(shape);
  if (known !== undefined) return known;
  const aligned = alignMultiPolygon(shape) as GeoMultiPolygon;
  // 点が動かなければ、元の形を使う。形ごとに覚えた値を、ほかの計算と共有できる。
  const moved = aligned.some((polygon, i) => polygon.some((ring, j) => ring.some((p, k) => !coordinatesEqual(p, shape[i]![j]![k]!))));
  const made: SeamContinuousShape = { shape: moved ? aligned : shape, bbox: multiPolygonBBox(aligned) };
  continuousShapes.set(shape, made);
  return made;
}

/** 連続した経度に直した形と、その外接矩形。頂点が無ければ外接矩形は undefined。 */
export interface SeamContinuousShape {
  readonly shape: GeoMultiPolygon;
  readonly bbox: BBox | undefined;
}

const continuousShapes = new WeakMap<GeoMultiPolygon, SeamContinuousShape>();

/** すべての輪を `turns` 周分ずらす。 */
function replicateShape(shape: GeoMultiPolygon, turns: number): GeoMultiPolygon {
  return shape.map((poly) =>
    poly.map((ring) => {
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
  /** `base` を `turns` 周分ずらした形。最初に必要になったときに {@link placedShape} が作る。 */
  shape: GeoMultiPolygon | undefined;
}

function placedShape(p: Placement): GeoMultiPolygon {
  p.shape ??= replicateShape(p.base, p.turns);
  return p.shape;
}

/**
 * {@link replicateShape}`(shape, turns)` の外接矩形を、形を作らずに求める。一定の値を足して
 * 丸めても大小の順は変わらないので、座標から計算した値とビット単位で一致する。
 */
function shiftedBBox(box: BBox, turns: number): BBox {
  const delta = turns * LONGITUDE_PERIOD;
  return { minX: box.minX + delta, minY: box.minY, maxX: box.maxX + delta, maxY: box.maxY };
}

// 集合演算の前に、重ならない組を除く判定。広い範囲に島が散らばる国の外接矩形は、実際には遠い多くの
// 地物と交わる。実データでは、候補の約 3 分の 1 と集合演算の時間の半分が、結果が空の組だった。
//
// 2 つの形の共通部分は、必ず外接矩形の共通部分 R の中に入る。どちらかの形が R に届かなければ
// 重ならない。「届く」は、次のどちらかが成り立つこととする。
//
// - 形のどれかの辺の外接矩形が R と交わる
// - R の角の 1 つが、形の外周の内側にある（R が形の中に完全に入る場合）
//
// 真を返しすぎても、計算が 1 回増えるだけである。穴は考えない。検出の結果が変わらないことは、
// `overlap.test.ts` が全部の組を調べる版と比べて確かめる。

/**
 * 2 つの外接矩形の共通部分。接しているだけなら、線や点になる。交わっていることを確かめてから
 * 呼ぶ。
 */
function bboxOverlapRect(a: BBox, b: BBox): BBox {
  return {
    minX: Math.max(a.minX, b.minX),
    minY: Math.max(a.minY, b.minY),
    maxX: Math.min(a.maxX, b.maxX),
    maxY: Math.min(a.maxY, b.maxY),
  };
}

/** 線分 p→q の外接矩形が `r` と交わるか（境界を含む）。 */
function edgeBoxMeetsRect(p: WorldCoordinate, q: WorldCoordinate, r: BBox): boolean {
  const minLon = p.lon < q.lon ? p.lon : q.lon;
  const maxLon = p.lon < q.lon ? q.lon : p.lon;
  if (minLon > r.maxX || maxLon < r.minX) return false;
  const minLat = p.lat < q.lat ? p.lat : q.lat;
  const maxLat = p.lat < q.lat ? q.lat : p.lat;
  return minLat <= r.maxY && maxLat >= r.minY;
}

/** 形 `mp` が矩形 `r` に届くか。重なりうる組を落とすことはない。 */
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
  // どの辺も `r` に届かないので、届くのは `r` が形の中に完全に入るときだけである。角を 1 つ調べれば
  // 分かる。
  const corner: WorldCoordinate = { lon: r.minX, lat: r.minY };
  for (const poly of mp) {
    const outer = poly[0];
    if (outer !== undefined && pointInPolygon(corner, [outer]) !== POINT_LOCATION.Outside) {
      return true;
    }
  }
  return false;
}

/** 末端地物の重なりをすべて見つける。各組は番号の順に 1 回だけ返す。 */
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

/** 調べる組の数と、いま何組目か（1 から数える）。±360° の複製は別の組と数える。 */
export interface OverlapProgress {
  readonly current: number;
  readonly total: number;
}

/**
 * {@link detectTerminalOverlaps} を、計算 1 回ごとに区切って進める版。大きな面では 1 つの年だけでも
 * 画面が止まって見えるので、確定の処理はこの区切りで画面に処理を譲り、進捗を表示する。
 */
export function* detectTerminalOverlapSteps(
  terminals: readonly TerminalShape[],
  options: DetectOptions = {},
): Generator<OverlapProgress, OverlapPair[], void> {
  const seamTurns = options.seamTurns ?? DEFAULT_SEAM_TURNS;
  const counter = options.counter;
  const onlyInvolving = options.onlyInvolving;
  const proveDisjoint = options.proveDisjointBeforeKernel === true ? createBoundaryDisjointProof() : undefined;

  // 比べる形の候補。元の位置と、東西に 1 周ずらしたもの。
  const placements: Placement[] = [];
  for (const t of terminals) {
    const { shape, bbox } = seamContinuousShape(t.shape);
    if (bbox === undefined) continue;
    placements.push({ id: t.id, turns: 0, base: shape, bbox, world: t.world, shape });
    for (const turns of seamTurns) {
      if (turns === 0) continue;
      placements.push({ id: t.id, turns, base: shape, bbox: shiftedBBox(bbox, turns), world: t.world, shape: undefined });
    }
  }

  const index = new SpatialIndex<number>();
  const entries: IndexEntry<number>[] = placements.map((p, i) => ({
    ref: i,
    minX: p.bbox.minX,
    minY: p.bbox.minY,
    maxX: p.bbox.maxX,
    maxY: p.bbox.maxY,
  }));
  index.bulkLoad(entries);

  // 番号の小さい地物の元の位置を基点に、相手の候補を探す。相手は 1 周ずらしたものも来るので、
  // 基点の側をずらす必要は無い。
  //
  // 広い面では、同じ組が相手の複数の候補で見つかる。最初の 1 つで打ち切ると、別の周の重なりが
  // 落ちるので、断片をすべて足し合わせてから 1 回だけ返す。
  //
  // 進みに全部の組の数を出せるように、外接矩形の届く組を先に並べる。
  const candidatePairs: { readonly a: Placement; readonly b: Placement; readonly overlapBox: BBox }[] = [];
  for (const a of placements) {
    if (a.turns !== 0) continue; // 元の位置の配置候補だけを基点にする。
    const aKey = idToString(a.id);
    const candidates = index.search(a.bbox);
    for (const cand of candidates) {
      const b = placements[cand.ref];
      if (b === undefined) continue;
      // 自分を 1 周ずらしたものは、同じ地物である。
      if (b.id === a.id) continue;
      // 各組を、番号の小さい側からだけ調べる。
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
      const overlapBox = bboxOverlapRect(a.bbox, b.bbox);
      // 外接矩形の共通部分が線か点なら、重なりに面積は無い。幅と高さが正なら、どんなに細くても
      // 計算する。
      if (overlapBox.minX >= overlapBox.maxX || overlapBox.minY >= overlapBox.maxY) continue;
      candidatePairs.push({ a, b, overlapBox });
    }
  }

  const accumulated = new Map<string, OverlapPair>();
  for (const [order, { a, b, overlapBox }] of candidatePairs.entries()) {
    const circles = a.world !== undefined || b.world !== undefined;
    const aShape = placedShape(a);
    const bShape = placedShape(b);
    // どちらかの形が共通の矩形に届かなければ重ならない。計算の重い集合演算を省く。
    if (!shapeReachesRect(aShape, overlapBox) || !shapeReachesRect(bShape, overlapBox)) {
      continue;
    }

    const recalled = options.recall?.last.get(placementKey(a, b));
    let piece: GeoMultiPolygon | undefined;
    let belowGrid: boolean;
    if (
      recalled !== undefined && recalled.worldA === a.world && recalled.worldB === b.world &&
      sameGeometry(recalled.a, aShape) && sameGeometry(recalled.b, bShape)
    ) {
      ({ piece, belowGrid } = recalled);
    } else {
      if (!circles && proveDisjoint?.(aShape,bShape) === true) continue;
      yield { current: order + 1, total: candidatePairs.length };
      if (counter !== undefined) counter.count += 1;
      piece = circles ? worldOverlapArea({ shape: aShape, world: a.world }, { shape: bShape, world: b.world }) : overlapArea(aShape, bShape);
      belowGrid = !circles && piece !== undefined && overlapIsBelowGrid(aShape, bShape, piece);
      options.recall?.last.set(placementKey(a, b), {
        a: aShape, b: bShape, worldA: a.world, worldB: b.world, piece, belowGrid,
      });
    }
    if (piece === undefined) continue; // 境界での接触または離れている状態なので重なりではない。

    const key = pairKey(a.id, b.id);
    const prior = accumulated.get(key);
    accumulated.set(
      key,
      prior === undefined
        ? { ...makePair(a.id, b.id, piece, belowGrid), ...(circles ? { world: true as const } : {}) }
        : makePair(prior.a, prior.b, [...prior.overlap, ...piece], prior.belowGrid === true && belowGrid),
    );
  }

  return [...accumulated.values()];
}

/**
 * 2 つの形の重なり。重ならないか、接するだけなら undefined。
 *
 * `intersection` ではなく `settledIntersection` を使う。`intersection` は、交点を目盛りへ丸めた
 * 形が検査に通らないと拒否する。それを「重ならない」とみなすと、横に細い片が出るだけで、
 * 100 平方度を超える重なりも見逃す。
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

/**
 * 一周の輪を持つ面が入る組の {@link overlapArea}。計算できない組は、確定前の検査
 * （`ui/world-circling-gate.ts`）で拒否する。
 */
function worldOverlapArea(a: WorldOrPlanar, b: WorldOrPlanar): GeoMultiPolygon | undefined {
  const area = ({ shape, world }: WorldOrPlanar): WorldArea => world ?? worldAreaOfPlanar(shape);
  const overlap = worldOverlap(area(a), area(b));
  return overlap === undefined || isMultiPolygonEmpty(overlap) ? undefined : overlap;
}

/**
 * 組のキー。番号の小さいほうを先にする。番号にはどんな文字も入りうるので、先頭の番号の長さも
 * 入れて、境目が 1 通りに決まるようにする。区切りの文字だけだと、違う組が同じキーになる。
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

/**
 * すべての組を調べる検出。候補の絞り込みが組を落とさないことを確かめるテストと、速さの比較に
 * 使う。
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

      let overlap: GeoMultiPolygon = EMPTY_MULTI_POLYGON;
      let belowGrid = true;
      for (const turns of seamTurns) {
        const shiftedB = turns === 0 ? bShape : replicateShape(bShape, turns);
        if (counter !== undefined) counter.count += 1;
        const piece = overlapArea(aShape, shiftedB);
        if (piece !== undefined) {
          // 複製ごとに見つかった重なりをすべて集める。片落としは禁止する。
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
