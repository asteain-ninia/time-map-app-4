// ファイルを、途中で失敗しても前の中身が残るように書く。
//
// 1. 同じフォルダの一時ファイルに全部書く。別のボリュームだと、名前の変更が一度で終わらない。
// 2. fsync で、中身をディスクに書き出す。
// 3. 一時ファイルの名前を、本来の名前に変える。
//
// 3 より前で失敗したら、一時ファイルを消し、元のファイルには触らない。失敗は例外でなく、
// 戻り値で返す。大きなファイルや遅いドライブでアプリが止まらないよう、全部非同期で行う。

import { createHash, randomUUID } from 'node:crypto';
import {
  lstat as fsLstat,
  open as fsOpen,
  readdir as fsReaddir,
  rename as fsRename,
  unlink as fsUnlink,
  type FileHandle,
} from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** 原子的な書き込みの結果。呼び出し側が失敗を無視できないよう判別可能な共用体にする。 */
export type AtomicWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: unknown };

/**
 * 書き込みに必要な操作。単体テストで、順番を確認したり、途中で失敗させたりできる。`handle` は
 * `open` の戻り値で、そのまま次の操作に渡す。
 */
export interface FsOps {
  /** 一時ファイルを新しく作る。同名のファイルがあれば EEXIST で失敗する。 */
  open: (path: string) => Promise<unknown>;
  /**
   * 全部のバイトを書く。書き切れなければ、必ず reject する。一部だけで成功にすると、
   * 欠けたファイルが元のファイルに置き換わる。
   */
  write: (handle: unknown, data: Uint8Array) => Promise<void>;
  /** 記述子の内容を永続ストレージに書き出す（fsync）。 */
  fsync: (handle: unknown) => Promise<void>;
  /** 記述子を閉じる。 */
  close: (handle: unknown) => Promise<void>;
  /** `from` の名前を `to` に変えて置き換える。同じボリュームの中だけで使う。 */
  rename: (from: string, to: string) => Promise<void>;
  /** 失敗時に一時ファイルを可能な限り削除する。例外は投げない。 */
  unlink: (path: string) => Promise<void>;
  /** プロジェクトの保存に成功した後だけ、同じ保存先の古い一時ファイルを削除する。 */
  cleanupStaleTemps?: (targetPath: string, now: number) => Promise<void>;
}

/** 本番の操作（`node:fs/promises`）。 */
export const nodeFsOps: FsOps = {
  open: (path) => fsOpen(path, 'wx'),
  write: async (handle, data) => {
    // OS は、1 回の呼び出しでデータの一部しか書き込まないことがある（書き込んだ量は
    // `bytesWritten`）。すべて書き込むまで繰り返す。
    const file = handle as FileHandle;
    let offset = 0;
    while (offset < data.length) {
      // 同じ配列の、まだ書いていない所を指すので、写しは作らない。
      const { bytesWritten } = await file.write(data, offset, data.length - offset);
      // 書き込みが進まなければ、例外を投げる。続けると終わらない。`!(n > 0)` と書くのは、NaN も
      // 検出するため。
      if (!(bytesWritten > 0)) {
        throw new Error(
          `write made no progress after ${offset} of ${data.length} bytes (the descriptor accepted no bytes; a full volume would reject with ENOSPC instead)`,
        );
      }
      offset += bytesWritten;
    }
  },
  fsync: async (handle) => {
    await (handle as FileHandle).sync();
  },
  close: async (handle) => {
    await (handle as FileHandle).close();
  },
  rename: async (from, to) => {
    await renameWhenFree(() => fsRename(from, to));
  },
  unlink: async (path) => {
    await fsUnlink(path);
  },
  cleanupStaleTemps: (targetPath, now) => cleanupStaleTemps(
    { listDir: fsReaddir, lstat: fsLstat, unlink: fsUnlink }, targetPath, now,
  ),
};

/** 付け替えを断られたときに、やり直す前に待つミリ秒。合計は約 0.6 秒。 */
export const RENAME_RETRY_WAITS_MS: readonly number[] = [20, 40, 80, 160, 320];

/**
 * 名前を付け替える。Windows は、ウイルス対策などがファイルを一瞬開いているだけでも付け替えを断る。
 * 続けて保存すると起こるので、少し待ってやり直す。断られ続けたら、最後のエラーを投げる。
 */
export async function renameWhenFree(
  rename: () => Promise<void>,
  wait: (ms: number) => Promise<unknown> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<void> {
  for (const ms of RENAME_RETRY_WAITS_MS) {
    try {
      return await rename();
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error;
    }
    await wait(ms);
  }
  await rename();
}

/**
 * 一時ファイルの名前。同じフォルダに置く。`token` で、同時の書き込みどうしが
 * 重ならないようにする。
 */
export function tempPathFor(targetPath: string, token: string): string {
  const name = basename(targetPath);
  const directory = targetPath.slice(0, targetPath.length - name.length);
  return `${directory}${tempPrefix(name)}${token}.tmp`;
}

function tempPrefix(name: string): string {
  // UUID と区切りと拡張子が収まらないときも、保存先ごとに一時ファイルを区別する。
  const length = process.platform === 'win32' ? name.length : Buffer.byteLength(name);
  if (length + 41 <= 255) return name + '.';
  return `.gimoza-${createHash('sha256').update(name).digest('hex')}-`;
}

// 一時ファイルの番号は、小文字の UUID v4。それ以外の名前は、利用者のファイルかもしれないので
// 消さない。
const WRITE_TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// 書き込み中の番号。1 日以上止まっている保存もあるため、古くても消さないように記録する。パスは同じ
// フォルダでも表記ゆれがあるため使わない。
const writing = new Map<string, number>();

export interface StaleTempFsOps {
  listDir: (dir: string) => Promise<readonly string[]>;
  lstat: (path: string) => Promise<Stats>;
  unlink: (path: string) => Promise<void>;
}

/** 同じ保存先の古い一時ファイルだけを、可能な範囲で消す。 */
export async function cleanupStaleTemps(fs: StaleTempFsOps, targetPath: string, now: number): Promise<void> {
  if (!Number.isFinite(now)) return;
  const dir = dirname(targetPath);
  const prefix = tempPrefix(basename(targetPath));
  const cutoff = now - ONE_DAY_MS;
  let names: readonly string[];
  try {
    names = await fs.listDir(dir);
  } catch {
    return; // 一覧を読めなくても保存の成功は変えない。
  }
  const oldFile = (s: Stats): boolean => s.isFile() && s.nlink === 1 && s.mtimeMs < cutoff;
  for (const name of names) {
    if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
    const token = name.slice(prefix.length, -4);
    // `$` は末尾の改行にも合うので、長さも比べる。
    if (token.length !== 36 || !WRITE_TOKEN.test(token) || writing.has(token)) continue;
    const path = join(dir, name);
    try {
      // lstat でリンク先を読まない。ディレクトリ・複数の名を持つファイルも消さない。
      const seen = await fs.lstat(path);
      if (!oldFile(seen)) continue;
      // 一覧を得てから更新・置換されることもある。削除の直前に同じ実体のままか確かめる。
      const latest = await fs.lstat(path);
      if (!oldFile(latest) || writing.has(token) ||
        latest.dev !== seen.dev || latest.ino !== seen.ino || latest.ctimeMs !== seen.ctimeMs ||
        latest.mtimeMs !== seen.mtimeMs || latest.size !== seen.size) continue;
      await fs.unlink(path);
    } catch {
      // 他の書き込みや別プロセスが片付けた・権限が無い等。保存自体を失敗にはしない。
    }
  }
}

/**
 * `data` を `targetPath` に書き込む。手順はファイル先頭の説明のとおり。失敗したら、一時ファイルを
 * 削除して `ok: false` を返す。
 */
export async function atomicWrite(
  fs: FsOps,
  targetPath: string,
  data: Uint8Array,
  token: string,
): Promise<AtomicWriteResult> {
  let tempPath = tempPathFor(targetPath, token);
  let handle: unknown;
  try {
    handle = await fs.open(tempPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code !== 'EEXIST') return { ok: false, error };
    // 既存のファイルには触れず、別の番号で一度だけ試す。
    token = randomUUID();
    tempPath = tempPathFor(targetPath, token);
    try {
      handle = await fs.open(tempPath);
    } catch (retryError) {
      return { ok: false, error: retryError };
    }
  }
  writing.set(token, (writing.get(token) ?? 0) + 1);
  try {
    await fs.write(handle, data);
    await fs.fsync(handle); // 名前変更の前に内容を永続化する。
    await fs.close(handle);
    handle = undefined;
    await fs.rename(tempPath, targetPath);
    return { ok: true };
  } catch (error) {
    // 開いていれば閉じ、一時ファイルを消す。ここで失敗しても、元のエラーを返す。
    if (handle !== undefined) {
      try {
        await fs.close(handle);
      } catch {
        // 書き込みは既に失敗しているため、close の失敗は無視する。
      }
    }
    try {
      await fs.unlink(tempPath);
    } catch {
      // 一時ファイルが存在しない可能性があるため無視する。既存のファイルには影響しない。
    }
    return { ok: false, error };
  } finally {
    const count = writing.get(token) ?? 0;
    if (count <= 1) writing.delete(token);
    else writing.set(token, count - 1);
  }
}
