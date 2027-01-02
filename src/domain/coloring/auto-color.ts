// 自動配色の計画。隣接する面と同じ色にならないように、自動配色の面情報の色を決める。
// 同じ入力からは、いつも同じ結果になる。
//
// 1. いまの色を保てる面を先に決める。パレットの色で、もう決まった隣と手動の色の隣に同じ色が無ければ
//    保つ
// 2. 残りの面に、隣と違う色のうち番号のいちばん小さいものを割り当てる。番号ではなく色そのもので
//    比べる。パレットには同じ色が重なることがあり、手動の色には番号が無い
// 3. 選択時の色は `color-math.ts` の `deriveSelectedColor` で決める
//
// 年が変わってから隣になる面（`periodNeighborsOf`）の色もできるだけ避ける。ただし、そのために使う
// 派生色は {@link PERIOD_EXTRA_STEPS} 段先までにする。空きが無ければ、同じ色で隣り合う
// 期間がいちばん短い色を選ぶ。
//
// 飛び地を持つ面も 1 色にする。手動の色の面は計画に入れない。

import type { FeatureId } from '../ids';
import { type AdjacencyGraph, neighborsOf } from './adjacency';
import { deriveSelectedColor, parseHex, rgbToHex } from './color-math';
import { baseColorCount, colorAtIndex, type Palette } from './palette';

/** 比較用の色文字列に正規化する（大文字・3 桁などをそろえる）。読めない文字列はそのまま返す。 */
export function canonicalColor(color: string): string {
  const rgb = parseHex(color);
  return rgb === null ? color : rgbToHex(rgb.r, rgb.g, rgb.b);
}

/** 保つ色がパレットの色かを調べるとき、基準色ごとに何段目の派生色まで見るか。 */
const KEEP_SEARCH_STEPS = 32;

/** 空の固定色マップ。既定値であり、避けるべき手動配色の隣接面がないことを表す。 */
const NO_PINS: ReadonlyMap<FeatureId, string> = new Map();

/**
 * 別の年になって隣接する面と同じ色にならないよう、現在の隣接面を避けるのに必要な段から、さらに
 * 何段先の派生色まで使うか。大きくすると、色の数が増え続ける。
 */
const PERIOD_EXTRA_STEPS = 1;

/** 年が変わってから隣になる面を調べない。 */
const NO_PERIOD_NEIGHBORS: ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> = new Map();

/**
 * 色を書き込む歴史の錨から次の歴史の錨までの間に、隣接する面の記録。現在の隣接面と違い、
 * 避けきれなければ同じ色を許す。
 */
export interface PeriodNeighbor {
  /** 隣接する面情報。 */
  readonly neighbor: FeatureId;
  /** 隣接する記録の塗り色。 */
  readonly fill: string;
  /**
   * この再配色で、隣の色も書き込むか。真なら `fill` ではなく、決まった色と比べる。
   * まだ決まっていなければ比べず、後から決まる隣がこちらの色を避ける。
   */
  readonly planned: boolean;
  /** 終了のない区間で隣接するかどうか。 */
  readonly forever: boolean;
  /** 終了のある区間で隣接する長さの合計。単位は日数。 */
  readonly days: number;
}

/** 同じ色で隣接する期間の長さ。終了のない期間の件数を先に比較し、同じなら日数で比較する。 */
interface ClashCost {
  forever: number;
  days: number;
}

function costLess(a: ClashCost, b: ClashCost): boolean {
  return a.forever !== b.forever ? a.forever < b.forever : a.days < b.days;
}

/** 自動配色された 1 つの地物に対して解決された色情報。 */
export interface FeatureColorPlan {
  /** 貪欲法で割り当てられたパレットの論理番号。0 以上。 */
  readonly colorIndex: number;
  /** 塗り色。基準色または決定的に生成された派生色。 */
  readonly fillColor: string;
  /** 選択時の色。単一の規則で塗り色を明るく鮮やかにした色。 */
  readonly selectedColor: string;
}

/** 自動配色の結果全体。対象地物の ID から色計画へのマップ。 */
export type ColorPlan = ReadonlyMap<FeatureId, FeatureColorPlan>;

/**
 * 自動配色の面の色を決める。
 *
 * @param graph いま見ている年の隣接グラフ
 *
 * @param palette パレット
 *
 * @param autoColorTargets 自動配色の面
 *
 * @param pinnedFillByNode 手動の色の面の塗り。隣の自動配色の面が、この色を避ける
 *
 * @param keepFillById いまの色を保ってよい面の塗り。隣と同じにならない限り保つ。渡さなければ、
 * 全部の色を決め直す
 *
 * @param periodNeighborsOf 色を決め直す面について、年が変わってから隣になる面を返す関数。
 * 決め直す面があるときに 1 回だけ呼ぶ
 *
 * @returns 面ごとの色
 */
export function computeColorPlan(
  graph: AdjacencyGraph,
  palette: Palette,
  autoColorTargets: ReadonlySet<FeatureId>,
  pinnedFillByNode: ReadonlyMap<FeatureId, string> = NO_PINS,
  keepFillById: ReadonlyMap<FeatureId, string> = NO_PINS,
  periodNeighborsOf?: (undecided: ReadonlySet<FeatureId>) => ReadonlyMap<FeatureId, readonly PeriodNeighbor[]>,
): ColorPlan {
  const plan = new Map<FeatureId, FeatureColorPlan>();
  // 色の書き方をそろえるのは、色ごとに 1 回だけにする。面ごとに繰り返すと、5,000 面で 10 ミリ秒を
  // 超える。
  const canonicalCache = new Map<string, string>();
  const canonical = (color: string): string => {
    const hit = canonicalCache.get(color);
    if (hit !== undefined) return hit;
    const made = canonicalColor(color);
    canonicalCache.set(color, made);
    return made;
  };
  const selectedCache = new Map<string, string>();
  const selectedOf = (fill: string): string => {
    const hit = selectedCache.get(fill);
    if (hit !== undefined) return hit;
    const made = deriveSelectedColor(fill);
    selectedCache.set(fill, made);
    return made;
  };
  const byIndex: Array<{ fill: string; canonical: string }> = [];
  const atIndex = (index: number): { fill: string; canonical: string } => {
    const hit = byIndex[index];
    if (hit !== undefined) return hit;
    const fill = colorAtIndex(palette, index);
    const made = { fill, canonical: canonical(fill) };
    byIndex[index] = made;
    return made;
  };
  // もう決まった面の塗り。番号が違っても色が同じことがあるので、色で持つ。
  const chosenCanonical = new Map<FeatureId, string>();
  // 新しい面が先に空いた色を取って、維持できたはずの色が使えなくならないよう、色を維持できる面を
  // 先に決める。
  if (keepFillById.size > 0) {
    let keepIndexByFill: Map<string, number> | undefined;
    for (const id of graph.nodes) {
      if (!autoColorTargets.has(id)) continue;
      const keep = keepFillById.get(id);
      if (keep === undefined) continue;
      const keepCanonical = canonical(keep);
      let blocked = false;
      for (const neighbor of neighborsOf(graph, id)) {
        const chosen = chosenCanonical.get(neighbor);
        const pinned = pinnedFillByNode.get(neighbor);
        if (
          chosen === keepCanonical ||
          (pinned !== undefined && canonical(pinned) === keepCanonical)
        ) {
          blocked = true;
          break;
        }
      }
      if (blocked) continue;
      // 前の再配色で大きい番号の派生色が付いていることがあるので、いまの面の数では打ち切らない。
      if (keepIndexByFill === undefined) {
        keepIndexByFill = new Map();
        const limit = Math.max(baseColorCount(palette) * KEEP_SEARCH_STEPS, graph.nodes.length + 1);
        for (let i = 0; i < limit; i += 1) {
          const c = atIndex(i).canonical;
          if (!keepIndexByFill.has(c)) keepIndexByFill.set(c, i);
        }
      }
      const index = keepIndexByFill.get(keepCanonical);
      if (index === undefined) continue; // パレットの色でない（手動配色の色など）ため、割り当て直す側へ回す。
      plan.set(id, { colorIndex: index, fillColor: keep, selectedColor: selectedOf(keep) });
      chosenCanonical.set(id, keepCanonical);
    }
  }
  // 決め直す面情報について、色が有効な期間の隣接面を、決め直す面がある場合だけ取得する。
  const undecided = new Set<FeatureId>();
  for (const id of graph.nodes) if (autoColorTargets.has(id) && !plan.has(id)) undecided.add(id);
  const periodNeighbors =
    periodNeighborsOf !== undefined && undecided.size > 0 ? periodNeighborsOf(undecided) : NO_PERIOD_NEIGHBORS;
  const baseCount = Math.max(1, baseColorCount(palette));
  for (const id of graph.nodes) {
    if (!undecided.has(id)) continue; // 対象外の面、および 1 回目で色の維持を決めた面。
    const forbidden = new Set<string>();
    for (const neighbor of neighborsOf(graph, id)) {
      const assigned = chosenCanonical.get(neighbor);
      if (assigned !== undefined) {
        forbidden.add(assigned);
        continue;
      }
      const pinned = pinnedFillByNode.get(neighbor);
      if (pinned !== undefined) forbidden.add(canonical(pinned));
    }
    // 設定画面で枠を足すと同じ基準色が重なることがあるので、「避ける色の数 + 1」段の分まで探す。
    // それより少ないと、空いた派生色に届かないことがある。
    const cap = (forbidden.size + 1) * baseCount;
    let index = 0;
    while (index < cap && forbidden.has(atIndex(index).canonical)) index += 1;
    // 年が変わってから隣になる面の色ごとに、同じ色で隣り合う長さを計算する。いちばん短い色を選ぶ。
    const costs = clashCosts(periodNeighbors.get(id), chosenCanonical, canonical);
    let cost = costs?.get(atIndex(index).canonical);
    if (costs !== undefined && cost !== undefined) {
      const end = (Math.floor(index / baseCount) + 1 + PERIOD_EXTRA_STEPS) * baseCount;
      for (let i = index + 1; i < end && cost !== undefined; i += 1) {
        const candidate = atIndex(i).canonical;
        if (forbidden.has(candidate)) continue;
        const other = costs.get(candidate);
        if (other !== undefined && !costLess(other, cost)) continue;
        index = i;
        cost = other;
      }
    }
    const { fill: fillColor, canonical: fillCanonical } = atIndex(index);
    plan.set(id, { colorIndex: index, fillColor, selectedColor: selectedOf(fillColor) });
    chosenCanonical.set(id, fillCanonical);
  }
  return plan;
}

/**
 * 別の年になって隣接する面の色ごとに、同じ色で隣接する期間の長さを求める。比べる色が無ければ
 * `undefined`。
 */
function clashCosts(
  neighbors: readonly PeriodNeighbor[] | undefined,
  chosenCanonical: ReadonlyMap<FeatureId, string>,
  canonical: (color: string) => string,
): ReadonlyMap<string, ClashCost> | undefined {
  if (neighbors === undefined || neighbors.length === 0) return undefined;
  const costs = new Map<string, ClashCost>();
  for (const n of neighbors) {
    const color = n.planned ? chosenCanonical.get(n.neighbor) : canonical(n.fill);
    if (color === undefined) continue;
    let cost = costs.get(color);
    if (cost === undefined) {
      cost = { forever: 0, days: 0 };
      costs.set(color, cost);
    }
    if (n.forever) cost.forever += 1;
    cost.days += n.days;
  }
  return costs.size === 0 ? undefined : costs;
}
