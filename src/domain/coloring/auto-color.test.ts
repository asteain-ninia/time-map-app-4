import { describe, expect, it } from 'vitest';

import { asFeatureId, type FeatureId } from '../ids';
import { buildAdjacencyGraph, type AdjacencyEdge } from './adjacency';
import { computeColorPlan, computeColorPlanFor, type PeriodNeighbor } from './auto-color';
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

describe('auto-color: 番号は空いているいちばん小さいものを取る（色数を無駄にしない）', () => {
  it('隣り合わない面は同じ番号・同じ色でよい', () => {
    // f0-f1 だけが隣り合い、f2 は離れている。f0=0、f1=1、f2=0。
    const g = graphOf(3, [[0, 1]]);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, allNodes(3));
    expect(plan.get(f(0))?.colorIndex).toBe(0);
    expect(plan.get(f(1))?.colorIndex).toBe(1);
    expect(plan.get(f(2))?.colorIndex).toBe(0);
    expect(plan.get(f(2))?.fillColor).toBe(plan.get(f(0))?.fillColor);
  });

  it('互いに隣り合う 6 面は、番号 0〜5 を 1 つずつ使う（番号を飛ばさない）', () => {
    const edges: Array<[number, number]> = [];
    for (let i = 0; i < 6; i += 1) {
      for (let j = i + 1; j < 6; j += 1) edges.push([i, j]);
    }
    const plan = computeColorPlan(graphOf(6, edges), DEFAULT_PALETTE, allNodes(6));
    const indices = [0, 1, 2, 3, 4, 5].map((i) => plan.get(f(i))?.colorIndex);
    expect([...indices].sort()).toEqual([0, 1, 2, 3, 4, 5]);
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

describe('auto-color: 手で塗る面（対象でない面）を挟むとき（FR-101）', () => {
  it('対象でない面は計画に入らず、それを挟んで隣り合わない対象どうしは同じ番号でよい', () => {
    const g = graphOf(3, [[0, 1], [1, 2]]);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, new Set<FeatureId>([f(0), f(2)])); // f1 は手塗り
    expect(plan.has(f(1))).toBe(false);
    expect(plan.get(f(0))?.colorIndex).toBe(0);
    expect(plan.get(f(2))?.colorIndex).toBe(0);
  });

  it('対象どうしが隣り合っていれば、その先に手塗りの面があっても色を分ける', () => {
    // f0-f1 はどちらも対象で隣り合う。f1-f2 も隣り合うが f2 は手塗り。
    const g = graphOf(3, [[0, 1], [1, 2]]);
    const plan = computeColorPlan(g, DEFAULT_PALETTE, new Set<FeatureId>([f(0), f(1)]));
    expect(plan.get(f(0))?.fillColor).not.toBe(plan.get(f(1))?.fillColor);
  });
});

describe('auto-color: determinism (受け入れ基準2)', () => {
  it('same inputs -> identical plan', () => {
    const g = graphOf(4, [[0, 1], [1, 2], [2, 3], [3, 0]]);
    const a = computeColorPlan(g, DEFAULT_PALETTE, allNodes(4));
    const b = computeColorPlan(g, DEFAULT_PALETTE, allNodes(4));
    expect([...a.entries()]).toEqual([...b.entries()]);
  });

  it('辺を渡す順が違っても、同じ計画になる', () => {
    const a = computeColorPlan(graphOf(4, [[0, 1], [1, 2], [2, 3]]), DEFAULT_PALETTE, allNodes(4));
    const b = computeColorPlan(graphOf(4, [[2, 3], [1, 2], [0, 1]]), DEFAULT_PALETTE, allNodes(4));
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

describe('computeColorPlan — 色が効く期間の隣（FR-101）', () => {
  const color = (i: number): string => colorAtIndex(DEFAULT_PALETTE, i);
  const base = DEFAULT_PALETTE.baseColors.length;
  const neighbor = (id: FeatureId, fill: string, days: number, extra: Partial<PeriodNeighbor> = {}): PeriodNeighbor =>
    ({ neighbor: id, fill, planned: false, forever: false, days, ...extra });
  /** 面 0 の期間の隣を `list` にして、面 0 だけを決め直す。 */
  const planFor = (list: readonly PeriodNeighbor[], edges: ReadonlyArray<[number, number]> = [], pinned = new Map<FeatureId, string>()) =>
    computeColorPlan(graphOf(2, edges), DEFAULT_PALETTE, new Set([f(0)]), pinned, new Map(), () => new Map([[f(0), list]]));

  it('期間の隣の色を避けて、空いている最小の番号の色を取る', () => {
    expect(planFor([neighbor(f(9), color(0), 10)]).get(f(0))?.colorIndex).toBe(1);
    expect(planFor([neighbor(f(9), color(0), 10), neighbor(f(8), color(1).toUpperCase(), 10)]).get(f(0))?.colorIndex).toBe(2);
  });

  it('色を書く年の隣の色は、期間の隣がどうであっても取らない', () => {
    const everything = Array.from({ length: base * 2 }, (_, i) => neighbor(f(9), color(i), i === 1 ? 1 : 1000));
    // 番号 1 が最も短いが、色を書く年の隣（手動の色）と同じなので、次に短い番号 3 を取る。
    const list = everything.map((n, i) => (i === 3 ? { ...n, days: 5 } : n));
    expect(planFor(list, [[0, 1]], new Map([[f(1), color(1)]])).get(f(0))?.colorIndex).toBe(3);
  });

  it('基準色が全部ふさがれば 1 段先の派生色を取り、そこもふさがれば同じ色で並ぶ期間が最も短い色を取る', () => {
    const baseOnly = Array.from({ length: base }, (_, i) => neighbor(f(9), color(i), 100));
    expect(planFor(baseOnly).get(f(0))?.colorIndex).toBe(base);
    const both = Array.from({ length: base * 2 }, (_, i) => neighbor(f(9), color(i), i === 4 ? 30 : 100));
    expect(planFor(both).get(f(0))?.colorIndex).toBe(4);
    // 同じ長さなら番号の小さい色。
    expect(planFor(both.map((n) => ({ ...n, days: 100 }))).get(f(0))?.colorIndex).toBe(0);
  });

  it('終わりの無い期間の隣は、日数がどれだけ長い隣よりも重く数える', () => {
    const list = Array.from({ length: base * 2 }, (_, i) =>
      i === 2 ? neighbor(f(9), color(i), 1_000_000) : neighbor(f(9), color(i), 0, { forever: true }));
    expect(planFor(list).get(f(0))?.colorIndex).toBe(2);
  });

  it('同じ色の隣が複数あれば、長さを合計して比べる', () => {
    const list = [
      ...Array.from({ length: base * 2 }, (_, i) => neighbor(f(9), color(i), i === 2 ? 40 : i === 5 ? 60 : 100)),
      neighbor(f(8), color(2), 40),
    ];
    expect(planFor(list).get(f(0))?.colorIndex).toBe(5);
  });

  it('この塗り直しが色を書く隣（planned）は、決まった色で数え、まだ決まっていなければ数えない', () => {
    // 面 0 と面 1 は色を書く年には隣り合わず、期間の途中から隣り合う。どちらも決め直す。
    const graph = graphOf(2, []);
    const plan = computeColorPlan(graph, DEFAULT_PALETTE, allNodes(2), new Map(), new Map(), () =>
      new Map([
        [f(0), [neighbor(f(1), color(0), 10, { planned: true })]],
        [f(1), [neighbor(f(0), color(0), 10, { planned: true })]],
      ]));
    // 面 0 は先に決まるので番号 0。面 1 は面 0 の決まった色を避ける。
    expect([plan.get(f(0))?.colorIndex, plan.get(f(1))?.colorIndex]).toEqual([0, 1]);
  });

  it('色を保つ面は、期間の隣と同じ色でも保つ。決め直す面が無ければ期間の隣を引かない', () => {
    let asked = 0;
    const plan = computeColorPlan(
      graphOf(1, []), DEFAULT_PALETTE, allNodes(1), new Map(), new Map([[f(0), color(0)]]),
      () => {
        asked += 1;
        return new Map([[f(0), [neighbor(f(9), color(0), 10)]]]);
      },
    );
    expect([plan.get(f(0))?.colorIndex, asked]).toEqual([0, 0]);
  });

  it('期間の隣を引く口には、決め直す面だけを渡す', () => {
    const seen: FeatureId[][] = [];
    // 面 0 は色を保ち、面 1 は面 0 と同じ色なので決め直す。
    computeColorPlan(
      graphOf(2, [[0, 1]]), DEFAULT_PALETTE, allNodes(2), new Map(),
      new Map([[f(0), color(0)], [f(1), color(0)]]),
      (undecided) => {
        seen.push([...undecided]);
        return new Map();
      },
    );
    expect(seen).toEqual([[f(1)]]);
  });
});
