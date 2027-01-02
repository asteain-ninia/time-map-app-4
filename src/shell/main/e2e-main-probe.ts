// E2E だけで、メインプロセスの変数を読めるようにする。
//
// E2E は 1 つのアプリを使い回すので（`e2e/shared-launch.ts`）、テストの終わりに、
// 何か残っていないかを起動した直後と比べる。`E2E_TEST=1` のときだけメインプロセスの大域変数に置き、
// preload にも画面にも見せない。変える操作は、自動保存のタイマーの再設定だけ。

import type { CloseGuardHubState } from './close-guard';

/** 大域変数の名前。`e2e/shared-launch.ts` が同じ名前で参照する。 */
export const E2E_MAIN_PROBE_KEY = '__E2E_MAIN_PROBE__';

/** {@link E2eMainProbe.read} の結果。起動した直後と比べるので、JSON にできる値だけにする。 */
export interface E2eMainState {
  readonly currentDocumentPath: string | null;
  readonly pendingLoadPath: string | null;
  readonly loadCommitCount: number;
  readonly issuedBackupCount: number;
  readonly restoredSourcePath: string | null;
  readonly backupSourceCandidate: string | null;
  readonly backupFeatureMemoSize: number;
  readonly trustedSenderCount: number;
  readonly autoSaveIntervalMs: number;
  readonly autoSaveRunning: boolean;
  readonly maxGenerations: number | null;
  readonly closeGuard: CloseGuardHubState;
}

export interface E2eMainProbe {
  readonly read: () => E2eMainState;
  /** 自動保存のタイマーを現在時刻から数え直し、再起動した直後と同じタイミングにする。 */
  readonly rearmAutoSaveTimer: () => void;
}

export function installE2eMainProbe(host: object, probe: E2eMainProbe): void {
  Object.defineProperty(host, E2E_MAIN_PROBE_KEY, {
    value: Object.freeze(probe),
    enumerable: false,
    configurable: false,
    writable: false,
  });
}
