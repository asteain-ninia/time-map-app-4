// アプリで 1 つだけの診断ログを作り、起動の記録と、React の外のエラーの捕捉をつなぐ（FR-117）。

import { useEffect, useMemo, useRef } from 'react';
import type { DomainRoot } from '../consistency-context';
import type { createSessionStore } from '../state/store';
import { formatTimePoint } from '../timeline/time-display';
import { INTERNAL_ERROR_MESSAGE } from '../../domain/internal-error-messages';
import { setUnexpectedCommitErrorReporter } from '../rejection-of-throw';
import { ERROR_ORIGIN, ERROR_SEVERITY, handleError } from './errors';
import { ERROR_HANDLING_STRINGS } from './strings';
import {
  DiagnosticLogger,
  logSessionStart,
  resolveDiagnosticLogSink,
  wireGlobalErrorHandlers,
} from './index';

export function useDiagnosticLogger(store: ReturnType<typeof createSessionStore<DomainRoot>>): DiagnosticLogger {
  // IPC の口が無いとき（単体テスト）は、ファイルへ書かずメモリだけになる。
  const logger = useMemo(() => {
    const sink = resolveDiagnosticLogSink(globalThis);
    return new DiagnosticLogger(sink !== undefined ? { sink } : {});
  }, []);

  // 起動の印。StrictMode の二重の実行で 2 件にならないように、ref で防ぐ。
  const sessionMarkedRef = useRef(false);
  useEffect(() => {
    if (sessionMarkedRef.current) return;
    sessionMarkedRef.current = true;
    logSessionStart(logger, {
      version: __APP_VERSION__,
      contextTimeLabel: formatTimePoint(store.getState().currentTime),
    });
  }, [logger, store]);

  // 後片付けで外さないと、作り直しのたびに二重に付く。
  useEffect(() => {
    const uninstall = wireGlobalErrorHandlers(window, {
      logger,
      contextTimeLabel: () => formatTimePoint(store.getState().currentTime),
    });
    const uninstallCommit = setUnexpectedCommitErrorReporter((cause) => {
      handleError(logger, {
        origin: ERROR_ORIGIN.DomainRejection,
        severity: ERROR_SEVERITY.Unrecoverable,
        message: INTERNAL_ERROR_MESSAGE,
        cause,
        contextSummary: ERROR_HANDLING_STRINGS.commitContext,
        contextTime: formatTimePoint(store.getState().currentTime),
      });
    });
    return () => {
      uninstallCommit();
      uninstall();
    };
  }, [logger, store]);

  return logger;
}
