// U15: 一時ファイルへの書き込み、fsync、原子的な名前変更による書き込み処理（NFR 5.3 / 技術方針 2.12
// / 受け入れ基準 2）。
//
// 手順は次のとおり固定されている。
// - 1. 対象ファイルと同じディレクトリにある一時ファイルへ全バイトを書き込む。
//   同一ボリュームでないと名前変更が原子的にならないためである（注意点）。
// - 2. fsync でファイルの内容をディスクに書き出す。
// - 3. 一時ファイルを対象ファイルへ原子的に名前変更して置き換える。
//
// 名前変更より前で失敗した場合は、一時ファイルを削除し、既存のファイルを変更しない（確定まで
// 破壊しない、教訓 5.22）。失敗時は未処理の例外にせず、判別可能な戻り値として返す（受け入れ基準 2:
// 例外を握りつぶさず戻り値で返す）。
//
// 非同期化（bughunt4）: 保存中にメインプロセスのイベントループを止めないよう、
// `node:fs/promises` を使った非同期処理になっている。大きなファイル、低速またはネットワーク上の
// ドライブ、ウイルス対策ソフトなどによって数秒間止まるのを防ぐためである。
// 永続化の順序保証は変わらない。原子的な名前変更の前に必ず `handle.sync()` で一時ファイルの内容を
// ディスクに書き出すため、保存途中のクラッシュで既存のファイルが破損することはない。
// ブロッキングな `*Sync` 呼び出しの代わりに、各手順を順に `await` する。
//
// ファイルシステムは `FsOps` ポートとして注入するため、Electron や実ディスクを使わずに
// 単体テストできる（受け入れ基準 7 / 開発ガイド §5.41）。
// `nodeFsOps` は `node:fs/promises` を使う本番環境用の実装である。

import {
  open as fsOpen,
  rename as fsRename,
  unlink as fsUnlink,
  type FileHandle,
} from 'node:fs/promises';

/** 原子的な書き込みの結果。呼び出し側が失敗を無視できないよう判別可能な共用体にする。 */
export type AtomicWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

/**
 * 原子的な書き込みに必要な最小限のファイルシステム用ポート。
 * ファイル記述子の操作手順に沿っており、テスト用の偽実装で呼び出し順序（open → write → fsync →
 * close → rename）の検証と任意の手順での失敗注入ができる（受け入れ基準 2）。
 *
 * イベントループをブロックしないよう、すべての操作は Promise を返す非同期関数である（bughunt4）。
 * 記述子の `handle` は内部構造を隠したトークンであり、`atomicWrite` は `open` が返した値をそのまま
 * 以降の操作に渡すだけである。そのためポート境界では型を `unknown` としている。
 * 本番環境では `node:fs/promises` の FileHandle が、テスト用の偽実装では単なる数値などが渡される。
 * 各手順を順に `await` するため、呼び出し順序と、名前変更の前に fsync を完了させる順序保証が
 * 保たれる。
 */
export interface FsOps {
  /** `path` を書き込み用に開き、内部構造を隠したファイル記述子ハンドルを返す。 */
  open: (path: string) => Promise<unknown>;
  /**
   * バッファの全バイトを記述子に書き込む。全量を書き切るか reject するかのどちらかを満たす
   * 必要がある。OS は 1 回の呼び出しでバッファの一部しか受け付けない場合（POSIX の short
   * write）があるため、実装は全バイトが受け付けられるまで書き込みを続け、完了できなければ reject
   * しなければならない。部分的な書き込みのまま resolve することは禁止されている。
   * そのまま進むと、欠けた一時ファイルを fsync して既存のファイルへ名前変更してしまうためである
   * （`nodeFsOps.write` を参照）。空データの場合は書き込み呼び出しを行わなくてもよい。
   * `'w'` で `open` した時点でファイルは空になっているためである。
   */
  write: (handle: unknown, data: Uint8Array) => Promise<void>;
  /** 記述子の内容を永続ストレージに書き出す（fsync）。 */
  fsync: (handle: unknown) => Promise<void>;
  /** 記述子を閉じる。 */
  close: (handle: unknown) => Promise<void>;
  /** `from` を `to` へ原子的に名前変更して置き換える。同一ボリューム上であることを前提とする。 */
  rename: (from: string, to: string) => Promise<void>;
  /** 失敗時に一時ファイルを可能な限り削除する。例外は投げない。 */
  unlink: (path: string) => Promise<void>;
}

/**
 * `node:fs/promises` を使う本番環境用のファイルシステムポート。`open` は FileHandle を返す。
 * 永続化の順序保証として、close と名前変更の前に `handle.sync()`（fsync）を呼び出す。
 * ポート境界ではハンドルを `unknown` として隠蔽しているため、各メソッドの利用箇所で `FileHandle` に
 * 絞り込む。`atomicWrite` はこの `open` が返した値をそのまま渡すだけである。
 */
export const nodeFsOps: FsOps = {
  open: (path) => fsOpen(path, 'w'),
  write: async (handle, data) => {
    // 部分書き込みは実際に起きる。`FileHandle.write` は OS がバッファの一部を受け付けた時点で
    // resolve し、書き込んだバイト数を `bytesWritten` で返す。
    // 1 回の呼び出しでバッファ全量が書き込まれる保証はない。
    // POSIX の `write(2)` は、大きなデータ、シグナル、容量制限、ネットワークボリュームなどで途中で
    // 止まることがある。Node の `writeFile` 自体も同じ理由で `bytesWritten` に基づいて
    // ループしている。1 回の呼び出しを信用すると、欠けた一時ファイルが fsync されて正常なファイルに
    // 原子的に上書きされ、次の保存のバックアップ世代管理によってその破損が古い世代にも広がる。
    // そのため、未書き込みの先頭位置から再開し、全バイトが受け付けられるまで書き込みを繰り返す。
    const file = handle as FileHandle;
    let offset = 0;
    while (offset < data.length) {
      // offset と length で同じバッファの未書き込み部分を指定するため、コピーは発生しない。
      const { bytesWritten } = await file.write(data, offset, data.length - offset);
      // 書き込みが進まないと無限ループになるため、直ちにエラーとして失敗を明示する。
      // `!(n > 0)` と書くことで、NaN や不正な値が返った場合も部分的なファイルのまま黙ってループを
      // 抜けず拒否できるようにしている。`atomicWrite` はこの例外を `ok: false` の結果に変換し、
      // 一時ファイルを削除して既存のファイルを維持する（確定まで破壊しない、教訓 5.22）。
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
    await fsRename(from, to);
  },
  unlink: async (path) => {
    await fsUnlink(path);
  },
};

/**
 * `targetPath` の原子的な書き込みに使う一時ファイルのパスを生成する。
 * 名前変更を同一ボリューム内に収めるため同じディレクトリに配置し、並行書き込みや再試行での衝突を
 * 避けるため一意な `token` を付与する（教訓 5.37）。
 */
export function tempPathFor(targetPath: string, token: string): string {
  return `${targetPath}.${token}.tmp`;
}

/**
 * 一時ファイルへの書き込み、fsync、名前変更の順で `data` を `targetPath` へ原子的に書き込む。
 * 一時ファイルは対象ファイルと同じディレクトリに作成し、`token` で名前を一意にする。
 * 名前変更の完了までに失敗した場合は一時ファイルを削除し、既存のファイルを維持したまま `ok: false`
 * の結果を返す。
 *
 * 各ファイルシステム操作は順に `await` する。特に名前変更の前に `fsync` を `await` するため、
 * 非同期処理でも同期処理と同じ永続化の順序保証が成り立つ。
 * つまり、一時ファイルの内容が永続ストレージに書き出された後に、対象ファイルへの原子的な名前変更が
 * 行われる（bughunt4: 非ブロッキングで同一の保証）。
 */
export async function atomicWrite(
  fs: FsOps,
  targetPath: string,
  data: Uint8Array,
  token: string,
): Promise<AtomicWriteResult> {
  const tempPath = tempPathFor(targetPath, token);
  let handle: unknown;
  try {
    handle = await fs.open(tempPath);
    await fs.write(handle, data);
    await fs.fsync(handle); // 名前変更の前に内容を永続化する。
    await fs.close(handle);
    handle = undefined;
    await fs.rename(tempPath, targetPath);
    return { ok: true };
  } catch (error) {
    // 記述子がまだ開いていれば閉じ、書きかけの一時ファイルを削除する。
    // いずれも可能な範囲で試み、後始末の失敗で元のエラーを上書きしない。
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
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
