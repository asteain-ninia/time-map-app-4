// 時間（`performance.now`）とメモリを実際に測る。集計と判定は `src/domain/perf/metrics` が行う。
//
// メモリは、画面では `performance.memory`、Node では `process.memoryUsage()` から読む。
// どちらも無ければ 0。

import type { PerfSampler } from '../../domain/perf/index';

/** Chromium の `performance.memory`。型の定義に無い。 */
interface PerfWithMemory {
  readonly memory?: { readonly usedJSHeapSize?: number };
  now: () => number;
}

/** Node の `process.memoryUsage`。 */
interface MaybeProcess {
  readonly memoryUsage?: () => { readonly heapUsed?: number };
}

function readMemoryBytes(): number {
  const perf = globalThis.performance as unknown as PerfWithMemory | undefined;
  const heap = perf?.memory?.usedJSHeapSize;
  if (typeof heap === 'number' && Number.isFinite(heap)) return heap;
  const proc = (globalThis as { process?: MaybeProcess }).process;
  const nodeHeap = proc?.memoryUsage?.().heapUsed;
  if (typeof nodeHeap === 'number' && Number.isFinite(nodeHeap)) return nodeHeap;
  return 0;
}

function now(): number {
  const perf = globalThis.performance as unknown as PerfWithMemory | undefined;
  if (perf && typeof perf.now === 'function') return perf.now();
  return Date.now();
}

/**
 * 測る関数を作る。`sampleFrameTimes` は `action(frame)` を `frames` 回動かし、間の時間（ms）を
 * 記録する。`measureResponse` は操作 1 回の時間、`readMemoryBytes` は今のメモリ。
 */
export function createRealSampler(): PerfSampler {
  return {
    sampleFrameTimes(action, frames) {
      const times: number[] = [];
      let prev = now();
      for (let f = 0; f < frames; f += 1) {
        action(f);
        const t = now();
        times.push(t - prev);
        prev = t;
      }
      return times;
    },
    measureResponse(commit) {
      const start = now();
      commit();
      return now() - start;
    },
    readMemoryBytes,
  };
}
