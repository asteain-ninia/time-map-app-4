// 直轄領の名前・色を上位領域に揃える処理の変異検査で、ほかの検査では落ちなかった分岐を結果の記録で固定する。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { withAttributes, withColor, type Feature } from '../feature';
import { asAnchorId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { markDirectDomainEdits, releaseMovedDirectDomains, syncDirectDomainLooks } from './direct-domain-follow';

const CAL = getCalendar('gregorian');
const Y = timePointYear;
const color = (fill: string): ColorInfo => createColorInfo(false, fill, '#000001', '#000002');
const RED = color('#ff0000');
const BLUE = color('#0000ff');
const GREEN = color('#00ff00');
const styled = <F extends Feature>(f: F, name: string, c: ColorInfo): F =>
  withColor(withAttributes(f, createBasicAttributes(name, 0, 1)), c);

type Marks = { readonly directDomainNamedByUser?: true; readonly directDomainColorByUser?: true };
const NAMED: Marks = { directDomainNamedByUser: true };
const COLORED: Marks = { directDomainColorByUser: true };
const dd = (name: string, c: ColorInfo = RED, marks: Marks = {}, parentId: string | undefined = 'P'): Feature => ({
  ...styled(leafTile('d', 0, 0, 8, 8, parentId).feature, name, c),
  directDomain: true as const,
  ...marks,
});
const VERTICES = leafTile('d', 0, 0, 8, 8).vertices;
const parent = (name: string, c: ColorInfo = RED, id = 'P'): Feature => styled(aggregate(id), name, c);
type Row = readonly [year: number, feature: Feature, end?: number];
const own = (id: string, rows: readonly Row[]): FeatureHistory =>
  history(id, rows.map(([year, f, end]) => ({ year, ...(end === undefined ? {} : { end }), features: [f], vertices: VERTICES })));
/** 歴史の錨の番号を付け替えた系列。 */
const withIds = (h: FeatureHistory, ids: readonly string[]): FeatureHistory => ({
  ...h,
  series: { entries: h.series.entries.map((e, i) => ({ ...e, anchor: { ...e.anchor, id: asAnchorId(ids[i]!) } })) },
});
const rowsOf = (histories: readonly FeatureHistory[], id = 'd') =>
  histories.find((h) => h.featureId === fid(id))!.series.entries.map((e) => {
    const f = e.anchor.snapshot.features[0]!;
    return {
      year: e.start.year,
      name: f.attributes.name,
      fill: f.color.fillColor,
      named: f.directDomainNamedByUser === true,
      colored: f.directDomainColorByUser === true,
      domain: f.directDomain === true,
    };
  });
const looks = (histories: readonly FeatureHistory[]) => rowsOf(histories).map((r) => [r.year, r.name, r.fill]);
const sync = (after: readonly FeatureHistory[], before: readonly FeatureHistory[]) =>
  syncDirectDomainLooks(after, [fid('P')], before, CAL);

describe('syncDirectDomainLooks: 自動配色が付けた上位領域と違う色', () => {
  const P = own('P', [[1000, parent('P')]]);

  it('編集で新しくできた歴史の錨でも、同じ年の前の記録と色が変わっていなければ残す', () => {
    const before = [P, own('d', [[1000, dd('P 直轄領', BLUE)]])];
    const after = [P, own('d', [[1000, dd('P 直轄領', BLUE)], [1200, dd('P 直轄領', BLUE)]])];
    expect(looks(sync(after, before))).toEqual([[1000, 'P 直轄領', '#0000ff'], [1200, 'P 直轄領', '#0000ff']]);
  });

  it('開始年を前へ動かした歴史の錨は、動かす前の年の記録と比べて残す', () => {
    const before = [P, own('d', [[1200, dd('P 直轄領', BLUE)]])];
    const after = [P, own('d', [[1100, dd('P 直轄領', BLUE)]])];
    expect(looks(sync(after, before))).toEqual([[1100, 'P 直轄領', '#0000ff']]);
  });

  it('開始年を、上位領域の色が違う年へ動かしたなら、その年だけ上位領域の色に揃え、前からあった年の色は残す', () => {
    const recolored = own('P', [[1000, parent('P', GREEN)], [1200, parent('P', RED)]]);
    const before = [recolored, own('d', [[1200, dd('P 直轄領', BLUE)]])];
    const after = [recolored, own('d', [[1100, dd('P 直轄領', BLUE)]])];
    expect(looks(sync(after, before))).toEqual([[1100, 'P 直轄領', '#00ff00'], [1200, 'P 直轄領', '#0000ff']]);
  });

  /** 自動配色の青い直轄領の記録 1 本（終了年は省ける）。 */
  const blue = (year: number, end?: number) => own('d', [end === undefined ? [year, dd('P 直轄領', BLUE)] : [year, dd('P 直轄領', BLUE), end]]);
  const B = '#0000ff';
  const G = '#00ff00';
  const R = '#ff0000';
  // [形, 編集の前の P, 編集の前の直轄領, 編集の後の P, 編集の後の直轄領, 揃えた後の直轄領の年と色]
  const P2 = own('P', [[1000, parent('P', GREEN)], [1200, parent('P')]]);
  const cases: readonly (readonly [string, FeatureHistory, FeatureHistory, FeatureHistory, FeatureHistory, readonly (readonly [number, string])[]])[] = [
    ['P の開始年をより新しい年へ', P, blue(1000), own('P', [[1200, parent('P')]]), blue(1000), [[1000, B]]],
    ['P の開始年をより古い年へ', own('P', [[1200, parent('P')]]), blue(1000), P, blue(1000), [[1000, B]]],
    ['P の開始年を、直轄領の記録の途中まで', own('P', [[1200, parent('P')]]), blue(1000), own('P', [[1100, parent('P')]]), blue(1000), [[1000, B]]],
    ['P の色が変わる年をより新しい年へ', P2, own('d', [[1000, dd('P 直轄領', GREEN)], [1200, dd('P 直轄領', BLUE)]]),
      own('P', [[1000, parent('P', GREEN)], [1300, parent('P')]]), own('d', [[1000, dd('P 直轄領', GREEN)], [1200, dd('P 直轄領', BLUE)]]),
      [[1000, G], [1200, G], [1300, B]]],
    ['P の色が変わる年をより古い年へ', P2, blue(1000), own('P', [[1000, parent('P', GREEN)], [1100, parent('P')]]), blue(1000), [[1000, B], [1100, R], [1200, B]]],
    ['直轄領の開始年を、P の色が変わる年より新しい年へ', P2, blue(1000), P2, blue(1300), [[1300, B]]],
    ['直轄領の開始年を、P の色が変わる年より古い年へ', P2, blue(1400), P2, blue(1100), [[1100, G], [1200, B]]],
    ['直轄領の終了年を、P の色が変わる年より新しい年へ', P2, blue(1000, 1100), P2, blue(1000, 1500), [[1000, B], [1200, R]]],
    ['P の 1 本目だけ色を変える', P2, blue(1000), own('P', [[1000, parent('P')], [1200, parent('P')]]), blue(1000), [[1000, R], [1200, B]]],
    ['P の 2 本目を、1 本目と同じ色へ変える', P2, blue(1000), own('P', [[1000, parent('P', GREEN)], [1200, parent('P', GREEN)]]), blue(1000), [[1000, B], [1200, G]]],
    ['P の 3 本目を、2 本目と同じ色へ変える', own('P', [[1000, parent('P')], [1200, parent('P', GREEN)], [1400, parent('P', color('#800080'))]]), blue(1000),
      own('P', [[1000, parent('P')], [1200, parent('P', GREEN)], [1400, parent('P', GREEN)]]), blue(1000), [[1000, B], [1400, G]]],
    ['P の色が変わる歴史の錨を消す', P2, blue(1000), own('P', [[1000, parent('P', GREEN)]]), blue(1000), [[1000, B], [1200, G]]],
    ['直轄領の終了年を、別の直轄領の記録より古い年まで', P2, own('d', [[1000, dd('P 直轄領', BLUE), 1100], [1500, dd('P 直轄領', BLUE)]]),
      P2, own('d', [[1000, dd('P 直轄領', BLUE), 1300], [1500, dd('P 直轄領', BLUE)]]), [[1000, B], [1200, R], [1500, B]]],
    ['P が途切れている年に、編集の前だけ P の記録がある', own('P', [[1000, parent('P', GREEN), 1100], [1200, parent('P')], [1500, parent('P')]]), blue(1000),
      own('P', [[1000, parent('P'), 1100], [1500, parent('P', GREEN)]]), blue(1000), [[1000, R], [1500, G]]],
  ];
  it.each(cases)('%s: 編集の前と上位領域の色が同じ年だけ残し、余計な年では割らない', (_name, p, d, pAfter, dAfter, want) => {
    const out = sync([pAfter, dAfter], [p, d]);
    expect(looks(out)).toEqual(want.map(([year, fill]) => [year, 'P 直轄領', fill]));
    expect(out[1]!.series.entries.at(-1)!.end).toEqual(dAfter.series.entries.at(-1)!.end);
  });

  it('P の無い年の分を別の番号の歴史の錨に分けても、前からあった年の色を残す', () => {
    const orphan: Feature = { ...styled(leafTile('d', 0, 0, 8, 8).feature, 'P 直轄領', BLUE), directDomain: true as const };
    const after = withIds(own('d', [[900, orphan], [1000, dd('P 直轄領', BLUE)]]), ['anchor-d-0', '割れた分']);
    expect(looks(sync([P, after], [P, blue(1400)]))).toEqual([[900, 'P 直轄領', B], [1000, 'P 直轄領', B]]);
  });

  it('記録を途中で割る年でも、改名は名前だけを揃える', () => {
    const renamed = own('P', [[1000, parent('Q', GREEN)], [1200, parent('P')]]);
    expect(looks(sync([renamed, blue(1000)], [P2, blue(1000)]))).toEqual([[1000, 'Q 直轄領', B], [1200, 'P 直轄領', B]]);
  });

  it('途中の年の直轄領の色の印は、書き換えない', () => {
    const marked = own('d', [[1200, dd('P 直轄領', BLUE, COLORED)]]);
    const moved = own('d', [[1100, dd('P 直轄領', BLUE, COLORED)]]);
    expect(looks(sync([P2, moved], [P2, marked]))).toEqual([[1100, 'P 直轄領', B]]);
  });

  it('利用者が色を付けた印を外した記録と、色が変わった記録は、上位領域の色に揃える', () => {
    const after = [P, own('d', [[1000, dd('P 直轄領', BLUE)]])];
    expect(looks(sync(after, [P, own('d', [[1000, dd('P 直轄領', BLUE, COLORED)]])]))).toEqual([[1000, 'P 直轄領', '#ff0000']]);
    expect(looks(sync(after, [P, own('d', [[1000, dd('P 直轄領', GREEN)]])]))).toEqual([[1000, 'P 直轄領', '#ff0000']]);
  });
});

describe('syncDirectDomainLooks: 直轄領の記録を割る年', () => {
  it('利用者が決めた側だけが変わる年と、名前も色も変わらない上位領域の歴史の錨では割らない', () => {
    const domain = (marks: Marks) => [own('d', [[1000, dd('P 直轄領', RED, marks)]])];
    const renamed = own('P', [[1000, parent('P')], [1200, parent('Q')]]);
    const recolored = own('P', [[1000, parent('P')], [1200, parent('P', BLUE)]]);
    const same = own('P', [[1000, parent('P')], [1200, parent('P')]]);
    for (const [p, marks] of [[renamed, NAMED], [recolored, COLORED], [same, {}]] as const) {
      const histories = [p, ...domain(marks)];
      expect(sync(histories, histories)).toBe(histories);
    }
  });

  it('割ってできる歴史の錨の番号がほかの年の歴史の錨と重なるときも、どの記録も失わない', () => {
    const P = own('P', [[1000, parent('P')], [1200, parent('Q')]]);
    const domain = withIds(own('d', [[1000, dd('P 直轄領')], [1500, dd('Q 直轄領')]]), ['a', 'anchor:d@1200']);
    const out = sync([P, domain], [P, domain]);
    expect(looks(out)).toEqual([[1000, 'P 直轄領', '#ff0000'], [1200, 'Q 直轄領', '#ff0000'], [1500, 'Q 直轄領', '#ff0000']]);
    const ids = out[1]!.series.entries.map((e) => e.anchor.id);
    expect(new Set(ids).size).toBe(3);
  });
});

describe('markDirectDomainEdits: 保存した名前を新しい年へ運ぶ範囲', () => {
  const P = own('P', [[1000, parent('P')], [1200, parent('Q')]]);
  const mark = (before: readonly Row[], after: readonly Row[], histories: readonly FeatureHistory[] = [P]) => {
    const entries = markDirectDomainEdits(own('d', before).series, own('d', after).series, fid('d'), histories, Y(1000), CAL);
    return rowsOf([{ featureId: fid('d'), series: entries }]).map((r) => [r.year, r.name, r.named]);
  };

  it('引き継いだ記録の印は、その年の上位領域の名前でなく、保存した年の名前で決める', () => {
    expect(mark(
      [[1000, dd('P 直轄領')], [1200, dd('P 直轄領')]],
      [[1000, dd('Q 直轄領')], [1200, dd('Q 直轄領')]],
    )).toEqual([[1000, 'Q 直轄領', true], [1200, 'Q 直轄領', true]]);
  });

  it('上位領域の記録が無い年に付けた名前にも印を付ける', () => {
    expect(mark([[1000, dd('P 直轄領')]], [[1000, dd('王領')]], [])).toEqual([[1000, '王領', true]]);
  });

  it('既定の名前に戻したときは、新しい年の印の無い記録を書き換えない', () => {
    expect(mark(
      [[1000, dd('王領', RED, NAMED)], [1200, dd('Q 直轄領')]],
      [[1000, dd('P 直轄領', RED, NAMED)], [1200, dd('Q 直轄領')]],
    )).toEqual([[1000, 'P 直轄領', false], [1200, 'Q 直轄領', false]]);
  });

  it('ほかの上位領域の直轄領になる年で止め、元の上位領域に戻る年からも運ばない', () => {
    const later: readonly Row[] = [[1200, dd('R 直轄領', RED, {}, 'R')], [1400, dd('Q 直轄領')]];
    expect(mark([[1000, dd('P 直轄領')], ...later], [[1000, dd('王領')], ...later])).toEqual([
      [1000, '王領', true], [1200, 'R 直轄領', false], [1400, 'Q 直轄領', false],
    ]);
  });

  it('利用者が別の名前を付けた年で止め、そこから新しい年へも運ばない', () => {
    const later: readonly Row[] = [[1200, dd('旧領', RED, NAMED)], [1400, dd('Q 直轄領')]];
    expect(mark([[1000, dd('P 直轄領')], ...later], [[1000, dd('王領')], ...later])).toEqual([
      [1000, '王領', true], [1200, '旧領', true], [1400, 'Q 直轄領', false],
    ]);
  });

  it('同じ名前の印がある年では止めず、その先の印の無い記録へ運ぶ', () => {
    const later: readonly Row[] = [[1200, dd('王領', RED, NAMED)], [1400, dd('Q 直轄領')]];
    expect(mark([[1000, dd('P 直轄領')], ...later], [[1000, dd('王領')], ...later])).toEqual([
      [1000, '王領', true], [1200, '王領', true], [1400, '王領', true],
    ]);
  });
});

describe('releaseMovedDirectDomains: 移した直轄領の印を外す年', () => {
  const domainYears = (before: readonly Row[], after: readonly Row[]) => {
    const out = releaseMovedDirectDomains([own('d', before)], [own('d', after)], [fid('d')], Y(1000), CAL);
    return rowsOf(out).map((r) => [r.year, r.domain]);
  };

  it('移した年ちょうどから外し、移した年より古い記録と、また元の上位領域を指す記録は直轄領のまま', () => {
    const past: Row = [500, dd('d', RED, {}, 'R')];
    const back: Row = [1500, dd('d')];
    expect(domainYears(
      [past, [1000, dd('d')], back],
      [past, [1000, dd('d', RED, {}, 'Q')], back],
    )).toEqual([[500, true], [1000, false], [1500, true]]);
  });

  it('移した年にふつうの面だったものは、新しい年の直轄領の印を外さない', () => {
    const plain = (parentId: string): Feature => leafTile('d', 0, 0, 8, 8, parentId).feature;
    const later: Row = [1500, dd('d')];
    expect(domainYears([[1000, plain('Q')], later], [[1000, plain('R')], later])).toEqual([[1000, false], [1500, true]]);
  });

  it('上位領域の無い直轄領を移したときは、上位領域を得た記録だけから外し、前から上位領域を指す記録は残す', () => {
    const orphan: Feature = { ...leafTile('d', 0, 0, 8, 8).feature, directDomain: true as const };
    const later: Row = [1500, dd('d')];
    expect(domainYears([[1000, orphan], later], [[1000, dd('d', RED, {}, 'Q')], later])).toEqual([[1000, false], [1500, true]]);
  });

  it('移していない直轄領は、確定の前に記録が無くても触らない', () => {
    const before = [own('d', [[1000, dd('d')]])];
    const created = { ...dd('e'), id: fid('e') };
    const after = [own('d', [[1000, dd('d', RED, {}, 'Q')]]), own('e', [[1000, created]])];
    const out = releaseMovedDirectDomains(before, after, [fid('d')], Y(1000), CAL);
    expect(rowsOf(out, 'd').map((r) => r.domain)).toEqual([false]);
    expect(out[1]).toBe(after[1]);
  });
});
