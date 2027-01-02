// 色が効く期間の隣（`color-period-neighbors.ts`）は、記録の区間の重なりから出す。年ごとの断面から作る隣り合いのグラフ
// （`coloring/adjacency-from-features.ts`。自動配色が確定した年に使うもの）と同じ答えになることを、乱数で作った記録で
// 突き合わせる（教訓 §5.44: 隣り合いの決まりの写しを、検査で 1 つに結ぶ）。
//
//   npx vitest run src/domain/editing/color-period-neighbors.test.ts

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import * as intervalOps from '../affiliation/series-intervals';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt, setEndWithChildren } from '../anchor-series';
import { colorInfoEqual, createBasicAttributes, createColorInfo } from '../attributes';
import { buildAdjacencyFromLeaves } from '../coloring/adjacency-from-features';
import { buildCountryAdjacency } from '../coloring/country-adjacency';
import { hasHistoricalCountryRecords } from './country-color-period-neighbors';
import { createAggregateFeature, createLeafFeature, withParentId, type AggregateFeature, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { compare, duration } from '../time/normalized';
import { timePointYear, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore } from '../vertex';

import { colorPeriodNeighbors } from './color-period-neighbors';
import { colorWriteSpans } from './recolor-at-time';

const calendar = getCalendar('gregorian');
const year = timePointYear;
const fid = asFeatureId;

function leaf(id: string, ring: readonly string[], fill: string, options: { parent?: string; directDomain?: boolean } = {}): Feature {
  return createLeafFeature(
    fid(id),
    createBasicAttributes(id, 0, 0),
    createColorInfo(true, fill, fill, '#0d0d0d'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), ring.map((v) => asVertexId(v)))]),
    {
      ...(options.parent === undefined ? {} : { parentId: fid(options.parent) }),
      ...(options.directDomain === true ? { directDomain: true } : {}),
    },
  );
}
const aggregate = (id: string): AggregateFeature =>
  createAggregateFeature(fid(id), createBasicAttributes(id, 0, 0), createColorInfo(false, '#000000', '#000000', '#0d0d0d'));

type Span = readonly [start: number, end: number | null, feature: Feature];
function hist(...spans: readonly Span[]): FeatureHistory {
  const id = spans[0]![2].id;
  return {
    featureId: id,
    series: {
      entries: spans.map(([start, end, feature]) => {
        const ring = feature.kind === 'leaf' ? feature.shape.rings.flatMap((r) => r.vertexIds) : [];
        return createAnchorEntry(
          createAnchor(
            asAnchorId(`${id}@${String(start)}`),
            createAnchorSnapshot([feature], createVertexStore(ring.map((v, i) => createVertex(v, { lon: i, lat: 0 })))),
          ),
          year(start),
          end === null ? null : year(end),
        );
      }),
    },
  };
}

/** 隣を「隣の id:色:日数（終わりが無ければ ∞）」の並びにする。 */
const summary = (histories: readonly FeatureHistory[], id: string, at: number, options = {}): readonly string[] =>
  (colorPeriodNeighbors(histories, [fid(id)], year(at), calendar, options).get(fid(id)) ?? [])
    .map((n) => `${n.neighbor}:${n.fill}:${n.forever ? '∞' : String(n.days)}${n.planned ? ':planned' : ''}`)
    .sort();
const days = (from: number, to: number): string => String(Math.round((Date.UTC(to, 0, 1) - Date.UTC(from, 0, 1)) / 86_400_000));

const X = ['a', 'b', 'c', 'd'];
const EAST = ['b', 'e', 'f', 'c'];
const APART = ['p', 'q', 'r', 's'];

describe('colorPeriodNeighbors — 色が効く期間の隣', () => {
  it('色を書く年から、その歴史の錨の終わりまでに重なる隣の記録を、隣り合う長さと一緒に返す', () => {
    const histories = [
      hist([1000, 1500, leaf('X', X, '#111111')], [1500, null, leaf('X', X, '#222222')]),
      hist([900, 1100, leaf('N', EAST, '#aaaaaa')], [1100, 1300, leaf('N', EAST, '#bbbbbb')]),
      hist([1400, null, leaf('M', EAST, '#cccccc')]),
      hist([1600, null, leaf('L', EAST, '#dddddd')]),
      hist([1000, null, leaf('Z', APART, '#eeeeee')]),
    ];
    // 1050 年から設定する色は 1500 年まで有効である。1500 年からの歴史の錨は独自の色を持つので、L は
    // 数えない。
    expect(summary(histories, 'X', 1050)).toEqual([
      `M:#cccccc:${days(1400, 1500)}`,
      `N:#aaaaaa:${days(1050, 1100)}`,
      `N:#bbbbbb:${days(1100, 1300)}`,
    ]);
    // 最後の歴史の錨に書く色は、終わりの無い期間で効く。
    expect(summary(histories, 'X', 1500)).toEqual(['L:#dddddd:∞', 'M:#cccccc:∞']);
  });

  it('その年に記録の無い地物は入らない。隣の無い地物は空の並び', () => {
    const histories = [hist([1000, null, leaf('X', X, '#111111')]), hist([1000, null, leaf('Z', APART, '#eeeeee')])];
    const found = colorPeriodNeighbors(histories, [fid('X'), fid('Z'), fid('none')], year(900), calendar);
    expect([...found.keys()]).toEqual([]);
    const present = colorPeriodNeighbors(histories, [fid('X'), fid('none')], year(1200), calendar);
    expect([...present]).toEqual([[fid('X'), []]]);
  });

  it('until のある地物は、その年より前だけを見る', () => {
    const histories = [
      hist([900, null, leaf('X', X, '#111111')]),
      hist([930, 960, leaf('N', EAST, '#aaaaaa')]),
      hist([1100, null, leaf('M', EAST, '#cccccc')]),
    ];
    expect(summary(histories, 'X', 900)).toEqual(['M:#cccccc:∞', `N:#aaaaaa:${days(930, 960)}`]);
    expect(summary(histories, 'X', 900, { until: new Map([[fid('X'), year(1000)]]) })).toEqual([`N:#aaaaaa:${days(930, 960)}`]);
    expect(summary(histories, 'X', 900, { until: new Map([[fid('X'), year(940)]]) })).toEqual([`N:#aaaaaa:${days(930, 940)}`]);
    expect(summary(histories, 'X', 900, { until: new Map([[fid('X'), year(900)]]) })).toEqual([]);
  });

  it('intoLaterAnchors の地物は、同じ色のより新しい年の歴史の錨の期間も見る。違う色の歴史の錨の期間は見ない', () => {
    const histories = [
      hist([200, 500, leaf('X', APART, '#111111')], [500, 800, leaf('X', X, '#111111')], [800, null, leaf('X', X, '#999999')]),
      hist([0, null, leaf('N', EAST, '#aaaaaa')]),
    ];
    expect(summary(histories, 'X', 200)).toEqual([]);
    expect(summary(histories, 'X', 200, { intoLaterAnchors: new Set([fid('X')]) })).toEqual([`N:#aaaaaa:${days(500, 800)}`]);
  });

  it('同じ塗り直しが色を書く隣の記録には planned が付く', () => {
    const histories = [hist([0, null, leaf('X', X, '#111111')]), hist([0, null, leaf('N', EAST, '#aaaaaa')])];
    const both = colorPeriodNeighbors(histories, [fid('X'), fid('N')], year(100), calendar);
    expect(both.get(fid('X'))?.map((n) => n.planned)).toEqual([true]);
    expect(both.get(fid('N'))?.map((n) => n.planned)).toEqual([true]);
    expect(summary(histories, 'X', 100)).toEqual(['N:#aaaaaa:∞']);
  });

  it('上位領域が違う面は、どちらの上位領域も存在しない期間だけ隣り合う。同じ上位領域なら全部の期間', () => {
    const histories = [
      hist([0, null, leaf('X', X, '#111111', { parent: 'P' })]),
      hist([0, null, leaf('N', EAST, '#aaaaaa', { parent: 'Q' })]),
      hist([0, null, leaf('S', EAST, '#bbbbbb', { parent: 'P' })]),
      // P は 300〜600 年だけ、Q は 500 年から存在する（下位領域の記録が指している年のうち、自分の記録がある年）。
      hist([300, 600, aggregate('P')]),
      hist([500, null, aggregate('Q')]),
    ];
    expect(summary(histories, 'X', 100)).toEqual([`N:#aaaaaa:${days(100, 300)}`, 'Q:#000000:∞', 'S:#bbbbbb:∞']);
  });

  it('直轄領は、上位領域が始まった年から隣り合い、上位領域が終わった後も最上位の地物として隣り合う', () => {
    const histories = [
      hist([0, null, leaf('X', X, '#111111', { parent: 'P' })]),
      hist([0, null, leaf('D', EAST, '#aaaaaa', { parent: 'P', directDomain: true })]),
      hist([300, 600, aggregate('P')]),
    ];
    // P がまだ始まっていない 100〜300 年には、D は存在しない。
    const until = (y: number) => summary(histories, 'X', 100, { until: new Map([[fid('X'), year(y)]]) });
    expect(until(300)).toEqual([]);
    expect(until(301)).toEqual([`P:#000000:${days(300, 301)}`]);
    expect(summary(histories, 'X', 100)).toEqual(['D:#aaaaaa:∞', `P:#000000:${days(300, 600)}`]);
  });
  it('上位領域ごと終わったままの州は、戻る年の歴史の錨までは隣に数えない', () => {
    const n = hist([1000, 1500, aggregate('N')]);
    const histories = [
      { ...n, series: setEndWithChildren(n.series, year(1500), true, calendar) },
      hist([1000, null, leaf('P', EAST, '#bbbbbb', { parent: 'N' })], [1700, null, leaf('P', EAST, '#bbbbbb', { parent: 'N' })]),
      hist([1000, null, leaf('X', X, '#aaaaaa')]),
    ];
    const until = (y: number) => summary(histories, 'X', 1000, { until: new Map([[fid('X'), year(y)]]) });
    expect(until(1700)).toEqual([`N:#000000:${days(1000, 1500)}`]);
    expect(until(1800)).toEqual([`N:#000000:${days(1000, 1500)}`, `P:#bbbbbb:${days(1700, 1800)}`]);
  });

  it('国の記録が無くても、1 枚の面のままの上位領域と一緒に終わった面は隣に数えない', () => {
    const n = hist([1000, 1500, leaf('N', APART, '#000000')]);
    const histories = [
      { ...n, series: setEndWithChildren(n.series, year(1500), true, calendar) },
      hist([1000, null, leaf('P', EAST, '#bbbbbb', { parent: 'N' })]),
      hist([1000, null, leaf('S', X, '#aaaaaa', { parent: 'N' })], [1700, null, leaf('S', X, '#aaaaaa', { parent: 'N' })]),
    ];
    expect(summary(histories, 'S', 1000)).toEqual([`P:#bbbbbb:${days(1000, 1500)}`]);
    expect(summary(histories, 'S', 1700)).toEqual([]);
  });

  it('国の祖先の向きが月日に逆転しても、その日の国の色と隣接の長さが一致する。同じ国の土地は重複して数えない', () => {
    const switchAt = timePointYearMonthDay(1300, 6, 1);
    const changedAt = (history: FeatureHistory): FeatureHistory => ({
      ...history, series: { entries: history.series.entries.map((e, i) => i === 1 ? { ...e, start: switchAt } : e) },
    });
    const histories = [
      changedAt(hist([1000, null, aggregate('P')], [1300, null, withParentId(aggregate('P'), fid('S'))])),
      changedAt(hist([1000, null, withParentId(aggregate('S'), fid('P'))], [1300, null, aggregate('S')])),
      hist([1000, null, leaf('W', APART, '#111111', { parent: 'P' })]),
      hist([1000, null, leaf('L', EAST, '#111111', { parent: 'S' })]),
      hist([1000, null, leaf('K', EAST, '#222222', { parent: 'S' })]),
      hist([1000, null, leaf('N', X, '#aaaaaa')]),
    ];
    const result = colorPeriodNeighbors(histories, [fid('N'), fid('P')], year(1000), calendar);
    expect(result.get(fid('N'))?.map(({ neighbor, days, forever, planned }) => ({ neighbor, days, forever, planned })))
      .toEqual(expect.arrayContaining([
        { neighbor: fid('P'), days: duration(year(1000), switchAt, calendar), forever: false, planned: true },
        { neighbor: fid('S'), days: 0, forever: true, planned: false },
      ]));
    expect(result.get(fid('N'))).toHaveLength(2);
    expect(result.get(fid('P'))).toEqual([
      { neighbor: fid('N'), fill: '#aaaaaa', days: duration(year(1000), switchAt, calendar), forever: false, planned: true },
    ]);
  });

  it('B1285: 連合の中の国どうしは、どちらも同じ連合に所属している期間だけ隣り合う', () => {
    const histories = [
      hist([1000, null, aggregate('U')]),
      hist([1000, null, withParentId(aggregate('N1'), fid('U'))]),
      // N2 は 1300 年に連合を抜け、1600 年に連合 W の中の国として戻る。W は 1700 年に U へ加わる。
      hist([1000, null, withParentId(aggregate('N2'), fid('U'))], [1300, null, aggregate('N2')],
        [1600, null, withParentId(aggregate('N2'), fid('W'))]),
      hist([1600, null, aggregate('W')], [1700, null, withParentId(aggregate('W'), fid('U'))]),
      hist([1000, null, leaf('A', X, '#111111', { parent: 'N1' })]),
      hist([1000, null, leaf('B', EAST, '#222222', { parent: 'N2' })]),
    ];
    expect(summary(histories, 'N1', 1000)).toEqual([`N2:#000000:${days(1000, 1300)}`, 'W:#000000:∞']);
    expect(summary(histories, 'U', 1000)).toEqual([`N2:#000000:${days(1300, 1600)}`, `W:#000000:${days(1600, 1700)}`]);
    expect(summary(histories, 'W', 1600)).toEqual([`U:#000000:${days(1600, 1700)}`]);
    expect(summary(histories, 'W', 1700)).toEqual(['N1:#000000:∞']);
    expect(summary(histories, 'A', 1000)).toEqual([]);
  });

});

describe('colorWriteSpans — 色の書き込みが届く記録', () => {
  it('その年の歴史の錨（その年から）と、intoLaterAnchors なら同じ色のより新しい年の歴史の錨', () => {
    const histories = [
      hist([200, 500, leaf('X', X, '#111111')], [500, 800, leaf('X', X, '#111111')], [800, null, leaf('X', X, '#999999')]),
    ];
    const read = (into: boolean) =>
      (colorWriteSpans(histories, [fid('X')], year(300), calendar, into ? new Set([fid('X')]) : undefined).get(fid('X')) ?? [])
        .map((s) => [s.interval.start.year, s.interval.end?.year ?? null, s.feature.color.fillColor]);
    expect(read(false)).toEqual([[300, 500, '#111111']]);
    expect(read(true)).toEqual([[300, 500, '#111111'], [500, 800, '#111111']]);
  });
});

// --- 年ごとの断面のグラフとの突き合わせ ------------------------------------------

const LEAVES = ['F0', 'F1', 'F2', 'F3'] as const;
const PARENTS = ['P0', 'P1', 'P2'] as const;
const VERTICES = ['v0', 'v1', 'v2', 'v3', 'v4'] as const;
const FILLS = ['#aa0000', '#00aa00'] as const;
const HORIZON = 16;

interface EntryPlan {
  readonly start: number;
  readonly length: number;
  readonly ended: boolean;
  readonly ring: readonly string[];
  /**
   * 末端地物では 0 = 所属なし、1・2 = P0・P1、3 = F0（末端地物を上位領域として指す記録）。集約地物では 1〜3 = P0〜P2
   * （互いを指す循環もできる）。
   */
  readonly parent: number;
  readonly directDomain: boolean;
  readonly fill: number;
  /** 終わりで下位領域ごと終わるか。 */
  readonly withChildren: boolean;
}
const entryArb: fc.Arbitrary<EntryPlan> = fc.record({
  start: fc.integer({ min: 0, max: 8 }),
  length: fc.integer({ min: 1, max: 4 }),
  ended: fc.boolean(),
  ring: fc.subarray([...VERTICES], { minLength: 1, maxLength: 3 }),
  parent: fc.integer({ min: 0, max: 3 }),
  directDomain: fc.boolean(),
  fill: fc.integer({ min: 0, max: 1 }),
  withChildren: fc.boolean(),
});
const worldArb = fc.record({
  leaves: fc.array(fc.array(entryArb, { maxLength: 3 }), { minLength: LEAVES.length, maxLength: LEAVES.length }),
  parents: fc.array(fc.array(entryArb, { maxLength: 2 }), { minLength: PARENTS.length, maxLength: PARENTS.length }),
});

/** 開始年が重ならないように並べた履歴（終了年は、次の歴史の錨の開始年までに切る）。 */
function historyOf(plans: readonly EntryPlan[], make: (plan: EntryPlan) => Feature): FeatureHistory | undefined {
  const byStart = new Map<number, EntryPlan>();
  for (const plan of plans) if (!byStart.has(plan.start)) byStart.set(plan.start, plan);
  const sorted = [...byStart.values()].sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return undefined;
  return hist(...sorted.map((plan, i): Span => {
    const next = sorted[i + 1]?.start;
    const end = plan.ended ? Math.min(plan.start + plan.length, next ?? Infinity) : null;
    return [plan.start, end, make(plan)];
  }));
}

function worldOf(plans: { readonly leaves: readonly (readonly EntryPlan[])[]; readonly parents: readonly (readonly EntryPlan[])[] }): FeatureHistory[] {
  const parentOf = (plan: EntryPlan, self: string): string | undefined => {
    const parent = [undefined, 'P0', 'P1', 'F0'][plan.parent];
    return parent === self ? undefined : parent;
  };
  // 記録の終わりに、計画のとおり下位領域ごと終わる印を付ける。
  const marked = (made: FeatureHistory | undefined, own: readonly EntryPlan[]): FeatureHistory | undefined => made && {
    ...made,
    series: own.filter((plan) => plan.withChildren).reduce(
      (now, plan) => now.entries.some((e) => e.end !== null && e.end.year === plan.start + plan.length)
        ? setEndWithChildren(now, year(plan.start + plan.length), true, calendar) : now, made.series),
  };
  const histories: (FeatureHistory | undefined)[] = [
    ...LEAVES.map((id, i) => marked(historyOf(plans.leaves[i]!, (plan) => {
      const parent = parentOf(plan, id);
      return leaf(id, plan.ring, FILLS[plan.fill]!, {
        ...(parent === undefined ? {} : { parent }),
        directDomain: plan.directDomain && parent !== undefined,
      });
    }), plans.leaves[i]!)),
    ...PARENTS.map((id, i) => marked(historyOf(plans.parents[i]!, (plan) => {
      const parent = [undefined, ...PARENTS][plan.parent];
      return parent === undefined || parent === id ? aggregate(id) : withParentId(aggregate(id), fid(parent));
    }), plans.parents[i]!)),
  ];
  return histories.filter((h): h is FeatureHistory => h !== undefined);
}

/** `at` に効いている `id` の自分の歴史の錨の記録。 */
function recordAt(histories: readonly FeatureHistory[], id: FeatureId, at: TimePoint) {
  const series = histories.find((h) => h.featureId === id)?.series;
  if (series === undefined) return undefined;
  const r = resolveAt(series, at, calendar);
  if (r.kind !== 'present') return undefined;
  const feature = r.entry.anchor.snapshot.features.find((f) => f.id === id);
  return feature === undefined ? undefined : { entry: r.entry, feature };
}

/**
 * 地物ごとの、`at` から HORIZON までの年ごとの隣り合う地物（「年:隣の id:色」）。対象期間の終わりを 1
 * 年ずつ延ばし、隣り合う日数が増えた年に隣り合うと判定する。
 */
function neighborsByYear(
  histories: readonly FeatureHistory[],
  ids: readonly FeatureId[],
  at: number,
  intoLaterAnchors: ReadonlySet<FeatureId> | undefined,
): ReadonlyMap<FeatureId, ReadonlySet<string>> {
  const out = new Map(ids.map((id) => [id, new Set<string>()] as const));
  let before = new Map<string, number>();
  for (let y = at; y < HORIZON; y += 1) {
    const until = new Map(ids.map((id) => [id, year(y + 1)] as const));
    const total = new Map<string, number>();
    for (const [id, neighbors] of colorPeriodNeighbors(histories, ids, year(at), calendar, { intoLaterAnchors, until })) {
      for (const n of neighbors) {
        const key = `${id}:${n.neighbor}:${n.fill}`;
        total.set(key, (total.get(key) ?? 0) + n.days);
      }
      for (const n of neighbors) {
        const key = `${id}:${n.neighbor}:${n.fill}`;
        if (total.get(key)! > (before.get(key) ?? 0)) out.get(id)!.add(`${String(y)}:${n.neighbor}:${n.fill}`);
      }
    }
    before = total;
  }
  return out;
}

describe('色が効く期間の隣は、年ごとの断面から作るグラフの隣と同じ（性質）', () => {
  it('どの地物・どの年から書いても、期間の年ごとの隣が一致する', () => {
    fc.assert(
      fc.property(worldArb, fc.integer({ min: 0, max: 12 }), fc.boolean(), (plans, at, intoLater) => {
        const histories = worldOf(plans);
        const ids = [...LEAVES, ...PARENTS].map(fid);
        const into = intoLater ? new Set(ids) : undefined;
        const found = colorPeriodNeighbors(histories, ids, year(at), calendar, { intoLaterAnchors: into });
        const byYear = neighborsByYear(histories, ids, at, into);
        for (const id of ids) {
          const first = recordAt(histories, id, year(at));
          const actual = byYear.get(id)!;
          const expected = new Set<string>();
          const initiallyPresent = existingSliceAt(histories, year(at), calendar).features.some((f) => f.id === id);
          if (first !== undefined && initiallyPresent) {
            for (let y = at; y < HORIZON; y += 1) {
              const now = recordAt(histories, id, year(y));
              if (now === undefined) continue;
              // 色を書き込む記録: その年の歴史の錨と、intoLater なら同じ色の、より新しい年に始まる
              // 歴史の錨。
              const written =
                now.entry === first.entry ||
                (intoLater && compare(now.entry.start, year(at), calendar) > 0 &&
                  colorInfoEqual(now.feature.color, first.feature.color) &&
                  existingSliceAt(histories, now.entry.start, calendar).features.some((f) => f.id === id));
              if (!written) continue;
              const features = existingSliceAt(histories, year(y), calendar).features;
              const graph = hasHistoricalCountryRecords(histories) ? buildCountryAdjacency(features) : buildAdjacencyFromLeaves(features);
              for (const neighbor of graph.neighbors.get(id) ?? []) {
                const fill = features.find((f) => f.id === neighbor)!.color.fillColor;
                expected.add(`${String(y)}:${neighbor}:${fill}`);
              }
            }
          }
          expect([...actual].sort()).toEqual([...expected].sort());
          // 終わりの無い隣は、どの記録も動かなくなった最後の年の隣と同じ。
          const last = `${String(HORIZON - 1)}:`;
          expect(new Set((found.get(id) ?? []).filter((n) => n.forever).map((n) => `${last}${n.neighbor}:${n.fill}`)))
            .toEqual(new Set([...expected].filter((key) => key.startsWith(last))));
          expect(found.has(id)).toBe(first !== undefined && initiallyPresent);
        }
      }),
      { numRuns: 400 },
    );
  });
});

// B587: 改名の歴史の錨が多い州でも、親を歴史の錨の数だけ参照し直す 2 乗の処理に戻らない。
// 時間ではなく区間の交差を数える。色の歴史の錨そのものはまとめない。
it.each([[true, false], [false, false], [true, true]])('B587: 4国×20州×100錨、同じ土地・所属なら根と引用の区間の計算を増やさない（同じ形の物=%s、4国が連合の中=%s）', (sameShape, inUnion) => {
  const make = (anchorCount: number): FeatureHistory[] => {
    const out: FeatureHistory[] = inUnion ? [hist([1000, null, aggregate('U')])] : [];
    for (let country = 0; country < 4; country += 1) {
      const parent = 'P'+String(country);
      out.push(hist([1000, null, inUnion ? withParentId(aggregate(parent), fid('U')) : aggregate(parent)]));
      for (let i = 0; i < 20; i += 1) {
        const id = parent+'-L'+String(i);
        const shared = i === 0 ? 'cross'+String(country-1) : i === 1 ? 'cross'+String(country) : id+'-a';
        const f = leaf(id, [shared, id+'-b', id+'-c'], '#aaaaaa', { parent });
        out.push(hist(...Array.from({ length: anchorCount }, (_, k): Span => {
          const material = sameShape ? f : leaf(id, [shared, id+'-b', id+'-c'], '#aaaaaa', { parent });
          return [1000+k, null, { ...material, attributes: { ...material.attributes, name: id+'-'+String(k) } }];
        })));
      }
    }
    return out;
  };
  const ids = Array.from({ length: 4 }, (_, i) => fid('P'+String(i)));
  const runs = [10, 100].map((n) => {
    const histories = make(n);
    const spy = vi.spyOn(intervalOps, 'intersectIntervals');
    try {
      const result = colorPeriodNeighbors(histories, ids, year(1000), calendar);
      expect([...result].map(([id, rows]) => [id, rows.map((r) => [r.neighbor, r.forever])]))
        .toEqual([
          [ids[0], [[ids[1], true]]],
          [ids[1], [[ids[0], true], [ids[2], true]]],
          [ids[2], [[ids[1], true], [ids[3], true]]],
          [ids[3], [[ids[2], true]]],
        ]);
      return spy.mock.calls.length;
    } finally { spy.mockRestore(); }
  });
  console.info("区間交差の回数（錨10本・100本）", runs);
  expect(runs[0]).toBeGreaterThan(0);
  expect(runs[1]).toBeLessThanOrEqual(runs[0]! * 2);
  expect(runs[1]).toBeLessThan(1500);
});
