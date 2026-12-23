import { describe, expect, it, vi } from 'vitest';
import type { ProcessSteps } from '../../domain/consistency';
import { processProgressText, runProcessSteps } from './process-progress';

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
