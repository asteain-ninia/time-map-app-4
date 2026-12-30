// アプリで 1 つだけの診断ログを作り、起動の記録と、React の外のエラーの捕捉をつなぐ（FR-117）。

import { useEffect, useMemo, useRef } from 'react';
import type { DomainRoot } from '../consistency-context';
import type { createSessionStore } from '../state/store';
import { formatTimePoint } from '../timeline/time-display';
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
    return uninstall;
  }, [logger, store]);

  return logger;
}
