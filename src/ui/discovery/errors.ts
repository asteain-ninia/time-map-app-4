// エラーを、利用者への通知と診断ログへ変換する共通の経路（FR-115 / FR-117）。

import { DiagnosticLogger, LOG_LEVEL, type LogContext } from './log';
import { ERROR_HANDLING_STRINGS } from './strings';

/** エラーが起きた経路。 */
export const ERROR_ORIGIN = {
  Render: 'render',
  Async: 'async',
  /** React の外のイベントの処理。 */
  Event: 'event',
  Ipc: 'ipc',
  Io: 'io',
  /** 例外でなく、ドメインの処理が断ったもの。 */
  DomainRejection: 'domainRejection',
} as const;

export type ErrorOrigin = (typeof ERROR_ORIGIN)[keyof typeof ERROR_ORIGIN];

/** 利用者が直せるか。直せないものには「開発者へ報告してください」を付ける（FR-115）。 */
export const ERROR_SEVERITY = {
  Recoverable: 'recoverable',
  Unrecoverable: 'unrecoverable',
} as const;

export type ErrorSeverity =
  (typeof ERROR_SEVERITY)[keyof typeof ERROR_SEVERITY];

export interface UserNotification {
  readonly origin: ErrorOrigin;
  readonly severity: ErrorSeverity;
  readonly message: string;
}

export interface ErrorInput {
  readonly origin: ErrorOrigin;
  readonly severity: ErrorSeverity;
  /** 利用者が直せるエラーなら、直し方を書く。報告の案内は自動で付くので書かない。 */
  readonly message: string;
  readonly cause?: unknown;
  /** 操作の要約。企画の中身は書かない（FR-117）。 */
  readonly contextSummary?: string;
  /** 作中の時刻（表示用の文字列）。 */
  readonly contextTime?: string;
}

export function describeCause(cause: unknown): string {
  if (cause instanceof Error) {
    return cause.stack ?? `${cause.name}: ${cause.message}`;
  }
  if (typeof cause === 'string') return cause;
  try {
    return JSON.stringify(cause);
  } catch {
    return String(cause);
  }
}

export function buildUserMessage(
  severity: ErrorSeverity,
  coreMessage: string,
): string {
  if (severity === ERROR_SEVERITY.Recoverable) {
    return coreMessage;
  }
  // 案内を 2 回付けない。
  return coreMessage.includes(ERROR_HANDLING_STRINGS.reportHint)
    ? coreMessage
    : `${coreMessage} ${ERROR_HANDLING_STRINGS.reportHint}`;
}

export function handleError(
  logger: DiagnosticLogger,
  input: ErrorInput,
): UserNotification {
  const message = buildUserMessage(input.severity, input.message);

  const context: LogContext = {
    ...(input.contextTime !== undefined ? { contextTime: input.contextTime } : {}),
    ...(input.contextSummary !== undefined ? { summary: input.contextSummary } : {}),
    ...(input.cause !== undefined ? { cause: describeCause(input.cause) } : {}),
  };

  const level =
    input.severity === ERROR_SEVERITY.Recoverable
      ? LOG_LEVEL.Warning
      : LOG_LEVEL.Error;
  logger.log(level, message, context);

  return {
    origin: input.origin,
    severity: input.severity,
    message,
  };
}

export function handleRenderError(
  logger: DiagnosticLogger,
  cause: unknown,
  contextTime?: string,
): UserNotification {
  return handleError(logger, {
    origin: ERROR_ORIGIN.Render,
    severity: ERROR_SEVERITY.Unrecoverable,
    message: `${ERROR_HANDLING_STRINGS.unexpectedLead}`,
    cause,
    contextSummary: ERROR_HANDLING_STRINGS.fallbackTitle,
    ...(contextTime !== undefined ? { contextTime } : {}),
  });
}
