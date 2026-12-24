// 所属を変えた後の断面に、集約地物の下位領域の一覧を合わせる 1 本（`child-lists.ts`）。確定まで通した形は
// `ui/reparent/absent-destination.test.tsx`・`ui/merge/merge-absent-parent.test.tsx`。
//
//   npx vitest run src/domain/hierarchy/child-lists.test.ts

import { describe, expect, it } from 'vitest';

import { aggregate, fid, leafTile } from '../deletion/fixtures';
import { withParentId, type Feature } from '../feature';

import { resyncChildLists } from './child-lists';
import { validateHierarchy } from './validate';

const leaf = (id: string, parent?: string): Feature => leafTile(id, 0, 0, 10, 10, parent).feature;

function listOf(features: readonly Feature[], id: string): string[] | null {
  const f = features.find((x) => x.id === fid(id));
  return f?.kind === 'aggregate' ? f.childIds.map(String) : null;
}

describe('resyncChildLists', () => {
  it('断面に居ない下位領域 Q は、書かれた一覧に残す。下位領域の出入りが無ければ、書かれた地物をそのまま返す', () => {
    // 断面の順（S・R）は書かれた一覧の順と違う。
    const slice = [leaf('S', 'P'), aggregate('R', ['F'], 'P'), leaf('F', 'R'), aggregate('P', ['R', 'Q', 'S'])];
    const synced = resyncChildLists(slice, slice);
    expect(synced.features).toEqual(slice);
    synced.features.forEach((f, i) => expect(f).toBe(slice[i]));
    expect([...synced.changedIds]).toEqual([]);
    // 検査に渡す側は断面に居る下位領域だけで、食い違いと言われない。
    expect(listOf(synced.inSlice, 'P')).toEqual(['S', 'R']);
    expect(validateHierarchy(synced.inSlice).ok).toBe(true);
    expect(validateHierarchy(synced.features).ok).toBe(false);
  });

  it('出入りした下位領域だけを、外す・後ろへ足す', () => {
    const slice = [aggregate('P', ['A', 'Q', 'S']), leaf('A', 'P'), leaf('S', 'P'), leaf('N')];
    const next = [slice[0]!, withParentId(slice[1]!, undefined), slice[2]!, withParentId(slice[3]!, fid('P'))];
    const synced = resyncChildLists(slice, next);
    expect(listOf(synced.features, 'P')).toEqual(['Q', 'S', 'N']);
    expect([...synced.changedIds]).toEqual([fid('P')]);
  });

  it('この操作が消した下位領域は、断面に居ないものとして残さずに外す', () => {
    const slice = [aggregate('P', ['A', 'Q', 'S']), leaf('A', 'P'), leaf('S', 'P')];
    const synced = resyncChildLists(slice, [slice[0]!, slice[2]!]);
    expect(listOf(synced.features, 'P')).toEqual(['Q', 'S']);
  });

  it('全下位領域が断面に居ても、同じ下位領域なら書かれた並びを変えない', () => {
    const slice = [leaf('S', 'P'), leaf('A', 'P'), aggregate('P', ['A', 'S'])];
    const synced = resyncChildLists(slice, slice);
    expect(listOf(synced.features, 'P')).toEqual(['A', 'S']);
    expect(synced.features[2]).toBe(slice[2]);
    expect([...synced.changedIds]).toEqual([]);
    expect(listOf(synced.inSlice, 'P')).toEqual(['S', 'A']);
    expect(validateHierarchy(synced.inSlice).ok).toBe(true);
  });

  it('同数でも出入りがあれば断面の所属の並びへ書き換える', () => {
    const slice = [leaf('S', 'P'), leaf('A', 'P'), leaf('N'), aggregate('P', ['A', 'S'])];
    const next = [slice[0]!, withParentId(slice[1]!, undefined), withParentId(slice[2]!, fid('P')), slice[3]!];
    const synced = resyncChildLists(slice, next);
    expect(listOf(synced.features, 'P')).toEqual(['S', 'N']);
    expect([...synced.changedIds]).toEqual([fid('P')]);
    expect(validateHierarchy(synced.inSlice).ok).toBe(true);
  });

  it('全下位領域が断面に居るとき、重複と不足を同じ一覧と取り違えない', () => {
    const slice = [leaf('S', 'P'), leaf('A', 'P'), aggregate('P', ['A', 'A'])];
    const synced = resyncChildLists(slice, slice);
    expect(listOf(synced.features, 'P')).toEqual(['S', 'A']);
    expect([...synced.changedIds]).toEqual([fid('P')]);
    expect(validateHierarchy(synced.inSlice).ok).toBe(true);
  });
});
