// 時刻ごとの束の組み立て（`existingSlicesAtStarts`）を、素直な組み方と比べる（B177 の続き）。
//
// 素直な組み方: 歴史の錨の相異なる始まりの時刻ごとに、全部の系列を `resolveAt` で 1 本ずつ引き、その時刻に
// 効いている錨の地物と頂点を系列の順に並べ、存在するものに絞る（`existingSliceAt`）。
// 組み立てを速くしても（系列ごとの始まりの正規化を 1 回にする・頂点の表を読むときに組む）、束の地物と頂点
// （並びまで）・存在しない地物の id が同じ文字列になることを見る。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { existingSliceAt, firstOwnerHistories, recordedSliceAt, sliceVertexStore } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';

import { existingSlicesAtStarts } from './bundle';
import { aggregate, history, leafTile, randomHistories } from './fixtures';

const calendar = getCalendar('gregorian');

/** 並びまで比べるための写し（Map は入れた順の組の並び、Set は並びにする）。 */
function dump(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v instanceof Map ? ['<Map>', ...(v as Map<unknown, unknown>).entries()] : v instanceof Set ? ['<Set>', ...(v as Set<unknown>)] : v,
  );
}

/** 素直な組み方で、比べる中身を並べる。 */
function naive(histories: readonly FeatureHistory[]): unknown {
  const seen = new Set<string>();
  const slices: unknown[] = [];
  for (const h of firstOwnerHistories(histories)) {
    for (const { start } of h.series.entries) {
      const key = JSON.stringify(start);
      if (seen.has(key)) continue;
      seen.add(key);
      const slice = existingSliceAt(histories, start, calendar);
      const existing = new Set(slice.features.map((f) => f.id));
      const absentIds = new Set(
        recordedSliceAt(firstOwnerHistories(histories), start, calendar).features.map((f) => f.id).filter((id) => !existing.has(id)),
      );
      slices.push({ features: slice.features, absentIds, vertices: sliceVertexStore(slice) });
    }
  }
  return slices;
}

/** 本物の組み立ての結果を、{@link naive} と同じ形に並べる。 */
function actual(histories: readonly FeatureHistory[]): unknown {
  return existingSlicesAtStarts(histories, calendar).map((s) => ({ features: s.features, absentIds: s.absentIds, vertices: s.vertices() }));
}

/** 集約地物の子が自分の系列を持ち、始まりの年が系列ごとにずれる形（探針の小さい版）。 */
function nestedStaggered(): FeatureHistory[] {
  const out: FeatureHistory[] = [];
  const childIds: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const id = `c${String(i)}`;
    childIds.push(id);
    out.push(
      history(
        id,
        [0, 100, 200].map((base, a) => {
          const tile = leafTile(id, i * 20, 0, 10 + a, 10, 'P');
          return { year: base + (a > 0 ? i % 3 : 0), features: [tile.feature], vertices: tile.vertices };
        }),
      ),
    );
  }
  out.push(history('P', [{ year: 0, features: [aggregate('P', childIds)], vertices: [] }]));
  const loose = leafTile('L', 500, 0, 10, 10);
  out.push(history('L', [{ year: 50, end: 150, features: [loose.feature], vertices: loose.vertices }]));
  // 130 年は終わりだけの境目（どの錨も始まらないので、束が無い）。
  const short = leafTile('M', 600, 0, 10, 10);
  out.push(history('M', [{ year: 60, end: 130, features: [short.feature], vertices: short.vertices }]));
  return out;
}

describe('時刻ごとの束の組み立てを、素直な組み方と比べる（B177）', () => {
  it('集約地物の子が自分の系列を持ち、始まりの年が系列ごとにずれる形', () => {
    const histories = nestedStaggered();
    expect(dump(actual(histories))).toBe(dump(naive(histories)));
    // 相異なる始まりの時刻は 0・100・101・102・200・201・202・50・60 年の 9 つ（130 年は終わりだけ）。
    expect(existingSlicesAtStarts(histories, calendar)).toHaveLength(9);
  });

  it('下位領域の居ない年の集約地物は束に入れず、存在しない地物の id に並べる', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const histories = [
      history('P', [{ year: 1000, features: [aggregate('P', ['a'])], vertices: [] }]),
      history('a', [{ year: 1000, end: 1400, features: [a.feature], vertices: a.vertices }]),
      history('X', [{ year: 1500, features: [leafTile('X', 50, 0, 10, 10).feature], vertices: leafTile('X', 50, 0, 10, 10).vertices }]),
    ];
    const slices = existingSlicesAtStarts(histories, calendar);
    expect(slices.map((s) => [s.features.map((f) => String(f.id)), [...s.absentIds].map(String)])).toEqual([
      [['P', 'a'], []],
      [['X'], ['P']],
    ]);
  });

  it('でたらめに組んだ系列（並んでいない系列・同じ始まりの錨・「年」と「年 1 月」の書き分けを含む）', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 ** 31 - 1 }), (seed) => {
        const histories = randomHistories(seed);
        expect(dump(actual(histories))).toBe(dump(naive(histories)));
      }),
      { numRuns: 500 },
    );
  });

  it('頂点の表は何度読んでも同じ表', () => {
    for (const slice of existingSlicesAtStarts(nestedStaggered(), calendar)) expect(slice.vertices()).toBe(slice.vertices());
  });

  it('比べ方の確かめ: でたらめな系列は、並んでいない系列・同じ始まりの錨・書き分けた同じ時点を実際に作る', () => {
    let unsorted = 0;
    let tie = 0;
    let spelledTwice = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const histories = randomHistories(seed);
      const keysOfInstant = new Map<number, Set<string>>();
      for (const h of histories) {
        const starts = h.series.entries.map((e) => normalize(e.start, calendar) as number);
        if (starts.some((s, i) => i > 0 && s < starts[i - 1]!)) unsorted += 1;
        if (new Set(starts).size < starts.length) tie += 1;
        for (const e of h.series.entries) {
          const n = normalize(e.start, calendar) as number;
          const keys = keysOfInstant.get(n) ?? new Set<string>();
          keys.add(JSON.stringify(e.start));
          keysOfInstant.set(n, keys);
        }
      }
      if ([...keysOfInstant.values()].some((keys) => keys.size > 1)) spelledTwice += 1;
    }
    expect(unsorted).toBeGreaterThan(0);
    expect(tie).toBeGreaterThan(0);
    expect(spelledTwice).toBeGreaterThan(0);
  });
});
