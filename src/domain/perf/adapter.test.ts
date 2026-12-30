// U42 — 採取の関数（`collectResponses`・`collectMemory`）を、決まった値を返す偽の採取役で確かめる。
// 採取から判定・報告までの通しは src/render/perf/harness.test.ts が見る。

import { describe, it, expect } from 'vitest';

import {
  collectResponses,
  collectMemory,
  type PerfSampler,
} from './adapter';

/** A deterministic fake sampler returning scripted values (no real environment). */
function fakeSampler(opts: { responseMs: number; memoryBytes: number }): PerfSampler {
  return {
    sampleFrameTimes: () => [],
    measureResponse(commit) {
      commit();
      return opts.responseMs;
    },
    readMemoryBytes: () => opts.memoryBytes,
  };
}

describe('collect* over a mock sampler', () => {
  it('collectResponses runs the commit N times and gathers N samples', () => {
    let commits = 0;
    const sampler = fakeSampler({ responseMs: 25, memoryBytes: 1000 });
    const samples = collectResponses(sampler, () => (commits += 1), 5);
    expect(commits).toBe(5);
    expect(samples).toEqual([25, 25, 25, 25, 25]);
  });

  it('collectMemory reads the sampler N times', () => {
    const sampler = fakeSampler({ responseMs: 25, memoryBytes: 2048 });
    expect(collectMemory(sampler, 3)).toEqual([2048, 2048, 2048]);
  });
});
