// 揃える処理の部品 `materializeOwnSeries`（ほかの地物の系列の錨から記録を選り分けて自分の系列を起こす）の検査。
// 入力は、開く前の揃っていない形（集約地物の錨の中に下位領域を書いた形）。
//
// 固定するのは 3 つ。
//   1. 自分の系列を持たない下位領域の記録が、全部の年ぶん自分の系列へ移る。
//   2. 親の錨からは外れ、頂点は「その地物が参照する分」だけ写る（共有は両方に残る）。
//   3. 既に自分の系列を持つ地物は触らない（二重に起こさない）。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { FeatureHistory } from '../persistence/serialize';

import { materializeOwnSeries } from './materialize';

const calendar = getCalendar('gregorian');

/** 集約地物 `agg` の 1 本の歴史に、子 a・b が居候している形（実データと同じ形）。 */
function nestedProject(years: readonly number[] = [1000]): readonly FeatureHistory[] {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  const agg = aggregate('agg');
  const entries = years.map((year) => ({
    anchor: anchorOf(
      `anchor-agg-${year}`,
      [agg, a.feature, b.feature],
      [...a.vertices, ...b.vertices],
    ),
    start: timePointYear(year),
    end: null,
    secondary: false,
  }));
  return [{ featureId: fid('agg'), series: { entries } }];
}

describe('materializeOwnSeries — 記録を自分の系列へ起こす', () => {
  it('居候の記録が自分の系列になり、親の錨からは外れる', () => {
    const before = nestedProject();
    expect(before.some((h) => h.featureId === fid('a'))).toBe(false);

    const { histories, materializedIds } = materializeOwnSeries(before, [fid('a')], calendar);
    expect(materializedIds).toEqual([fid('a')]);
    expect(histories.some((h) => h.featureId === fid('a'))).toBe(true);

    const own = histories.find((h) => h.featureId === fid('a'));
    expect(own?.series.entries).toHaveLength(1);
    expect(own?.series.entries[0]?.anchor.snapshot.features.map((f) => f.id)).toEqual([fid('a')]);

    const parent = histories.find((h) => h.featureId === fid('agg'));
    expect(parent?.series.entries[0]?.anchor.snapshot.features.map((f) => f.id)).toEqual([
      fid('agg'),
      fid('b'),
    ]);
  });

  it('全部の年の記録を写す（carry-forward の意味が保たれる）', () => {
    const before = nestedProject([1000, 1200, 1400]);
    const { histories } = materializeOwnSeries(before, [fid('a')], calendar);
    const own = histories.find((h) => h.featureId === fid('a'));
    expect(own?.series.entries.map((e) => e.start.year)).toEqual([1000, 1200, 1400]);
    for (const history of histories) {
      for (const entry of history.series.entries) {
        expect(entry.anchor.snapshot.features.some((f) => f.id === fid('a'))).toBe(
          history.featureId === fid('a'),
        );
      }
    }
  });

  it('頂点はその地物が参照する分だけ写る（親には残りが残る）', () => {
    const before = nestedProject();
    const { histories } = materializeOwnSeries(before, [fid('a')], calendar);
    const own = histories.find((h) => h.featureId === fid('a'));
    const parent = histories.find((h) => h.featureId === fid('agg'));
    expect(
      [...(own?.series.entries[0]?.anchor.snapshot.vertices.byId.keys() ?? [])].sort(),
    ).toEqual(['v-a-0', 'v-a-1', 'v-a-2', 'v-a-3']);
    expect(
      [...(parent?.series.entries[0]?.anchor.snapshot.vertices.byId.keys() ?? [])].sort(),
    ).toEqual(['v-b-0', 'v-b-1', 'v-b-2', 'v-b-3']);
  });

  it('親の錨の id は変えない（錨表の行が入れ替わらない）', () => {
    const before = nestedProject();
    const { histories } = materializeOwnSeries(before, [fid('a')], calendar);
    const parent = histories.find((h) => h.featureId === fid('agg'));
    expect(parent?.series.entries[0]?.anchor.id).toBe(before[0]?.series.entries[0]?.anchor.id);
  });

  it('既に自分の系列を持つ地物は素通り（同一参照を返す）', () => {
    const before = nestedProject();
    const once = materializeOwnSeries(before, [fid('a')], calendar);
    const twice = materializeOwnSeries(once.histories, [fid('a')], calendar);
    expect(twice.materializedIds).toEqual([]);
    expect(twice.histories).toBe(once.histories);
  });

  it('どこにも記録が無い id は黙って飛ばす（空の系列を作らない）', () => {
    const before = nestedProject();
    const { histories, materializedIds } = materializeOwnSeries(before, [fid('ghost')], calendar);
    expect(materializedIds).toEqual([]);
    expect(histories).toBe(before);
  });

  it('親の錨が空になったらその歴史ごと落とす（持ち主の居ない系列を残さない）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const orphan: readonly FeatureHistory[] = [
      {
        featureId: fid('gone'),
        series: {
          entries: [
            {
              anchor: anchorOf('anchor-gone', [a.feature], a.vertices),
              start: timePointYear(1000),
              end: null,
              secondary: false,
            },
          ],
        },
      },
    ];
    const { histories } = materializeOwnSeries(orphan, [fid('a')], calendar);
    expect(histories.map((h) => h.featureId)).toEqual([fid('a')]);
  });

  it('入力を変更しない（純関数）', () => {
    const before = nestedProject();
    const snapshotBefore: readonly string[] =
      before[0]?.series.entries[0]?.anchor.snapshot.features.map((f) => String(f.id)) ?? [];
    materializeOwnSeries(before, [fid('a'), fid('b')], calendar);
    expect(before[0]?.series.entries[0]?.anchor.snapshot.features.map((f) => String(f.id))).toEqual(
      snapshotBefore,
    );
  });
});

describe('materializeOwnSeries — 写し元で居ない年を残す（B160 の審査）', () => {
  it('写し元の錨の途中の年に居ない地物は、起こした系列でも居ない（途切れの終わりを打つ）。最後の写しの後に居なくなるなら、そこで終わる', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const with2 = [aggregate('agg'), a.feature, b.feature];
    const onlyB = [aggregate('agg'), b.feature];
    const entry = (year: number, features: typeof with2) => ({
      anchor: anchorOf(`anchor-agg-${year}`, features, [...a.vertices, ...b.vertices]),
      start: timePointYear(year),
      end: null,
      secondary: false,
    });
    const histories: readonly FeatureHistory[] = [
      { featureId: fid('agg'), series: { entries: [entry(0, with2), entry(100, onlyB), entry(200, with2), entry(300, onlyB)] } },
    ];
    const own = materializeOwnSeries(histories, [fid('a')], calendar).histories.find((h) => h.featureId === fid('a'))!;
    expect(own.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([
      [0, 100],
      [200, 300],
    ]);
  });

  it('写し元で続いているなら、元の終わり（無し）のまま', () => {
    const own = materializeOwnSeries(nestedProject([1000, 1500]), [fid('a')], calendar).histories.find(
      (h) => h.featureId === fid('a'),
    )!;
    expect(own.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([
      [1000, null],
      [1500, null],
    ]);
  });
});
