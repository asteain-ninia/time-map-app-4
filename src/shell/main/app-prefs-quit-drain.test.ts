// Electron の終了イベントと IPC を代替し、合成ルート index.ts と実際の直列・原子的な書き込みを
// 通す。OS の終了でプロセスが消える時点のディスク上の値（rename 完了済み）を取得する。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { DEFAULT_APP_PREFS, IPC_CHANNEL, type AppPrefs, type AppPrefsWriteResult } from '../ipc/contract';

type Listener = (...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
  appListeners: new Map<string, Listener[]>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  windows: [] as { close: () => boolean }[],
  disk: '',
  tmp: new Map<string, string>(),
  renames: [] as (() => void)[],
  exited: [] as string[],
  dir: '',
  quitting: false,
  quitCalls: 0,
  failRename: false,
  sent: [] as unknown[][],
}));

vi.mock('electron', () => {
  const emit = (event: string, ...args: unknown[]) => {
    for (const f of h.appListeners.get(event) ?? []) f(...args);
  };
  class Window {
    readonly listeners = new Map<string, Listener[]>();
    readonly wcListeners = new Map<string, Listener[]>();
    readonly webContents = {
      id: 42, on: (event: string, fn: Listener) => {
        this.wcListeners.set(event, [...(this.wcListeners.get(event) ?? []), fn]);
      },
      send: (...args: unknown[]) => { h.sent.push(args); },
      setWindowOpenHandler: () => {}, isDestroyed: () => false, isCrashed: () => false,
    };
    constructor() { h.windows.push(this); }
    static getAllWindows() { return h.windows; }
    static getFocusedWindow() { return h.windows[0]; }
    on(event: string, fn: Listener) {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
    }
    isDestroyed() { return false; }
    loadFile() { return Promise.resolve(); }
    loadURL() { return Promise.resolve(); }
    close() {
      const e = { prevented: false, preventDefault() { this.prevented = true; } };
      for (const f of this.listeners.get('close') ?? []) f(e);
      if (e.prevented) return false;
      h.windows = h.windows.filter(w => w !== this);
      for (const f of this.listeners.get('closed') ?? []) f();
      if (!h.quitting && h.windows.length === 0) emit('window-all-closed');
      return true;
    }
  }
  const app = {
    getPath: () => h.dir, setPath: () => {}, setName: () => {},
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    on: (event: string, fn: Listener) => h.appListeners.set(event, [...(h.appListeners.get(event) ?? []), fn]),
    quit: () => {
      h.quitCalls += 1;
      const before = { prevented: false, preventDefault() { this.prevented = true; } };
      emit('before-quit', before);
      if (before.prevented) return;
      h.quitting = true;
      for (const w of [...h.windows]) {
        if (!w.close()) { h.quitting = false; return; }
      }
      const will = { prevented: false, preventDefault() { this.prevented = true; } };
      emit('will-quit', will);
      h.quitting = false;
      if (!will.prevented) h.exited.push(h.disk);
    },
    exit: () => { h.exited.push(h.disk); },
  };
  return {
    app, BrowserWindow: Window,
    dialog: { showMessageBox: async () => ({ response: 0 }) },
    ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => h.handlers.set(channel, handler) },
    Menu: { buildFromTemplate: () => null, setApplicationMenu: () => {} },
    screen: { getPrimaryDisplay: () => ({ scaleFactor: 1 }) },
    session: { defaultSession: { setSpellCheckerDictionaryDownloadURL: () => {} } },
  };
});
vi.mock('./parent-watch', () => ({ startParentWatch: () => {}, isProcessAlive: () => true }));
// 起動処理を単体テスト内で作り直すので、1プロセスにつき1回の E2E 用プローブはこのテストの対象から
// 外す。
vi.mock('./e2e-main-probe', () => ({ installE2eMainProbe: () => {} }));
vi.mock('../io', async load => {
  const actual = await load<typeof import('../io')>();
  return {
    ...actual,
    appendDiagnosticLog: async () => {},
    pruneDiagnosticLogs: async () => {},
    createAutoSaveScheduler: () => ({ reconfigure: () => {}, isRunning: () => false }),
    nodeAppPrefsFs: {
      ...actual.nodeAppPrefsFs,
      readFile: async () => h.disk,
      mkdir: async () => {},
      atomic: {
        open: async (path: string) => path,
        write: async (handle: string, bytes: Uint8Array) => { h.tmp.set(handle, new TextDecoder().decode(bytes)); },
        fsync: async () => {}, close: async () => {},
        rename: async (from: string) => {
          await new Promise<void>(resolve => h.renames.push(resolve));
          if (h.failRename) throw new Error('ENOSPC: test');
          h.disk = h.tmp.get(from)!;
          h.tmp.delete(from);
        },
        unlink: async (path: string) => { h.tmp.delete(path); },
      },
    },
  };
});

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('E2E_TEST', '1');
  vi.stubEnv('E2E_OFFSCREEN', '0');
  vi.stubEnv('SMOKE_TEST', '0');
  h.dir = mkdtempSync(join(tmpdir(), 'gimoza-prefs-quit-test-'));
  h.appListeners.clear();
  h.handlers.clear();
  h.windows = [];
  h.disk = JSON.stringify({ ...DEFAULT_APP_PREFS, showFirstRunGuide: true });
  h.tmp.clear();
  h.renames = [];
  h.exited = [];
  h.sent = [];
  h.quitting = false;
  h.quitCalls = 0;
  h.failRename = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(h.dir, { recursive: true, force: true });
});
async function boot() {
  await import('./index');
  await vi.waitFor(() => expect(h.handlers.has(IPC_CHANNEL.WriteAppPrefs)).toBe(true));
  expect(h.windows).toHaveLength(1);
  return (await import('electron')).app;
}
function write(patch: Partial<AppPrefs>): Promise<AppPrefsWriteResult> {
  return h.handlers.get(IPC_CHANNEL.WriteAppPrefs)!({ sender: { id: 42 } }, patch) as Promise<AppPrefsWriteResult>;
}

it('受け取った設定IPCのrenameが遅い場合、app.quitの終了時点には書き込んだ値が残る', async () => {
  const app = await boot();
  const writing = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  expect(JSON.parse(h.disk).showFirstRunGuide).toBe(true);
  app.quit();
  // ここで終了してしまうと、まだ true のままになる。後から rename を解放しても手遅れ。
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  expect((await writing).ok).toBe(true);
  await vi.waitFor(() => expect(h.exited).toHaveLength(1));
  expect(JSON.parse(h.exited[0]!).showFirstRunGuide).toBe(false);
});

it('終了前に受け取った2件を順に終え、再度のquitでも待機を重ねない', async () => {
  const app = await boot();
  const one = write({ snapDistancePx: 33 });
  const two = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  app.quit();
  app.quit();
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  expect((await one).ok).toBe(true);
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  expect(JSON.parse(h.disk).snapDistancePx).toBe(33);
  expect(JSON.parse(h.disk).showFirstRunGuide).toBe(true);
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  expect((await two).ok).toBe(true);
  await vi.waitFor(() => expect(h.exited).toHaveLength(1));
  expect(JSON.parse(h.exited[0]!)).toMatchObject({ snapDistancePx: 33, showFirstRunGuide: false });
  expect(h.quitCalls).toBe(3); // 2要求、待機後は1回だけ再発行
});

it('設定の書き込みが終わらなくても2秒で終了する。再要求で待機時間を延ばさない', async () => {
  const app = await boot();
  const writing = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  vi.useFakeTimers();
  app.quit();
  await vi.advanceTimersByTimeAsync(1_999);
  expect(h.exited).toEqual([]);
  app.quit();
  expect(h.exited).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(h.exited).toHaveLength(1);
  expect(JSON.parse(h.exited[0]!).showFirstRunGuide).toBe(true);
  expect(h.quitCalls).toBe(3);
  // テスト用の代替実装では実際にプロセスを終了しないため、遅い書き込みが完了しても再度終了処理が
  // 走らないことを確認する。
  h.renames.shift()!();
  await writing;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(h.exited).toHaveLength(1);
});

it('何も書いていないなら終了を待たせない', async () => {
  const app = await boot();
  app.quit();
  expect(h.exited).toHaveLength(1);
  expect(h.quitCalls).toBe(1);
});

it('本番の未保存確認が拒否したら閉じず、次の許可の後だけ書き込みを待つ', async () => {
  vi.stubEnv('E2E_TEST', '0');
  const app = await boot();
  const writing = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  const ack = h.handlers.get(IPC_CHANNEL.CloseAck)!;
  const respond = h.handlers.get(IPC_CHANNEL.CloseResponse)!;
  const sender = { sender: { id: 42 } };
  app.quit();
  const request = h.sent.at(-1)?.[1];
  expect(h.sent.at(-1)?.[0]).toBe(IPC_CHANNEL.CloseRequest);
  await ack(sender, { requestId: request });
  await respond(sender, { requestId: request, allow: false });
  expect(h.windows).toHaveLength(1);
  expect(h.exited).toEqual([]);
  // ここで終了用の時間上限を使うことはない。未保存確認の2回目を通常どおり行う。
  app.quit();
  const next = h.sent.at(-1)?.[1];
  expect(next).not.toBe(request);
  await ack(sender, { requestId: next });
  await respond(sender, { requestId: next, allow: true });
  expect(h.windows).toHaveLength(0);
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  await writing;
  await vi.waitFor(() => expect(h.exited).toHaveLength(1));
  expect(JSON.parse(h.exited[0]!).showFirstRunGuide).toBe(false);
});

it('書き込みが失敗しても列が終われば閉じ、原子的な書き込みの前の値を保つ', async () => {
  const app = await boot();
  h.failRename = true;
  const writing = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  app.quit();
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  expect((await writing).ok).toBe(false);
  await vi.waitFor(() => expect(h.exited).toHaveLength(1));
  expect(JSON.parse(h.exited[0]!).showFirstRunGuide).toBe(true);
  expect(h.tmp.size).toBe(0);
});

it.skipIf(process.platform === 'darwin')('最後の窓の×からの終了も、確認の許可後だけ主の書き込みを待つ', async () => {
  vi.stubEnv('E2E_TEST', '0');
  await boot();
  const writing = write({ showFirstRunGuide: false });
  await vi.waitFor(() => expect(h.renames).toHaveLength(1));
  expect(h.windows[0]!.close()).toBe(false);
  const request = h.sent.at(-1)?.[1];
  expect(h.windows).toHaveLength(1);
  expect(h.quitCalls).toBe(0);
  const sender = { sender: { id: 42 } };
  await h.handlers.get(IPC_CHANNEL.CloseAck)!(sender, { requestId: request });
  await h.handlers.get(IPC_CHANNEL.CloseResponse)!(sender, { requestId: request, allow: true });
  expect(h.windows).toHaveLength(0);
  expect(h.quitCalls).toBe(1);
  expect(h.exited).toEqual([]);
  h.renames.shift()!();
  await writing;
  await vi.waitFor(() => expect(h.exited).toHaveLength(1));
  expect(JSON.parse(h.exited[0]!).showFirstRunGuide).toBe(false);
});
