import { describe, expect, it } from 'vitest';
import { measureSynchronous, averageSynchronousCost } from './synchronous-timing';

describe('同期処理の速さの検査', () => {
  it('実行待ちが加わった場合だけ、同じ上限でCPUの実行時間を読む', () => {
    expect(averageSynchronousCost({ wallMs: 574, cpuMs: 280 }, 7)).toBe(40);
    expect(averageSynchronousCost({ wallMs: 574, cpuMs: 448 }, 7)).toBe(64);
    expect(averageSynchronousCost({ wallMs: 294, cpuMs: 525 }, 7)).toBe(42);
  });
  it('粗い時計の一番低い値だけで60msを超える処理を合格させない', () => {
    const quantized = [46.875, 62.5, 62.5, 62.5, 62.5, 78.125, 78.125];
    expect(Math.min(...quantized)).toBeLessThan(60);
    expect(averageSynchronousCost({ wallMs: 7 * 65, cpuMs: quantized.reduce((a,b)=>a+b,0) }, 7)).toBeGreaterThanOrEqual(60);
  });
  it('0や不正なCPU時計で、遅かった処理を合格させない', () => {
    for (const cpuMs of [0, NaN, -1]) expect(averageSynchronousCost({wallMs:525,cpuMs},7)).toBe(75);
    expect(averageSynchronousCost({wallMs:0,cpuMs:0},0)).toBe(Infinity);
  });
  it('暖機は検査の回数と別に行い、測る処理を省かない', () => {
    let calls = 0;
    const measured = measureSynchronous(() => { calls++; }, 3, 7);
    expect(calls).toBe(10);
    expect(measured.wallMs).toBeGreaterThanOrEqual(0);
    expect(measured.cpuMs).toBeGreaterThanOrEqual(0);
  });
});
