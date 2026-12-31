// 性能の目標と、測るデータの量。

/** 性能の目標。 */
export const PERF_THRESHOLDS = {
  /** 拡大・移動の間の FPS の下限。 */
  targetFps: 60,
  /** 確定の結果が出るまでの時間の上限（ミリ秒）。 */
  responseMaxMs: 100,
  /** 画面のプロセスのメモリの上限（バイト）。 */
  memoryMaxBytes: 2 * 1024 * 1024 * 1024,
} as const;

/** 測るデータの量と、種類の割合。 */
export const PERF_SCALE = {
  /** 地物の数。 */
  objectCount: 5000,
  /** 地物 1 つあたりの歴史の錨の数の平均。 */
  meanAnchorsPerFeature: 10,
  /** 地物の種類の割合。合計は 1。 */
  distribution: {
    point: 0.15,
    line: 0.15,
    leaf: 0.6,
    aggregate: 0.1,
  },
  /** 末端地物のうち、穴のあるものの割合。 */
  holeRatio: 0.2,
  /** 穴のある末端地物のうち、飛び地もあるものの割合。 */
  enclaveRatio: 0.5,
} as const;

/** 目標値との比較に使う百分位数。1 回の値は実行環境の状態によって変わるため、遅いほうの百分位数で比較する。 */
export const PERF_PERCENTILES = {
  /** FPS の計算に使う、コマの時間の百分位数。 */
  frameTimePercentile: 95,
  /** 確定にかかる時間の百分位数。 */
  responsePercentile: 95,
} as const;
