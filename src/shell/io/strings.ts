// ファイルの読み書きで画面に出す文。メインプロセスは `src/ui/**` を読み込めないので、ここに置く。

export const SHELL_IO_STRINGS = {
  // `.gimoza` を読むとき（`tmap.ts`）。
  fileTooLarge: (mb: number): string => `ファイルが大きすぎます（上限 ${mb} MB）。`,
  entryTooLarge: (name: string, mb: number): string =>
    `ファイル内の ${name} が大きすぎます（上限 ${mb} MB）。`,
  totalTooLarge: (mb: number): string => `展開後の合計サイズが大きすぎます（上限 ${mb} MB）。`,
  /** ZIP として開けない。別の種類のファイルか、途中で切れたファイル。 */
  notReadableContainer: 'ファイルが壊れているか、このアプリの保存ファイルではありません。',
  /** ZIP ファイル自体は開けたが、地図の内容を読み取れない。 */
  unreadableContents: 'ファイルが壊れていて、地図の内容を読み取れません。',
  missingEntry: (entry: string): string => `ファイル内の必要なデータ ${entry} が見つかりません。`,

  // --- 読み込み（load.ts） ---
  readFailed: 'ファイルの読み込みに失敗しました。',

  // 書き込めなかった理由（`write-failure.ts`）。文の中にも入れるので、句点を付けない。
  writeReasonNoSpace: '保存先の空き容量が足りません',
  writeReasonDenied: '書き込みが許可されていないか、ほかのアプリがファイルを使用しています',
  writeReasonReadOnly: '保存先は読み取り専用です',
  writeReasonMissing: '保存先のフォルダが見つかりません',
  writeReasonOther: 'ファイルへの書き込み中にエラーが発生しました',

  // --- 設定のファイル（app-prefs.ts） ---
  prefsWriteFailedDetail: (message: string): string => `（${message}）`,
  prefsWriteFailed: (detail: string): string =>
    `設定をファイルに書き込めませんでした${detail}。値は変更していません。`,
} as const;
