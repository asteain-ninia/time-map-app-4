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
 * @returns a map from each target id to its {colorIndex, fillColor, selectedColor}.
 */
export function computeColorPlan(
  graph: AdjacencyGraph,
  palette: Palette,
  autoColorTargets: ReadonlySet<FeatureId>,
  pinnedFillByNode: ReadonlyMap<FeatureId, string> = NO_PINS,
  keepFillById: ReadonlyMap<FeatureId, string> = NO_PINS,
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
  // Process in the graph's stable node order (教訓 5.19 決定性): each auto target
  // takes the LOWEST palette index whose RESOLVED fill is used by no already-
  // coloured auto neighbour and equals no adjacent manual (pinned) neighbour's fill.
  for (const id of graph.nodes) {
    if (!autoColorTargets.has(id)) continue;
    if (plan.has(id)) continue; // 1 回目で保つと決めた面。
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
    const cap = (forbidden.size + 1) * Math.max(1, baseColorCount(palette));
    let index = 0;
    while (index < cap && forbidden.has(atIndex(index).canonical)) index += 1;
    const { fill: fillColor, canonical: fillCanonical } = atIndex(index);
    plan.set(id, { colorIndex: index, fillColor, selectedColor: selectedOf(fillColor) });
    chosenCanonical.set(id, fillCanonical);
  }
  return plan;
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
