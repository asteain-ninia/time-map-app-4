// 置いた頂点を隣の境へ入れる部品（`domain/editing/share-on-borders.ts`）の、入れない場合の検査。入る場合は
// `consistency-binding.share-on-border.test.tsx`。
//
//   npx vitest run src/ui/consistency-binding.share-on-border-limits.test.tsx

import { describe, expect, it } from 'vitest';

import { shareOnBorders } from '../domain/editing/share-on-borders';
import { asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';

import { Y, calendar, hist, leafOf, verts, type EntrySpec } from './fixtures-vanish-shape';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[]): EntrySpec => ({
  year, features: [leafOf(id, ring.map(([v]) => v))], vertices: verts(ring),
});
const B: readonly Pt[] = [['b1', 12, -5], ['b2', 20, -5], ['b3', 20, 15], ['b4', 12, 15]];
const touching = (lat: number, lon = 12): readonly Pt[] => [['a1', 0, 0], ['p', lon, lat], ['a4', 0, 10]];
const share = (histories: readonly FeatureHistory[], placed = ['p']): readonly FeatureHistory[] =>
  shareOnBorders(histories, placed.map(asVertexId), Y(1000), calendar, () => asVertexId('x'));
const ringsOf = (histories: readonly FeatureHistory[], i: number): readonly (readonly string[])[] =>
  histories[i]!.series.entries.map(({ anchor }) => {
    const [feature] = anchor.snapshot.features;
    return feature?.kind === 'leaf' ? feature.shape.rings[0]!.vertexIds.map(String) : [];
  });

describe('置いた頂点を隣の境へ入れる', () => {
  it('隣の角から目盛り 3 つ以内には入れず、4 つ離れていれば入れる', () => {
    const at = (cells: number) => [hist('A', [rec('A', 1000, touching(-5 + cells * 1e-7))]), hist('B', [rec('B', 1000, B)])];
    const near = at(3);
    expect(share(near)).toBe(near);
    expect(ringsOf(share(at(4)), 1)).toEqual([['b1', 'b2', 'b3', 'b4', 'p']]);
  });

  it('より新しい年に別の位置へ動く頂点は、その年と期間が重なる歴史の錨にだけ入れない', () => {
    const moved = [rec('A', 1000, touching(2)), rec('A', 1500, touching(4, 6))];
    const whole = [hist('A', moved), hist('B', [rec('B', 0, B)])];
    expect(share(whole)).toBe(whole);
    const cut = share([hist('A', moved), hist('B', [rec('B', 0, B), rec('B', 1500, B)])]);
    expect(ringsOf(cut, 1)).toEqual([['b1', 'b2', 'b3', 'b4'], ['b1', 'b2', 'b3', 'b4', 'p'], ['b1', 'b2', 'b3', 'b4']]);
  });

  it('編集した年の隣には乗らず、より新しい年の隣にだけ乗るなら、編集した年に隣の歴史の錨を増やさない', () => {
    // N の西の境は、1000 年に経度 20、1500 年からは経度 10。1200 年に置いた p は、1500 年からの境にだけ乗る。
    const west = (lon: number): readonly Pt[] => [['b1', lon, -5], ['b2', 30, -5], ['b3', 30, 15], ['b4', lon, 15]];
    const N = hist('N', [rec('N', 500, west(20)), rec('N', 1500, west(10))]);
    const after = share([hist('F', [rec('F', 1000, touching(5, 10))]), N]);
    expect(after[1]!.series.entries.map((e) => e.start.year)).toEqual([500, 1500]);
    expect(after[1]!.series.entries[0]).toBe(N.series.entries[0]);
    expect(ringsOf(after, 1)).toEqual([['b1', 'b2', 'b3', 'b4'], ['b1', 'b2', 'b3', 'b4', 'p']]);
  });

  it('入れると別の面と重なる頂点だけを除き、残りは入れる', () => {
    // C は B と同じ境（x=12）を、別の頂点で B の外側から持つ。q は境から目盛り 1 つ外れていて、B へ入れると C に掛かる。
    const a: readonly Pt[] = [['a1', 0, 0], ['p', 12, 2], ['a4', 0, 3]];
    const d: readonly Pt[] = [['d1', 14, 9], ['q', 11.9999999, 8], ['d2', 14, 8]];
    const c: readonly Pt[] = [['c1', 11, 6], ['c2', 12, 6], ['c3', 12, 10], ['c4', 11, 10]];
    const histories = [hist('A', [rec('A', 1000, a)]), hist('B', [rec('B', 1000, B)]), hist('C', [rec('C', 1000, c)]), hist('D', [rec('D', 1000, d)])];
    const both = share(histories, ['p', 'q']);
    const inB = ringsOf(both, 1)[0]!;
    expect(inB).toContain('p');
    // q は、B と C の両方へ入って境が揃うか、どちらにも入らないかのどちらか。
    expect(ringsOf(both, 2)[0]!.includes('q')).toBe(inB.includes('q'));
  });

  it('極の線の途中には入れない', () => {
    const cap: readonly Pt[] = [['c1', 0, 60], ['c2', 20, 60], ['c3', 20, 90], ['c4', 0, 90]];
    const pole = [hist('A', [rec('A', 1000, [['a1', 5, 70], ['p', 10, 90], ['a2', 4, 72]])]), hist('B', [rec('B', 1000, cap)])];
    expect(share(pole)).toBe(pole);
  });
});
