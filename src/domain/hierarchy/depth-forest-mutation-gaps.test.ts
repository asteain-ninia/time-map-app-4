// 森のたどり（子孫・末端の子孫）と深さの一括計算の境目を直接固定する（変異検査で見つけた穴）。
// 子孫は入力順の深さ優先で、自分自身は含めない。循環があっても有限で終わる。
//
//   npx vitest run src/domain/hierarchy/depth-forest-mutation-gaps.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';

import { DEPTH_UNDEFINED, derivedDepths, maxDerivedDepth } from './depth';
import { asAggregate, buildForest, descendantIds, leafDescendantIds } from './forest';

const leaf = (id: string, parent?: string): Feature => leafTile(id, 0, 0, 10, 10, parent).feature;
const ids = (list: readonly string[]): string[] => list.map(String);

// P の下に A・B、A の下に A1・A2、B の下に B1。入力順は木の順とずらす。
function tree(): Feature[] {
  return [
    leaf('B1', 'B'),
    aggregate('P', ['A', 'B']),
    leaf('A2', 'A'),
    aggregate('A', ['A1', 'A2'], 'P'),
    leaf('A1', 'A'),
    aggregate('B', ['B1'], 'P'),
  ];
}

describe('子孫の一覧', () => {
  it('入力順の深さ優先で、自分自身を含めない', () => {
    const forest = buildForest(tree());
    // P の直接の子は入力順で A・B。A の子は入力順で A2・A1。
    expect(ids(descendantIds(forest, fid('P')))).toEqual(['A', 'A2', 'A1', 'B', 'B1']);
    expect(ids(descendantIds(forest, fid('A')))).toEqual(['A2', 'A1']);
    expect(ids(descendantIds(forest, fid('B1')))).toEqual([]);
    expect(ids(descendantIds(forest, fid('居ない')))).toEqual([]);
  });

  it('末端の子孫は、下位領域を持たないものだけを同じ順で返す', () => {
    const forest = buildForest(tree());
    expect(ids(leafDescendantIds(forest, fid('P')))).toEqual(['A2', 'A1', 'B1']);
    expect(ids(leafDescendantIds(forest, fid('A')))).toEqual(['A2', 'A1']);
    expect(ids(leafDescendantIds(forest, fid('B1')))).toEqual([]);
  });

  it('循環があっても有限で終わり、同じ地物を二度出さない', () => {
    // A の親は B、B の親は A。C は A の下。
    const forest = buildForest([aggregate('A', ['B', 'C'], 'B'), aggregate('B', ['A'], 'A'), leaf('C', 'A')]);
    expect(ids(descendantIds(forest, fid('A')))).toEqual(['B', 'C']);
    expect(ids(descendantIds(forest, fid('B')))).toEqual(['A', 'C']);
    expect(ids(leafDescendantIds(forest, fid('A')))).toEqual(['C']);
  });

  it('自分を親に指す地物でも、自分自身は子孫に出ない', () => {
    const forest = buildForest([aggregate('A', ['A', 'C'], 'A'), leaf('C', 'A')]);
    expect(ids(descendantIds(forest, fid('A')))).toEqual(['C']);
  });
});

describe('集約地物への絞り込み', () => {
  it('集約地物だけをそのまま返し、それ以外は undefined', () => {
    const agg = aggregate('P', []);
    expect(asAggregate(agg)).toBe(agg);
    expect(asAggregate(leaf('L'))).toBeUndefined();
  });
});

describe('深さの一括計算', () => {
  it('全地物の深さを、根0・子は親+1で返す（入力順によらない）', () => {
    const depths = derivedDepths(buildForest(tree()));
    expect(Object.fromEntries([...depths].map(([k, v]) => [String(k), v]))).toEqual({
      P: 0,
      A: 1,
      B: 1,
      A1: 2,
      A2: 2,
      B1: 2,
    });
    expect(maxDerivedDepth(buildForest(tree()))).toBe(2);
  });

  it('循環の上と、循環からぶら下がる地物は深さ未定で、最大深さには数えない', () => {
    const features = [
      aggregate('A', ['B'], 'B'),
      aggregate('B', ['A'], 'A'),
      leaf('C', 'A'),
      aggregate('R', ['S']),
      leaf('S', 'R'),
    ];
    const forest = buildForest(features);
    const depths = derivedDepths(forest);
    expect(depths.get(fid('A'))).toBe(DEPTH_UNDEFINED);
    expect(depths.get(fid('B'))).toBe(DEPTH_UNDEFINED);
    expect(depths.get(fid('C'))).toBe(DEPTH_UNDEFINED);
    expect(depths.get(fid('R'))).toBe(0);
    expect(depths.get(fid('S'))).toBe(1);
    expect(maxDerivedDepth(forest)).toBe(1);
  });

  it('断面に居ない親を指す地物は最上位として深さ0、その子は1', () => {
    const forest = buildForest([leaf('C', 'P'), aggregate('P', ['C'], '居ない親')]);
    const depths = derivedDepths(forest);
    expect(depths.get(fid('P'))).toBe(0);
    expect(depths.get(fid('C'))).toBe(1);
    expect(maxDerivedDepth(forest)).toBe(1);
  });

  it('空の森と根だけの森では最大深さ0', () => {
    expect(maxDerivedDepth(buildForest([]))).toBe(0);
    expect(maxDerivedDepth(buildForest([leaf('A'), leaf('B')]))).toBe(0);
    expect(derivedDepths(buildForest([])).size).toBe(0);
  });
});
