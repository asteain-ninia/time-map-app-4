// B373 の速さ: 機械の時刻ではなく、実際の読み取り・区間の計算・覚えの仕事量で守る。
// 同じ規模の実時間の測定は existence.test.ts に別の明示実行用として残す。
import { describe, expect, it, vi } from 'vitest';

import * as seriesIntervals from '../affiliation/series-intervals';
import * as anchorSeries from '../anchor-series';
import { FEATURE_KIND, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { generateSyntheticProject } from '../perf/synthetic';
import { getCalendar } from '../time/calendar';
import * as normalized from '../time/normalized';
import { timePointYear } from '../time/time-point';

import { existingFeatures, recordedSliceAt, existenceIndexOf, existenceIntervals } from './existence';

const calendar = getCalendar('gregorian');
const NOT_DISSOLVED = (): boolean => false;
const years = [0, 500, 1000, 1500, 2000];

function trackedSlice(slice: readonly Feature[]) {
  let reads = 0;
  let fields = 0;
  const features = slice.map((f) => new Proxy(f, {
    get(target, property, receiver) {
      if (property === 'kind' || property === 'parentId' || property === 'id' || property === 'directDomain') fields += 1;
      return Reflect.get(target, property, receiver);
    },
  }));
  const array = new Proxy(features, {
    get(target, property, receiver) {
      if (typeof property === 'string' && /^\d+$/.test(property)) reads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return { array, work: () => ({ reads, fields }) };
}

describe('B373: 5,000 系列・50,001 錨の仕事量', () => {
  it('存在する地物の絞り込みは断面を何度も走査し直さず、全件が存在するなら元の配列を返す', () => {
    const project = generateSyntheticProject();
    for (const year of years) {
      const slice = recordedSliceAt(project.histories, timePointYear(year), calendar).features;
      expect(slice).toHaveLength(5000);
      const firstAggregate = slice.findIndex((f) => f.kind === FEATURE_KIND.Aggregate);
      expect(firstAggregate).toBeGreaterThanOrEqual(0);
      const counted = trackedSlice(slice);
      expect(existingFeatures(counted.array, NOT_DISSOLVED)).toBe(counted.array);
      const { reads, fields } = counted.work();
      // 現在は集約地物までの短い先読みと全件の 3 回走査を行う。さらに全件を読む処理が増える悪化を
      // 許さない。
      expect(reads).toBeGreaterThanOrEqual(slice.length);
      expect(reads).toBeLessThanOrEqual(3 * slice.length + firstAggregate + 1);
      expect(fields).toBeGreaterThanOrEqual(slice.length);
      expect(fields).toBeLessThanOrEqual(16 * slice.length);
    }
  });

  it('冷たい索引、暖機した新しい索引、1系列の差し替え、同じ索引の再読を別々に守る', () => {
    const project = generateSyntheticProject();
    const histories = project.histories;
    const anchors = histories.reduce((n, h) => n + h.series.entries.length, 0);
    expect(histories).toHaveLength(5000);
    expect(anchors).toBe(50001);
    const owners = histories.map((h) => h.featureId);
    const aggregate = histories.filter((h) => h.series.entries[0]!.anchor.snapshot.features[0]?.kind === FEATURE_KIND.Aggregate);
    const aggregateIds = new Set(aggregate.map((h) => h.featureId));
    const plainCount = histories.length - aggregate.length;
    expect(aggregate.length).toBe(514);
    expect(plainCount).toBe(4486);

    // 暦比較・区間の連結は実際の関数を呼んだ回数を数える。戻り値は差し替えない。
    const ends = vi.spyOn(anchorSeries, 'effectiveEnd');
    const comparisons = vi.spyOn(normalized, 'compare');
    const merges = vi.spyOn(seriesIntervals, 'mergeIntervals');
    const clear = () => { ends.mockClear(); comparisons.mockClear(); merges.mockClear(); };
    const work = () => ({ ends: ends.mock.calls.length, comparisons: comparisons.mock.calls.length, merges: merges.mock.calls.length });

    function lane(input: readonly FeatureHistory[]) {
      clear();
      let historyReads = 0;
      const tracked = new Proxy(input, {
        get(target, property, receiver) {
          if (typeof property === 'string' && /^\d+$/.test(property)) historyReads += 1;
          return Reflect.get(target, property, receiver);
        },
      });
      const index = existenceIndexOf(tracked, calendar);
      const build = work();
      // 持ち主の重複を除く1巡と、索引へ区間を載せる1巡まで。
      expect(historyReads).toBeGreaterThanOrEqual(histories.length);
      expect(historyReads).toBeLessThanOrEqual(2 * histories.length);
      expect([...index.spansOf.values()].reduce((n, spans) => n + spans.length, 0)).toBe(anchors);
      expect([...index.pointingAt.values()].reduce((n, records) => n + records.length, 0)).toBe(10321);
      clear();
      const span = vi.spyOn(index.spansOf, 'get');
      const pointing = vi.spyOn(index.pointingAt, 'get');
      try {
        const answers = owners.map((id) => existenceIntervals(index, id));
        const query = { ...work(), span: span.mock.calls.length, pointing: pointing.mock.calls.length };
        clear(); span.mockClear(); pointing.mockClear();
        historyReads = 0;
        expect(existenceIndexOf(tracked, calendar)).toBe(index);
        expect(historyReads).toBe(0);
        const reread = owners.map((id) => existenceIntervals(index, id));
        expect(reread.every((a, i) => a === answers[i])).toBe(true);
        expect({ ...work(), span: span.mock.calls.length, pointing: pointing.mock.calls.length }).toEqual({
          ends: 0, comparisons: 0, merges: 0, span: 0, pointing: 0,
        });
        return { build, query, answers };
      } finally {
        span.mockRestore();
        pointing.mockRestore();
      }
    }

    try {
      const cold = lane(histories);
      expect(cold.build.ends).toBe(anchors); // 1 錨の終わりを一度ずつ読む。
      expect(cold.build.comparisons).toBeLessThanOrEqual(anchors);
      expect(cold.build.merges).toBe(0);
      expect(cold.query.ends).toBe(0);
      expect(cold.query.span).toBeLessThanOrEqual(2 * histories.length + aggregate.length);
      expect(cold.query.pointing).toBeLessThanOrEqual(aggregate.length);
      // 連続した末端の区間は並べ直さず、集約地物だけが連結を必要とする。
      expect(cold.query.merges).toBeLessThanOrEqual(3 * aggregate.length);
      // 観測値54,898回に対して、集合の並べ替えの実装差の余裕を含め60,000回まで。
      expect(cold.query.comparisons).toBeLessThanOrEqual(60000);

      // 初めて再利用する系列の結果を、ウォームアップ済みの索引で用意するコストも別に検証する。
      const firstReuse = lane([...histories]);
      expect(firstReuse.build).toEqual({ ends: 0, comparisons: 0, merges: 0 });
      expect(firstReuse.query.ends).toBe(0);
      expect(firstReuse.query.merges).toBeLessThanOrEqual(plainCount + 3 * aggregate.length);
      // 初回に系列単位の覚えを作る分は観測値171,468回で、2回目とは区別する。
      expect(firstReuse.query.comparisons).toBeLessThanOrEqual(180000);
      expect(firstReuse.query.span).toBeLessThanOrEqual(3 * aggregate.length);
      expect(firstReuse.query.pointing).toBeLessThanOrEqual(aggregate.length);
      expect(firstReuse.answers).toEqual(cold.answers);

      const warm = lane([...histories]);
      expect(warm.build).toEqual({ ends: 0, comparisons: 0, merges: 0 });
      expect(warm.query.ends).toBe(0);
      expect(warm.query.merges).toBeLessThanOrEqual(3 * aggregate.length);
      expect(warm.query.comparisons).toBeLessThanOrEqual(60000);
      expect(warm.query.span).toBeLessThanOrEqual(3 * aggregate.length);
      expect(warm.query.pointing).toBeLessThanOrEqual(aggregate.length);
      expect(warm.answers).toEqual(cold.answers);
      expect(warm.answers.filter((answer, i) => !aggregateIds.has(owners[i]!) && answer === firstReuse.answers[i])).toHaveLength(plainCount);

      // 系列1本だけの同一性が変わった確定: 残りの系列を作り直さない。
      expect(aggregateIds.has(owners[0]!)).toBe(false);
      const edited = lane(histories.map((h, i) => i === 0 ? { ...h } : h));
      expect(edited.build.ends).toBe(histories[0]!.series.entries.length);
      expect(edited.build.comparisons).toBeLessThanOrEqual(histories[0]!.series.entries.length);
      expect(edited.build.merges).toBe(0);
      expect(edited.query.ends).toBe(0);
      expect(edited.query.merges).toBeLessThanOrEqual(3 * aggregate.length);
      expect(edited.query.comparisons).toBeLessThanOrEqual(60000);
      expect(edited.query.span).toBeLessThanOrEqual(3 * aggregate.length + 2);
      expect(edited.query.pointing).toBeLessThanOrEqual(aggregate.length);
      expect(edited.answers).toEqual(cold.answers);
      expect(edited.answers[0]).not.toBe(warm.answers[0]);
      expect(edited.answers.filter((answer, i) => i !== 0 && !aggregateIds.has(owners[i]!) && answer === warm.answers[i])).toHaveLength(plainCount - 1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
