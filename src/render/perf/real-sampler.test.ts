// U42 — the REAL sampler is a valid PerfSampler in a real (Node test) environment.
//
// We cannot assert wall-clock 60FPS in CI (machine-dependent — that is exactly
// why判定 uses percentiles), so this proves the采取 SHAPE: frame times are
// recorded per frame, a commit is timed, and memory reads a non-negative byte
// count via the defensive fallback (process.memoryUsage in Node).

import { describe, it, expect } from 'vitest';

import { createRealSampler } from './real-sampler';

describe('createRealSampler', () => {
  it('sampleFrameTimes runs the action per frame and returns one time per frame', () => {
    const sampler = createRealSampler();
    let calls = 0;
    const times = sampler.sampleFrameTimes(() => (calls += 1), 5);
    expect(calls).toBe(5);
    expect(times).toHaveLength(5);
    for (const t of times) expect(t).toBeGreaterThanOrEqual(0);
  });

  it('measureResponse times the commit and runs it exactly once', () => {
    const sampler = createRealSampler();
    let ran = 0;
    const ms = sampler.measureResponse(() => (ran += 1));
    expect(ran).toBe(1);
    expect(ms).toBeGreaterThanOrEqual(0);
  });

  it('readMemoryBytes returns a non-negative byte count (defensive fallback)', () => {
    const sampler = createRealSampler();
    const bytes = sampler.readMemoryBytes();
    expect(bytes).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(bytes)).toBe(true);
  });
});
