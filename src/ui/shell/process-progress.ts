// 長い計算を、画面の描画に譲りながら進める。すぐ終わる計算は、進み具合を出さずにその場で終える。
import type { ProcessProgress, ProcessResult } from '../../domain/consistency';
import { defaultCommitScheduler, type CommitScheduler } from './useDeferredCommit';
import { PROCESS_PROGRESS_STRINGS } from './strings';

export const PROGRESS_DELAY_MS = 120;
const FRAME_BUDGET_MS = 16;

/**
 * 進み具合を出さない計算の、1 区切りの時間（ミリ秒）。区切りの目安の 10ms に、GC などで延びる分
 * の余裕を残した値。これより短くしても長い区切りは減らず、完了までのフレーム数だけが増える。
 */
export const BACKGROUND_SLICE_MS = 6;

/**
 * 譲る間隔。省くと確定の計算の値になる（最初の {@link PROGRESS_DELAY_MS} は譲らず、その後は 1
 * コマごと）。
 */
export interface StepPace {
  /** 始めてから最初に譲るまでの時間。 */
  readonly firstMs: number;
  /** その後の 1 区切りの長さ。 */
  readonly sliceMs: number;
}

export interface ProgressRequest<S> {
  /** 呼び出し側の部品が残っていて、入力・プロジェクト・年も変わっていないか。 */
  readonly isCurrent: () => boolean;
  readonly onProgress: (progress: ProcessProgress) => void;
  /** undefined は、前提が変わって止めたことを示す。結果を使わない。 */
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

/** 進み具合を返さない計算（`Generator<void, T, void>`）も同じように進める。 */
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
  // 最後の確認と結果の受け渡しは、間を空けずに行う。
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
 * 進み具合を出さない計算を、区切りごとに描画へ譲りながら進める。最初の 1 歩も描画を待ってから
 * 始める。
 *
 * `isCurrent` が偽になったら次の区切りで止まり、`onFinished` に `undefined` を渡す。例外は
 * `onError` に渡す（`isCurrent` が偽なら渡さない）。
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

// 数字は、いまの段の実際の値。全体の割合ではない。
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
