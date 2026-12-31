import { describe, expect, it, vi } from 'vitest';
import { appendSnapMark, appendSnapMarks, type SnapMark } from './snap-mark';
import { asVertexId } from './ids';
import { getCalendar } from './time/calendar';
import { timePointYear, timePointYearMonthDay } from './time/time-point';
import * as normalized from './time/normalized';

vi.mock('./time/normalized', async (importActual) => {
  const actual = await importActual<typeof import('./time/normalized')>();
  return { ...actual, normalize: vi.fn(actual.normalize) };
});

const cal = getCalendar('gregorian');
const at = timePointYear(1500);
const mark = (n: number): SnapMark => ({
  at, from: asVertexId('p-' + String(n)), to: asVertexId('q-' + String(n)),
  trackedBefore: null,
});

describe('付け替えの書き置きを同じ年にまとめて足す', () => {
  it('同じ年の6400件で時刻を6400回読み直さない', () => {
    const entries = Array.from({ length: 6400 }, (_, i) => mark(i));
    vi.mocked(normalized.normalize).mockClear();
    const actual = appendSnapMarks([], entries, cal);
    const calls = vi.mocked(normalized.normalize).mock.calls.length;
    expect(actual).toEqual(entries);
    expect(calls).toBeLessThan(10);
  });

  it('年の精度・印なし/null/年ありを区別し、同じ年の順と重複の扱いを保つ', () => {
    const old = [mark(0), { ...mark(1), at: timePointYear(1800) }];
    const additions = [
      { ...mark(0), at: timePointYearMonthDay(1500, 1, 1) },
      { ...mark(2), at: timePointYear(1300) },
      { at, from: mark(0).from, to: mark(0).to },
      { ...mark(0), trackedBefore: at },
      mark(3),
      { ...mark(4), at: timePointYear(1900) },
      mark(3),
    ];
    const expected = additions.reduce<readonly SnapMark[]>((list, m) => {
      // 独立の単純な参照: 同じ書き置きを除き、最初の後の年の手前へ足す。
      if (list.some((held) =>
        held.from === m.from && held.to === m.to && normalized.compare(held.at, m.at, cal) === 0 &&
        (held.trackedBefore == null || m.trackedBefore == null
          ? held.trackedBefore === m.trackedBefore
          : normalized.compare(held.trackedBefore, m.trackedBefore, cal) === 0))) return list;
      const index = list.findIndex((held) => normalized.compare(held.at, m.at, cal) > 0);
      return index < 0 ? [...list, m] : [...list.slice(0, index), m, ...list.slice(index)];
    }, old);
    expect(appendSnapMarks(old, additions, cal)).toEqual(expected);
    expect(appendSnapMark(old, mark(0), cal)).toBe(old);
  });

  it('新しい年の書き置きが30万件あっても、古い年の1件を足せる', () => {
    const later = timePointYear(2000);
    const existing = Array.from({ length: 300_000 }, (_, i) => ({ ...mark(i), at: later }));
    const addition = { ...mark(300_000), at: timePointYear(1000) };
    const actual = appendSnapMarks(existing, [addition], cal);
    expect(actual).toHaveLength(300_001);
    expect(actual[0]).toBe(addition);
    expect(actual[1]).toBe(existing[0]);
    expect(actual[300_000]).toBe(existing[299_999]);
  });

  it.each([
    {},
    { trackedBefore: null },
    { trackedBefore: timePointYear(1200) },
    { undoesSnap: true as const },
  ])('B1309: 区切り文字を持つ別々の頂点の組は失わず、本当に同じ書き置きだけ除く（%j）', (mode) => {
    const first: SnapMark = { at, from: asVertexId('a|b'), to: asVertexId('c'), ...mode };
    const second: SnapMark = { at, from: asVertexId('a'), to: asVertexId('b|c'), ...mode };
    for (const [a, b] of [[first, second], [second, first]] as const) {
      const duplicate = { ...b, at: timePointYearMonthDay(1500, 1, 1) };
      expect(appendSnapMarks([], [a, b, duplicate, a], cal)).toEqual([a, b]);
      const existing = [a];
      const added = appendSnapMarks(existing, [b, duplicate], cal);
      expect(added).toEqual([a, b]);
      expect(appendSnapMarks(added, [duplicate, a], cal)).toBe(added);
      expect(existing).toEqual([a]);
    }
  });
});
