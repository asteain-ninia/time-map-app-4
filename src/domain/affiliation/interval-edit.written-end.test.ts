// 集約地物の歴史の錨に終了年を書いたとき、変わるのはその歴史の錨の終わりだけで、後ろの歴史の錨は、国が存在しない年に
// あって中身が同じでも残る。
//
//   npx vitest run src/domain/affiliation/interval-edit.written-end.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { deleteAnchor, setEnd, type AnchorSeries } from '../anchor-series';
import { withName } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { asAnchorId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { endHereAt } from './dissolved-direct-domain';
import { editFeatureInterval, planEnding } from './interval-edit';

const calendar = getCalendar('gregorian');
const y = timePointYear;

type Spec = Omit<EntrySpec, 'year' | 'end'>;
const agg = (id: string, parent?: string): Spec => ({ features: [aggregate(id, parent)], vertices: [] });
const leaf = (id: string, x: number, parent: string): Spec => {
  const t = leafTile(id, x, 0, 8, 8, parent);
  return { features: [t.feature], vertices: t.vertices };
};
const renamed = (feature: Feature, name: string): Feature => ({ ...feature, attributes: withName(feature.attributes, name) });

function anchorAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

function edit(histories: readonly FeatureHistory[], id: string, op: (series: AnchorSeries) => ReturnType<typeof setEnd>): readonly FeatureHistory[] {
  const result = editFeatureInterval(histories, fid(id), op, calendar);
  if (!result.ok) throw new Error(`断られた: ${JSON.stringify(result.reason)}`);
  return result.histories;
}
/** 地物 `id` の、`anchorYear` 年に始まる歴史の錨に終了年 `end` を書く（null は消す）。 */
const writeEnd = (histories: readonly FeatureHistory[], id: string, anchorYear: number, end: number | null): readonly FeatureHistory[] =>
  edit(histories, id, (s) => setEnd(s, anchorAt(histories, id, anchorYear), end === null ? null : y(end), calendar));
/** 地物 `id` を `at` 年で終わらせる（［○年で終了する］）。 */
const endHere = (histories: readonly FeatureHistory[], id: string, anchorYear: number, at: number): readonly FeatureHistory[] =>
  edit(histories, id, (s) => setEnd(s, anchorAt(histories, id, anchorYear), y(at), calendar));

/** 地物 `id` の記録: 歴史の錨ごとの「始まりの年→終わりの年 種類」。 */
function recordsOf(histories: readonly FeatureHistory[], id: string): string[] {
  return (histories.find((h) => h.featureId === fid(id))?.series.entries ?? []).map((e) => {
    const self = e.anchor.snapshot.features.find((f) => f.id === fid(id));
    const body = self === undefined ? '空' : self.kind === FEATURE_KIND.Aggregate ? '集約' : String(self.kind);
    return `${String(e.start.year)}→${e.end === null ? '' : String(e.end.year)} ${body}`;
  });
}

/** 地物 `id` が存在する区間（「始まりの年-終わりの年」）。 */
function existsIn(histories: readonly FeatureHistory[], id: string): string[] {
  return existenceIntervals(existenceIndexOf(histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

/** 連合 U ＞ 国 P ＞ 州 c。どれも 1000 年から。 */
const nested = (): readonly FeatureHistory[] => [
  history('c', [{ year: 1000, ...leaf('c', 0, 'P') }]),
  history('P', [{ year: 1000, ...agg('P', 'U') }]),
  history('U', [{ year: 1000, ...agg('U') }]),
];

describe('集約地物の歴史の錨に終了年を書いて途切れを作る', () => {
  it('州を終わらせた後に国の最初の歴史の錨へ終了年を書くと、州の終了年を消しても国と連合は戻らない', () => {
    const cEnded = endHere(nested(), 'c', 1000, 1200);
    expect(recordsOf(cEnded, 'P')).toEqual(['1000→ 集約']);
    const pEnded = writeEnd(cEnded, 'P', 1000, 1100);
    expect(recordsOf(pEnded, 'P')).toEqual(['1000→1100 集約']);
    expect(existsIn(pEnded, 'P')).toEqual(['1000-1100']);
    expect(existsIn(pEnded, 'U')).toEqual(['1000-1100']);
    const cBack = writeEnd(pEnded, 'c', 1000, null);
    expect(existsIn(cBack, 'c')).toEqual(['1000-']);
    expect(existsIn(cBack, 'P')).toEqual(['1000-1100']);
    expect(existsIn(cBack, 'U')).toEqual(['1000-1100']);
  });

  it.each([
    ['中身が同じ', 'P'],
    ['改名した', '改名した国'],
  ])('B721: 国が存在しない年にある%s歴史の錨は、前の歴史の錨に終了年を書いても残る', (_, name) => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [
        { year: 1000, features: [renamed(aggregate('P'), 'P')], vertices: [] },
        { year: 1200, features: [renamed(aggregate('P'), 'P')], vertices: [] },
        { year: 1300, features: [renamed(aggregate('P'), name)], vertices: [] },
      ]),
    ];
    const after = writeEnd(start, 'P', 1000, 1100);
    expect(recordsOf(after, 'P')).toEqual(['1000→1100 集約', '1200→ 集約', '1300→ 集約']);
    expect(after[1]!.series.entries.slice(1)).toEqual(start[1]!.series.entries.slice(1));
    expect(existsIn(after, 'P')).toEqual(['1000-1100']);
  });

  it('後ろの歴史の錨の年に国が存在するなら、途切れの後にまた存在する', () => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('c2', [{ year: 1000, ...leaf('c2', 40, 'P') }]),
      history('P', [{ year: 1000, ...agg('P') }, { year: 1200, ...agg('P') }]),
    ];
    const after = writeEnd(start, 'P', 1000, 1100);
    expect(recordsOf(after, 'P')).toEqual(['1000→1100 集約', '1200→ 集約']);
    expect(existsIn(after, 'P')).toEqual(['1000-1100', '1200-']);
  });

  it('次の歴史の錨の始まりと同じ年を書いても途切れはできず、州の終了年を消すと国は途切れずに存在する', () => {
    // 州が終わった年に、国の側にも歴史の錨がある記録。
    const [, , u] = nested();
    const cEnded = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [{ year: 1000, ...agg('P', 'U') }, { year: 1200, ...agg('P', 'U') }]),
      u!,
    ];
    const after = writeEnd(cEnded, 'P', 1000, 1200);
    expect(recordsOf(after, 'P').map((r) => r.replace('→1200 ', '→ '))).toEqual(['1000→ 集約', '1200→ 集約']);
    const cBack = writeEnd(after, 'c', 1000, null);
    expect(existsIn(cBack, 'P')).toEqual(['1000-']);
  });

  it('国が存在しない年の歴史の錨に終了年を書いても、その後ろの歴史の錨は残る', () => {
    const start: readonly FeatureHistory[] = [
      history('c', [{ year: 1000, end: 1200, ...leaf('c', 0, 'P') }]),
      history('P', [{ year: 1000, ...agg('P') }, { year: 1200, ...agg('P') }, { year: 1300, ...agg('P') }]),
    ];
    // 1200 年の歴史の錨に終了年 1250 を書く。1200〜1250 年は 1 枚の面として続く（B74）。
    const after = writeEnd(start, 'P', 1200, 1250);
    expect(recordsOf(after, 'P')).toEqual(['1000→ 集約', '1200→1250 leaf', '1300→ 集約']);
  });
});

// 終了年を消すのは終了の取り消しで、終了なしで継続させる操作ではない（要件定義書の原則 6。B259）。下位領域のない
// 年は、終了年を入力する前と同じく存在しないまま残る。年を入力して延ばしたときだけ、その年まで末端地物として続く。
describe('B259: 国の終了年を消しても、下位領域の居ない年を 1 枚の面にして続けない', () => {
  /** 終了年なしの国 P（1000 年から）と、その下の州（id・始まりの年・終わりの年）。 */
  const country = (end: number | undefined, states: readonly (readonly [string, number, number | undefined])[]): readonly FeatureHistory[] => [
    ...states.map(([id, year, until], i) => history(id, [{ year, ...(until === undefined ? {} : { end: until }), ...leaf(id, i * 20, 'P') }])),
    history('P', [{ year: 1000, ...(end === undefined ? {} : { end }), ...agg('P') }]),
  ];

  it('州が 1500 年に終わった国の終了年 1800 を消すと、国は 1500 年より後に存在しない', () => {
    const after = writeEnd(country(1800, [['c', 1000, 1500]]), 'P', 1000, null);
    expect(recordsOf(after, 'P')).toEqual(['1000→ 集約']);
    expect(existsIn(after, 'P')).toEqual(['1000-1500']);
    // 後で州の終了年も消せば、国も一緒に続く。
    expect(existsIn(writeEnd(after, 'c', 1000, null), 'P')).toEqual(['1000-']);
  });

  it.each([
    ['州が 1500 年に終わった国', [['c', 1000, 1500]] as const, 1300],
    ['途中の年だけ州の居ない国', [['c', 1000, 1200], ['d', 1500, undefined]] as const, 1100],
    ['途中の年だけ州の居ない国（終了が州の居ない年）', [['c', 1000, 1200], ['d', 1500, undefined]] as const, 1300],
    ['州の居る期間が 2 つに離れ、どちらも終わる国', [['c', 1000, 1200], ['d', 1000, 1400], ['e', 1500, 1700]] as const, 1450],
  ])('%s: 終了年を書いて消すと、書く前の記録に戻る', (_, states, at) => {
    const start = country(undefined, states);
    const back = writeEnd(writeEnd(start, 'P', 1000, at), 'P', 1000, null);
    expect(back).toEqual(start);
  });

  it('年を書き入れて延ばしたときは、その年まで末端地物として続く', () => {
    const after = writeEnd(country(1800, [['c', 1000, 1500]]), 'P', 1000, 1900);
    expect(recordsOf(after, 'P').at(-1)).toBe('1500→1900 leaf');
    expect(existsIn(after, 'P')).toEqual(['1000-1900']);
  });

  it('B435: 2000 年から最上位になる州が居る国を 1500 年で終わらせて終了年を消すと、元の記録に戻る', () => {
    const top = leafTile('T', 20, 0, 8, 8);
    const start: readonly FeatureHistory[] = [
      history('U', [{ year: 1000, end: 2000, ...leaf('U', 0, 'P') }]),
      history('T', [{ year: 1700, ...leaf('T', 20, 'P') }, { year: 2000, features: [top.feature], vertices: top.vertices }]),
      history('P', [{ year: 1000, ...agg('P') }]),
    ];
    expect(writeEnd(writeEnd(start, 'P', 1000, 1500), 'P', 1000, null)).toEqual(start);
  });

  // B994（所有者 2026-12-30）: 写しただけと確認できれば、終了年の解除で元の不在に戻す。
  it('年を書いて延ばした期間に修正が無ければ、終了年を消すと国は元の不在に戻る', () => {
    const extended = writeEnd(country(undefined, [['c', 1000, 1500]]), 'P', 1000, 1800);
    expect(recordsOf(extended, 'P').at(-1)).toBe('1500→1800 leaf');
    expect(writeEnd(extended, 'P', 1500, null)).toEqual(country(undefined, [['c', 1000, 1500]]));
  });

  describe('延ばした期間の歴史の錨を削除する', () => {
    const remove = (histories: readonly FeatureHistory[], year: number) =>
      editFeatureInterval(histories, fid('P'), (s) => deleteAnchor(s, anchorAt(histories, 'P', year), calendar), calendar);
    const removed = (histories: readonly FeatureHistory[], year: number): readonly FeatureHistory[] => {
      const result = remove(histories, year);
      if (!result.ok) throw new Error(`断られた: ${JSON.stringify(result.reason)}`);
      return result.histories;
    };
    /** P の `year` 年の歴史の錨の形を、頂点を 1 つ動かして直す。 */
    const reshaped = (histories: readonly FeatureHistory[], year: number): readonly FeatureHistory[] =>
      histories.map((h) => h.featureId !== fid('P') ? h : { ...h, series: { entries: h.series.entries.map((e) => {
        if (e.start.year !== year) return e;
        const [first, ...rest] = [...e.anchor.snapshot.vertices.byId.values()];
        const moved = createVertex(first!.id, createCoordinate(first!.coordinate.lon - 1, first!.coordinate.lat));
        return { ...e, anchor: createAnchor(e.anchor.id, createAnchorSnapshot(e.anchor.snapshot.features, createVertexStore([moved, ...rest]))) };
      }) } });
    const two = [['c', 1000, 1500], ['d', 1000, 1500]] as const;

    it('下位領域の居ない年は、延ばす前と同じく存在しない', () => {
      const extended = writeEnd(country(undefined, two), 'P', 1000, 1800);
      expect(existsIn(extended, 'P')).toEqual(['1000-1800']);
      const back = removed(extended, 1500);
      expect(recordsOf(back, 'P')).toEqual(['1000→1800 集約']);
      expect(existsIn(back, 'P')).toEqual(['1000-1500']);
      // 書いた終了年は残る。それも消せば、延ばす前の記録に戻る。
      expect(writeEnd(back, 'P', 1000, null)).toEqual(country(undefined, two));
    });

    it('終わりのある国を延ばした形でも同じ', () => {
      const back = removed(writeEnd(country(1500, two), 'P', 1000, 1800), 1500);
      expect(existsIn(back, 'P')).toEqual(['1000-1500']);
    });

    it('以前の版で延ばした期間の終了年を消して続けた保存記録でも、錨の削除は同じ', () => {
      const bounded = writeEnd(country(undefined, two), 'P', 1000, 1800);
      // 旧版（B994）で作られた記録を再現する。今の終了年解除の判定を迂回するのはこの材料だけ。
      const endless = bounded.map((h) => h.featureId !== fid('P') ? h : {
        ...h, series: { entries: h.series.entries.map((e) => e.start.year === 1500 ? { ...e, end: null } : e) },
      });
      expect(removed(endless, 1500)).toEqual(country(undefined, two));
    });

    it('形を直してあれば、その年を言って断る', () => {
      const extended = reshaped(writeEnd(country(undefined, two), 'P', 1000, 1800), 1500);
      const result = remove(extended, 1500);
      expect(result.ok ? 'ok' : result.reason).toEqual({ code: 'extendedShapeDiffers', at: y(1500) });
    });

    it('［1500年で終了する］なら、形を直した後でも削除でき、国は 1500 年から存在しない', () => {
      const extended = reshaped(writeEnd(country(undefined, two), 'P', 1000, 1800), 1500);
      const plan = planEnding(extended, fid('P'), y(1500), calendar);
      expect(plan?.removedAnchor?.entry.start).toEqual(y(1500));
      const after = edit(extended, 'P', (s) => endHereAt(extended, s, fid('P'), anchorAt(extended, 'P', 1500), y(1500), calendar) as ReturnType<typeof setEnd>);
      expect(existsIn(after, 'P')).toEqual(['1000-1500']);
    });

    it('延ばした期間に、形を直した歴史の錨がもう 1 本あれば、削除した歴史の錨の年だけ存在しなくなる', () => {
      const extended = writeEnd(country(undefined, two), 'P', 1000, 1800);
      const split = extended.map((h) => h.featureId !== fid('P') ? h : { ...h, series: { entries: h.series.entries.flatMap((e) =>
        e.start.year !== 1500 ? [e] : [{ ...e, end: y(1600) }, { ...e, anchor: createAnchor(asAnchorId('P-1600'), e.anchor.snapshot), start: y(1600) }]) } });
      const later = reshaped(split, 1600);
      const back = removed(later, 1500);
      expect(recordsOf(back, 'P')).toEqual(['1000→1600 集約', '1600→1800 leaf']);
      expect(existsIn(back, 'P')).toEqual(['1000-1500', '1600-1800']);
      // 残った 1 本は形を直してあるので断る。
      const result = remove(back, 1600);
      expect(result.ok ? 'ok' : result.reason).toEqual({ code: 'extendedShapeDiffers', at: y(1600) });
      // 直していなければ、間に存在しない年があっても、最後にあった下位領域の形と比べて削除できる。
      expect(existsIn(removed(removed(split, 1500), 1600), 'P')).toEqual(['1000-1500']);
    });

    it('上位領域の連合も、国の居ない年は存在しなくなる', () => {
      const cEnded = endHere(nested(), 'c', 1000, 1500);
      const extended = writeEnd(cEnded, 'P', 1000, 1800);
      expect(existsIn(extended, 'U')).toEqual(['1000-1800']);
      const result = remove(extended, 1500);
      if (!result.ok) throw new Error(JSON.stringify(result.reason));
      expect(existsIn(result.histories, 'U')).toEqual(['1000-1500']);
      expect(result.cascaded.map((c) => [c.featureId, c.at.year])).toEqual([[fid('U'), 1500]]);
    });
  });
});
