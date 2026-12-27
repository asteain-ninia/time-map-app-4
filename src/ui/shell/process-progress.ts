// A cooperative runner over the same pure U13 steps used by synchronous callers.
// A quick confirmation finishes in the same turn without ever publishing progress.
// After the threshold, yield a paint + macrotask at safe step boundaries only.
import type { ProcessProgress, ProcessResult } from '../../domain/consistency';
import { defaultCommitScheduler, type CommitScheduler } from './useDeferredCommit';
import { PROCESS_PROGRESS_STRINGS } from './strings';

export const PROGRESS_DELAY_MS = 120;
const FRAME_BUDGET_MS = 16;

/**
 * 進行状況を画面に表示しない計算の、1 区切りの時間。区切りごとの時間の目安は 10ms で、GC の停止などで 1 ステップが
 * 長くなる分の余裕を残してある。これより短くしても、10ms を超える区切りの回数は減らず、完了までのフレーム数だけが
 * 増える（`docs/現状.md` の B324 の残り）。
 */
export const BACKGROUND_SLICE_MS = 6;

/** 譲る間隔。省くと確定の計算の値（最初は {@link PROGRESS_DELAY_MS} 譲らずに走り、その後は 1 コマごと）。 */
export interface StepPace {
  /** 始めてから最初に譲るまでの時間。 */
  readonly firstMs: number;
  /** その後の 1 区切りの長さ。 */
  readonly sliceMs: number;
}

export interface ProgressRequest<S> {
  /** Must cover the caller's lifetime, input and current project/time. */
  readonly isCurrent: () => boolean;
  readonly onProgress: (progress: ProcessProgress) => void;
  /** undefined means the captured operation became stale; no result may be applied. */
  readonly onFinished: (result: ProcessResult<S> | undefined) => void;
}

export interface StepRunnerOptions<T, P = ProcessProgress> {
  readonly isCurrent: () => boolean;
  readonly onProgress: (stage: P) => void;
  readonly onFinished: (result: T | undefined) => void;
  readonly onError: (error: unknown) => void;
  readonly now?: () => number;
  readonly schedule?: CommitScheduler;
  readonly pace?: StepPace;
}

/** 確定の計算の列（`ProcessSteps<T>`）のほか、区切りで段を言わない列（`Generator<void, T, void>`）も同じ回し方で進める。 */
export function runProcessSteps<T, P extends ProcessProgress | void = ProcessProgress>(
  steps: Generator<P, T, void>,
  options: StepRunnerOptions<T, P>,
): void {
  const now = options.now ?? (() => performance.now());
  const schedule = options.schedule ?? defaultCommitScheduler;
  const firstMs = options.pace?.firstMs ?? PROGRESS_DELAY_MS;
  const sliceMs = options.pace?.sliceMs ?? FRAME_BUDGET_MS;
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
      let next: IteratorResult<P, T>;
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
      const stage = typeof next.value === 'object' ? next.value.stage : undefined;
      if ((!visible && t - started >= firstMs) ||
          (visible && (t - lastPaint >= sliceMs ||
            (stage === 'command' && lastStage !== 'command')))) {
        visible = true;
        lastStage = stage;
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

/**
 * 進行状況を画面に表示しない計算を、区切りごとに描画へ処理を譲りながら最後まで進める（ファイルを開いた後の通知の
 * 計算）。確定の計算と違い、最初の 1 ステップも画面を 1 フレーム描画させてから始め、どの区切りも
 * {@link BACKGROUND_SLICE_MS} で処理を譲るため、実行中も操作は止まらない。`isCurrent` が偽になったら次の区切りで
 * 停止し、`onFinished` には `undefined` を渡す。計算が投げた例外は `onError` に渡す（`isCurrent` が偽なら渡さない）。
 */
export function runBackgroundSteps<T>(
  steps: Generator<void, T, void>,
  options: Omit<StepRunnerOptions<T, void>, 'onProgress' | 'pace'>,
): void {
  const schedule = options.schedule ?? defaultCommitScheduler;
  schedule(() => {
    runProcessSteps(steps, {
      ...options,
      onProgress: () => undefined,
      pace: { firstMs: BACKGROUND_SLICE_MS, sliceMs: BACKGROUND_SLICE_MS },
    });
  });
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
        : strings.slice(action, stage.slice.current, stage.slice.total, stage.pairs);
    }
    case 'trim': return strings.trim(stage.round, stage.current, stage.total);
    case 'final-check': return strings.finalCheck;
    case 'command': return strings.command;
  }
}
