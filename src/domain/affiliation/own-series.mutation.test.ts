// own-series の境界条件の検査。既存検査（own-series.test.ts）が扱っていない、頂点表の欠落・同座標の
// 別オブジェクト、同じ持ち主 id の系列が複数あるケース、孤立した写し元の持ち主を指す親、持ち主の
// 載っていない歴史の錨の扱い、効いていない歴史の錨、終了年と開始年が接する歴史の錨の統合、孤立した
// 系列の居候をテストで固定する。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import { createBasicAttributes } from '../attributes';
import { createCoordinate } from '../coordinate';
import { anchorOf, fid, leafTile } from '../deletion/fixtures';
import { withAttributes, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';

import { liftRecordsToOwnSeries, mergeRecordsIntoOwnSeries } from './own-series';

const CAL = getCalendar('gregorian');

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

function startsOf(history: FeatureHistory): number[] {
  return history.series.entries.map((e) => e.start.year);
}

function recordAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  for (const h of histories) {
    const r = resolveAt(h.series, timePointYear(year), CAL);
    if (r.kind !== 'present') continue;
    const f = r.entry.anchor.snapshot.features.find((x) => x.id === fid(id));
    if (f !== undefined) return f;
  }
  return undefined;
}

describe('mergeRecordsIntoOwnSeries — 同じ記録かの判定と頂点表', () => {
  it('頂点が同座標の別オブジェクトでも、同じ記録として捨てた件数に数えない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    // 写し元側は、同じ id・同じ座標だが別オブジェクトの頂点表を持つ。
    const cloned = c.vertices.map((v) => createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat)));
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...cloned])] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.discarded).toBe(0);
    expect(startsOf(merged.histories[1]!)).toEqual([100]);
  });

  it('写し元の記録が参照する頂点が頂点表に無ければ、自分の系列と違う記録として数える', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      // c の頂点を写し元の錨の頂点表に入れない。
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], p.vertices)] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.discarded).toBe(1);
  });
});

describe('mergeRecordsIntoOwnSeries — 足す片の切り方と効いていない錨', () => {
  it('足す区間の始まりに自分の系列の錨があっても、長さ 0 の片を足さない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const c150 = withAttributes(c.feature, createBasicAttributes('c-150', 0, 1));
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c150], [...p.vertices, ...c.vertices])] } },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices, 150), entry('c-150', 150, [], [])] },
      },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.addedAnchors.size).toBe(1);
    expect(startsOf(merged.histories[1]!)).toEqual([100, 150]);
    expect(recordAt(merged.histories, 'c', 175)?.attributes.name).toBe('c-150');
  });

  it('終わりが始まりと同じ写し元の錨は、外すだけで足さない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices], 150)] },
      },
      { featureId: fid('c'), series: { entries: [entry('c-300', 300, [c.feature], c.vertices)] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.mergedIds).toEqual([fid('c')]);
    expect(merged.addedAnchors.size).toBe(0);
    expect(merged.discarded).toBe(0);
    expect(startsOf(merged.histories[1]!)).toEqual([300]);
    expect(merged.histories[0]!.series.entries[0]!.anchor.snapshot.features.map((f) => f.id)).toEqual([fid('P')]);
  });
});

describe('mergeRecordsIntoOwnSeries — 同じ持ち主 id の系列が複数あるときの足し先', () => {
  it('持ち主が載っている系列が無ければ、最初の系列へ足す', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-100', 100, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      { featureId: fid('c'), series: { entries: [entry('c-first-100', 100, [], [])] } },
      { featureId: fid('c'), series: { entries: [entry('c-second-200', 200, [], [])] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.histories[1]!.series.entries.map((e) => e.anchor.snapshot.features.map((f) => f.id))).toEqual([
      [fid('c')],
    ]);
    expect(startsOf(merged.histories[2]!)).toEqual([200]);
    expect(merged.histories[2]!.series.entries[0]!.anchor.snapshot.features).toEqual([]);
  });

  it('持ち主が載っている系列が複数あれば、最初の系列へ足す', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-100', 100, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      { featureId: fid('c'), series: { entries: [entry('c-first-300', 300, [c.feature], c.vertices)] } },
      { featureId: fid('c'), series: { entries: [entry('c-second-400', 400, [c.feature], c.vertices)] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(startsOf(merged.histories[1]!)).toEqual([100, 300]);
    expect(startsOf(merged.histories[2]!)).toEqual([400]);
  });

  it('孤立した系列が先にあっても、持ち主が載っている系列へ足す', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-100', 100, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      { featureId: fid('c'), series: { entries: [entry('c-orphan-100', 100, [], [])] } },
      { featureId: fid('c'), series: { entries: [entry('c-own-300', 300, [c.feature], c.vertices)] } },
    ];
    const merged = mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL);
    expect(merged.histories[1]!.series.entries[0]!.anchor.snapshot.features).toEqual([]);
    expect(startsOf(merged.histories[2]!)).toEqual([100, 300]);
  });
});

describe('mergeRecordsIntoOwnSeries — 親の比べ方', () => {
  it('写し元の記録の親が消えない地物なら、親の有無の違いを捨てた件数に数える', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const cWithParent = leafTile('c', 0, 0, 10, 10, 'P');
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: { entries: [entry('P-150', 150, [p.feature, cWithParent.feature], [...p.vertices, ...c.vertices])] },
      },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
    ];
    expect(mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL).discarded).toBe(1);
  });

  it('写し元の記録の親が孤立した写し元の持ち主なら、親を比べない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const cWithParent = leafTile('c', 0, 0, 10, 10, 'Q');
    const before: FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: { entries: [entry('P-150', 150, [p.feature, cWithParent.feature], [...p.vertices, ...c.vertices])] },
      },
      { featureId: fid('Q'), series: { entries: [entry('Q-100', 100, [], [])] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [c.feature], c.vertices)] } },
    ];
    const isSource = (h: FeatureHistory): boolean => h.featureId === fid('P') || h.featureId === fid('Q');
    expect(mergeRecordsIntoOwnSeries(before, isSource, CAL).discarded).toBe(0);
  });

  it('自分の系列の記録の親が消えない地物なら、親の有無の違いを捨てた件数に数える', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const cWithParent = leafTile('c', 0, 0, 10, 10, 'P');
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [cWithParent.feature], c.vertices)] } },
    ];
    expect(mergeRecordsIntoOwnSeries(before, (h) => h.featureId === fid('P'), CAL).discarded).toBe(1);
  });

  it('自分の系列の記録の親が孤立した写し元の持ち主なら、親を比べない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const cWithParent = leafTile('c', 0, 0, 10, 10, 'Q');
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      { featureId: fid('Q'), series: { entries: [entry('Q-100', 100, [], [])] } },
      { featureId: fid('c'), series: { entries: [entry('c-100', 100, [cWithParent.feature], c.vertices)] } },
    ];
    const isSource = (h: FeatureHistory): boolean => h.featureId === fid('P') || h.featureId === fid('Q');
    expect(mergeRecordsIntoOwnSeries(before, isSource, CAL).discarded).toBe(0);
  });
});

describe('mergeRecordsIntoOwnSeries — 持ち主の載っていない自分の系列の錨', () => {
  function shape(withGuestSeries: boolean): FeatureHistory[] {
    const p = leafTile('P', 100, 0, 10, 10);
    const c = leafTile('c', 0, 0, 10, 10);
    const g = leafTile('g', 50, 0, 10, 10);
    const histories: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-150', 150, [p.feature, c.feature], [...p.vertices, ...c.vertices])] } },
      {
        featureId: fid('c'),
        series: { entries: [entry('c-100', 100, [c.feature], c.vertices), entry('c-180', 180, [g.feature], g.vertices)] },
      },
    ];
    if (withGuestSeries) {
      histories.push({ featureId: fid('g'), series: { entries: [entry('g-100', 100, [g.feature], g.vertices)] } });
    }
    return histories;
  }
  const isSource = (h: FeatureHistory): boolean => h.featureId === fid('P') || h.featureId === fid('c');

  it('載っている地物もこの呼び出しで外れるなら、その年へ記録を足す', () => {
    const merged = mergeRecordsIntoOwnSeries(shape(true), isSource, CAL);
    expect(recordAt(merged.histories, 'c', 200)).toBeDefined();
    expect(merged.discarded).toBe(0);
  });

  it('載っている地物に自分の系列が無ければ、その年を覆っている年に数えて足さない', () => {
    const merged = mergeRecordsIntoOwnSeries(shape(false), isSource, CAL);
    expect(recordAt(merged.histories, 'c', 200)).toBeUndefined();
    expect(merged.discarded).toBe(1);
  });
});

describe('liftRecordsToOwnSeries — 畳む境界と孤立した系列', () => {
  it('前の錨の終わりと次の錨の始まりが同じ年でも、途切れなく続くものとして畳む', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const agg = leafTile('agg', 100, 0, 10, 10);
    const a1200 = withAttributes(a.feature, createBasicAttributes('a-1200', 0, 1));
    const before: FeatureHistory[] = [
      {
        featureId: fid('agg'),
        series: {
          entries: [
            entry('agg-1000', 1000, [a.feature, agg.feature], [...a.vertices, ...agg.vertices], 1200),
            entry('agg-1200', 1200, [a1200, agg.feature], [...a.vertices, ...agg.vertices]),
          ],
        },
      },
    ];
    const { histories, discarded } = liftRecordsToOwnSeries(before, CAL);
    expect(discarded).toBe(0);
    expect(startsOf(histories[0]!)).toEqual([1000]);
    expect(histories[0]!.series.entries[0]!.end).toBeNull();
    expect(startsOf(histories[1]!)).toEqual([1000, 1200]);
  });

  it('孤立した系列の中の地物は、ほかの系列を揃えるときにも移さない', () => {
    const p = leafTile('P', 100, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, 'P');
    const a = leafTile('a', 0, 0, 10, 10, 'Q');
    const before: FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entry('P-100', 100, [p.feature, b.feature], [...p.vertices, ...b.vertices])] } },
      // Q の系列に Q 自身は載っていない（孤立した系列）。a はここに残る。
      { featureId: fid('Q'), series: { entries: [entry('Q-100', 100, [a.feature], a.vertices)] } },
    ];
    const { histories, createdIds } = liftRecordsToOwnSeries(before, CAL);
    expect(createdIds).toEqual([fid('b')]);
    expect(histories.map((h) => h.featureId)).toEqual([fid('P'), fid('b'), fid('Q')]);
    const q = histories.find((h) => h.featureId === fid('Q'))!;
    expect(q.series.entries[0]!.anchor.snapshot.features.map((f) => f.id)).toEqual([fid('a')]);
  });
});
