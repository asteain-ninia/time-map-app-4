import { describe, expect, it, vi } from 'vitest';
import type { ProcessSteps } from '../../domain/consistency';
import { BACKGROUND_SLICE_MS, processProgressText, runBackgroundSteps, runProcessSteps } from './process-progress';

describe('cooperative progress runner', () => {
  function fixture() {
    let time = 0;
    let current = true;
    const queued: (() => void)[] = [];
    const finished = vi.fn();
    const progress = vi.fn();
    const error = vi.fn();
    const opts = {
      now: () => time, schedule: (run: () => void) => queued.push(run),
      isCurrent: () => current, onProgress: progress, onFinished: finished, onError: error,
    };
    return { queued, finished, progress, error, opts,
      advanceTime: (ms: number) => { time += ms; }, invalidate: () => { current = false; } };
  }

  it('quick synchronous confirmation never paints progress or schedules work', () => {
    const f = fixture();
    function* steps(): ProcessSteps<number> {
      yield { stage: 'prepare' };
      f.advanceTime(50);
      yield { stage: 'detect', slice: { current: 1, total: 1 } };
      f.advanceTime(50);
      return 42;
    }
    runProcessSteps(steps(), f.opts);
    expect(f.finished).toHaveBeenCalledTimes(1); expect(f.finished).toHaveBeenCalledWith(42);
    expect(f.progress).not.toHaveBeenCalled();
    expect(f.queued).toEqual([]);
  });

  it('重なりの計算では、断面の番号の後に、調べている組の番号と数を出す', () => {
    const slice = { current: 1, total: 5 };
    expect(processProgressText({ stage: 'detect', slice, part: 'overlaps', pairs: { current: 120, total: 846 } }))
      .toContain('（断面 1/5、120/846組）');
    expect(processProgressText({ stage: 'detect', slice, part: 'overlaps' })).toContain('（断面 1/5）');
  });

  it('reports real stages, waits for each paint and delivers only the finished result', () => {
    const f = fixture();
    const stepRan = vi.fn();
    function* steps(): ProcessSteps<number> {
      yield { stage: 'prepare' };
      f.advanceTime(120);
      yield { stage: 'detect', slice: { current: 1, total: 2 }, part: 'shapes' };
      stepRan();
      f.advanceTime(20);
      yield { stage: 'trim', round: 2, current: 1, total: 3 };
      stepRan();
      f.advanceTime(20);
      yield { stage: 'final-check' };
      return 42;
    }
    runProcessSteps(steps(), f.opts);
    expect(f.progress.mock.calls[0]?.[0]).toMatchObject({ stage: 'detect', slice: { current: 1, total: 2 } });
    expect(stepRan).not.toHaveBeenCalled();
    expect(f.finished).not.toHaveBeenCalled();
    f.queued.shift()!();
    expect(processProgressText(f.progress.mock.calls[1]![0])).toContain('2巡目 1/3件');
    expect(stepRan).toHaveBeenCalledTimes(1);
    f.queued.shift()!();
    expect(f.progress.mock.calls[2]?.[0]).toEqual({ stage: 'final-check' });
    expect(f.finished).not.toHaveBeenCalled();
    const resume = f.queued.shift()!;
    resume();
    resume();
    expect(f.finished).toHaveBeenCalledTimes(1); expect(f.finished).toHaveBeenCalledWith(42);
  });

  it('invalidates before resuming, without running another step or delivering a command', () => {
    const f = fixture();
    const command = vi.fn();
    function* steps(): ProcessSteps<number> {
      yield { stage: 'prepare' };
      f.advanceTime(130);
      yield { stage: 'command' };
      command();
      return 42;
    }
    runProcessSteps(steps(), f.opts);
    f.invalidate();
    f.queued.shift()!();
    expect(command).not.toHaveBeenCalled();
    expect(f.finished).toHaveBeenCalledTimes(1); expect(f.finished).toHaveBeenCalledWith(undefined);
  });

  it('reports a late stage failure and does not deliver a result', () => {
    const f = fixture();
    const error = new Error('fault');
    function* steps(): ProcessSteps<number> {
      yield { stage: 'prepare' };
      f.advanceTime(130);
      yield { stage: 'detect' };
      throw error;
    }
    runProcessSteps(steps(), f.opts);
    f.queued.shift()!();
    expect(f.error).toHaveBeenCalledTimes(1); expect(f.error).toHaveBeenCalledWith(error);
    expect(f.finished).not.toHaveBeenCalled();
  });
});

describe('進行を画面に出さない計算（B324）', () => {
  function fixture() {
    let time = 0;
    let current = true;
    const queued: (() => void)[] = [];
    const finished = vi.fn();
    const error = vi.fn();
    const ran: number[] = [];
    /** 1 歩が `stepMs` かかる計算。歩いた番号を `ran` に残す。 */
    function* steps(count: number, stepMs: number): Generator<void, string, void> {
      for (let i = 0; i < count; i += 1) {
        ran.push(i);
        time += stepMs;
        yield;
      }
      return 'done';
    }
    const opts = {
      now: () => time, schedule: (run: () => void) => { queued.push(run); },
      isCurrent: () => current, onFinished: finished, onError: error,
    };
    return { queued, finished, error, ran, steps, opts, invalidate: () => { current = false; } };
  }

  it('呼んだ実行の中では 1 歩も進めず、1 枚描かせてから始める', () => {
    const f = fixture();
    runBackgroundSteps(f.steps(3, 1), f.opts);
    expect(f.ran).toEqual([]);
    expect(f.queued).toHaveLength(1);
    f.queued.shift()!();
    expect(f.finished).toHaveBeenCalledTimes(1); expect(f.finished).toHaveBeenCalledWith('done');
  });

  it('どの区切りも決めた長さで画面へ譲り、最後に結果を 1 度だけ渡す', () => {
    const f = fixture();
    // 1 歩 2ms。6ms の区切りには 3 歩ずつ入る。
    runBackgroundSteps(f.steps(10, 2), f.opts);
    const perSlice: number[] = [];
    while (f.queued.length > 0) {
      const before = f.ran.length;
      f.queued.shift()!();
      perSlice.push(f.ran.length - before);
      expect(f.queued.length).toBeLessThanOrEqual(1);
    }
    expect(BACKGROUND_SLICE_MS).toBe(6);
    expect(perSlice).toEqual([3, 3, 3, 1]);
    expect(f.finished).toHaveBeenCalledTimes(1); expect(f.finished).toHaveBeenCalledWith('done');
    expect(f.error).not.toHaveBeenCalled();
  });

  it('始める前に古くなったら 1 歩も進めず、途中で古くなったら次の区切りで止まる。結果は渡さない', () => {
    const early = fixture();
    runBackgroundSteps(early.steps(10, 2), early.opts);
    early.invalidate();
    early.queued.shift()!();
    expect(early.ran).toEqual([]);
    expect(early.queued).toEqual([]);
    expect(early.finished).toHaveBeenCalledTimes(1); expect(early.finished).toHaveBeenCalledWith(undefined);

    const midway = fixture();
    runBackgroundSteps(midway.steps(10, 2), midway.opts);
    midway.queued.shift()!();
    expect(midway.ran).toEqual([0, 1, 2]);
    midway.invalidate();
    midway.queued.shift()!();
    expect(midway.ran).toEqual([0, 1, 2]);
    expect(midway.queued).toEqual([]);
    expect(midway.finished).toHaveBeenCalledTimes(1); expect(midway.finished).toHaveBeenCalledWith(undefined);
  });

  it('計算が投げた例外は受け口へ渡し、結果は渡さない', () => {
    const f = fixture();
    const fault = new Error('fault');
    function* failing(): Generator<void, string, void> {
      yield;
      throw fault;
    }
    runBackgroundSteps(failing(), f.opts);
    f.queued.shift()!();
    expect(f.error).toHaveBeenCalledTimes(1); expect(f.error).toHaveBeenCalledWith(fault);
    expect(f.finished).not.toHaveBeenCalled();
  });
});
