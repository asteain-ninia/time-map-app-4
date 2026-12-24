// 確定の計算を 1 本だけ走らせる口（B490）。部品を通した動きは EditProcessHost.test.tsx が見る。
import { describe, expect, it, vi } from 'vitest';

import { PROCESS_STATUS, type ProcessResult } from '../../domain/consistency';
import type { ProgressRequest } from './process-progress';
import { ProcessRun } from './useProcessRun';

const RESULT: ProcessResult<string> = { status: PROCESS_STATUS.Rejected, kind: 'constraint-violation', message: '結果' };

describe('ProcessRun', () => {
  it('走っている間は 2 本目を始めず、前提が変わっていたら結果を渡さない', () => {
    let current = true;
    let request: ProgressRequest<string> | null = null;
    const finished = vi.fn();
    const second = vi.fn();
    const run = new ProcessRun<string>(() => undefined);
    run.start((r) => { request = r; }, { isCurrent: () => current, onFinished: finished });
    run.start(second, { isCurrent: () => true, onFinished: finished });
    expect(second).not.toHaveBeenCalled();
    current = false;
    request!.onFinished(RESULT);
    request!.onFinished(RESULT);
    expect(finished.mock.calls).toEqual([[undefined]]);
    expect(run.current).toBeNull();
  });
});
