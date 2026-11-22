// 記録の置き場（司令塔の決定 (1)(2)）の検査。
//
// 固定するのは 4 つ（終わる年から最上位にする検査は `interval-edit.test.ts` へ移した）。
//   1. 居候（自分の系列を持たない集約地物の下位領域）の記録が、全部の年ぶん自分の系列へ移る。
//   2. 親の錨からは外れ、頂点は「その地物が参照する分」だけ写る（共有は両方に残る）。
//   3. 既に自分の系列を持ち、ほかの地物の錨の中に記録の無い地物は触らない（二重に起こさない）。
//   4. 自分の系列を持つのに、ほかの地物の錨の中にも記録がある地物は、覆われていない年の分を自分の系列へまとめる。

import { describe, expect, it } from 'vitest';

import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { FeatureHistory } from '../persistence/serialize';

import { hasOwnSeries, materializeOwnSeries, residentFeatureIds } from './materialize';

const calendar = getCalendar('gregorian');

/** 集約地物 `agg` の 1 本の歴史に、子 a・b が居候している形（実データと同じ形）。 */
function nestedProject(years: readonly number[] = [1000]): readonly FeatureHistory[] {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  const agg = aggregate('agg', ['a', 'b']);
  const entries = years.map((year) => ({
    anchor: anchorOf(
      `anchor-agg-${year}`,
      [agg, a.feature, b.feature],
      [...a.vertices, ...b.vertices],
    ),
    start: timePointYear(year),
    end: null,
  }));
  return [{ featureId: fid('agg'), series: { entries } }];
}

describe('residentFeatureIds — 集約地物の錨に居候している地物', () => {
  it('自分の系列を持たない子を数え上げる（持ち主自身は含まない）', () => {
    expect(residentFeatureIds(nestedProject(), fid('agg'))).toEqual([fid('a'), fid('b')]);
  });

  it('自分の系列へ起こした後の子は、錨の中に記録が残らないので居候ではない', () => {
    const base = nestedProject();
    const moved = materializeOwnSeries(base, [fid('a')], calendar).histories;
    expect(residentFeatureIds(moved, fid('agg'))).toEqual([fid('b')]);
  });

  it('居ない集約地物なら空', () => {
    expect(residentFeatureIds(nestedProject(), fid('nope'))).toEqual([]);
  });
});

describe('materializeOwnSeries — 記録を自分の系列へ起こす', () => {
  it('居候の記録が自分の系列になり、親の錨からは外れる', () => {
    const before = nestedProject();
    expect(hasOwnSeries(before, fid('a'))).toBe(false);

    const { histories, materializedIds } = materializeOwnSeries(before, [fid('a')], calendar);
    expect(materializedIds).toEqual([fid('a')]);
    expect(hasOwnSeries(histories, fid('a'))).toBe(true);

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
    const with2 = [aggregate('agg', ['a', 'b']), a.feature, b.feature];
    const onlyB = [aggregate('agg', ['b']), b.feature];
    const entry = (year: number, features: typeof with2) => ({
      anchor: anchorOf(`anchor-agg-${year}`, features, [...a.vertices, ...b.vertices]),
      start: timePointYear(year),
      end: null,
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

// 記録が自分の系列とほかの地物の錨の中に分かれている地物（B229 の審査）。年が重ならなければ読み込みの検査は
// 何も言わないので、起こす所で 1 本にまとめる。
describe('materializeOwnSeries — 自分の系列とほかの地物の錨に分かれた記録をまとめる', () => {
  const y = timePointYear;
  /** 子 a は 2000 年までは `agg` の錨の中（1000 年・1500 年の錨）、2000 年からは自分の系列。 */
  function splitProject(ownStart = 2000): readonly FeatureHistory[] {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg', ['a', 'b']);
    return [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-agg-1000', [agg, a.feature, b.feature], [...a.vertices, ...b.vertices]), start: y(1000), end: null },
            { anchor: anchorOf('anchor-agg-1500', [agg, a.feature, b.feature], [...a.vertices, ...b.vertices]), start: y(1500), end: null },
            { anchor: anchorOf('anchor-agg-2000', [agg, b.feature], b.vertices), start: y(2000), end: null },
          ],
        },
      },
      {
        featureId: fid('a'),
        series: { entries: [{ anchor: anchorOf('anchor-a-own', [a.feature], a.vertices), start: y(ownStart), end: null }] },
      },
    ];
  }
  const spans = (histories: readonly FeatureHistory[], id: string) =>
    histories
      .find((h) => h.featureId === fid(id))!
      .series.entries.map((e) => [e.start, e.end, e.anchor.snapshot.features.map((f) => String(f.id))]);

  it('residentFeatureIds は、自分の系列を別に持つ地物も、錨の中に記録があれば数える', () => {
    expect(residentFeatureIds(splitProject(), fid('agg'))).toEqual([fid('a'), fid('b')]);
  });

  it('自分の系列が覆っていない年の記録を、元の区切りのまま自分の系列へ足し、錨の中の写しを外す', () => {
    const before = splitProject();
    const { histories, materializedIds } = materializeOwnSeries(before, [fid('a')], calendar);
    // もともと自分の系列を持っていたので、新しく起こした地物には数えない。
    expect(materializedIds).toEqual([]);
    expect(spans(histories, 'a')).toEqual([
      [y(1000), y(1500), ['a']],
      [y(1500), y(2000), ['a']],
      [y(2000), null, ['a']],
    ]);
    expect(spans(histories, 'agg')).toEqual([
      [y(1000), null, ['agg', 'b']],
      [y(1500), null, ['agg', 'b']],
      [y(2000), null, ['agg', 'b']],
    ]);
    // 錨の id は重ならず、頂点は a の分だけ写る。
    const own = histories.find((h) => h.featureId === fid('a'))!;
    expect(new Set(own.series.entries.map((e) => String(e.anchor.id))).size).toBe(3);
    expect(own.series.entries[0]!.anchor.snapshot.vertices.byId.size).toBe(4);
    // 入力は変えない。
    expect(spans(before, 'a')).toEqual([[y(2000), null, ['a']]]);
  });

  it('同じ年に両方の記録があれば自分の系列の側を正とし、覆われていない年の分だけを足す', () => {
    // 自分の系列は 1700 年から。錨の中の 1500 年の記録は 1500〜2000 年に効くので、1500〜1700 年の分だけ足す。
    const { histories } = materializeOwnSeries(splitProject(1700), [fid('a')], calendar);
    expect(spans(histories, 'a')).toEqual([
      [y(1000), y(1500), ['a']],
      [y(1500), y(1700), ['a']],
      [y(1700), null, ['a']],
    ]);
    expect(residentFeatureIds(histories, fid('agg'))).toEqual([fid('b')]);
  });
});
