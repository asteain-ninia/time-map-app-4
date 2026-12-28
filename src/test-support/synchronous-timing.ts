// 純粋で同期的な処理の速さを、他のテストによる実行待ちと分けて測る。
// 実画面の応答時間の検査には使わない（そちらは経過時間そのものが要件）。
type CpuClock = (previous?: NodeJS.CpuUsage) => NodeJS.CpuUsage;

export interface SynchronousSample {
  readonly wallMs: number;
  readonly cpuMs: number;
}

/** Node 22.19+ / 24 では現在のスレッド。旧 Node の分離 fork ではプロセス全体（補助スレッドも含む保守的な値）。 */
export function sampleSynchronous(run: () => void): SynchronousSample {
  const thread = (process as typeof process & { threadCpuUsage?: CpuClock }).threadCpuUsage;
  const cpu = thread === undefined ? process.cpuUsage.bind(process) : thread.bind(process);
  const start = cpu();
  const wallStart = performance.now();
  run();
  const wallMs = performance.now() - wallStart;
  const used = cpu(start);
  return { wallMs, cpuMs: (used.user + used.system) / 1000 };
}

/**
 * 同じ処理をウォームアップしたうえで測定する。呼び出し元が毎回の入力とキャッシュの条件を揃える。
 * Windows のスレッド CPU クロックは粒度が粗いことがある。7 回なら 7 回を連続する 1 標本として
 * 測定し、量子化の低い側を 1 回だけ拾う最小値ではなく、全処理の平均値を使う。
 */
export function measureSynchronous(run: () => void, warmups: number, rounds: number): SynchronousSample {
  for (let i = 0; i < warmups; i++) run();
  return sampleSynchronous(() => {
    for (let i = 0; i < rounds; i++) run();
  });
}

/**
 * もともとの時間の上限は変えない。実行待ちを含む経過時間と CPU の実行時間は同じ連続サンプルから
 * 取得し、全回の合計時間を回数で割る。0 や不正な CPU 時間は合格の根拠にしない。
 */
export function averageSynchronousCost(sample: SynchronousSample, rounds: number): number {
  if (!Number.isSafeInteger(rounds) || rounds <= 0) return Infinity;
  const wall = Number.isFinite(sample.wallMs) && sample.wallMs >= 0 ? sample.wallMs : Infinity;
  const cpu = Number.isFinite(sample.cpuMs) && sample.cpuMs > 0 ? sample.cpuMs : Infinity;
  return Math.min(wall, cpu) / rounds;
}
