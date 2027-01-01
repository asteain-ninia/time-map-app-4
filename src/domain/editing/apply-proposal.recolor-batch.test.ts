// 色の書き込みをまとめて行う `rewriteFeatureColorsAtTime` が、1 件ずつ `rewriteFeatureColorAtTime`
// を重ねたのと同じ系列を返すことの検査（4 回目のバグ狩りの 1-2）。
//
// まとめ書きは「どの系列に書くか」を元の系列の並びで 1 度だけ探し、同じ系列への書き込みを並びの
// 順に重ねる。これが 1 件ずつ（書くたびに探し直す）と同じになるのは、色だけの書き込みがその年に
// 効いている錨の地物の顔ぶれを変えないから。探し方（持ち主の系列・その年に居ないので書かない）と、同じ地物に 2 度書く形・錨の差し込みと書き替えの両方を揃えて比べる。
// 地物が居ない年には、どちらの入口でも何も書かない（空の歴史の錨を足さない。B412）。

import { describe, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  referencedVertexIds,
  type Feature,
} from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import * as records from './containing-history';
import {
  colorWriteSpans,
  rewriteFeatureColorAtTime,
  rewriteFeatureColorsAtTime,
  type FeatureColorWrite,
} from './recolor-at-time';

const calendar = getCalendar('gregorian');

function color(fill: string): ColorInfo {
  return createColorInfo(true, fill, fill, '#0d0d0d');
}

function leaf(id: string, parent?: string): Feature {
  const vids = [0, 1, 2].map((k) => asVertexId(`${id}-v${String(k)}`));
  return createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color('#90caf9'),
    createShape([createTerritoryRing(asRingId(`${id}-r`), vids)]),
    parent === undefined ? {} : { parentId: asFeatureId(parent) },
  );
}

function verticesOf(features: readonly Feature[]): ReturnType<typeof createVertexStore> {
  return createVertexStore(
    [...new Set(features.flatMap((f) => referencedVertexIds(f)))].map((v, i) =>
      createVertex(v, { lon: i, lat: 0 }),
    ),
  );
}

function entry(
  anchorId: string,
  features: readonly Feature[],
  start: number,
  end: number | null = null,
): AnchorEntry {
  return createAnchorEntry(
    createAnchor(asAnchorId(anchorId), createAnchorSnapshot([...features], verticesOf(features))),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
}

function history(owner: string, entries: AnchorEntry[]): FeatureHistory {
  return { featureId: asFeatureId(owner), series: { entries } };
}

/**
 * 探し方の全部の場合を含む系列の並び。
 * - A・B: 自分の系列を持つ面（0 年に錨 1 本。A は 2000 年にも錨）。
 * - P: 集約地物。下位領域 C1・C2 もそれぞれ自分の系列を持つ。
 * - G: 1000 年からしか居ない面（0 年に書いても何も書かない）。
 * - E: 0〜1500 年で終わる面（終わりの後の年に書いても何も書かない）。
 */
function fixture(): readonly FeatureHistory[] {
  const p = createAggregateFeature(
    asFeatureId('P'),
    createBasicAttributes('P', 0, 9999),
    color('#000000'),
  );
  return [
    history('A', [entry('A@0', [leaf('A')], 0), entry('A@2000', [leaf('A')], 2000)]),
    history('B', [entry('B@0', [leaf('B')], 0)]),
    history('P', [entry('P@0', [p], 0)]),
    history('C1', [entry('C1@0', [leaf('C1', 'P')], 0)]),
    history('C2', [entry('C2@0', [leaf('C2', 'P')], 0)]),
    history('G', [entry('G@1000', [leaf('G')], 1000)]),
    history('E', [entry('E@0', [leaf('E')], 0, 1500)]),
  ];
}

function sequential(
  histories: readonly FeatureHistory[],
  writes: readonly FeatureColorWrite[],
  at: TimePoint,
): readonly FeatureHistory[] {
  let next = histories;
  for (const w of writes) next = rewriteFeatureColorAtTime(next, w.featureId, w.color, at, calendar);
  return next;
}

const ALL: readonly FeatureId[] = ['A', 'B', 'C1', 'C2', 'G', 'E', 'P', 'ghost'].map((id) =>
  asFeatureId(id),
);

it('色を書く期間の確認と書き込みで、それぞれ 1 面の記録を 1 回だけ探す', () => {
  const base = fixture();
  const ids = ['A', 'B', 'G'].map(asFeatureId);
  const at = timePointYear(0);
  const read = vi.spyOn(records, 'recordInSeriesAt');
  try {
    expect([...colorWriteSpans(base, ids, at, calendar).keys()]).toEqual(ids.slice(0, 2));
    const spans = read.mock.calls.length;
    read.mockClear();
    const writes = ids.map((featureId) => ({ featureId, color: color('#334455') }));
    const changed = rewriteFeatureColorsAtTime(base, writes, at, calendar);
    expect(changed[0]).not.toBe(base[0]);
    expect(changed[5]).toBe(base[5]);
    expect([spans, read.mock.calls.length]).toEqual([3, 3]);
  } finally {
    read.mockRestore();
  }
});

describe('rewriteFeatureColorsAtTime — 1 件ずつ重ねたのと同じ系列（1-2）', () => {
  for (const year of [0, 999, 1000, 1200, 2000, 3000]) {
    it(`${String(year)} 年に全部の地物へ書く`, () => {
      const at = timePointYear(year);
      const writes = ALL.map((featureId, i) => ({ featureId, color: color(`#00000${String(i)}`) }));
      const base = fixture();
      expect(rewriteFeatureColorsAtTime(base, writes, at, calendar)).toEqual(
        sequential(base, writes, at),
      );
    });
  }

  it('下位領域 2 件を逆の順でも、同じ地物へ 2 度書いても同じ', () => {
    const at = timePointYear(500);
    const base = fixture();
    const writes: FeatureColorWrite[] = [
      { featureId: asFeatureId('C2'), color: color('#111111') },
      { featureId: asFeatureId('C1'), color: color('#222222') },
      { featureId: asFeatureId('C2'), color: color('#333333') },
      { featureId: asFeatureId('A'), color: color('#444444') },
    ];
    expect(rewriteFeatureColorsAtTime(base, writes, at, calendar)).toEqual(
      sequential(base, writes, at),
    );
  });

  it('書き込みが無ければ、元の並びをそのまま返す', () => {
    const base = fixture();
    expect(rewriteFeatureColorsAtTime(base, [], timePointYear(0), calendar)).toBe(base);
  });

  it('1 件ずつのときと同じく、書かない系列は同じものを使い回す', () => {
    const base = fixture();
    const next = rewriteFeatureColorsAtTime(
      base,
      [{ featureId: asFeatureId('B'), color: color('#555555') }],
      timePointYear(0),
      calendar,
    );
    expect(next[0]).toBe(base[0]);
    expect(next[1]).not.toBe(base[1]);
    expect(next[2]).toBe(base[2]);
  });
});

const RED = color('#ff0000');

/** まとめ書きと 1 件ずつの両方で、`id` を `year` 年に塗った結果。 */
function recolorBoth(base: readonly FeatureHistory[], id: string, year: number): readonly (readonly FeatureHistory[])[] {
  const at = timePointYear(year);
  return [
    rewriteFeatureColorsAtTime(base, [{ featureId: asFeatureId(id), color: RED }], at, calendar),
    rewriteFeatureColorAtTime(base, asFeatureId(id), RED, at, calendar),
  ];
}

describe('色の書き込みは、地物が居ない年に空の歴史の錨を足さない（B412）', () => {
  it('地物が居ない年（始まりの前・終わりの後）には空の歴史の錨を足さない', () => {
    const base: readonly FeatureHistory[] = [
      history('G', [entry('G@1000', [leaf('G')], 1000)]),
      history('E', [entry('E@0', [leaf('E')], 0, 1500)]),
    ];
    for (const result of recolorBoth(base, 'G', 0)) expect(result).toEqual(base);
    for (const result of recolorBoth(base, 'E', 2000)) expect(result).toEqual(base);
  });
});
