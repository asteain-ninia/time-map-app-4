// アプリで 1 つだけの診断ログを作り、起動の記録と、React の外のエラーの捕捉をつなぐ hook（FR-117）。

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
  // U41 INTEGRATION (FR-117, 教訓 5.7 合成ルートの結線漏れ): the single shared
  // {@link DiagnosticLogger}. Both the non-React global handlers (below) and the
  // React {@link ErrorBoundary} (wrapping the shell) record through THIS one logger,
  // so an error caught on any path lands in one diagnostics buffer (単一真実源).
  //
  // FILE PERSISTENCE 結線 (FR-117 / 教訓 5.7): attach the shell file-sink so each
  // recorded entry is also appended to a LOCAL JSONL file via U15's typed IPC — the
  // logger was previously built with NO sink, so warnings the user saw on real
  // hardware left no on-disk trace. `resolveDiagnosticLogSink` returns undefined when
  // the `timeMapApi` bridge is absent (vitest/jsdom), so tests stay memory-only.
  const logger = useMemo(() => {
    const sink = resolveDiagnosticLogSink(globalThis);
    return new DiagnosticLogger(sink !== undefined ? { sink } : {});
  }, []);

  // SESSION START MARKER (FR-117): record ONE info entry (app version + real time)
  // at startup so a diagnostic log file opens with a session boundary the user can
  // correlate. Routed through the SAME logger → file sink. The ref guard keeps a dev
  // StrictMode double-mount from double-logging (教訓 5.2 全経路で一貫).
  const sessionMarkedRef = useRef(false);
  useEffect(() => {
    if (sessionMarkedRef.current) return;
    sessionMarkedRef.current = true;
    logSessionStart(logger, {
      version: __APP_VERSION__,
      contextTimeLabel: formatTimePoint(store.getState().currentTime),
    });
  }, [logger, store]);

  // FR-117 ROOT FIX — install the window-level (non-React) error handlers ONCE at
  // startup. installGlobalErrorHandlers (unhandledrejection / error 捕捉) had no
  // production caller, so void-ed IPC/IO rejections were silent (教訓 5.7). We wire
  // it here to the SAME logger and route each caught error's message to the EXISTING
  // notification surface (globalThis.alert — the sink FileOpsController.notify uses),
  // introducing NO new toast UI (§7.4 非目標). The uninstall runs on cleanup so a
  // re-mount (StrictMode double-invoke in dev) never leaks / double-installs listeners
  // (教訓 5.2 全経路で破棄). The作中時刻 for the log context is the live現在時刻 rendered
  // through U21 の `formatTimePoint`（「紀元前27年」等。件数でも本文でもない非機微な値。
  // 教訓 5.15 — 記録時刻＝実時間とは別のフィールドに入る）.
  useEffect(() => {
    const uninstall = wireGlobalErrorHandlers(window, {
      logger,
      contextTimeLabel: () => formatTimePoint(store.getState().currentTime),
    });
    return uninstall;
  }, [logger, store]);

  return logger;
}
