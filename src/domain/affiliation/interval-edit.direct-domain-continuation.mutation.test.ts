// 直轄領の存続期間の編集で、記録はあるが存在しない区間をどこまでふつうの地物にするか
// （releasedByOwnEdit）、見えていなかった古い直轄領の記録が隣の編集で効き始めるのを
// 止めるか（surfacedDormantIntervals）、上位領域の終わりを延ばしたときに一緒に
// 終わっていた直轄領を続けるか（continueDirectDomainsWithParent）の変異検査。
//
// 材料の読み方: P・Q は集約地物、D は P の、E は Q のふつうの下位領域、DD は直轄領
// （印を外した記録だけ dd: false と書く）。年はそのまま歴史の錨の開始年・終了年。
import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor, setEnd, type AnchorSeries, type SeriesResult } from '../anchor-series';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../deletion/fixtures';
import { isDirectDomainLeaf, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';
import { endRunAt } from './series-intervals';

const calendar = getCalendar('gregorian');
const y = timePointYear;

type Years = readonly (readonly [number, number | null])[];

interface DdSpec {
  readonly start: number;
  readonly end?: number | null;
  readonly parent?: string;
  readonly dd?: boolean;
  readonly width?: number;
}

interface Material {
  readonly p?: Years | null;
  readonly q?: Years | null;
  /** Q が末端地物として居る年（集約地物になる前・なった後）。 */
  readonly qLeaf?: Years;
  readonly d?: Years | null;
  readonly e?: Years | null;
  readonly dd: readonly DdSpec[];
  /** 終わり無しの直轄領 DD2（上位領域 P）を足すか。 */
  readonly dd2?: boolean;
}

const dTile = leafTile('D', 0, 0, 10, 10, 'P');
const eTile = leafTile('E', 30, 0, 10, 10, 'Q');

function aggEntries(id: string, years: Years): EntrySpec[] {
  return years.map(([start, end]) => ({
    year: start,
    ...(end === null ? {} : { end }),
    features: [aggregate(id)],
    vertices: [],
  }));
}

function leafEntries(tile: ReturnType<typeof leafTile>, years: Years): EntrySpec[] {
  return years.map(([start, end]) => ({
    year: start,
    ...(end === null ? {} : { end }),
    features: [tile.feature],
    vertices: tile.vertices,
  }));
}

function material(options: Material): readonly FeatureHistory[] {
  const histories: FeatureHistory[] = [];
  if (options.p !== null) histories.push(history('P', aggEntries('P', options.p ?? [[0, null]])));
  if (options.qLeaf !== undefined) {
    const qTile = leafTile('Q', 40, 0, 10, 10);
    histories.push(history('Q', leafEntries(qTile, options.qLeaf)));
  } else if (options.q != null) {
    histories.push(history('Q', aggEntries('Q', options.q)));
  }
  if (options.d !== null) histories.push(history('D', leafEntries(dTile, options.d ?? [[0, null]])));
  if (options.e != null) histories.push(history('E', leafEntries(eTile, options.e)));
  histories.push(
    history(
      'DD',
      options.dd.map((spec) => {
        const tile = leafTile('DD', 10, 0, spec.width ?? 10, 10, spec.parent ?? 'P', [dTile]);
        if (tile.feature.kind !== 'leaf') throw new Error('leaf');
        const feature: Feature = spec.dd === false ? tile.feature : { ...tile.feature, directDomain: true };
        return {
          year: spec.start,
          ...(spec.end == null ? {} : { end: spec.end }),
          features: [feature],
          vertices: tile.vertices,
        };
      }),
    ),
  );
  if (options.dd2 === true) {
    const tile = leafTile('DD2', 20, 0, 10, 10, 'P', [dTile]);
    if (tile.feature.kind !== 'leaf') throw new Error('leaf');
    histories.push(
      history('DD2', [
        { year: 0, features: [{ ...tile.feature, directDomain: true }], vertices: tile.vertices },
      ]),
    );
  }
  return histories;
}

/** 地物 `id` の歴史の錨ごとの「開始年〜終了年:指している上位領域:直轄領か」。 */
function recordsOf(histories: readonly FeatureHistory[], id: string): string[] {
  return (histories.find((h) => h.featureId === fid(id))?.series.entries ?? []).map((entry) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === fid(id));
    const parent = self?.parentId === undefined ? '最上位' : String(self.parentId);
    const mark = self !== undefined && isDirectDomainLeaf(self) ? '直轄領' : '末端';
    return `${String(entry.start.year)}〜${entry.end === null ? '' : String(entry.end.year)}:${parent}:${mark}`;
  });
}

/** `year` 年に DD がどう存在するか（居なければ「居ない」）。 */
function ddAt(histories: readonly FeatureHistory[], year: number): string {
  const found = existingSliceAt(histories, y(year), calendar).features.find((f) => f.id === fid('DD'));
  if (found === undefined) return '居ない';
  const parent = found.parentId === undefined ? '最上位' : String(found.parentId);
  return `${parent}:${isDirectDomainLeaf(found) ? '直轄領' : '末端'}`;
}

function anchorAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

function edit(
  histories: readonly FeatureHistory[],
  id: string,
  op: (series: AnchorSeries) => SeriesResult,
): readonly FeatureHistory[] {
  const result = editFeatureInterval(histories, fid(id), op, calendar);
  if (!result.ok) throw new Error(`断られた: ${JSON.stringify(result.reason)}`);
  return result.histories;
}

const moveStart = (histories: readonly FeatureHistory[], id: string, from: number, to: number) =>
  edit(histories, id, (s) => changeStart(s, anchorAt(histories, id, from), y(to), calendar));
const writeEnd = (histories: readonly FeatureHistory[], id: string, at: number, end: number | null) =>
  edit(histories, id, (s) => setEnd(s, anchorAt(histories, id, at), end === null ? null : y(end), calendar));

describe('editFeatureInterval — 直轄領の、記録はあるが存在しない区間の解放', () => {
  it('開始年を存在しない区間の途中へ動かすと、その年から上位領域の始まる年までふつうの地物になる', () => {
    // P は 50 年から。DD の記録は 0 年からあるが 0〜50 年は存在しない。
    const before = material({ p: [[50, null]], d: [[50, null]], dd: [{ start: 0 }] });
    expect(ddAt(before, 25)).toBe('居ない');
    const after = moveStart(before, 'DD', 0, 20);
    expect(recordsOf(after, 'DD')).toEqual(['20〜:最上位:末端', '50〜:P:直轄領']);
    expect(ddAt(after, 30)).toBe('最上位:末端');
    expect(ddAt(after, 60)).toBe('P:直轄領');
  });

  it('触っていない歴史の錨が覆う存在しない区間は、別の歴史の錨を動かしても存在しないまま残る', () => {
    const before = material({
      p: [[50, null]],
      d: [[50, null]],
      dd: [{ start: 0 }, { start: 100, width: 5 }],
    });
    const after = moveStart(before, 'DD', 100, 120);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '50〜:P:直轄領', '120〜:P:直轄領']);
    expect(ddAt(after, 25)).toBe('居ない');
    expect(ddAt(after, 60)).toBe('P:直轄領');
  });

  it('終了年を外すと、その歴史の錨が覆う存在しない区間の全部がふつうの地物になる', () => {
    const before = material({ p: [[50, null]], d: [[50, null]], dd: [{ start: 0, end: 80 }] });
    const after = writeEnd(before, 'DD', 0, null);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:最上位:末端', '50〜:P:直轄領']);
    expect(ddAt(after, 25)).toBe('最上位:末端');
    expect(ddAt(after, 90)).toBe('P:直轄領');
  });

  it('終了年を存在しない区間の途中に打つと、区間の始まりからその年までふつうの地物になる', () => {
    // DD は 0〜50 年 P の直轄領、50 年からは Q（100 年から）の直轄領の記録で 50〜100 年は存在しない。
    const before = material({
      p: [[0, 50]],
      q: [[100, null]],
      e: [[100, null]],
      dd: [{ start: 0 }, { start: 50, parent: 'Q', end: 200 }],
    });
    expect(ddAt(before, 75)).toBe('居ない');
    const after = writeEnd(before, 'DD', 50, 80);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '50〜80:最上位:末端']);
    expect(ddAt(after, 60)).toBe('最上位:末端');
    expect(ddAt(after, 90)).toBe('居ない');
  });

  it('終了年を存在しない区間の終わりの年ちょうどに打っても、区間の全部がふつうの地物になる', () => {
    const before = material({
      p: [[0, 50]],
      q: [[100, null]],
      e: [[100, null]],
      dd: [{ start: 0 }, { start: 50, parent: 'Q' }],
    });
    const after = writeEnd(before, 'DD', 50, 100);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '50〜100:最上位:末端']);
    expect(ddAt(after, 99)).toBe('最上位:末端');
    expect(ddAt(after, 100)).toBe('居ない');
  });

  it('存在する年の無い直轄領の終了年を存在しない区間の途中に打つ編集は断る', () => {
    const before = material({
      p: null,
      d: null,
      q: [[100, null]],
      e: [[100, null]],
      dd: [{ start: 50, parent: 'Q' }],
    });
    const result = editFeatureInterval(
      before,
      fid('DD'),
      (s) => setEnd(s, anchorAt(before, 'DD', 50), y(80), calendar),
      calendar,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason?.code).toBe('endNotAfterStart');
  });

  it('存在する区間が存在しない区間の始まりまで続いていないときも、途中に終了年を打つ編集は断る', () => {
    // DD は 0〜40 年 P の直轄領として存在し、50 年からは Q の記録で存在しない。
    const before = material({
      p: [[0, 50]],
      q: [[100, null]],
      e: [[100, null]],
      dd: [
        { start: 0, end: 40 },
        { start: 50, parent: 'Q' },
      ],
    });
    const result = editFeatureInterval(
      before,
      fid('DD'),
      (s) => setEnd(s, anchorAt(before, 'DD', 50), y(80), calendar),
      calendar,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason?.code).toBe('endNotAfterStart');
  });

  it('前から存在しない区間の途中で終わっている記録は、別の歴史の錨を動かしても解放されない', () => {
    const before = material({
      p: null,
      d: null,
      q: [[100, null]],
      e: [[100, null]],
      dd: [
        { start: 50, parent: 'Q', end: 80 },
        { start: 120, parent: 'Q', width: 5 },
      ],
    });
    const after = moveStart(before, 'DD', 120, 130);
    expect(recordsOf(after, 'DD')).toEqual(['50〜80:Q:直轄領', '130〜:Q:直轄領']);
    expect(ddAt(after, 60)).toBe('居ない');
    expect(ddAt(after, 140)).toBe('Q:直轄領');
  });

  it('終わりの無い存在しない区間の途中で終わっている記録も、別の歴史の錨を動かしても解放されない', () => {
    // Q は 0〜50 年末端地物で、その後は居ない。DD の Q を指す記録は 50 年から終わり無しに
    // 存在しない区間が続く。その途中で終わる 50〜80 年の記録は前からその形。
    const before = material({
      p: [[0, 50]],
      qLeaf: [[0, 40]],
      dd: [
        { start: 0 },
        { start: 50, parent: 'Q', end: 80 },
        { start: 80, parent: 'Q' },
        { start: 200, parent: 'Q', width: 5 },
      ],
    });
    expect(ddAt(before, 60)).toBe('居ない');
    const after = moveStart(before, 'DD', 200, 210);
    expect(recordsOf(after, 'DD')).toEqual([
      '0〜:P:直轄領',
      '50〜80:Q:直轄領',
      '80〜200:Q:直轄領',
      '210〜:最上位:末端',
    ]);
    expect(ddAt(after, 60)).toBe('居ない');
  });

  it('終了年を存在しない区間より後ろへ打っても、区間は存在しないまま残る', () => {
    const before = material({
      p: [[0, 50]],
      q: [[100, 200]],
      e: [[100, null]],
      dd: [{ start: 0 }, { start: 50, parent: 'Q' }],
    });
    const after = writeEnd(before, 'DD', 50, 150);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '50〜:Q:直轄領', '100〜150:Q:直轄領']);
    expect(ddAt(after, 75)).toBe('居ない');
    expect(ddAt(after, 120)).toBe('Q:直轄領');
  });

  it('後の存在しない区間より前に終了年を打っても、その区間のせいで断られたり解放されたりしない', () => {
    // 存在しない区間は 50〜80 年と 90〜100 年。50 年の記録の終わりを 80 年に打つ。
    const before = material({
      p: [[0, 50]],
      q: [[100, null]],
      e: [[100, null]],
      dd: [
        { start: 0 },
        { start: 50, parent: 'Q', end: 200 },
        { start: 90, parent: 'Q', width: 5 },
      ],
    });
    const after = writeEnd(before, 'DD', 50, 80);
    expect(recordsOf(after, 'DD')).toEqual([
      '0〜:P:直轄領',
      '50〜80:最上位:末端',
      '90〜:Q:直轄領',
      '100〜:Q:直轄領',
    ]);
    expect(ddAt(after, 60)).toBe('最上位:末端');
    expect(ddAt(after, 95)).toBe('居ない');
    expect(ddAt(after, 110)).toBe('Q:直轄領');
  });
});

describe('editFeatureInterval — 見えていなかった直轄領の記録', () => {
  it('後の歴史の錨の開始を後ろへ動かしても、存在しなかった古い記録はその年から効き始めない', () => {
    // P は 100 年から。0 年の記録はどの年にも存在せず、100 年の記録だけが効いている。
    const before = material({
      p: [[100, null]],
      d: [[100, null]],
      dd: [{ start: 0 }, { start: 100, width: 5 }],
    });
    expect(ddAt(before, 50)).toBe('居ない');
    const after = moveStart(before, 'DD', 100, 150);
    expect(recordsOf(after, 'DD')).toEqual(['0〜100:P:直轄領', '150〜:P:直轄領']);
    expect(ddAt(after, 120)).toBe('居ない');
    expect(ddAt(after, 160)).toBe('P:直轄領');
  });

  it('後の歴史の錨を消しても、存在しなかった古い記録は消した年から効き始めない', () => {
    const before = material({
      p: [[100, null]],
      d: [[100, null]],
      dd: [{ start: 0 }, { start: 100, width: 5 }, { start: 200, width: 7 }],
    });
    const after = edit(before, 'DD', (s) => deleteAnchor(s, anchorAt(before, 'DD', 100), calendar));
    expect(recordsOf(after, 'DD')).toEqual(['0〜100:P:直轄領', '200〜:P:直轄領']);
    expect(ddAt(after, 120)).toBe('居ない');
    expect(ddAt(after, 210)).toBe('P:直轄領');
  });

  it('存在しなかった記録自身の終了年を外す編集では、その記録の延びた分は解放の決まりで扱う', () => {
    const before = material({
      p: [[100, null]],
      d: [[100, null]],
      dd: [
        { start: 0, end: 50 },
        { start: 100, width: 5 },
      ],
    });
    const after = writeEnd(before, 'DD', 0, null);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:最上位:末端', '100〜:P:直轄領']);
    expect(ddAt(after, 25)).toBe('最上位:末端');
    expect(ddAt(after, 75)).toBe('最上位:末端');
  });

  it('直轄領でない記録は、存在しなかった年を覆っていても隣の編集で切られない', () => {
    // 0〜50 年の記録は印の無いふつうの下位領域。終了年を外すと 100 年の記録の手前まで続く。
    const before = material({
      p: [[100, null]],
      d: [[100, null]],
      dd: [
        { start: 0, end: 50, dd: false },
        { start: 100, width: 5 },
      ],
    });
    const after = writeEnd(before, 'DD', 0, null);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:末端', '100〜:P:直轄領']);
    expect(ddAt(after, 75)).toBe('P:末端');
  });

  it('続きの記録を途中で終わらせて見えていなかった記録ごと消しても、編集は通る', () => {
    // 50 年の記録は Q（100 年から）の直轄領でどの年にも存在しない。0 年からの続きを
    // 40 年で終わらせると、50 年と 100 年の記録は一緒に消える。
    const before = material({
      p: [[0, 50]],
      q: [[100, null]],
      e: [[100, null]],
      dd: [
        { start: 0 },
        { start: 50, parent: 'Q' },
        { start: 100, parent: 'Q', width: 5 },
      ],
    });
    const after = edit(before, 'DD', (series) => endRunAt(series, fid('DD'), anchorAt(before, 'DD', 0), y(40), calendar));
    expect(recordsOf(after, 'DD')).toEqual(['0〜40:P:直轄領']);
    expect(ddAt(after, 30)).toBe('P:直轄領');
    expect(ddAt(after, 60)).toBe('居ない');
  });

});
describe('editFeatureInterval — 上位領域の終わりを延ばしたときの直轄領', () => {
  it('上位領域と一緒に終わっていた直轄領は延びた先まで続き、ふつうの下位領域と終わりの無い直轄領は変わらない', () => {
    const before = material({
      p: [[0, 145]],
      d: [[0, 145]],
      dd: [{ start: 0, end: 145 }],
      dd2: true,
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'P')).toEqual(['0〜200:最上位:末端']);
    expect(recordsOf(after, 'DD')).toEqual(['0〜200:P:直轄領']);
    expect(recordsOf(after, 'D')).toEqual(['0〜145:P:末端']);
    expect(recordsOf(after, 'DD2')).toEqual(['0〜:P:直轄領']);
    expect(ddAt(after, 160)).toBe('P:直轄領');
    // 触っていない D の歴史はそのまま（書き換えた写しに差し替えない）。
    expect(after.find((h) => h.featureId === fid('D'))).toBe(before.find((h) => h.featureId === fid('D')));
  });

  it('直轄領に後の記録があるときは、延びた先と後の記録の手前のうち早い方まで続く', () => {
    const before = material({
      p: [[0, 145]],
      dd: [
        { start: 0, end: 145 },
        { start: 300, width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜200:P:直轄領', '300〜:P:直轄領']);
  });

  it('後の記録が延びた先より前に始まるときは、終了年を外して後の記録へつなぐ', () => {
    const before = material({
      p: [[0, 145]],
      dd: [
        { start: 0, end: 145 },
        { start: 180, width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '180〜:P:直轄領']);
    expect(ddAt(after, 160)).toBe('P:直轄領');
  });

  it('後の記録が延びた先の年ちょうどに始まるときも、終了年を外してつなぐ', () => {
    const before = material({
      p: [[0, 145]],
      dd: [
        { start: 0, end: 145 },
        { start: 200, width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '200〜:P:直轄領']);
  });

  it('直轄領の後の記録が上位領域の終わりの年ちょうどに始まるときは、前の記録は延ばさない', () => {
    const before = material({
      p: [[0, 145]],
      q: [[145, null]],
      e: [[145, null]],
      dd: [
        { start: 0, end: 145 },
        { start: 145, parent: 'Q', width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜145:P:直轄領', '145〜:Q:直轄領']);
    expect(ddAt(after, 160)).toBe('Q:直轄領');
  });

  it('上位領域より前に終わっていた直轄領と、別の上位領域の直轄領は延ばさない', () => {
    const before = material({
      p: [[0, 145]],
      q: [[0, 145]],
      e: [[0, null]],
      dd: [
        { start: 0, end: 140 },
        { start: 140, parent: 'Q', end: 145, width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜140:P:直轄領', '140〜145:Q:直轄領']);
  });

  it('上位領域の終了年を外すと、一緒に終わっていた直轄領の終了年も外れる', () => {
    const before = material({
      p: [[0, 145]],
      dd: [
        { start: 0, end: 145 },
        { start: 300, width: 5 },
      ],
    });
    const after = writeEnd(before, 'P', 0, null);
    expect(recordsOf(after, 'DD')).toEqual(['0〜:P:直轄領', '300〜:P:直轄領']);
    expect(ddAt(after, 250)).toBe('P:直轄領');
  });
  it('上位領域より前に終わっていた直轄領だけがあるときも延ばさない', () => {
    const before = material({
      p: [[0, 145]],
      dd: [{ start: 0, end: 140 }],
    });
    const after = writeEnd(before, 'P', 0, 200);
    expect(recordsOf(after, 'DD')).toEqual(['0〜140:P:直轄領']);
    expect(ddAt(after, 160)).toBe('居ない');
  });

});

