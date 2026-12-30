// 終了確認の照会中にレンダラが再読み込みを始めた場合と、空の要求 ID の ACK を固定する。条件を
// 反転する変更を 1 つずつ試す検査（変異検査）で、既存の検査が検出できなかった箇所だけを
// 追加したもの。本体の挙動は変えていない。

import { describe, expect, it, vi } from 'vitest';

import {
  CLOSE_DECISION,
  createCloseGuardHub,
  type CloseGuardEnv,
  type CloseGuardWindowPorts,
} from './close-guard';
import { CLOSE_GUARD_LOG } from './close-guard-log';

function wired(newRequestId: () => string) {
  const sent: string[] = [];
  const logs: string[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 1;
  const env: CloseGuardEnv = {
    newRequestId,
    setTimer: (fn) => {
      const id = nextTimer;
      nextTimer += 1;
      timers.set(id, fn);
      return id;
    },
    clearTimer: (timer) => {
      timers.delete(timer as number);
    },
    log: (message) => {
      logs.push(message);
    },
    ackTimeoutMs: 2_000,
  };
  const ports: CloseGuardWindowPorts = {
    requestGuard: (requestId) => {
      sent.push(requestId);
    },
    closeWindow: vi.fn(),
    quitApp: vi.fn(),
    rendererReachable: () => true,
    senderId: () => 42,
    confirmUnresponsiveClose: async () => false,
  };
  const hub = createCloseGuardHub(env);
  const guard = hub.attach(ports);
  return { hub, guard, sent, logs, armedTimers: () => timers.size };
}

describe('照会中の再読み込み', () => {
  it('ACK を待っている間に再読み込みが始まったら照会を中止し、次の閉じる操作で照会し直す', () => {
    let nextId = 1;
    const { guard, sent, logs, armedTimers } = wired(() => `req-${String(nextId++)}`);
    expect(guard.onCloseAttempt()).toBe(CLOSE_DECISION.Block);
    // ACK がまだ返っていない（購読者の有無が未確定）段階での再読み込み。
    guard.noteRendererReloading();
    expect(logs).toContain(CLOSE_GUARD_LOG.rendererReloading);
    expect(armedTimers()).toBe(0);
    // 中止した照会に引きずられず、次の操作で新しい要求を送る。
    expect(guard.onCloseAttempt()).toBe(CLOSE_DECISION.Block);
    expect(sent).toEqual(['req-1', 'req-2']);
  });
});

describe('空の要求IDの ACK', () => {
  it('発行したIDが空でも、空IDの ACK は購読者確認として受理しない', () => {
    // 本番で発行される ID は空にならない。ここで担保するのは、空 ID の ACK が「照会していない状態」
    // や発行側の不具合と重なって誤って一致し、購読者確認を偽造できないこと。
    const { hub, guard, armedTimers } = wired(() => '');
    expect(guard.onCloseAttempt()).toBe(CLOSE_DECISION.Block);
    hub.acceptAck({ requestId: '' }, 42);
    // ACK が確定していないので、応答なし判定のタイマーは残ったまま。
    expect(armedTimers()).toBe(1);
  });
});
