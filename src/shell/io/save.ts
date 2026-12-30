// U15: 保存パイプライン。`buildTmapAsync`、アトミック書き込み、バックアップを連結する（FR-103 / NFR 5.3
// / FR-108 / 受け入れ基準1,2,3）。Electron には依存しない。
// ファイルシステムポート、時計、一意トークンといった副作用のある依存をすべて注入するため、
// Electron なしで保存処理全体を単体テストできる（受け入れ基準7）。
//
// 手動保存と自動保存の両方がこの関数を呼ぶため、同じアトミック書き込みとバックアップの経路を通る
// （受け入れ基準3: 自動保存は通常保存と同じアトミック書き込み経路を通る）。

import { atomicWrite, type AtomicWriteResult, type FsOps } from './atomic';
import { backupBeforeFirstOverwrite, runBackup, type BackupFsOps, type BackupResult } from './backup';
import { buildTmapAsync, type Deflate, type SerializedTmap } from './tmap';

/**
 * {@link saveTmap} の結果型。保存パイプライン自体は `cancelled` を返さない（キャンセル判定は
 * ハンドラ側のダイアログの責務）ため、IPC の `SaveResponse` より狭い。
 * 成功時はログ記録用にバックアップの結果も返す。`firstBackup` は、上書きの前に作った最初の世代の
 * 結果で、作る必要が無かったときは `undefined` である（B889）。
 */
export type SaveTmapResult = { readonly firstBackup: BackupResult | undefined } & (
  | { readonly ok: true; readonly path: string; readonly backup: BackupResult }
  | { readonly ok: false; readonly reason: 'write-failed'; readonly error: unknown }
);

/** 保存パイプラインが環境から受け取る注入可能な依存の一式。 */
export interface SaveEnv {
  /** ZIP に入れるエントリの圧縮。本番は zlib の別スレッドで実行する。 */
  readonly deflate: Deflate;
  /**
   * アトミック書き込み用のファイルシステムポート。一時ファイル作成、fsync、リネームの順で実行する。
   */
  readonly atomicFs: FsOps;
  /** バックアップ用のファイルシステムポート（一覧取得・コピー・削除）。 */
  readonly backupFs: BackupFsOps;
  /** バックアップのタイムスタンプに使う実時刻の取得関数（教訓 5.15）。 */
  readonly now: () => number;
  /** 衝突を防ぐための一時ファイル名用の一意トークン生成関数（教訓 5.37）。 */
  readonly token: () => string;
  /** フルパスをディレクトリとファイル名に分割する。 */
  readonly splitPath: (fullPath: string) => { dir: string; name: string };
  /** ディレクトリとファイル名を結合してフルパスにする。 */
  readonly joinPath: (dir: string, name: string) => string;
}

/**
 * `contents` を `.gimoza` として `targetPath` に保存する。
 * ZIP を組み立ててアトミック書き込みを行い、その後に `maxGenerations` を上限としてタイムスタンプ
 * 付きの世代バックアップを作成する。上書きするファイルに世代がまだ 1 つも無ければ、書き込みの前に
 * いまの内容も世代として複製する（B889）。書き込みに失敗した場合は既存ファイルに触れずに `ok:false` を
 * 返す（`atomicWrite` の保証）。バックアップに失敗しても保存自体は失敗にしない。
 * 正本ファイルはすでに安全に書き込まれているためである。
 * バックアップの結果は呼び出し側でログに出せるよう `backup` に返す。
 */
export async function saveTmap(
  env: SaveEnv,
  targetPath: string,
  contents: SerializedTmap,
  maxGenerations: number,
  /**
   * 削除してはいけない世代の絶対パス（増分 8D の手直し）。
   * 「バックアップから開く」の一覧に表示している世代を、確認ダイアログの「保存」で消さないために
   * 指定する。
   */
  protectedPaths: ReadonlySet<string> = new Set(),
): Promise<SaveTmapResult> {
  // 圧縮は別スレッドで実行し、メインプロセスのイベントループを止めない（B24）。バイト列への変換と
  // ZIP の組み立ては同期処理である。この関数は、同じ保存先への呼び出しが重なったときの順番を
  // 守らない。保存を 1 件ずつ順番に処理するのは、唯一の呼び出し元であるレンダラー側のキュー
  // （`src/ui/file-ops/bridge.ts` の `saveChain`）である。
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
  // 非同期で待機する。アトミック書き込みは `node:fs/promises` による非ブロッキング実装になったが、
  // リネームの前に fsync を実行する永続性保証は `atomicWrite` の内部で維持されている。
  const write: AtomicWriteResult = await atomicWrite(
    env.atomicFs,
    targetPath,
    zipBytes,
    env.token(),
  );
  if (!write.ok) {
    return { ok: false, reason: 'write-failed', error: write.error, firstBackup };
  }

  // 正本の保存に成功してから、同じ保存先の古い書きかけだけを片付ける（B898）。
  // 後始末の失敗で、完了した保存まで失敗としない。
  try {
    await env.atomicFs.cleanupStaleTemps?.(targetPath, env.now());
  } catch {
    // 削除できない書きかけは、次回同じ保存先へ保存するときに再度片付ける。
  }

  // 保護する世代はファイル名だけで照合する（再検証 1-1）。
  // フォルダの文字列で比較すると、`E:/d` と `E:\d` のような区切り文字の書き方の違いだけで対象から
  // 外れていた。削除対象はもともと `name` の世代だけなので、別フォルダの同名世代を余分に
  // 保護しても、上限を一時的に 1 つ超えるだけで済む。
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
