// B889: 世代が 1 つも無い既存のファイルを上書きしても、開いた時点の内容がバックアップから戻せる。
// 本物のファイル（一時フォルダ）を使い、一覧に出る時刻と中身まで確かめる。

import { truncateSync } from 'node:fs';
import { copyFile, mkdtemp, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import { nodeFsOps } from './atomic';
import { backupName, describeBackups, nodeCopyBackup, runBackup } from './backup';
import { saveTmap, type SaveEnv } from './save';
import { deflateInThreadPool } from './tmap';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'gimoza-b889-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

let serial = 0;
const env: SaveEnv = {
  deflate: deflateInThreadPool,
  atomicFs: nodeFsOps,
  backupFs: {
    listDir: (path) => readdir(path),
    copyFile: nodeCopyBackup,
    remove: (path) => rm(path, { force: true }),
    modifiedAt: (path) => stat(path).then((s) => s.mtimeMs, () => undefined),
  },
  now: () => Date.now(),
  token: () => String(++serial),
  splitPath: (full) => ({ dir: dirname(full), name: basename(full) }),
  joinPath: (folder, name) => join(folder, name),
};
const contents = { manifestJson: JSON.stringify(serialize(richValidProject())), baseMapImage: new Uint8Array([5]) };
const inspect = {
  listDir: (path: string) => readdir(path),
  stat: (path: string) => stat(path).then((s) => ({ size: s.size, mtimeMs: s.mtimeMs })),
};

it('受け取ったファイルを上書きすると、一覧に開いた時点の内容が元の時刻で並ぶ', async () => {
  const target = join(dir, '受け取った地図.gimoza');
  const original = Buffer.from('開いた時点の内容');
  await writeFile(target, original);
  const savedAt = new Date('2026-01-02T03:04:05Z');
  await utimes(target, savedAt, savedAt);

  expect((await saveTmap(env, target, contents, 2)).ok).toBe(true);

  const rows = await describeBackups(inspect, join, dir, basename(target));
  expect(rows).toHaveLength(2);
  expect(rows[1]!.savedAtMs).toBe(savedAt.getTime());
  expect(await readFile(rows[1]!.path)).toEqual(original);
  // いちばん新しい世代は、いまのファイルの複製である。
  expect(await readFile(rows[0]!.path)).toEqual(await readFile(target));
});

it('一覧を得た直後に同名の世代が作られても上書きせず、別の連番で写す', async () => {
  const base = 'world.gimoza';
  const target = join(dir, base);
  const other = join(dir, backupName(base, 500, 0));
  const backupFs = {
    ...env.backupFs,
    listDir: async (folder: string) => {
      const names = await readdir(folder);
      await writeFile(other, Uint8Array.of(42));
      return names;
    },
  };
  const result = await saveTmap({ ...env, backupFs, now: () => 500 }, target, contents, 10);
  expect(result).toMatchObject({ ok: true, backup: { ok: true } });
  expect(await readFile(other)).toEqual(Buffer.from([42]));
  expect(await readFile(join(dir, backupName(base, 500, 1)))).toEqual(await readFile(target));
});

it('一覧の取得後に元のファイルが世代の名前へ移されても、写しの失敗で消さない', async () => {
  const base = 'world.gimoza';
  const target = join(dir, base);
  const moved = join(dir, backupName(base, 500, 0));
  await writeFile(target, Uint8Array.of(73));
  const result = await runBackup({
    ...env.backupFs,
    listDir: async (folder) => {
      const names = await readdir(folder);
      await rename(target, moved);
      return names;
    },
  }, join, dir, base, 500, 10);
  expect(result).toMatchObject({ ok: false, created: false });
  expect(await readFile(moved)).toEqual(Buffer.from([73]));
});

it('写しの作成中に元が短くなったら、欠けた世代で古い世代を押し出さない', async () => {
  const base = 'world.gimoza';
  const target = join(dir, base);
  const old = backupName(base, 100, 0);
  await writeFile(target, Uint8Array.of(1, 2, 3));
  await writeFile(join(dir, old), Uint8Array.of(4, 5, 6));
  const result = await runBackup({
    ...env.backupFs,
    copyFile: (source, dest, onCreated) => nodeCopyBackup(source, dest, () => {
      onCreated();
      truncateSync(source, 1);
    }),
  }, join, dir, base, 500, 1);
  expect(result).toMatchObject({ ok: false, created: false });
  expect((await readdir(dir)).sort()).toEqual([base, old]);
});

it('まだ無いファイルへ保存するときは、保存した内容の世代だけを作る', async () => {
  const target = join(dir, 'new.gimoza');
  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect(await describeBackups(inspect, join, dir, 'new.gimoza')).toHaveLength(1);
});

it('B1129: 正本と新しい世代は書き込まれ、消せる超過世代だけが実ファイルから消える', async () => {
  const base = 'world.gimoza';
  const target = join(dir, base);
  const olds = Array.from({ length: 5 }, (_, i) => backupName(base, 1000 + i, 0));
  expect((await saveTmap({ ...env, now: () => 1000 }, target, contents, 10)).ok).toBe(true);
  const original = await readFile(target);
  for (const name of olds.slice(1)) await copyFile(target, join(dir, name));
  const other = 'other.gimoza';
  await writeFile(join(dir, other), 'another file');

  const blocked = join(dir, olds[0]!);
  const saveEnv = {
    ...env,
    now: () => 2000,
    backupFs: {
      ...env.backupFs,
      remove: async (path: string) => {
        // OS の使用中エラーだけ注入する。他のコピー・削除・書き込みは実ファイルで行う。
        if (path === blocked) throw new Error('EBUSY');
        await env.backupFs.remove(path);
      },
    },
  };
  const saved = await saveTmap(saveEnv, target, { ...contents, baseMapImage: new Uint8Array([6, 7]) }, 2);
  expect(saved.ok).toBe(true);
  if (!saved.ok) return;
  expect(saved.backup).toEqual({ ok: false, created: true, message: 'EBUSY' });
  const fresh = backupName(base, 2000, 0);
  expect((await readdir(dir)).sort()).toEqual([base, other, olds[0]!, olds[4]!, fresh].sort());
  expect(await readFile(join(dir, fresh))).toEqual(await readFile(target));
  expect(await readFile(target)).not.toEqual(original);
  expect(await readFile(blocked)).toEqual(original);
  expect(await readFile(join(dir, olds[4]!))).toEqual(original);
  expect(await readFile(join(dir, other))).toEqual(Buffer.from('another file'));
});
