// メインプロセスで受け止められなかったエラーと、画面側のプロセスの停止を、診断ログの記録に変える
// （FR-117）。画面側のエラーは `src/ui/discovery/global-handlers.ts` が記録する。
//
// 記録は `uncaughtExceptionMonitor` で行い、アプリの動きを変えない。`unhandledRejection` は、
// 購読しなくてもアプリは止まらず、標準エラー出力に警告が出るだけなので、購読して記録に替える。
//
// 受け止められなかった例外の知らせは、Electron の標準では英語の題名と呼び出し履歴を出す。`uncaughtException` を
// 購読すると標準の知らせは出なくなり、アプリはそのまま動き続けるので、同じ知らせを日本語で出す（B916）。

import type { DiagnosticLogRecord } from '../ipc/contract';
import { errorText } from '../io/write-failure';
import { SHELL_MAIN_STRINGS } from './strings';

/** `process` のうち、ここで使う部分だけ。 */
export interface ProcessErrorSource {
  on(event: 'uncaughtExceptionMonitor' | 'unhandledRejection', listener: (error: unknown) => void): unknown;
}

function errorRecord(message: string, error: unknown, now: number): DiagnosticLogRecord {
  const cause = (error instanceof Error ? error.stack : undefined) ?? errorText(error);
  return { level: 'error', message, recordedAtMs: now, context: { cause } };
}

/** メインプロセスのエラーを `write` へ渡す。起動時に 1 回だけ呼ぶ。 */
export function installProcessErrorLog(
  source: ProcessErrorSource,
  write: (record: DiagnosticLogRecord) => void,
  now: () => number,
): void {
  source.on('uncaughtExceptionMonitor', (error) => {
    write(errorRecord(SHELL_MAIN_STRINGS.logMainException, error, now()));
  });
  source.on('unhandledRejection', (error) => {
    write(errorRecord(SHELL_MAIN_STRINGS.logMainRejection, error, now()));
  });
}

/** 受け止められなかった例外を、日本語の題名と本文で `show` に知らせる。元の文は診断ログにだけ残る。 */
export function installUncaughtExceptionNotice(
  source: { on(event: 'uncaughtException', listener: () => void): unknown },
  show: (title: string, message: string) => void,
): void {
  source.on('uncaughtException', () => show(SHELL_MAIN_STRINGS.uncaughtTitle, SHELL_MAIN_STRINGS.uncaughtMessage));
}

/** 画面側のプロセスが止まったときの記録。正常な終了では undefined を返す。 */
export function rendererGoneRecord(
  details: { readonly reason: string; readonly exitCode: number },
  now: number,
): DiagnosticLogRecord | undefined {
  if (details.reason === 'clean-exit') return undefined;
  return {
    level: 'error',
    message: SHELL_MAIN_STRINGS.logRendererGone,
    recordedAtMs: now,
    context: { cause: `${details.reason} (${details.exitCode})` },
  };
}
