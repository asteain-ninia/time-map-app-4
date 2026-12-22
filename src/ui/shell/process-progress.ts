// A cooperative runner over the same pure U13 steps used by synchronous callers.
// A quick confirmation finishes in the same turn without ever publishing progress.
// After the threshold, yield a paint + macrotask at safe step boundaries only.
import type { ProcessProgress, ProcessResult, ProcessSteps } from '../../domain/consistency';
import { defaultCommitScheduler, type CommitScheduler } from './useDeferredCommit';
import { PROCESS_PROGRESS_STRINGS } from './strings';

export const PROGRESS_DELAY_MS = 120;
const FRAME_BUDGET_MS = 16;

export interface ProgressRequest<S> {
  /** Must cover the caller's lifetime, input and current project/time. */
  readonly isCurrent: () => boolean;
  readonly onProgress: (progress: ProcessProgress) => void;
  /** undefined means the captured operation became stale; no result may be applied. */
  readonly onFinished: (result: ProcessResult<S> | undefined) => void;
}

export interface StepRunnerOptions<T> {
  readonly isCurrent: () => boolean;
  readonly onProgress: (stage: ProcessProgress) => void;
  readonly onFinished: (result: T | undefined) => void;
  readonly onError: (error: unknown) => void;
  readonly now?: () => number;
  readonly schedule?: CommitScheduler;
}

export function runProcessSteps<T>(steps: ProcessSteps<T>, options: StepRunnerOptions<T>): void {
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? defaultCommitScheduler;
  const started = now();
  let lastPaint = started;
  let visible = false;
  let lastStage: ProcessProgress['stage'] | undefined;
  let finished = false;
  // A result and its delivery happen in ONE task: no asynchronous gap between
  // the final freshness check and the user's normal atomic commit callback.
  const finish = (result: T | undefined): void => {
    if (finished) return;
    finished = true;
    options.onFinished(result);
  };
  const failed = (error: unknown): void => {
    if (finished) return;
    finished = true;
    if (options.isCurrent()) options.onError(error);
    else options.onFinished(undefined);
  };
  const advance = (): void => {
    if (finished) return;
    while (options.isCurrent()) {
      let next: IteratorResult<ProcessProgress, T>;
      try {
        next = steps.next();
      } catch (error) {
        failed(error);
        return;
      }
      if (next.done) {
        finish(options.isCurrent() ? next.value : undefined);
        return;
      }
      const t = now();
      if ((!visible && t - started >= PROGRESS_DELAY_MS) ||
          (visible && (t - lastPaint >= FRAME_BUDGET_MS ||
            (next.value.stage === 'command' && lastStage !== 'command')))) {
        visible = true;
        lastStage = next.value.stage;
        options.onProgress(next.value);
        try {
          schedule(() => {
            lastPaint = now();
            advance();
          });
        } catch (error) {
          if (finished) throw error;
          failed(error);
        }
        return;
      }
    }
    finish(undefined);
  };
  advance();
}

// Numbers describe the CURRENT real slice/round, never a fabricated overall percent.
export function processProgressText(stage: ProcessProgress): string {
  const strings = PROCESS_PROGRESS_STRINGS;
  switch (stage.stage) {
    case 'prepare': return strings.prepare;
    case 'time': return strings.time;
    case 'constraints': return strings.constraints;
    case 'detect': {
      const action = stage.part === 'scope' ? strings.scope
        : stage.part === 'shapes' ? strings.shapes
        : stage.part === 'compare' ? strings.compare : strings.overlaps;
      return stage.slice === undefined ? strings.detect(action)
        : strings.slice(action, stage.slice.current, stage.slice.total);
    }
    case 'trim': return strings.trim(stage.round, stage.current, stage.total);
    case 'final-check': return strings.finalCheck;
    case 'command': return strings.command;
  }
}
