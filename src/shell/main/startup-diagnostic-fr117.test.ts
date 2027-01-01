// Electron の起動準備の失敗を合成ルートで起こし、終了した時点の実ファイルと通知を調べる。
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DiagnosticLogRecord } from '../ipc/contract';

const h = vi.hoisted(() => ({
  dir: '',
  lock: true,
  afterReady: false,
  failNotice: false,
  quit: 0,
  exitCodes: [] as number[],
  logAtQuit: [] as DiagnosticLogRecord[],
  notices: [] as [string, string][],
  windows: 0,
}));

vi.mock('electron', () => {
  const snapshotLog = () => {
    try {
      const dir = join(h.dir, 'logs');
      // eslint-disable-next-line no-restricted-syntax -- 生成された診断JSONLを終了時点の実ファイルから読む（ソースではない）。
      h.logAtQuit = readdirSync(dir).flatMap(file => readFileSync(join(dir, file), 'utf8').trim().split('\n').map(line => JSON.parse(line) as DiagnosticLogRecord));
    } catch { h.logAtQuit = []; }
  };
  return {
    app: {
      getPath: () => h.dir, setPath: () => {}, setName: () => {},
      commandLine: { appendSwitch: () => {} },
      requestSingleInstanceLock: () => h.lock,
      whenReady: () => h.afterReady ? Promise.resolve() : Promise.reject(new Error('FR117 startup preparation test 81')),
      on: () => {},
      quit: () => { h.quit += 1; snapshotLog(); },
      exit: (code: number) => { h.exitCodes.push(code); snapshotLog(); },
    },
    BrowserWindow: class {
      constructor() { h.windows += 1; }
      static getAllWindows() { return []; }
    },
    dialog: { showErrorBox: (title: string, message: string) => {
      h.notices.push([title, message]);
      if (h.failNotice) throw new Error('notification test failure');
    } },
    ipcMain: { handle: () => {} },
    Menu: { buildFromTemplate: () => null, setApplicationMenu: () => { if (h.afterReady) throw new Error('FR117 menu preparation test 82'); } },
    screen: {},
    session: { defaultSession: {} },
  };
});
vi.mock('./parent-watch', () => ({ startParentWatch: () => {}, isProcessAlive: () => true }));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('E2E_TEST', '0');
  vi.stubEnv('E2E_OFFSCREEN', '0');
  vi.stubEnv('SMOKE_TEST', '0');
  h.dir = mkdtempSync(join(tmpdir(), 'gimoza-startup-fr117-'));
  h.lock = true;
  h.afterReady = false;
  h.failNotice = false;
  h.quit = 0;
  h.exitCodes = [];
  h.windows = 0;
  h.notices = [];
  h.logAtQuit = [];
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(h.dir, { recursive: true, force: true });
});

it.each([false, true])('FR-117: 起動準備の失敗を記録し通知して終了する（通知失敗=%s）', async (failNotice) => {
  h.failNotice = failNotice;
  await import('./index');
  await vi.waitFor(() => expect(h.quit).toBe(1));
  expect(h.windows).toBe(0);
  expect(h.notices).toHaveLength(1);
  expect(h.notices[0]?.join(' ')).toMatch(/[ぁ-んァ-ヶ一-龯]/);
  expect(h.notices[0]?.join(' ')).not.toContain('FR117 startup preparation test 81');
  expect(h.logAtQuit).toHaveLength(1);
  expect(h.logAtQuit[0]?.level).toBe('error');
  expect(h.logAtQuit[0]?.context?.cause).toContain('FR117 startup preparation test 81');
});

it('FR-117: 2つ目の起動でロックを得られないことは内部エラーとは扱わない', async () => {
  h.lock = false;
  await import('./index');
  expect(h.quit).toBe(1);
  expect(h.windows).toBe(0);
  expect(h.notices).toEqual([]);
  expect(h.logAtQuit).toEqual([]);
});

it('FR-117: ready 後のメニュー準備から投げられた例外も、終了前に記録する', async () => {
  h.afterReady = true;
  await import('./index');
  await vi.waitFor(() => expect(h.quit).toBe(1));
  expect(h.windows).toBe(0);
  expect(h.notices).toHaveLength(1);
  expect(h.logAtQuit).toHaveLength(1);
  expect(h.logAtQuit[0]?.context?.cause).toContain('FR117 menu preparation test 82');
});

it('FR-117: 診断ログを作れず通知も失敗しても終了する', async () => {
  h.failNotice = true;
  // logs がディレクトリでないため、ファイルの追記は失敗する。
  writeFileSync(join(h.dir, 'logs'), 'not a directory');
  await import('./index');
  await vi.waitFor(() => expect(h.quit).toBe(1));
  expect(h.windows).toBe(0);
  expect(h.notices).toHaveLength(1);
  expect(h.logAtQuit).toEqual([]);
});

it('FR-117: スモーク検査の起動失敗は通知を出さず、ログを残して終了コード1を返す', async () => {
  vi.stubEnv('SMOKE_TEST', '1');
  await import('./index');
  await vi.waitFor(() => expect(h.exitCodes).toEqual([1]));
  expect(h.quit).toBe(0);
  expect(h.windows).toBe(0);
  expect(h.notices).toEqual([]);
  expect(h.logAtQuit).toHaveLength(1);
  expect(h.logAtQuit[0]?.context?.cause).toContain('FR117 startup preparation test 81');
});
