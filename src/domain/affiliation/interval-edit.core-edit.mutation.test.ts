// 終わりを延ばした錨を元の終わりで割って後ろ側の所属だけを書き換えた形（復活裁定 4）を
// 終わりを延ばした編集として数えることと、編集の入口の断り方・持ち主の載る錨が残らない
// 編集・存在しない年の記録だけが残る削除の扱いを、公開関数 editFeatureInterval で固定する。
//
// 材料の読み方: U・Q・P は集約地物、c は P の、u は U の、q は Q の下位領域。
// P は 1000〜1500 年 U の下、2000 年から Q の下。終わりを外して 1500 年で割り、
// 後ろ側の所属を Q へ早めるのが画面側の操作（consistency-interval-binding.ts）で、
// ここではその操作を op としてそのまま渡す。
import { describe, expect, it } from 'vitest';

import { createAnchorSnapshot } from '../anchor';
import {
  changeStart,
  deleteAnchor,
  normalizeSeries,
  setEnd,
  withEntrySnapshot,
  type AnchorSeries,
  type SeriesResult,
} from '../anchor-series';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../deletion/fixtures';
import { withChosenParentId, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';
import { splitSeriesAt } from './series-intervals';

const calendar = getCalendar('gregorian');
const y = timePointYear;

const cTile = leafTile('c', 0, 0, 10, 10, 'P');
const uTile = leafTile('u', 20, 0, 10, 10, 'U');
const qTile = leafTile('q', 40, 0, 10, 10, 'Q');

function aggEntry(year: number, id: string, parent?: string, end?: number): EntrySpec {
  return { year, ...(end === undefined ? {} : { end }), features: [aggregate(id, parent)], vertices: [] };
}

function leafEntry(year: number, tile: ReturnType<typeof leafTile>, end?: number): EntrySpec {
  return { year, ...(end === undefined ? {} : { end }), features: [tile.feature], vertices: tile.vertices };
}

/** U・Q と、その下位領域 u・q。P の所属先が存在するための材料。 */
function parents(): readonly FeatureHistory[] {
  return [
    history('U', [aggEntry(1000, 'U')]),
    history('Q', [aggEntry(1000, 'Q')]),
    history('u', [leafEntry(1000, uTile)]),
    history('q', [leafEntry(1000, qTile)]),
  ];
}

function anchorAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

/**
 * 画面側の「後の記録の所属へ早める」操作: `anchorYear` 年の錨の終わりを外し、元の終わり
 * `splitYear` 年で割って、後ろ側の自分の所属だけを `parent` へ書き換える。
 */
function extendAndSplit(
  histories: readonly FeatureHistory[],
  id: string,
  anchorYear: number,
  splitYear: number,
  parent: string,
): (series: AnchorSeries) => SeriesResult {
  const anchorId = anchorAt(histories, id, anchorYear);
  return (series) => {
    const result = setEnd(series, anchorId, null, calendar);
    if (!result.ok) return result;
    const split = splitSeriesAt(result.series, fid(id), y(splitYear), calendar);
    const entries = split.entries.map((entry) => {
      if (entry.start.year !== splitYear) return entry;
      return withEntrySnapshot(
        entry,
        createAnchorSnapshot(
          entry.anchor.snapshot.features.map((f) => (f.id === fid(id) ? withChosenParentId(f, fid(parent)) : f)),
          entry.anchor.snapshot.vertices,
        ),
      );
    });
    return { ok: true, series: normalizeSeries(entries, calendar) };
  };
}

/** 地物 `id` の歴史の錨ごとの「開始年〜終了年:指している上位領域:種類」。 */
function recordsOf(histories: readonly FeatureHistory[], id: string): string[] {
  const own = histories.find((h) => h.featureId === fid(id));
  return (own?.series.entries ?? []).map((entry) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === fid(id));
    const kind = self === undefined ? '無し' : self.kind === 'aggregate' ? '集約' : '末端';
    return `${String(entry.start.year)}〜${entry.end === null ? '' : String(entry.end.year)}:${self?.parentId === undefined ? '最上位' : String(self.parentId)}:${kind}`;
  });
}

function featureAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  return existingSliceAt(histories, y(year), calendar).features.find((f) => f.id === fid(id));
}

describe('editFeatureInterval — 終わりを延ばして割った形', () => {
  it('割った後ろ側の所属を後の記録へ早めても、下位領域は延ばした期間に元の上位領域の下へ戻る', () => {
    const before: readonly FeatureHistory[] = [
      ...parents(),
      history('P', [aggEntry(1000, 'P', 'U', 1500), aggEntry(2000, 'P', 'Q')]),
      history('c', [leafEntry(1000, cTile)]),
    ];
    const result = editFeatureInterval(before, fid('P'), extendAndSplit(before, 'P', 1000, 1500, 'Q'), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    // 1500 年で割れて、後ろ側だけ Q の下。2000 年の記録はそのまま。
    expect(recordsOf(result.histories, 'P')).toEqual(['1000〜:U:集約', '1500〜:Q:集約']);
    expect(featureAt(result.histories, 'P', 1600)?.parentId).toBe(fid('Q'));
    // 割った形も終わりを延ばした編集として数えるので、c は 1500〜2000 年に戻ったと知らせる。
    expect(result.restored).toEqual([
      { featureId: fid('c'), from: y(1500), intervals: [{ start: y(1500), end: y(2000) }] },
    ]);
    expect(result.leafPeriods).toEqual([]);
  });

  it('前の記録にも終了年があるとき、延ばしたのは割った錨の分だけで、前の記録の空いた年は末端地物にしない', () => {
    // P は 800〜900 年（c2 が 850 年まで居る）、1000〜1500 年 U の下（c が居る）、
    // 2000 年から Q の下。1000 年の錨の終わりを外して 1500 年で割ると、延ばしたのは
    // 1500 年からで、800 年の記録の空いた 850〜900 年は末端地物にならない。
    const c2Tile = leafTile('c2', 60, 0, 10, 10, 'P');
    const before: readonly FeatureHistory[] = [
      ...parents(),
      history('P', [aggEntry(800, 'P', 'U', 900), aggEntry(1000, 'P', 'U', 1500), aggEntry(2000, 'P', 'Q')]),
      history('c', [leafEntry(1000, cTile)]),
      history('c2', [leafEntry(800, c2Tile, 850)]),
    ];
    const result = editFeatureInterval(before, fid('P'), extendAndSplit(before, 'P', 1000, 1500, 'Q'), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.leafPeriods).toEqual([]);
    expect(recordsOf(result.histories, 'P')).toEqual(['800〜900:U:集約', '1000〜:U:集約', '1500〜:Q:集約']);
    expect(result.restored).toEqual([
      { featureId: fid('c'), from: y(1500), intervals: [{ start: y(1500), end: y(2000) }] },
    ]);
  });

  it('割った錨の中にほかの地物も載っていても、後ろ側は割った続きとして数える', () => {
    // 揃える前の記録で、P の錨に c も並んで載っている形。割った後ろ側では c は
    // 同じ地物のまま、P の所属だけが Q へ変わる。
    const before: readonly FeatureHistory[] = [
      ...parents(),
      history('P', [
        { year: 1000, end: 1500, features: [aggregate('P', 'U'), cTile.feature], vertices: cTile.vertices },
        aggEntry(2000, 'P', 'Q'),
      ]),
      history('c', [leafEntry(1000, cTile)]),
    ];
    const result = editFeatureInterval(before, fid('P'), extendAndSplit(before, 'P', 1000, 1500, 'Q'), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.restored).toEqual([
      { featureId: fid('c'), from: y(1500), intervals: [{ start: y(1500), end: y(2000) }] },
    ]);
    expect(featureAt(result.histories, 'P', 1600)?.parentId).toBe(fid('Q'));
  });

  it('後の記録の開始を後ろへ動かす編集では、前の錨の終わりが書き換わっても末端地物にはしない', () => {
    // P は 1000〜1500 年と 1500〜2000 年の錨。c は 1000〜1200 年だけ。1500 年の錨の開始を
    // 1600 年へ動かすと、前の錨の終わりは 2000 年と書き換わる（開始を動かす操作の
    // 引き継ぎ）。これは終了年の編集ではないので、1200 年から先を末端地物にしない。
    const before: readonly FeatureHistory[] = [
      history('P', [aggEntry(1000, 'P', undefined, 1500), aggEntry(1500, 'P', undefined, 2000)]),
      history('c', [leafEntry(1000, cTile, 1200)]),
    ];
    const result = editFeatureInterval(
      before,
      fid('P'),
      (series) => changeStart(series, anchorAt(before, 'P', 1500), y(1600), calendar),
      calendar,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.leafPeriods).toEqual([]);
    expect(recordsOf(result.histories, 'P').every((r) => r.endsWith(':集約'))).toBe(true);
  });
});

describe('editFeatureInterval — 入口の断り方と、記録が残らない編集', () => {
  it('自分の系列が無い地物は、理由なしで断る', () => {
    const before: readonly FeatureHistory[] = [history('c', [leafEntry(1000, cTile)])];
    const result = editFeatureInterval(before, fid('P'), (series) => setEnd(series, anchorAt(before, 'c', 1000), null, calendar), calendar);
    expect(result).toEqual({ ok: false, reason: null });
  });

  it('操作が断られたら、その理由のまま断る', () => {
    const before: readonly FeatureHistory[] = [
      history('P', [aggEntry(1000, 'P', undefined, 1500)]),
      history('c', [leafEntry(1000, cTile)]),
    ];
    // 開始年より前の年を終了年に書く操作は断られる。
    const result = editFeatureInterval(
      before,
      fid('P'),
      (series) => setEnd(series, anchorAt(before, 'P', 1000), y(900), calendar),
      calendar,
    );
    expect(result).toEqual({ ok: false, reason: { code: 'endNotAfterStart' } });
  });

  it('持ち主の載る錨が残らない編集では、その歴史だけを落としてほかの歴史は残す', () => {
    // P は 1000 年が空の錨、1500 年から集約地物。1500 年の錨を消すと持ち主の載る
    // 錨が残らないので P の歴史ごと落ち、c は最上位になる子として知らせる。
    const xTile = leafTile('x', 60, 0, 10, 10);
    const before: readonly FeatureHistory[] = [
      history('P', [
        { year: 1000, features: [], vertices: [] },
        aggEntry(1500, 'P'),
      ]),
      history('c', [leafEntry(1500, cTile)]),
      history('x', [leafEntry(1000, xTile)]),
    ];
    const result = editFeatureInterval(
      before,
      fid('P'),
      (series) => deleteAnchor(series, anchorAt(before, 'P', 1500), calendar),
      calendar,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    expect(result.histories.map((h) => String(h.featureId))).toEqual(['c', 'x']);
    expect(result.promoted).toEqual([fid('c')]);
    expect(featureAt(result.histories, 'c', 1600)?.parentId).toBeUndefined();
  });

  it('存在する年の直轄領の錨を消して、存在しない年の記録だけが残る削除は断る', () => {
    // DD は 0〜500 年が P（1000 年から）を指す直轄領で存在せず、1000〜2000 年は
    // P の直轄領として存在する。1000 年の錨を消すと存在しない年の記録だけが
    // 残るので、編集ごと断る。
    const ddTile = leafTile('DD', 10, 0, 10, 10, 'P', [cTile]);
    if (ddTile.feature.kind !== 'leaf') throw new Error('leaf');
    const ddFeature: Feature = { ...ddTile.feature, directDomain: true };
    const before: readonly FeatureHistory[] = [
      history('P', [aggEntry(1000, 'P')]),
      history('c', [leafEntry(1000, cTile)]),
      history('DD', [
        { year: 0, end: 500, features: [ddFeature], vertices: ddTile.vertices },
        { year: 1000, end: 2000, features: [ddFeature], vertices: ddTile.vertices },
      ]),
    ];
    const result = editFeatureInterval(
      before,
      fid('DD'),
      (series) => deleteAnchor(series, anchorAt(before, 'DD', 1000), calendar),
      calendar,
    );
    expect(result).toEqual({ ok: false, reason: { code: 'wouldBeEmpty' } });
  });
});
