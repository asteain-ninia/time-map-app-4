// `applyPastEdit` の、長い系列の書き方（正規化しても変わらないと確かめて、替わる錨だけを書く。B490）が、系列の全部を並べ直す
// 書き方と同じ系列を返すこと。並びの壊れた系列（始まりが同じ・順が逆・id が重なる・終わりが次の始まりを越える）も含む。
//
//   npx vitest run src/domain/anchor-series.apply-past-edit.property.test.ts

import { fcSeed } from '../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  applyPastEdit,
  createAnchorEntry,
  normalizeSeries,
  positionAfter,
  resolveAt,
  withEntrySnapshot,
  withUniqueAnchorId,
  type AnchorEntry,
  type AnchorSeries,
  type Resolution,
} from './anchor-series';
import { makeAnchor } from './anchor-series.arbitraries';
import { getCalendar } from './time/calendar';
import { compare } from './time/normalized';
import { timePointYear, timePointYearMonth, type TimePoint } from './time/time-point';

const CAL = getCalendar('gregorian');

/** 書いた系列のすべてを並べ直す書き方（壊れた系列が通る処理経路と同じ規則）。 */
function editByNormalizing(series: AnchorSeries, at: TimePoint, make: (r: Resolution) => ReturnType<typeof makeAnchor>): AnchorSeries {
  const existing = series.entries.map((e) => compare(e.start, at, CAL) === 0).lastIndexOf(true);
  const target = series.entries[existing];
  if (target !== undefined) {
    const updated = withEntrySnapshot(target, make({ kind: 'present', entry: target }).snapshot);
    return normalizeSeries([...series.entries.filter((e) => e !== target), updated], CAL);
  }
  const effective = resolveAt({ entries: [...series.entries] }, at, CAL);
  const anchor = withUniqueAnchorId(series.entries, make(effective));
  return normalizeSeries(
    [...series.entries, createAnchorEntry(anchor, at, effective.kind === 'present' ? effective.entry.end : null)],
    CAL,
  );
}

const FLAWS = ['none', 'none', 'none', 'sameStart', 'reversed', 'sameId', 'overrun', 'backwards'] as const;

/** 4 年おきに錨のある系列。終わりは、無い・次の始まりちょうど・その手前（途切れ）を混ぜる。 */
const seriesArb = fc
  .record({
    ends: fc.array(fc.constantFrom('none', 'gapless', 'gap'), { minLength: 128, maxLength: 150 }),
    flaw: fc.constantFrom(...FLAWS),
    at: fc.nat(),
  })
  .map(({ ends, flaw, at }): AnchorSeries => {
    const entries: AnchorEntry[] = ends.map((end, i) =>
      createAnchorEntry(
        makeAnchor(i),
        timePointYear(i * 4),
        end === 'none' ? null : timePointYear(i * 4 + (end === 'gapless' ? 4 : 2)),
      ),
    );
    const k = 1 + (at % (entries.length - 1));
    const here = entries[k]!;
    if (flaw === 'sameStart') entries[k] = createAnchorEntry(here.anchor, entries[k - 1]!.start, here.end);
    if (flaw === 'reversed') entries.reverse();
    if (flaw === 'sameId') entries[k] = createAnchorEntry(entries[k - 1]!.anchor, here.start, here.end);
    if (flaw === 'overrun') entries[k - 1] = createAnchorEntry(entries[k - 1]!.anchor, entries[k - 1]!.start, timePointYear(k * 4 + 1));
    if (flaw === 'backwards') entries[k] = createAnchorEntry(here.anchor, here.start, here.start);
    return { entries };
  });

const editsArb = fc.array(
  fc.record({
    year: fc.integer({ min: -6, max: 620 }),
    month: fc.boolean(),
    // 使われている id（`a-<n>`）を渡して、一意な id への採番し直しも通す。
    seed: fc.integer({ min: 0, max: 200 }),
  }),
  { minLength: 1, maxLength: 12 },
);

describe('applyPastEdit の系列の書き方', () => {
  it('錨 10 本の正常な系列を並べ直さずに更新し、並びの判定を持ち越さない', () => {
    let reads = 0;
    const entries = Array.from({ length: 10 }, (_, i) => {
      const entry = createAnchorEntry(makeAnchor(i), timePointYear(i * 2));
      return { ...entry, get start() { reads += 1; return entry.start; } };
    });
    const edit = (year: number) => {
      const at = timePointYear(year);
      const make = () => makeAnchor(15);
      reads = 0;
      const actual = applyPastEdit({ entries }, at, make, CAL, 'userEdit');
      const work = reads;
      expect(actual).toEqual(editByNormalizing({ entries }, at, make));
      expect(Object.isFrozen(actual.entries)).toBe(false);
      return work;
    };
    expect(edit(0)).toBeLessThan(2 * entries.length);
    expect(edit(5)).toBeLessThan(2 * entries.length);
    entries.reverse();
    edit(4);
  });

  it('系列の全部を並べ直した結果と同じで、触らない錨は同じ物のまま、渡した系列は変わらない', () => {
    let fast = 0;
    let slow = 0;
    fc.assert(
      fc.property(seriesArb, editsArb, (initial, edits) => {
        let actual = initial;
        let expected = initial;
        for (const { year, month, seed } of edits) {
          const at = month ? timePointYearMonth(year, 1) : timePointYear(year);
          if (positionAfter(actual, at, CAL) === undefined) slow += 1;
          else fast += 1;
          const before = [...actual.entries];
          const seen: Resolution[] = [];
          const make = (r: Resolution) => {
            seen.push(r);
            return makeAnchor(seed);
          };
          // 2 つの書き方は同じ歴史の錨のオブジェクトから始め、変更しない歴史の錨が同じ
          // オブジェクトのままかも比較する。
          const reference = editByNormalizing(actual, at, make);
          const next = applyPastEdit(actual, at, make, CAL, 'userEdit');
          expect(seen[1]).toEqual(seen[0]);
          expect(next).toEqual(reference);
          next.entries.forEach((e, i) => {
            if (before.includes(reference.entries[i]!)) expect(e).toBe(reference.entries[i]);
          });
          expect(actual.entries).toEqual(before);
          expect(normalizeSeries(next.entries, CAL)).toEqual(next);
          expected = editByNormalizing(expected, at, make);
          actual = next;
          expect(actual).toEqual(expected);
          // 書き込み後の系列の参照結果も、並べ直した系列と同じ（キャッシュされた並びが
          // 古くならない）。
          for (const y of [year - 1, year, year + 1, 300]) {
            expect(resolveAt(actual, timePointYear(y), CAL)).toEqual(resolveAt({ entries: [...reference.entries] }, timePointYear(y), CAL));
          }
        }
      }),
      { numRuns: 120, seed: fcSeed(490) },
    );
    expect(fast).toBeGreaterThan(100);
    expect(slow).toBeGreaterThan(20);
  });
});
