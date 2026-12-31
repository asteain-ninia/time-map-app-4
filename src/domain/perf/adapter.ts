// 性能を測るための口。実際に測る処理は `src/render/perf` にある。

/** 時刻・コマの間隔・メモリを測る口。 */
export interface PerfSampler {
  /**
   * `action` を `frames` 回のコマで呼び、コマごとの時間（ミリ秒）を返す。拡大や移動を
   * 続けたときの滑らかさを測る。
   */
  readonly sampleFrameTimes: (action: (frame: number) => void, frames: number) => readonly number[];

  /** 確定 1 回にかかる時間（ミリ秒）。ドラッグの途中ではなく、確定の処理を測る。 */
  readonly measureResponse: (commit: () => void) => number;

  /** いまのメモリの使用量（バイト）。 */
  readonly readMemoryBytes: () => number;
}

/** 確定を繰り返して、かかった時間（ミリ秒）を集める。 */
export function collectResponses(
  sampler: PerfSampler,
  commit: () => void,
  repetitions: number,
): readonly number[] {
  const out: number[] = [];
  for (let i = 0; i < repetitions; i += 1) out.push(sampler.measureResponse(commit));
  return out;
}

/** メモリの使用量（バイト）を、`reads` 回測る。 */
export function collectMemory(sampler: PerfSampler, reads: number): readonly number[] {
  const out: number[] = [];
  for (let i = 0; i < reads; i += 1) out.push(sampler.readMemoryBytes());
  return out;
}
