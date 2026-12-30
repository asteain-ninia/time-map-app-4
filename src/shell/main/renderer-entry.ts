// ウィンドウに読み込んでよいページを決める。
//
// 開発サーバーの URL は、環境変数 `ELECTRON_RENDERER_URL` で来る。書き換えられると、外のページに
// preload を渡してしまうので、この PC の中の http だけを許す。
//
// ページの移動は、開発サーバーの再読み込みだけを許す。本番では全部断る。ファイルを違う所に
// ドロップしたとき、アプリの画面が置き換わるのを防ぐ。

/** 開発サーバーとして読み込んでよい URL か。この PC の中の http だけ。 */
export function isTrustedDevServerUrl(url: string | undefined): boolean {
  if (url === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  const host = parsed.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

/**
 * ページの移動を許すか。`trustedDevUrl`（開発サーバー。本番では `undefined`）と同じ
 * オリジンだけを許す。
 */
export function isAllowedNavigation(
  targetUrl: string,
  trustedDevUrl: string | undefined,
): boolean {
  if (trustedDevUrl === undefined) return false;
  try {
    return new URL(targetUrl).origin === new URL(trustedDevUrl).origin;
  } catch {
    return false;
  }
}
