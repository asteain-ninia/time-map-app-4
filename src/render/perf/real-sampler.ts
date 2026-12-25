// U42 の実計測採取アダプタ（描画およびシェル側の副作用を持つ層）。
//
// ハーネスのうち副作用を持つ半分である（技術方針 2.14、教訓 5.41）。
// 実際に時計（performance.now）とメモリを読み取る。ドメイン層のフレームワーク非依存の `PerfSampler`
// 契約を実装する。これにより、純粋な集計と判定（src/domain/perf/metrics）は副作用のあるモジュールを
// 一切読み込まず、このモジュールが返すサンプル配列だけを受け取れる。
// テストは `PerfSampler` を直接モックするため、このファイルは不要である（受け入れ基準 2: 採取
// アダプタをモック）。
//
// メモリ: Chromium レンダラでは `performance.memory.usedJSHeapSize` があればそれを読み、
// なければ Node や Electron メインプロセスの `process.memoryUsage().heapUsed` を読む。
// どちらもなければ 0 を返す。ヘッドレス環境や未知の環境で例外を出さないための防御的な
// 読み取りである。

import type { PerfSampler } from '../../domain/perf/index';

/**
 * Chromium における `performance.memory` の任意のプロパティ定義。lib.dom の型定義には含まれない。
 */
interface PerfWithMemory {
  readonly memory?: { readonly usedJSHeapSize?: number };
  now: () => number;
}

/**
 * Node における `process.memoryUsage` の任意のプロパティ定義。
 * Electron メインプロセスや Node のテストで使う。
 */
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
 * 実計測サンプラーを作成する。`sampleFrameTimes` は `action(frame)` を `frames` 回実行し、
 * 連続するフレーム間の実時間（ミリ秒）を記録する。純粋な `fpsFromFrameTimes` がこの値から代表的な
 * FPS を算出する。`measureResponse` は操作の確定 1 回にかかる時間を測る（技術方針 R5: 操作確定の
 * 応答）。`readMemoryBytes` は現在のヒープを防御的に読み取る。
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
