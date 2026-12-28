// その年における実効的な上位領域（B191）。上位領域がその年に存在しなければ、その年は最上位として扱う。
// 森（親子・根・先祖の探索）と深さが、同じ判定関数（`effectiveParentId`）で判定されることを固定する。

import { describe, expect, it } from 'vitest';

import { effectiveStateAt } from '../promotion/materialize-over-time';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { derivedDepth, derivedDepths } from './depth';
import { effectiveParentId } from './effective-parent';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_NEIGHBOUR,
  B191_PARENT,
  B191_RETURNED_YEAR,
  b191Root,
} from './fixtures-b191';
import { buildForest, directChildIds, walkToRoot } from './forest';

const calendar = getCalendar('gregorian');
const sliceAt = (year: number) => effectiveStateAt(b191Root(), timePointYear(year), calendar).features;
const childAt = (year: number) => sliceAt(year).find((f) => f.id === B191_CHILD)!;

describe('effectiveParentId — その年の実効の上位領域（B191）', () => {
  it('記録の所属は、上位領域が存在しない年も P のまま（材料の前提）', () => {
    expect(childAt(B191_ABSENT_YEAR).parentId).toBe(B191_PARENT);
    expect(sliceAt(B191_ABSENT_YEAR).some((f) => f.id === B191_PARENT)).toBe(false);
  });

  it('上位領域が存在しない年は最上位（undefined）、居る年はその id', () => {
    const present = (year: number) => new Set(sliceAt(year).map((f) => f.id));
    expect(effectiveParentId(childAt(B191_ABSENT_YEAR), present(B191_ABSENT_YEAR))).toBeUndefined();
    expect(effectiveParentId(childAt(B191_RETURNED_YEAR), present(B191_RETURNED_YEAR))).toBe(B191_PARENT);
  });

  it('所属の無い地物は、どの年も最上位', () => {
    const d = sliceAt(B191_RETURNED_YEAR).find((f) => f.id === B191_NEIGHBOUR)!;
    expect(effectiveParentId(d, new Set([B191_PARENT, B191_CHILD, B191_NEIGHBOUR]))).toBeUndefined();
  });
});

describe('森と深さ — その年に存在しない上位領域（B191）', () => {
  it('上位領域が存在しない年: 下位領域は森の根で、深さ 0', () => {
    const forest = buildForest(sliceAt(B191_ABSENT_YEAR));
    expect(forest.rootIds).toContain(B191_CHILD);
    expect(walkToRoot(forest, B191_CHILD)).toEqual({ cyclic: false, chain: [B191_CHILD], rootId: B191_CHILD });
    expect(derivedDepth(forest, B191_CHILD)).toBe(0);
    expect(derivedDepths(forest).get(B191_CHILD)).toBe(0);
  });

  it('上位領域が戻った年: 下位領域は P の下で、深さ 1', () => {
    const forest = buildForest(sliceAt(B191_RETURNED_YEAR));
    expect(forest.rootIds).not.toContain(B191_CHILD);
    expect(directChildIds(forest, B191_PARENT)).toEqual([B191_CHILD]);
    expect(walkToRoot(forest, B191_CHILD)).toEqual({
      cyclic: false,
      chain: [B191_CHILD, B191_PARENT],
      rootId: B191_PARENT,
    });
    expect(derivedDepth(forest, B191_CHILD)).toBe(1);
    expect(derivedDepths(forest).get(B191_CHILD)).toBe(1);
  });
});
