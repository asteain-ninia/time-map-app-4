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

/** 同じ処理を暖機・測定する。呼び手が毎回の入力と覚えの条件を揃える。 */
export function measureSynchronous(run: () => void, warmups: number, rounds: number): readonly SynchronousSample[] {
  for (let i = 0; i < warmups; i++) run();
  return Array.from({ length: rounds }, () => sampleSynchronous(run));
}

/**
 * もともとの経過時間の上限は変えない。同期処理なので、実行を待たされた
 * 時間を含む経過時間が上限を超えても、同じ上限を CPU の実行時間で検査できる。
 * ただし 0・不正値の CPU 時計を理由に合格させない。
 */
export function minimumSynchronousCost(samples: readonly SynchronousSample[]): number {
  let best = Infinity;
  for (const { wallMs, cpuMs } of samples) {
    if (Number.isFinite(wallMs) && wallMs >= 0) best = Math.min(best, wallMs);
    if (Number.isFinite(cpuMs) && cpuMs > 0) best = Math.min(best, cpuMs);
  }
  return best;
}
