import { EventEmitter } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { installProcessErrorLog, rendererGoneRecord } from './process-error-log';
import { SHELL_MAIN_STRINGS } from './strings';

describe('メインプロセスのエラーを診断ログに残す（FR-117）', () => {
  it('どこでも受け止められなかった例外と、非同期処理の失敗を、元の文と一緒に残す', () => {
    const target = new EventEmitter();
    const write = vi.fn();
    installProcessErrorLog(target, write, () => 42);
    target.emit('uncaughtExceptionMonitor', new Error('boom'));
    target.emit('unhandledRejection', 'late failure');
    expect(write.mock.calls.map(([record]) => record)).toEqual([
      {
        level: 'error', message: SHELL_MAIN_STRINGS.logMainException, recordedAtMs: 42,
        context: { cause: expect.stringMatching(/boom[\s\S]*process-error-log\.test/) },
      },
      {
        level: 'error', message: SHELL_MAIN_STRINGS.logMainRejection, recordedAtMs: 42,
        context: { cause: 'late failure' },
      },
    ]);
    // 例外そのものの受け口は足さない。足すと Electron が知らせる標準の動きが無くなる。
    expect(target.listenerCount('uncaughtException')).toBe(0);
  });

  it('画面側のプロセスが止まった理由を残す。正常な終了では残さない', () => {
    expect(rendererGoneRecord({ reason: 'crashed', exitCode: 5 }, 7)).toEqual({
      level: 'error', message: SHELL_MAIN_STRINGS.logRendererGone, recordedAtMs: 7,
      context: { cause: 'crashed (5)' },
    });
    expect(rendererGoneRecord({ reason: 'clean-exit', exitCode: 0 }, 7)).toBeUndefined();
  });
});
