// interval-edit の公開関数の境目を直接突く単体検査。
// directChildrenWithin / repointParentWithin / endHereSurvivalRefusal /
// livePresence / visibleRestoredChildren / recordChangeFlags / planEnding の、区間の境目・空の入力・
// 「変わらないものは同じ参照で返る」ことを固定する。

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { createLeafFeature, createPointFeature, withParentId, type Feature } from '../feature';
import { asVertexId } from '../ids';
import { existenceIndexOf } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import type { Vertex } from '../vertex';

import {
  directChildrenWithin,
  endHereSurvivalRefusal,
  livePresence,
  planEnding,
  recordChangeFlags,
  repointParentWithin,
  visibleRestoredChildren,
} from './interval-edit';
import type { TimeInterval } from './series-intervals';

const calendar = getCalendar('gregorian');
const y = timePointYear;
const iv = (start: number, end: number | null): TimeInterval => ({ start: y(start), end: end === null ? null : y(end) });
const years = (intervals: readonly TimeInterval[]): (number | null)[][] =>
  intervals.map((x) => [x.start.year, x.end?.year ?? null]);

interface Spec {
  readonly year: number;
  readonly end?: number | undefined;
  readonly features: readonly Feature[];
  readonly vertices?: readonly Vertex[];
}

function hist(id: string, specs: readonly Spec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: specs.map((s, i) => ({
        anchor: anchorOf(`anchor-${id}-${String(i)}-${String(s.year)}`, s.features, s.vertices ?? []),
        start: y(s.year),
        end: s.end === undefined ? null : y(s.end),
      })),
    },
  };
}

/** 末端地物 1 枚だけの歴史（親は任意）。 */
function leafHist(id: string, parentId: string | undefined, year = 1000, end?: number, x = 0): FeatureHistory {
  const t = leafTile(id, x, 0, 10, 10, parentId);
  return hist(id, [{ year, end, features: [t.feature], vertices: t.vertices }]);
}

function rawParentAt(histories: readonly FeatureHistory[], id: string, year: number): string | null | undefined {
  const own = histories.find((h) => h.featureId === fid(id));
  if (own === undefined) return undefined;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') return undefined;
  const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
  return f === undefined ? undefined : f.parentId === undefined ? null : String(f.parentId);
}

describe('directChildrenWithin', () => {
  const a = leafHist('a', 'agg', 1000, 1200);
  const histories: readonly FeatureHistory[] = [
    // 親自身が自分を指していても子には数えない。
    hist('agg', [{ year: 1000, features: [aggregate('agg', 'agg')] }]),
    a,
    a, // 同じ地物の歴史が重なっても 1 度だけ。
    leafHist('b', 'q', 1000, undefined, 20),
    leafHist('c', 'agg', 2000, undefined, 40),
    // 自分の姿の載らない錨だけの歴史は子ではない。
    hist('d', [{ year: 1000, features: [] }]),
  ];

  it('区間に重なる直接の子だけを、重複なく返す', () => {
    expect(directChildrenWithin(histories, fid('agg'), [iv(1100, 1300)], calendar).map(String)).toEqual(['a']);
    expect(directChildrenWithin(histories, fid('agg'), [iv(2100, null)], calendar).map(String)).toEqual(['c']);
  });

  it('区間の境目: 子の終わりの年ちょうどから始まる区間とは重ならない', () => {
    expect(directChildrenWithin(histories, fid('agg'), [iv(1200, 1300)], calendar)).toEqual([]);
    expect(directChildrenWithin(histories, fid('agg'), [iv(1199, 1200)], calendar).map(String)).toEqual(['a']);
    expect(directChildrenWithin(histories, fid('agg'), [], calendar)).toEqual([]);
  });
});

describe('repointParentWithin', () => {
  // a: 1000 年から agg の子、1400 年から q の子、1800 年から再び agg の子。
  const tile = leafTile('a', 0, 0, 10, 10, 'agg');
  const aHist = hist('a', [
    { year: 1000, features: [tile.feature], vertices: tile.vertices },
    { year: 1400, features: [withParentId(tile.feature, fid('q'))], vertices: tile.vertices },
    { year: 1800, features: [tile.feature], vertices: tile.vertices },
  ]);
  const bHist = leafHist('b', 'agg', 1000, undefined, 20);
  const histories: readonly FeatureHistory[] = [aHist, bHist];

  it('区間の中で親を指す錨だけ付け替え、区間の外と別の親の錨は残す', () => {
    const out = repointParentWithin(histories, [fid('a')], fid('agg'), fid('new'), [iv(1200, 1600)], calendar);
    expect(out[0]!.series.entries.map((e) => e.start.year)).toEqual([1000, 1200, 1400, 1800]);
    expect([1100, 1300, 1500, 1900].map((year) => rawParentAt(out, 'a', year))).toEqual(['agg', 'new', 'q', 'agg']);
    // 対象でない地物の歴史は同じ参照のまま。
    expect(out[1]).toBe(bHist);
  });

  it('付け替え先が最上位（undefined）でも区間の中だけ外れる', () => {
    const out = repointParentWithin(histories, [fid('a')], fid('agg'), undefined, [iv(1200, 1300)], calendar);
    expect([1100, 1250, 1900].map((year) => rawParentAt(out, 'a', year))).toEqual(['agg', null, 'agg']);
  });

  it('空の区間・空の対象では入力をそのまま返す', () => {
    expect(repointParentWithin(histories, [fid('a')], fid('agg'), fid('new'), [], calendar)).toBe(histories);
    expect(repointParentWithin(histories, [], fid('agg'), fid('new'), [iv(1200, 1600)], calendar)).toBe(histories);
  });

  it('区間の中でその親を指す錨が無ければ、歴史は同じ参照のまま', () => {
    // q の子である年だけの区間。
    const out = repointParentWithin(histories, [fid('a')], fid('agg'), fid('new'), [iv(1450, 1550)], calendar);
    expect(out[0]).toBe(aHist);
    // 記録の始まる前だけの区間。
    const early = repointParentWithin(histories, [fid('a')], fid('agg'), fid('new'), [iv(800, 900)], calendar);
    expect(early[0]).toBe(aHist);
  });
});

describe('endHereSurvivalRefusal', () => {
  /** 集約地物 agg と、その子 a（1000 年の錨は子の居ない生の記録）。 */
  function setup(aggSpecs: readonly Spec[], childYear: number, childEnd?: number): readonly FeatureHistory[] {
    return [
      hist('agg', aggSpecs),
      leafHist('a', 'agg', childYear, childEnd),
    ];
  }
  const aggFrom = (year: number, end?: number): Spec => ({ year, end, features: [aggregate('agg')] });
  function refusal(histories: readonly FeatureHistory[], at: number, expected?: string) {
    const own = histories[0]!;
    return endHereSurvivalRefusal(
      own.series, fid('agg'), y(at), calendar,
      () => existenceIndexOf(histories, calendar),
      expected === undefined ? undefined : own.series.entries.find((e) => e.start.year === Number(expected))!.anchor.id,
    );
  }

  it('子が入る年より前で終わらせると、存在する期間が一つも残らないので断る', () => {
    const histories = setup([aggFrom(1000)], 1500);
    expect(refusal(histories, 1200)).toBe('endHereNoSurvivingPeriod');
    // 子の入る年ちょうどで終わらせても、存在する期間は残らない。
    expect(refusal(histories, 1500)).toBe('endHereNoSurvivingPeriod');
    // 期待する錨が合えば同じ。違う錨を期待していたら断らない（別の錨の話）。
    expect(refusal(histories, 1200, '1000')).toBe('endHereNoSurvivingPeriod');
  });

  it('期待する錨が違う・その年に居ない場合は断らない', () => {
    const histories = setup([aggFrom(1000), aggFrom(1600)], 1500);
    expect(refusal(histories, 1200, '1600')).toBeNull();
    expect(refusal(histories, 900)).toBeNull();
  });

  it('存在する期間の一部が切る区間の外に残れば断らない', () => {
    // 子は 1000 年から居るので、1500 年で終わらせても前の期間が残る。
    expect(refusal(setup([aggFrom(1000)], 1000), 1500)).toBeNull();
    // 途切れの後に再び存在する期間が残る。
    const histories = setup([aggFrom(1000, 2000), aggFrom(2100)], 1500);
    expect(refusal(histories, 1200)).toBeNull();
  });

  it('存在する期間の終わりが、切る区間の終わり以前なら全部消える', () => {
    // 期間の終わりと記録の終わりが同じ年。
    expect(refusal(setup([aggFrom(1000, 2000)], 1500, 2000), 1200)).toBe('endHereNoSurvivingPeriod');
    // 期間が記録の終わりより前に終わる。
    expect(refusal(setup([aggFrom(1000, 3000)], 1500, 2000), 1200)).toBe('endHereNoSurvivingPeriod');
    // 記録に終わりが無く、期間だけに終わりがある。
    expect(refusal(setup([aggFrom(1000)], 1500, 2000), 1200)).toBe('endHereNoSurvivingPeriod');
  });

  it('子の居ない集約地物は、存在する期間が無いので断らない', () => {
    expect(refusal([hist('agg', [aggFrom(1000)])], 1500)).toBeNull();
  });

  it('記録の始まりの年で終わらせるのは endNotAfterStart', () => {
    expect(refusal(setup([aggFrom(1000)], 1500), 1000)).toBe('endNotAfterStart');
  });

  it('末端地物は集約地物の存続の断りの対象ではない', () => {
    const histories = setup([aggFrom(1000)], 1500);
    const leaf = histories[1]!;
    expect(endHereSurvivalRefusal(
      leaf.series, fid('a'), y(1600), calendar, () => existenceIndexOf(histories, calendar),
    )).toBeNull();
  });
});

describe('livePresence', () => {
  it('直轄領の記録はあるが存在しない年を除く', () => {
    // B は 1500〜1700 年と 1900〜2000 年だけ集約地物。D は 1000 年からの直轄領。
    const d = leafTile('D', 0, 0, 10, 10, 'B');
    if (d.feature.kind !== 'leaf') throw new Error('leaf');
    const dd = createLeafFeature(d.feature.id, d.feature.attributes, d.feature.color, d.feature.shape, {
      parentId: fid('B'), directDomain: true,
    });
    const bLeaf = leafTile('B', 0, 0, 20, 10);
    const histories: readonly FeatureHistory[] = [
      hist('B', [
        { year: 1500, end: 1700, features: [aggregate('B')] },
        { year: 1900, features: [aggregate('B')] },
        { year: 2000, end: 2100, features: [bLeaf.feature], vertices: bLeaf.vertices },
      ]),
      hist('D', [{ year: 1000, features: [dd], vertices: d.vertices }]),
    ];
    // 1700〜1900 年は B の解散の年で D は最上位として存在し、1000〜1500 年と 2000 年以後は存在しない。
    expect(years(livePresence(histories, fid('D'), calendar))).toEqual([[1500, 2000]]);
  });

  it('直轄領でない地物は記録の区間そのまま', () => {
    const histories = [leafHist('a', undefined, 1000, 2000)];
    expect(years(livePresence(histories, fid('a'), calendar))).toEqual([[1000, 2000]]);
    expect(livePresence(histories, fid('nowhere'), calendar)).toEqual([]);
  });
});

describe('visibleRestoredChildren', () => {
  it('実際に親の下に戻って見える最初の年を返し、戻らない子は返さない', () => {
    // g は 1000〜1500 年の記録、子 x は 1200〜1800 年。y は別の親の子。
    const histories: readonly FeatureHistory[] = [
      hist('g', [{ year: 1000, end: 1500, features: [aggregate('g')] }]),
      leafHist('x', 'g', 1200, 1800),
      leafHist('y', 'q', 1200, 1800, 20),
    ];
    const restored = [
      { featureId: fid('x'), from: y(1000), intervals: [iv(1000, 2000)] },
      { featureId: fid('y'), from: y(1000), intervals: [iv(1000, 2000)] },
    ];
    expect(visibleRestoredChildren(histories, fid('g'), restored, calendar)
      .map(({ featureId, from }) => [String(featureId), from.year])).toEqual([['x', 1200]]);
    expect(visibleRestoredChildren(histories, fid('g'), [], calendar)).toEqual([]);
  });
});

/** 名前だけ替えた地物。 */
function renamed(feature: Feature, name: string): Feature {
  return { ...feature, attributes: { ...feature.attributes, name } };
}

describe('recordChangeFlags: 形のほかの中身だけを見る読み方の境目', () => {
  it('点地物の頂点が動いただけの錨は、形のほかの中身だけを見る読み方では偽。名前も変われば真', () => {
    const base = leafTile('X', 0, 0, 10, 10);
    const point = (name: string): Feature =>
      createPointFeature(
        fid('X'),
        { ...base.feature.attributes, name },
        base.feature.color,
        asVertexId('v-X-0'),
      );
    const movedVertex = base.vertices.map((v, i) =>
      i === 0 ? { ...v, coordinate: { lon: 5, lat: v.coordinate.lat } } : v,
    );
    const entries = [
      createAnchorEntry(anchorOf('anc-X-1000', [point('エックス')], base.vertices), y(1000), null),
      createAnchorEntry(anchorOf('anc-X-1500', [point('エックス')], movedVertex), y(1500), null),
      createAnchorEntry(anchorOf('anc-X-2000', [point('後のエックス')], movedVertex), y(2000), null),
    ];
    expect(recordChangeFlags(entries, fid('X'), [], calendar)).toEqual([true, true, true]);
    expect(recordChangeFlags(entries, fid('X'), [], calendar, true)).toEqual([true, false, true]);
  });

  it('末端地物では、指してくる地物の出入りだけが違う錨は真にしない', () => {
    const x = leafTile('X', 0, 0, 10, 10);
    const kid = leafTile('K', 20, 0, 10, 10, 'X');
    const entries = [1000, 1500, 2000].map((year) =>
      createAnchorEntry(anchorOf(`anc-X-${String(year)}`, [x.feature], x.vertices), y(year), null),
    );
    const world: FeatureHistory[] = [
      { featureId: fid('X'), series: { entries } },
      hist('K', [{ year: 1500, end: 2000, features: [kid.feature], vertices: kid.vertices }]),
    ];
    expect(recordChangeFlags(entries, fid('X'), world, calendar)).toEqual([true, false, false]);
  });
});

describe('planEnding: 終わる年ちょうどと、後の年の数え方の境目', () => {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const c = leafTile('c', 20, 0, 10, 10);

  it('終わる年ちょうどに下位領域になる地物は、その年の子として数え、後の年の子には入れない', () => {
    const plan = planEnding(
      [
        hist('agg', [{ year: 1000, features: [aggregate('agg')] }]),
        hist('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        hist('c', [
          { year: 1000, features: [c.feature], vertices: c.vertices },
          { year: 1500, features: [withParentId(c.feature, fid('agg'))], vertices: c.vertices },
        ]),
      ],
      fid('agg'),
      y(1500),
      calendar,
    );
    expect(plan?.promoted.map(String).sort()).toEqual(['a', 'c']);
    expect(plan?.laterChildren).toEqual([]);
  });

  it('途切れの後に戻る地物では、最上位になる子も後の年の子も、戻る年の所属で数える', () => {
    const plan = planEnding(
      [
        hist('agg', [
          { year: 1000, end: 1400, features: [aggregate('agg')] },
          { year: 1900, features: [aggregate('agg')] },
        ]),
        hist('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        hist('c', [
          { year: 1000, features: [c.feature], vertices: c.vertices },
          { year: 1350, features: [withParentId(c.feature, fid('agg'))], vertices: c.vertices },
        ]),
      ],
      fid('agg'),
      y(1300),
      calendar,
    );
    expect(plan?.reappearsAt?.year).toBe(1900);
    expect(plan?.promoted.map(String)).toEqual(['a']);
    expect(plan?.returningPromotedCount).toBe(1);
    expect(plan?.laterChildren.map((x) => [String(x.featureId), x.from.year])).toEqual([['c', 1350]]);
    expect(plan?.returningLaterChildCount).toBe(1);
  });

  it('一緒に終わる後の記録の所属は、終わる年の所属と同じもの・最上位は数えず、新しい所属は最初の年で1件', () => {
    const x = leafTile('x', 0, 0, 10, 10, 'q');
    const plan = planEnding(
      [
        hist('q', [{ year: 1000, features: [aggregate('q')] }]),
        hist('r', [{ year: 1000, features: [aggregate('r')] }]),
        hist('x', [
          { year: 1000, end: 1600, features: [x.feature], vertices: x.vertices },
          { year: 1600, end: 1700, features: [renamed(x.feature, '後の x')], vertices: x.vertices },
          { year: 1700, end: 1800, features: [renamed(withParentId(x.feature, undefined), '最上位 x')], vertices: x.vertices },
          { year: 1800, end: 1900, features: [renamed(withParentId(x.feature, fid('r')), 'r の x')], vertices: x.vertices },
          { year: 1900, features: [renamed(withParentId(x.feature, fid('r')), 'r の x 2')], vertices: x.vertices },
        ]),
      ],
      fid('x'),
      y(1500),
      calendar,
    );
    expect(plan?.trimmedLaterRecords).toBe(4);
    expect(plan?.laterAffiliations.map((x2) => [String(x2.parentId), x2.from.year])).toEqual([['r', 1800]]);
  });

  it('終わる年ちょうどに始まる記録は一緒に終わる後の記録に数えず、途切れの後の記録も数えない', () => {
    const x = leafTile('x', 0, 0, 10, 10);
    const atAnchor = planEnding(
      [
        hist('x', [
          { year: 1000, end: 1500, features: [x.feature], vertices: x.vertices },
          { year: 1500, end: 1600, features: [renamed(x.feature, '1500 x')], vertices: x.vertices },
          { year: 1600, features: [renamed(x.feature, '1600 x')], vertices: x.vertices },
        ]),
      ],
      fid('x'),
      y(1500),
      calendar,
    );
    expect(atAnchor?.trimmedLaterRecords).toBe(1);
    const afterGap = planEnding(
      [
        hist('q', [{ year: 1000, features: [aggregate('q')] }]),
        hist('x', [
          { year: 1000, end: 1400, features: [x.feature], vertices: x.vertices },
          { year: 1900, features: [renamed(withParentId(x.feature, fid('q')), '戻った x')], vertices: x.vertices },
        ]),
      ],
      fid('x'),
      y(1300),
      calendar,
    );
    expect(afterGap?.reappearsAt?.year).toBe(1900);
    expect(afterGap?.trimmedLaterRecords).toBe(0);
    expect(afterGap?.laterAffiliations).toEqual([]);
  });

  it('直轄領が別の上位領域の直轄領になるだけなら戻ると言わず、元の上位領域に戻る年は言う', () => {
    const d = leafTile('d', 10, 0, 10, 10, 'p');
    const dd = { ...d.feature, directDomain: true as const };
    const child = leafTile('a', 0, 0, 10, 10, 'p');
    const toOther = planEnding(
      [
        hist('p', [{ year: 1000, features: [aggregate('p')] }]),
        hist('q', [{ year: 1000, features: [aggregate('q')] }]),
        hist('a', [{ year: 1000, features: [child.feature], vertices: child.vertices }]),
        hist('d', [
          { year: 1000, features: [dd], vertices: d.vertices },
          { year: 1700, features: [{ ...dd, parentId: fid('q') }], vertices: d.vertices },
        ]),
      ],
      fid('p'),
      y(1500),
      calendar,
    );
    expect(toOther?.releasedDirectDomains).toEqual([{ featureId: fid('d'), returnsAt: null }]);
    const back = planEnding(
      [
        hist('p', [
          { year: 1000, end: 1600, features: [aggregate('p')] },
          { year: 1900, features: [aggregate('p')] },
        ]),
        hist('a', [{ year: 1000, features: [child.feature], vertices: child.vertices }]),
        hist('d', [{ year: 1000, features: [dd], vertices: d.vertices }]),
      ],
      fid('p'),
      y(1500),
      calendar,
    );
    expect(back?.releasedDirectDomains).toEqual([{ featureId: fid('d'), returnsAt: y(1900) }]);
  });
});

describe('planEnding: 持ち主の載らない記録', () => {
  it('自分の姿の載らない歴史の錨だけなら、後の記録も再び現れる年も無いものとして数える', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const plan = planEnding(
      [
        hist('agg', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
        hist('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      ],
      fid('agg'),
      y(1500),
      calendar,
    );
    expect(plan?.reappearsAt).toBeNull();
    expect(plan?.trimmedLaterRecords).toBe(0);
    expect(plan?.promoted).toEqual([]);
  });
});
