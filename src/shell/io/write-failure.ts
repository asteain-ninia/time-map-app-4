// ファイルの書き込みに失敗したときの、画面に出す理由を決める（FR-115）。
//
// OS と Node のエラーの文は英語なので、画面に出さない。エラーコードから日本語の理由を選ぶ。
// 元の文は診断ログにだけ残す（{@link errorText}）。

import { SHELL_IO_STRINGS } from './strings';

/** エラーコードから日本語の理由を選ぶ。分からないコードと、コードの無いエラーでは undefined を返す。 */
export function knownWriteFailureReason(error: unknown): string | undefined {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  switch (code) {
    case 'ENOSPC':
      return SHELL_IO_STRINGS.writeReasonNoSpace;
    // Windows では、ほかのアプリが開いているファイルへの書き込みも EPERM・EACCES になる。
    case 'EACCES':
    case 'EPERM':
    case 'EBUSY':
      return SHELL_IO_STRINGS.writeReasonDenied;
    case 'EROFS':
      return SHELL_IO_STRINGS.writeReasonReadOnly;
    case 'ENOENT':
      return SHELL_IO_STRINGS.writeReasonMissing;
    default:
      return undefined;
  }
}

/** 診断ログに残す、元のエラーの文。 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
