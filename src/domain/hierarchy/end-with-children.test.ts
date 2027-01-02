// 下位領域ごと終わる印（B730）の読み方: 裁定ごとの材料、断面・区間・素朴な数え方の一致、印の付け外し、保存と開き直し。

import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { absorbRepeatedAnchorsAfterEdit } from '../affiliation/absorb-repeated-anchors';
import { endHereAt, setEndKeepingReturn } from '../affiliation/dissolved-direct-domain';
import { cutSeries, insideAny, splitSeriesAt } from '../affiliation/series-intervals';
import { materializeOwnSeries } from '../affiliation/materialize';
import { collapseRecords, liftRecordsToOwnSeries } from '../affiliation/own-series';
import { settleVacatedAggregates } from '../affiliation/vacated-aggregates';
import {
  applyPastEdit, changeStart, deleteAnchor, endMarked, endsWithChildren, endTime, normalizeSeries, setEnd, setEndWithChildren,
  validateSeries, type AnchorEntry, type AnchorSeries, type SeriesResult,
} from '../anchor-series';
import { aggregate, anchorOf, fid, history, leafTile } from '../deletion/fixtures';
import { deleteFeatureFromHistories, existingSlicesAtStarts } from '../deletion/bundle';
import { createLeafFeature, FEATURE_KIND, isDirectDomainLeaf, type Feature, type LeafFeature } from '../feature';
import { richValidProject } from '../persistence/fixtures';
import { parseManifest } from '../persistence/boundary';
import { distinctAnchorTimes, neverExistingRecords } from '../persistence/consistency';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { normalize } from '../time/normalized';
import { timePointYear as y, type TimePoint } from '../time/time-point';

import {
  directDomainReading, endedWithParentIntervals, existenceIndexOf, existenceIntervals, existingSliceAt, keepsRecordedPresence,
  recordedAbsenceCauseAt,
} from './existence';

const calendar = getCalendar('gregorian');

/** 直轄領 1 枚。 */
function domainTile(id: string, parent: string, lon = 0): ReturnType<typeof leafTile> {
  const tile = leafTile(id, lon, 0, 10, 10, parent);
  const leaf = tile.feature as LeafFeature;
  return { ...tile, feature: createLeafFeature(leaf.id, leaf.attributes, leaf.color, leaf.shape, { parentId: fid(parent), directDomain: true }) };
}

interface Spec { readonly year: number; readonly end?: number; readonly marked?: boolean; readonly parent?: string; readonly kind?: 'aggregate' | 'leaf' | 'domain' }

function series(id: string, specs: readonly Spec[], kind: NonNullable<Spec['kind']>): FeatureHistory {
  const made = history(id, specs.map((s) => {
    const tile = (s.kind ?? kind) === 'aggregate' ? { feature: aggregate(id, s.parent), vertices: [] }
      : (s.kind ?? kind) === 'domain' ? domainTile(id, s.parent!) : leafTile(id, 0, 0, 10, 10, s.parent);
    return { year: s.year, ...(s.end === undefined ? {} : { end: s.end }), features: [tile.feature], vertices: tile.vertices };
  }));
  return {
    ...made,
    series: { entries: made.series.entries.map((e, i) => ({ ...e, end: e.end === null ? null : endMarked(e.end, specs[i]!.marked === true) })) },
  };
}
const agg = (id: string, ...specs: Spec[]): FeatureHistory => series(id, specs, 'aggregate');
const leaf = (id: string, ...specs: Spec[]): FeatureHistory => series(id, specs, 'leaf');
const domain = (id: string, ...specs: Spec[]): FeatureHistory => series(id, specs, 'domain');

/**
 * その年に存在する地物を `id<上位領域` で並べたもの（直轄領は `*` を付ける。存在しない上位領域は最上位として
 * 扱う）。
 */
function at(histories: readonly FeatureHistory[], year: number): string {
  const { features } = existingSliceAt(histories, y(year), calendar);
  const ids = new Set(features.map((f) => f.id));
  const index = existenceIndexOf(histories, calendar);
  const now = features.map((f) =>
    `${f.id}${isDirectDomainLeaf(f) ? '*' : ''}${f.parentId !== undefined && ids.has(f.parentId) ? `<${f.parentId}` : ''}`).sort();
  // 区間の索引も同じ答え。
  const fromIntervals = [...index.spansOf.keys()].filter((id) => insideAny(y(year), existenceIntervals(index, id), calendar));
  expect([...ids].sort()).toEqual(fromIntervals.sort());
  return now.join(' ');
}

describe('下位領域ごと終わる印の読み方（B730 の裁定）', () => {
  const nation = (marked: boolean, ...later: Spec[]): FeatureHistory[] =>
    [agg('N', { year: 1200, end: 1500, marked }, ...later), leaf('P', { year: 1200, parent: 'N' }), domain('D', { year: 1200, parent: 'N' })];

  it('印が無ければ解散（州と直轄領が最上位で残る）。印があれば、州も直轄領も同じ年に終わる', () => {
    expect(at(nation(false), 1499)).toBe('D*<N N P<N');
    expect(at(nation(false), 1500)).toBe('D P');
    expect(at(nation(true), 1499)).toBe('D*<N N P<N');
    expect(at(nation(true), 1500)).toBe('');
    expect(at(nation(true), 9000)).toBe('');
  });

  it('国の、より新しい年の歴史の錨は残り、その年から国と、その下の州と直轄領が再び現れる', () => {
    const histories = nation(true, { year: 1700 });
    expect(at(histories, 1699)).toBe('');
    expect(at(histories, 1700)).toBe('D*<N N P<N');
  });

  it('州の、終わりの年以後の歴史の錨は生きる: 国が居ない間は最上位、国が戻れば国の下。別の上位領域が書いてあればその下', () => {
    const p = (spec: Spec): FeatureHistory => leaf('P', { year: 1200, parent: 'N' }, spec);
    const n = (...later: Spec[]): FeatureHistory => agg('N', { year: 1200, end: 1500, marked: true }, ...later);
    expect(at([n({ year: 1700 }), p({ year: 1600, parent: 'N' })], 1599)).toBe('');
    expect(at([n({ year: 1700 }), p({ year: 1600, parent: 'N' })], 1600)).toBe('P');
    expect(at([n({ year: 1700 }), p({ year: 1600, parent: 'N' })], 1700)).toBe('N P<N');
    expect(at([n(), p({ year: 1600, parent: 'M' }), agg('M', { year: 1000 })], 1550)).toBe('');
    expect(at([n(), p({ year: 1600, parent: 'M' }), agg('M', { year: 1000 })], 1600)).toBe('M P<M');
    // 終わりの年ちょうどに始まる歴史の錨も、終わった後の記録と読む。
    expect(at([n(), p({ year: 1500, parent: 'N' })], 1500)).toBe('P');
  });

  it('直轄領の、終わりの年以後の歴史の錨は、解散の年と同じくふつうの最上位の地物になる', () => {
    const histories = [
      agg('N', { year: 1200, end: 1500, marked: true }, { year: 1700 }),
      domain('D', { year: 1200, parent: 'N' }, { year: 1600, parent: 'N' }),
    ];
    expect([1550, 1600, 1700].map((t) => at(histories, t))).toEqual(['', 'D', 'D*<N N']);
  });

  describe('連合 L → 国 N → 州 P', () => {
    const union = (n: Spec[], p: Spec[] = [{ year: 1000, parent: 'N' }]): FeatureHistory[] =>
      [agg('L', { year: 1000, end: 1500, marked: true }), agg('N', { year: 1000, parent: 'L' }, ...n), leaf('P', ...p), domain('D', { year: 1000, parent: 'N' })];

    it('連合が下位領域ごと終わると、国も州も直轄領も終わる。国がより新しい年に戻れば、州も直轄領もその下に戻る', () => {
      expect(at(union([]), 1499)).toBe('D*<N L N<L P<N');
      expect(at(union([]), 1500)).toBe('');
      const back = union([{ year: 1600, parent: 'L' }]);
      expect(at(back, 1599)).toBe('');
      expect(at(back, 1600)).toBe('D*<N N P<N');
    });

    it('国が居ない間に始まる州の歴史の錨は最上位として生き、国は戻らない。直轄領も最上位になる', () => {
      const histories = [
        ...union([], [{ year: 1000, parent: 'N' }, { year: 1600, parent: 'N' }]).slice(0, 3),
        domain('D', { year: 1000, parent: 'N' }, { year: 1650, parent: 'N' }),
      ];
      expect([1550, 1600, 1650].map((t) => at(histories, t))).toEqual(['', 'P', 'D P']);
    });

    it('連合と一緒に終わったままの国の記録が後で終わっても、州は現れない（国はその年にはもう居ない）', () => {
      for (const marked of [false, true]) {
        const histories = [
          agg('L', { year: 1000, end: 1500, marked: true }), leaf('P', { year: 1000, parent: 'N' }), leaf('Q', { year: 1550, parent: 'N' }),
          agg('N', { year: 1000, end: 1700, marked, parent: 'L' }, { year: 1800 }),
        ];
        expect([1600, 1700, 1800].map((t) => at(histories, t)), String(marked)).toEqual(['Q', 'Q', 'N P<N Q<N']);
      }
    });

    it('先に解散した国の州は、連合が下位領域ごと終わっても終わらない', () => {
      const histories = [agg('L', { year: 1000, end: 1500, marked: true }), agg('N', { year: 1000, end: 1400, parent: 'L' }), leaf('P', { year: 1000, parent: 'N' })];
      expect(at(histories, 1500)).toBe('P');
    });
  });

  it('終わった年に存在しない州の頂点は、その年の頂点の表に出ない', () => {
    const { entries } = existingSliceAt(nation(true), y(1500), calendar);
    expect(entries).toEqual([]);
  });

  it('終わったままの年は、終わった年と同じに言う（記録はあるのに存在しない理由を付けない）', () => {
    const index = existenceIndexOf(nation(true), calendar);
    expect(recordedAbsenceCauseAt(index, fid('P'), y(1500))).toBeNull();
    expect(directDomainReading(index, fid('D')).absent).toEqual([]);
  });

  it('全部の年からの削除が読む、始まりの年ごとの断面も同じ', () => {
    const slices = existingSlicesAtStarts([...nation(true, { year: 1700 }), leaf('X', { year: 1600 })], calendar);
    expect(slices.map((s) => s.features.map((f) => String(f.id)).sort().join(' '))).toEqual(['D N P', 'D N P X', 'X']);
  });

  it('国の記録を全部削除すると印も無くなる。州は最上位で残り、終わったままだった年には現れない', () => {
    const after = deleteFeatureFromHistories(nation(true), fid('N'), calendar)!.histories;
    expect([1499, 1500].map((t) => at(after, t))).toEqual(['D P', '']);
    expect(JSON.stringify(after)).not.toContain('withChildren');
  });

  it('印を付けたことで、どの年にも存在しなくなった記録も残す（印を外せば元に戻る）', () => {
    // M は 1600 年に初めて下位領域を得る。連合と一緒に 1500 年に終わると、どの年にも存在しない。
    const world = (marked: boolean): FeatureHistory[] =>
      [agg('L', { year: 1000, end: 1500, marked }), agg('M', { year: 1000, parent: 'L' }), leaf('X', { year: 1000, parent: 'L' }),
        leaf('Q', { year: 1600, parent: 'M' })];
    expect(at(world(false), 1600)).toBe('M Q<M X');
    expect(at(world(true), 1600)).toBe('Q');
    expect(neverExistingRecords(world(true), calendar)).toEqual([]);
    const before = world(false);
    const after = [world(true)[0]!, ...before.slice(1)];
    expect(settleVacatedAggregates(before, after, calendar)).toEqual(after);
  });
});

// --- 断面・区間・素朴な数え方の一致 ---------------------------------------------------------

const RANKS = ['L', 'M', 'N', 'P', 'Q', 'D'] as const;
interface Plan { readonly start: number; readonly length: number; readonly ended: boolean; readonly marked: boolean; readonly parent: number; readonly leaf: boolean }

const planArb: fc.Arbitrary<Plan> = fc.record({
  start: fc.integer({ min: 0, max: 9 }), length: fc.integer({ min: 1, max: 5 }), ended: fc.boolean(), marked: fc.boolean(),
  parent: fc.integer({ min: 0, max: 5 }), leaf: fc.integer({ min: 0, max: 5 }).map((n) => n === 0),
});
/** 上位領域は、並びで自分より上の地物だけ（直轄領は必ず持つ）。 */
const worldArb = fc.array(fc.array(planArb, { minLength: 1, maxLength: 3 }), { minLength: 6, maxLength: 6 }).map((plans) =>
  RANKS.map((id, rank): FeatureHistory => {
    const sorted = [...new Map(plans[rank]!.map((p) => [p.start, p])).values()].sort((a, b) => a.start - b.start);
    const specs = sorted.map((p, i): Spec => {
      const above = RANKS.slice(0, Math.min(rank, 3));
      const parent = id === 'D' ? above[p.parent % above.length] : above[p.parent];
      const end = Math.min(p.start + p.length, sorted[i + 1]?.start ?? Infinity);
      return {
        year: p.start * 100, ...(p.ended ? { end: end * 100, marked: p.marked } : {}), ...(parent === undefined ? {} : { parent }),
        kind: id === 'D' ? 'domain' : rank < 3 && !p.leaf ? 'aggregate' : 'leaf',
      };
    });
    return series(id, specs, 'leaf');
  }));

/** 年を古い順に進めながら「一緒に終わったまま」の印を保持して数える方法。区間の計算を使わない。 */
function walk(histories: readonly FeatureHistory[], visit: (year: number, existing: readonly string[], gone: ReadonlySet<string>) => void): void {
  const entriesOf = new Map(histories.map((h) => [String(h.featureId), h.series.entries]));
  const recordAt = (id: string, year: number): { start: number; feature: Feature } | undefined => {
    const e = entriesOf.get(id)!.filter((x) => x.start.year <= year).at(-1);
    return e === undefined || (e.end !== null && e.end.year <= year) ? undefined : { start: e.start.year, feature: e.anchor.snapshot.features[0]! };
  };
  const gone = new Set<string>();
  for (let year = 0; year <= 1500; year += 50) {
    const ending = new Set<string>();
    for (const id of RANKS) {
      const now = recordAt(id, year);
      const closing = entriesOf.get(id)!.find((e) => e.end?.year === year);
      if (now === undefined) {
        if (closing !== undefined && endsWithChildren(closing.end) && !gone.has(id)) ending.add(id);
        continue;
      }
      const parent = now.feature.parentId === undefined ? undefined : String(now.feature.parentId);
      if (now.start === year) gone.delete(id);
      else if (parent !== undefined && ending.has(parent) && !gone.has(id)) {
        gone.add(id);
        ending.add(id);
      } else if (parent !== undefined && recordAt(parent, year) !== undefined && !gone.has(parent)) gone.delete(id);
    }
    const dissolved = (id: string): boolean => {
      const now = recordAt(id, year);
      if (now !== undefined) return gone.has(id) && now.feature.kind === FEATURE_KIND.Aggregate;
      const last = entriesOf.get(id)!.filter((e) => e.start.year <= year).at(-1);
      if (last === undefined) return false;
      if (last.anchor.snapshot.features[0]!.kind === FEATURE_KIND.Aggregate) return true;
      const end = last.end!.year;
      const d = entriesOf.get('D')!;
      return d.some((e) => e.start.year === end && String(e.anchor.snapshot.features[0]!.parentId) === id) &&
        !d.some((e, i) => (e.end?.year ?? d[i + 1]?.start.year) === end && String(e.anchor.snapshot.features[0]!.parentId) === id);
    };
    const exists = (id: string): boolean => {
      const now = recordAt(id, year);
      if (now === undefined || gone.has(id)) return false;
      if (now.feature.kind === FEATURE_KIND.Aggregate) {
        return RANKS.some((c) => {
          const child = recordAt(c, year);
          return child !== undefined && String(child.feature.parentId) === id && !gone.has(c) &&
            (child.feature.kind !== FEATURE_KIND.Aggregate || exists(c));
        });
      }
      if (!isDirectDomainLeaf(now.feature)) return true;
      const parent = String(now.feature.parentId);
      return dissolved(parent) || (!gone.has(parent) && recordAt(parent, year)?.feature.kind === FEATURE_KIND.Aggregate);
    };
    visit(year, RANKS.filter(exists).sort(), gone);
  }
}

describe('すべての年からの削除と、終わったままの年', () => {
  it('入れ子の連合を削除しても、切った国の終わりより新しい年に州は現れない', () => {
    const histories = [
      agg('L', { year: 1000, end: 1500, marked: true }), agg('N', { year: 1000, end: 1700, marked: true, parent: 'L' }),
      leaf('P', { year: 1000, parent: 'N' }), leaf('W', { year: 1000, parent: 'L' }),
    ];
    const after = deleteFeatureFromHistories(histories, fid('L'), calendar)!.histories;
    expect([1499, 1500, 1600, 1700].map((t) => at(after, t))).toEqual(['N P<N W', '', '', '']);
  });

  it('最後の州の削除で連合が記録ごと無くなるときも、連合と一緒に終わっていた国は戻らない', () => {
    const histories = [
      agg('L', { year: 1000, end: 1100, marked: true }), leaf('K', { year: 1000, parent: 'L' }),
      agg('N', { year: 1000, parent: 'L' }), leaf('Q', { year: 1400, parent: 'N' }),
    ];
    expect(at(histories, 1400)).toBe('Q');
    const after = deleteFeatureFromHistories(histories, fid('K'), calendar)!.histories;
    expect([1000, 1400].map((t) => at(after, t))).toEqual(['', 'Q']);
    expect(neverExistingRecords(after, calendar)).toEqual([]);
  });

  // B1518: L を全部の年から削除すると、M の記録は 800 年で切られる。D の記録は 800 年ちょうどから
  // 始まるので、そのままでは決まり 3 の (c) の後半に当たり、削除の前は存在しなかった D が現れる。
  const b1518 = (m: Spec[], d: Spec[]): FeatureHistory[] =>
    [agg('L', { year: 500, end: 800, marked: true }), series('M', m, 'leaf'), series('D', d, 'domain')];

  it('下位領域ごと終わる地物を全部の年から削除しても、切られた地物の直轄領は現れない（B1518）', () => {
    const histories = b1518([{ year: 0, parent: 'L' }], [{ year: 800, parent: 'M' }]);
    expect([499, 500, 799, 800].map((t) => at(histories, t))).toEqual(['M', 'L M<L', 'L M<L', '']);
    const after = deleteFeatureFromHistories(histories, fid('L'), calendar)!.histories;
    expect([499, 500, 799, 800, 900].map((t) => at(after, t))).toEqual(['M', 'M', 'M', '', '']);
    expect(neverExistingRecords(after, calendar)).toEqual([]);
  });

  it('切られた地物がより新しい年から集約地物になる形でも、その間だけ直轄領は現れず、集約地物になってからの直轄領は残る（B1518）', () => {
    const histories = b1518(
      [{ year: 0, parent: 'L' }, { year: 1000, kind: 'aggregate', parent: 'L' }],
      [{ year: 800, parent: 'M' }],
    );
    expect([799, 800, 999, 1000].map((t) => at(histories, t))).toEqual(['L M<L', '', '', 'D*<M M']);
    const after = deleteFeatureFromHistories(histories, fid('L'), calendar)!.histories;
    expect([799, 800, 999, 1000].map((t) => at(after, t))).toEqual(['M', '', '', 'D*<M M']);
    expect(neverExistingRecords(after, calendar)).toEqual([]);
  });

  it('対照形では増減が変わらない: D がふつうの末端地物のときと、D の直轄領の記録が 0 年から始まるとき（B1518）', () => {
    const plain = b1518([{ year: 0, parent: 'L' }], [{ year: 800, kind: 'leaf', parent: 'M' }]);
    expect([799, 800].map((t) => at(plain, t))).toEqual(['L M<L', 'D']);
    const plainAfter = deleteFeatureFromHistories(plain, fid('L'), calendar)!.histories;
    expect([799, 800].map((t) => at(plainAfter, t))).toEqual(['M', 'D']);

    const fromZero = b1518([{ year: 0, parent: 'L' }], [{ year: 0, parent: 'M' }]);
    expect([0, 799, 800].map((t) => at(fromZero, t))).toEqual(['M', 'L M<L', '']);
    const fromZeroAfter = deleteFeatureFromHistories(fromZero, fid('L'), calendar)!.histories;
    expect([0, 799, 800].map((t) => at(fromZeroAfter, t))).toEqual(['M', 'M', '']);
  });

  it('削除の前から最上位の地物として存在していた直轄領の記録は落とさない（B1518）', () => {
    const histories = [
      agg('L', { year: 500, end: 800, marked: true }),
      agg('M', { year: 0, parent: 'L' }), leaf('X', { year: 0, parent: 'M' }), domain('D', { year: 800, parent: 'M' }),
    ];
    expect([799, 800].map((t) => at(histories, t))).toEqual(['L M<L X<M', 'D']);
    const after = deleteFeatureFromHistories(histories, fid('L'), calendar)!.histories;
    expect([799, 800].map((t) => at(after, t))).toEqual(['M X<M', 'D']);
  });

  // B1533: N は末端地物の記録（100〜300年）で、直轄領 D の記録は N が終わる 300 年ちょうどから
  // 始まり、それより古い記録を持たない。D は 300 年から、N が終わった後の面として存在する。
  // M（100〜200年、下位領域ごと終わる印）を全部の年から削除すると N の記録が 200 年で切られ、
  // D の始まりが N の終わりと合わなくなって、D がどの年にも存在しなくなる。D は 300 年から
  // ふつうの最上位の面として残す（B349）。この形は画面の操作で作れる: 国の中へ州を入れて
  // 直轄領を作り、国の終了年を設定し、直轄領と州の開始年を国の終了年へ動かしてから、
  // 集約地物の歴史の錨を削除すると、国は末端地物の記録だけになる。
  it('上位領域の削除で記録が縮んでも、終わる年ちょうどから始まる直轄領は最上位の面として残る（B1533）', () => {
    const histories = [
      agg('L', { year: 0 }),
      agg('M', { year: 0, parent: 'L' }, { year: 100, end: 200, marked: true, parent: 'L' }),
      leaf('N', { year: 100, end: 300, parent: 'M' }),
      leaf('P', { year: 0, parent: 'L' }), leaf('Q', { year: 0, parent: 'L' }),
      domain('D', { year: 300, parent: 'N' }),
    ];
    expect([99, 100, 199, 200, 299, 300].map((t) => at(histories, t)))
      .toEqual(['L P<L Q<L', 'L M<L N<M P<L Q<L', 'L M<L N<M P<L Q<L', 'L P<L Q<L', 'L P<L Q<L', 'D L P<L Q<L']);
    const after = deleteFeatureFromHistories(histories, fid('M'), calendar)!.histories;
    expect([99, 100, 199, 200, 299, 300, 400].map((t) => at(after, t)))
      .toEqual(['L P<L Q<L', 'L N P<L Q<L', 'L N P<L Q<L', 'L P<L Q<L', 'L P<L Q<L', 'D L P<L Q<L', 'D L P<L Q<L']);
    expect(neverExistingRecords(after, calendar)).toEqual([]);
  });

  it('どの地物を削除しても、居なかった年に何も現れず、居た面は残り、どの年にも存在しない記録も残らない（性質）', () => {
    let [ended, shortened] = [0, 0];
    fc.assert(fc.property(worldArb, fc.constantFrom(...RANKS), (world, target) => {
      fc.pre(neverExistingRecords(world, calendar).length === 0);
      const after = deleteFeatureFromHistories(world, fid(target), calendar)!.histories;
      const [was, now] = [world, after].map((histories) => {
        const index = existenceIndexOf(histories, calendar);
        return (id: string): boolean[] =>
          Array.from({ length: 31 }, (_, i) => insideAny(y(i * 50), existenceIntervals(index, fid(id)), calendar));
      }) as [(id: string) => boolean[], (id: string) => boolean[]];
      for (const id of RANKS) {
        if (id === target) continue;
        const faces = world.find((h) => h.featureId === fid(id))!.series.entries.every((e) => e.anchor.snapshot.features[0]!.kind === FEATURE_KIND.Leaf);
        const [a, b] = [was(id), now(id)];
        // どの年にも存在しなかった直轄領は、上位領域の削除でふつうの面になる（B349）。
        if (a.some(Boolean)) expect(b.filter((alive, i) => alive && !a[i])).toEqual([]);
        if (faces) expect(a.filter((alive, i) => alive && !b[i])).toEqual([]);
      }
      expect(neverExistingRecords(after, calendar)).toEqual([]);
      if (RANKS.some((id) => endedWithParentIntervals(existenceIndexOf(world, calendar), fid(id)).length > 0)) ended += 1;
      if (after.some((h) => world.some((w) => w.featureId === h.featureId && w.series.entries.at(-1)!.end === null && h.series.entries.at(-1)!.end !== null))) shortened += 1;
    }), { numRuns: 1500, seed: fcSeed(1500) });
    expect(ended).toBeGreaterThan(200);
    expect(shortened).toBeGreaterThan(20);
  });
});

describe('印のある記録の、断面と区間（性質）', () => {
  it('同じ中身の錨は、まとめてもどの地物の存在する年も、一緒に終わったままの年も変わらないものだけを、全部まとめる', () => {
    let [merged, kept] = [0, 0];
    fc.assert(fc.property(worldArb, fc.array(fc.integer({ min: 1, max: 29 }), { minLength: 1, maxLength: 4 }), (world, cuts) => {
      const after = world.map((h) => ({
        ...h, series: cuts.reduce((s, cut) => splitSeriesAt(s, h.featureId, y(cut * 50), calendar, 'userEdit'), h.series),
      }));
      const livesIn = (histories: readonly FeatureHistory[]): string => {
        const index = existenceIndexOf(histories, calendar);
        return JSON.stringify(RANKS.map((id) => [existenceIntervals(index, fid(id)), endedWithParentIntervals(index, fid(id))]));
      };
      const lives = (h: FeatureHistory, entries: readonly AnchorEntry[]): string =>
        livesIn(after.map((o) => (o === h ? { ...h, series: { entries } } : o)));
      const starts = (h: FeatureHistory): number[] => h.series.entries.map((e) => e.start.year);
      const expected = after.map((h) => {
        const was = lives(h, h.series.entries);
        let entries = h.series.entries;
        for (const entry of h.series.entries.slice(1)) {
          const i = entries.indexOf(entry);
          const prev = entries[i - 1]!;
          const [a, b] = [prev, entry].map((e) => JSON.stringify(e.anchor.snapshot.features));
          if (a !== b || (prev.end !== null && prev.end.year !== entry.start.year)) continue;
          const joined = [...entries.slice(0, i - 1), { ...prev, end: entry.end }, ...entries.slice(i + 1)];
          const now = lives(h, joined);
          if (was !== now) kept += 1;
          else {
            merged += 1;
            entries = joined;
          }
        }
        return entries.map((e) => e.start.year);
      });
      const absorbed = absorbRepeatedAnchorsAfterEdit([], after, calendar);
      expect(absorbed.map(starts)).toEqual(expected);
      expect(livesIn(absorbed)).toBe(livesIn(after));
      expect(collapseRecords(after, () => true, calendar).map(starts)).toEqual(expected);
    }), { numRuns: 400, seed: fcSeed(730) });
    expect(merged).toBeGreaterThan(200);
    expect(kept).toBeGreaterThan(50);
  });

  it('年を進めながら数えた答えと、断面・区間の索引・始まりが残る判定が合う', () => {
    let [ended, deep, revived] = [0, 0, 0];
    fc.assert(
      fc.property(worldArb, (histories) => {
        const index = existenceIndexOf(histories, calendar);
        walk(histories, (year, existing, gone) => {
          const slice = [...new Set(existingSliceAt(histories, y(year), calendar).features.map((f) => String(f.id)))].sort();
          const spans = RANKS.filter((id) => insideAny(y(year), existenceIntervals(index, fid(id)), calendar)).sort();
          expect(slice, `${String(year)} 年の断面`).toEqual(existing);
          expect(spans, `${String(year)} 年の区間`).toEqual(existing);
          if (gone.size > 0) ended += 1;
          if (gone.has('M') || gone.has('N')) deep += 1;
          if (gone.has('N') && existing.includes('D')) revived += 1;
        });
      }),
      { numRuns: 1500, seed: fcSeed(20261230) },
    );
    expect(Math.min(ended, deep, revived)).toBeGreaterThan(100);
  });

  it('印を付けて外すと、元の記録と全部一致する。州の記録は付けても変わらない。保存して開き直しても印が残る', () => {
    let marked = 0;
    fc.assert(
      fc.property(worldArb, fc.nat(2), (histories, k) => {
        const plain = histories.map((h) => ({ ...h, series: { entries: h.series.entries.map((e) => ({ ...e, end: e.end && endMarked(e.end, false) })) } }));
        const own = plain[k]!;
        const end = own.series.entries.at(-1)!.end;
        if (end === null) return;
        marked += 1;
        const on = setEndWithChildren(own.series, endTime(end), true, calendar);
        expect(on).not.toEqual(own.series);
        expect(setEndWithChildren(on, endTime(end), false, calendar)).toEqual(own.series);
        const project = { ...richValidProject(), histories: plain.map((h, i) => (i === k ? { ...h, series: on } : h)) };
        const read = parseManifest(JSON.parse(JSON.stringify(serialize(project))));
        if (!('manifest' in read)) throw new Error(JSON.stringify(read));
        expect(projectsEqual(manifestToProject(read.manifest), project)).toBe(true);
        expect(projectsEqual(project, { ...project, histories: plain })).toBe(false);
      }),
      { numRuns: 200, seed: fcSeed(20261231) },
    );
    expect(marked).toBeGreaterThan(50);
  });
});

describe('入れ替わった系列だけを見る判定（keepsRecordedPresence）と印', () => {
  const n = (marked: boolean): FeatureHistory => agg('N', { year: 1200, end: 1500, marked });
  it('印の付け外しと、終わったままの年に始まる歴史の錨が減る確定は偽', () => {
    const p = leaf('P', { year: 1200, parent: 'N' }, { year: 1600, parent: 'N' });
    const joined = leaf('P', { year: 1200, parent: 'N' });
    expect(keepsRecordedPresence([n(false), p], [n(true), p], calendar)).toBe(false);
    const marked = n(true);
    expect(keepsRecordedPresence([marked, p], [marked, joined], calendar)).toBe(false);
    expect(keepsRecordedPresence([marked, joined], [marked, p], calendar)).toBe(true);
    const plain = n(false);
    expect(keepsRecordedPresence([plain, p], [plain, joined], calendar)).toBe(true);
  });
});

// --- 錨の編集と印 -----------------------------------------------------------------------------

describe('歴史の錨の編集で、印は元の終わりの境にだけ残る', () => {
  const N = agg('N', { year: 1200, end: 1500, marked: true }, { year: 1700 });
  const text = (s: AnchorSeries): string => s.entries.map((e) =>
    `${String(e.start.year)}-${e.end === null ? '' : String(e.end.year)}${endsWithChildren(e.end) ? '印' : ''}`).join(' ');
  const done = (r: SeriesResult): string => (r.ok ? text(r.series) : r.reason.code);
  const [first, second] = N.series.entries.map((e) => e.anchor.id) as [AnchorEntry['anchor']['id'], AnchorEntry['anchor']['id']];
  const anchor = anchorOf('new', [aggregate('N')], []);

  it('割る・切る・途中に錨を足す', () => {
    expect(text(splitSeriesAt(N.series, fid('N'), y(1300), calendar, 'userEdit'))).toBe('1200-1300 1300-1500印 1700-');
    expect(text(applyPastEdit(N.series, y(1300), () => anchor, calendar, 'userEdit'))).toBe('1200-1300 1300-1500印 1700-');
    expect(text(applyPastEdit(N.series, y(1200), () => anchor, calendar, 'userEdit'))).toBe('1200-1500印 1700-');
    expect(text(applyPastEdit(N.series, y(1500), () => anchor, calendar, 'userEdit'))).toBe('1200-1500 1500- 1700-');
    expect(text(cutSeries(N.series, fid('N'), [{ start: y(1300), end: y(1400) }], calendar))).toBe('1200-1300 1400-1500印 1700-');
    expect(text(cutSeries(N.series, fid('N'), [{ start: y(1400), end: null }], calendar))).toBe('1200-1400');
  });

  it('終わりを動かす・外す、始まりを動かす、錨を消す', () => {
    expect(done(setEnd(N.series, first, y(1600), calendar))).toBe('1200-1600印 1700-');
    expect(done(setEnd(N.series, first, y(1700), calendar))).toBe('1200-1700 1700-');
    expect(done(setEnd(N.series, first, null, calendar))).toBe('1200- 1700-');
    expect(done(changeStart(N.series, second, y(1600), calendar))).toBe('1200-1500印 1600-');
    expect(done(changeStart(N.series, second, y(1500), calendar))).toBe('1200-1500 1500-');
    expect(done(changeStart(N.series, second, y(1400), calendar))).toBe('1200-1400 1400-');
    expect(done(deleteAnchor(N.series, second, calendar))).toBe('1200-1500印');
    const split = splitSeriesAt(N.series, fid('N'), y(1300), calendar, 'userEdit');
    expect(done(deleteAnchor(split, split.entries[1]!.anchor.id, calendar))).toBe('1200-1500印 1700-');
  });

  it('［○年で終了する］と終了年の欄は、どの錨から押しても同じに印を引き継ぐ', () => {
    const split = splitSeriesAt(N.series, fid('N'), y(1300), calendar, 'userEdit');
    const second1300 = split.entries[1]!.anchor.id;
    expect(done(setEndKeepingReturn([N], N.series, fid('N'), first, y(1300), calendar))).toBe('1200-1300印 1700-');
    expect(done(endHereAt([{ ...N, series: split }], split, fid('N'), second1300, y(1300), calendar))).toBe('1200-1300印 1700-');
    expect(done(setEndKeepingReturn([N], N.series, fid('N'), first, null, calendar))).toBe('1200- 1700-');
  });

  it('同じ中身の錨をまとめても印は残る。まとめると州の存在する年が変わる錨は、まとめない', () => {
    const before = agg('N', { year: 1200, parent: 'L' }, { year: 1300, end: 1500, marked: true });
    const after = agg('N', { year: 1200 }, { year: 1300, end: 1500, marked: true });
    expect(text(absorbRepeatedAnchorsAfterEdit([before], [after], calendar)[0]!.series)).toBe('1200-1500印');
    const p = (parent: string): FeatureHistory => leaf('P', { year: 1200, parent: 'N' }, { year: 1600, parent });
    const kept = absorbRepeatedAnchorsAfterEdit([N, p('M')], [N, p('N')], calendar);
    expect(at(kept, 1600)).toBe('P');
  });

  it('国の錨をまとめると、国に付いた印が効かなくなって下位領域が現れるなら、まとめない', () => {
    const world = (n: Spec): FeatureHistory[] => [
      agg('U', { year: 1000, end: 1200, marked: true }),
      agg('N', n, { year: 1300, end: 1600, marked: true, parent: 'U' }),
      agg('P', { year: 1000, parent: 'N' }, { year: 1400, parent: 'N' }),
      leaf('X', { year: 1000, end: 1100, parent: 'P' }, { year: 1700, parent: 'P' }),
    ];
    const [before, after] = [world({ year: 1000 }), world({ year: 1000, parent: 'U' })];
    const edited = before.map((h, i) => (h.featureId === fid('N') ? after[i]! : h));
    expect(at(edited, 1700)).toBe('X');
    expect(at(absorbRepeatedAnchorsAfterEdit(before, edited, calendar), 1700)).toBe('X');
  });

  it.each(['P', 'X'] as const)('ほかの地物と一緒に載っている記録（系列の持ち主は %s）を自分の系列へ移しても、国より先に戻る州と直轄領は戻る', (owner) => {
    const shapes = (width: number, own: Feature, vertices: Parameters<typeof anchorOf>[2]): Parameters<typeof anchorOf> => {
      const x = leafTile('X', 40, 0, width, 10);
      return [`${owner}-${String(width)}`, [own, x.feature], [...vertices, ...x.vertices]];
    };
    for (const tile of [leafTile('P', 0, 0, 10, 10, 'N'), domainTile('P', 'N')]) {
      const mixed: FeatureHistory = { featureId: fid(owner), series: { entries: [
        { anchor: anchorOf(...shapes(4, tile.feature, tile.vertices)), start: y(1000), end: null, secondary: false },
        { anchor: anchorOf(...shapes(4.5, tile.feature, tile.vertices)), start: y(1600), end: null, secondary: false },
      ] } };
      const histories = [agg('N', { year: 1000, end: 1500, marked: true }, { year: 1700 }), mixed];
      const lifted = liftRecordsToOwnSeries(histories, calendar).histories;
      expect(lifted.map((h) => h.featureId).sort()).toEqual([fid('N'), fid('P'), fid('X')]);
      expect([1550, 1600, 1699].map((t) => at(lifted, t))).toEqual(['X', 'P X', 'P X']);
      expect([1550, 1600, 1699].map((t) => at(histories, t))).toEqual(['X', 'P X', 'P X']);
    }
  });

  it('印は、地物が居なくなる終わりにだけ付く（途切れずに続く境・終わりの無い年には付かない）', () => {
    const split = splitSeriesAt(N.series, fid('N'), y(1300), calendar, 'userEdit');
    expect(setEndWithChildren(split, y(1300), true, calendar)).toBe(split);
    expect(setEndWithChildren(split, y(1250), true, calendar)).toBe(split);
    expect(setEndWithChildren(split, y(1500), true, calendar)).toBe(split);
  });

  it('終わりの年を、歴史の錨の年や検査の年に使っても、印は付いて来ない', () => {
    expect(distinctAnchorTimes([N], calendar)).toEqual([y(1200), y(1500), y(1700)]);
    const { end } = N.series.entries[0]!;
    // @ts-expect-error 終わりの値は、印を持てない時刻へそのまま渡せない（endTime で時刻だけを取り出す）。
    const start: TimePoint = end!;
    expect(start).not.toEqual(y(1500));
    expect(endTime(end)).toEqual(y(1500));
  });

  it('国の歴史の錨に載っている別の国は、同じ年に終わっても解散で、その州は残る', () => {
    const own = agg('N', { year: 1200, end: 1500, marked: true });
    const both: FeatureHistory = { ...own, series: { entries: own.series.entries.map((e) =>
      ({ ...e, anchor: anchorOf('both', [aggregate('N'), aggregate('G')], []) })) } };
    const histories = [both, leaf('P', { year: 1200, parent: 'N' }), leaf('Q', { year: 1200, parent: 'G' })];
    expect([1499, 1500].map((t) => at(histories, t))).toEqual(['G N P<N Q<G', 'Q']);
  });

  it('持ち主でない地物の記録を自分の系列へ写すときは、印を写さない', () => {
    const own = agg('N', { year: 1200, end: 1500, marked: true });
    const both: FeatureHistory = { ...own, series: { entries: own.series.entries.map((e) =>
      ({ ...e, anchor: anchorOf('both', [aggregate('N'), aggregate('G', 'N')], []) })) } };
    const out = materializeOwnSeries([both], [fid('G')], calendar).histories;
    expect(out.map((h) => `${h.featureId} ${text(h.series)}`)).toEqual(['N 1200-1500印', 'G 1200-1500']);
  });

  it('次の歴史の錨へ続く境に印が書いてある記録は、錨を足すときに印を外す', () => {
    const [a, b] = N.series.entries as [AnchorEntry, AnchorEntry];
    const touching = { entries: [{ ...a, end: endMarked(y(1700), true) }, b] };
    expect(text(applyPastEdit(touching, y(1800), () => anchor, calendar, 'userEdit'))).toBe('1200-1700 1700- 1800-');
  });

  it('長い系列の早道も、並べ直した答えと同じ（印のある終わりちょうどに錨を足す・途中に足す）', () => {
    const entries = Array.from({ length: 200 }, (_, i): AnchorEntry => ({
      anchor: anchorOf(`x${String(i)}`, [aggregate('N')], []), start: y(i * 100), end: endMarked(y(i * 100 + 50), true), secondary: false,
    }));
    for (const year of [5020, 5050, 5070, 5100]) {
      const out = applyPastEdit({ entries: [...entries] }, y(year), () => anchor, calendar, 'userEdit');
      expect(validateSeries(out, calendar).ok).toBe(true);
      expect(normalizeSeries(out.entries, calendar).entries).toEqual(out.entries);
      expect(out.entries.filter((e) => endsWithChildren(e.end)).length).toBe(year === 5050 ? 199 : 200);
    }
  });
});

it('終わったままの区間は、自分の記録が次に始まる年まで', () => {
  const index = existenceIndexOf([
    agg('L', { year: 1000, end: 1500, marked: true }), agg('N', { year: 1000, end: 1700, parent: 'L' }, { year: 1800 }),
  ], calendar);
  const years = (t: TimePoint | null): number | null => t && normalize(t, calendar);
  expect(endedWithParentIntervals(index, fid('N')).map((iv) => [years(iv.start), years(iv.end)]))
    .toEqual([[normalize(y(1500), calendar), normalize(y(1800), calendar)]]);
});
