// 診断ログを、IPC でローカルのファイルへ書く（FR-117）。外部へは送らない（FR-02）。

import { DiagnosticLogger, LOG_LEVEL, type LogEntry, type LogSink } from './log';
import type { TimeMapApi } from '../../shell/ipc/contract';
import { DIAGNOSTICS_TEXT } from './strings';

export const SESSION_START_MESSAGE = DIAGNOSTICS_TEXT.sessionStart;

export type DiagnosticLogAppendApi = Pick<TimeMapApi, 'appendLog'>;

/**
 * 失敗は同期の例外も Promise の失敗も握りつぶす。外へ漏らすと、エラーの捕捉 → ログ → ここ、の無限
 * ループになる。
 */
export function createDiagnosticLogSink(api: DiagnosticLogAppendApi): LogSink {
  return {
    write(entry: LogEntry): void {
      try {
        const result = api.appendLog(entry);
        if (result !== undefined && typeof result.then === 'function') {
          void result.catch(() => {});
        }
      } catch {
        // メモリの記録は済んでいるので、何もしない。
      }
    },
  };
}

/** IPC の口が無いとき（単体テスト）は `undefined` を返し、ログはメモリだけになる。 */
export function resolveDiagnosticLogSink(host: unknown): LogSink | undefined {
  const api = (host as { timeMapApi?: Partial<DiagnosticLogAppendApi> }).timeMapApi;
  if (api === undefined || typeof api.appendLog !== 'function') return undefined;
  return createDiagnosticLogSink(api as DiagnosticLogAppendApi);
}

/** 起動の印を 1 件記録する。 */
export function logSessionStart(
  logger: DiagnosticLogger,
  info: { readonly version: string; readonly contextTimeLabel?: string },
): LogEntry {
  return logger.log(LOG_LEVEL.Info, SESSION_START_MESSAGE, {
    summary: `version=${info.version}`,
    ...(info.contextTimeLabel !== undefined ? { contextTime: info.contextTimeLabel } : {}),
  });
}
