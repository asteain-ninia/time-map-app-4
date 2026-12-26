// Electron のメインプロセス側（ファイルの読み書き）で使う利用者向け文言（FR-115）。
//
// 文言の表（開発ガイド §5.99）。メインプロセス側はレンダラー側（`src/ui/**`）を読み込めないため、
// メインプロセス側の文言はここに置く。他モジュールは読み込まない。
// `Math.floor(...)` などの数値計算は呼び出し側に残す。

export const SHELL_IO_STRINGS = {
  // --- .gimoza の読み取り（tmap.ts） ---
  fileTooLarge: (mb: number): string => `ファイルが大きすぎます（上限 ${mb} MB）。`,
  entryTooLarge: (name: string, mb: number): string =>
    `エントリ ${name} が大きすぎます（上限 ${mb} MB）。`,
  totalTooLarge: (mb: number): string => `展開後の合計サイズが大きすぎます（上限 ${mb} MB）。`,
  /** ZIP 形式のファイルとして開けない。別の種類のファイルや、途中で切れたファイルが該当する。 */
  notReadableContainer: 'ファイルが壊れているか、このアプリの保存ファイルではありません。',
  /** ZIP ファイル自体は開けたが、地図の内容を読み取れない。 */
  unreadableContents: 'ファイルが壊れていて、地図の内容を読み取れません。',
  missingEntry: (entry: string): string => `必須エントリ ${entry} が見つかりません。`,

  // --- 読み込み（load.ts） ---
  readFailed: 'ファイルの読み込みに失敗しました。',

  // --- 書き込みに失敗した理由（write-failure.ts）。文の中にも差し込むので句点を付けない ---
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
