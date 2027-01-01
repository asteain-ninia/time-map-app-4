// React の外（非同期・イベント・IPC）で起きた例外を捕まえる（FR-117）。

import {
  ERROR_ORIGIN,
  ERROR_SEVERITY,
  handleError,
  type ErrorOrigin,
  type UserNotification,
} from './errors';
import type { DiagnosticLogger } from './log';
import { ERROR_HANDLING_STRINGS } from './strings';

export interface ErrorEventTarget {
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export interface GlobalErrorHandlerOptions {
  readonly logger: DiagnosticLogger;
  readonly onError: (notification: UserNotification) => void;
  readonly contextTimeLabel?: () => string;
}

function notify(
  options: GlobalErrorHandlerOptions,
  origin: ErrorOrigin,
  cause: unknown,
  summary: string,
): void {
  const notification = handleError(options.logger, {
    origin,
    // ここへ来るのは想定外のエラー。利用者が直せるものは、呼び出し側が handleError を直接呼ぶ。
    severity: ERROR_SEVERITY.Unrecoverable,
    message: ERROR_HANDLING_STRINGS.unexpectedLead,
    cause,
    contextSummary: summary,
    ...(options.contextTimeLabel !== undefined
      ? { contextTime: options.contextTimeLabel() }
      : {}),
  });
  options.onError(notification);
}

/** 'error' と 'unhandledrejection' の両方を聞く。返り値で外す。 */
export function installGlobalErrorHandlers(
  target: ErrorEventTarget,
  options: GlobalErrorHandlerOptions,
): () => void {
  const onErrorEvent = (event: unknown): void => {
    const cause =
      typeof event === 'object' && event !== null && 'error' in event
        ? (event as { error: unknown }).error
        : event;
    notify(options, ERROR_ORIGIN.Event, cause, ERROR_HANDLING_STRINGS.windowErrorContext);
  };
  const onRejection = (event: unknown): void => {
    const cause =
      typeof event === 'object' && event !== null && 'reason' in event
        ? (event as { reason: unknown }).reason
        : event;
    notify(options, ERROR_ORIGIN.Async, cause, ERROR_HANDLING_STRINGS.unhandledRejectionContext);
  };

  target.addEventListener('error', onErrorEvent);
  target.addEventListener('unhandledrejection', onRejection);

  return () => {
    target.removeEventListener('error', onErrorEvent);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}

