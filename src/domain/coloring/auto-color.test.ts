import { describe, expect, it } from 'vitest';

import { asFeatureId, type FeatureId } from '../ids';
import { buildAdjacencyGraph, type AdjacencyEdge } from './adjacency';
import { computeColorPlan, computeColorPlanFor } from './auto-color';
import { deriveSelectedColor } from './color-math';
import { DEFAULT_PALETTE, colorAtIndex, createPalette } from './palette';

function f(n: number): FeatureId {
  return asFeatureId(`f${String(n).padStart(2, '0')}`);
}

function graphOf(nodeCount: number, edges: ReadonlyArray<[number, number]>) {
  const nodes: FeatureId[] = [];
  for (let i = 0; i < nodeCount; i += 1) nodes.push(f(i));
  const adjEdges: AdjacencyEdge[] = edges.map(([a, b]) => ({ a: f(a), b: f(b) }));
  return buildAdjacencyGraph(nodes, adjEdges);
}

function allNodes(nodeCount: number): ReadonlySet<FeatureId> {
  const s = new Set<FeatureId>();
  for (let i = 0; i < nodeCount; i += 1) s.add(f(i));
  return s;
}

describe('auto-color: plan resolves index -> palette color + selected color', () => {
  it('assigns base palette colors and derives the selected color (FR-101)', () => {
    const g = graphOf(2, [[0, 1]]);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, allNodes(2));
    const p0 = plan.get(f(0));
    const p1 = plan.get(f(1));
    expect(p0?.fillColor).toBe(colorAtIndex(DEFAULT_PALETTE, 0));
    expect(p1?.fillColor).toBe(colorAtIndex(DEFAULT_PALETTE, 1));
    expect(p0?.selectedColor).toBe(deriveSelectedColor(colorAtIndex(DEFAULT_PALETTE, 0)));
  });

  it('adjacent features get different fill colors (隣接同色ゼロ)', () => {
    const g = graphOf(3, [[0, 1], [1, 2], [0, 2]]);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, allNodes(3));
    const colors = new Set([
      plan.get(f(0))?.fillColor,
      plan.get(f(1))?.fillColor,
      plan.get(f(2))?.fillColor,
    ]);
    expect(colors.size).toBe(3);
  });

  it('degenerate clique beyond base colors still has no adjacent-same fill', () => {
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < 8; i += 1) {
      for (let j = i + 1; j < 8; j += 1) edges.push([i, j]);
    }
    const g = graphOf(8, edges);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, allNodes(8));
    const fills = new Set<string>();
    for (let i = 0; i < 8; i += 1) {
      const fill = plan.get(f(i))?.fillColor;
      expect(fill).toBeDefined();
      if (fill !== undefined) fills.add(fill);
    }
    // a full clique => every fill distinct (some are derived colors).
    expect(fills.size).toBe(8);
  });
});

describe('auto-color: only auto-color targets are colored (FR-101)', () => {
  it('manual features are excluded from the plan', () => {
    const g = graphOf(3, [[0, 1], [1, 2]]);
    const enabled = new Map<FeatureId, boolean>([
      [f(0), true],
      [f(1), false], // manual
      [f(2), true],
    ]);
    const plan = computeColorPlanFor(g, DEFAULT_PALETTE, enabled);
    expect(plan.has(f(1))).toBe(false);
    expect(plan.has(f(0))).toBe(true);
    expect(plan.has(f(2))).toBe(true);
  });
});

describe('auto-color: determinism (受け入れ基準2)', () => {
  it('same inputs -> identical plan', () => {
    const g = graphOf(4, [[0, 1], [1, 2], [2, 3], [3, 0]]);
    const a = computeColorPlan(g, DEFAULT_PALETTE, allNodes(4));
    const b = computeColorPlan(g, DEFAULT_PALETTE, allNodes(4));
    expect([...a.entries()]).toEqual([...b.entries()]);
  });
});

// GPT の審査（4 回目の 1-6）: 基準色 1 色のパレットで互いに隣り合う 4 面を 0〜3 番（派生色）に塗り、3 番の面を
// 残して他を消すと、保つ色の探索上限が小さすぎて「パレットの外」と見なし、基準色へ変えていた。
describe('computeColorPlan — 派生色も保つ（keepFillById）', () => {
  it('3 番の派生色の面だけが残っても、衝突がないので色を変えない', () => {
    const ids = ['a', 'b', 'c', 'd'].map((k) => asFeatureId(k));
    const palette = { theme: 't', baseColors: ['#4e79a7'] };
    const edges: AdjacencyEdge[] = [];
    for (let i = 0; i < 4; i += 1) for (let j = i + 1; j < 4; j += 1) edges.push({ a: ids[i]!, b: ids[j]! });
    const full = computeColorPlan(buildAdjacencyGraph(ids, edges), palette, new Set(ids));
    const d = ids[3]!;
    expect(full.get(d)!.colorIndex).toBe(3);
    const keepFill = full.get(d)!.fillColor;
    const alone = computeColorPlan(
      buildAdjacencyGraph([d], []),
      palette,
      new Set([d]),
      new Map(),
      new Map([[d, keepFill]]),
    );
    expect(alone.get(d)!.fillColor).toBe(keepFill);
  });
});

describe('computeColorPlan — 同色が重なったパレットと表記ゆれ', () => {
  it('基準色が全部同じでも、互いに隣り合う 4 面は派生色で分かれる', () => {
    const palette = createPalette('dup', ['#ff0000', '#ff0000', '#ff0000']);
    const edges: Array<[number, number]> = [[0,1],[0,2],[0,3],[1,2],[1,3],[2,3]];
    const plan = computeColorPlan(graphOf(4, edges), palette, allNodes(4));
    const fills = [0,1,2,3].map((i) => plan.get(f(i))?.fillColor);
    expect(new Set(fills).size).toBe(4);
  });

  it('手で塗った隣の色が大文字・3桁表記でも、同じ色を避ける', () => {
    const g = graphOf(2, [[0, 1]]);
    for (const pinned of ['#4E79A7', '#f00']) {
      const palette = pinned === '#f00' ? createPalette('t', ['#ff0000', '#00ff00']) : DEFAULT_PALETTE;
      const plan = computeColorPlan(g, palette, new Set([f(0)]), new Map([[f(1), pinned]]));
      expect(plan.get(f(0))?.fillColor.toLowerCase()).not.toBe(pinned === '#f00' ? '#ff0000' : '#4e79a7');
    }
  });
});
