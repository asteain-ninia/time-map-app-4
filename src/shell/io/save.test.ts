// U15 受け入れ基準1/2/3/7: save pipeline (buildTmap → atomicWrite → backup),
// fully driven by injected ports — Electron 無しで end-to-end 検証。round-trip も
// 確認（保存して読み戻す）。

import { describe, expect, it } from 'vitest';

import { serialize } from '../../domain/persistence/serialize';
import { richValidProject } from '../../domain/persistence/fixtures';
import type { FsOps } from './atomic';
import type { BackupFsOps } from './backup';
import { backupKeyOf } from './backup';
import { loadTmapBytes } from './load';
import { saveTmap, type SaveEnv } from './save';
import { deflateInThreadPool } from './tmap';

/** An in-memory disk: target + backup files all live in one Map. */
function makeMemoryEnv(): {
  env: SaveEnv;
  disk: Map<string, Uint8Array>;
} {
  const disk = new Map<string, Uint8Array>();
  let pendingPath = '';
  let pendingData: Uint8Array = new Uint8Array();

  const atomicFs: FsOps = {
    open: async (path) => {
      pendingPath = path;
      return 1;
    },
    write: async (_fd, data) => {
      pendingData = data;
    },
    fsync: async () => {
      disk.set(pendingPath, pendingData);
    },
    close: async () => {},
    rename: async (from, to) => {
      const d = disk.get(from);
      if (d !== undefined) {
        disk.set(to, d);
        disk.delete(from);
      }
    },
    unlink: async (path) => {
      disk.delete(path);
    },
  };

  const dirOf = (p: string): string => p.slice(0, p.lastIndexOf('/'));
  const nameOf = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

  const backupFs: BackupFsOps = {
    listDir: async (dir) =>
      [...disk.keys()].filter((p) => dirOf(p) === dir).map((p) => nameOf(p)),
    copyFile: async (sourcePath, destPath) => {
      const d = disk.get(sourcePath);
      if (d !== undefined) disk.set(destPath, d);
    },
    remove: async (path) => {
      disk.delete(path);
    },
    modifiedAt: async (path) => (disk.has(path) ? 500 : undefined),
  };

  const clock = 1000;
  let counter = 0;
  const env: SaveEnv = {
    deflate: deflateInThreadPool,
    atomicFs,
    backupFs,
    now: () => clock,
    token: () => `t${counter++}`,
    splitPath: (fullPath) => ({ dir: dirOf(fullPath), name: nameOf(fullPath) }),
    joinPath: (dir, name) => `${dir}/${name}`,
  };
  return { env, disk };
}

const TARGET = '/proj/world.gimoza';
const baseMap = new Uint8Array([5, 5, 5]);

describe('saveTmap end-to-end (受け入れ基準1/2/7)', () => {
  it('writes a .gimoza that loads back to the same manifest (round-trip)', async () => {
    const { env, disk } = makeMemoryEnv();
    const manifest = serialize(richValidProject());

    const res = await saveTmap(env, TARGET, { manifestJson: JSON.stringify(manifest), baseMapImage: baseMap }, 10);
    expect(res.ok).toBe(true);

    const written = disk.get(TARGET);
    expect(written).toBeDefined();
    const loaded = loadTmapBytes(TARGET, written!);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(loaded.manifest).toEqual(manifest);
  });

  it('a write failure returns ok:false and preserves the existing file (受け入れ基準2)', async () => {
    const { env, disk } = makeMemoryEnv();
    disk.set(TARGET, new Uint8Array([9, 9])); // existing good file
    const failingEnv: SaveEnv = {
      ...env,
      atomicFs: { ...env.atomicFs, write: async () => { throw new Error('disk full'); } },
    };
    const res = await saveTmap(
      failingEnv,
      TARGET,
      { manifestJson: JSON.stringify(serialize(richValidProject())), baseMapImage: baseMap },
      10,
    );
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('write-failed');
    // Existing file untouched.
    expect(Array.from(disk.get(TARGET) ?? [])).toEqual([9, 9]);
  });
});

describe('repeated saves keep ≤ maxGenerations backups (受け入れ基準3)', () => {
  it('after many saves the backup count is capped at 10, oldest removed', async () => {
    const { env, disk } = makeMemoryEnv();
    const manifest = serialize(richValidProject());
    // Drive 15 saves; the memory env's clock is fixed at 1000 so all backups
    // share a millisecond — the sequence (教訓5.37) must keep them distinct AND
    // pruning must still cap at 10.
    for (let i = 0; i < 15; i++) {
      const res = await saveTmap(env, TARGET, { manifestJson: JSON.stringify(manifest), baseMapImage: baseMap }, 10);
      expect(res.ok).toBe(true);
    }
    const backups = [...disk.keys()]
      .map((p) => p.slice(p.lastIndexOf('/') + 1))
      .filter((name) => backupKeyOf('world.gimoza', name) !== undefined);
    expect(backups.length).toBe(10);
  });
});

describe('世代が 1 つも無いファイルを上書きするとき、上書き前の内容を世代に残す（B889）', () => {
  const contents = { manifestJson: JSON.stringify(serialize(richValidProject())), baseMapImage: baseMap };
  const OLD = new Uint8Array([9, 9]);
  const generations = (disk: Map<string, Uint8Array>): string[] =>
    [...disk.keys()].filter((p) => p.startsWith(`${TARGET}.bak.`)).sort();

  it.each([
    ['ファイルの更新時刻を世代の時刻にする', 500, 500],
    ['更新時刻が未来なら、いまの時刻にして新しい世代より古く並べる', 9000, 1000],
    ['更新時刻が読めない値なら、いまの時刻にする', 0, 1000],
  ])('%s', async (_title, modifiedAtMs, expectedTs) => {
    const { env, disk } = makeMemoryEnv();
    disk.set(TARGET, OLD);
    const aged = { ...env, backupFs: { ...env.backupFs, modifiedAt: async () => modifiedAtMs } };
    // 世代数が最小の 2 でも、上書き前の内容といまの内容の 2 つが残る。
    expect(await saveTmap(aged, TARGET, contents, 2)).toMatchObject({ ok: true, firstBackup: { ok: true } });
    const [first, second, ...rest] = generations(disk);
    expect(rest).toEqual([]);
    expect(first).toBe(`${TARGET}.bak.${String(expectedTs).padStart(16, '0')}-0000`);
    expect(disk.get(first!)).toEqual(OLD);
    // いちばん新しい世代は、いまのファイルの複製である。
    expect(disk.get(second!)).toEqual(disk.get(TARGET));
  });

  it('世代が 1 つでもあれば、上書き前の複製は作らない', async () => {
    const { env, disk } = makeMemoryEnv();
    await saveTmap(env, TARGET, contents, 10);
    expect(generations(disk)).toHaveLength(1);
    const again = await saveTmap(env, TARGET, contents, 10);
    expect(again).toMatchObject({ ok: true, firstBackup: undefined });
    expect(generations(disk)).toHaveLength(2);
  });

  it('上書きに失敗しても、元のファイルは変わらず、複製した世代は残る', async () => {
    const { env, disk } = makeMemoryEnv();
    disk.set(TARGET, OLD);
    const failing = { ...env, atomicFs: { ...env.atomicFs, write: async () => { throw new Error('disk full'); } } };
    expect(await saveTmap(failing, TARGET, contents, 10)).toMatchObject({ ok: false, firstBackup: { ok: true } });
    expect(disk.get(TARGET)).toEqual(OLD);
    expect(generations(disk).map((p) => disk.get(p))).toEqual([OLD]);
  });
});

describe('一覧に出している世代は、フォルダの書き方が違っても守る（増分 8D の再手直し 1-1）', () => {
  it('守るパスのフォルダの区切りが保存先と違っても、名前が合えば間引かない', async () => {
    const { env, disk } = makeMemoryEnv();
    const manifest = serialize(richValidProject());
    for (let i = 0; i < 2; i++) {
      await saveTmap(env, TARGET, { manifestJson: JSON.stringify(manifest), baseMapImage: baseMap }, 2);
    }
    const oldest = [...disk.keys()].filter((p) => p.startsWith(`${TARGET}.bak.`)).sort()[0]!;
    const oldestName = oldest.slice(oldest.lastIndexOf('/') + 1);
    // 一覧の行のパスが `\` 区切りに正規化されていた場合（保存先は `/` のまま）。
    const protectedPath = `${String.raw`\proj\other`}/${oldestName}`;
    await saveTmap(
      env,
      TARGET,
      { manifestJson: JSON.stringify(manifest), baseMapImage: baseMap },
      2,
      new Set([protectedPath]),
    );
    expect(disk.has(oldest)).toBe(true);
  });
});
