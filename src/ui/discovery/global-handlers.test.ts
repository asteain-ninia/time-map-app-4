import { describe, expect, it } from 'vitest';

import {
  ERROR_ORIGIN,
  type UserNotification,
} from './errors';
import {
  installGlobalErrorHandlers,
  type ErrorEventTarget,
  type GlobalErrorHandlerOptions,
} from './global-handlers';
import { DiagnosticLogger } from './log';

/** A minimal in-memory event target for testing window-level installation. */
function fakeTarget(): ErrorEventTarget & {
  emit(type: string, event: unknown): void;
} {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  return {
    addEventListener(type, listener) {
      const arr = listeners.get(type) ?? [];
      arr.push(listener);
      listeners.set(type, arr);
    },
    removeEventListener(type, listener) {
      const arr = listeners.get(type) ?? [];
      listeners.set(type, arr.filter((l) => l !== listener));
    },
    emit(type, event) {
      for (const l of listeners.get(type) ?? []) l(event);
    },
  };
}

function options(): GlobalErrorHandlerOptions & {
  notifications: UserNotification[];
} {
  const notifications: UserNotification[] = [];
  return {
    logger: new DiagnosticLogger({ clock: () => 0 }),
    onError: (n) => notifications.push(n),
    contextTimeLabel: () => '前27年',
    notifications,
  };
}

describe('installGlobalErrorHandlers (全経路網羅, 教訓 5.6)', () => {
  it('catches both window error and unhandledrejection paths', () => {
    const target = fakeTarget();
    const opts = options();
    const uninstall = installGlobalErrorHandlers(target, opts);

    target.emit('error', { error: new Error('sync boom') });
    target.emit('unhandledrejection', { reason: new Error('async boom') });

    expect(opts.notifications).toHaveLength(2);
    expect(opts.notifications[0]?.origin).toBe(ERROR_ORIGIN.Event);
    expect(opts.notifications[1]?.origin).toBe(ERROR_ORIGIN.Async);
    // 操作の要約だけ日本語にする。原因と作中時刻は失わない。
    const logs = opts.logger.snapshot();
    const eventLog = logs.find((entry) => entry.context.cause?.includes('sync boom') && !entry.context.cause.includes('async boom'));
    const asyncLog = logs.find((entry) => entry.context.cause?.includes('async boom'));
    expect(eventLog?.context.summary).toBe('画面の未処理エラー');
    expect(asyncLog?.context.summary).toBe('非同期処理の未処理エラー');
    expect(eventLog?.context.cause).toContain('Error: sync boom');
    expect(asyncLog?.context.cause).toContain('Error: async boom');
    // both recorded with the作中時刻 context (教訓 5.15)
    expect(opts.logger.snapshot()[0]?.context.contextTime).toBe('前27年');

    uninstall();
    target.emit('error', { error: new Error('after') });
    expect(opts.notifications).toHaveLength(2); // no new after uninstall
  });
});

