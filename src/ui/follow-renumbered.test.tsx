// 確定で面情報に入った頂点を、より新しい年の隣の頂点へ替えるときの、替える・替えないの決まり（要件定義書 §4.7 の原則 9）。
// 画面の操作から見た動きは src/ui/consistency-binding.connect-new-borders.test.tsx で確かめる。
//
//   npx vitest run src/ui/follow-renumbered.test.tsx

import { describe, expect, it } from 'vitest';

import { followRenumbered } from '../domain/editing/follow-renumbered';
import type { ExistsDuring } from '../domain/editing/share-on-borders';
import { asVertexId } from '../domain/ids';

import { calendar, hist, leafOf, verts, Y, type EntrySpec } from './fixtures-vanish-shape';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[]): EntrySpec => ({ year, features: [leafOf(id, ring.map(([v]) => v))], vertices: verts(ring) });
const always: ExistsDuring = (_feature, start, end) => [{ start, end }];

describe('確定の前から同じ位置に頂点を持つ面', () => {
  const square = (corner: string): readonly Pt[] => [['x0', 0, 0], [corner, 10, 0], ['x2', 10, 10], ['x3', 0, 10]];
  const later = hist('M', [rec('M', 1500, [['k', 10, 0], ['m1', 20, 0], ['m2', 20, 10]])]);
  const after = [hist('X', [rec('X', 1000, square('v'))]), later];
  const follow = (before: readonly ReturnType<typeof hist>[]) =>
    followRenumbered(before, after, new Set([asVertexId('v')]), Y(1000), calendar, always);

  it('この確定で角の番号だけが替わったなら、より新しい年の隣の頂点へは替えない（FR-33）', () => {
    expect(follow([hist('X', [rec('X', 1000, square('x1'))]), later])).toEqual(after);
  });

  it('この確定で初めてその位置に角ができたなら、隣が頂点を持つ年から、隣の頂点へ替える', () => {
    const [x] = follow([hist('X', [rec('X', 1000, [['x0', 0, 0], ['x1', 9, 0], ['x2', 10, 10], ['x3', 0, 10]])]), later]);
    expect(x!.series.entries.map((e) => [e.start.year, e.anchor.snapshot.vertices.byId.has(asVertexId('k'))])).toEqual([[1000, false], [1500, true]]);
  });
});
