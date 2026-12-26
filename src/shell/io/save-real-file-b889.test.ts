// B889: 世代が 1 つも無い既存のファイルを上書きしても、開いた時点の内容がバックアップから戻せる。
// 本物のファイル（一時フォルダ）を使い、一覧に出る時刻と中身まで確かめる。

import { copyFile, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import { nodeFsOps } from './atomic';
import { describeBackups } from './backup';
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
    copyFile: (from, to) => copyFile(from, to),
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

it('まだ無いファイルへ保存するときは、保存した内容の世代だけを作る', async () => {
  const target = join(dir, 'new.gimoza');
  expect((await saveTmap(env, target, contents, 10)).ok).toBe(true);
  expect(await describeBackups(inspect, join, dir, 'new.gimoza')).toHaveLength(1);
});
