// 測った値の集計と、目標を満たすかの判定（技術方針 2.14）。目標の値は `./thresholds` にある。

import {
  PERF_PERCENTILES,
  PERF_THRESHOLDS,
} from './thresholds';

/** 百分位数（`p` は 0〜100）。間は直線で補う。値が無ければ `NaN`。 */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return Number.NaN;
  if (p <= 0) return Math.min(...samples);
  if (p >= 100) return Math.max(...samples);
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  const loVal = sorted[lo]!;
  if (lo === hi) return loVal;
  const hiVal = sorted[hi]!;
  return loVal + (hiVal - loVal) * (rank - lo);
}

/**
 * コマごとの時間から求めた FPS。平均ではなく、遅いほうのコマで計算する。0 以下の時間は除き、
 * 値が無ければ 0。
 */
export function fpsFromFrameTimes(frameTimesMs: readonly number[]): number {
  const valid = frameTimesMs.filter((t) => t > 0 && Number.isFinite(t));
  if (valid.length === 0) return 0;
  const repFrameMs = percentile(valid, PERF_PERCENTILES.frameTimePercentile);
  if (!(repFrameMs > 0)) return 0;
  return 1000 / repFrameMs;
}

/** 確定にかかる時間の代表の値（ミリ秒）。遅いほうの百分位数を使う。値が無ければ `NaN`。 */
export function representativeResponseMs(responseMs: readonly number[]): number {
  const valid = responseMs.filter((t) => t >= 0 && Number.isFinite(t));
  if (valid.length === 0) return Number.NaN;
  return percentile(valid, PERF_PERCENTILES.responsePercentile);
}

/** メモリの使用量の最大（バイト）。値が無ければ `NaN`。 */
export function peakMemoryBytes(memoryBytes: readonly number[]): number {
  const valid = memoryBytes.filter((b) => b >= 0 && Number.isFinite(b));
  if (valid.length === 0) return Number.NaN;
  return Math.max(...valid);
}

/** 測る項目。 */
export const PERF_METRIC = {
  fps: 'fps',
  responseMs: 'responseMs',
  memoryBytes: 'memoryBytes',
} as const;
export type PerfMetric = (typeof PERF_METRIC)[keyof typeof PERF_METRIC];

/** 目標との比べ方。 */
export const PERF_COMPARISON = {
  /** 目標以上なら合格（FPS など）。 */
  atLeast: 'atLeast',
  /** 目標以下なら合格（時間・メモリなど）。 */
  atMost: 'atMost',
} as const;
export type PerfComparison = (typeof PERF_COMPARISON)[keyof typeof PERF_COMPARISON];

/** 測定の結果 1 件。 */
export interface PerfRecord {
  readonly metric: PerfMetric;
  /** 何を測ったか（例: 'zoom/pan FPS'、'選択応答'）。 */
  readonly condition: string;
  /** 測ったときのデータの量。 */
  readonly scale: { readonly objectCount: number; readonly meanAnchorsPerFeature: number };
  readonly measured: number;
  readonly threshold: number;
  readonly comparison: PerfComparison;
  readonly pass: boolean;
}

/** 測った値を目標と比べる。`NaN`（値が無い）は、いつも不合格にする。 */
export function judge(args: {
  readonly metric: PerfMetric;
  readonly condition: string;
  readonly scale: PerfRecord['scale'];
  readonly measured: number;
  readonly threshold: number;
  readonly comparison: PerfComparison;
}): PerfRecord {
  const { measured, threshold, comparison } = args;
  const pass =
    Number.isFinite(measured) &&
    (comparison === PERF_COMPARISON.atLeast
      ? measured >= threshold
      : measured <= threshold);
  return {
    metric: args.metric,
    condition: args.condition,
    scale: args.scale,
    measured,
    threshold,
    comparison,
    pass,
  };
}

/** FPS を目標と比べる。 */
export function judgeFps(
  frameTimesMs: readonly number[],
  condition: string,
  scale: PerfRecord['scale'],
): PerfRecord {
  return judge({
    metric: PERF_METRIC.fps,
    condition,
    scale,
    measured: fpsFromFrameTimes(frameTimesMs),
    threshold: PERF_THRESHOLDS.targetFps,
    comparison: PERF_COMPARISON.atLeast,
  });
}

/** 確定にかかる時間を目標と比べる。 */
export function judgeResponse(
  responseMs: readonly number[],
  condition: string,
  scale: PerfRecord['scale'],
): PerfRecord {
  return judge({
    metric: PERF_METRIC.responseMs,
    condition,
    scale,
    measured: representativeResponseMs(responseMs),
    threshold: PERF_THRESHOLDS.responseMaxMs,
    comparison: PERF_COMPARISON.atMost,
  });
}

/** メモリの使用量を目標と比べる。 */
export function judgeMemory(
  memoryBytes: readonly number[],
  condition: string,
  scale: PerfRecord['scale'],
): PerfRecord {
  return judge({
    metric: PERF_METRIC.memoryBytes,
    condition,
    scale,
    measured: peakMemoryBytes(memoryBytes),
    threshold: PERF_THRESHOLDS.memoryMaxBytes,
    comparison: PERF_COMPARISON.atMost,
  });
}

/** 測定の結果の全部。どれも合格なら `pass` が真。 */
export interface PerfReport {
  readonly records: readonly PerfRecord[];
  readonly allPass: boolean;
}

/** 結果をまとめる。 */
export function buildReport(records: readonly PerfRecord[]): PerfReport {
  return { records, allPass: records.every((r) => r.pass) };
}
