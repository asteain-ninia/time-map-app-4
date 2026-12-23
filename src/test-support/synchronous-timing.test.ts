import { describe, expect, it } from 'vitest';
import { measureSynchronous, minimumSynchronousCost } from './synchronous-timing';

describe('同期処理の速さの検査', () => {
  it('実行待ちが加わった場合だけ、同じ上限でCPUの実行時間を読む', () => {
    expect(minimumSynchronousCost([{ wallMs: 82, cpuMs: 40 }, { wallMs: 91, cpuMs: 48 }])).toBeLessThan(60);
    expect(minimumSynchronousCost([{ wallMs: 82, cpuMs: 64 }, { wallMs: 91, cpuMs: 67 }])).toBeGreaterThanOrEqual(60);
    // 補助スレッドの費用が含まれてCPU時間が大きくても、実際に速い処理を拒まない。
    expect(minimumSynchronousCost([{ wallMs: 42, cpuMs: 75 }])).toBe(42);
  });

  it('0や不正なCPU時計で、遅かった処理を合格させない', () => {
    expect(minimumSynchronousCost([{ wallMs: 75, cpuMs: 0 }, { wallMs: 80, cpuMs: NaN }, { wallMs: 85, cpuMs: -1 }])).toBe(75);
    expect(minimumSynchronousCost([])).toBe(Infinity);
  });

  it('暖機は検査の回数と別に行い、測る処理を省かない', () => {
    let calls = 0;
    const measured = measureSynchronous(() => { calls++; }, 3, 7);
    expect(calls).toBe(10);
    expect(measured).toHaveLength(7);
    expect(measured.every(s => s.wallMs >= 0 && s.cpuMs >= 0)).toBe(true);
  });
});
