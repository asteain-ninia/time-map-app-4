// 書き置きから、ある年の角がほかの年に持つ呼び名を読む `vertexNamesOver`。
import { describe, expect, it } from 'vitest';
import { asVertexId, type VertexId } from './ids';
import { vertexNamesOver, type SnapMark } from './snap-mark';
import { getCalendar } from './time/calendar';
import { timePointYear as Y } from './time/time-point';

const calendar = getCalendar('gregorian');
const mark = (year: number, from: string, to: string, trackedBefore?: number | null): SnapMark => ({
  at: Y(year),
  from: asVertexId(from),
  to: asVertexId(to),
  ...(trackedBefore === undefined ? {} : { trackedBefore: trackedBefore === null ? null : Y(trackedBefore) }),
});
/** `at` の年に `id` と呼ばれる角の、`years` の年ごとの呼び名。 */
const names = (marks: readonly SnapMark[], id: string, at: number, years: readonly number[]): string[] => {
  const namesAt = vertexNamesOver(marks, new Set<VertexId>([asVertexId(id)]), Y(at), calendar);
  return years.map((year) => [...namesAt(Y(year))].map(String).sort().join(' '));
};

describe('vertexNamesOver', () => {
  it('動かした角は、その年から新しい番号でも、その年より前は旧番号でも呼ぶ', () => {
    const marks = [mark(1000, 'a', 'b', null), mark(3000, 'b', 'c', null)];
    expect(names(marks, 'a', 500, [500, 999, 1000, 2999, 3000])).toEqual(['a', 'a', 'a b', 'a b', 'a b c']);
    expect(names(marks, 'c', 3500, [3500, 3000, 2999, 1000, 999])).toEqual(['c', 'c', 'b c', 'b c', 'a b c']);
    expect(names(marks, 'b', 1000, [500, 1000, 3000])).toEqual(['a b', 'b', 'b c']);
  });

  it('2000年に1つになった2つの角は、前の年の片方からもう片方へ届かない（使い回す番号でも、新しい番号でも）', () => {
    const reused = [mark(2000, 'c', 'b', null)];
    expect(names(reused, 'b', 1000, [500, 1500, 2500])).toEqual(['b', 'b', 'b']);
    expect(names(reused, 'c', 1000, [500, 1500, 2500])).toEqual(['c', 'c', 'b c']);
    const minted = [mark(2000, 'b', 'v', null), mark(2000, 'c', 'v', null)];
    expect(names(minted, 'b', 1000, [1500, 2500])).toEqual(['b', 'b v']);
    // 1 つになった後の年からは、前の年のどちらの角でもある。
    expect(names(minted, 'v', 2500, [1500, 2000])).toEqual(['b c v', 'v']);
  });

  it('番号が戻る形と、同じ年に続く付け替えも、書き置きの順にたどる', () => {
    const back = [mark(1000, 'a', 'b', null), mark(2000, 'b', 'a', null)];
    expect(names(back, 'b', 1500, [500, 2500])).toEqual(['a b', 'a b']);
    expect(names(back, 'a', 2500, [2500, 3000])).toEqual(['a', 'a']);
    const sameYear = [mark(2000, 'a', 'b', null), mark(2000, 'b', 'c', null)];
    expect(names(sameYear, 'a', 1000, [1999, 2000])).toEqual(['a', 'a b c']);
    expect(names(sameYear, 'c', 2000, [1999, 2000])).toEqual(['a b c', 'c']);
  });

  it('分割の後に元の地物の側だけが元の番号へ戻る書き置きもたどる', () => {
    // 1500 年の分割が a を n に替え、3000 年に元の地物の側が a へ戻って d へ動く。
    const marks = [mark(1500, 'a', 'n', null), mark(3000, 'n', 'a', 1500), mark(3000, 'a', 'd', null)];
    expect(names(marks, 'n', 2000, [1000, 3000])).toEqual(['a n', 'a d n']);
  });

  it('別の頂点への吸着は、同じ角の呼び名に数えない', () => {
    expect(names([mark(2000, 'a', 'b')], 'a', 1000, [2500])).toEqual(['a']);
    expect(names([mark(2000, 'a', 'b')], 'b', 2500, [1000])).toEqual(['b']);
  });
});
