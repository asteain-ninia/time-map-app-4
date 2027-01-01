// 保存の検査に渡す、メモリ上のディスク。

import type { FsOps } from './atomic';
import type { BackupFsOps } from './backup';
import type { SaveEnv } from './save';
import { deflateInThreadPool } from './tmap';

/** メモリ上の保存先。保存するファイルと世代の複製を `disk` 1 つに置く。時刻はいつも 1000、更新時刻は 500。 */
export function makeMemorySaveEnv(): {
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
    copyFile: async (sourcePath, destPath, onCreated) => {
      const d = disk.get(sourcePath);
      if (d === undefined) throw new Error('ENOENT');
      if (disk.has(destPath)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      disk.set(destPath, d);
      onCreated();
    },
    remove: async (path) => {
      disk.delete(path);
    },
    modifiedAt: async (path) => (disk.has(path) ? 500 : undefined),
  };

  let counter = 0;
  const env: SaveEnv = {
    deflate: deflateInThreadPool,
    atomicFs,
    backupFs,
    now: () => 1000,
    token: () => `t${counter++}`,
    splitPath: (fullPath) => ({ dir: dirOf(fullPath), name: nameOf(fullPath) }),
    joinPath: (dir, name) => `${dir}/${name}`,
  };
  return { env, disk };
}
