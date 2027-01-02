// B58 の揃える関数（記録の置き場を自分の系列だけにする）の検査。
//
// 固定すること（B58-1）:
//   1. 実データの形（集約地物 1 件の錨に下位領域 3 件。錨 1 本と 2 本）を揃えると、下位領域ごとに
//      自分の系列ができ、集約地物の錨は自分だけになる。系列の並び（写し元の直後）も保つ。
//      畳む範囲（決めごと c）: 下位領域の側の写しは畳む。上位領域の側は、自分は変わらず下位領域だけが
//      変わった錨を畳み、何も変わっていない錨（「この年に歴史の錨を作成」だけで作ったもの）は残す。
//   3. B238 の形（自分の系列が 100〜150 年と 200 年から、上位領域の錨が 150〜200 年に載せている）が
//      1 本にまとまる。
//   4. 同じ年に食い違う記録があると、自分の系列が正になり、捨てた件数が 1 になる。
//   5. 揃えたものをもう一度揃えても何も変わらない（同じ参照を返す）。
//   B240. 覆っている年は、自分の系列のうち持ち主が載っている錨だけで数える。
// 2（見え方が変わらない性質）は `own-series.property.test.ts`、6（検出と修復）は
// `persistence/repair-own-series.test.ts`。

import { describe, expect, it } from 'vitest';

import { resolveAt, withEntrySecondary } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { createCoordinate } from '../coordinate';
import { withAttributes, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';

import { guestIdsOf, liftRecordsToOwnSeries, mergeRecordsIntoOwnSeries } from './own-series';

const CAL = getCalendar('gregorian');

function renamed(feature: Feature, name: string): Feature {
  return withAttributes(feature, createBasicAttributes(name, 0, 1));
}

function entry(
  id: string,
  year: number,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  end: number | null = null,
): FeatureHistory['series']['entries'][number] {
  return {
    anchor: anchorOf(id, features, vertices),
    start: timePointYear(year),
    end: end === null ? null : timePointYear(end),
    secondary: false,
  };
}

function historyOf(histories: readonly FeatureHistory[], id: string): FeatureHistory {
  const found = histories.filter((h) => h.featureId === fid(id));
  expect(found).toHaveLength(1);
  return found[0]!;
}

function startsOf(history: FeatureHistory): number[] {
  return history.series.entries.map((e) => e.start.year);
}

/** その年に `id` が載っている錨の、その地物（全部の系列から引く）。 */
function recordAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  for (const h of histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

/**
 * 実データの形: 集約地物 agg の錨に下位領域 a・b・c が書かれている。前後に自分の系列を持つ X・Z。
 * `second` が 'rename' なら 1200 年の錨で a の名前だけが変わる。'same' なら 1200 年の錨は何も変わらない。
 */
function realShape(second: 'none' | 'rename' | 'same'): readonly FeatureHistory[] {
  const a = leafTile('a', 0, 0, 10, 10, 'agg');
  const b = leafTile('b', 10, 0, 10, 10, 'agg');
  const c = leafTile('c', 20, 0, 10, 10, 'agg');
  const agg = aggregate('agg');
  const x = leafTile('X', 100, 0, 10, 10);
  const z = leafTile('Z', 200, 0, 10, 10);
  const vertices = [...a.vertices, ...b.vertices, ...c.vertices];
  const entries = [entry('agg-1000', 1000, [a.feature, b.feature, c.feature, agg], vertices)];
  if (second === 'rename') {
    entries.push(entry('agg-1200', 1200, [renamed(a.feature, 'a-1200'), b.feature, c.feature, agg], vertices));
  } else if (second === 'same') {
    entries.push(entry('agg-1200', 1200, [a.feature, b.feature, c.feature, agg], vertices));
  }
  return [
    { featureId: fid('X'), series: { entries: [entry('X-1000', 1000, [x.feature], x.vertices)] } },
    { featureId: fid('agg'), series: { entries } },
    { featureId: fid('Z'), series: { entries: [entry('Z-1000', 1000, [z.feature], z.vertices)] } },
  ];
}

describe('liftRecordsToOwnSeries — 実データの形', () => {
  it('錨 1 本: 下位領域ごとに自分の系列ができ、集約地物の錨は自分だけになる', () => {
    const before = realShape('none');
    const { histories, createdIds, mergedIds, discarded } = liftRecordsToOwnSeries(before, CAL);
    expect(createdIds).toEqual([fid('a'), fid('b'), fid('c')]);
    expect(mergedIds).toEqual([]);
    expect(discarded).toBe(0);
    // 系列の並び: 起こした系列は写し元（agg）の直後。後ろの Z より前。
    expect(histories.map((h) => h.featureId)).toEqual(['X', 'agg', 'a', 'b', 'c', 'Z'].map(fid));
    const agg = historyOf(histories, 'agg');
    expect(agg.series.entries.map((e) => e.anchor.snapshot.features.map((f) => f.id))).toEqual([[fid('agg')]]);
    // 集約地物は頂点を引かないので、錨の頂点表は空になる。
    expect(agg.series.entries[0]!.anchor.snapshot.vertices.byId.size).toBe(0);
    // 集約地物の錨の id は変えない。
    expect(agg.series.entries[0]!.anchor.id).toBe(before[1]!.series.entries[0]!.anchor.id);
    for (const id of ['a', 'b', 'c']) {
      const own = historyOf(histories, id);
      expect(startsOf(own)).toEqual([1000]);
      const snap = own.series.entries[0]!.anchor.snapshot;
      expect(snap.features.map((f) => f.id)).toEqual([fid(id)]);
      expect(snap.features[0]!.parentId).toBe(fid('agg'));
      expect([...snap.vertices.byId.keys()].sort()).toEqual([0, 1, 2, 3].map((i) => `v-${id}-${String(i)}`));
    }
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });

  it('錨 2 本（1200 年に a の名前だけ変わる）: a は 2 本、b・c は畳んで 1 本、集約地物も畳んで 1 本', () => {
    const { histories } = liftRecordsToOwnSeries(realShape('rename'), CAL);
    expect(startsOf(historyOf(histories, 'a'))).toEqual([1000, 1200]);
    expect(startsOf(historyOf(histories, 'b'))).toEqual([1000]);
    expect(startsOf(historyOf(histories, 'c'))).toEqual([1000]);
    // 集約地物は 1200 年に変わっていない（変わったのは下位領域だけ）ので畳む。
    expect(startsOf(historyOf(histories, 'agg'))).toEqual([1000]);
    expect(historyOf(histories, 'agg').series.entries[0]!.end).toBeNull();
    expect(recordAt(histories, 'a', 1100)?.attributes.name).toBe('leaf-a');
    expect(recordAt(histories, 'a', 1300)?.attributes.name).toBe('a-1200');
    expect(recordAt(histories, 'b', 1300)?.attributes.name).toBe('leaf-b');
    expect(recordAt(histories, 'agg', 1300)).toBeDefined();
  });

  it('錨 2 本（1200 年の錨は何も変わっていない）: 集約地物の側には残し、下位領域の側は畳む', () => {
    const { histories } = liftRecordsToOwnSeries(realShape('same'), CAL);
    expect(startsOf(historyOf(histories, 'agg'))).toEqual([1000, 1200]);
    for (const id of ['a', 'b', 'c']) expect(startsOf(historyOf(histories, id))).toEqual([1000]);
  });

  it('下位領域が途中で居なくなる年は、写しに終わりを打つ（途切れを残す）', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg');
    const aggOnlyA = aggregate('agg');
    const before: FeatureHistory[] = [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            entry('agg-1000', 1000, [a.feature, b.feature, agg], [...a.vertices, ...b.vertices]),
            entry('agg-1200', 1200, [a.feature, aggOnlyA], a.vertices),
            entry('agg-1400', 1400, [a.feature, b.feature, agg], [...a.vertices, ...b.vertices]),
          ],
        },
      },
    ];
    const { histories } = liftRecordsToOwnSeries(before, CAL);
    const ownB = historyOf(histories, 'b');
    expect(startsOf(ownB)).toEqual([1000, 1400]);
    expect(ownB.series.entries[0]!.end?.year).toBe(1200);
    expect(recordAt(histories, 'b', 1300)).toBeUndefined();
    expect(startsOf(historyOf(histories, 'a'))).toEqual([1000]);
    // 下位領域の出入りは集約地物の記録に入らないので、集約地物は 1200 年にも 1400 年にも変わっていない。
    expect(startsOf(historyOf(histories, 'agg'))).toEqual([1000]);
  });
});

/** B238 の形: c の自分の系列が 100〜150 年と 200 年から。上位領域 P の錨が 150〜200 年に c を載せている。 */
function b238Shape(atOverlap?: string): readonly FeatureHistory[] {
  const p = leafTile('P', 100, 0, 10, 10);
  const c = leafTile('c', 0, 0, 10, 10);
  const c150 = renamed(c.feature, 'c-150');
  const pEntries = [
    entry('P-100', 100, [p.feature], p.vertices),
    entry('P-150', 150, [p.feature, c150], [...p.vertices, ...c.vertices]),
    entry('P-200', 200, [p.feature], p.vertices),
  ];
  if (atOverlap !== undefined) {
    // 自分の系列が覆っている 120 年に、P の錨にも c の（名前の違う）記録がある。
    pEntries.splice(1, 0, entry('P-120', 120, [p.feature, renamed(c.feature, atOverlap)], [...p.vertices, ...c.vertices]));
  }
  return [
    { featureId: fid('P'), series: { entries: pEntries } },
    {
      featureId: fid('c'),
      series: {
        entries: [entry('c-100', 100, [c.feature], c.vertices, 150), entry('c-200', 200, [c.feature], c.vertices)],
      },
    },
  ];
}

describe('liftRecordsToOwnSeries — 二次錨の印は、移した記録にも元の記録にも残る（B1520）', () => {
  const marksOf = (history: FeatureHistory): string =>
    history.series.entries.map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}`).join(' ');

  it('上位領域の 1200 年の二次錨に書かれていた記録は、下位領域の系列でも 1200 年の二次錨になる', () => {
    // 集約地物 agg の錨に下位領域 a・b が書かれている。1200 年の錨で、agg と a の名前が変わる。
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const agg = aggregate('agg');
    const vertices = [...a.vertices, ...b.vertices];
    const before: readonly FeatureHistory[] = [{
      featureId: fid('agg'),
      series: {
        entries: [
          entry('agg-1000', 1000, [a.feature, b.feature, agg], vertices),
          withEntrySecondary(entry('agg-1200', 1200, [renamed(a.feature, 'a-1200'), b.feature, renamed(agg, 'agg-1200')], vertices), true),
        ],
      },
    }];
    const { histories } = liftRecordsToOwnSeries(before, CAL);
    // 下位領域を外した上位領域の記録も、印を保つ。
    expect(marksOf(historyOf(histories, 'agg'))).toBe('1000歴 1200二');
    // a は 1200 年に名前が変わるので、記録が 2 本になる。
    expect(marksOf(historyOf(histories, 'a'))).toBe('1000歴 1200二');
    // b は 1200 年に何も変わらないので、1000 年の歴史の錨 1 本につながる。
    expect(marksOf(historyOf(histories, 'b'))).toBe('1000歴');
  });

  it('自分の系列を持つ地物へ足す記録も、書かれていた錨の印を運ぶ', () => {
    // c は 100〜150 年と 200 年からの自分の系列を持ち、間の 150 年の記録だけが P の二次錨に書かれている。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: readonly FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entry('P-100', 100, [p.feature], p.vertices),
            withEntrySecondary(entry('P-150', 150, [renamed(p.feature, 'P-150'), renamed(c.feature, 'c-150')], [...p.vertices, ...c.vertices]), true),
            entry('P-200', 200, [p.feature], p.vertices),
          ],
        },
      },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices, 150), entry('c-200', 200, [c.feature], c.vertices)] } },
    ];
    const { histories, mergedIds } = liftRecordsToOwnSeries(before, CAL);
    expect(mergedIds).toEqual([fid('c')]);
    expect(marksOf(historyOf(histories, 'c'))).toBe('100歴 150二 200歴');
    expect(marksOf(historyOf(histories, 'P'))).toBe('100歴 150二 200歴');
  });
});

describe('liftRecordsToOwnSeries — 自分の系列とほかの錨に分かれた記録（B238）', () => {
  it('1 本にまとまり、上位領域の錨から外れる', () => {
    const { histories, createdIds, mergedIds, discarded } = liftRecordsToOwnSeries(b238Shape(), CAL);
    expect(createdIds).toEqual([]);
    expect(mergedIds).toEqual([fid('c')]);
    expect(discarded).toBe(0);
    const own = historyOf(histories, 'c');
    expect(startsOf(own)).toEqual([100, 150, 200]);
    expect(recordAt(histories, 'c', 120)?.attributes.name).toBe('leaf-c');
    expect(recordAt(histories, 'c', 175)?.attributes.name).toBe('c-150');
    expect(recordAt(histories, 'c', 250)?.attributes.name).toBe('leaf-c');
    // P の錨には P だけ。P 自身は変わっていないので、c のためにあった 150 年・200 年の錨は畳む。
    const p = historyOf(histories, 'P');
    expect(startsOf(p)).toEqual([100]);
    expect(p.series.entries[0]!.anchor.snapshot.features.map((f) => f.id)).toEqual([fid('P')]);
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });

  it('同じ年に食い違う記録は、自分の系列を正とし、捨てた件数を 1 と数える', () => {
    const { histories, discarded } = liftRecordsToOwnSeries(b238Shape('別の名前'), CAL);
    expect(discarded).toBe(1);
    expect(recordAt(histories, 'c', 130)?.attributes.name).toBe('leaf-c');
    expect(startsOf(historyOf(histories, 'c'))).toEqual([100, 150, 200]);
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });

  it('同じ年の記録が同じ中身なら、捨てた件数に数えない', () => {
    const { discarded } = liftRecordsToOwnSeries(b238Shape('leaf-c'), CAL);
    expect(discarded).toBe(0);
  });

  it('重なる年の途中で自分の系列の中身が変わると、変わった後の年の食い違いも捨てた件数に数える', () => {
    // P の歴史の錨は 150 年から c（leaf-c）を載せる。c の自分の系列は 100 年が leaf-c、180 年から c-180 である。
    // 重なりの始まり（150 年）だけを比べると同じと判定し、180 年からの食い違い（P の側の記録を捨てる）を
    // 数えない。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices), entry('c-180', 180, [renamed(c.feature, 'c-180')], c.vertices)] },
      },
    ];
    expect(liftRecordsToOwnSeries(before, CAL).discarded).toBe(1);
  });

  it('重なる年に、自分の系列の持ち主の載っていない錨（ほかの地物が載る）が続くと、その年の記録も捨てた件数に数える', () => {
    // c の自分の系列は 100 年から c が載り、180 年からは c が載らず g（自分の系列を持つ）だけが載る。P の歴史の錨は
    // 150 年から c を載せている。写し元を P に絞ると、180 年からは覆っている年に数えて追加しないため、c は 180 年から
    // 存在しなくなる。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices), entry('c-180', 180, [g.feature], g.vertices)] },
      },
      { featureId: fid('g'), series: { entries: [entry('g-100', 100, [g.feature], g.vertices)] } },
    ];
    expect(recordAt(before, 'c', 200)).toBeDefined();
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(recordAt(merged.histories, 'c', 200)).toBeUndefined();
    expect(merged.discarded).toBe(1);
  });

  it('同じ年の記録で、頂点の座標だけが食い違っても捨てた件数に数える', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const moved = c.vertices.map((v, i) => (i === 0 ? createVertex(v.id, createCoordinate(-1, -1)) : v));
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...moved])] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
    ];
    expect(liftRecordsToOwnSeries(before, CAL).discarded).toBe(1);
  });

  it('覆っている年は、自分の系列のうち持ち主が載っている錨だけで数える（B240）', () => {
    // c の自分の系列の 150 年の歴史の錨には c が載っていない。系列の錨の区間で数えると 150 年以降を
    // 「覆われている」と判定し、P の 150 年の記録を追加せずに捨てていた。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entry('P-100', 100, [p.feature], p.vertices),
            entry('P-150', 150, [p.feature, renamed(c.feature, 'c-150')], [...p.vertices, ...c.vertices]),
          ],
        },
      },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices), entry('c-150', 150, [], [])] },
      },
    ];
    const { histories, discarded } = liftRecordsToOwnSeries(before, CAL);
    expect(discarded).toBe(0);
    expect(recordAt(histories, 'c', 175)?.attributes.name).toBe('c-150');
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });

  it('足す記録の途中に、持ち主の載っていない自分の系列の錨が始まっても、その年から隠れない', () => {
    // c の自分の系列: 100〜150 年と、300 年からの持ち主の載っていない錨。P の錨は 150 年から c を
    // 載せている（終わり無し）。足した記録を切らずに置くと、300 年から c の空の錨が効いて c が消える。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entry('P-100', 100, [p.feature], p.vertices),
            entry('P-150', 150, [p.feature, renamed(c.feature, 'c-150')], [...p.vertices, ...c.vertices]),
          ],
        },
      },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices, 150), entry('c-300', 300, [], [])] },
      },
    ];
    expect(recordAt(before, 'c', 350)?.attributes.name).toBe('c-150');
    const { histories, discarded } = liftRecordsToOwnSeries(before, CAL);
    expect(discarded).toBe(0);
    expect(recordAt(histories, 'c', 175)?.attributes.name).toBe('c-150');
    expect(recordAt(histories, 'c', 350)?.attributes.name).toBe('c-150');
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });

  it('置き換える自分の系列の錨に載っていた、自分の系列を持たない居候も失わない', () => {
    // 上記の構成で、c の 300 年の歴史の錨（c は載っていない）に、独自の系列を持たない g が
    // 載っている。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entry('P-100', 100, [p.feature], p.vertices),
            entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices]),
          ],
        },
      },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices, 150), entry('c-300', 300, [g.feature], g.vertices)] },
      },
    ];
    const { histories } = liftRecordsToOwnSeries(before, CAL);
    expect(recordAt(histories, 'g', 350)).toBeDefined();
    expect(recordAt(histories, 'c', 350)).toBeDefined();
    expect(startsOf(historyOf(histories, 'g'))).toEqual([300]);
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
  });
});

describe('liftRecordsToOwnSeries — ほかの地物だけが載る自分の系列の錨', () => {
  it('c の後の年の錨に、自分の系列を持つ g だけが載っていても、c も g もその年の記録が残る', () => {
    // P の錨は 100 年から c を載せている。c の自分の系列は 100〜200 年に c、300 年の錨には c でなく g が載る。
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-100', 100, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      {
        featureId: fid('c'),
        series: {
          entries: [entry('c-100', 100, [c.feature], c.vertices, 200), entry('c-300', 300, [renamed(g.feature, 'g-300')], g.vertices)],
        },
      },
      { featureId: fid('g'), series: { entries: [entry('g-100', 100, [g.feature], g.vertices, 200)] } },
    ];
    const { histories, discarded } = liftRecordsToOwnSeries(before, CAL);
    for (const year of [150, 350]) expect(recordAt(histories, 'c', year), `${String(year)} 年の c`).toBeDefined();
    expect(recordAt(histories, 'g', 150)?.attributes.name).toBe('leaf-g');
    expect(recordAt(histories, 'g', 350)?.attributes.name).toBe('g-300');
    for (const h of histories) expect(guestIdsOf(h)).toEqual([]);
    expect(discarded).toBe(0);
  });
});

describe('liftRecordsToOwnSeries — もう一度揃えても何も変わらない', () => {
  it.each(['none', 'rename', 'same'] as const)('実データの形（%s）', (second) => {
    const once = liftRecordsToOwnSeries(realShape(second), CAL);
    const twice = liftRecordsToOwnSeries(once.histories, CAL);
    expect(twice.histories).toBe(once.histories);
    expect(twice.createdIds).toEqual([]);
    expect(twice.mergedIds).toEqual([]);
  });

  it('B238 の形', () => {
    const once = liftRecordsToOwnSeries(b238Shape('別の名前'), CAL);
    expect(liftRecordsToOwnSeries(once.histories, CAL).histories).toBe(once.histories);
  });

  it('居候が無ければ入力をそのまま返す', () => {
    const before = realShape('none').filter((h) => h.featureId !== fid('agg'));
    expect(liftRecordsToOwnSeries(before, CAL).histories).toBe(before);
  });
});
