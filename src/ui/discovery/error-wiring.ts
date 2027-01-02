// React の外で起きたエラーを、診断ログと利用者への通知へつなぐ。

import type { UserNotification } from './errors';
import {
  installGlobalErrorHandlers,
  type ErrorEventTarget,
} from './global-handlers';
import type { DiagnosticLogger } from './log';

export interface GlobalErrorWiringOptions {
  readonly logger: DiagnosticLogger;
  readonly contextTimeLabel?: () => string;
  /** 通知の出し先。省略すると `globalThis.alert`。 */
  readonly notify?: (message: string) => void;
}

function alertNotify(message: string): void {
  if (typeof globalThis.alert === 'function') globalThis.alert(message);
}

/** ウィンドウのエラー捕捉を登録する。返り値で解除しないと、作り直しのたびに二重に登録される。 */
export function wireGlobalErrorHandlers(
  target: ErrorEventTarget,
  options: GlobalErrorWiringOptions,
): () => void {
  const notify = options.notify ?? alertNotify;
  return installGlobalErrorHandlers(target, {
    logger: options.logger,
    onError: (notification: UserNotification) => notify(notification.message),
    ...(options.contextTimeLabel !== undefined
      ? { contextTimeLabel: options.contextTimeLabel }
      : {}),
  });
}
