// B898: 次に同じ保存先へ保存するとき、アプリの古い書きかけだけを削除する。
// 実ファイルを一時フォルダに作り、保存パイプラインまで通して確かめる。
import { link, lstat, lutimes, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import { atomicWrite, cleanupStaleTemps, nodeFsOps, tempPathFor } from './atomic';
import { nodeCopyBackup } from './backup';
import { saveTmap, type SaveEnv } from './save';
import { deflateInThreadPool } from './tmap';
import { loadTmapBytes } from './load';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 2);
const OLD = NOW - DAY - 1000;
const token = (n: number): string => `01234567-89ab-4def-8abc-${n.toString(16).padStart(12, '0')}`;
const manifest = serialize(richValidProject());
const contents = { manifestJson: JSON.stringify(manifest), baseMapImage: new Uint8Array([5]) };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gimoza-b898-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let next = 100;
const env: SaveEnv = {
  deflate: deflateInThreadPool,
  atomicFs: nodeFsOps,
  backupFs: {
    listDir: (path) => readdir(path),
    copyFile: nodeCopyBackup,
    remove: (path) => rm(path, { force: true }),
    modifiedAt: (path) => lstat(path).then((s) => s.mtimeMs, () => undefined),
  },
  now: () => NOW,
  token: () => token(next++),
  splitPath: (path) => ({ dir: dirname(path), name: basename(path) }),
  joinPath: join,
};

// 時刻を秒単位に揃える。fs のタイムスタンプの丸めが境界の検査に影響しない。
async function piece(path: string, when = OLD): Promise<void> {
  await writeFile(path, '消すか残すか');
  await utimes(path, when / 1000, when / 1000);
}
const exists = (path: string): Promise<boolean> => lstat(path).then(() => true, (error: unknown) => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
  throw error;
});

it('一時名が既存ファイルと重なっても中身を保ち、別の一時名で保存する', async () => {
  const target = join(dir, 'world.gimoza');
  const path = tempPathFor(target, token(1));
  await writeFile(path, Uint8Array.of(1));
  expect(await atomicWrite(nodeFsOps, target, Uint8Array.of(2), token(1))).toEqual({ ok: true });
  expect(await readFile(path)).toEqual(Buffer.from([1]));
  expect(await readFile(target)).toEqual(Buffer.from([2]));
});

it('世代まで収まる長い名前で保存し、同じ保存先の古い書きかけだけを消す', async () => {
  const base = 'a'.repeat(212);
  const target = join(dir, base + '1.gimoza');
  const saved = await saveTmap(env, target, contents, 10);
  expect(saved).toMatchObject({ ok: true, backup: { ok: true } });
  expect(loadTmapBytes(target, await readFile(target)).ok).toBe(true);

  const stale = tempPathFor(target, token(1));
  const other = tempPathFor(join(dir, base + '2.gimoza'), token(2));
  await piece(stale);
  await piece(other);
  expect(await saveTmap(env, target, contents, 10)).toMatchObject({ ok: true, backup: { ok: true } });
  expect(await Promise.all([stale, other].map(exists))).toEqual([false, true]);
});

it('同じ保存先・正しい UUID v4・1日超のすべてを満たす場合だけ消す', async () => {
  const target = join(dir, '[world]+.gimoza');
  await writeFile(target, '元の地図');
  const old = [tempPathFor(target, token(1)), tempPathFor(target, token(2))];
  const keep = [
    tempPathFor(target, token(3)), // ちょうど1日
    tempPathFor(target, token(4)), // 1日未満
    tempPathFor(target, token(5)), // 未来の時計
    tempPathFor(join(dir, 'world.gimoza'), token(6)),
    tempPathFor(join(dir, '[world]+2.gimoza'), token(7)),
    tempPathFor(join(dir, '[WORLD]+.gimoza'), token(8)),
    tempPathFor(target, token(9).toUpperCase()),
    tempPathFor(target, token(10).replace('-4def-', '-1def-')),
    tempPathFor(target, token(11).replace('-8abc-', '-7abc-')),
    tempPathFor(target, '12345'),
    tempPathFor(target, 'user-notes'),
    tempPathFor(target, token(12) + '.other'),
    tempPathFor(target, token(13)) + '.txt',
    target + '.' + token(14) + '.TMP',
    target + '.tmp',
    target + '.bak.0000000000000001-0000',
  ];
  for (const path of old) await piece(path);
  for (const [i, path] of keep.entries()) {
    await piece(path, [NOW - DAY, NOW - DAY + 1000, NOW + DAY][i] ?? OLD);
  }
  const otherDir = join(dir, 'other');
  await mkdir(otherDir);
  const elsewhere = join(otherDir, basename(old[0]!));
  await piece(elsewhere);
  const folder = tempPathFor(target, token(20));
  await mkdir(folder);
  await utimes(folder, OLD / 1000, OLD / 1000);
  const nested = join(folder, 'mine.txt');
  await piece(nested);
  // リンクの別名は利用者のファイルかもしれないので残す。
  const own = join(dir, 'my-notes.txt');
  await piece(own);
  const hardlink = tempPathFor(target, token(21));
  await link(own, hardlink);

  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect(await Promise.all(old.map(exists))).toEqual([false, false]);
  for (const path of [...keep, own, hardlink, nested, elsewhere]) {
    expect(await readFile(path)).toEqual(Buffer.from('消すか残すか'));
  }
  expect((await lstat(folder)).isDirectory()).toBe(true);
  expect(loadTmapBytes(target, await readFile(target))).toMatchObject({ ok: true, manifest });
});

it.skipIf(process.platform === 'win32')('シンボリックリンクはリンク先もリンク自身も残す', async () => {
  const target = join(dir, 'world.gimoza');
  const source = join(dir, 'my-notes.txt');
  const linked = tempPathFor(target, token(1));
  await piece(source);
  await symlink(source, linked);
  await lutimes(linked, OLD / 1000, OLD / 1000);
  const dangling = tempPathFor(target, token(2));
  await symlink(join(dir, '無いファイル'), dangling);
  await lutimes(dangling, OLD / 1000, OLD / 1000);
  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect((await lstat(linked)).isSymbolicLink()).toBe(true);
  expect((await lstat(dangling)).isSymbolicLink()).toBe(true);
  expect(await readFile(source)).toEqual(Buffer.from('消すか残すか'));
});

it('同じプロセスで書き込みを続けている一時ファイルは古くなっていても消さない', async () => {
  const target = join(dir, 'world.gimoza');
  const active = tempPathFor(target, token(1));
  let started!: () => void;
  let release!: () => void;
  const arrived = new Promise<void>((resolve) => { started = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  const pending = atomicWrite({
    ...nodeFsOps,
    write: async (fd, data) => {
      await nodeFsOps.write(fd, data);
      await utimes(active, OLD / 1000, OLD / 1000);
      started();
      await blocked;
    },
  }, target, Uint8Array.of(7), token(1));
  try {
    await Promise.race([arrived, pending.then(() => { throw new Error('一時ファイルの作成に失敗'); })]);
    const stale = tempPathFor(target, token(2));
    await piece(stale);
    expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
    expect(await exists(stale)).toBe(false);
    expect(await readFile(active)).toEqual(Buffer.from([7]));
  } finally {
    release();
    expect(await pending).toEqual({ ok: true });
  }
});

it('書き込みが失敗したときは古い書きかけも既存の正本も残す', async () => {
  const target = join(dir, 'world.gimoza');
  const stale = tempPathFor(target, token(1));
  await writeFile(target, '元の地図');
  await piece(stale);
  const failed = await saveTmap({
    ...env,
    atomicFs: { ...env.atomicFs, write: async () => { throw new Error('disk full'); } },
  }, target, contents, 10);
  expect(failed).toMatchObject({ ok: false });
  expect(await readFile(target)).toEqual(Buffer.from('元の地図'));
  expect(await readFile(stale)).toEqual(Buffer.from('消すか残すか'));
});


it('一覧や確認の後に消えた・更新された・別物に置き換わったファイルは消さない', async () => {
  const target = join(dir, 'world.gimoza');
  const gone = tempPathFor(target, token(1));
  const updated = tempPathFor(target, token(2));
  const swapped = tempPathFor(target, token(3));
  const stale = tempPathFor(target, token(4));
  const nextFile = join(dir, '新しいファイル');
  for (const path of [gone, updated, swapped, stale, nextFile]) await piece(path);
  const checked = new Set<string>();
  await cleanupStaleTemps({
    listDir: readdir,
    lstat: async (path) => {
      const before = await lstat(path);
      if (!checked.has(path)) {
        checked.add(path);
        if (path === gone) await unlink(path);
        if (path === updated) await utimes(path, (OLD + 500) / 1000, (OLD + 500) / 1000);
        // 年齢も大きさも同じだが別の実体。最初に見たものではない。
        if (path === swapped) await rename(nextFile, path);
      }
      return before;
    },
    unlink,
  }, target, NOW);
  expect(await exists(gone)).toBe(false);
  expect(await exists(stale)).toBe(false);
  expect(await readFile(updated)).toEqual(Buffer.from('消すか残すか'));
  expect(await readFile(swapped)).toEqual(Buffer.from('消すか残すか'));
});

it('一覧・stat・削除のエラーで保存や同じフォルダの片付けを諦めない', async () => {
  const target = join(dir, 'world.gimoza');
  const locked = tempPathFor(target, token(1));
  const denied = tempPathFor(target, token(2));
  const stale = tempPathFor(target, token(3));
  for (const path of [locked, denied, stale]) await piece(path);
  const saveEnv: SaveEnv = {
    ...env,
    atomicFs: {
      ...env.atomicFs,
      cleanupStaleTemps: (path, now) => cleanupStaleTemps({
        listDir: readdir,
        lstat: (file) => file === denied ? Promise.reject(new Error('EACCES')) : lstat(file),
        unlink: (file) => file === locked ? Promise.reject(new Error('EBUSY')) : unlink(file),
      }, path, now),
    },
  };
  expect((await saveTmap(saveEnv, target, contents, 10)).ok).toBe(true);
  expect(await exists(stale)).toBe(false);
  expect(await readFile(locked)).toEqual(Buffer.from('消すか残すか'));
  expect(await readFile(denied)).toEqual(Buffer.from('消すか残すか'));
  const unreadable: SaveEnv = {
    ...env,
    atomicFs: {
      ...env.atomicFs,
      cleanupStaleTemps: (path, now) => cleanupStaleTemps({
        listDir: async () => { throw new Error('EACCES'); },
        lstat: async () => { throw new Error('一覧を読めないときは呼ばない'); },
        unlink: async () => { throw new Error('一覧を読めないときは呼ばない'); },
      }, path, now),
    },
  };
  expect((await saveTmap(unreadable, target, contents, 10)).ok).toBe(true);
  expect(await Promise.all([locked, denied].map(exists))).toEqual([true, true]);
  // 次の保存で読める／消せる状態に戻れば片付けられる。
  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect(await Promise.all([locked, denied].map(exists))).toEqual([false, false]);
});

it('直接のアトミック書き込みでは掃除せず、現在の書き込みが終わった後は番号の保護も解除する', async () => {
  const target = join(dir, 'world.gimoza');
  const stale = tempPathFor(target, token(1));
  await piece(stale);
  expect(await atomicWrite(nodeFsOps, target, Uint8Array.of(3), token(2))).toEqual({ ok: true });
  expect(await readFile(stale)).toEqual(Buffer.from('消すか残すか'));
  const sameToken = tempPathFor(target, token(2));
  await piece(sameToken);
  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect(await Promise.all([sameToken, stale].map(exists))).toEqual([false, false]);
});
