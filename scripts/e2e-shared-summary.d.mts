// `e2e-shared-summary.mjs` が、起動のログから返す集計の型。
interface NotClosed {
  readonly test: string;
  readonly nextTest: string | null;
  readonly ownerFailed: boolean;
  readonly worker: number | null;
}

interface CloseFailed {
  readonly test: string;
  readonly owner: string;
  readonly error: string | null;
  readonly forced: boolean;
  readonly exited: boolean;
  readonly worker: number | null;
}

export declare function summarizeLaunchLog(text: string, runId: string): {
  readonly reused: number;
  readonly started: number;
  readonly leftByGroup: readonly (readonly [string, number])[];
  readonly notClosed: readonly NotClosed[];
  readonly closeFailed: readonly CloseFailed[];
  readonly problemCount: number;
};

export declare function exitCodeFor(status: number | null | undefined, problemCount: number): number;
