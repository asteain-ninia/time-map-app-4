// 変異検査（条件の反転・境界の等号の削除・算術の置き換え）で既存の検査が失敗しなかった箇所を
// テストで固定する。対象は metrics.ts と synthetic.ts。

import { describe, expect, it } from 'vitest';

import {
  describeRecord,
  fpsFromFrameTimes,
  judgeMemory,
  judgeResponse,
  judgeFps,
  peakMemoryBytes,
  percentile,
  representativeResponseMs,
} from './metrics';
import { generateSyntheticProject, type SyntheticParams } from './synthetic';
import { PERF_THRESHOLDS } from './thresholds';

const SCALE = { objectCount: 5000, meanAnchorsPerFeature: 10 };

describe('percentile は入力の順によらない', () => {
  it('ばらばらの順の標本でも昇順に並べてから読む', () => {
    // 昇順なら 10..100 と同じで、p95 は 95.5。
    expect(percentile([100, 10, 90, 20, 80, 30, 70, 40, 60, 50], 95)).toBeCloseTo(95.5, 10);
    expect(percentile([40, 10, 30, 20], 25)).toBeCloseTo(17.5, 10);
  });
});

describe('無効な標本は混ざっていても除かれる', () => {
  it('フレーム時間: 0・負・無限大が混ざっても残りだけで決まる', () => {
    expect(fpsFromFrameTimes([16, 0])).toBeCloseTo(62.5, 10);
    expect(fpsFromFrameTimes([16, -1000])).toBeCloseTo(62.5, 10);
    expect(fpsFromFrameTimes([16, Number.POSITIVE_INFINITY])).toBeCloseTo(62.5, 10);
  });

  it('応答時間: 0 は有効な標本で、負と無限大は除かれる', () => {
    expect(representativeResponseMs([0])).toBe(0);
    expect(representativeResponseMs([10, -1000])).toBe(10);
    expect(representativeResponseMs([10, Number.POSITIVE_INFINITY])).toBe(10);
  });

  it('メモリ: 0 は有効な標本で、負だけなら標本なし、無限大は除かれる', () => {
    expect(peakMemoryBytes([0])).toBe(0);
    expect(peakMemoryBytes([-5])).toBeNaN();
    expect(peakMemoryBytes([100, Number.POSITIVE_INFINITY])).toBe(100);
  });
});

describe('しきい値ちょうどは合格', () => {
  it('応答 100ms ちょうどとメモリ上限ちょうどは合格する', () => {
    expect(judgeResponse([PERF_THRESHOLDS.responseMaxMs], '選択', SCALE).pass).toBe(true);
    expect(judgeMemory([PERF_THRESHOLDS.memoryMaxBytes], 'heap', SCALE).pass).toBe(true);
  });
});

describe('describeRecord の行の形', () => {
  it('FPS・応答・メモリで単位と向きがそれぞれ正しい', () => {
    expect(describeRecord(judgeFps([16], 'pan', SCALE))).toBe(
      '[PASS] pan (fps): 62.5FPS >= 60FPS',
    );
    expect(describeRecord(judgeResponse([200], 'slow', SCALE))).toBe(
      '[FAIL] slow (responseMs): 200.0ms <= 100ms',
    );
    expect(describeRecord(judgeMemory([1024 * 1024 * 1024], 'heap', SCALE))).toBe(
      '[PASS] heap (memoryBytes): 1.00GiB <= 2.00GiB',
    );
  });
});

// --- synthetic ---------------------------------------------------------------

function firstSnapshot(params: Partial<SyntheticParams>, index: number) {
  const project = generateSyntheticProject(params);
  const history = project.histories[index]!;
  return { project, history, snapshot: history.series.entries[0]!.anchor.snapshot };
}

function firstFeature(params: Partial<SyntheticParams>, index: number) {
  const { snapshot } = firstSnapshot(params, index);
  return snapshot.features[0]!;
}


describe('格子の配置', () => {
  // 種1・4個は ln-0 / leaf-1 / leaf-2 / leaf-3 の順で、2列2行の格子。
  // 中心は (-90,-45) (90,-45) (-90,45) (90,45)、半分の幅は
  // min(180, 90) * 0.3 = 27。leaf-2 は穴と飛び地を持つので、
  // 外側の輪の四隅だけを見る。
  const params: Partial<SyntheticParams> = { objectCount: 4, seed: 1 };

  function coordsOf(index: number): number[][] {
    const { snapshot } = firstSnapshot(params, index);
    return [...snapshot.vertices.byId.values()].map((v) => [
      v.coordinate.lon,
      v.coordinate.lat,
    ]);
  }

  it('線の両端は中心から半分の幅だけ左右に離れる', () => {
    expect(coordsOf(0)).toEqual([
      [-117, -45],
      [-63, -45],
    ]);
  });

  it('面の四隅は自分の升目の中に収まる', () => {
    expect(coordsOf(1)).toEqual([
      [63, -72],
      [117, -72],
      [117, -18],
      [63, -18],
    ]);
    expect(coordsOf(2).slice(0, 4)).toEqual([
      [-117, 18],
      [-63, 18],
      [-63, 72],
      [-117, 72],
    ]);
  });
});

describe('錨の本数と始まりの年', () => {
  it('平均10なら最初の7個は 10,11,9,12,8,13,7 本で、年は2年おき', () => {
    const project = generateSyntheticProject({ objectCount: 7, seed: 1 });
    expect(project.histories.map((h) => h.series.entries.length)).toEqual([
      10, 11, 9, 12, 8, 13, 7,
    ]);
    const starts = project.histories[0]!.series.entries.map((e) =>
      e.start.granularity === 'year' ? e.start.year : -1,
    );
    expect(starts).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18]);
  });
});

describe('種から決まる地物の種類の並び', () => {
  it('種1・50個の種類の数と先頭の並びが固定される', () => {
    const project = generateSyntheticProject({ objectCount: 50, seed: 1 });
    const kinds: Record<string, number> = {};
    const ids: string[] = [];
    for (const history of project.histories) {
      const feature = history.series.entries[0]!.anchor.snapshot.features[0]!;
      kinds[feature.kind] = (kinds[feature.kind] ?? 0) + 1;
      ids.push(String(feature.id));
    }
    expect(kinds).toEqual({ point: 8, line: 7, leaf: 29, aggregate: 6 });
    expect(ids.slice(0, 5)).toEqual(['ln-0', 'leaf-1', 'leaf-2', 'leaf-3', 'pt-4']);
  });
});

describe('穴と飛び地の境ちょうど', () => {
  // 種1・2個では ln-0 の次に leaf-1 が来て、乱数は
  // 種類(ln)・種類(leaf)・穴・飛び地の順に
  // 0.23645552527159452 / 0.3692706737201661 /
  // 0.5042420323006809 / 0.7048832636792213。
  function leafRingCount(params: Partial<SyntheticParams>): number {
    const feature = firstFeature({ objectCount: 2, seed: 1, ...params }, 1);
    return feature.kind === 'leaf' ? feature.shape.rings.length : -1;
  }

  it('乱数が穴の割合ちょうどなら穴は開かない', () => {
    expect(leafRingCount({ holeRatio: 0.5042420323006809 })).toBe(1);
  });

  it('乱数が飛び地の割合ちょうどなら飛び地はできない', () => {
    expect(leafRingCount({ holeRatio: 1, enclaveRatio: 0.7048832636792213 })).toBe(2);
  });

  it('飛び地の割合が0なら、穴があっても飛び地はできない', () => {
    expect(leafRingCount({ holeRatio: 1, enclaveRatio: 0 })).toBe(2);
  });
});
