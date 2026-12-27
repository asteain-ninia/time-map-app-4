// その年に存在する地物の読み取り（`existence.ts`。問 2）の定義・断面と区間の一致・今の記録との一致・速さ。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { measureSynchronous, averageSynchronousCost } from '../../test-support/synchronous-timing';

import { resolveAt, type AnchorSeries, setEnd } from '../anchor-series';
import { aggregatesGoneBetween, editFeatureInterval } from '../affiliation/interval-edit';
import { type TimeInterval } from '../affiliation/series-intervals';
import { settleVacatedAggregates } from '../affiliation/vacated-aggregates';
import { createColorInfo, createBasicAttributes } from '../attributes';
import { aggregate, anchorOf, fid, leafTile, randomHistories } from '../deletion/fixtures';
import {
  createLeafFeature,
  createLineFeature,
  createPointFeature,
  FEATURE_KIND,
  isDirectDomainLeaf,
  referencedVertexIds,
  type Feature,
} from '../feature';
import { asVertexId } from '../ids';
import { generateSyntheticProject } from '../perf/synthetic';
import { distinctAnchorTimes } from '../persistence/consistency';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { compare } from '../time/normalized';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createCoordinate } from '../coordinate';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import {
  absentAggregates,
  aggregateRecordIntervals,
  countedAsChildIntervals,
  createSliceVertexReader,
  directDomainReading,
  existenceDiff,
  existenceIndexOf,
  existenceIntervals,
  existingFeatures,
  recordedChildrenAt,
  recordedChildrenWithin,
  existingSlice,
  existingSliceAt,
  featuresWithOtherVertices,
  keepsRecordedPresence,
  recordedAbsenceCauseAt,
  recordedSliceAt,
  sliceVertexStore,
  type Slice,
  type SliceEntry,
} from './existence';

const calendar = getCalendar('gregorian');
const y = timePointYear;
/** 上位領域がどれも解散していない年。 */
const NOT_DISSOLVED = (): boolean => false;
const COLOR = createColorInfo(true, '#102030', '#405060', '#708090');

function entryOf(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end: number | null = null) {
  return { anchor: anchorOf(`anchor-${id}-${String(year)}`, features, vertices), start: y(year), end: end === null ? null : y(end) };
}

function directDomain(id: string, parentId: string, x: number): { feature: Feature; vertices: Vertex[] } {
  const tile = leafTile(id, x, 0, 10, 10, parentId);
  if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
  const feature = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
    parentId: fid(parentId),
    directDomain: true,
  });
  return { feature, vertices: tile.vertices };
}

const ids = (features: readonly Feature[]): string[] => features.map((f) => String(f.id)).sort();
const existingIdsAt = (histories: readonly FeatureHistory[], year: number): string[] =>
  ids(existingSliceAt(histories, y(year), calendar).features);
const recordedIdsAt = (histories: readonly FeatureHistory[], year: number): string[] =>
  ids(recordedSliceAt(histories, y(year), calendar).features);

const text = (intervals: readonly TimeInterval[]): string =>
  intervals.map((iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`).join(',');
const intervalsOf = (histories: readonly FeatureHistory[], id: string): string =>
  text(existenceIntervals(existenceIndexOf(histories, calendar), fid(id)));

describe('決まり 1〜5（断面の形）', () => {
  const leaf = (id: string, parent?: string) => leafTile(id, 0, 0, 10, 10, parent).feature;

  it('集約地物も直轄領も無い断面は、同じ配列をそのまま返す', () => {
    const recorded = [leaf('a'), leaf('b', 'a')];
    expect(existingFeatures(recorded, NOT_DISSOLVED)).toBe(recorded);
  });

  it('全部が存在する断面も、同じ配列をそのまま返す', () => {
    const recorded = [aggregate('U'), aggregate('N', 'U'), leaf('A', 'N')];
    expect(existingFeatures(recorded, NOT_DISSOLVED)).toBe(recorded);
  });

  it('下位領域の無い集約地物は存在しない', () => {
    expect(ids(existingFeatures([aggregate('P'), leaf('x')], NOT_DISSOLVED))).toEqual(['x']);
  });

  it('入れ子: 下位領域が下位領域の無い集約地物だけなら、上位領域も存在しない（下から順に決まる）', () => {
    expect(ids(existingFeatures([aggregate('U'), aggregate('N', 'U'), leaf('x')], NOT_DISSOLVED))).toEqual(['x']);
    // 点情報・線情報の下位領域も数える（記録があれば）。
    const point = createPointFeature(fid('pt'), createBasicAttributes('pt', 0, 1), COLOR, asVertexId('v-pt'), {
      parentId: fid('N'),
    });
    expect(ids(existingFeatures([aggregate('U'), aggregate('N', 'U'), point], NOT_DISSOLVED))).toEqual(['N', 'U', 'pt']);
  });

  it('直轄領だけが残る集約地物は存在し、その直轄領も存在する', () => {
    const recorded = [aggregate('B'), directDomain('D', 'B', 0).feature];
    expect(existingFeatures(recorded, NOT_DISSOLVED)).toBe(recorded);
  });

  it('上位領域の記録がその年に無い・末端地物である直轄領は存在しない', () => {
    expect(ids(existingFeatures([directDomain('D', 'B', 0).feature, leaf('x')], NOT_DISSOLVED))).toEqual(['x']);
    expect(ids(existingFeatures([leaf('B'), directDomain('D', 'B', 0).feature], NOT_DISSOLVED))).toEqual(['B']);
  });

  it('自分自身を指す直轄領は所属なしと読み、存在する（区間の形も同じ）', () => {
    const self = directDomain('D', 'D', 0);
    expect(ids(existingFeatures([self.feature], NOT_DISSOLVED))).toEqual(['D']);
    const histories = [{ featureId: fid('D'), series: { entries: [entryOf('D', 0, [self.feature], self.vertices)] } }];
    expect(intervalsOf(histories, 'D')).toBe('0-');
  });

  it('所属の輪: 輪の中の集約地物どうしは支え合わない。輪の外から数えられる下位領域があれば、たどる順に依らず全部存在する', () => {
    const a = aggregate('A', 'B');
    const b = aggregate('B', 'A');
    expect(ids(existingFeatures([a, b, leaf('x')], NOT_DISSOLVED))).toEqual(['x']);
    const under = leaf('X', 'A');
    for (const recorded of [
      [a, b, under],
      [b, a, under],
      [under, b, a],
    ]) {
      expect(ids(existingFeatures(recorded, NOT_DISSOLVED))).toEqual(['A', 'B', 'X']);
    }
  });
});

describe('存在しない集約地物（行き先の候補に出すもの。問 2 の段 Q2-11a）', () => {
  const leaf = (id: string, parent?: string) => leafTile(id, 0, 0, 10, 10, parent).feature;

  it('全部が存在する断面では空', () => {
    expect(absentAggregates([leaf('a')])).toEqual([]);
    expect(absentAggregates([aggregate('N'), leaf('A', 'N')])).toEqual([]);
  });

  it('下位領域の無い集約地物と、その上の集約地物を、記録の並びの順に返す', () => {
    const recorded = [aggregate('U'), leaf('x'), aggregate('N', 'U'), aggregate('P'), leaf('A', 'P')];
    expect(absentAggregates(recorded).map((f) => String(f.id))).toEqual(['U', 'N']);
  });

  it('存在しない直轄領は返さない（行き先にならない）', () => {
    expect(absentAggregates([leaf('B'), directDomain('D', 'B', 0).feature])).toEqual([]);
  });

  it('同じ id の記録が 2 つあれば先に見えた方だけを返し、同じ id の地物が存在するなら返さない', () => {
    const first = aggregate('P');
    expect(absentAggregates([first, aggregate('P'), leaf('x')])).toEqual([first]);
    // 末端地物の記録と重なった壊れた記録: 末端地物として存在するので、存在しない
    // 集約地物とはみなさない。
    expect(absentAggregates([aggregate('P'), leaf('P')])).toEqual([]);
  });

  it('存在する地物と合わせると、記録の断面の集約地物を取りこぼさない', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const histories = randomHistories(seed);
      for (const year of [1000, 1100, 1200, 1300]) {
        const recorded = recordedSliceAt(histories, y(year), calendar).features;
        const known = new Set([...existingFeatures(recorded, NOT_DISSOLVED), ...absentAggregates(recorded)].map((f) => f.id));
        const missed = recorded.filter((f) => f.kind === FEATURE_KIND.Aggregate && !known.has(f.id));
        expect(missed.map((f) => `${String(seed)}:${String(year)}:${String(f.id)}`)).toEqual([]);
      }
    }
  });
});

describe('決まり 5: 存在しない直轄領の歴史の錨は、頂点も出さない（探針 6）', () => {
  /** 1500 年から集約地物 B（下位領域は A と直轄領 D。角を共有する）。B は 2000 年から末端地物になり、D の記録は 2500 年まで切らない。 */
  function world(order: 'A-then-D' | 'D-then-A'): readonly FeatureHistory[] {
    const d = directDomain('D', 'B', 0);
    const a = leafTile('A', 10, 0, 10, 10, 'B', [d]);
    const shared = a.vertices.find((v) => String(v.id).startsWith('v-D-'))!;
    const moved = a.vertices.map((v) => (v.id === shared.id ? createVertex(v.id, createCoordinate(v.coordinate.lon + 1, v.coordinate.lat + 1)) : v));
    const bLeaf = leafTile('B', 100, 0, 10, 10);
    const hb = { featureId: fid('B'), series: { entries: [entryOf('B', 1500, [aggregate('B')], [], 2000), entryOf('B', 2000, [bLeaf.feature], bLeaf.vertices)] } };
    const ha = { featureId: fid('A'), series: { entries: [entryOf('A', 1500, [a.feature], a.vertices), entryOf('A', 2200, [a.feature], moved)] } };
    const hd = { featureId: fid('D'), series: { entries: [entryOf('D', 1500, [d.feature], d.vertices, 2500)] } };
    return order === 'A-then-D' ? [hb, ha, hd] : [hb, hd, ha];
  }

  it('2200 年に A が動かした共有頂点の体は、系列の順に依らず A の動かした先', () => {
    for (const order of ['A-then-D', 'D-then-A'] as const) {
      const histories = world(order);
      const slice = existingSliceAt(histories, y(2200), calendar);
      expect(ids(slice.features)).toEqual(['A', 'B']);
      const store = sliceVertexStore(slice);
      const moved = [...store.byId.values()].find((v) => String(v.id).startsWith('v-D-'))!;
      const a2200 = histories.find((h) => h.featureId === fid('A'))!.series.entries[1]!.anchor.snapshot.vertices;
      expect(moved.coordinate).toEqual(a2200.byId.get(moved.id)!.coordinate);
      // 記録の断面は、D の古い体を順によって混ぜる（読み取りを通さない形）。
      expect(recordedIdsAt(histories, 2200)).toEqual(['A', 'B', 'D']);
    }
  });

  it('上位領域が存在する年は、直轄領の錨の頂点もそのまま出る（記録の断面と同じ）', () => {
    const histories = world('A-then-D');
    const recorded = recordedSliceAt(histories, y(1600), calendar);
    expect(existingSlice(recorded)).toBe(recorded);
  });
});

/** 1500 年から集約地物 B（下位領域は A と直轄領 D）。0〜1500 年は B も A も最上位の末端地物。 */
function withDirectDomain(): readonly FeatureHistory[] {
  const leafB = leafTile('B', 0, 0, 20, 10);
  const topA = leafTile('A', 20, 0, 10, 10, undefined, [leafB]);
  const d = directDomain('D', 'B', 0);
  const a = leafTile('A', 20, 0, 10, 10, 'B', [d]);
  return [
    { featureId: fid('B'), series: { entries: [entryOf('B', 0, [leafB.feature], leafB.vertices), entryOf('B', 1500, [aggregate('B')], [])] } },
    { featureId: fid('A'), series: { entries: [entryOf('A', 0, [topA.feature], topA.vertices), entryOf('A', 1500, [a.feature], a.vertices)] } },
    { featureId: fid('D'), series: { entries: [entryOf('D', 1500, [d.feature], d.vertices)] } },
  ];
}

/** 連合 U ＞ 国 N ＞ 州 A（1000 年〜）。 */
function chain(): readonly FeatureHistory[] {
  const a = leafTile('A', 0, 0, 10, 10, 'N');
  return [
    { featureId: fid('U'), series: { entries: [entryOf('U', 1000, [aggregate('U')], [])] } },
    { featureId: fid('N'), series: { entries: [entryOf('N', 1000, [aggregate('N', 'U')], [])] } },
    { featureId: fid('A'), series: { entries: [entryOf('A', 1000, [a.feature], a.vertices)] } },
  ];
}

function endHereAt(histories: readonly FeatureHistory[], id: string, year: number): readonly FeatureHistory[] {
  const own = histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  const done = editFeatureInterval(histories, fid(id), (s: AnchorSeries) => setEnd(s, anchorId, y(year), calendar), calendar);
  if (!done.ok) throw new Error(`rejected ${JSON.stringify(done.reason)}`);
  return done.histories;
}

/** `id` の歴史の錨だけを `year` で終わらせた記録（ほかの地物の記録は切らない）。 */
function endOnly(histories: readonly FeatureHistory[], id: string, year: number): readonly FeatureHistory[] {
  return histories.map((h) => {
    if (h.featureId !== fid(id)) return h;
    const r = resolveAt(h.series, y(year), calendar);
    if (r.kind !== 'present') throw new Error('absent');
    const cut = setEnd(h.series, r.entry.anchor.id, y(year), calendar);
    if (!cut.ok) throw new Error('rejected');
    return { featureId: h.featureId, series: cut.series };
  });
}

describe('上位領域を終わらせた記録の見え方', () => {
  it('B259: 国 N だけを 1500 年で終わらせた記録では、連合 U は 1500 年から存在しない（確定で書いた記録も、N の終了年だけを書いた記録も）。終わらせる前は U は続く', () => {
    const base = chain();
    const edited = endHereAt(base, 'N', 1500);
    const written = endOnly(base, 'N', 1500);
    for (const year of [1000, 1400, 1500, 1600]) expect(existingIdsAt(written, year), String(year)).toEqual(existingIdsAt(edited, year));
    expect(intervalsOf(written, 'U')).toBe('1000-1500');
    expect(intervalsOf(written, 'U')).toBe(text(existenceIntervals(existenceIndexOf(edited, calendar), fid('U'))));
    expect(intervalsOf(base, 'U')).toBe('1000-');
  });

  it('B313: 直轄領 D を先に 2500 年で終わらせ、B を 2000 年で終わらせると、D は 2000 年からふつうの最上位の地物として 2500 年まで居る。D の記録は変わらない', () => {
    const ddEnded = endHereAt(withDirectDomain(), 'D', 2500);
    const ended = endHereAt(ddEnded, 'B', 2000);
    const seriesOf = (hs: readonly FeatureHistory[]) => hs.find((h) => h.featureId === fid('D'))!.series;
    expect(seriesOf(ended)).toBe(seriesOf(ddEnded));
    expect([1500, 1900, 2000, 2200, 2600].map((year) => existingIdsAt(ended, year))).toEqual([['A', 'B', 'D'], ['A', 'B', 'D'], ['A', 'D'], ['A', 'D'], ['A']]);
    const domainAt = (year: number) => existingSliceAt(ended, y(year), calendar).features.find((f) => f.id === fid('D'))!;
    expect([domainAt(1900).parentId, isDirectDomainLeaf(domainAt(1900))]).toEqual([fid('B'), true]);
    expect([domainAt(2000).parentId, isDirectDomainLeaf(domainAt(2000))]).toEqual([undefined, false]);
    // 読んだ写しは元の記録ごとに 1 つ（同じ地物を、年や回ごとに別の物にしない）。
    expect(domainAt(2200)).toBe(domainAt(2000));
    expect(intervalsOf(ended, 'D')).toBe('1500-2500');
    expect(intervalsOf(ddEnded, 'D')).toBe('1500-2500');
  });
});

describe('記録はあるのに存在しない理由と、下位領域として数えられる区間（段 Q2-2 の読み口）', () => {
  it('国 N だけを終わらせた記録: 連合 U は 1500 年から、下位領域が無いので存在しない。N と A には理由が無い', () => {
    const index = existenceIndexOf(endOnly(chain(), 'N', 1500), calendar);
    expect(recordedAbsenceCauseAt(index, fid('U'), y(1400))).toBeNull();
    expect(recordedAbsenceCauseAt(index, fid('U'), y(1500))).toBe('no-children');
    expect(recordedAbsenceCauseAt(index, fid('U'), y(1600))).toBe('no-children');
    // 終了年で終わった N と、歴史の錨より前の年は、記録が無いので null。
    expect(recordedAbsenceCauseAt(index, fid('N'), y(1600))).toBeNull();
    expect(recordedAbsenceCauseAt(index, fid('U'), y(900))).toBeNull();
    expect(recordedAbsenceCauseAt(index, fid('nowhere'), y(1400))).toBeNull();
    // 記録が集約地物である区間は、存在するかを問わない。
    expect(text(aggregateRecordIntervals(index, fid('U')))).toBe('1000-');
    expect(text(aggregateRecordIntervals(index, fid('A')))).toBe('');
  });

  it('直轄領 D が存在しないのは、上位領域 B がまだ始まっていない年と、B が末端地物の年。B が終わった年からは存在する', () => {
    const at = (histories: readonly FeatureHistory[], year: number) =>
      recordedAbsenceCauseAt(existenceIndexOf(histories, calendar), fid('D'), y(year));
    const earlier = (histories: readonly FeatureHistory[], start: number): readonly FeatureHistory[] =>
      histories.map((h) => (h.featureId === fid('D') ? { ...h, series: { entries: h.series.entries.map((e) => ({ ...e, start: y(start) })) } } : h));
    const ended = endOnly(withDirectDomain(), 'B', 2000);
    expect([1900, 2000, 2600].map((year) => at(ended, year))).toEqual([null, null, null]);
    // B は 1500 年まで末端地物。
    expect([1400, 1500].map((year) => at(earlier(ended, 1000), year))).toEqual(['parent-not-aggregate', null]);
    // B の末端地物の記録を落とすと、1500 年より前は B がまだ始まっていない年。
    const later = earlier(ended, 1000).map((h) => (h.featureId === fid('B') ? { ...h, series: { entries: h.series.entries.slice(1) } } : h));
    expect([1400, 1500, 2600].map((year) => at(later, year))).toEqual(['parent-not-aggregate', null, null]);
  });

  it('直轄領の記録の読み方: 時間的飛び地の間は解散の年、戻る年からまた直轄領。末端地物として終わった後は解散の年ではない', () => {
    const d = directDomain('D', 'B', 0);
    const b = leafTile('B', 0, 0, 20, 10);
    const histories: FeatureHistory[] = [
      { featureId: fid('B'), series: { entries: [
        entryOf('B0', 1500, [aggregate('B')], [], 1700),
        entryOf('B1', 1900, [aggregate('B')], []),
        entryOf('B2', 2000, [b.feature], b.vertices, 2100),
      ] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 1000, [d.feature], d.vertices)] } },
    ];
    const read = directDomainReading(existenceIndexOf(histories, calendar), fid('D'));
    expect([text(read.attached), text(read.released), text(read.absent)]).toEqual(['1500-1700,1900-2000', '1700-1900', '1000-1500,2000-']);
    expect(text(directDomainReading(existenceIndexOf(histories, calendar), fid('D'), fid('X')).released)).toBe('');
  });

  it('下位領域として数えられる区間: 末端地物と直轄領は記録があれば、集約地物はそれ自身が存在すれば', () => {
    const uncut = existenceIndexOf(endOnly(chain(), 'N', 1500), calendar);
    expect(text(countedAsChildIntervals(uncut, fid('A')))).toBe('1000-');
    expect(text(countedAsChildIntervals(uncut, fid('N')))).toBe('1000-1500');
    // U は記録が続いていても、下位領域の無い 1500 年からは数えない。
    expect(text(countedAsChildIntervals(uncut, fid('U')))).toBe('1000-1500');
    const dd = existenceIndexOf(endOnly(withDirectDomain(), 'B', 2000), calendar);
    // 直轄領は、上位領域が居ない年も記録で数える（決まり 2 と 3 が循環しないため）。
    expect(text(countedAsChildIntervals(dd, fid('D')))).toBe('1500-');
  });
});

describe('記録の所属から導く下位領域（問 2 の段 Q2-13）', () => {
  const own = (id: string, start: number, end: number | null, feature: Feature, vertices: readonly Vertex[] = []): FeatureHistory => ({
    featureId: fid(id),
    series: { entries: [{ anchor: anchorOf(`${id}@${String(start)}`, [feature], vertices), start: timePointYear(start), end: end === null ? null : timePointYear(end) }] },
  });
  const leafOf = (id: string, start: number, end: number | null, parent: string): FeatureHistory => {
    const { feature, vertices } = leafTile(id, 0, 0, 5, 5, parent);
    return own(id, start, end, feature, vertices);
  };
  // P の一覧はわざと空にする。答えは一覧でなく、指している側の記録から出る。
  const histories = [
    own('P', 1000, 1500, aggregate('P')),
    leafOf('b', 1000, 1200, 'P'),
    leafOf('a', 1100, null, 'P'),
    leafOf('q', 1000, null, 'Q'),
    own('空の国', 1000, null, aggregate('空の国', 'P')),
  ];
  const index = existenceIndexOf(histories, getCalendar('gregorian'));
  const at = (year: number) => recordedChildrenAt(index, fid('P'), timePointYear(year)).map(String);
  const within = (start: number, end: number | null) =>
    recordedChildrenWithin(index, fid('P'), [{ start: timePointYear(start), end: end === null ? null : timePointYear(end) }]).map(String);

  it('その年に指している地物を、記録の並びの順に返す。存在しない集約地物も入り、終わった年は入らない', () => {
    expect(at(1000)).toEqual(['b', '空の国']);
    expect(at(1100)).toEqual(['b', 'a', '空の国']);
    expect(at(1200)).toEqual(['a', '空の国']);
    expect(at(999)).toEqual([]);
  });

  it('区間のどこかの年に指している地物を 1 度ずつ返す。区間の終わりの年から指す地物は入らない', () => {
    expect(within(1000, 1100)).toEqual(['b', '空の国']);
    expect(within(1050, 1150)).toEqual(['b', 'a', '空の国']);
    expect(within(1200, null)).toEqual(['a', '空の国']);
  });
});

describe('存在の差（existenceDiff）', () => {
  it('国 N を終わらせると、連合 U は 1500 年から存在しなくなる（どの年にもではない。再び現れない）', () => {
    const before = existenceIndexOf(chain(), calendar);
    const after = existenceIndexOf(endOnly(chain(), 'N', 1500), calendar);
    const diff = existenceDiff(before, after, [fid('U'), fid('N'), fid('A')]);
    expect(diff.map((d) => [String(d.featureId), text(d.lost.map((l) => l.interval)), d.whole, d.lost[0]?.returnsAt ?? null])).toEqual([
      ['U', '1500-', false, null],
      ['N', '1500-', false, null],
    ]);
    expect(existenceDiff(after, before, [fid('U')]).map((d) => [text(d.gained), d.lost.length])).toEqual([['1500-', 0]]);
  });

  it('下位領域が戻る年に、上位領域も再び存在する', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const p = leafTile('P', 0, 0, 10, 10);
    const histories: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entryOf('P', 1000, [aggregate('P')], []), entryOf('P', 1800, [p.feature], p.vertices)] } },
      { featureId: fid('A'), series: { entries: [entryOf('A', 1000, [a.feature], a.vertices, 1500)] } },
    ];
    const before = existenceIndexOf(
      histories.map((h) => (h.featureId === fid('A') ? { featureId: h.featureId, series: { entries: [entryOf('A', 1000, [a.feature], a.vertices)] } } : h)),
      calendar,
    );
    const after = existenceIndexOf(histories, calendar);
    const [u] = existenceDiff(before, after, [fid('P')]);
    expect(text(u!.lost.map((l) => l.interval))).toBe('1500-1800');
    expect(u!.lost[0]!.returnsAt?.year).toBe(1800);
    expect(u!.whole).toBe(false);
  });

  it('どの年にも存在しなくなる', () => {
    const before = existenceIndexOf(chain(), calendar);
    const gone = chain().map((h) =>
      h.featureId === fid('A') ? { featureId: h.featureId, series: { entries: [] } } : h,
    );
    const diff = existenceDiff(before, existenceIndexOf(gone, calendar), [fid('U'), fid('N')]);
    expect(diff.map((d) => [String(d.featureId), d.whole])).toEqual([
      ['U', true],
      ['N', true],
    ]);
  });
});

// --- 断面の形と区間の形は、全部の記録の境目の年で同じ答え（性質） ------------------------------

const IDS = ['a', 'b', 'c', 'd', 'e'] as const;

interface RecordPlan {
  readonly kind: 'aggregate' | 'leaf' | 'directDomain' | 'point';
  readonly parent: number; // IDS の添字。IDS.length 以上なら所属なし
  readonly guest: number; // IDS の添字。IDS.length 以上なら居候なし
}
interface EntryPlan {
  readonly start: number;
  readonly length: number;
  readonly ended: boolean;
  readonly record: RecordPlan;
}

const recordArb: fc.Arbitrary<RecordPlan> = fc.record({
  kind: fc.constantFrom<RecordPlan['kind']>('aggregate', 'leaf', 'directDomain', 'point'),
  parent: fc.integer({ min: 0, max: IDS.length + 1 }),
  guest: fc.integer({ min: 0, max: IDS.length * 3 }),
});
const entryArb: fc.Arbitrary<EntryPlan> = fc.record({
  start: fc.integer({ min: 0, max: 8 }),
  length: fc.integer({ min: 1, max: 4 }),
  ended: fc.boolean(),
  record: recordArb,
});
const worldArb = fc.array(fc.array(entryArb, { minLength: 0, maxLength: 3 }), { minLength: IDS.length, maxLength: IDS.length });

function recordOf(id: string, plan: RecordPlan): Feature {
  const parent = IDS[plan.parent];
  const parentId = parent === undefined ? undefined : fid(parent);
  const attrs = createBasicAttributes(id, 0, 1);
  const tile = leafTile(id, 0, 0, 10, 10, parent);
  if (plan.kind === 'aggregate') return aggregate(id, parent);
  if (plan.kind === 'point') return createPointFeature(fid(id), attrs, COLOR, asVertexId(`v-${id}`), parentId === undefined ? {} : { parentId });
  if (plan.kind === 'directDomain' && tile.feature.kind === FEATURE_KIND.Leaf) {
    return createLeafFeature(fid(id), attrs, COLOR, tile.feature.shape, parentId === undefined ? { directDomain: true } : { parentId, directDomain: true });
  }
  return tile.feature;
}

function buildWorld(plans: readonly (readonly EntryPlan[])[]): FeatureHistory[] {
  return IDS.map((id, k) => {
    const sorted = [...(plans[k] ?? [])].sort((p, q) => p.start - q.start);
    const entries = sorted.map((p, i) => {
      const features: Feature[] = [recordOf(id, p.record)];
      const guest = IDS[p.record.guest];
      if (guest !== undefined && guest !== id) features.push(recordOf(guest, { ...p.record, guest: IDS.length }));
      return entryOf(`${id}${String(i)}`, p.start * 100, features, [], p.ended ? (p.start + p.length) * 100 : null);
    });
    return { featureId: fid(id), series: { entries } };
  });
}

function inside(intervals: readonly TimeInterval[], t: TimePoint): boolean {
  return intervals.some(
    (iv) => compare(iv.start, t, calendar) <= 0 && (iv.end === null || compare(t, iv.end, calendar) < 0),
  );
}

describe('断面の形と区間の形の一致（性質）', () => {
  it('全部の記録の境目の年（と、その前後）で、断面に残る id と、区間に入る id が同じ', () => {
    fc.assert(
      fc.property(worldArb, (plans) => {
        const histories = buildWorld(plans);
        const index = existenceIndexOf(histories, calendar);
        const times = distinctAnchorTimes(histories, calendar).flatMap((t) => [t, y(t.year - 50), y(t.year + 50)]);
        for (const t of times) {
          const fromSlice = new Set(existingSliceAt(histories, t, calendar).features.map((f) => String(f.id)));
          const fromIntervals = new Set(IDS.filter((id) => inside(existenceIntervals(index, fid(id)), t)));
          expect([...fromSlice].sort(), `${String(t.year)} 年`).toEqual([...fromIntervals].sort());
        }
        // 引く順を変えても同じ（輪を通る記録で、覚えが順に依らない）。
        const reversed = existenceIndexOf(histories, calendar);
        for (const id of [...IDS].reverse()) {
          expect(text(existenceIntervals(reversed, fid(id)))).toBe(text(existenceIntervals(index, fid(id))));
        }
      }),
      { numRuns: 600, seed: 20261211 },
    );
  });
});

describe('入れ替わった系列だけを見る判定（keepsRecordedPresence。B574）', () => {
  const replace = (histories: readonly FeatureHistory[], next: FeatureHistory): FeatureHistory[] =>
    histories.map((h) => (h.featureId === next.featureId ? next : h));
  const a = leafTile('A', 0, 0, 10, 10, 'P');
  const leaf = (...entries: FeatureHistory['series']['entries']): FeatureHistory => ({ featureId: fid('A'), series: { entries } });
  const base: FeatureHistory[] = [
    leaf(entryOf('A', 1000, [a.feature], a.vertices, 1500)),
    { featureId: fid('P'), series: { entries: [entryOf('P', 1000, [aggregate('P')], [])] } },
  ];
  const moved = leafTile('A', 50, 0, 10, 10, 'P');

  it('形の変更・歴史の錨の割り足し・地物の追加は真', () => {
    expect(keepsRecordedPresence(base, base, calendar)).toBe(true);
    const split = replace(base, leaf(
      entryOf('A', 1000, [a.feature], a.vertices, 1200), entryOf('A', 1200, [moved.feature], moved.vertices, 1500),
    ));
    expect(keepsRecordedPresence(base, split, calendar)).toBe(true);
    const b = leafTile('B', 20, 0, 5, 5);
    expect(keepsRecordedPresence(base, [...split, { featureId: fid('B'), series: { entries: [entryOf('B', 1100, [b.feature], b.vertices)] } }], calendar)).toBe(true);
  });

  it('系列の削除・形の無い歴史の錨・期間の短縮・所属の変更・種類の変更は偽', () => {
    const other = leafTile('A', 0, 0, 10, 10, 'Q');
    for (const after of [
      base.slice(1),
      replace(base, leaf(entryOf('A', 1000, [a.feature], a.vertices, 1200), entryOf('A', 1200, [], [], 1500))),
      replace(base, leaf(entryOf('A', 1000, [a.feature], a.vertices, 1400))),
      replace(base, leaf(entryOf('A', 1000, [a.feature], a.vertices, 1200), entryOf('A', 1200, [other.feature], other.vertices, 1500))),
      replace(base, leaf(entryOf('A', 1000, [aggregate('A', 'P')], [], 1500))),
    ]) expect(keepsRecordedPresence(base, after, calendar)).toBe(false);
  });

  it('元の系列を残したまま、同じ地物の系列を 1 つ足した記録は偽', () => {
    const again = leaf(entryOf('A', 1600, [moved.feature], moved.vertices));
    expect(keepsRecordedPresence(base, [...base, again], calendar)).toBe(false);
    expect(keepsRecordedPresence(base, [again, ...base], calendar)).toBe(false);
  });

  it('存在しなくなる地物の無い確定では、片付けも数え上げも、触っていない系列を 1 つも読まない', () => {
    const untouched: FeatureHistory = {
      featureId: fid('Z'),
      get series(): FeatureHistory['series'] { throw new Error('触っていない系列を読んだ'); },
    };
    const before = [...base, untouched];
    const after = replace(before, leaf(entryOf('A', 1000, [moved.feature], moved.vertices, 1500)));
    expect(settleVacatedAggregates(before, after, calendar)).toBe(after);
    expect(aggregatesGoneBetween(before, after, null, calendar)).toEqual([]);
  });

  it('真なら、前から存在した地物はどの年でも存在したまま（性質）', () => {
    let kept = 0;
    fc.assert(
      fc.property(worldArb, fc.nat(IDS.length - 1), fc.array(entryArb, { maxLength: 2 }), fc.boolean(), (plans, k, plan, cut) => {
        const before = buildWorld(plans);
        // 1 つの系列を、別の中身か、最初の歴史の錨を途中で分割しただけの同じ中身に替え、新しい地物を 1 つ
        // 足す。
        const [first, ...rest] = plans[k]!;
        const halves = first === undefined || first.length < 2 || !first.ended
          ? plans[k]!
          : [{ ...first, length: 1 }, { ...first, start: first.start + 1, length: first.length - 1 }, ...rest];
        const changed = buildWorld(plans.map((p, i) => (i === k ? (cut ? halves : plan) : p)))[k]!;
        const extra = leafTile('new', 0, 0, 1, 1, IDS[k]);
        const after = [...before.map((h, i) => (i === k ? changed : h)),
          { featureId: fid('new'), series: { entries: [entryOf('new', 0, [extra.feature], [])] } }];
        if (!keepsRecordedPresence(before, after, calendar)) return;
        kept += 1;
        const diff = existenceDiff(existenceIndexOf(before, calendar), existenceIndexOf(after, calendar), IDS.map(fid));
        expect(diff.filter((d) => d.lost.length > 0)).toEqual([]);
      }),
      { numRuns: 600, seed: 20261225 },
    );
    expect(kept).toBeGreaterThan(100);
  });
});

// --- 速さ（探針 4。5,000 系列・錨 50,001 本） -----------------------------------------------

describe('区間の索引の覚え', () => {
  it('同じ記録・同じ暦では同じ索引を返し、記録の配列か暦が違えば作り直す（答えは同じ）', () => {
    const histories = chain();
    const index = existenceIndexOf(histories, calendar);
    expect(existenceIndexOf(histories, calendar)).toBe(index);
    // 記録は書き換えず新しい配列で置き換える決まりなので、配列が違えば別の記録として作り直す。
    const rebuilt = existenceIndexOf([...histories], calendar);
    expect(rebuilt).not.toBe(index);
    expect(text(existenceIntervals(rebuilt, fid('U')))).toBe(text(existenceIntervals(index, fid('U'))));
    const otherCalendar = existenceIndexOf(histories, { ...calendar });
    expect(otherCalendar).not.toBe(index);
    expect(text(existenceIntervals(otherCalendar, fid('U')))).toBe('1000-');
    // 暦を変えても、元の暦の覚えは残る。
    expect(existenceIndexOf(histories, calendar)).toBe(index);
  });
});

describe('単独で存在する地物の区間の覚え（B373）', () => {
  const plain = leafTile('a',0,0,10,10).feature;
  const own = { featureId: fid('a'), series: { entries: [
    entryOf('a',1000,[plain],[],1200), entryOf('a',1500,[plain],[],2000),
  ] } };
  it('確定で変わらなかった系列の区間は新しい索引でも同じ答えを使い、差し替えと暦は混ぜない', () => {
    const a = existenceIntervals(existenceIndexOf([own],calendar),fid('a'));
    const other = { featureId: fid('b'), series: { entries: [entryOf('b',2000,[leafTile('b',0,0,10,10).feature],[])] } };
    expect(text(a)).toBe('1000-1200,1500-2000');
    const reused = existenceIntervals(existenceIndexOf([own,other],calendar),fid('a'));
    expect(text(reused)).toBe(text(a));
    expect(existenceIntervals(existenceIndexOf([own],calendar),fid('a'))).toBe(reused);
    const updated = { ...own, series: { entries: [entryOf('a',1100,[plain],[],1400)] } };
    expect(text(existenceIntervals(existenceIndexOf([updated],calendar),fid('a')))).toBe('1100-1400');
    const otherCalendar={ ...calendar, commonMonthDays: [...calendar.commonMonthDays] };
    const sameDates=existenceIntervals(existenceIndexOf([own],otherCalendar),fid('a'));
    expect(text(sameDates)).toBe(text(a));
    expect(sameDates).not.toBe(a);
  });
  it('別の系列にも地物の記録があればその記録を含む答えを読み、系列の並びに依らない', () => {
    const guest = { featureId: fid('g'), series: { entries: [entryOf('g',2000,[plain],[],2500)] } };
    const a=existenceIntervals(existenceIndexOf([own],calendar),fid('a'));
    const reused=existenceIntervals(existenceIndexOf([own],calendar),fid('a'));
    expect(text(reused)).toBe(text(a));
    for (const histories of [[own,guest],[guest,own]]) {
      const result = existenceIntervals(existenceIndexOf(histories,calendar),fid('a'));
      expect(text(result)).toBe('1000-1200,1500-2500');
      expect(result).not.toBe(reused);
    }
    // 確定のあと別の系列の記録だけが消えれば元の答えに戻る。
    expect(existenceIntervals(existenceIndexOf([own],calendar),fid('a'))).toBe(reused);
  });
  it('持ち主ではない写しの区間を、持ち主の区間に足さない（B373）', () => {
    const history = { featureId: fid('owner'), series: { entries: [
      entryOf('owner', 1000, [leafTile('owner',0,0,10,10).feature], [], 1200),
      entryOf('owner', 1500, [leafTile('guest',0,0,10,10).feature], [], 2000),
    ] } };
    existenceIndexOf([history], calendar);
    const rebuilt = existenceIndexOf([history], calendar);
    expect(text(existenceIntervals(rebuilt, fid('owner')))).toBe('1000-1200');
    expect(text(existenceIntervals(rebuilt, fid('guest')))).toBe('1500-2000');
  });
  it('別の暦に変えると暖機済みの系列の答えも使い回さない（B373）', () => {
    const h = { ...own };
    existenceIndexOf([h], calendar);
    const warm = existenceIntervals(existenceIndexOf([h], calendar), fid('a'));
    expect(existenceIntervals(existenceIndexOf([h], calendar), fid('a'))).toBe(warm);
    const next = {...calendar, commonMonthDays: [...calendar.commonMonthDays]};
    const first = existenceIntervals(existenceIndexOf([h], next), fid('a'));
    expect(first).not.toBe(warm);
    expect(text(first)).toBe(text(warm));
  });
  it('直轄領の記録は上位領域の記録が変われば新しい答えを読む', () => {
    const dd = directDomain('D','P',0).feature;
    const child = { featureId: fid('D'), series: { entries: [entryOf('D',1000,[dd],[],2000)] } };
    const parent = { featureId: fid('P'), series: { entries: [entryOf('P',1000,[aggregate('P')],[],1500)] } };
    expect(text(existenceIntervals(existenceIndexOf([child,parent],calendar),fid('D')))).toBe('1000-2000');
    const later = { ...parent, series: { entries: [entryOf('P',1400,[aggregate('P')],[],1800)] } };
    expect(text(existenceIntervals(existenceIndexOf([child,later],calendar),fid('D')))).toBe('1400-2000');
    expect(text(existenceIntervals(existenceIndexOf([child],calendar),fid('D')))).toBe('');
  });
});

// 時間の上限は変更しない。通常の全件では機械に依らない仕事量検査（existence.work.test.ts）を実行し、
// 管理された同じ機械での実時間の確認は GIMOZA_B373_TIMING=1 を指定して単独で実行する。
describe('速さ（5,000 件 × 錨 10 本、実時間の測定）', () => {
  it.runIf(process.env.GIMOZA_B373_TIMING === '1')('断面の絞り込みは 1 年あたり 2 ms 以内。区間の索引と全部の地物の区間は 60 ms 以内', () => {
    const project = generateSyntheticProject();
    const years = [0, 500, 1000, 1500, 2000];
    const slices = years.map((yr) => recordedSliceAt(project.histories, y(yr), calendar).features);
    expect(slices.some((s) => s.some((f) => f.kind === FEATURE_KIND.Aggregate))).toBe(true);
    // 最初の2回は構築・JIT の負荷が大きかったので3回ウォームアップする。測定は従来と同じ7回。
    // 特定年の一覧を求める短い処理は50年分まとめて1年あたりに直し、CPU 時計の分解能の影響を抑える。
    const sliceRepeats = 10;
    const sliceSamples = measureSynchronous(() => {
      for (let i = 0; i < sliceRepeats; i++) for (const s of slices) existingFeatures(s, NOT_DISSOLVED);
    }, 3, 7);
    const rounds = 7;
    const measureIntervals = (cold: boolean) => measureSynchronous(() => {
      const histories = cold ? project.histories.map(h => ({...h})) : [...project.histories];
      const index = existenceIndexOf(histories, calendar);
      for (const h of histories) existenceIntervals(index, h.featureId);
    }, 3, rounds);
    const warm = measureIntervals(false); // 配列だけ新しく、変わらなかった系列を再利用する確定
    const cold = measureIntervals(true); // 系列の物も新しく、区間と索引を全て作り直す
    const perYear = averageSynchronousCost(sliceSamples, rounds) / (sliceRepeats * years.length);
    const warmCost = averageSynchronousCost(warm, rounds);
    const coldCost = averageSynchronousCost(cold, rounds);
    // 2ms / 60ms の上限は据え置き。全件並列の実行待ちと処理の費用を区別する。
    expect(perYear, JSON.stringify(sliceSamples)).toBeLessThan(2);
    expect(warmCost, JSON.stringify(warm)).toBeLessThan(60);
    expect(coldCost, JSON.stringify(cold)).toBeLessThan(60);
    // 合成データは下位領域の無い集約地物を持たないので、読み取りは記録と同じ配列を返す。
    for (const s of slices) expect(existingFeatures(s, NOT_DISSOLVED)).toBe(s);
  });
});

describe('断面どうしの差から、引く頂点の体が違うかもしれない地物を出す', () => {
  // 同じ id の体を 2 つずつ用意し、どの錨がどちらの体を持つか・地物がどの id を参照するか（自分の錨にない id も）を
  // 乱数で選ぶ。
  const POOL = 6;
  const bodies = Array.from({ length: POOL }, (_, i) =>
    [0, 1].map((side) => createVertex(asVertexId(`v${String(i)}`), createCoordinate(i, side))),
  );
  const store = (picks: readonly number[]) =>
    createVertexStore(picks.flatMap((side, i) => (side === 2 ? [] : [bodies[i]![side]!])));
  const lines = Array.from({ length: 8 }, (_, i) =>
    createLineFeature(fid(`f${String(i)}`), createBasicAttributes('線', 0, 1), COLOR, [
      asVertexId(`v${String(i % POOL)}`),
      asVertexId(`v${String((i * 2 + 1) % POOL)}`),
    ]),
  );
  const entries = (owner: number): fc.Arbitrary<readonly SliceEntry[]> =>
    fc
      .record({
        picks: fc.array(fc.integer({ min: 0, max: 2 }), { minLength: POOL, maxLength: POOL }),
        features: fc.subarray(lines, { maxLength: 3 }),
        at: fc.integer({ min: 0, max: POOL - 1 }),
        side: fc.integer({ min: 0, max: 2 }),
      })
      .map(({ picks, features, at, side }) => {
        const ownerId = fid(`o${String(owner)}`);
        return [
          { ownerId, features, vertices: store(picks) },
          // 同じ系列の別の錨: 頂点 1 つの体だけが違う（消えた・現れた・動いた）。
          { ownerId, features, vertices: store(picks.map((p, i) => (i === at ? side : p))) },
        ];
      });
  const OWNERS = [0, 1, 2, 3];
  const sliceOf = (entries: readonly SliceEntry[]): Slice => ({ entries, features: entries.flatMap((e) => e.features), isDissolved: NOT_DISSOLVED });
  /** 2 つの断面。系列ごとに、片方だけに居る・両方で同じ錨・両方で別の錨のどれか。 */
  const pair = fc
    .tuple(...OWNERS.map((o) => fc.tuple(entries(o), fc.constantFrom('same', 'same', 'other', 'from', 'to'))))
    .map((rows) => {
      const from = rows.flatMap(([[a], how]) => (how === 'to' ? [] : [a!]));
      const to = rows.flatMap(([[a, b], how]) => (how === 'from' ? [] : [how === 'same' ? a! : b!]));
      return { from: sliceOf(from), to: sliceOf(to) };
    });

  it('違う体を引く地物を 1 つも漏らさない。同じ断面なら何も返さない', () => {
    let missedNothing = 0;
    fc.assert(
      fc.property(pair, ({ from, to }) => {
        const got = featuresWithOtherVertices(from, to)!;
        const [a, b] = [sliceVertexStore(from), sliceVertexStore(to)];
        for (const f of to.features) {
          const differs = referencedVertexIds(f).some((id) => a.byId.get(id) !== b.byId.get(id));
          if (differs) expect(got.has(f)).toBe(true);
          else if (!got.has(f)) missedNothing += 1;
        }
        expect(featuresWithOtherVertices(to, to)!.size).toBe(0);
      }),
      { numRuns: 500 },
    );
    // 全部を返すだけの実装ではないこと。
    expect(missedNothing).toBeGreaterThan(0);
  });

  it('後ろの系列の錨から頂点が消えて、前の系列の体が出てくる地物も入れる', () => {
    const own: SliceEntry = { ownerId: fid('o0'), features: [lines[0]!], vertices: store([0, 0, 2, 2, 2, 2]) };
    const later = (picks: readonly number[]): SliceEntry => ({ ownerId: fid('o1'), features: [], vertices: store(picks) });
    const [from, to] = [sliceOf([own, later([1, 2, 2, 2, 2, 2])]), sliceOf([own, later([2, 2, 2, 2, 2, 2])])];
    expect(featuresWithOtherVertices(from, to)).toEqual(new Set([lines[0]]));
  });

  it('頂点の体が中身の同じ別の物でも、答えは変わらない（開き直した記録。B639）', () => {
    const copied = (slice: Slice): Slice =>
      sliceOf(slice.entries.map((e) => ({
        ...e,
        vertices: createVertexStore([...e.vertices.byId.values()].map((v) => createVertex(v.id, { ...v.coordinate }))),
      })));
    fc.assert(
      fc.property(pair, ({ from, to }) => {
        expect(featuresWithOtherVertices(from, copied(to))).toEqual(featuresWithOtherVertices(from, to));
      }),
      { numRuns: 300 },
    );
  });

  it('系列の順が 2 つの断面で違えば決めない（後勝ちの相手が替わる）', () => {
    const one: SliceEntry = { ownerId: fid('o0'), features: [lines[0]!], vertices: store([0, 0, 0, 0, 0, 0]) };
    const two: SliceEntry = { ownerId: fid('o1'), features: [], vertices: store([1, 1, 1, 1, 1, 1]) };
    expect(featuresWithOtherVertices(sliceOf([one, two]), sliceOf([two, one]))).toBeUndefined();
    expect(featuresWithOtherVertices(sliceOf([one, one]), sliceOf([one]))).toBeUndefined();
  });

  it('地物を絞った頂点の表は、その地物が引く頂点について全部の表と同じ体を引き、ほかは載せない', () => {
    fc.assert(
      fc.property(pair, fc.subarray(lines), ({ to }, only) => {
        const [all, some] = [sliceVertexStore(to), sliceVertexStore(to, only)];
        const wanted = new Set(only.flatMap((f) => referencedVertexIds(f)));
        for (const id of wanted) expect(some.byId.get(id)).toBe(all.byId.get(id));
        for (const id of some.byId.keys()) expect(wanted.has(id)).toBe(true);
      }),
    );
  });
});

describe('断面から頂点を id で引く（createSliceVertexReader）', () => {
  // 頂点の表を使い回す各状態（1 つだけ差し替え・順番の入れ替え・取り除き）を続けて読み込み、直前の状態の体が
  // 混じらないことを確認する。
  it('続けて読むどの断面でも、全部の頂点の表から引いた体と同じ', () => {
    const vertexArb = fc.record({ id: fc.integer({ min: 0, max: 7 }), lon: fc.integer({ min: 0, max: 5 }) });
    const storesArb = fc.array(
      fc.array(vertexArb, { maxLength: 5 }).map((list) =>
        createVertexStore(list.map((v) => createVertex(asVertexId(`v${String(v.id)}`), createCoordinate(v.lon, 0))))),
      { minLength: 1, maxLength: 8 },
    );
    const ids = Array.from({ length: 9 }, (_, i) => asVertexId(`v${String(i)}`));
    fc.assert(fc.property(storesArb, fc.array(fc.array(fc.nat(7), { maxLength: 6 }), { minLength: 1, maxLength: 12 }), (stores, picks) => {
      const reader = createSliceVertexReader();
      for (const pick of picks) {
        const slice: Slice = {
          entries: pick.map((k, i) => ({ ownerId: fid(`o${String(i)}`), features: [], vertices: stores[k % stores.length]! })),
          features: [],
          isDissolved: NOT_DISSOLVED,
        };
        const all = sliceVertexStore(slice);
        const read = reader.read(slice, ids);
        for (const id of ids) expect(read.byId.get(id)).toBe(all.byId.get(id));
      }
    }));
  });
});
