import { describe, expect, it, vi } from 'vitest';

import { asFeatureId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';

import { runEndHereGuarded } from './end-here-guard';

const f = asFeatureId('f');

describe('runEndHereGuarded（B156）', () => {
  it('板で止めたあとに年が動いても、押した時点で走り、入力を捨てる口と記録まで済んだかを取り次ぐ', () => {
    let proceed: ((discard: () => void) => boolean) | null = null;
    const run = vi.fn(() => true);
    const discard = vi.fn();
    const deps = {
      askBeforeChange: (_id: unknown, p: (discard: () => void) => boolean) => {
        proceed = p;
        return true;
      },
      existsAt: () => true,
      run,
      refuse: vi.fn(),
    };
    const runNow = vi.fn();
    runEndHereGuarded(deps, f, timePointYear(1500), runNow);
    expect(runNow).not.toHaveBeenCalled();
    expect((proceed as unknown as (discard: () => void) => boolean)(discard)).toBe(true);
    expect(run).toHaveBeenCalledWith(f, timePointYear(1500), discard);
  });

  it('押した時点に地物がもう居なければ走らせず、理由を言う', () => {
    let proceed: ((discard: () => void) => boolean) | null = null;
    const run = vi.fn();
    const refuse = vi.fn();
    runEndHereGuarded(
      { askBeforeChange: (_i, p) => ((proceed = p), true), existsAt: () => false, run, refuse },
      f,
      timePointYear(1500),
      vi.fn(),
    );
    expect((proceed as unknown as (discard: () => void) => boolean)(vi.fn())).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(refuse).toHaveBeenCalledWith(timePointYear(1500));
  });

  it('止めなければ、そのまま走る', () => {
    const runNow = vi.fn();
    runEndHereGuarded(
      { askBeforeChange: () => false, existsAt: () => true, run: vi.fn(), refuse: vi.fn() },
      f,
      timePointYear(1500),
      runNow,
    );
    expect(runNow).toHaveBeenCalledTimes(1);
  });
});
