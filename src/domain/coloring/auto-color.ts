// U33 auto-coloring orchestration (FR-100 / FR-101): turn an adjacency graph +
// palette + the set of auto-color-enabled area features into a deterministic
// "feature id -> {fill, selected}" color plan.
//
// HOW A TARGET GETS ITS COLOR (greedy graph coloring, in the graph's stable id
// order so the same graph + targets + palette always yield the same plan —
// 教訓 5.19 決定性):
//   1. A target that may KEEP its current fill keeps it when that fill is a
//      palette color used by neither an already-kept adjacent target nor an
//      adjacent manual feature (`keepFillById`).
//   2. Every other target takes the LOWEST palette index whose RESOLVED color
//      (palette.colorAtIndex: base colors first, deterministic derived colors
//      when they run out — FR-101 不足時の決定的派生色) is used by no already-colored
//      adjacent target and by no adjacent manual feature (`pinnedFillByNode`).
//      The comparison is on the color, not the index: a palette may repeat a
//      color, and a manual fill is not an index at all.
//      色が効く期間（色を書く年の歴史の錨から、その地物の次の歴史の錨まで）のほかの年に隣り合う面
//      （`periodNeighborsOf`）の色も避ける。期間の隣を避けるために進んでよい派生色の段は、色を書く年の隣を避けるのに
//      要る段の 1 つ先まで（`PERIOD_EXTRA_STEPS`。色の数が際限なく増えない）。そこまでに空きが無ければ、色を書く年の
//      隣と違う色のうち、同じ色で並ぶ期間が最も短い色（終わりの無い期間の件数、日数の順に比べ、同じなら番号の小さい色）。
//   3. The selected color is DERIVED from the fill via the single selection rule
//      (color-math.deriveSelectedColor — 通常色より明るく鮮やか, FR-101 / 教訓 5.30).
//
// SCOPE of coloring (FR-101):
//   - Only auto-color-enabled features are colored. Manual features keep their
//     color and are NOT in the plan (the caller leaves them untouched).
//   - 飛び地 (multi-piece areas) get ONE color: the plan is per feature id, never
//     per ring, so all pieces of a feature share its color (FR-101 / FR-21).
//   - 穴 (holes) are never filled: this plan only carries fill/selected colors for
//     the feature; the rendering unit applies them to territory rings only and
//     leaves holes transparent (spec §やらないこと, 契約で U19 と整合).
//
// PURITY (受け入れ基準6 / NFR 5.8): pure, deterministic, inputs unmutated.

import type { FeatureId } from '../ids';
import { type AdjacencyGraph, neighborsOf } from './adjacency';
import { deriveSelectedColor, parseHex, rgbToHex } from './color-math';
import { baseColorCount, colorAtIndex, type Palette } from './palette';

/** 色の表記ゆれ（大文字・3桁）を吸収した比較用の形。読めない文字列はそのまま。 */
export function canonicalColor(color: string): string {
  const rgb = parseHex(color);
  return rgb === null ? color : rgbToHex(rgb.r, rgb.g, rgb.b);
}

/** 保つ色を探すとき、基準色 1 色あたり何段の派生色まで調べるか（番号の上限 = 基準色数 × これ）。 */
const KEEP_SEARCH_STEPS = 32;

/** An empty pin map (the default: no manual fixed-colour neighbours to avoid). */
const NO_PINS: ReadonlyMap<FeatureId, string> = new Map();

/**
 * 期間の隣を避けるために、色を書く年の隣を避けるのに要る段より先へ進んでよい派生色の段の数。基準色が 6 色なら、
 * 期間の隣のために増える色は多くても 6 色。
 */
const PERIOD_EXTRA_STEPS = 1;

/** {@link computeColorPlan} が期間の隣を引く口の既定（期間の隣を見ない）。 */
const NO_PERIOD_NEIGHBORS: ReadonlyMap<FeatureId, readonly PeriodNeighbor[]> = new Map();

/**
 * 色が効く期間（色を書く年の歴史の錨から、その地物の次の歴史の錨まで）に、ある面と隣り合う面の記録 1 つ。
 * 色を書く年の隣（グラフの隣）と違い、避けきれないときは同じ色を許す。
 */
export interface PeriodNeighbor {
  /** 隣の面。 */
  readonly neighbor: FeatureId;
  /** 隣の記録の塗りの色。 */
  readonly fill: string;
  /** この塗り直しが隣の色も書く記録か。真なら、`fill` ではなく、隣に決まった色と比べる（まだ決まっていなければ比べない。隣の側が避ける）。 */
  readonly planned: boolean;
  /** 終わりの無い区間で隣り合うか。 */
  readonly forever: boolean;
  /** 終わりのある区間で隣り合う長さの合計（日数）。 */
  readonly days: number;
}

/** 同じ色で並ぶ期間の長さ。終わりの無い期間の件数を先に比べ、次に日数を比べる。 */
interface ClashCost {
  forever: number;
  days: number;
}

function costLess(a: ClashCost, b: ClashCost): boolean {
  return a.forever !== b.forever ? a.forever < b.forever : a.days < b.days;
}

/** The resolved colors for one auto-colored feature. */
export interface FeatureColorPlan {
  /** Logical palette index assigned by greedy coloring (>=0). */
  readonly colorIndex: number;
  /** The fill color (base or deterministically derived). */
  readonly fillColor: string;
  /** The selected color: fill made brighter & more vivid (single rule). */
  readonly selectedColor: string;
}

/** The full auto-coloring result: auto-color target id -> its color plan. */
export type ColorPlan = ReadonlyMap<FeatureId, FeatureColorPlan>;

/**
 * Compute the deterministic color plan for the auto-color targets in `graph`.
 *
 * @param graph     the normalized adjacency graph at the selected time.
 * @param palette   the resolved palette (base colors + deterministic expansion).
 * @param autoColorTargets the feature ids whose auto-color is enabled. Only these
 *                  are colored; manual / absent features are excluded (FR-101).
 * @param pinnedFillByNode the FIXED fill of every manual (non-target) node, so an
 *                  auto target never resolves to a manual neighbour's colour —
 *                  four-color回避 must hold across the auto/manual boundary too,
 *                  not just auto/auto (FR-101 規約). Defaults to none.
 * @param keepFillById 現在の色を **保ってよい** 自動配色の面の、いまの塗り色（バグ狩り
 *                  2026-11-08-4 の 1-6）。ここにある面は、その色がパレットの色で、隣のすでに決まった
 *                  面・手で塗った隣の色とぶつからない限り **そのまま保つ**（保てる面を先に決め、
 *                  残りを下の貪欲法で埋める）。ぶつかる面だけが変わる。渡さなければ（既定）従来どおり
 *                  全部を最小の番号から詰め直す（パレットが変わったとき・新しい面・自動配色を入れた面）。
 * @param periodNeighborsOf 色を保たずに決め直す面（`undecided`）について、色が効く期間に隣り合う面を返す口。色を保つ面を
 *                  決めた後に、決め直す面があるときだけ 1 度呼ぶ。渡さなければ色を書く年の隣だけを見る。
 * @returns a map from each target id to its {colorIndex, fillColor, selectedColor}.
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
  // 色の比べは全部、表記をそろえた形でする。そろえる処理（parseHex）は色の文字列ごとに
  // 1 回だけにし、パレットの番号ごとの色・選択色も 1 回だけ作る。面ごとに隣の色と
  // パレットの候補をそろえ直すと、5,000 面の格子で計画だけで 10〜16 ms かかった（B177）。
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
  // The canonical fill of each already-coloured auto target (its own greedy result),
  // so a later adjacent target avoids the concrete COLOUR — not merely the index —
  // which is also correct when a palette maps two indices to the same colour.
  const chosenCanonical = new Map<FeatureId, string>();
  // 1 回目: 現在の色を保てる面を先に決める（新しい面が先に空き色を取って、保てた面を押し出さない）。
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
      // 保つ色が「今のパレットから決定的に作れる色（基準色・派生色）」のどれかを調べる。前の塗り直しで
      // 大きい番号の派生色になっていることがあるので、探す上限は今の面の数に縛らない（GPT の審査）。
      if (keepIndexByFill === undefined) {
        keepIndexByFill = new Map();
        const limit = Math.max(baseColorCount(palette) * KEEP_SEARCH_STEPS, graph.nodes.length + 1);
        for (let i = 0; i < limit; i += 1) {
          const c = atIndex(i).canonical;
          if (!keepIndexByFill.has(c)) keepIndexByFill.set(c, i);
        }
      }
      const index = keepIndexByFill.get(keepCanonical);
      if (index === undefined) continue; // パレットの色でない（手で塗った色など）→ 詰め直す側へ。
      plan.set(id, { colorIndex: index, fillColor: keep, selectedColor: selectedOf(keep) });
      chosenCanonical.set(id, keepCanonical);
    }
  }
  // 決め直す面の、色が効く期間の隣（決め直す面があるときだけ引く）。
  const undecided = new Set<FeatureId>();
  for (const id of graph.nodes) if (autoColorTargets.has(id) && !plan.has(id)) undecided.add(id);
  const periodNeighbors =
    periodNeighborsOf !== undefined && undecided.size > 0 ? periodNeighborsOf(undecided) : NO_PERIOD_NEIGHBORS;
  const baseCount = Math.max(1, baseColorCount(palette));
  // Process in the graph's stable node order (教訓 5.19 決定性): each auto target
  // takes the LOWEST palette index whose RESOLVED fill is used by no already-
  // coloured auto neighbour and equals no adjacent manual (pinned) neighbour's fill.
  for (const id of graph.nodes) {
    if (!undecided.has(id)) continue; // 対象でない面と、1 回目で保つと決めた面。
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
    // The smallest index whose resolved colour is free. Derived colours advance
    // one step per block of baseCount indices, and a palette may repeat the same
    // base colour (the settings UI appends '#000000' per added slot), so the cap
    // must cover |forbidden| + 1 derivation steps, not |forbidden| + baseCount
    // indices — otherwise a duplicate-colour palette runs out of search range
    // while a free derived colour exists and adjacent features share a fill.
    const cap = (forbidden.size + 1) * baseCount;
    let index = 0;
    while (index < cap && forbidden.has(atIndex(index).canonical)) index += 1;
    // 期間の隣の色ごとの、同じ色で並ぶ長さ。色を書く年の隣と違う色のうち、これが最も短い色へ替える。
    const costs = clashCosts(periodNeighbors.get(id), chosenCanonical, canonical);
    let cost = costs?.get(atIndex(index).canonical);
    if (costs !== undefined && cost !== undefined) {
      // 探すのは、色を書く年の隣を避けるのに要った段の 1 つ先の段の終わりまで。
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
 * 期間の隣 `neighbors` の色ごとの、同じ色で並ぶ長さ（比べる色が 1 つも無ければ undefined）。この塗り直しが色を書く記録
 * （`planned`）は、隣に決まった色で数え、まだ決まっていない隣は数えない（後で決まる隣の側が、こちらの色を避ける）。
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

/**
 * Convenience: build the colorable set from features paired with their
 * auto-color flags, then compute the plan. Keeps the "only enabled features are
 * colored" rule single-sourced (FR-101).
 */
export function computeColorPlanFor(
  graph: AdjacencyGraph,
  palette: Palette,
  autoColorEnabledById: ReadonlyMap<FeatureId, boolean>,
): ColorPlan {
  const targets = new Set<FeatureId>();
  for (const [id, enabled] of autoColorEnabledById) {
    if (enabled) targets.add(id);
  }
  return computeColorPlan(graph, palette, targets);
}
