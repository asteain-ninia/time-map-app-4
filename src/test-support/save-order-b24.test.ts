// B24: 圧縮を別スレッドで実行する間に、次の保存・自動保存・終了・ファイルの切り替えが発生しても、
// 古い内容で上書きしないこと。レンダラーの保存キュー（bridge.ts）とメインプロセスの保存処理
// （ipc-handlers.ts → save.ts）を実物のままつなぎ、圧縮の完了タイミングだけをテストで制御する。

import { describe, expect, it, vi } from 'vitest';

import { serialize } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import type { SaveEnv } from '../shell/io/save';
import { deflateInThreadPool, readTmap } from '../shell/io/tmap';
import { handleForgetSaveTarget, handleSave, handleSaveAs, type IpcDeps } from '../shell/main/ipc-handlers';
import { buildFileCommandPorts, type FileOpsHost } from '../ui/file-ops/bridge';
import { SAVE_OUTCOME } from '../ui/file-ops/file-commands';
import { buildEmptyProject } from '../ui/file-ops/save-context';
import { runUnsavedGuard } from '../ui/file-ops/unsaved-guard';

const A = '/d/a.gimoza';
const B = '/d/b.gimoza';

/** 保存する中身を画像の 1 バイトで見分ける。`content` を変えると、編集したことになる。 */
function setup() {
  const disk = new Map<string, Uint8Array>();
  const open = new Map<number, { path: string; data: Uint8Array }>();
  let serial = 0;
  /** 圧縮を開始した各保存の処理を再開する関数。1 回の保存はエントリの数（2）だけ圧縮する。 */
  const held: (() => void)[] = [];
  let entries = 0;
  let gate: Promise<void> = Promise.resolve();
  const saveEnv: SaveEnv = {
    deflate: async (data) => {
      if (entries++ % 2 === 0) gate = new Promise((resolve) => held.push(resolve));
      await gate;
      return deflateInThreadPool(data);
    },
    atomicFs: {
      open: async (path) => {
        open.set(++serial, { path, data: new Uint8Array() });
        return serial;
      },
      write: async (handle, data) => {
        open.get(handle as number)!.data = data;
      },
      fsync: async (handle) => {
        const file = open.get(handle as number)!;
        disk.set(file.path, file.data);
      },
      close: async () => {},
      rename: async (from, to) => {
        disk.set(to, disk.get(from)!);
        disk.delete(from);
      },
      unlink: async (path) => {
        disk.delete(path);
      },
    },
    backupFs: { listDir: async () => [], copyFile: async () => {}, remove: async () => {}, modifiedAt: async () => undefined },
    now: () => 1000,
    token: () => String(++serial),
    splitPath: (path) => ({ dir: '/d', name: path.slice(3) }),
    joinPath: (dir, name) => `${dir}/${name}`,
  };
  const slot = <T>(value: T) => ({
    get: () => value,
    set: (next: T) => {
      value = next;
    },
  });
  const currentPath = slot<string | undefined>(A);
  let commits = 0;
  const loadCommitCounter = { get: () => commits, bump: () => void (commits += 1) };
  let backupChoices = 0;
  const backupChoiceCounter = { get: () => backupChoices, bump: () => void (backupChoices += 1) };
  const deps = {
    saveEnv,
    currentPath,
    loadCommitCounter,
    backupChoiceCounter,
    restoredSource: slot(undefined),
    sourceCandidate: slot(undefined),
    pendingLoadPath: slot(undefined),
    backupListing: slot(new Map()),
    listedBackupSource: slot(undefined),
    dialog: { showSaveDialog: async () => B },
  } as unknown as IpcDeps;

  const state = { content: 1, saved: 0, generation: 0, needsSaveAs: false };
  let requested = 0;
  // この材料では保存と未保存確認だけを通す。使わない入口は型だけ合わせて黙って成功を返さず、誤って通れば断る。
  const unused = (): never => { throw new Error('unexpected I/O in save-order fixture'); };
  const host = {
    api: {
      save: (r) => handleSave(deps, r), saveAs: (r) => handleSaveAs(deps, r),
      load: unused, loadDropped: unused, pathForDroppedFile: unused, openImage: unused,
      onAutoSaveTick: unused, onCloseRequest: unused, appendLog: unused,
      commitLoadedPath: unused, readAppPrefs: unused, writeAppPrefs: unused,
      listBackups: unused, openBackup: unused, countBackupFeatures: unused,
      endBackupChoice: unused, countBackups: unused, forgetSaveTarget: unused,
    },
    buildSaveRequest: () => {
      requested = state.content;
      return { manifest: serialize(buildEmptyProject()), baseMapImage: new Uint8Array([state.content]) };
    },
    needsSaveAs: () => state.needsSaveAs,
    documentGeneration: () => state.generation,
    loadCommitSettled: () => Promise.resolve(),
    onSaved: () => {
      state.saved = requested;
    },
    isDirty: () => state.saved !== state.content,
    promptUnsaved: vi.fn(async () => 'cancel' as const),
    promptRepair: unused,
    reflectProject: unused,
    notify: unused,
    saveWithOverwriteConfirm: unused,
    calendar: getCalendar('gregorian'),
  } satisfies FileOpsHost;
  return {
    ports: buildFileCommandPorts(host),
    host,
    deps,
    state,
    held,
    /** `count` 本目の保存が圧縮を始めるまで待つ。 */
    compressing: (count: number) => vi.waitFor(() => expect(held).toHaveLength(count)),
    /** 待っていれば進むはずの処理を、進めるだけ進める。 */
    idle: () => new Promise((resolve) => setTimeout(resolve, 20)),
    contentOf: (path: string): number | undefined => {
      const bytes = disk.get(path);
      if (bytes === undefined) return undefined;
      const read = readTmap(bytes);
      return read.ok ? read.contents.baseMapImage[0] : -1;
    },
  };
}

describe('保存の圧縮を待つ間に別の操作が来たとき（B24）', () => {
  it('次の保存と自動保存は、前の保存が終わってから圧縮を始め、最後に新しい内容が残る', async () => {
    const t = setup();
    const first = t.ports.save();
    await t.compressing(1);
    t.state.content = 2;
    const second = t.ports.autoSave();
    await t.idle();
    t.state.content = 3;
    const third = t.ports.save();
    await t.idle();
    expect(t.held).toHaveLength(1);

    t.held[0]!();
    expect((await first).kind).toBe(SAVE_OUTCOME.Saved);
    expect(t.contentOf(A)).toBe(1);
    expect(t.host.isDirty()).toBe(true);
    await t.compressing(2);
    t.held[1]!();
    await second;
    await t.compressing(3);
    t.held[2]!();
    expect((await third).kind).toBe(SAVE_OUTCOME.Saved);
    expect(t.contentOf(A)).toBe(3);
    expect(t.host.isDirty()).toBe(false);
  });

  it('終了の確認は保存が終わるまで待ち、その間に編集していれば確認を表示する', async () => {
    const t = setup();
    void t.ports.save();
    await t.compressing(1);
    const settled = vi.fn();
    const quit = runUnsavedGuard(t.ports.guard);
    void quit.then(settled);
    await t.idle();
    expect(settled).not.toHaveBeenCalled();
    t.held[0]!();
    expect(await quit).toBe(true);
    expect(t.contentOf(A)).toBe(1);
    expect(t.host.promptUnsaved).not.toHaveBeenCalled();

    t.state.content = 2;
    void t.ports.save();
    await t.compressing(2);
    t.state.content = 3;
    const quitAfterEdit = runUnsavedGuard(t.ports.guard);
    await t.idle();
    expect(t.host.promptUnsaved).not.toHaveBeenCalled();
    t.held[1]!();
    expect(await quitAfterEdit).toBe(false);
    expect(t.host.promptUnsaved).toHaveBeenCalledTimes(1);
    expect(t.contentOf(A)).toBe(2);
  });

  it('別のファイルに切り替わったら、前の内容は前のファイルにだけ書き、保存先を戻さない', async () => {
    const t = setup();
    const first = t.ports.save();
    await t.compressing(1);
    const queued = t.ports.autoSave();
    t.state.generation += 1;
    t.state.content = 9;
    t.deps.loadCommitCounter.bump();
    t.deps.currentPath.set(B);

    t.held[0]!();
    await first;
    expect((await queued).kind).toBe(SAVE_OUTCOME.DocumentChanged);
    expect(t.contentOf(A)).toBe(1);
    expect(t.contentOf(B)).toBeUndefined();
    expect(t.deps.currentPath.get()).toBe(B);

    const next = t.ports.save();
    await t.compressing(2);
    t.held[1]!();
    await next;
    expect(t.contentOf(A)).toBe(1);
    expect(t.contentOf(B)).toBe(9);
  });

  it('新規にしたら、書き終えた前のファイルを保存先に戻さない', async () => {
    const t = setup();
    const first = t.ports.save();
    await t.compressing(1);
    t.state.generation += 1;
    handleForgetSaveTarget(t.deps);
    t.held[0]!();
    await first;
    expect(t.contentOf(A)).toBe(1);
    expect(t.deps.currentPath.get()).toBeUndefined();
  });

  it('圧縮に失敗したら、前のファイルを残して失敗を返し、次の保存は進む', async () => {
    const t = setup();
    const first = t.ports.save();
    await t.compressing(1);
    t.held[0]!();
    await first;

    const deflate = t.deps.saveEnv.deflate;
    Object.assign(t.deps.saveEnv, { deflate: async () => Promise.reject(new Error('zlib')) });
    t.state.content = 2;
    const failed = await t.ports.save();
    expect(failed.kind).toBe(SAVE_OUTCOME.WriteFailed);
    expect(t.contentOf(A)).toBe(1);
    expect(t.host.isDirty()).toBe(true);

    Object.assign(t.deps.saveEnv, { deflate });
    const retry = t.ports.save();
    await t.compressing(2);
    t.held[1]!();
    await retry;
    expect(t.contentOf(A)).toBe(2);
  });
});
