// E2E 専用: メインプロセスのモジュール変数を参照するためのインターフェース。
//
// E2E テストで起動を使い回す e2e/shared-launch.ts は、検査の終わりに「本体に何か残っていないか」を
// 起動直後と比べる。`currentDocumentPath` のようなモジュール変数は `app.evaluate` から
// 参照できないため、合成ルートが E2E_TEST=1 のときだけここへ読み取り口を設置する。
//
// 参照するのはメインプロセス内の大域変数だけであり、プリロードにもレンダラーにも公開しない。
// 本番（E2E_TEST 未設定）では呼ばれないため、何も追加されない。
// 変更を行う操作は自動保存のタイマーを再設定する 1 つだけで、本番の経路である scheduler.reconfigure
// をそのまま呼ぶ。

import type { CloseGuardHubState } from './close-guard';

/** 大域変数の名前。`e2e/shared-launch.ts` が同じ名前で参照する。 */
export const E2E_MAIN_PROBE_KEY = '__E2E_MAIN_PROBE__';

/**
 * {@link E2eMainProbe.read} の戻り値。起動直後との差分を比べるため、値は JSON 化できるものに限る。
 */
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
  /** 自動保存のタイマーを現在時刻から数え直し、再起動した直後と同じ位相にする。 */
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
