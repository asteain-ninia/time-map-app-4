// M23: coloring の比べ方・論理の変異検査で生き残った、動きが変わる境目の固定。
// - 前後の隣り合いの差分判定: 引用する頂点の集合が増えて隣が増えた場合、
//   引用が総入れ替えで隣が消えた場合、地物が別の地物に替わった場合、
//   上位領域が替わって層が変わった場合は、どれも「同じ隣り合い」ではない。
// - 不整合な id（リング id に ':'）が前後どちらか一方だけにある場合は、
//   従来の構築に任せて落ちない。
// - 保つ色は、すでに決まった隣・手で塗った隣と同じ色なら保たない。
//   保つ色を探す範囲の外（基準色1色で32番）にある色は保たない。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { type Command } from '../command/command';
import { createCommandResult } from '../command/result';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { createShape, createTerritoryRing } from '../ring';

import { buildAdjacencyGraph } from './adjacency';
import {
  adjacencyBeforeFromDelta,
  buildAdjacencyFromLeaves,
} from './adjacency-from-features';
import { computeColorPlan } from './auto-color';
import { deriveSelectedColor } from './color-math';
import { colorAtIndex, createPalette, DEFAULT_PALETTE } from './palette';
import { composeWithRecolor, type FeatureColorPort } from './recolor-command';

const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const fid = (id: string): FeatureId => asFeatureId(id);

function leaf(id: string, vids: string[], parentId?: string, ringId = `r-${id}`): LeafFeature {
  const ring = createTerritoryRing(asRingId(ringId), vids.map((v) => asVertexId(v)));
  return createLeafFeature(
    fid(id),
    createBasicAttributes(id, 0, 0),
    color,
    createShape([ring]),
    parentId !== undefined ? { parentId: fid(parentId) } : {},
  );
}

/** 前後の隣り合いが同じか（差分判定の答えを、署名の比較で読む）。 */
function deltaEquals(before: readonly Feature[], after: readonly Feature[]): boolean {
  const current = buildAdjacencyFromLeaves(after);
  const previous = adjacencyBeforeFromDelta(before, after, current);
  return previous !== null && previous.signature === current.signature;
}

describe('coloring 変異検査の穴 — 前後の隣り合いの差分', () => {
  it('引用する頂点が増えて隣が増えたら、同じ隣り合いではない', () => {
    const b = leaf('B', ['x', 'm', 'n']);
    const before = [leaf('A', ['a', 'b', 'c']), b];
    const after = [leaf('A', ['x', 'a', 'b', 'c']), b];
    expect(deltaEquals(before, after)).toBe(false);
  });

  it('引用する頂点が総入れ替えで隣が消えたら、同じ隣り合いではない', () => {
    const b = leaf('B', ['x', 'm', 'n']);
    const before = [leaf('A', ['x', 'a', 'b']), b];
    const after = [leaf('A', ['y', 'c', 'd']), b];
    expect(deltaEquals(before, after)).toBe(false);
  });

  it('同じ形のまま地物が別の地物に替わったら、同じ隣り合いではない', () => {
    const shape = createShape([
      createTerritoryRing(asRingId('r-shared'), ['a', 'b', 'c'].map((v) => asVertexId(v))),
    ]);
    const mk = (id: string): LeafFeature =>
      createLeafFeature(fid(id), createBasicAttributes(id, 0, 0), color, shape);
    const b = leaf('B', ['x', 'm', 'n']);
    expect(deltaEquals([mk('A'), b], [mk('C'), b])).toBe(false);
  });

  it('同じ形のまま上位領域が替わって層が変わったら、同じ隣り合いではない', () => {
    const shape = createShape([
      createTerritoryRing(asRingId('r-a'), ['x', 'a', 'b'].map((v) => asVertexId(v))),
    ]);
    const inG = createLeafFeature(fid('A'), createBasicAttributes('A', 0, 0), color, shape, {
      parentId: fid('G'),
    });
    const top = createLeafFeature(fid('A'), createBasicAttributes('A', 0, 0), color, shape);
    const g = createAggregateFeature(fid('G'), createBasicAttributes('G', 0, 0), color);
    const b = leaf('B', ['x', 'm', 'n']);
    // 変更前は A が G の中、B が最上位で階層が異なり辺はない。変更後はどちらも最上位になり
    // 辺がある。
    expect(deltaEquals([inG, b, g], [top, b, g])).toBe(false);
  });

  it("リング id に ':' がある地物が前後どちらか一方だけにあっても落ちない", () => {
    const odd = leaf('A', ['x', 'a', 'b'], undefined, 'p:q');
    const plain = leaf('A', ['x', 'a', 'b']);
    const b = leaf('B', ['x', 'm', 'n']);
    expect(deltaEquals([odd, b], [plain, b])).toBe(true);
    expect(deltaEquals([plain, b], [odd, b])).toBe(true);
  });
});

describe('coloring 変異検査の穴 — 保つ色の衝突', () => {
  const a = fid('A');
  const b = fid('B');
  const graph = buildAdjacencyGraph([a, b], [{ a, b }]);
  const keep = colorAtIndex(DEFAULT_PALETTE, 2);

  it('隣り合う2面が同じ色を保とうとしたら、先の面だけが保つ', () => {
    const plan = computeColorPlan(
      graph,
      DEFAULT_PALETTE,
      new Set([a, b]),
      new Map(),
      new Map([
        [a, keep],
        [b, keep],
      ]),
    );
    expect(plan.get(a)?.fillColor).toBe(keep);
    expect(plan.get(b)).toBeDefined();
    expect(plan.get(b)?.fillColor).not.toBe(keep);
  });

  it('手で塗った隣と同じ色は保たない', () => {
    const plan = computeColorPlan(
      graph,
      DEFAULT_PALETTE,
      new Set([a]),
      new Map([[b, keep]]),
      new Map([[a, keep]]),
    );
    expect(plan.get(a)).toBeDefined();
    expect(plan.get(a)?.fillColor).not.toBe(keep);
  });

  it('保つ色を探す範囲の境目: 基準色1色で31番は保ち、32番は保たない', () => {
    const palette = createPalette('t', ['#4e79a7']);
    const alone = buildAdjacencyGraph([a], []);
    for (const [index, kept] of [
      [31, true],
      [32, false],
    ] as const) {
      const fill = colorAtIndex(palette, index);
      const plan = computeColorPlan(alone, palette, new Set([a]), new Map(), new Map([[a, fill]]));
      expect(plan.get(a)?.colorIndex).toBe(kept ? index : 0);
    }
  });
});

describe('coloring 変異検査の穴 — 塗り直しの変更判定', () => {
  it('塗り色が同じでも選択色が違えば、塗り直しで選択色を合わせる', () => {
    const a = fid('A');
    const fill = colorAtIndex(DEFAULT_PALETTE, 0);
    interface State {
      readonly colors: ReadonlyMap<string, ColorInfo>;
    }
    const baseline: State = {
      colors: new Map([['A', createColorInfo(true, fill, '#000000', '#000000')]]),
    };
    const port: FeatureColorPort<State> = {
      colorOf: (s, id) => s.colors.get(String(id)) ?? null,
      withColor: (s, id, next) => ({ colors: new Map(s.colors).set(String(id), next) }),
      autoColorEnabledById: () => new Map([[a, true]]),
    };
    const structural: Command<State> = {
      label: '構造変更',
      execute: (s) => ({ state: s, result: createCommandResult({ survived: [a] }) }),
      redo: (s) => ({ state: s, result: createCommandResult({ survived: [a] }) }),
      undo: (s) => ({ state: s, result: createCommandResult({ survived: [a] }) }),
    };
    const cmd = composeWithRecolor(
      structural,
      baseline,
      { previous: null, current: buildAdjacencyGraph([a], []) },
      { previous: DEFAULT_PALETTE, current: DEFAULT_PALETTE },
      port,
    );
    const after = cmd.execute(baseline).state;
    expect(after.colors.get('A')?.fillColor).toBe(fill);
    expect(after.colors.get('A')?.selectedColor).toBe(deriveSelectedColor(fill));
  });
});
