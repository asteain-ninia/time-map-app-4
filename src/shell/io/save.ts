// プロジェクトを保存する。ZIP を作り、書き込み、世代を作る。手動の保存も自動保存もここを通る。
// ファイルの操作や時計は外から渡すので、単体テストで確かめられる。

import { atomicWrite, type AtomicWriteResult, type FsOps } from './atomic';
import { backupBeforeFirstOverwrite, runBackup, type BackupFsOps, type BackupResult } from './backup';
import { buildTmapAsync, type Deflate, type SerializedTmap } from './tmap';

/**
 * {@link saveTmap} の結果。利用者がキャンセルしたかは、呼び出し側が扱う。`firstBackup` は、上書きの
 * 前に作った最初の世代の結果で、作らなかったときは `undefined`。
 */
export type SaveTmapResult = { readonly firstBackup: BackupResult | undefined } & (
  | { readonly ok: true; readonly path: string; readonly backup: BackupResult }
  | { readonly ok: false; readonly error: unknown }
);

/** 保存パイプラインが環境から受け取る注入可能な依存の一式。 */
export interface SaveEnv {
  /** ZIP に入れるエントリの圧縮。本番は zlib の別スレッドで実行する。 */
  readonly deflate: Deflate;
  /** 書き込みに使うファイルの操作。 */
  readonly atomicFs: FsOps;
  /** バックアップ用のファイルシステムポート（一覧取得・コピー・削除）。 */
  readonly backupFs: BackupFsOps;
  /** バックアップのタイムスタンプに使う実時刻の取得関数。 */
  readonly now: () => number;
  /** 衝突を防ぐための一時ファイル名用の一意トークン生成関数。 */
  readonly token: () => string;
  /** フルパスをディレクトリとファイル名に分割する。 */
  readonly splitPath: (fullPath: string) => { dir: string; name: string };
  /** ディレクトリとファイル名を結合してフルパスにする。 */
  readonly joinPath: (dir: string, name: string) => string;
}

/**
 * `contents` を `targetPath` に保存し、その後に世代を作る（最大 `maxGenerations`）。
 * 上書きするファイルに世代が無ければ、書く前に今の中身も世代にする。
 *
 * 書き込みに失敗したら、元のファイルに触らずに `ok: false` を返す。世代を作れなくても、
 * 保存は成功とし、結果を `backup` で返す。
 */
export async function saveTmap(
  env: SaveEnv,
  targetPath: string,
  contents: SerializedTmap,
  maxGenerations: number,
  /**
   * 消してはいけない世代の絶対パス。「バックアップから開く」の一覧に出ている世代を、確認の画面の
   * 「保存」で消さないために渡す。
   */
  protectedPaths: ReadonlySet<string> = new Set(),
): Promise<SaveTmapResult> {
  // 圧縮は別のスレッドで行う。文字列への変換と ZIP の組み立ては同期で動く。同じ保存先への保存が
  // 重なったときの順番は、ここでは制御しない。`src/ui/file-ops/bridge.ts` の `saveChain` が 1
  // 件ずつ呼ぶ。
  const zipBytes = await buildTmapAsync(contents, env.deflate);
  const { dir, name } = env.splitPath(targetPath);
  const firstBackup = await backupBeforeFirstOverwrite(
    env.backupFs,
    env.joinPath,
    dir,
    name,
    env.now(),
    maxGenerations,
  );
  const write: AtomicWriteResult = await atomicWrite(
    env.atomicFs,
    targetPath,
    zipBytes,
    env.token(),
  );
  if (!write.ok) {
    return { ok: false, error: write.error, firstBackup };
  }

  // 保存できてから、同じ保存先の古い書きかけを片付ける。片付けに失敗しても、保存は成功とする。
  try {
    await env.atomicFs.cleanupStaleTemps?.(targetPath, env.now());
  } catch {
    // 削除できない書きかけは、次回同じ保存先へ保存するときに再度片付ける。
  }

  // 残す世代は、ファイル名だけで比べる。フォルダは `E:/d` と `E:\d` のように書き方が
  // 違うことがある。別のフォルダの同じ名前の世代まで残しても、上限を一時的に 1 つ超えるだけで済む。
  const keep = new Set<string>();
  for (const path of protectedPaths) keep.add(env.splitPath(path).name);
  const backup = await runBackup(
    env.backupFs,
    env.joinPath,
    dir,
    name,
    env.now(),
    maxGenerations,
    keep,
  );
  return { ok: true, path: targetPath, backup, firstBackup };
}
