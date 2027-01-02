// 編集が止まる年（`edit-stop.ts`）の例。要件定義書 §4.7 の原則 2・3 と FR-55。
//
// 材料は、系列を直接組む。`h('id', [記録…])` が 1 つの地物の系列で、`rec(年, 引く頂点)` が歴史の錨、
// `sec(年, 引く頂点)` が二次錨。原因は `'地物@年'` の形の歴史の錨の id で比べる。
//
// この 1 本だけ走らせる:
//   npx vitest run src/domain/editing/edit-stop.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, withEntrySecondary, type AnchorEnd, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createAggregateFeature, createLeafFeature } from '../feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type VertexId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { compare } from '../time/normalized';
import {
  timePointYear as y,
  timePointYearMonth,
  timePointYearMonthDay,
  type TimePoint,
} from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { featureEditStop, nextHistoryAnchorIn, vertexEditStops, type EditStop } from './edit-stop';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** 記録 1 本の材料。`cites` が空なら、形を持たない集約地物の記録。 */
interface Rec {
  readonly start: TimePoint;
  readonly cites: readonly string[];
  readonly secondary: boolean;
  readonly end: AnchorEnd | null;
  /** 頂点の座標をずらす量。止まる年が座標に依らないことを確かめる例で使う。 */
  readonly shift: number;
  /** 頂点の表に持つ頂点。null なら、引く頂点と同じ。 */
  readonly held: readonly string[] | null;
}
const at = (t: number | TimePoint): TimePoint => (typeof t === 'number' ? y(t) : t);
const rec = (start: number | TimePoint, cites: readonly string[], more: Partial<Rec> = {}): Rec => ({
  start: at(start),
  cites,
  secondary: false,
  end: null,
  shift: 0,
  held: null,
  ...more,
});
const sec = (start: number | TimePoint, cites: readonly string[], more: Partial<Rec> = {}): Rec =>
  rec(start, cites, { ...more, secondary: true });

const label = (t: TimePoint): string =>
  [t.year, ...('month' in t ? [t.month] : []), ...('day' in t ? [t.day] : [])].join('-');

function entryOf(id: string, { start, cites, secondary, end, shift, held }: Rec): AnchorEntry {
  const featureId = asFeatureId(id);
  const attributes = createBasicAttributes(id, 0, 0);
  const vertexIds = cites.map(asVertexId);
  const feature =
    cites.length === 0
      ? createAggregateFeature(featureId, attributes, color)
      : createLeafFeature(
          featureId,
          attributes,
          color,
          createShape([createTerritoryRing(asRingId(`r-${id}`), vertexIds)]),
        );
  const vertices = createVertexStore(
    (held?.map(asVertexId) ?? vertexIds).map((v, i) => createVertex(v, { lon: i + shift, lat: i * 2 })),
  );
  const anchor = createAnchor(asAnchorId(`${id}@${label(start)}`), createAnchorSnapshot([feature], vertices));
  return withEntrySecondary(createAnchorEntry(anchor, start, end), secondary);
}

const h = (id: string, recs: readonly Rec[]): FeatureHistory => ({
  featureId: asFeatureId(id),
  series: { entries: recs.map((r) => entryOf(id, r)) },
});

const ids = (...raw: string[]): VertexId[] => raw.map(asVertexId);
const fid = asFeatureId;

/** 止まる年と原因を、`{ 年, [地物:歴史の錨の id…] }` の形にする。 */
function shown(stop: EditStop | null | undefined): { at: string; causes: string[] } | null {
  if (stop === null || stop === undefined) return null;
  for (const cause of stop.causes) expect(compare(cause.start, stop.at, cal)).toBe(0);
  return { at: label(stop.at), causes: stop.causes.map((c) => `${String(c.featureId)}:${String(c.anchorId)}`) };
}
const vertexStop = (
  histories: readonly FeatureHistory[],
  vertex: string,
  time: number | TimePoint,
): ReturnType<typeof shown> => shown(vertexEditStops(histories, ids(vertex), at(time), cal).get(asVertexId(vertex)));
const featureStop = (
  histories: readonly FeatureHistory[],
  feature: string,
  time: number | TimePoint,
): ReturnType<typeof shown> => shown(featureEditStop(histories, [fid(feature)], at(time), cal));

describe('原則 3 の例: ハルナ君主国だけに 1600 年の歴史の錨がある国境', () => {
  // 国境の角は b。ハルナ君主国は h1・h2、デーレ共和国は d1・d2 を自分だけで引く。
  it('1200 年にハルナ君主国の側から国境を動かすと、ハルナ君主国の 1600 年の手前で止まる', () => {
    const histories = [
      h('haruna', [rec(1000, ['b', 'h1', 'h2']), rec(1600, ['b', 'h1', 'h2'])]),
      h('dere', [rec(1000, ['b', 'd1', 'd2'])]),
    ];
    expect(vertexStop(histories, 'b', 1200)).toEqual({ at: '1600', causes: ['haruna:haruna@1600'] });
    // デーレ共和国の項目は止まらない。ハルナ君主国の項目は、同じ 1600 年で止まる。
    expect(featureStop(histories, 'dere', 1200)).toBeNull();
    expect(featureStop(histories, 'haruna', 1200)).toEqual({ at: '1600', causes: ['haruna:haruna@1600'] });
  });

  // 動かした後の記録。動いた角は新しい番号 b2 になり、デーレ共和国には 1200 年と 1600 年に二次錨ができる。
  const moved = [
    h('haruna', [rec(1000, ['b', 'h1', 'h2']), rec(1200, ['b2', 'h1', 'h2']), rec(1600, ['b', 'h1', 'h2'])]),
    h('dere', [rec(1000, ['b', 'd1', 'd2']), sec(1200, ['b2', 'd1', 'd2']), sec(1600, ['b', 'd1', 'd2'])]),
  ];

  it('続けて 1100 年のデーレ共和国を改名しても、二次錨では止まらない', () => {
    expect(featureStop(moved, 'dere', 1100)).toBeNull();
    expect(nextHistoryAnchorIn(moved[1]!.series, y(1100), cal)).toBeUndefined();
  });

  it('1050 年にデーレ共和国の側から同じ角を動かすと、ハルナ君主国の 1200 年の手前で止まる', () => {
    // デーレ共和国自身には歴史の錨が無く、ハルナ君主国の 1200 年の歴史の錨は b を参照していない。
    expect(vertexStop(moved, 'b', 1050)).toEqual({ at: '1200', causes: ['haruna:haruna@1200'] });
  });

  it('1300 年に動いた角をデーレ共和国の側から動かすと、ハルナ君主国の 1600 年の手前で止まる', () => {
    // 1300 年に効いているデーレ共和国の記録は二次錨で、b2 を引いている。
    expect(vertexStop(moved, 'b2', 1300)).toEqual({ at: '1600', causes: ['haruna:haruna@1600'] });
  });
});

describe('地物の項目が止まる年', () => {
  it('見ている年より新しい最初の歴史の錨の開始を返し、原因にその錨を挙げる', () => {
    const histories = [h('f', [rec(1000, ['a', 'b', 'c']), rec(1500, ['a', 'b', 'c']), rec(1800, ['a', 'b', 'c'])])];
    expect(featureStop(histories, 'f', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    expect(featureStop(histories, 'f', 900)).toEqual({ at: '1000', causes: ['f:f@1000'] });
    expect(featureStop(histories, 'f', 1900)).toBeNull();
    expect(nextHistoryAnchorIn(histories[0]!.series, y(1200), cal)).toBe(histories[0]!.series.entries[1]);
  });

  it('二次錨だけが並ぶときは止まらず、二次錨より新しい歴史の錨があれば、そこで止まる', () => {
    const only = [h('f', [rec(1000, ['a', 'b', 'c']), sec(1200, ['a', 'b', 'c']), sec(1400, ['a', 'b', 'c'])])];
    expect(featureStop(only, 'f', 1100)).toBeNull();
    const behind = [
      h('f', [rec(1000, ['a', 'b', 'c']), sec(1200, ['a', 'b', 'c']), sec(1400, ['a', 'b', 'c']), rec(1700, ['a', 'b', 'c'])]),
    ];
    expect(featureStop(behind, 'f', 1100)).toEqual({ at: '1700', causes: ['f:f@1700'] });
    expect(featureStop(behind, 'f', 1400)).toEqual({ at: '1700', causes: ['f:f@1700'] });
  });

  it('見ている年ちょうどの歴史の錨は数えない', () => {
    const histories = [h('f', [rec(1000, ['a', 'b', 'c']), rec(1500, ['a', 'b', 'c']), rec(1800, ['a', 'b', 'c'])])];
    expect(featureStop(histories, 'f', 1500)).toEqual({ at: '1800', causes: ['f:f@1800'] });
    expect(featureStop(histories, 'f', 1800)).toBeNull();
    // 1500 年 1 月 1 日は、年だけで持つ 1500 年と同じ歴上点。
    expect(featureStop(histories, 'f', timePointYearMonthDay(1500, 1, 1))).toEqual({ at: '1800', causes: ['f:f@1800'] });
    expect(featureStop(histories, 'f', timePointYearMonthDay(1499, 12, 31))).toEqual({ at: '1500', causes: ['f:f@1500'] });
  });

  it('途切れをまたいで、次の歴史の錨の年を返す（終わりの年は数えない）', () => {
    const histories = [
      h('f', [rec(1000, ['a', 'b', 'c'], { end: y(1200) }), rec(1500, ['a', 'b', 'c'])]),
      h('g', [rec(1000, ['a', 'b', 'c'], { end: y(1200) }), sec(1500, ['a', 'b', 'c']), rec(1700, ['a', 'b', 'c'])]),
    ];
    expect(featureStop(histories, 'f', 1100)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    // 途切れの中の年でも同じ。
    expect(featureStop(histories, 'f', 1300)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    // 途切れの次の記録が二次錨なら、それも飛ばす。
    expect(featureStop(histories, 'g', 1100)).toEqual({ at: '1700', causes: ['g:g@1700'] });
  });

  it('系列の記録が古い順に並んでいなくても、いちばん古い歴史の錨を取る', () => {
    const histories = [h('f', [rec(1800, ['a', 'b', 'c']), rec(1000, ['a', 'b', 'c']), rec(1500, ['a', 'b', 'c'])])];
    expect(featureStop(histories, 'f', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    expect(vertexStop(histories, 'a', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
  });

  it('月日まで持つ年でも、歴上点の順で比べる', () => {
    const histories = [
      h('f', [
        rec(timePointYearMonth(1960, 1), ['a', 'b', 'c']),
        rec(timePointYearMonth(1960, 7), ['a', 'b', 'c']),
        rec(timePointYearMonthDay(1960, 7, 15), ['a', 'b', 'c']),
      ]),
    ];
    expect(featureStop(histories, 'f', timePointYearMonth(1960, 3))).toEqual({ at: '1960-7', causes: ['f:f@1960-7'] });
    expect(featureStop(histories, 'f', timePointYearMonthDay(1960, 7, 1))).toEqual({
      at: '1960-7-15',
      causes: ['f:f@1960-7-15'],
    });
    expect(featureStop(histories, 'f', 1959)).toEqual({ at: '1960-1', causes: ['f:f@1960-1'] });
    expect(featureStop(histories, 'f', 1960)).toEqual({ at: '1960-7', causes: ['f:f@1960-7'] });
  });

  it('系列を 2 つ渡すと、古いほうの歴史の錨で止まる（直轄領だけの国で、国と直轄領の両方を渡す形）', () => {
    const histories = [
      h('kuni', [rec(1000, []), rec(1500, [])]),
      h('chokkatsu', [rec(1000, ['a', 'b', 'c']), rec(1300, ['a', 'b', 'c']), rec(1500, ['a', 'b', 'c'])]),
      h('hoka', [rec(1000, ['x', 'y', 'z']), rec(1100, ['x', 'y', 'z'])]),
    ];
    const both = [fid('kuni'), fid('chokkatsu')];
    expect(shown(featureEditStop(histories, both, y(1200), cal))).toEqual({
      at: '1300',
      causes: ['chokkatsu:chokkatsu@1300'],
    });
    // 同じ年に両方の歴史の錨があれば、両方を地物の id の順で挙げる。渡した順には依らない。
    const tie = { at: '1500', causes: ['chokkatsu:chokkatsu@1500', 'kuni:kuni@1500'] };
    expect(shown(featureEditStop(histories, both, y(1400), cal))).toEqual(tie);
    expect(shown(featureEditStop([...histories].reverse(), [...both].reverse(), y(1400), cal))).toEqual(tie);
    expect(featureStop(histories, 'kuni', 1200)).toEqual({ at: '1500', causes: ['kuni:kuni@1500'] });
    expect(shown(featureEditStop(histories, [], y(1200), cal))).toBeNull();
    expect(shown(featureEditStop(histories, [fid('inai')], y(1200), cal))).toBeNull();
  });
});

describe('頂点が止まる年', () => {
  it('その頂点を引いている地物の次の歴史の錨が、その頂点を引いていなくても止まる', () => {
    const histories = [h('f', [rec(1000, ['v', 'a', 'b']), rec(1500, ['a', 'b', 'c'])])];
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
  });

  it('見ている年に居ない隣の歴史の錨が、その頂点を引いていれば止まる', () => {
    const histories = [
      h('f', [rec(1000, ['v', 'a', 'b'])]),
      h('tonari', [rec(1400, ['v', 'n1', 'n2']), rec(1600, ['v', 'n1', 'n2'])]),
      h('tooi', [rec(1300, ['x', 'y', 'z'])]),
    ];
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1400', causes: ['tonari:tonari@1400'] });
    // 隣が現れた年からは、隣も「参照している地物」なので、隣の次の歴史の錨で止まる。
    expect(vertexStop(histories, 'v', 1400)).toEqual({ at: '1600', causes: ['tonari:tonari@1600'] });
    // 自分だけが参照する頂点は、その頂点を参照しない隣の歴史の錨では止まらない。
    expect(vertexStop(histories, 'a', 1200)).toBeNull();
  });

  it('見ている年に居るが、その年にはその頂点を引いていない隣の歴史の錨でも止まる', () => {
    const histories = [
      h('f', [rec(1000, ['v', 'a', 'b'])]),
      h('tonari', [rec(1000, ['n0', 'n1', 'n2']), rec(1300, ['n0', 'n1', 'n2']), rec(1400, ['v', 'n1', 'n2'])]),
    ];
    // 1300 年の歴史の錨は v を参照せず、隣は 1200 年に v を参照していないので、1300 年では
    // 止まらない。
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1400', causes: ['tonari:tonari@1400'] });
  });

  it('頂点の表に持つだけで、どの地物も引いていない頂点は、引いていると数えない', () => {
    const histories = [
      h('f', [rec(1000, ['a', 'b', 'c'], { held: ['a', 'b', 'c', 'v'] }), rec(1500, ['a', 'b', 'c'])]),
      h('tonari', [rec(1300, ['n0', 'n1', 'n2'], { held: ['n0', 'n1', 'n2', 'v'] })]),
    ];
    expect(vertexStop(histories, 'v', 1200)).toBeNull();
    // 頂点の表に無い頂点を引く記録（不整合）も、数えない。
    const missing = [h('f', [rec(1000, ['v', 'a', 'b'], { held: ['a', 'b'] }), rec(1500, ['v', 'a', 'b'], { held: ['a', 'b'] })])];
    expect(vertexStop(missing, 'v', 1200)).toBeNull();
    expect(vertexStop(missing, 'a', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
  });

  it('二次錨は、その頂点を引いていても数えない', () => {
    const histories = [
      h('f', [rec(1000, ['v', 'a', 'b']), sec(1300, ['v', 'a', 'b'])]),
      h('tonari', [sec(1400, ['v', 'n1', 'n2']), rec(1700, ['v', 'n1', 'n2'])]),
    ];
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1700', causes: ['tonari:tonari@1700'] });
    expect(vertexStop([histories[0]!], 'v', 1200)).toBeNull();
  });

  it('見ている年に効いている記録が二次錨なら、その二次錨の引く頂点で決める', () => {
    const histories = [
      h('f', [rec(1000, ['a', 'b', 'c']), sec(1100, ['a', 'b', 'v']), rec(1500, ['a', 'b', 'd'])]),
    ];
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    // c は 1200 年には引かれていない。1500 年の歴史の錨も引かない。
    expect(vertexStop(histories, 'c', 1200)).toBeNull();
  });

  it('見ている年ちょうどの歴史の錨は数えない', () => {
    const histories = [
      h('f', [rec(1000, ['v', 'a', 'b']), rec(1500, ['v', 'a', 'b'])]),
      h('tonari', [rec(1500, ['v', 'n1', 'n2'])]),
    ];
    expect(vertexStop(histories, 'v', 1500)).toBeNull();
    expect(vertexStop(histories, 'v', timePointYearMonthDay(1500, 1, 1))).toBeNull();
    expect(vertexStop(histories, 'v', 1499)).toEqual({ at: '1500', causes: ['f:f@1500', 'tonari:tonari@1500'] });
  });

  it('途切れをまたいで止まる。途切れの中の年は、その頂点を引く歴史の錨だけで決まる', () => {
    const histories = [
      h('f', [rec(1000, ['v', 'a', 'b'], { end: y(1200) }), rec(1500, ['a', 'b', 'c']), rec(1800, ['v', 'a', 'b'])]),
    ];
    expect(vertexStop(histories, 'v', 1100)).toEqual({ at: '1500', causes: ['f:f@1500'] });
    // 1300 年には f が居ない。1500 年の歴史の錨は v を引かないので、v を引く 1800 年で止まる。
    expect(vertexStop(histories, 'v', 1300)).toEqual({ at: '1800', causes: ['f:f@1800'] });
  });

  it('同じ年に原因が複数あれば全部を、地物の id の順で返す（記録の並び順に依らない）', () => {
    const histories = [
      h('c', [rec(1000, ['v', 'c1', 'c2']), rec(1500, ['v', 'c1', 'c2'])]),
      h('a', [rec(1000, ['v', 'a1', 'a2']), rec(1500, ['a0', 'a1', 'a2'])]),
      h('b', [rec(timePointYearMonthDay(1500, 1, 1), ['v', 'b1', 'b2'])]),
      h('d', [rec(1000, ['v', 'd1', 'd2']), rec(1600, ['v', 'd1', 'd2'])]),
    ];
    const expected = { at: '1500', causes: ['a:a@1500', 'b:b@1500-1-1', 'c:c@1500'] };
    expect(vertexStop(histories, 'v', 1200)).toEqual(expected);
    expect(vertexStop([...histories].reverse(), 'v', 1200)).toEqual(expected);
    // c の 1500 年の歴史の錨は、「c の次の歴史の錨」でも「v を引く歴史の錨」でもあるが、1 件にまとめる。
    expect(vertexEditStops(histories, ids('v'), y(1200), cal).get(asVertexId('v'))?.causes).toHaveLength(3);
  });

  it('多数の頂点を 1 回で求め、止まらない頂点は表に入れない', () => {
    // 集約地物の移動の形。下位の末端地物 s1・s2 の頂点を全部渡す。
    const histories = [
      h('kuni', [rec(1000, [])]),
      h('s1', [rec(1000, ['p', 'q', 's1a']), rec(1500, ['p', 'q', 's1a'])]),
      h('s2', [rec(1000, ['q', 'r', 's2a'])]),
      h('soto', [rec(1000, ['r', 'o1', 'o2']), rec(1300, ['r', 'o1', 'o2'])]),
      h('ato', [rec(1700, ['s2a', 'x1', 'x2'])]),
    ];
    const stops = vertexEditStops(histories, ids('p', 'q', 's1a', 'r', 's2a', 'inai'), y(1200), cal);
    const all = Object.fromEntries([...stops].map(([id, stop]) => [String(id), shown(stop)]));
    expect(all).toEqual({
      p: { at: '1500', causes: ['s1:s1@1500'] },
      q: { at: '1500', causes: ['s1:s1@1500'] },
      s1a: { at: '1500', causes: ['s1:s1@1500'] },
      r: { at: '1300', causes: ['soto:soto@1300'] },
      s2a: { at: '1700', causes: ['ato:ato@1700'] },
    });
    expect(vertexEditStops(histories, [], y(1200), cal).size).toBe(0);
    expect(vertexEditStops(histories, ids('o1'), y(1300), cal).size).toBe(0);
  });

  it('直轄領の引く頂点を、国の歴史の錨でも止めるかは、呼ぶ側が系列の組で決める', () => {
    const histories = [
      h('kuni', [rec(1000, []), rec(1400, [])]),
      h('chokkatsu', [rec(1000, ['v', 'a', 'b']), rec(1600, ['v', 'a', 'b'])]),
      h('tonari', [rec(1000, ['v', 'n1', 'n2'])]),
    ];
    // 省けば、頂点を引いている地物（直轄領と隣）の系列だけを数える。
    expect(vertexStop(histories, 'v', 1200)).toEqual({ at: '1600', causes: ['chokkatsu:chokkatsu@1600'] });
    const withCountry = (holder: ReturnType<typeof fid>) =>
      holder === fid('chokkatsu') ? [holder, fid('kuni')] : [holder];
    const stops = vertexEditStops(histories, ids('v', 'n1'), y(1200), cal, withCountry);
    expect(shown(stops.get(asVertexId('v')))).toEqual({ at: '1400', causes: ['kuni:kuni@1400'] });
    // 隣だけが引く頂点には、国の歴史の錨は及ばない。
    expect(stops.has(asVertexId('n1'))).toBe(false);
  });
});

describe('課題の材料', () => {
  it('B992: 間の年に別の頂点へ替わる境の角は、同じ頂点を持つ 1600 年の歴史の錨の手前で止まる', () => {
    // 境の角を、1300 年までの国 N は n1、1400〜1600 年の国 M は k、1600 年からの国 K はまた n1 で持つ。
    // 500 年に描いた国 T の 1400 年と 1600 年の記録は、隣の頂点に合わせてアプリが足した二次錨。
    const histories = [
      h('N', [rec(0, ['n1', 'na', 'nb'], { end: y(1300) })]),
      h('M', [rec(1400, ['k', 'ma', 'mb'], { end: y(1600) })]),
      h('K', [rec(1600, ['n1', 'ka', 'kb'])]),
      h('T', [rec(500, ['n1', 'ta', 'tb']), sec(1400, ['k', 'ta', 'tb']), sec(1600, ['n1', 'ta', 'tb'])]),
    ];
    // 1200 年に T の角を動かす。T の二次錨でも、n1 を参照しない M の歴史の錨でも止まらない。
    expect(vertexStop(histories, 'n1', 1200)).toEqual({ at: '1600', causes: ['K:K@1600'] });
    // T を描かずに N の角を動かしたときも同じ。
    expect(vertexStop(histories.slice(0, 3), 'n1', 1200)).toEqual({ at: '1600', causes: ['K:K@1600'] });
    // 1400〜1600 年の角 k は、M と T が引く。どちらにも新しい歴史の錨が無く、K も k を引かない。
    expect(vertexStop(histories, 'k', 1500)).toBeNull();
    // T の項目（名前など）は、二次錨を通り抜けて止まらない。
    expect(featureStop(histories, 'T', 1200)).toBeNull();
  });

  it('B458: 同じ座標へ動かした記録があっても、3000 年の移動は 3500 年の歴史の錨の手前で止まる', () => {
    // 3500 年に角を P へ動かし、2200 年にも同じ角をちょうど P へ動かした後の記録。
    const samePlace = [h('f', [rec(1000, ['v', 'a', 'b']), rec(2200, ['v', 'a', 'b'], { shift: 7 }), rec(3500, ['v', 'a', 'b'], { shift: 7 })])];
    const otherPlace = [h('f', [rec(1000, ['v', 'a', 'b']), rec(2200, ['v', 'a', 'b'], { shift: 7 }), rec(3500, ['v', 'a', 'b'], { shift: 9 })])];
    const expected = { at: '3500', causes: ['f:f@3500'] };
    expect(vertexStop(samePlace, 'v', 3000)).toEqual(expected);
    // 3500 年の座標が違っても、答えは同じ（座標では決めない）。
    expect(vertexStop(otherPlace, 'v', 3000)).toEqual(expected);
    // 動いた角に新しい番号が付いていても、その地物の次の歴史の錨で止まる。
    const renumbered = [h('f', [rec(1000, ['v', 'a', 'b']), rec(2200, ['v2', 'a', 'b']), rec(3500, ['v3', 'a', 'b'])])];
    expect(vertexStop(renumbered, 'v2', 3000)).toEqual(expected);
  });
});
